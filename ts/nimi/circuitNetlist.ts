import type { NimiLocalAppTextMessage } from '@nimiplatform/sdk/app';

export interface ValidatedCircuitNetlist {
  readonly netlist: string;
  readonly format: 'text' | 'xml';
  readonly elementCount: number;
  readonly warnings: readonly string[];
}

export type NetlistValidationResult =
  | { readonly ok: true; readonly value: ValidatedCircuitNetlist }
  | { readonly ok: false; readonly error: string };

const DEFAULT_HEADER = '$ 1 0.000005 10.20027730826997 50 5 50 5e-11';

/**
 * Single-character CircuitJS1 dump type codes recognized by CircuitLoader / ElementFactory.
 */
const SINGLE_CHAR_ELEMENT_TYPES = new Set([
  'A', // Antenna
  'I', // Inverter
  'L', // Logic input
  'M', // Logic output
  'O', // Analog output
  'R', // Voltage rail (1-terminal)
  'S', // SPDT switch
  'T', // Transformer
  'a', // Op-Amp
  'b', // Box
  'c', // Capacitor
  'd', // Diode
  'f', // MOSFET
  'g', // Ground
  'i', // Current source
  'j', // JFET
  'l', // Inductor
  'm', // Memristor
  'p', // Probe / test point
  'r', // Resistor
  's', // Switch
  't', // BJT transistor
  'v', // Voltage source (2-terminal)
  'w', // Wire
  'x', // Text label
  'z', // Zener diode
]);

/**
 * Numeric CircuitJS1 dump type codes registered in registerElements.ts / GateElm / FlipFlops.
 */
const NUMERIC_ELEMENT_TYPES = new Set([
  150, 151, 152, 153, 154, // AND, NAND, OR, NOR, XOR
  155, 156, 157, 158, 159, 160, 161, 162, 163, 164, 165, 166, 167, 168, 169,
  170, 171, 172, 173, 174, 175, 176, 177, 178, 179, 180, 181, 182, 183, 184,
  185, 186, 187, 188, 189, 193, 194, 195, 196, 197, 200, 201, 203, 206, 207,
  208, 209, 210, 211, 212, 213, 214, 215, 216, 217, 218,
  350, 368, 370, 374, 400, 401, 402, 403, 404, 405, 406, 407, 408, 409,
  411, 412, 413, 414, 415, 416, 417, 418, 419, 420, 421, 422, 423, 424,
  425, 426, 427, 428, 429, 430, 432, 433, 436, 437, 438, 439,
]);

const INT_PATTERN = /^-?\d+$/u;
const FLOAT_PATTERN = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/u;

function isStrictInt(token: string | undefined): boolean {
  return typeof token === 'string' && INT_PATTERN.test(token) && Number.isSafeInteger(Number(token));
}

function isStrictFloat(token: string | undefined): boolean {
  if (typeof token !== 'string' || !FLOAT_PATTERN.test(token)) return false;
  return Number.isFinite(Number(token));
}

function isRecognizedElementType(token: string): boolean {
  if (token.length === 1) {
    return SINGLE_CHAR_ELEMENT_TYPES.has(token);
  }
  if (INT_PATTERN.test(token)) {
    return NUMERIC_ELEMENT_TYPES.has(Number(token));
  }
  return false;
}

function isLikelyCircuitLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return false;
  const tokens = trimmed.split(/\s+/u);
  const head = tokens[0];
  if (!head) return false;
  if (head === '$') return tokens.length >= 6 && isStrictInt(tokens[1]) && isStrictFloat(tokens[2]);
  if (head === 'o') return tokens.length >= 6 && isStrictInt(tokens[1]);
  if (head === 'h') return tokens.length >= 4 && isStrictInt(tokens[1]) && isStrictInt(tokens[2]) && isStrictInt(tokens[3]);
  if (head === '38' || head === '32' || head === '34' || head === '!' || head === '.') {
    return tokens.length >= 2;
  }
  if (!isRecognizedElementType(head)) return false;
  return tokens.length >= 6
    && isStrictInt(tokens[1])
    && isStrictInt(tokens[2])
    && isStrictInt(tokens[3])
    && isStrictInt(tokens[4])
    && isStrictInt(tokens[5]);
}

