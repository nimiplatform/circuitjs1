# CircuitJS1

Simulate analog, digital, and mixed-signal electronic circuits in real time with animated current flow, interactive switches and sliders, live oscilloscopes, and an on-demand AI Circuit Lab powered by Nimi.

## What You Can Do Today

- **Simulate immediately**: Launch CircuitJS1 to open a live interactive schematic with animated voltage colors, moving current dots, and oscilloscope traces. Pick any built-in example from the **Circuits** menu or draw new components directly from the top toolbar.
- **Edit, measure, and export**: Click components to inspect live voltage and current readouts, adjust values via sliders or right-click **Edit**, inspect waveforms in scopes, and export circuits as CircuitJS1 text/files, SPICE netlists, KiCad schematics, PNG images, or SVG diagrams.
- **Design circuits with AI**: Select **AI Lab** on the toolbar, switch to **Design Circuit**, describe a circuit in plain language (for example, an RC low-pass filter, an op-amp amplifier, or a 555 timer LED blinker), and click **Load on Canvas** to load the validated schematic straight into the live simulator.
- **Explain the active circuit**: In **AI Lab**, switch to **Explain Active Circuit** to analyze the schematic currently on your canvas—covering topology, node voltages, current flow, and practical tuning ideas.

## Setup and Nimi Connection

- **No sign-in required to simulate**: All circuit drawing, real-time simulation, built-in circuit libraries, and local import/export work immediately without connecting a Nimi Runtime.
- **On-demand AI model slot**: AI features use the `designer` (`text.generate`) model slot. When you trigger an AI design or explanation without a connected Nimi Runtime or configured model, Nimi Center opens automatically so you can connect and choose a local or cloud text model. You can also adjust the model directly from the model pill inside the AI Lab drawer.

## Data Handling and Storage

- **Local-first circuits**: Your working schematic, undo history, and UI preferences stay locally in your browser/app storage (such as CircuitJS1's auto-save recovery and explicit file exports). Disconnecting from Nimi never clears your active circuit canvas.
- **AI requests**: When you run **Design Circuit**, your prompt is sent to the model configured for your `designer` slot through your Nimi Runtime. When you run **Explain Active Circuit**, the exported text/XML representation of the currently open schematic is sent alongside your question. No third-party cloud storage or external Dropbox script is loaded.

## Known Limits

- Complex nonlinear circuits or stiff time constants may require adjusting simulation speed or timestep settings in the sidebar and **Options** menu.
- AI-generated CircuitJS1 netlists are syntax-checked before enabling **Load on Canvas**, but intricate multi-IC designs may still benefit from manual verification of ground references, rail voltages, or component values.
- Upstream Dropbox cloud import and PWA Service Worker offline caching are disabled in this Nimi App build; use **File -> Open File...**, **Import From Text...**, or **Save As...** instead.

## Help and Upstream Attribution

- Report Nimi App issues at https://github.com/nimiplatform/circuitjs1/issues
- Upstream CircuitJS1 repository (Paul Falstad and Iain Sharp, GPL-2.0-or-later): https://github.com/pfalstad/circuitjs1
- Original web documentation and simulator reference: https://www.falstad.com/circuit/
