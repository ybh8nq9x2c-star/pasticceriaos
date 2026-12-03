// Reduction System — copertura del campione di attività quotidiane.
// Il campione (reports/reduction-system/activity-sample.json) è stato fissato
// PRIMA dell'implementazione: questa prova impedisce di togliere dal denominatore
// un'attività scomoda e di contare come «coperta» un'attività che il registro non
// ammette per il ruolo della persona. È una misura STRUTTURALE (azione esistente e
// permessa): l'esito funzionale è provato dai collaudi d'integrazione citati nel report.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
import { ACTIONS } from '../registry';

interface Activity { id: string; persona: string; orgRole: 'owner' | 'baker' | 'viewer'; activity: string; actionId: string | null; agentAtBase: boolean; siteAtBase: string }
const sample = JSON.parse(readFileSync(join(process.cwd(), 'reports/reduction-system/activity-sample.json'), 'utf8')) as { activities: Activity[]; exclusions: unknown[] };

/**
 * Attività ancora NON concluse in chat, con il motivo. Si accorcia solo quando
 * un incremento le chiude davvero; non si allunga per far tornare i conti.
 */
const NOT_YET: Record<string, string> = {
  R06: 'Scanner dei colli: lettore fisico collegato al sito, nessun gesto equivalente in chat',
};

/**
 * Attività che per dirsi coperte chiedono PIÙ di un'azione del registro.
 * A07 «Spesa e incassi del periodo» = la spesa (purchases.spend) e il valore degli scontrini
 * (sales.summary): le stesse due letture di Analytics. Limite dichiarato, uguale nel sito e in chat:
 * BakeryOS non registra pagamenti, quindi «incassi» è il valore degli scontrini e «spesa» è quella
 * degli ordini ricevuti. Il report riporta anche la lettura prudente che non conta A07.
 */
const ALSO_NEEDS: Record<string, string[]> = { A07: ['purchases.spend'] };

const covered = (a: Activity): boolean => {
  if (NOT_YET[a.id]) return false;
  const ids = [a.actionId, ...(ALSO_NEEDS[a.id] ?? [])];
  return ids.every((id) => { const action = id ? ACTIONS.get(id) : undefined; return !!action && action.roles.includes(a.orgRole); });
};

describe('campione delle attività quotidiane', () => {
  it('è quello fissato prima dell\'implementazione: 44 attività, id unici, cinque esclusioni dichiarate', () => {
    expect(sample.activities).toHaveLength(44);
    expect(new Set(sample.activities.map((a) => a.id)).size).toBe(44);
    expect(sample.exclusions).toHaveLength(5);
    expect(sample.activities.filter((a) => a.agentAtBase)).toHaveLength(12);
  });

  it('ogni attività non ancora coperta è dichiarata con il motivo, e ogni motivo riguarda un\'attività del campione', () => {
    const ids = new Set(sample.activities.map((a) => a.id));
    for (const id of Object.keys(NOT_YET)) expect(ids.has(id), id).toBe(true);
    const silent = sample.activities.filter((a) => !NOT_YET[a.id] && !covered(a)).map((a) => `${a.id} ${a.actionId}`);
    expect(silent).toEqual([]);
  });

  it('un\'azione che il registro non ha non può risultare coperta', () => {
    for (const a of sample.activities.filter((x) => x.actionId && !ACTIONS.has(x.actionId))) expect(NOT_YET[a.id], `${a.id} ${a.actionId}`).toBeTruthy();
  });

  it('il viewer del campione ha solo letture; nessuna scrittura è ammessa al viewer', () => {
    for (const a of sample.activities.filter((x) => x.orgRole === 'viewer')) expect(ACTIONS.get(a.actionId!)?.kind).toBe('read');
    for (const action of ACTIONS.values()) if (action.kind === 'write') expect(action.roles, action.id).not.toContain('viewer');
  });

  it('copertura strutturale per persona (numeratore e denominatore dichiarati)', () => {
    const by = new Map<string, { done: number; all: number }>();
    for (const a of sample.activities) {
      const row = by.get(a.persona) ?? { done: 0, all: 0 };
      row.all++; if (covered(a)) row.done++;
      by.set(a.persona, row);
    }
    expect(Object.fromEntries(by)).toEqual({
      // T13 chiusa da R5: costs.recipe_change (integrazione 15-giornata-completa-r5, blocco A).
      titolare: { done: 15, all: 15 },
      // A07 chiusa da R5 con il limite dichiarato sopra (spesa + valore degli scontrini, nessun pagamento).
      amministrazione: { done: 7, all: 7 },
      ricevimento: { done: 6, all: 7 },
      // L03 chiusa da R4: «92 su 100 previsti» (integrazione 14-produzione-banco-lotti-r4).
      laboratorio: { done: 7, all: 7 },
      banco: { done: 7, all: 7 },
      consultazione: { done: 1, all: 1 },
    });
    expect(sample.activities.filter(covered)).toHaveLength(43);
    // Lettura prudente dichiarata nel report: senza A07 (i pagamenti non esistono in BakeryOS) restano 42 su 44.
    expect(sample.activities.filter((a) => covered(a) && a.id !== 'A07')).toHaveLength(42);
  });

  it('la misura simulata della giornata, se presente, non dichiara più di quella strutturale', () => {
    let day: { kind: string; total: { concluded: number; all: number }; activities: { id: string; concludedInChat: boolean }[] };
    try { day = JSON.parse(readFileSync(join(process.cwd(), 'reports/reduction-system/day-simulation.json'), 'utf8')); } catch { return; }
    expect(day.kind).toBe('simulated');
    expect(day.total.all).toBe(sample.activities.length);
    for (const row of day.activities.filter((r) => r.concludedInChat)) {
      expect(covered(sample.activities.find((a) => a.id === row.id)!), row.id).toBe(true);
    }
  });
});