/**
 * Extracts a CircuitJS1 netlist (either classic `$ ...` text or `<cir ...>` XML)
 * from an AI response that may combine prose and fenced code blocks.
 */
export function extractCircuitNetlist(rawOutput: string): string | null {
  if (typeof rawOutput !== 'string' || !rawOutput.trim()) {
    return null;
  }

  // 1. Prefer fenced code blocks (pick the last valid-looking block if the model revised itself).
  const fenceRegex = /```([^\n`]*)\r?\n([\s\S]*?)```/gu;
  let bestFenced: string | null = null;
  let match: RegExpExecArray | null;
  while ((match = fenceRegex.exec(rawOutput)) !== null) {
    const body = match[2]?.trim() ?? '';
    if (!body) continue;
    if (/^<cir\b[\s\S]*<\/cir>\s*$/iu.test(body)) {
      bestFenced = body;
      continue;
    }
    const candidateLines = body.split(/\r?\n/u).map((l) => l.trim()).filter(Boolean);
    if (candidateLines.length > 0 && candidateLines.some((l) => isLikelyCircuitLine(l))) {
      // Allow inline comment lines starting with `#` or `//` inside fenced blocks to be filtered during validation.
      const nonCommentLines = candidateLines.filter((l) => !l.startsWith('#') && !l.startsWith('//'));
      if (nonCommentLines.length > 0 && nonCommentLines.every((l) => isLikelyCircuitLine(l))) {
        bestFenced = nonCommentLines.join('\n');
      }
    }
  }
  if (bestFenced) {
    return bestFenced;
  }

  // 2. Fallback: raw XML block in response text.
  const xmlMatch = /<cir\b[\s\S]*?<\/cir>/iu.exec(rawOutput);
  if (xmlMatch?.[0]) {
    return xmlMatch[0].trim();
  }

  // 3. Fallback: unfenced block beginning with a `$ ` header line.
  const lines = rawOutput.split(/\r?\n/u);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!.trim();
    if (!line.startsWith('$ ')) continue;
    const collected: string[] = [];
    for (let j = i; j < lines.length; j += 1) {
      const candidate = lines[j]!.trim();
      if (!candidate) {
        if (collected.length > 1) break;
        continue;
      }
      if (isLikelyCircuitLine(candidate)) {
        collected.push(candidate);
      } else {
        break;
      }
    }
    if (collected.length >= 2) {
      return collected.join('\n');
    }
  }

  return null;
}

/**
 * Validates extracted CircuitJS1 netlist text or XML before handing it to
 * CircuitJS1's CircuitLoader (`importCircuitFromText`).
 */
