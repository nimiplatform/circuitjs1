/// <reference types="vite/client" />
import { CircuitElm } from "./CircuitElm";
import { Graphics } from "./Graphics";
import { Color } from "./Color";
import { CirSim } from "./CirSim";
import { SimulationManager } from "./SimulationManager";
import { UIManager } from "./UIManager";
import { ScopeManager } from "./ScopeManager";
import { CircuitLoader } from "./CircuitLoader";
import { JSInterface } from "./JSInterface";
import { HookRegistry } from "./HookRegistry";
import { Locale } from "./Locale";
import * as LZString from "lz-string";
import "./canvas2svg.js";
import { ImageExporter } from "./ImageExporter";
import { CommandManager } from "./CommandManager";
import { registerElements, registerLastElements } from "./registerElements";
// these only install themselves into window or HookRegistry
import "./Adjustable";
import "./AboutBox";
import "./SliderDialog";
import "./ScopePropertiesDialog";
import "./ShortcutsDialog";
import "./ModelManagerDialog";
import "./ExportAsUrlDialog";
import "./ExportAsImageDialog";
import "./ScopeExportImageDialog";
import { mountCircuitAiLab } from "./nimi/circuitAiDrawer";

// used via the global (window.LZString) by CirSim.decompress() and ExportAsUrlDialog
(window as any).LZString = LZString;
// canvas2svg.js sets window.C2S; used by ImageExporter for SVG export

HookRegistry.createJSInterface = (app: any) => new JSInterface(app);

// loadLocale() launches the sim after determining the language (see circuitjs1.java)
await Locale.load();

// regression tests (see TestManager.ts): loaded only when asked for
{
    const qp = new URLSearchParams(window.location.search);
    if (["test", "testlist", "testui"].some(k => qp.has(k))) {
        const { TestManager } = await import("./TestManager");
        TestManager.enabled = qp.has("testui");
    }
}

const app = new CirSim();
await app.init({ SimulationManager, UIManager, ImageExporter, CommandManager, CircuitLoader,
                 registerElements, registerLastElements });

mountCircuitAiLab({
    toolbarEl: app.ui.toolbar.element,
    sim: {
        exportCircuit: () => app.dumpCircuit(false),
        importCircuitFromText: (text: string, subcircuitsOnly = false) =>
            app.importCircuitFromText(text, subcircuitsOnly),
        pushUndo: () => app.undoManager?.pushUndo(),
        setSimRunning: (running: boolean) => app.setSimRunning(running),
        showToast: (message: string) => app.ui?.showToast?.(message),
        getElementCount: () => app.elmList.length,
    },
});

// the UI tests (ui-tests/) reach into the app through this
if (new URLSearchParams(window.location.search).has("uitest"))
    (window as any).__app = app;

// load circuit

/*
const loader = new CircuitLoader(app, sim, new ScopeManager(), app.menus);
const file = '/circuits/amp-invert.txt';
loader.loadCircuitFromUrl(file, null);
*/
