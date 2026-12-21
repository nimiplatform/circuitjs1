import {
  getNimiShell,
  isNimiConnectionRequiredResult,
  requireNimiRuntime,
  waitForNimiShell,
  type NimiAppSessionSnapshot,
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

const REVOCATION_REASON_CODES = new Set([
  'RUNTIME_CLIENT_SOURCE_PAUSED',
  'RUNTIME_CLIENT_NOT_ADMITTED',
  'SOURCE_NOT_ALLOWED',
  'RUNTIME_CLIENT_CONTEXT_INVALID',
  'PRIMARY_RUNTIME_BINDING_CHANGED',
  'RUNTIME_CLIENT_SOURCE_CHANGED',
]);

/**
 * Resolves the stable session viewKey for `@nimiplatform/app-shell@0.27.0`,
 * preferring explicit event `detail.viewKey` and `shell.snapshot.webView.viewKey`
 * over per-connection `scope.viewKey` so transient reconnects do not look like
 * cross-account switches.
 */
export function resolveStableViewKey(
  shell?: Pick<NimiShellElement, 'snapshot' | 'scope'> | null,
  scope?: { readonly viewKey?: string } | null,
  detailViewKey?: string | null,
): string | null {
  if (typeof detailViewKey === 'string' && detailViewKey.length > 0) {
    return detailViewKey;
  }
  const webViewKey = shell?.snapshot?.webView?.viewKey;
  if (typeof webViewKey === 'string' && webViewKey.length > 0) {
    return webViewKey;
  }
  const scopeKey = scope?.viewKey;
  if (typeof scopeKey === 'string' && scopeKey.length > 0) {
    return scopeKey;
  }
  return null;
}

function isSnapshotRevoked(snapshot: NimiAppSessionSnapshot | null | undefined): boolean {
  if (!snapshot) return false;
  if (snapshot.pendingRevocation) return true;
  const reasonCode = snapshot.issue?.reasonCode;
  return typeof reasonCode === 'string' && REVOCATION_REASON_CODES.has(reasonCode);
}

function isExplicitSignedOutSnapshot(snapshot: NimiAppSessionSnapshot | null | undefined): boolean {
  if (!snapshot) return false;
  return !snapshot.pendingRevocation
    && !isSnapshotRevoked(snapshot)
    && snapshot.identity.status === 'signed-out'
    && snapshot.runtime.status === 'disconnected'
    && snapshot.runtime.reason === 'signed-out';
}

export type CircuitAiMode = 'design' | 'explain';

export interface CircuitAiTurnRequest {
  readonly mode: CircuitAiMode;
  readonly prompt: string;
  readonly activeCircuitText?: string;
  readonly signal?: AbortSignal;
  readonly root?: ParentNode;
  readonly shell?: NimiShellElement | null;
  readonly onDelta?: (delta: string, accumulated: string) => void;
  readonly onScopeViewKey?: (viewKey: string) => void;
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
  /** Called on transient disconnect, manual disconnect, sign-out, revocation, or account switch to abort in-flight AI streams only. */
  readonly onAbortInFlight?: (reason: NimiScopeChangeReason | 'revoked') => void;
  /** Called ONLY on explicit sign-out, revocation, or cross-account session switch (never on transient disconnect; never wipes the circuit canvas). */
  readonly onSessionEnded?: (reason: 'signed-out' | 'revoked' | 'session-changed') => void;
}

/**
 * Passively observes `<nimi-shell>` lifecycle events without ever requesting
 * runtime connection or opening Nimi Center on startup.
 */
export function observeNimiShellLifecycle(
  handlers: NimiLifecycleHandlers,
  options?: {
    readonly root?: ParentNode;
    readonly shell?: NimiShellElement | null;
    readonly getKnownViewKey?: () => string | null;
    readonly hasEphemeralSessionState?: () => boolean;
  },
): () => void {
  let disposed = false;
  let attachedShell: NimiShellElement | null = null;
  let lastViewKey: string | null = null;
  let hadActiveSession = false;
  let revokedLocked = false;
  const waitController = new AbortController();

  const resolveTrackedViewKey = (): string | null =>
    lastViewKey ?? options?.getKnownViewKey?.() ?? null;

  const triggerRevokedOnce = () => {
    lastViewKey = null;
    hadActiveSession = false;
    handlers.onAbortInFlight?.('revoked');
    if (!revokedLocked) {
      revokedLocked = true;
      handlers.onSessionEnded?.('revoked');
    }
  };

  const triggerExplicitSignedOut = (trackedViewKey: string | null) => {
    const shouldNotify =
      revokedLocked
      || hadActiveSession
      || trackedViewKey !== null
      || Boolean(options?.hasEphemeralSessionState?.());
    revokedLocked = false;
    lastViewKey = null;
    hadActiveSession = false;
    handlers.onAbortInFlight?.('signed-out');
    if (shouldNotify) {
      handlers.onSessionEnded?.('signed-out');
    }
  };

  const onScopeChange = (event: Event) => {
    const detail = (event as CustomEvent<{
      readonly scope: { readonly viewKey?: string } | null;
      readonly viewKey?: string | null;
      readonly retained?: boolean;
      readonly reason?: NimiScopeChangeReason;
    }>).detail;
    if (!detail) {
      return;
    }
    const nextScope = detail.scope ?? null;
    const nextViewKey = resolveStableViewKey(attachedShell, nextScope, detail.viewKey);
    const retained = detail.retained === true;
    const reason: NimiScopeChangeReason = detail.reason
      ?? (nextScope !== null ? 'connected' : retained ? 'transient-disconnect' : 'session-changed');

    const trackedViewKey = resolveTrackedViewKey();
    const viewKeySwitched = trackedViewKey !== null && nextViewKey !== null && nextViewKey !== trackedViewKey;

    if (nextScope !== null) {
      if (!isSnapshotRevoked(attachedShell?.snapshot)) {
        revokedLocked = false;
      }
      hadActiveSession = true;
      if (viewKeySwitched || reason === 'session-changed') {
        lastViewKey = nextViewKey;
        handlers.onAbortInFlight?.('session-changed');
        handlers.onSessionEnded?.('session-changed');
        return;
      }
      if (nextViewKey !== null) {
        lastViewKey = nextViewKey;
      }
      return;
    }

    if (reason === 'revoked') {
      triggerRevokedOnce();
      return;
    }

    if (reason === 'signed-out') {
      triggerExplicitSignedOut(trackedViewKey);
      return;
    }

    // Always abort in-flight AI requests when scope disappears, while preserving the live circuit canvas.
    handlers.onAbortInFlight?.(reason);
    if (reason === 'session-changed' || (!retained && reason !== 'manual-disconnect')) {
      revokedLocked = false;
      lastViewKey = null;
      hadActiveSession = false;
      handlers.onSessionEnded?.('session-changed');
    } else {
      const preservedKey = nextViewKey ?? trackedViewKey;
      if (preservedKey !== null) {
        lastViewKey = preservedKey;
        hadActiveSession = true;
      }
    }
  };

  const onStateChange = (event: Event) => {
    const detail = (event as CustomEvent<{
      readonly snapshot?: NimiAppSessionSnapshot;
    }>).detail;
    const snapshot = detail?.snapshot ?? attachedShell?.snapshot;
    if (!snapshot) {
      return;
    }
    if (isSnapshotRevoked(snapshot)) {
      triggerRevokedOnce();
      return;
    }
    if (isExplicitSignedOutSnapshot(snapshot)) {
      triggerExplicitSignedOut(resolveTrackedViewKey());
      return;
    }
    if (snapshot.identity.status === 'signed-in') {
      hadActiveSession = true;
      if (snapshot.runtime.status === 'connected') {
        revokedLocked = false;
      }
    }
  };

  const onRevoked = () => {
    triggerRevokedOnce();
  };

  const attach = (shell: NimiShellElement) => {
    if (disposed || attachedShell === shell) return;
    attachedShell = shell;
    const initialSnapshot = shell.snapshot;
    const initialViewKey = resolveStableViewKey(shell, shell.scope);
    if (initialViewKey !== null) {
      lastViewKey = initialViewKey;
      hadActiveSession = true;
    } else if (initialSnapshot?.identity?.status === 'signed-in') {
      hadActiveSession = true;
    }
    if (isSnapshotRevoked(initialSnapshot)) {
      triggerRevokedOnce();
    }
    shell.addEventListener('nimi:scope-change', onScopeChange);
    shell.addEventListener('nimi:state-change', onStateChange);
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
      attachedShell.removeEventListener('nimi:state-change', onStateChange);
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
  const activeShell = request.shell ?? getNimiShell(request.root);
  const stableViewKey = resolveStableViewKey(activeShell, scope);
  if (stableViewKey !== null) {
    request.onScopeViewKey?.(stableViewKey);
  }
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