export function validateCircuitNetlist(raw: string): NetlistValidationResult {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (!trimmed) {
    return { ok: false, error: 'No CircuitJS1 netlist found in response.' };
  }

  // XML circuit format (`<cir ...>...</cir>`)
  if (trimmed.startsWith('<')) {
    if (!/^<cir\b[^>]*>[\s\S]*<\/cir>$/iu.test(trimmed)) {
      return { ok: false, error: 'Malformed CircuitJS1 XML: expected a complete <cir>...</cir> document.' };
    }
    const inner = trimmed.replace(/^<cir\b[^>]*>/iu, '').replace(/<\/cir>$/iu, '').trim();
    const tagMatches = inner.match(/<[A-Za-z][A-Za-z0-9_-]*\b/gu) ?? [];
    if (tagMatches.length === 0) {
      return { ok: false, error: 'CircuitJS1 XML contains no circuit elements.' };
    }
    return {
      ok: true,
      value: {
        netlist: trimmed,
        format: 'xml',
        elementCount: tagMatches.length,
        warnings: [],
      },
    };
  }

  // Classic CircuitJS1 line-oriented format
  const rawLines = trimmed
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#') && !line.startsWith('//'));

  if (rawLines.length === 0) {
    return { ok: false, error: 'CircuitJS1 netlist is empty.' };
  }

  const normalizedLines: string[] = [];
  const warnings: string[] = [];
  let hasHeader = false;
  let elementCount = 0;
  let hasGround = false;

  for (let idx = 0; idx < rawLines.length; idx += 1) {
    const line = rawLines[idx]!;
    const tokens = line.split(/\s+/u);
    const head = tokens[0]!;

    if (head === '$') {
      if (tokens.length < 6) {
        return { ok: false, error: `Line ${idx + 1}: options header ($) requires at least 5 parameters.` };
      }
      if (!isStrictInt(tokens[1]) || !isStrictFloat(tokens[2]) || !isStrictFloat(tokens[3]) || !isStrictInt(tokens[4]) || !isStrictFloat(tokens[5])) {
        return { ok: false, error: `Line ${idx + 1}: invalid numeric parameters in options header ($).` };
      }
      if (Number(tokens[2]) <= 0 || Number(tokens[3]) <= 0 || Number(tokens[5]) <= 0) {
        return { ok: false, error: `Line ${idx + 1}: options header timestep, speed, and voltage range must be positive.` };
      }
      hasHeader = true;
      normalizedLines.push(line);
      continue;
    }

    if (head === 'o') {
      if (tokens.length < 6 || !isStrictInt(tokens[1])) {
        return { ok: false, error: `Line ${idx + 1}: malformed oscilloscope (o) entry.` };
      }
      normalizedLines.push(line);
      continue;
    }

    if (head === 'h') {
      if (tokens.length < 4 || !isStrictInt(tokens[1]) || !isStrictInt(tokens[2]) || !isStrictInt(tokens[3])) {
        return { ok: false, error: `Line ${idx + 1}: malformed hint (h) entry.` };
      }
      normalizedLines.push(line);
      continue;
    }

    if (head === '38' || head === '32' || head === '34' || head === '!' || head === '.') {
      if (tokens.length < 2) {
        return { ok: false, error: `Line ${idx + 1}: incomplete model/slider directive (${head}).` };
      }
      normalizedLines.push(line);
      continue;
    }

    if (!isRecognizedElementType(head)) {
      return { ok: false, error: `Line ${idx + 1}: unrecognized CircuitJS1 element type "${head}".` };
    }

    if (tokens.length < 6) {
      return { ok: false, error: `Line ${idx + 1}: element "${head}" requires coordinates and flags (x1 y1 x2 y2 flags).` };
    }

    if (!isStrictInt(tokens[1]) || !isStrictInt(tokens[2]) || !isStrictInt(tokens[3]) || !isStrictInt(tokens[4]) || !isStrictInt(tokens[5])) {
      return { ok: false, error: `Line ${idx + 1}: element "${head}" coordinates and flags must be integers.` };
    }

    if (head === 'r' && (tokens.length < 7 || !isStrictFloat(tokens[6]) || Number(tokens[6]) <= 0)) {
      return { ok: false, error: `Line ${idx + 1}: resistor (r) requires a positive resistance in ohms.` };
    }
    if (head === 'c' && (tokens.length < 7 || !isStrictFloat(tokens[6]) || Number(tokens[6]) <= 0)) {
      return { ok: false, error: `Line ${idx + 1}: capacitor (c) requires a positive capacitance in farads.` };
    }
    if (head === 'l' && (tokens.length < 7 || !isStrictFloat(tokens[6]) || Number(tokens[6]) <= 0)) {
      return { ok: false, error: `Line ${idx + 1}: inductor (l) requires a positive inductance in henrys.` };
    }
    if (head === 'g') {
      hasGround = true;
    }

    elementCount += 1;
    normalizedLines.push(line);
  }

  if (elementCount === 0) {
    return { ok: false, error: 'CircuitJS1 netlist must contain at least one circuit element.' };
  }

  if (!hasHeader) {
    normalizedLines.unshift(DEFAULT_HEADER);
    warnings.push('Added default simulation options header ($).');
  }
  if (!hasGround) {
    warnings.push('No explicit ground (g) symbol detected; add ground if the simulator reports a floating node.');
  }

  return {
    ok: true,
    value: {
      netlist: normalizedLines.join('\n'),
      format: 'text',
      elementCount,
      warnings,
    },
  };
}

