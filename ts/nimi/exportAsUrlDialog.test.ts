import * as LZString from 'lz-string';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
// Match main.ts initialization order for the simulator's dialog imports.
import '../CirSim';
import { ExportAsUrlDialog } from '../ExportAsUrlDialog';

const circuit = '$ 1 0.000005 10.20027730826997 50 5 43 5e-11\nr 176 80 384 80 0 10\n';

beforeEach(() => {
  vi.stubGlobal('LZString', LZString);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(document, 'execCommand');
  document.body.replaceChildren();
});

it('exports and copies the full circuit link without offering a relay in Nimi', () => {
  vi.stubEnv('CIRCUITJS_SHORT_RELAY', 'off');
  const { textArea } = new ExportAsUrlDialog(circuit);
  const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>('dialog button'));
  expect(buttons.map(button => button.textContent)).not.toContain('Create short URL');

  const url = new URL(textArea.value);
  expect(url.origin).toBe(window.location.origin);
  expect(LZString.decompressFromEncodedURIComponent(url.searchParams.get('ctz'))).toBe(circuit);
  const copy = vi.fn(() => textArea.value.slice(textArea.selectionStart, textArea.selectionEnd));
  Object.defineProperty(document, 'execCommand', { value: copy, configurable: true });
  buttons.find(button => button.textContent === 'Copy to Clipboard')!.click();
  expect(copy).toHaveBeenCalledWith('copy');
  expect(copy).toHaveReturnedWith(url.href);
  expect(textArea.value).toBe(url.href);
});

it('keeps link shortening available for the upstream web deployment', () => {
  new ExportAsUrlDialog(circuit);
  expect(document.querySelector('dialog')?.textContent).toContain('Create short URL');
});

it('keeps link shortening disabled in upstream Electron', () => {
  vi.stubGlobal('openFile', vi.fn());
  new ExportAsUrlDialog(circuit);
  expect(document.querySelector('dialog')?.textContent).not.toContain('Create short URL');
});
