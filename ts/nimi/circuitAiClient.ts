import {
  getNimiShell,
  isNimiConnectionRequiredResult,
  requireNimiRuntime,
  waitForNimiShell,
  type NimiRequireRuntimeOptions,
  type NimiRequireRuntimeResult,
  type NimiScopeChangeReason,
  type NimiShellElement,
} from '@nimiplatform/app-shell';
import {
  buildCircuitDesignMessages,
  buildCircuitExplainMessages,
  extractCircuitNetlist,
  validateCircuitNetlist,
  type NetlistValidationResult,
} from './circuitNetlist';

export const CIRCUIT_AI_SLOT_ID = 'designer' as const;

export type CircuitAiMode = 'design' | 'explain';

export interface CircuitAiTurnRequest {
  readonly mode: CircuitAiMode;
  readonly prompt: string;
  readonly activeCircuitText?: string;
  readonly signal?: AbortSignal;
  readonly onDelta?: (delta: string, accumulated: string) => void;
  readonly requireRuntime?: (options?: NimiRequireRuntimeOptions) => Promise<NimiRequireRuntimeResult>;
}

export type CircuitAiTurnResult =
  | {
      readonly status: 'completed';
      readonly text: string;
      readonly validation?: NetlistValidationResult;
    }
  | {
      readonly status: 'cancelled';
      readonly text: string;
    }
  | {
      readonly status: 'connection-required';
      readonly reason: string;
      readonly prompted: boolean;
    }
  | {
      readonly status: 'error';
      readonly message: string;
    };

export interface NimiLifecycleHandlers {
  /** Called on transient disconnect, manual disconnect, sign-out, or revocation to abort in-flight AI streams only. */
  readonly onAbortInFlight?: (reason: NimiScopeChangeReason | 'revoked') => void;
  /** Called ONLY on explicit sign-out or revocation (never on transient disconnect; never wipes the circuit canvas). */
  readonly onSessionEnded?: (reason: 'signed-out' | 'revoked') => void;
}

/**
 * Passively observes `<nimi-shell>` lifecycle events without ever requesting
 * runtime connection or opening Nimi Center on startup.
 */
export function observeNimiShellLifecycle(
  handlers: NimiLifecycleHandlers,
  options?: { readonly root?: ParentNode; readonly shell?: NimiShellElement | null },
): () => void {
  let disposed = false;
  let attachedShell: NimiShellElement | null = null;
  const waitController = new AbortController();

  const onScopeChange = (event: Event) => {
    const detail = (event as CustomEvent<{
      readonly scope: unknown;
      readonly retained?: boolean;
      readonly reason?: NimiScopeChangeReason;
    }>).detail;
    if (!detail || detail.scope !== null) {
      return;
    }
    const reason: NimiScopeChangeReason = detail.reason ?? 'transient-disconnect';
    // Always abort in-flight AI requests when scope disappears, while preserving the live circuit canvas.
    handlers.onAbortInFlight?.(reason);
    if (reason === 'signed-out' || reason === 'revoked') {
      handlers.onSessionEnded?.(reason);
    }
  };

  const onRevoked = () => {
    handlers.onAbortInFlight?.('revoked');
    handlers.onSessionEnded?.('revoked');
  };

  const attach = (shell: NimiShellElement) => {
    if (disposed || attachedShell === shell) return;
    attachedShell = shell;
    shell.addEventListener('nimi:scope-change', onScopeChange);
    shell.addEventListener('nimi:revoked', onRevoked);
  };

  const existing = options?.shell ?? getNimiShell(options?.root);
  if (existing) {
    attach(existing);
  } else if (typeof document !== 'undefined') {
    void waitForNimiShell({
      root: options?.root,
      timeoutMs: 0,
      signal: waitController.signal,
    })
      .then((shell) => attach(shell))
      .catch(() => {
        // Passive observer: stay silent if shell isn't mounted (e.g. unit test environment).
      });
  }

  return () => {
    disposed = true;
    waitController.abort();
    if (attachedShell) {
      attachedShell.removeEventListener('nimi:scope-change', onScopeChange);
      attachedShell.removeEventListener('nimi:revoked', onRevoked);
      attachedShell = null;
    }
  };
}

function isAbortLikeError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const name = (error as { name?: unknown }).name;
  return name === 'AbortError';
}

