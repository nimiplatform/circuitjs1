import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  NIMI_CONNECTION_REQUIRED_REASON_CODE,
  type NimiAppScope,
  type NimiAppSessionSnapshot,
  type NimiRequireRuntimeOptions,
  type NimiRequireRuntimeResult,
  type NimiShellElement,
} from '@nimiplatform/app-shell';
import type { NimiLocalAppTextTurnEvent, NimiLocalAppTextTurnInput } from '@nimiplatform/sdk/app';
import {
  CIRCUIT_AI_SLOT_ID,
  observeNimiShellLifecycle,
  resolveStableViewKey,
} from './circuitAiClient';
import { mountCircuitAiLab, type CircuitSimBridge } from './circuitAiDrawer';

const RC_NETLIST = [
  '$ 1 0.000005 10.20027730826997 50 5 50 5e-11',
  'v 160 288 160 160 0 1 60 5 0 0 0.5',
  'g 160 288 160 320 0',
  'r 160 160 320 160 0 1000',
  'c 320 160 320 288 0 0.00001 0',
  'g 320 288 320 320 0',
  'O 320 160 400 160 0',
].join('\n');

function createMockShell(): NimiShellElement {
  const el = document.createElement('nimi-shell') as unknown as NimiShellElement;
  document.body.appendChild(el);
  return el;
}

function createMockSim(initialCircuit = '<cir f="1"><r x1="0" y1="0" x2="64" y2="0" r="1000"/></cir>') {
  let currentCircuit = initialCircuit;
  const sim: CircuitSimBridge = {
    exportCircuit: vi.fn(() => currentCircuit),
    importCircuitFromText: vi.fn(async (text: string) => {
      currentCircuit = text;
    }),
    pushUndo: vi.fn(),
    setSimRunning: vi.fn(),
    showToast: vi.fn(),
    getElementCount: vi.fn(() => 6),
  };
  return { sim, getCurrentCircuit: () => currentCircuit };
}

