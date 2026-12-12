import { describe, expect, it } from 'vitest';
import { addition, costFollowUp, naturalAnswer, restoreScenario, scenarioRequest } from '../scenario';

const user = '11111111-1111-4111-8111-111111111111';
const org = '22222222-2222-4222-8222-222222222222';
const recipeId = '33333333-3333-4333-8333-333333333333';
const catalog = { recipes: [{ id: recipeId, name: 'Crostata', basePortions: 12, piecesPerBatch: null }], ingredients: [], suppliers: [] };
const date = '2026-12-13';
const saved = { userId: user, organizationId: org, date, items: [{ recipeId, amount: 20, unit: 'pieces' }] };
describe('simulazione Telegram', () => {
  it('protegge la domanda numerata senza promuovere citazioni a comandi', () => {
    expect(addition('2. «E se aggiungessi 20 crostate?»')).toBe(true);
    expect(addition('«Aggiungi 20 crostate»')).toBe(false);
    expect(costFollowUp('3. «Quanto mi costerebbe farle?»')).toBe(true);
    expect(costFollowUp('Quanto costa il burro?')).toBe(false);
  });
  it('limita i riferimenti a persona, laboratorio, data, ricetta attiva e quantità valide', () => {
    expect(restoreScenario(saved, user, org, catalog, date)?.simulationOnly).toBe(true);
    expect(restoreScenario(saved, org, org, catalog, date)).toBeNull();
    expect(restoreScenario(saved, user, user, catalog, date)).toBeNull();
    expect(restoreScenario(saved, user, org, catalog, '2026-12-14')).toBeNull();
    expect(restoreScenario(saved, user, org, { ...catalog, recipes: [] }, date)).toBeNull();
    expect(restoreScenario({ ...saved, items: [] }, user, org, catalog, date)).toBeNull();
  });
  it('non confonde porzioni e pezzi e non associa kg a pezzi', () => {
    expect(scenarioRequest('Se aggiungessi 20 crostate?', catalog, date, date, null)).toMatchObject({ type: 'ask', pending: { field: 'recipe_yield' } });
    expect(scenarioRequest('Se aggiungessi 20 kg di crostata?', catalog, date, date, null).type).toBe('unknown');
  });
  it('usa i dati verificati solo nei posti ammessi', () => {
    const slots = { dati: 'Burro 5 kg' };
    expect(naturalAnswer('Ho controllato. {dati}', slots)).toBe('Ho controllato. Burro 5 kg');
    for (const s of ['Salvato. {dati}', '100 € {dati}', '{dati}{dati}', 'Per {quantita} di {ricetta} spenderesti {costo} di ingredienti.']) {
      expect(naturalAnswer(s, slots)).toBeNull();
    }
  });
});