/**
 * Executes an on-demand CircuitJS1 AI request through Nimi Runtime (`designer` slot).
 * Never runs on startup; calls `requireNimiRuntime` only when the user invokes an AI action.
 */
export async function runCircuitAiTurn(request: CircuitAiTurnRequest): Promise<CircuitAiTurnResult> {
  const requireFn = request.requireRuntime ?? requireNimiRuntime;
  const feature = request.mode === 'design' ? 'Design circuit' : 'Explain active circuit';

  if (request.mode === 'design' && !request.prompt.trim()) {
    return { status: 'error', message: 'Describe the circuit you want to design first.' };
  }
  if (request.mode === 'explain' && !request.activeCircuitText?.trim()) {
    return { status: 'error', message: 'The circuit canvas is empty. Place or load a circuit first.' };
  }

  let gate: NimiRequireRuntimeResult;
  try {
    gate = await requireFn({
      feature,
      action: 'ai',
      slotId: CIRCUIT_AI_SLOT_ID,
      signal: request.signal,
    });
  } catch (error) {
    if (request.signal?.aborted || isAbortLikeError(error)) {
      return { status: 'cancelled', text: '' };
    }
    return {
      status: 'error',
      message: error instanceof Error ? error.message : String(error),
    };
  }

  if (!gate.ok) {
    if (isNimiConnectionRequiredResult(gate)) {
      return {
        status: 'connection-required',
        reason: gate.reason,
        prompted: gate.prompted,
      };
    }
    return { status: 'error', message: 'Nimi Runtime is currently unavailable.' };
  }

  const { scope } = gate;
  if (request.signal?.aborted || scope.signal.aborted) {
    return { status: 'cancelled', text: '' };
  }

  const messages = request.mode === 'design'
    ? buildCircuitDesignMessages(request.prompt)
    : buildCircuitExplainMessages(request.activeCircuitText ?? '', request.prompt);

  let accumulated = '';
  let cancelStream: (() => Promise<void>) | null = null;
  let aborted = false;

  const triggerCancel = () => {
    aborted = true;
    const cancel = cancelStream;
    if (cancel) {
      void cancel().catch(() => {});
    }
  };

  request.signal?.addEventListener('abort', triggerCancel, { once: true });
  scope.signal.addEventListener('abort', triggerCancel, { once: true });

  try {
    const stream = await scope.client.ai.text.streamTurn({
      selection: { slotId: CIRCUIT_AI_SLOT_ID },
      messages,
      temperature: request.mode === 'design' ? 0.2 : 0.4,
    });
    cancelStream = () => stream.cancel();

    if (aborted || request.signal?.aborted || scope.signal.aborted) {
      await stream.cancel().catch(() => {});
      return { status: 'cancelled', text: accumulated };
    }

    for await (const event of stream) {
      if (aborted || request.signal?.aborted || scope.signal.aborted) {
        await stream.cancel().catch(() => {});
        return { status: 'cancelled', text: accumulated };
      }
      if (event.type === 'delta') {
        accumulated += event.text;
        request.onDelta?.(event.text, accumulated);
      } else if (event.type === 'failed') {
        const message = event.actionHint || event.reasonCode || 'AI generation failed.';
        return { status: 'error', message };
      }
    }

    if (aborted || request.signal?.aborted || scope.signal.aborted) {
      return { status: 'cancelled', text: accumulated };
    }

    if (request.mode === 'design') {
      const extracted = extractCircuitNetlist(accumulated);
      const validation: NetlistValidationResult = extracted
        ? validateCircuitNetlist(extracted)
        : { ok: false, error: 'No CircuitJS1 netlist code block was found in the model output.' };
      return {
        status: 'completed',
        text: accumulated,
        validation,
      };
    }

    return {
      status: 'completed',
      text: accumulated,
    };
  } catch (error) {
    if (aborted || request.signal?.aborted || scope.signal.aborted || isAbortLikeError(error)) {
      return { status: 'cancelled', text: accumulated };
    }
    return {
      status: 'error',
      message: error instanceof Error ? error.message : String(error),
    };
  } finally {
    request.signal?.removeEventListener('abort', triggerCancel);
    scope.signal.removeEventListener('abort', triggerCancel);
    cancelStream = null;
  }
}
