// =============================================================================
// P2 — il lessico di stato è UNICO: le etichette dei tre fatti (`lib/fact-state.ts`)
// e dell'invio (`DISPATCH_COPY`) non compaiono come letterali altrove.
//
// Cosa conta come duplicato (round 2, P0_SPOTCHECK §P2): un'etichetta usata come
// STATO, cioè un gettone a sé, delimitato da inizio/fine di una stringa o di un
// template, da un'interpolazione `${…}`, dal separatore «·», da «:», da «✓» o dai
// confini di un testo JSX, senza distinzione di maiuscole. Esempi coperti:
//   `${q} scartati · Registrato`   'Stato: da verificare'   <b>✓ Registrato</b>
//   `${n} da inviare a mano`       { label: 'Email inviata' }
// Cosa NON conta (prosa descrittiva): l'etichetta seguita o preceduta da altre
// parole, per esempio «Registrato a €2/kg», «Registrato il 3/11», «3 documenti da
// verificare con il fornitore».
// Esclusi: le fonti, i test, i commenti e il CONTENUTO delle intestazioni di colonna
// (<th>…</th>), che nominano una colonna e non uno stato. Il resto della riga di una
// <th> resta controllato.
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

const PHRASES = [
  ...new Set([
    ...Object.values(FACT_LABELS),
    ...Object.values(DISPATCH_COPY).flatMap((c) => [c.label, c.detail]),
  ]),
];

/** Sostituisce ogni carattere (non a capo) con uno spazio: le righe restano allineate. */
const blank = (m: string) => m.replace(/[^\n]/g, ' ');

/** Toglie commenti e contenuto delle <th>, conservando i numeri di riga. */
export function scrub(text: string): string {
  return text
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, blank)
    .replace(/\/\*[\s\S]*?\*\//g, blank)
    .replace(/(^|[^:'"`\\])\/\/[^\n]*/g, (m, pre: string) => pre + blank(m.slice(pre.length)))
    .replace(/(<th\b[^>]*>)([\s\S]*?)(<\/th>)/g, (_m, a: string, body: string, c: string) => a + blank(body) + c);
}

// Un apice tra due lettere è un apostrofo («dell'atteso»), non un confine di stringa.
const LEFT = String.raw`(?:^|(?<!\p{L})['"\x60]|[>}·:✓]|\$\{[^}]*\})[ \t]*`;
const RIGHT = String.raw`[ \t]*(?:$|['"\x60](?!\p{L})|[<·]|\$\{)`;

/** Etichette usate come gettone di stato in un testo già ripulito: `riga «frase»`. */
export function findStatusTokens(text: string, phrases: readonly string[] = PHRASES): string[] {
  const out: string[] = [];
  scrub(text).split('\n').forEach((line, i) => {
    for (const ph of phrases) {
      const esc = ph.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+');
      if (new RegExp(`${LEFT}${esc}${RIGHT}`, 'iu').test(line)) out.push(`${i + 1} «${ph}»`);
    }
  });
  return out;
}

function offenders(): string[] {
  const out: string[] = [];
  for (const f of ['app', 'components', 'lib', 'modules'].flatMap((d) => files(path.join(ROOT, d)))) {
    const rel = path.relative(ROOT, f);
    if (SOURCES.has(rel)) continue;
    for (const hit of findStatusTokens(readFileSync(f, 'utf8'))) out.push(`${rel}:${hit}`);
  }
  return out;
}

describe('P2 — rilevatore del lessico (copertura dichiarata)', () => {
  const hits = (src: string) => findStatusTokens(src).length;

  it('prende le etichette dentro i template e con maiuscole diverse', () => {
    expect(hits('const a = `${q} scartati · Registrato`;')).toBe(1);   // controesempio dello spot-check
    expect(hits('const a = `${n} da inviare a mano`;')).toBe(1);
    expect(hits("const a = 'Stato: da verificare';")).toBe(1);
    expect(hits('<span>✓ Registrato</span>')).toBe(1);
    expect(hits("{ label: 'Email inviata' }")).toBe(1);
    expect(hits('<p>\n  Atteso\n</p>')).toBe(1);
  });

  it('non salta la riga intera di una <th>: solo il suo contenuto', () => {
    expect(hits('<th>Registrato</th>')).toBe(0);
    expect(hits('<th>Stato</th><td>Registrato</td>')).toBe(1);           // controesempio dello spot-check
    expect(hits('<th className="x">\n  Da verificare\n</th>')).toBe(0);
  });

  it('lascia stare la prosa e i commenti', () => {
    expect(hits('const a = `Registrato a €${p}/kg`;')).toBe(0);
    expect(hits('const a = `Registrato il ${when}`;')).toBe(0);
    expect(hits("const a = '3 documenti da verificare con il fornitore';")).toBe(0);
    expect(hits(`const a = "Più dell'atteso";`)).toBe(0);
    expect(hits('// stato: Registrato')).toBe(0);
    expect(hits('/* «Registrato» */ const x = 1;')).toBe(0);
    expect(hits("const u = 'https://x.it'; const a = 'Registrato';")).toBe(1);
  });
});

describe('P2 — lessico di stato unico', () => {
  it('nessuna etichetta di fatto o di invio usata come stato fuori dalla fonte', () => {
    expect(offenders()).toEqual([]);
  });
});
