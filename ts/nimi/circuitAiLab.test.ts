import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  NIMI_CONNECTION_REQUIRED_REASON_CODE,
  type NimiAppScope,
  type NimiRequireRuntimeOptions,
  type NimiRequireRuntimeResult,
  type NimiShellElement,
} from '@nimiplatform/app-shell';
import type { NimiLocalAppTextTurnEvent, NimiLocalAppTextTurnInput } from '@nimiplatform/sdk/app';
import { CIRCUIT_AI_SLOT_ID } from './circuitAiClient';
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
    viewKey: 'test-view',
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
});
