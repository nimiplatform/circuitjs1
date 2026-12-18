import { describe, expect, it } from 'vitest';
import {
  buildCircuitDesignMessages,
  buildCircuitExplainMessages,
  extractCircuitNetlist,
  validateCircuitNetlist,
} from './circuitNetlist';

const VALID_RC_FILTER = [
  '$ 1 0.000005 10.20027730826997 50 5 50 5e-11',
  'v 160 288 160 160 0 1 60 5 0 0 0.5',
  'g 160 288 160 320 0',
  'r 160 160 320 160 0 1000',
  'c 320 160 320 288 0 0.00001 0',
  'g 320 288 320 320 0',
  'O 320 160 400 160 0',
].join('\n');

describe('circuitNetlist extraction and validation', () => {
  it('extracts and validates a fenced CircuitJS1 netlist from prose output', () => {
    const response = [
      'Here is an RC low-pass filter with cutoff frequency ~15.9 Hz:',
      '',
      '```circuitjs',
      VALID_RC_FILTER,
      '```',
      '',
      'Load it on canvas to observe attenuation at 60 Hz.',
    ].join('\n');

    const extracted = extractCircuitNetlist(response);
    expect(extracted).toBe(VALID_RC_FILTER);

    const result = validateCircuitNetlist(extracted!);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.format).toBe('text');
      expect(result.value.elementCount).toBe(6);
      expect(result.value.warnings).toHaveLength(0);
      expect(result.value.netlist).toBe(VALID_RC_FILTER);
    }
  });

  it('extracts an unfenced netlist starting with a $ options line', () => {
    const response = `Generated circuit:\n\n${VALID_RC_FILTER}\n\nDone!`;
    const extracted = extractCircuitNetlist(response);
    expect(extracted).toBe(VALID_RC_FILTER);
  });

  it('extracts and validates CircuitJS1 XML (<cir>) format', () => {
    const xml = '<cir f="1" ts="0.000005"><r x1="160" y1="160" x2="320" y2="160" r="1000"/><g x1="320" y1="160" x2="320" y2="208"/></cir>';
    const extracted = extractCircuitNetlist(`\`\`\`xml\n${xml}\n\`\`\``);
    expect(extracted).toBe(xml);

    const result = validateCircuitNetlist(extracted!);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.format).toBe('xml');
      expect(result.value.elementCount).toBe(2);
    }
  });

  it('prepends default options header when missing and warns if ground is absent', () => {
    const minimal = [
      'v 160 288 160 160 0 0 40 5 0 0 0.5',
      'r 160 160 320 160 0 1000',
      'w 320 160 320 288 0',
      'w 320 288 160 288 0',
    ].join('\n');

    const result = validateCircuitNetlist(minimal);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.netlist.startsWith('$ 1 ')).toBe(true);
      expect(result.value.elementCount).toBe(4);
      expect(result.value.warnings.length).toBe(2);
    }
  });

  it('rejects unrecognized element types, non-integer coordinates, and invalid component values', () => {
    expect(validateCircuitNetlist('$ 1 5e-6 10 50 5\nBOGUS 10 20 30 40 0').ok).toBe(false);
    expect(validateCircuitNetlist('$ 1 5e-6 10 50 5\nr 10.5 20 30 40 0 1000').ok).toBe(false);
    expect(validateCircuitNetlist('$ 1 5e-6 10 50 5\nr 160 160 320 160 0 -100').ok).toBe(false);
    expect(validateCircuitNetlist('Just prose with no netlist at all.').ok).toBe(false);
    expect(validateCircuitNetlist('<cir f="1"></cir>').ok).toBe(false);
  });

  it('builds structured design and explain messages and bounds huge schematics', () => {
    const designMsgs = buildCircuitDesignMessages('555 timer LED blinker');
    expect(designMsgs).toHaveLength(2);
    expect(designMsgs[0]?.role).toBe('system');
    expect(designMsgs[1]).toEqual({ role: 'user', text: '555 timer LED blinker' });

    const hugeCircuit = 'w 0 0 16 0 0\n'.repeat(3000);
    const explainMsgs = buildCircuitExplainMessages(hugeCircuit, 'What is the cutoff?');
    expect(explainMsgs).toHaveLength(2);
    expect(explainMsgs[1]?.text).toContain('What is the cutoff?');
    expect(explainMsgs[1]?.text).toContain('... [truncated]');
  });
});
