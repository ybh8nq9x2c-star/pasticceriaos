// =============================================================================
// B4 (pre-V7) — ogni <label> è associata al suo campo (WCAG 1.3.1 / 4.1.2).
// Regola statica sui sorgenti: una <label> deve avere `htmlFor` oppure avvolgere
// il campo (input/select/textarea o i componenti Input/Select/Textarea, che
// associano da sé la propria label). Prima del fix: 84 label in 19 file.
// =============================================================================
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '../..');
const FIELD = /<(input|select|textarea|Input|Select|Textarea|NumberInput|Checkbox)\b/;

function tsxFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) return name === 'node_modules' || name.startsWith('.') ? [] : tsxFiles(p);
    return p.endsWith('.tsx') ? [p] : [];
  });
}

export function unassociatedLabels(source: string): number[] {
  const lines: number[] = [];
  for (const m of source.matchAll(/<label\b([^>]*)>/g)) {
    if (m[1].includes('htmlFor')) continue;
    const start = (m.index ?? 0) + m[0].length;
    const end = source.indexOf('</label>', start);
    if (end !== -1 && FIELD.test(source.slice(start, end))) continue;
    lines.push(source.slice(0, m.index).split('\n').length);
  }
  return lines;
}

describe('B4 — label associate ai campi', () => {
  it('riconosce i tre casi', () => {
    expect(unassociatedLabels('<label className="x">Nome</label><input name="n" />')).toEqual([1]);
    expect(unassociatedLabels('<label htmlFor="a">Nome</label><input id="a" />')).toEqual([]);
    expect(unassociatedLabels('<label>Nome <input name="n" /></label>')).toEqual([]);
  });

  it('nessuna <label> senza campo associato in app/ e components/', () => {
    const offenders = ['app', 'components']
      .flatMap((d) => tsxFiles(path.join(ROOT, d)))
      .flatMap((f) => unassociatedLabels(readFileSync(f, 'utf8')).map((l) => `${path.relative(ROOT, f)}:${l}`));
    expect(offenders).toEqual([]);
  });
});