const DESIGN_SYSTEM_PROMPT = `You are an expert electronics engineer designing circuits for Paul Falstad's CircuitJS1 real-time circuit simulator.

Respond with:
1. A concise explanation of the circuit topology, key calculations (cutoff frequency, gain, time constant, or bias points), and expected behavior.
2. Exactly ONE fenced \`\`\`circuitjs code block containing a complete, connected, immediately simulatable CircuitJS1 text netlist.

Strict CircuitJS1 netlist format rules:
- Start with options line: \`$ 1 0.000005 10.20027730826997 50 5 50 5e-11\`
- Place every component on an integer grid aligned to multiples of 16 (e.g., 160, 240, 320) so component endpoints share exact (x, y) coordinates and connect cleanly.
- Always include at least one ground (\`g\`) node and a voltage/signal source (\`v\` or \`R\`) so current animates immediately.
- Do NOT put comments or trailing commas inside the \`\`\`circuitjs block.
- Common element formats:
  - Wire: \`w x1 y1 x2 y2 0\`
  - Ground: \`g x1 y1 x2 y2 0\`
  - Resistor (ohms): \`r x1 y1 x2 y2 0 1000\`
  - Capacitor (farads, initial V): \`c x1 y1 x2 y2 0 0.00001 0\`
  - Inductor (henrys, initial A): \`l x1 y1 x2 y2 0 0.01 0\`
  - 2-terminal Voltage source (waveform 0=DC 1=AC 2=Square, freq Hz, peak V, bias V, phase rad, duty): \`v x1 y1 x2 y2 0 1 60 5 0 0 0.5\` (note x2,y2 is the + terminal)
  - 1-terminal Voltage rail: \`R x1 y1 x2 y2 0 0 40 5 0 0 0.5\`
  - Analog output / probe: \`O x1 y1 x2 y2 0\`
  - Diode: \`d x1 y1 x2 y2 2 default\`
  - LED (RGB color): \`162 x1 y1 x2 y2 2 default-led 1 0 0\`
  - Op-Amp (+ at bottom, - at top): \`a x1 y1 x2 y2 8 15 -15 1000000\`
  - 555 Timer: \`165 x1 y1 x2 y2 6 0\`
  - NPN Transistor (1=NPN, -1=PNP): \`t x1 y1 x2 y2 0 1 0 0 100\`

Verified example — RC Low-Pass Filter (1kΩ, 10µF, 5V 60Hz AC):
\`\`\`circuitjs
$ 1 0.000005 10.20027730826997 50 5 50 5e-11
v 160 288 160 160 0 1 60 5 0 0 0.5
g 160 288 160 320 0
r 160 160 320 160 0 1000
c 320 160 320 288 0 0.00001 0
g 320 288 320 320 0
O 320 160 400 160 0
\`\`\``;

const EXPLAIN_SYSTEM_PROMPT = `You are a clear, practical electronics engineering tutor analyzing a live schematic exported from Paul Falstad's CircuitJS1 simulator.
The schematic may be in CircuitJS1 XML (<cir ...>) or classic text ($ ...) format.
Explain clearly and concisely:
1. Overall circuit function and topology.
2. Key components, values, and how signals/current flow from input to output.
3. Expected node voltages, operating points, or waveforms.
4. Practical experiments or improvements the user can try right in CircuitJS1.`;

const MAX_ACTIVE_CIRCUIT_CHARS = 24_000;

export function buildCircuitDesignMessages(prompt: string): readonly NimiLocalAppTextMessage[] {
  return [
    { role: 'system', text: DESIGN_SYSTEM_PROMPT },
    { role: 'user', text: prompt.trim() },
  ];
}

export function buildCircuitExplainMessages(
  activeCircuitText: string,
  question?: string,
): readonly NimiLocalAppTextMessage[] {
  const cleanedCircuit = activeCircuitText.trim();
  const boundedCircuit = cleanedCircuit.length > MAX_ACTIVE_CIRCUIT_CHARS
    ? `${cleanedCircuit.slice(0, MAX_ACTIVE_CIRCUIT_CHARS)}\n... [truncated]`
    : cleanedCircuit;
  const userQuestion = question?.trim();
  const userContent = userQuestion
    ? `User question: ${userQuestion}\n\nActive CircuitJS1 schematic:\n\`\`\`\n${boundedCircuit}\n\`\`\``
    : `Explain this active CircuitJS1 schematic in detail:\n\`\`\`\n${boundedCircuit}\n\`\`\``;

  return [
    { role: 'system', text: EXPLAIN_SYSTEM_PROMPT },
    { role: 'user', text: userContent },
  ];
}
