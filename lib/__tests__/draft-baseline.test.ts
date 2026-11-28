import { describe, it, expect } from 'vitest';
import { draftSaveDecision } from '../draft-baseline';

/** Logica V5 di useDeviceDraft prima della correzione, copiata per riprodurre il difetto. */
function v5Decision(baseline: string | null, json: string, o: { decided: boolean; saveInitial: boolean; savedAt: string | null }) {
  if (!o.decided) return { baseline, save: false };
  if (baseline === null) return { baseline: json, save: o.saveInitial };
  if (json === baseline && o.savedAt === null) return { baseline, save: false };
  return { baseline, save: true };
}

type Decide = typeof draftSaveDecision;
/** Sequenza reale: render all'apertura (hook non ancora deciso), poi la prima modifica. */
function firstEditSaved(decide: Decide | typeof v5Decision): boolean {
  const opened = JSON.stringify({ notes: '' });
  const edited = JSON.stringify({ notes: 'una modifica' });
  const a = decide(null, opened, { decided: false, saveInitial: false, savedAt: null });
  // l'effetto del form non riparte quando `decided` diventa true (dipendenze: solo i dati)
  const b = decide(a.baseline, edited, { decided: true, saveInitial: false, savedAt: null });
  return b.save;
}

describe('prima modifica di una bozza (vendita, carrello, chiusura banco, piano, import)', () => {
  it('riproduce il difetto V5: la prima modifica non veniva salvata', () => {
    expect(firstEditSaved(v5Decision)).toBe(false);
  });

  it('corretto: il riferimento è il form all’apertura, la prima modifica si salva', () => {
    expect(firstEditSaved(draftSaveDecision)).toBe(true);
  });

  it('il form aperto e non toccato non diventa una bozza', () => {
    const opened = JSON.stringify({ notes: '' });
    const a = draftSaveDecision(null, opened, { decided: true, saveInitial: false, savedAt: null });
    expect(a.save).toBe(false);
    expect(draftSaveDecision(a.baseline, opened, { decided: true, saveInitial: false, savedAt: null }).save).toBe(false);
  });

  it('saveInitial (revisione import): la prima istantanea si salva solo a decisione presa', () => {
    expect(draftSaveDecision(null, '{"r":1}', { decided: true, saveInitial: true, savedAt: null }).save).toBe(true);
    expect(draftSaveDecision(null, '{"r":1}', { decided: false, saveInitial: true, savedAt: null }).save).toBe(false);
  });

  it('finché c’è una bozza da riprendere non si sovrascrive', () => {
    expect(draftSaveDecision('{"a":1}', '{"a":2}', { decided: false, saveInitial: false, savedAt: null }).save).toBe(false);
  });

  it('dopo un salvataggio, tornare al valore di apertura si salva (la bozza va aggiornata)', () => {
    expect(draftSaveDecision('{"a":1}', '{"a":1}', { decided: true, saveInitial: false, savedAt: '2026-11-28T10:00:00Z' }).save).toBe(true);
  });
});
