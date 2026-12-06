// Inventario chat ↔ sito (reports/agent-chat/inventory.json): domande trasversali e funzioni del sito
// per ruolo che il campione delle 44 attività non misura. Per ogni caso questa prova verifica che cosa
// fa OGGI l'interprete (la firma dei suoi esiti), che l'azione esista nel registro e sia permessa ai
// ruoli dichiarati, e che lo stato dichiarato (chat, solo dal sito, non registrato, vietato…) sia
// coerente con l'esito. L'esito funzionale, fino al dato, lo prova il collaudo d'integrazione 22.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
import { GUIDE, REFUSALS } from '../guide';
import { interpret, type Outcome, type PreviousTopic } from '../interpret';
import { ACTIONS } from '../registry';
import { CATALOG, TODAY } from './fixtures';
import { signature } from './outcome-signature';

type Role = 'owner' | 'baker' | 'viewer';
type Status = 'chat' | 'partial' | 'site_only' | 'not_recorded' | 'refused' | 'explained' | 'courtesy' | 'help' | 'not_covered';
interface Case { id: string; area: string; said: string; after?: string; roles: Role[]; status: Status; expect: string[]; before: string[]; note?: string }
const doc = JSON.parse(readFileSync(join(process.cwd(), 'reports/agent-chat/inventory.json'), 'utf8')) as { cases: Case[] };
const STATUSES: Status[] = ['chat', 'partial', 'site_only', 'not_recorded', 'refused', 'explained', 'courtesy', 'help', 'not_covered'];

/** Come il motore sceglie il filo da ricordare: l'ultima domanda rimasta aperta, altrimenti l'ultima lettura. */
function topicOf(outcomes: Outcome[]): PreviousTopic | null {
  const asked = outcomes.filter((o): o is Extract<Outcome, { type: 'unknown' }> => o.type === 'unknown' && !!o.topic);
  const last = asked[asked.length - 1];
  if (last?.topic) return { ...last.topic, asked: true };
  const reads = outcomes.filter((o): o is Extract<Outcome, { type: 'read' }> => o.type === 'read');
  return reads.length > 0 ? { ...reads[reads.length - 1].draft } : null;
}
const ctx = (previous: PreviousTopic | null = null) => ({ today: TODAY, catalog: CATALOG, previous });
export function outcomesOf(c: Pick<Case, 'said' | 'after'>): Outcome[] {
  const previous = c.after ? topicOf(interpret(c.after, ctx())) : null;
  return interpret(c.said, ctx(previous));
}

describe('inventario chat ↔ sito', () => {
  it('è ben formato: id unici, stati noti, ogni lacuna aperta ha il suo motivo', () => {
    expect(doc.cases.length).toBeGreaterThanOrEqual(120);
    expect(new Set(doc.cases.map((c) => c.id)).size).toBe(doc.cases.length);
    for (const c of doc.cases) {
      expect(STATUSES, c.id).toContain(c.status);
      expect(c.expect.length, c.id).toBeGreaterThan(0);
      expect(Array.isArray(c.before), c.id).toBe(true);
      if (c.status === 'not_covered') expect(c.note, c.id).toBeTruthy();
    }
  });

  it.each(doc.cases.map((c) => [c.id, c.said, c] as const))('%s «%s»: l\'interprete fa ciò che l\'inventario dichiara', (_id, _said, c) => {
    expect(outcomesOf(c).map(signature)).toEqual(c.expect);
  });

  it('ogni azione citata esiste nel registro, con il tipo giusto e per i ruoli dichiarati', () => {
    for (const c of doc.cases) {
      for (const sig of c.expect) {
        const [kind, id] = sig.split(':');
        if (!['read', 'question', 'propose'].includes(kind)) continue;
        const action = ACTIONS.get(id);
        expect(action, `${c.id} ${sig}`).toBeDefined();
        expect(action!.kind, `${c.id} ${sig}`).toBe(kind === 'propose' ? 'write' : 'read');
        if (c.status === 'chat' || c.status === 'partial') {
          for (const role of c.roles) {
            // Una scrittura non è mai del viewer; una lettura è di tutti e tre i ruoli.
            if (action!.kind === 'write' && role === 'viewer') continue;
            expect(action!.roles, `${c.id} ${sig} ${role}`).toContain(role);
          }
        }
      }
      if (c.expect.some((s) => s.startsWith('propose:'))) expect(c.roles, c.id).not.toContain('viewer');
    }
  });

  it('lo stato dichiarato è coerente con l\'esito', () => {
    for (const c of doc.cases) {
      const sigs = c.expect;
      const guides = sigs.filter((s) => s.startsWith('guide:')).map((s) => GUIDE.find((g) => `guide:${g.id}` === s));
      switch (c.status) {
        case 'chat':
          expect(sigs.every((s) => /^(?:read|question|propose|complete):/u.test(s) || s === 'choice'), c.id).toBe(true);
          break;
        case 'partial':
          expect(sigs.some((s) => s.startsWith('read:')) && sigs.includes('explain'), c.id).toBe(true);
          break;
        case 'site_only':
          expect(guides.length > 0 && guides.every((g) => g?.kind === 'site'), c.id).toBe(true);
          break;
        case 'not_recorded':
          expect(guides.length > 0 && guides.every((g) => g?.kind === 'not_recorded'), c.id).toBe(true);
          break;
        case 'refused':
          expect(sigs[0], c.id).toMatch(/^forbidden:/u);
          break;
        case 'explained': expect(sigs, c.id).toEqual(['explain']); break;
        case 'courtesy': expect(sigs, c.id).toEqual(['courtesy']); break;
        case 'help': expect(sigs, c.id).toEqual(['help']); break;
        case 'not_covered': break;
      }
      // Nessun caso finisce nell'aiuto generico senza che l'inventario lo dichiari.
      if (sigs.includes('help')) expect(['help', 'not_covered'], c.id).toContain(c.status);
    }
  });

  it('una consultazione non apre proposte: dove l\'inventario attende solo letture, l\'interprete non propone nulla', () => {
    for (const c of doc.cases.filter((x) => x.expect.every((s) => /^(?:read|question|guide|forbidden|ignored):/u.test(s) || ['explain', 'courtesy', 'help'].includes(s)))) {
      const opened = outcomesOf(c).filter((o) => o.type === 'write' || o.type === 'ask' || o.type === 'choice');
      expect(opened, c.id).toEqual([]);
    }
  });

  it('le nuove consultazioni, le voci della guida e le regole di rifiuto sono tutte nell\'inventario', () => {
    const used = new Set(doc.cases.flatMap((c) => c.expect));
    for (const id of ['recipes.view', 'catalog.ingredient_info', 'inventory.movements', 'costs.recipe_margin', 'production.coverage']) expect(used.has(`read:${id}`), id).toBe(true);
    for (const g of GUIDE) expect(used.has(`guide:${g.id}`), g.id).toBe(true);
    for (const r of REFUSALS) expect(used.has(`forbidden:${r.rule}`), r.rule).toBe(true);
  });

  it('la colonna «prima» resta la misura di partenza: le richieste che oggi arrivano a un\'azione ma prima no', () => {
    const reached = doc.cases.filter((c) => (c.status === 'chat' || c.status === 'partial') && JSON.stringify(c.before) !== JSON.stringify(c.expect));
    // Almeno le richieste che cadevano nell'aiuto generico pur avendo un servizio disponibile.
    expect(reached.filter((c) => c.before.includes('help')).map((c) => c.id).length).toBeGreaterThanOrEqual(15);
  });
});