function createFakeScope(
  streamHandler: (input: NimiLocalAppTextTurnInput) => {
    events: AsyncIterable<NimiLocalAppTextTurnEvent>;
    cancel: () => Promise<void>;
  },
  scopeController = new AbortController(),
  viewKey = 'test-view',
) {
  const streamTurn = vi.fn(async (input: NimiLocalAppTextTurnInput) => {
    const { events, cancel } = streamHandler(input);
    return {
      [Symbol.asyncIterator]: () => events[Symbol.asyncIterator](),
      cancel,
    };
  });

  const scope = {
    client: {
      ai: {
        text: {
          streamTurn,
        },
      },
    },
    features: { modelSettings: true },
    signal: scopeController.signal,
    viewKey,
  } as unknown as NimiAppScope;

  return { scope, scopeController, streamTurn };
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('CircuitJS1 Nimi AI Circuit Lab', () => {
  it('starts passively without calling requireNimiRuntime, keeps drawer closed, and exposes clean trigger', () => {
    const toolbar = document.createElement('div');
    document.body.appendChild(toolbar);
    const shell = createMockShell();
    const { sim } = createMockSim();
    const requireRuntime = vi.fn<(_opts?: NimiRequireRuntimeOptions) => Promise<NimiRequireRuntimeResult>>();

    const handle = mountCircuitAiLab({ toolbarEl: toolbar, sim, shell, requireRuntime });

    expect(requireRuntime).not.toHaveBeenCalled();
    expect(handle.isOpen()).toBe(false);
    expect(handle.drawerEl.hidden).toBe(true);
    expect(toolbar.querySelector('[data-testid="nimi-circuit-ai-btn"]')?.textContent).toBe('AI Lab');
    expect(handle.drawerEl.querySelector('nimi-model-pill')?.getAttribute('slot-id')).toBe(CIRCUIT_AI_SLOT_ID);

    handle.destroy();
  });

  it('handles connection-required quietly without mutating button copy or showing an error banner', async () => {
    const toolbar = document.createElement('div');
    document.body.appendChild(toolbar);
    const shell = createMockShell();
    const { sim } = createMockSim();
    const requireRuntime = vi.fn(async (): Promise<NimiRequireRuntimeResult> => ({
      ok: false,
      reason: 'disconnected',
      reasonCode: NIMI_CONNECTION_REQUIRED_REASON_CODE,
      prompted: true,
      slotId: CIRCUIT_AI_SLOT_ID,
    }));

    const handle = mountCircuitAiLab({ toolbarEl: toolbar, sim, shell, requireRuntime });
    handle.triggerButton.click();

    const prompt = handle.drawerEl.querySelector<HTMLTextAreaElement>('[data-testid="nimi-circuit-prompt"]')!;
    const runBtn = handle.drawerEl.querySelector<HTMLButtonElement>('[data-testid="nimi-circuit-run-btn"]')!;
    const feedback = handle.drawerEl.querySelector<HTMLElement>('.nimi-ai-feedback')!;

    prompt.value = 'Simple RC low-pass filter';
    runBtn.click();

    await vi.waitFor(() => expect(requireRuntime).toHaveBeenCalledTimes(1));
    expect(requireRuntime).toHaveBeenCalledWith(expect.objectContaining({
      action: 'ai',
      slotId: CIRCUIT_AI_SLOT_ID,
    }));
    expect(runBtn.textContent).toBe('Design Circuit');
    expect(feedback.hidden).toBe(true);

    handle.destroy();
  });

  it('streams a designed circuit, validates it, and loads it via real importCircuitFromText', async () => {
    const toolbar = document.createElement('div');
    document.body.appendChild(toolbar);
    const shell = createMockShell();
    const { sim, getCurrentCircuit } = createMockSim();

    const { scope, streamTurn } = createFakeScope(() => ({
      events: (async function* () {
        yield { type: 'delta', sequence: '1', itemIndex: 0, text: 'RC filter (~15.9 Hz):\n```circuitjs\n' } as NimiLocalAppTextTurnEvent;
        yield { type: 'delta', sequence: '2', itemIndex: 0, text: `${RC_NETLIST}\n\`\`\`` } as NimiLocalAppTextTurnEvent;
        yield { type: 'completed', sequence: '3', finishReason: 'stop' } as unknown as NimiLocalAppTextTurnEvent;
      })(),
      cancel: vi.fn(async () => {}),
    }));

    const requireRuntime = vi.fn(async (): Promise<NimiRequireRuntimeResult> => ({ ok: true, scope }));
    const handle = mountCircuitAiLab({ toolbarEl: toolbar, sim, shell, requireRuntime });
    handle.open();

    const prompt = handle.drawerEl.querySelector<HTMLTextAreaElement>('[data-testid="nimi-circuit-prompt"]')!;
    const runBtn = handle.drawerEl.querySelector<HTMLButtonElement>('[data-testid="nimi-circuit-run-btn"]')!;
    const applyBtn = handle.drawerEl.querySelector<HTMLButtonElement>('[data-testid="nimi-circuit-apply-btn"]')!;
    const output = handle.drawerEl.querySelector<HTMLElement>('[data-testid="nimi-circuit-output"]')!;

    prompt.value = 'RC low-pass filter 1kΩ 10µF 5V 60Hz';
    runBtn.click();

    await vi.waitFor(() => expect(applyBtn.disabled).toBe(false));
    expect(streamTurn).toHaveBeenCalledWith(expect.objectContaining({
      selection: { slotId: CIRCUIT_AI_SLOT_ID },
    }));
    expect(output.textContent).toContain('RC filter (~15.9 Hz)');

    applyBtn.click();
    await vi.waitFor(() => expect(sim.importCircuitFromText).toHaveBeenCalledTimes(1));
    expect(sim.pushUndo).toHaveBeenCalledTimes(1);
    expect(sim.importCircuitFromText).toHaveBeenCalledWith(RC_NETLIST, false);
    expect(sim.setSimRunning).toHaveBeenCalledWith(true);
    expect(getCurrentCircuit()).toBe(RC_NETLIST);

    handle.destroy();
  });

  it('explains the active canvas circuit in Explain Active Circuit mode', async () => {
    const toolbar = document.createElement('div');
    document.body.appendChild(toolbar);
    const shell = createMockShell();
    const activeXml = '<cir f="1"><v x1="160" y1="288" x2="160" y2="160"/><r x1="160" y1="160" x2="320" y2="160" r="1000"/></cir>';
    const { sim } = createMockSim(activeXml);

    const { scope, streamTurn } = createFakeScope(() => ({
      events: (async function* () {
        yield { type: 'delta', sequence: '1', itemIndex: 0, text: 'This circuit is a 1 kΩ resistive load driven by a voltage source.' } as NimiLocalAppTextTurnEvent;
        yield { type: 'completed', sequence: '2', finishReason: 'stop' } as unknown as NimiLocalAppTextTurnEvent;
      })(),
      cancel: vi.fn(async () => {}),
    }));

    const requireRuntime = vi.fn(async (): Promise<NimiRequireRuntimeResult> => ({ ok: true, scope }));
    const handle = mountCircuitAiLab({ toolbarEl: toolbar, sim, shell, requireRuntime });
    handle.open();

    handle.drawerEl.querySelector<HTMLButtonElement>('[data-testid="nimi-circuit-mode-explain"]')!.click();
    const runBtn = handle.drawerEl.querySelector<HTMLButtonElement>('[data-testid="nimi-circuit-run-btn"]')!;
    const output = handle.drawerEl.querySelector<HTMLElement>('[data-testid="nimi-circuit-output"]')!;

    expect(runBtn.textContent).toBe('Explain Circuit');
    runBtn.click();

    await vi.waitFor(() => expect(output.textContent).toContain('1 kΩ resistive load'));
    expect(sim.exportCircuit).toHaveBeenCalledTimes(1);
    const callArg = streamTurn.mock.calls[0]?.[0];
    expect(callArg?.messages[1]?.text).toContain(activeXml);

    handle.destroy();
  });

  it('cancels an in-flight stream cleanly via Cancel button and surfaces stream failure errors', async () => {
    const toolbar = document.createElement('div');
    document.body.appendChild(toolbar);
    const shell = createMockShell();
    const { sim } = createMockSim();

    const cancelSpy = vi.fn(async () => {});
    let releaseWait: (() => void) | null = null;
    const { scope } = createFakeScope(() => ({
      events: (async function* () {
        yield { type: 'delta', sequence: '1', itemIndex: 0, text: 'Partial output...' } as NimiLocalAppTextTurnEvent;
        await new Promise<void>((resolve) => { releaseWait = resolve; });
        yield { type: 'completed', sequence: '2', finishReason: 'stop' } as unknown as NimiLocalAppTextTurnEvent;
      })(),
      cancel: async () => {
        await cancelSpy();
        releaseWait?.();
      },
    }));

    const requireRuntime = vi.fn(async (): Promise<NimiRequireRuntimeResult> => ({ ok: true, scope }));
    const handle = mountCircuitAiLab({ toolbarEl: toolbar, sim, shell, requireRuntime });
    handle.open();

    const prompt = handle.drawerEl.querySelector<HTMLTextAreaElement>('[data-testid="nimi-circuit-prompt"]')!;
    const runBtn = handle.drawerEl.querySelector<HTMLButtonElement>('[data-testid="nimi-circuit-run-btn"]')!;
    const cancelBtn = handle.drawerEl.querySelector<HTMLButtonElement>('[data-testid="nimi-circuit-cancel-btn"]')!;
    const output = handle.drawerEl.querySelector<HTMLElement>('[data-testid="nimi-circuit-output"]')!;

    prompt.value = 'Op-amp gain 2';
    runBtn.click();

    await vi.waitFor(() => expect(output.textContent).toContain('Partial output...'));
    expect(cancelBtn.disabled).toBe(false);
    cancelBtn.click();

    await vi.waitFor(() => expect(cancelSpy).toHaveBeenCalled());
    await vi.waitFor(() => expect(runBtn.disabled).toBe(false));

    // Also verify stream failed event surfaces error feedback
    const failedScope = createFakeScope(() => ({
      events: (async function* () {
        yield { type: 'failed', sequence: '1', reasonCode: 'MODEL_UNAVAILABLE', actionHint: 'Model temporarily unavailable.' } as unknown as NimiLocalAppTextTurnEvent;
      })(),
      cancel: vi.fn(async () => {}),
    })).scope;
    requireRuntime.mockResolvedValueOnce({ ok: true, scope: failedScope });

    runBtn.click();
    const feedback = handle.drawerEl.querySelector<HTMLElement>('.nimi-ai-feedback')!;
    await vi.waitFor(() => expect(feedback.textContent).toContain('Model temporarily unavailable.'));

    handle.destroy();
  });

  it('preserves live circuit canvas and prompt on transient disconnect while aborting in-flight streams', async () => {
    const toolbar = document.createElement('div');
    document.body.appendChild(toolbar);
    const shell = createMockShell();
    const initialCircuit = '<cir f="1"><r x1="160" y1="160" x2="320" y2="160" r="470"/></cir>';
    const { sim, getCurrentCircuit } = createMockSim(initialCircuit);

    const cancelSpy = vi.fn(async () => {});
    let releaseWait: (() => void) | null = null;
    const { scope, scopeController } = createFakeScope(() => ({
      events: (async function* () {
        yield { type: 'delta', sequence: '1', itemIndex: 0, text: 'Designing...' } as NimiLocalAppTextTurnEvent;
        await new Promise<void>((resolve) => { releaseWait = resolve; });
        yield { type: 'completed', sequence: '2', finishReason: 'stop' } as unknown as NimiLocalAppTextTurnEvent;
      })(),
      cancel: async () => {
        await cancelSpy();
        releaseWait?.();
      },
    }));

    const requireRuntime = vi.fn(async (): Promise<NimiRequireRuntimeResult> => ({ ok: true, scope }));
    const handle = mountCircuitAiLab({ toolbarEl: toolbar, sim, shell, requireRuntime });
    handle.open();

    const prompt = handle.drawerEl.querySelector<HTMLTextAreaElement>('[data-testid="nimi-circuit-prompt"]')!;
    const runBtn = handle.drawerEl.querySelector<HTMLButtonElement>('[data-testid="nimi-circuit-run-btn"]')!;
    const output = handle.drawerEl.querySelector<HTMLElement>('[data-testid="nimi-circuit-output"]')!;

    prompt.value = 'Band-pass filter';
    runBtn.click();
    await vi.waitFor(() => expect(output.textContent).toContain('Designing...'));

    // Simulate transient disconnect (scope: null, retained: true)
    scopeController.abort();
    shell.dispatchEvent(new CustomEvent('nimi:scope-change', {
      detail: { scope: null, viewKey: 'test-view', retained: true, reason: 'transient-disconnect' },
    }));

    await vi.waitFor(() => expect(cancelSpy).toHaveBeenCalled());
    await vi.waitFor(() => expect(runBtn.disabled).toBe(false));

    // Active canvas, prompt, and streamed partial text stay intact on transient disconnect!
    expect(sim.importCircuitFromText).not.toHaveBeenCalled();
    expect(getCurrentCircuit()).toBe(initialCircuit);
    expect(prompt.value).toBe('Band-pass filter');
    expect(output.textContent).toContain('Designing...');

    // Explicit sign-out clears ephemeral AI output only, never the circuit canvas.
    shell.dispatchEvent(new CustomEvent('nimi:scope-change', {
      detail: { scope: null, viewKey: null, retained: false, reason: 'signed-out' },
    }));
    expect(output.textContent).toBe('');
    expect(getCurrentCircuit()).toBe(initialCircuit);

    handle.destroy();
  });

  it('clears previous account AI state on cross-account viewKey switch while preserving the live circuit', async () => {
    const toolbar = document.createElement('div');
    document.body.appendChild(toolbar);
    const shell = createMockShell();
    const initialCircuit = '<cir f="1"><r x1="160" y1="160" x2="320" y2="160" r="2200"/></cir>';
    const { sim, getCurrentCircuit } = createMockSim(initialCircuit);

    const { scope: scopeA } = createFakeScope(
      () => ({
        events: (async function* () {
          yield { type: 'delta', sequence: '1', itemIndex: 0, text: `Account A design:\n\`\`\`circuitjs\n${RC_NETLIST}\n\`\`\`` } as NimiLocalAppTextTurnEvent;
          yield { type: 'completed', sequence: '2', finishReason: 'stop' } as unknown as NimiLocalAppTextTurnEvent;
        })(),
        cancel: vi.fn(async () => {}),
      }),
      new AbortController(),
      'acct-a',
    );
    const { scope: scopeB } = createFakeScope(
      () => ({
        events: (async function* () {
          yield { type: 'completed', sequence: '1', finishReason: 'stop' } as unknown as NimiLocalAppTextTurnEvent;
        })(),
        cancel: vi.fn(async () => {}),
      }),
      new AbortController(),
      'acct-b',
    );

    const requireRuntime = vi.fn(async (): Promise<NimiRequireRuntimeResult> => ({ ok: true, scope: scopeA }));
    const handle = mountCircuitAiLab({ toolbarEl: toolbar, sim, shell, requireRuntime });
    handle.open();

    const prompt = handle.drawerEl.querySelector<HTMLTextAreaElement>('[data-testid="nimi-circuit-prompt"]')!;
    const runBtn = handle.drawerEl.querySelector<HTMLButtonElement>('[data-testid="nimi-circuit-run-btn"]')!;
    const applyBtn = handle.drawerEl.querySelector<HTMLButtonElement>('[data-testid="nimi-circuit-apply-btn"]')!;
    const output = handle.drawerEl.querySelector<HTMLElement>('[data-testid="nimi-circuit-output"]')!;
    const feedback = handle.drawerEl.querySelector<HTMLElement>('.nimi-ai-feedback')!;

    prompt.value = 'Account A RC filter';
    runBtn.click();
    await vi.waitFor(() => expect(applyBtn.disabled).toBe(false));
    expect(output.textContent).toContain('Account A design');
    expect(feedback.hidden).toBe(false);

    // Direct cross-account switch (scope !== null, viewKey changes from acct-a to acct-b)
    shell.dispatchEvent(new CustomEvent('nimi:scope-change', {
      detail: { scope: scopeB, viewKey: 'acct-b', retained: false, reason: 'connected' },
    }));

    expect(output.textContent).toBe('');
    expect(applyBtn.disabled).toBe(true);
    expect(feedback.hidden).toBe(true);
    expect(getCurrentCircuit()).toBe(initialCircuit);
    expect(sim.importCircuitFromText).not.toHaveBeenCalled();

    handle.destroy();
  });

  it('clears in-flight streams and revocation/error feedback cleanly on explicit signed-out without stale cancel notices', async () => {
    const toolbar = document.createElement('div');
    document.body.appendChild(toolbar);
    const shell = createMockShell();
    const initialCircuit = '<cir f="1"><r x1="160" y1="160" x2="320" y2="160" r="330"/></cir>';
    const { sim, getCurrentCircuit } = createMockSim(initialCircuit);

    const cancelSpy = vi.fn(async () => {});
    let releaseWait: (() => void) | null = null;
    const { scope } = createFakeScope(
      () => ({
        events: (async function* () {
          yield { type: 'delta', sequence: '1', itemIndex: 0, text: 'In-flight draft...' } as NimiLocalAppTextTurnEvent;
          await new Promise<void>((resolve) => { releaseWait = resolve; });
          yield { type: 'completed', sequence: '2', finishReason: 'stop' } as unknown as NimiLocalAppTextTurnEvent;
        })(),
        cancel: async () => {
          await cancelSpy();
          releaseWait?.();
        },
      }),
      new AbortController(),
      'acct-revoked',
    );

    const requireRuntime = vi.fn(async (): Promise<NimiRequireRuntimeResult> => ({ ok: true, scope }));
    const handle = mountCircuitAiLab({ toolbarEl: toolbar, sim, shell, requireRuntime });
    handle.open();

    const prompt = handle.drawerEl.querySelector<HTMLTextAreaElement>('[data-testid="nimi-circuit-prompt"]')!;
    const runBtn = handle.drawerEl.querySelector<HTMLButtonElement>('[data-testid="nimi-circuit-run-btn"]')!;
    const output = handle.drawerEl.querySelector<HTMLElement>('[data-testid="nimi-circuit-output"]')!;
    const feedback = handle.drawerEl.querySelector<HTMLElement>('.nimi-ai-feedback')!;

    prompt.value = 'Active filter';
    runBtn.click();
    await vi.waitFor(() => expect(output.textContent).toContain('In-flight draft...'));

    // Revocation followed by explicit sign-out
    shell.dispatchEvent(new CustomEvent('nimi:revoked', {
      detail: { reasonCode: 'RUNTIME_CLIENT_SOURCE_PAUSED' },
    }));
    shell.dispatchEvent(new CustomEvent('nimi:scope-change', {
      detail: { scope: null, viewKey: null, retained: false, reason: 'signed-out' },
    }));

    await vi.waitFor(() => expect(cancelSpy).toHaveBeenCalled());
    // Allow aborted turn microtasks to settle and verify no stale "Generation cancelled." banner appears
    await Promise.resolve();
    await Promise.resolve();

    expect(output.textContent).toBe('');
    expect(feedback.hidden).toBe(true);
    expect(runBtn.disabled).toBe(false);
    expect(getCurrentCircuit()).toBe(initialCircuit);

    handle.destroy();
  });

  it('preserves user work on manual disconnect and clears only if a different account reconnects', async () => {
    const toolbar = document.createElement('div');
    document.body.appendChild(toolbar);
    const shell = createMockShell();
    const initialCircuit = '<cir f="1"><r x1="160" y1="160" x2="320" y2="160" r="1000"/></cir>';
    const { sim, getCurrentCircuit } = createMockSim(initialCircuit);

    const { scope: scopeA } = createFakeScope(
      () => ({
        events: (async function* () {
          yield { type: 'delta', sequence: '1', itemIndex: 0, text: 'User A explanation' } as NimiLocalAppTextTurnEvent;
          yield { type: 'completed', sequence: '2', finishReason: 'stop' } as unknown as NimiLocalAppTextTurnEvent;
        })(),
        cancel: vi.fn(async () => {}),
      }),
      new AbortController(),
      'acct-a',
    );
    const { scope: scopeB } = createFakeScope(
      () => ({
        events: (async function* () {
          yield { type: 'completed', sequence: '1', finishReason: 'stop' } as unknown as NimiLocalAppTextTurnEvent;
        })(),
        cancel: vi.fn(async () => {}),
      }),
      new AbortController(),
      'acct-b',
    );

    const requireRuntime = vi.fn(async (): Promise<NimiRequireRuntimeResult> => ({ ok: true, scope: scopeA }));
    const handle = mountCircuitAiLab({ toolbarEl: toolbar, sim, shell, requireRuntime });
    handle.open();
    handle.setMode('explain');

    const runBtn = handle.drawerEl.querySelector<HTMLButtonElement>('[data-testid="nimi-circuit-run-btn"]')!;
    const output = handle.drawerEl.querySelector<HTMLElement>('[data-testid="nimi-circuit-output"]')!;

    runBtn.click();
    await vi.waitFor(() => expect(output.textContent).toContain('User A explanation'));

    // Manual disconnect preserves local output and canvas
    shell.dispatchEvent(new CustomEvent('nimi:scope-change', {
      detail: { scope: null, viewKey: null, retained: false, reason: 'manual-disconnect' },
    }));
    expect(output.textContent).toContain('User A explanation');
    expect(getCurrentCircuit()).toBe(initialCircuit);

    // Same account reconnect preserves output
    shell.dispatchEvent(new CustomEvent('nimi:scope-change', {
      detail: { scope: scopeA, viewKey: 'acct-a', retained: false, reason: 'connected' },
    }));
    expect(output.textContent).toContain('User A explanation');

    // Different account connect clears Account A's ephemeral output while preserving canvas
    shell.dispatchEvent(new CustomEvent('nimi:scope-change', {
      detail: { scope: scopeB, viewKey: 'acct-b', retained: false, reason: 'connected' },
    }));
    expect(output.textContent).toBe('');
    expect(getCurrentCircuit()).toBe(initialCircuit);

    handle.destroy();
  });

  it('prefers stable view.viewKey over rotating per-connection scope.viewKey across attach, AI runs, and transient reconnect', async () => {
    const toolbar = document.createElement('div');
    document.body.appendChild(toolbar);
    const shell = createMockShell();
    const initialCircuit = '<cir f="1"><r x1="160" y1="160" x2="320" y2="160" r="1000"/></cir>';
    const { sim } = createMockSim(initialCircuit);

    const { scope: scopeConn1, scopeController: conn1Ctrl } = createFakeScope(
      () => ({
        events: (async function* () {
          yield { type: 'delta', sequence: '1', itemIndex: 0, text: `Design v1:\n\`\`\`circuitjs\n${RC_NETLIST}\n\`\`\`` } as NimiLocalAppTextTurnEvent;
          yield { type: 'completed', sequence: '2', finishReason: 'stop' } as unknown as NimiLocalAppTextTurnEvent;
        })(),
        cancel: vi.fn(async () => {}),
      }),
      new AbortController(),
      'connection-1',
    );
    const { scope: scopeConn2 } = createFakeScope(
      () => ({
        events: (async function* () {
          yield { type: 'delta', sequence: '1', itemIndex: 0, text: `Design v2:\n\`\`\`circuitjs\n${RC_NETLIST}\n\`\`\`` } as NimiLocalAppTextTurnEvent;
          yield { type: 'completed', sequence: '2', finishReason: 'stop' } as unknown as NimiLocalAppTextTurnEvent;
        })(),
        cancel: vi.fn(async () => {}),
      }),
      new AbortController(),
      'connection-2',
    );

    const identityController = new AbortController();
    const mutableShell = shell as unknown as {
      scope: NimiAppScope | null;
      snapshot: NimiAppSessionSnapshot;
    };
    mutableShell.scope = scopeConn1;
    mutableShell.snapshot = {
      webView: null,
      pendingRevocation: false,
      identity: { status: 'signed-in', user: { displayName: 'Alice', accountId: 'acct-1' }, viewKey: 'acct-1', signal: identityController.signal },
      runtime: { status: 'connected', scope: scopeConn1 },
      busy: 'none',
      issue: null,
      revoked: false,
      view: { viewKey: 'web-1-1', scope: scopeConn1 },
    };

    expect(resolveStableViewKey(shell, scopeConn1)).toBe('web-1-1');

    const onSessionEnded = vi.fn();
    const stopDirectObserver = observeNimiShellLifecycle({ onSessionEnded }, { shell });

    const requireRuntime = vi
      .fn<(_opts?: NimiRequireRuntimeOptions) => Promise<NimiRequireRuntimeResult>>()
      .mockResolvedValueOnce({ ok: true, scope: scopeConn1 })
      .mockResolvedValueOnce({ ok: true, scope: scopeConn2 });

    const handle = mountCircuitAiLab({ toolbarEl: toolbar, sim, shell, requireRuntime });
    handle.open();

    const prompt = handle.drawerEl.querySelector<HTMLTextAreaElement>('[data-testid="nimi-circuit-prompt"]')!;
    const runBtn = handle.drawerEl.querySelector<HTMLButtonElement>('[data-testid="nimi-circuit-run-btn"]')!;
    const applyBtn = handle.drawerEl.querySelector<HTMLButtonElement>('[data-testid="nimi-circuit-apply-btn"]')!;
    const output = handle.drawerEl.querySelector<HTMLElement>('[data-testid="nimi-circuit-output"]')!;

    prompt.value = 'RC filter';
    runBtn.click();
    await vi.waitFor(() => expect(applyBtn.disabled).toBe(false));
    expect(output.textContent).toContain('Design v1');

    // Transient disconnect: view.viewKey remains 'web-1-1'
    conn1Ctrl.abort();
    mutableShell.scope = null;
    mutableShell.snapshot = {
      webView: null,
      pendingRevocation: false,
      identity: { status: 'signed-in', user: { displayName: 'Alice', accountId: 'acct-1' }, viewKey: 'acct-1', signal: identityController.signal },
      runtime: { status: 'recovering' },
      busy: 'none',
      issue: null,
      revoked: false,
      view: { viewKey: 'web-1-1', scope: null },
    };
    shell.dispatchEvent(new CustomEvent('nimi:scope-change', {
      detail: { scope: null, viewKey: 'web-1-1', retained: true, reason: 'transient-disconnect' },
    }));
    shell.dispatchEvent(new CustomEvent('nimi:state-change', {
      detail: { snapshot: mutableShell.snapshot },
    }));

    // Reconnect with new per-connection scope.viewKey ('connection-2'), same stable view.viewKey ('web-1-1')
    mutableShell.scope = scopeConn2;
    mutableShell.snapshot = {
      webView: null,
      pendingRevocation: false,
      identity: { status: 'signed-in', user: { displayName: 'Alice', accountId: 'acct-1' }, viewKey: 'acct-1', signal: identityController.signal },
      runtime: { status: 'connected', scope: scopeConn2 },
      busy: 'none',
      issue: null,
      revoked: false,
      view: { viewKey: 'web-1-1', scope: scopeConn2 },
    };
    shell.dispatchEvent(new CustomEvent('nimi:scope-change', {
      detail: { scope: scopeConn2, viewKey: 'web-1-1', retained: true, reason: 'connected' },
    }));
    shell.dispatchEvent(new CustomEvent('nimi:state-change', {
      detail: { snapshot: mutableShell.snapshot },
    }));

    // Zero false session-changed reset: prior AI output and Load on Canvas stay intact!
    expect(onSessionEnded).not.toHaveBeenCalled();
    expect(output.textContent).toContain('Design v1');
    expect(applyBtn.disabled).toBe(false);

    // Subsequent AI run with scopeConn2 ('connection-2') also resolves stable 'web-1-1' cleanly
    runBtn.click();
    await vi.waitFor(() => expect(output.textContent).toContain('Design v2'));
    expect(onSessionEnded).not.toHaveBeenCalled();

    stopDirectObserver();
    handle.destroy();
  });

  it('clears Account A drawer output and pendingCircuit on manual-disconnect followed by nimi:state-change-only explicit signed-out', async () => {
    const toolbar = document.createElement('div');
    document.body.appendChild(toolbar);
    const shell = createMockShell();
    const initialCircuit = '<cir f="1"><r x1="160" y1="160" x2="320" y2="160" r="4700"/></cir>';
    const { sim, getCurrentCircuit } = createMockSim(initialCircuit);

    const { scope: scopeA } = createFakeScope(
      () => ({
        events: (async function* () {
          yield { type: 'delta', sequence: '1', itemIndex: 0, text: `Account A circuit:\n\`\`\`circuitjs\n${RC_NETLIST}\n\`\`\`` } as NimiLocalAppTextTurnEvent;
          yield { type: 'completed', sequence: '2', finishReason: 'stop' } as unknown as NimiLocalAppTextTurnEvent;
        })(),
        cancel: vi.fn(async () => {}),
      }),
      new AbortController(),
      'connection-a',
    );

    const identityController = new AbortController();
    const mutableShell = shell as unknown as {
      scope: NimiAppScope | null;
      snapshot: NimiAppSessionSnapshot;
    };
    mutableShell.scope = scopeA;
    mutableShell.snapshot = {
      webView: null,
      pendingRevocation: false,
      identity: { status: 'signed-in', user: { displayName: 'Alice', accountId: 'acct-a' }, viewKey: 'acct-a', signal: identityController.signal },
      runtime: { status: 'connected', scope: scopeA },
      busy: 'none',
      issue: null,
      revoked: false,
      view: { viewKey: 'web-a-1', scope: scopeA },
    };

    const requireRuntime = vi.fn(async (): Promise<NimiRequireRuntimeResult> => ({ ok: true, scope: scopeA }));
    const handle = mountCircuitAiLab({ toolbarEl: toolbar, sim, shell, requireRuntime });
    handle.open();

    const prompt = handle.drawerEl.querySelector<HTMLTextAreaElement>('[data-testid="nimi-circuit-prompt"]')!;
    const runBtn = handle.drawerEl.querySelector<HTMLButtonElement>('[data-testid="nimi-circuit-run-btn"]')!;
    const applyBtn = handle.drawerEl.querySelector<HTMLButtonElement>('[data-testid="nimi-circuit-apply-btn"]')!;
    const output = handle.drawerEl.querySelector<HTMLElement>('[data-testid="nimi-circuit-output"]')!;
    const feedback = handle.drawerEl.querySelector<HTMLElement>('.nimi-ai-feedback')!;

    prompt.value = 'RC low-pass';
    runBtn.click();
    await vi.waitFor(() => expect(applyBtn.disabled).toBe(false));
    expect(output.textContent).toContain('Account A circuit');

    // Step 1: manual-disconnect clears shell scope/view while preserving drawer output
    mutableShell.scope = null;
    mutableShell.snapshot = {
      webView: null,
      pendingRevocation: false,
      identity: { status: 'signed-in', user: { displayName: 'Alice', accountId: 'acct-a' }, viewKey: 'acct-a', signal: identityController.signal },
      runtime: { status: 'disconnected', reason: 'manual-disconnect' },
      busy: 'none',
      issue: null,
      revoked: false,
      view: null,
    };
    shell.dispatchEvent(new CustomEvent('nimi:scope-change', {
      detail: { scope: null, viewKey: null, retained: false, reason: 'manual-disconnect' },
    }));
    shell.dispatchEvent(new CustomEvent('nimi:state-change', {
      detail: { snapshot: mutableShell.snapshot },
    }));
    expect(output.textContent).toContain('Account A circuit');
    expect(applyBtn.disabled).toBe(false);

    // Step 2: explicit sign-out while already disconnected emits ONLY nimi:state-change (no nimi:scope-change)
    mutableShell.snapshot = {
      webView: null,
      pendingRevocation: false,
      identity: { status: 'signed-out' },
      runtime: { status: 'disconnected', reason: 'signed-out' },
      busy: 'none',
      issue: null,
      revoked: false,
      view: null,
    };
    shell.dispatchEvent(new CustomEvent('nimi:state-change', {
      detail: { snapshot: mutableShell.snapshot },
    }));

    expect(output.textContent).toBe('');
    expect(applyBtn.disabled).toBe(true);
    expect(feedback.hidden).toBe(true);
    expect(getCurrentCircuit()).toBe(initialCircuit);

    handle.destroy();
  });

  it('deduplicates same-tick 0.27 revocation events and clears the revocation latch on explicit signed-out', () => {
    const shell = createMockShell();
    const identityController = new AbortController();
    const { scope } = createFakeScope(() => ({
      events: (async function* () {})(),
      cancel: vi.fn(async () => {}),
    }), new AbortController(), 'connection-1');

    const mutableShell = shell as unknown as {
      scope: NimiAppScope | null;
      snapshot: NimiAppSessionSnapshot;
    };
    mutableShell.scope = scope;
    mutableShell.snapshot = {
      webView: null,
      pendingRevocation: false,
      identity: { status: 'signed-in', user: { displayName: 'Alice', accountId: 'acct-1' }, viewKey: 'acct-1', signal: identityController.signal },
      runtime: { status: 'connected', scope },
      busy: 'none',
      issue: null,
      revoked: false,
      view: { viewKey: 'web-1-1', scope },
    };

    const onSessionEnded = vi.fn();
    const onAbortInFlight = vi.fn();
    const stop = observeNimiShellLifecycle({ onSessionEnded, onAbortInFlight }, { shell });

    // Revocation burst: nimi:revoked -> nimi:scope-change(revoked) -> nimi:state-change(revoked: true)
    const revokedSnapshot: NimiAppSessionSnapshot = {
      webView: null,
      pendingRevocation: false,
      identity: { status: 'signed-out' },
      runtime: { status: 'disconnected' },
      busy: 'none',
      issue: { area: 'runtime', message: 'Paused', reasonCode: 'RUNTIME_CLIENT_SOURCE_PAUSED' },
      revoked: true,
      view: null,
    };
    mutableShell.scope = null;
    mutableShell.snapshot = revokedSnapshot;

    shell.dispatchEvent(new CustomEvent('nimi:revoked', {
      detail: { reasonCode: 'RUNTIME_CLIENT_SOURCE_PAUSED' },
    }));
    shell.dispatchEvent(new CustomEvent('nimi:scope-change', {
      detail: { scope: null, viewKey: null, retained: false, reason: 'revoked' },
    }));
    shell.dispatchEvent(new CustomEvent('nimi:state-change', {
      detail: { snapshot: revokedSnapshot },
    }));

    // onSessionEnded('revoked') fires exactly ONCE across the 3-event burst
    expect(onSessionEnded).toHaveBeenCalledTimes(1);
    expect(onSessionEnded).toHaveBeenNthCalledWith(1, 'revoked');

    // Explicit sign-out via nimi:state-change clears the revocation latch and fires onSessionEnded('signed-out') ONCE
    const signedOutSnapshot: NimiAppSessionSnapshot = {
      webView: null,
      pendingRevocation: false,
      identity: { status: 'signed-out' },
      runtime: { status: 'disconnected', reason: 'signed-out' },
      busy: 'none',
      issue: null,
      revoked: false,
      view: null,
    };
    mutableShell.snapshot = signedOutSnapshot;
    shell.dispatchEvent(new CustomEvent('nimi:state-change', {
      detail: { snapshot: signedOutSnapshot },
    }));
    // Redundant signed-out state-change does not double-fire
    shell.dispatchEvent(new CustomEvent('nimi:state-change', {
      detail: { snapshot: signedOutSnapshot },
    }));

    expect(onSessionEnded).toHaveBeenCalledTimes(2);
    expect(onSessionEnded).toHaveBeenNthCalledWith(2, 'signed-out');

    // Because the latch was cleared, a later fresh revocation fires again
    mutableShell.snapshot = revokedSnapshot;
    shell.dispatchEvent(new CustomEvent('nimi:revoked', {
      detail: { reasonCode: 'RUNTIME_CLIENT_SOURCE_PAUSED' },
    }));
    expect(onSessionEnded).toHaveBeenCalledTimes(3);
    expect(onSessionEnded).toHaveBeenNthCalledWith(3, 'revoked');

    stop();
  });

  it('captures pendingCircuit safely across async importCircuitFromText if onSessionEnded fires mid-load', async () => {
    const toolbar = document.createElement('div');
    document.body.appendChild(toolbar);
    const shell = createMockShell();

    let resolveImport: (() => void) | null = null;
    const sim: CircuitSimBridge = {
      exportCircuit: vi.fn(() => ''),
      importCircuitFromText: vi.fn(
        () => new Promise<void>((resolve) => { resolveImport = resolve; }),
      ),
      pushUndo: vi.fn(),
      setSimRunning: vi.fn(),
      showToast: vi.fn(),
      getElementCount: vi.fn(() => 6),
    };

    const { scope } = createFakeScope(() => ({
      events: (async function* () {
        yield { type: 'delta', sequence: '1', itemIndex: 0, text: `\`\`\`circuitjs\n${RC_NETLIST}\n\`\`\`` } as NimiLocalAppTextTurnEvent;
        yield { type: 'completed', sequence: '2', finishReason: 'stop' } as unknown as NimiLocalAppTextTurnEvent;
      })(),
      cancel: vi.fn(async () => {}),
    }));

    const requireRuntime = vi.fn(async (): Promise<NimiRequireRuntimeResult> => ({ ok: true, scope }));
    const handle = mountCircuitAiLab({ toolbarEl: toolbar, sim, shell, requireRuntime });
    handle.open();

    const prompt = handle.drawerEl.querySelector<HTMLTextAreaElement>('[data-testid="nimi-circuit-prompt"]')!;
    const runBtn = handle.drawerEl.querySelector<HTMLButtonElement>('[data-testid="nimi-circuit-run-btn"]')!;
    const applyBtn = handle.drawerEl.querySelector<HTMLButtonElement>('[data-testid="nimi-circuit-apply-btn"]')!;
    const feedback = handle.drawerEl.querySelector<HTMLElement>('.nimi-ai-feedback')!;

    prompt.value = 'RC filter';
    runBtn.click();
    await vi.waitFor(() => expect(applyBtn.disabled).toBe(false));

    // Start async canvas load, then sign out before import finishes
    applyBtn.click();
    await vi.waitFor(() => expect(sim.importCircuitFromText).toHaveBeenCalledTimes(1));

    shell.dispatchEvent(new CustomEvent('nimi:scope-change', {
      detail: { scope: null, viewKey: null, retained: false, reason: 'signed-out' },
    }));
    expect(feedback.hidden).toBe(true);

    // Resolve the pending import: must NOT throw TypeError or render stale feedback/toast
    resolveImport?.();
    await Promise.resolve();
    await Promise.resolve();

    expect(sim.setSimRunning).toHaveBeenCalledWith(true);
    expect(sim.showToast).not.toHaveBeenCalled();
    expect(feedback.hidden).toBe(true);
    expect(applyBtn.disabled).toBe(true);

    handle.destroy();
  });
});
