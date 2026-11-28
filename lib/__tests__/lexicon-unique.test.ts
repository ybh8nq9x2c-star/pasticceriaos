// =============================================================================
// P2 (Chiusura P0) — il lessico di stato è UNICO: le etichette dei tre fatti
// (`lib/fact-state.ts`) e dell'invio (`DISPATCH_COPY`) non compaiono come
// letterali altrove. Prima di questo test il report dichiarava l'unicità senza
// verificarla, e non era vera (PRE_PUSH_REVIEW rilievo 5).
// Esclusi: le fonti, i test, i commenti e le intestazioni di colonna (<th>), che
// descrivono una colonna e non uno stato.
// =============================================================================
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { FACT_LABELS } from '@/lib/fact-state';
import { DISPATCH_COPY } from '@/modules/ordering/status-display';

const ROOT = path.resolve(__dirname, '../..');
const SOURCES = new Set(['lib/fact-state.ts', 'modules/ordering/status-display.ts']);

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = path.join(dir, n);
    if (statSync(p).isDirectory()) return n === 'node_modules' || n === '__tests__' || n.startsWith('.') ? [] : files(p);
    return /\.(ts|tsx)$/.test(n) ? [p] : [];
  });
}

const phrases = [
  ...Object.values(FACT_LABELS),
  ...Object.values(DISPATCH_COPY).flatMap((c) => [c.label, c.detail]),
];

function offenders(): string[] {
  const out: string[] = [];
  for (const f of ['app', 'components', 'lib', 'modules'].flatMap((d) => files(path.join(ROOT, d)))) {
    const rel = path.relative(ROOT, f);
    if (SOURCES.has(rel)) continue;
    readFileSync(f, 'utf8').split('\n').forEach((line, i) => {
      const code = line.replace(/\/\/.*$/, '').replace(/\{\/\*.*?\*\/\}/g, '');
      if (/^\s*\*/.test(line) || /<th\b/.test(code)) return;
      for (const ph of phrases) {
        const esc = ph.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        // stringa intera tra apici/backtick, o testo JSX intero tra tag
        if (new RegExp(`(['"\`])${esc}\\1|>\\s*${esc}\\s*<`).test(code)) out.push(`${rel}:${i + 1} «${ph}»`);
      }
    });
  }
  return out;
}

describe('P2 — lessico di stato unico', () => {
  it('nessuna etichetta di fatto o di invio duplicata fuori dalla fonte', () => {
    expect(offenders()).toEqual([]);
  });
});
