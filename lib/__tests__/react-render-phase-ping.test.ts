// =============================================================================
// ADR 010 — la copia di react-dom inclusa in Next contiene la correzione del
// ping perso durante il render (B1/B2, react/react#37805). Se questo test
// fallisce dopo un cambio di versione di Next: leggi l'ADR prima di toccare la patch.
// =============================================================================
import { describe, expect, it } from 'vitest';
import path from 'node:path';
// @ts-expect-error — modulo .mjs senza dichiarazioni di tipo
import { classify, patchSource, revertSource, run, MARKER, EXPECTED_FILES } from '../../scripts/patches/react-render-phase-ping.mjs';

const ROOT = path.resolve(__dirname, '../..');

const PROD = `    (4 === workInProgressRootExitStatus ||
    (3 === workInProgressRootExitStatus && x)
      ? 0 === (executionContext & 2) && prepareFreshStack(root, 0)
      : (workInProgressRootPingedLanes |= pingedLanes),
    rest;`;

describe('ADR 010 — patch del ping React', () => {
  it('trasforma il ramo difettoso: dentro il render il ping viene registrato', () => {
    expect(classify(PROD)).toBe('buggy-prod');
    const fixed = patchSource(PROD);
    expect(classify(fixed)).toBe('patched');
    expect(fixed).toContain(`? prepareFreshStack(root, 0)\n        : (workInProgressRootPingedLanes |= pingedLanes) ${MARKER}`);
    expect(patchSource(fixed)).toBe(fixed); // idempotente
    expect(revertSource(fixed)).toBe(PROD);
  });

  it('rifiuta un sorgente ambiguo invece di saltarlo', () => {
    expect(() => patchSource(PROD + PROD)).toThrow(/non riconosciuto/);
  });

  it('node_modules: tutti i file di react-dom inclusi in Next sono corretti', () => {
    const res = run({ root: ROOT, check: true });
    expect(res.errors).toEqual([]);
    expect(res.files).toHaveLength(EXPECTED_FILES);
    expect(res.files.every((f: { state: string }) => f.state === 'patched')).toBe(true);
  });
});
