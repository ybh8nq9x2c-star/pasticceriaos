// =============================================================================
// Lessico della dose (turno, 2026-12-07): «dose» è la dose di ricetta (`batch_count`) in app
// e chat; «infornata» è solo il carico del forno (punto 5, migrazione 099). Fuori dal forno
// «infornata» resta una parola che la persona può scrivere o dire, e il parser la legge come
// dose. Questa prova impedisce che torni nei testi: piano, produzione fatta, costi, aiuto,
// riepiloghi della chat. Restano fuori i commenti e i messaggi d'errore delle funzioni SQL
// (cambiarli chiede una migrazione).
// =============================================================================
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(__dirname, '../..');

/** Il forno, dove «infornata» è il carico, e il parser, dove è un sinonimo di dose in ingresso. */
const ALLOWED = new Set([
  'modules/production/oven-schedule.ts',
  'modules/whatsapp/handlers/oven.ts',
  'modules/whatsapp/language.ts',
  'modules/whatsapp/interpret.ts',
  'modules/whatsapp/resolve.ts',
  'modules/whatsapp/guide.ts',
]);

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = path.join(dir, n);
    if (statSync(p).isDirectory()) {
      return n === 'node_modules' || n === '__tests__' || n === '__integration__' || n.startsWith('.') ? [] : files(p);
    }
    return /\.(ts|tsx)$/.test(n) && !/\.(test|itest)\.tsx?$/.test(n) ? [p] : [];
  });
}

/** Toglie i commenti conservando i numeri di riga. */
const blank = (m: string) => m.replace(/[^\n]/g, ' ');
function withoutComments(text: string): string {
  return text
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, blank)
    .replace(/\/\*[\s\S]*?\*\//g, blank)
    .replace(/(^|[^:'"`\\])\/\/[^\n]*/g, (m, pre: string) => pre + blank(m.slice(pre.length)));
}

describe('lessico della dose', () => {
  it('«infornata» compare solo nel forno e come parola letta dal parser', () => {
    const out: string[] = [];
    for (const f of ['app', 'components', 'lib', 'modules'].flatMap((d) => files(path.join(ROOT, d)))) {
      const rel = path.relative(ROOT, f).split(path.sep).join('/');
      if (ALLOWED.has(rel)) continue;
      withoutComments(readFileSync(f, 'utf8')).split('\n').forEach((line, i) => {
        if (/infornat/iu.test(line)) out.push(`${rel}:${i + 1}: ${line.trim().slice(0, 120)}`);
      });
    }
    expect(out).toEqual([]);
  });

  it('i commenti non contano, il testo sì', () => {
    expect(withoutComments('// 3 infornate\nconst a = 1; /* infornata */')).not.toMatch(/infornat/u);
    expect(withoutComments("const label = 'Infornate fatte';")).toMatch(/Infornate/u);
  });
});
