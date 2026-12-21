import type { NimiRequireRuntimeOptions, NimiRequireRuntimeResult, NimiShellElement } from '@nimiplatform/app-shell';
import {
  CIRCUIT_AI_SLOT_ID,
  observeNimiShellLifecycle,
  runCircuitAiTurn,
  type CircuitAiMode,
} from './circuitAiClient';
import type { ValidatedCircuitNetlist } from './circuitNetlist';
import './circuitAiLab.css';

export interface CircuitSimBridge {
  exportCircuit(): string;
  importCircuitFromText(circuitText: string, subcircuitsOnly?: boolean): Promise<void>;
  pushUndo?(): void;
  setSimRunning?(running: boolean): void;
  showToast?(message: string): void;
  getElementCount?(): number;
}

export interface CircuitAiLabOptions {
  readonly toolbarEl: HTMLElement;
  readonly sim: CircuitSimBridge;
  readonly container?: HTMLElement;
  readonly shell?: NimiShellElement | null;
  readonly requireRuntime?: (options?: NimiRequireRuntimeOptions) => Promise<NimiRequireRuntimeResult>;
}

export interface CircuitAiLabHandle {
  readonly triggerButton: HTMLButtonElement;
  readonly drawerEl: HTMLElement;
  open(): void;
  close(): void;
  isOpen(): boolean;
  setMode(mode: CircuitAiMode): void;
  destroy(): void;
}

const DESIGN_PRESETS: readonly { readonly label: string; readonly prompt: string }[] = [
  {
    label: 'RC Low-Pass Filter',
    prompt: 'RC low-pass filter with 1kΩ resistor and 10µF capacitor driven by a 5V 60Hz AC source with an analog output probe.',
  },
  {
    label: 'Op-Amp 2× Gain',
    prompt: 'Non-inverting Op-Amp amplifier with voltage gain of 2 using 1kΩ and 1kΩ resistors, 1V 60Hz AC input, and output probe.',
  },
  {
    label: '555 LED Blinker',
    prompt: '555 timer astable oscillator blinking an LED with a current-limiting resistor powered by a 5V DC rail and ground.',
  },
];

const AI_SPARK_SVG = `<svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M8 1.5L9.7 5.8L14 7.5L9.7 9.2L8 13.5L6.3 9.2L2 7.5L6.3 5.8L8 1.5Z" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>`;

export function mountCircuitAiLab(options: CircuitAiLabOptions): CircuitAiLabHandle {
  const hostContainer = options.container ?? document.body;

  // One native-styled trigger button on CircuitJS1's toolbar (never rewrites label on Nimi state).
  const triggerButton = document.createElement('button');
  triggerButton.type = 'button';
  triggerButton.className = 'nimi-ai-trigger';
  triggerButton.setAttribute('data-testid', 'nimi-circuit-ai-btn');
  triggerButton.setAttribute('aria-expanded', 'false');
  triggerButton.setAttribute('aria-controls', 'nimi-circuit-lab-drawer');
  triggerButton.title = 'AI Circuit Lab';
  triggerButton.innerHTML = `${AI_SPARK_SVG}<span>AI Lab</span>`;
  triggerButton.addEventListener('mousedown', (event) => {
    event.preventDefault();
  });
  options.toolbarEl.appendChild(triggerButton);

  // Collapsible side drawer (closed by default; sibling of layoutPanel and <nimi-shell>).
  const drawerEl = document.createElement('aside');
  drawerEl.id = 'nimi-circuit-lab-drawer';
  drawerEl.className = 'nimi-ai-drawer';
  drawerEl.setAttribute('role', 'complementary');
  drawerEl.setAttribute('aria-label', 'AI Circuit Lab');
  drawerEl.hidden = true;

  // Prevent CircuitJS1 document-level keyboard shortcuts while interacting inside the drawer.
  const stopCanvasKeyLeak = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      close();
      return;
    }
    event.stopPropagation();
  };
  drawerEl.addEventListener('keydown', stopCanvasKeyLeak);
  drawerEl.addEventListener('keypress', stopCanvasKeyLeak);
  drawerEl.addEventListener('keyup', (event) => event.stopPropagation());

  // Header
  const headerEl = document.createElement('div');
  headerEl.className = 'nimi-ai-header';

  const titleWrap = document.createElement('div');
  titleWrap.className = 'nimi-ai-title-wrap';
  const titleEl = document.createElement('h2');
  titleEl.className = 'nimi-ai-title';
  titleEl.textContent = 'AI Circuit Lab';
  titleWrap.appendChild(titleEl);

  const modelPillWrap = document.createElement('div');
  modelPillWrap.className = 'nimi-ai-pill-wrap';
  const modelPill = document.createElement('nimi-model-pill');
  modelPill.setAttribute('slot-id', CIRCUIT_AI_SLOT_ID);
  modelPillWrap.appendChild(modelPill);

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'nimi-ai-close';
  closeBtn.setAttribute('aria-label', 'Close AI Circuit Lab');
  closeBtn.textContent = '×';
  closeBtn.addEventListener('click', () => close());

  headerEl.appendChild(titleWrap);
  headerEl.appendChild(modelPillWrap);
  headerEl.appendChild(closeBtn);
  drawerEl.appendChild(headerEl);

  // Mode Tabs
  const modeBar = document.createElement('div');
  modeBar.className = 'nimi-ai-tabs';
  modeBar.setAttribute('role', 'tablist');

  const designTab = document.createElement('button');
  designTab.type = 'button';
  designTab.className = 'nimi-ai-tab active';
  designTab.setAttribute('role', 'tab');
  designTab.setAttribute('aria-selected', 'true');
  designTab.setAttribute('data-testid', 'nimi-circuit-mode-design');
  designTab.textContent = 'Design Circuit';

  const explainTab = document.createElement('button');
  explainTab.type = 'button';
  explainTab.className = 'nimi-ai-tab';
  explainTab.setAttribute('role', 'tab');
  explainTab.setAttribute('aria-selected', 'false');
  explainTab.setAttribute('data-testid', 'nimi-circuit-mode-explain');
  explainTab.textContent = 'Explain Active Circuit';

  modeBar.appendChild(designTab);
  modeBar.appendChild(explainTab);
  drawerEl.appendChild(modeBar);

  // Body container
  const bodyEl = document.createElement('div');
  bodyEl.className = 'nimi-ai-body';

  // Quick example chips (Design mode)
  const presetsEl = document.createElement('div');
  presetsEl.className = 'nimi-ai-presets';
  for (const preset of DESIGN_PRESETS) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'nimi-ai-chip';
    chip.textContent = preset.label;
    chip.addEventListener('click', () => {
      promptEl.value = preset.prompt;
      promptEl.focus();
    });
    presetsEl.appendChild(chip);
  }
  bodyEl.appendChild(presetsEl);

  // Prompt input
  const promptEl = document.createElement('textarea');
  promptEl.className = 'nimi-ai-prompt';
  promptEl.setAttribute('data-testid', 'nimi-circuit-prompt');
  promptEl.rows = 3;
  promptEl.spellcheck = true;
  bodyEl.appendChild(promptEl);

  // Action buttons row
  const actionsEl = document.createElement('div');
  actionsEl.className = 'nimi-ai-actions';

  const runBtn = document.createElement('button');
  runBtn.type = 'button';
  runBtn.className = 'nimi-ai-btn nimi-ai-btn-primary';
  runBtn.setAttribute('data-testid', 'nimi-circuit-run-btn');
  runBtn.textContent = 'Design Circuit';

  const cancelBtn = document.createElement('button');
  cancelBtn.type = 'button';
  cancelBtn.className = 'nimi-ai-btn nimi-ai-btn-secondary';
  cancelBtn.setAttribute('data-testid', 'nimi-circuit-cancel-btn');
  cancelBtn.textContent = 'Cancel';
  cancelBtn.disabled = true;

  const applyBtn = document.createElement('button');
  applyBtn.type = 'button';
  applyBtn.className = 'nimi-ai-btn nimi-ai-btn-apply';
  applyBtn.setAttribute('data-testid', 'nimi-circuit-apply-btn');
  applyBtn.textContent = 'Load on Canvas';
  applyBtn.disabled = true;

  actionsEl.appendChild(runBtn);
  actionsEl.appendChild(cancelBtn);
  actionsEl.appendChild(applyBtn);
  bodyEl.appendChild(actionsEl);

  // Validation / inline error strip (hidden unless relevant to an AI turn)
  const feedbackEl = document.createElement('div');
  feedbackEl.className = 'nimi-ai-feedback';
  feedbackEl.hidden = true;
  bodyEl.appendChild(feedbackEl);

  // Streamed output area
  const outputEl = document.createElement('pre');
  outputEl.className = 'nimi-ai-output';
  outputEl.setAttribute('data-testid', 'nimi-circuit-output');
  outputEl.setAttribute('aria-live', 'polite');
  bodyEl.appendChild(outputEl);

  drawerEl.appendChild(bodyEl);
  hostContainer.appendChild(drawerEl);

  // State
  let openState = false;
  let currentMode: CircuitAiMode = 'design';
  let running = false;
  let activeController: AbortController | null = null;
  let pendingCircuit: ValidatedCircuitNetlist | null = null;
  let sessionEpoch = 0;
  let lastSessionViewKey: string | null = null;

  function setFeedback(kind: 'none' | 'ok' | 'warn' | 'error', text = ''): void {
    if (kind === 'none' || !text) {
      feedbackEl.hidden = true;
      feedbackEl.textContent = '';
      feedbackEl.className = 'nimi-ai-feedback';
      return;
    }
    feedbackEl.hidden = false;
    feedbackEl.textContent = text;
    feedbackEl.className = `nimi-ai-feedback nimi-ai-feedback--${kind}`;
  }

  function updateControls(): void {
    runBtn.disabled = running;
    cancelBtn.disabled = !running;
    applyBtn.disabled = running || pendingCircuit === null;
    runBtn.textContent = currentMode === 'design' ? 'Design Circuit' : 'Explain Circuit';
    presetsEl.hidden = currentMode !== 'design';
    promptEl.placeholder = currentMode === 'design'
      ? 'Describe a circuit (e.g., RC low-pass filter with 1kΩ resistor and 10µF capacitor driven by 5V 60Hz AC)...'
      : 'Optional question about the active circuit (or leave blank for a full topology & voltage walkthrough)...';
  }

  function setMode(mode: CircuitAiMode): void {
    currentMode = mode;
    designTab.classList.toggle('active', mode === 'design');
    designTab.setAttribute('aria-selected', String(mode === 'design'));
    explainTab.classList.toggle('active', mode === 'explain');
    explainTab.setAttribute('aria-selected', String(mode === 'explain'));
    if (mode === 'explain') {
      pendingCircuit = null;
      setFeedback('none');
    }
    updateControls();
  }

  function open(): void {
    openState = true;
    drawerEl.hidden = false;
    triggerButton.classList.add('active');
    triggerButton.setAttribute('aria-expanded', 'true');
    promptEl.focus();
  }

  function close(): void {
    openState = false;
    drawerEl.hidden = true;
    triggerButton.classList.remove('active');
    triggerButton.setAttribute('aria-expanded', 'false');
  }

  function abortActiveRun(): void {
    if (activeController && !activeController.signal.aborted) {
      activeController.abort();
    }
  }

  async function executeRun(): Promise<void> {
    if (running) return;
    const prompt = promptEl.value.trim();

    if (currentMode === 'design' && !prompt) {
      setFeedback('error', 'Describe the circuit you want to design first.');
      promptEl.focus();
      return;
    }

    const activeCircuitText = currentMode === 'explain' ? options.sim.exportCircuit() : undefined;
    if (currentMode === 'explain' && (!activeCircuitText || !activeCircuitText.trim())) {
      setFeedback('error', 'The circuit canvas is empty. Place or load a circuit first.');
      return;
    }

    const controller = new AbortController();
    const runEpoch = sessionEpoch;
    activeController = controller;
    running = true;
    pendingCircuit = null;
    outputEl.textContent = '';
    setFeedback('none');
    updateControls();

    try {
      const result = await runCircuitAiTurn({
        mode: currentMode,
        prompt,
        activeCircuitText,
        signal: controller.signal,
        shell: options.shell,
        requireRuntime: options.requireRuntime,
        onScopeViewKey: (viewKey) => {
          if (runEpoch !== sessionEpoch) return;
          if (lastSessionViewKey !== null && lastSessionViewKey !== viewKey) {
            outputEl.textContent = '';
            pendingCircuit = null;
            setFeedback('none');
          }
          lastSessionViewKey = viewKey;
        },
        onDelta: (_delta, fullText) => {
          if (runEpoch !== sessionEpoch || controller.signal.aborted) return;
          outputEl.textContent = fullText;
          outputEl.scrollTop = outputEl.scrollHeight;
        },
      });

      if (runEpoch !== sessionEpoch) {
        return;
      }

      if (result.status === 'connection-required') {
        if (!result.prompted) {
          if (result.reason === 'connecting') {
            setFeedback('warn', 'Connecting to Nimi Runtime… Try again in a moment.');
          } else if (result.reason === 'unavailable' || result.reason === 'shell-unavailable') {
            setFeedback('error', 'Nimi Runtime is currently unavailable.');
          }
        }
        // When Nimi Center opens (`prompted: true`), stay quiet so there is no redundant error banner or button rewrite.
        return;
      }

      if (result.status === 'cancelled') {
        if (!outputEl.textContent) {
          setFeedback('warn', 'Generation cancelled.');
        } else {
          setFeedback('warn', 'Generation stopped.');
        }
        return;
      }

      if (result.status === 'error') {
        setFeedback('error', result.message);
        return;
      }

      outputEl.textContent = result.text;

      if (currentMode === 'design' && result.validation) {
        const validation = result.validation;
        if (validation.ok) {
          pendingCircuit = validation.value;
          const warnSuffix = validation.value.warnings.length > 0
            ? ` (${validation.value.warnings.join(' ')})`
            : '';
          setFeedback(
            'ok',
            `Validated CircuitJS1 netlist: ${validation.value.elementCount} elements ready.${warnSuffix}`,
          );
        } else {
          pendingCircuit = null;
          const reason = 'error' in validation ? validation.error : 'Invalid netlist.';
          setFeedback('warn', `Could not validate netlist for canvas load: ${reason}`);
        }
      }
    } finally {
      if (activeController === controller) {
        activeController = null;
        running = false;
      }
      updateControls();
    }
  }

  async function applyValidatedCircuit(): Promise<void> {
    const circuit = pendingCircuit;
    if (!circuit || running) return;
    const epoch = sessionEpoch;
    applyBtn.disabled = true;
    try {
      options.sim.pushUndo?.();
      await options.sim.importCircuitFromText(circuit.netlist, false);
      options.sim.setSimRunning?.(true);
      if (epoch !== sessionEpoch) {
        return;
      }
      options.sim.showToast?.(`Loaded AI circuit (${circuit.elementCount} elements)`);
      setFeedback('ok', `Loaded onto canvas (${circuit.elementCount} elements simulating live).`);
    } catch (error) {
      if (epoch !== sessionEpoch) {
        return;
      }
      setFeedback('error', error instanceof Error ? error.message : 'Failed to load circuit onto canvas.');
    } finally {
      updateControls();
    }
  }

  triggerButton.addEventListener('click', () => {
    if (openState) close();
    else open();
  });
  designTab.addEventListener('click', () => setMode('design'));
  explainTab.addEventListener('click', () => setMode('explain'));
  runBtn.addEventListener('click', () => { void executeRun(); });
  cancelBtn.addEventListener('click', () => abortActiveRun());
  applyBtn.addEventListener('click', () => { void applyValidatedCircuit(); });
  promptEl.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      void executeRun();
    }
  });

  // Passive lifecycle observer: NEVER wipes the live circuit canvas on transient disconnect!
  const stopObserving = observeNimiShellLifecycle(
    {
      onAbortInFlight: () => {
        abortActiveRun();
      },
      onSessionEnded: () => {
        sessionEpoch += 1;
        lastSessionViewKey = null;
        abortActiveRun();
        activeController = null;
        running = false;
        // Clear only ephemeral AI drawer output & feedback on explicit sign-out, revocation, or cross-account switch;
        // leave the live circuit canvas untouched.
        outputEl.textContent = '';
        pendingCircuit = null;
        setFeedback('none');
        updateControls();
      },
    },
    {
      shell: options.shell,
      getKnownViewKey: () => lastSessionViewKey,
      hasEphemeralSessionState: () =>
        Boolean(outputEl.textContent) || pendingCircuit !== null || !feedbackEl.hidden || running,
    },
  );

  updateControls();

  return {
    triggerButton,
    drawerEl,
    open,
    close,
    isOpen: () => openState,
    setMode,
    destroy: () => {
      abortActiveRun();
      stopObserving();
      triggerButton.remove();
      drawerEl.remove();
    },
  };
}
