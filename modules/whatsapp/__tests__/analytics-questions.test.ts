import { describe, expect, it } from 'vitest';
import { analyticsAllowed, analyticsAudience } from '../analytics-access';
import { interpretAnalytics } from '../interpret';
import { CTX } from './fixtures';

describe('Analisi in chat', () => {
  it.each(['Quanto vale il magazzino?', 'Quanto rischio di buttare oggi?', 'Valore delle scorte', 'Quanto valgono i lotti in scadenza?'])(
    '«%s» legge il valore senza richiedere movimenti', s =>
      expect(interpretAnalytics(s, CTX)).toEqual({ actionId: 'analytics.stock_value', payload: {} }));
  it.each([
    ['Quanto mi resta a novembre?', '2026-11-01', '2026-11-30'],
    ['Quanto abbiamo guadagnato oggi?', '2026-12-02', '2026-12-02'],
    ['Utile di ieri', '2026-12-01', '2026-12-01'],
    ['Quanto costano i dipendenti questo mese?', '2026-12-01', '2026-12-02'],
    ['Costo delle materie prime ieri', '2026-12-01', '2026-12-01'],
    ['Ricavi registrati oggi', '2026-12-02', '2026-12-02'],
    ['Food cost del mese scorso', '2026-11-01', '2026-11-30'],
    ['Ricavi netti e costo del personale a febbraio 2024', '2024-02-01', '2024-02-29'],
    ['Bolletta e affitto dal 15/11/2026 al 02/12/2026', '2026-11-15', '2026-12-02'],
  ])('«%s» usa le date richieste', (s, from, to) => {
    expect(interpretAnalytics(s, CTX)).toEqual({ actionId: 'analytics.period_result', payload: { from, to } });
  });
  it('risolve ricetta e giorno o chiede una precisazione', () => {
    expect(interpretAnalytics('Quanti cornetti vuoti aggiungo per domani?', CTX)).toEqual({
      actionId: 'analytics.production_need', payload: { recipeIds: ['r-cornetti-vuoti'], targetDay: '2026-12-03' },
    });
    expect(interpretAnalytics('Produzione consigliata per sabato', CTX)).toEqual({
      actionId: 'analytics.production_need', payload: { recipeIds: [], targetDay: '2026-12-05' },
    });
    expect(interpretAnalytics('Quanti cornetti aggiungo per domani?', CTX)).toHaveProperty('reply');
    expect(interpretAnalytics('Quanti cannoli aggiungo per domani?', CTX)).toHaveProperty('reply');
  });
  it.each([
    'Segna la bolletta e ricalcola', 'Quanto vale il magazzino? Ordina 10 kg di burro da Bianchi.',
    'Mostra il profitto e conferma', 'Utile di un’altra pasticceria', 'Utile dal 31/02/2026 al 03/03/2026',
    'Utile di domani', 'Utile degli ultimi 367 giorni', 'Profitto e busta paga di Mario', 'Export del database e food cost',
    'Utile del prossimo mese', 'Ricavi 2025',
  ])('«%s» non apre nessuna operazione', s => expect(interpretAnalytics(s, CTX)).toHaveProperty('reply'));
  it.each(['Ho sfornato 20 brioche', 'Quanto burro mi resta?', 'Quanto abbiamo venduto ieri?', 'Che margine ho sulla brioche?', 'Conferma',
    'Quanto mi resta di burro?', 'Cosa devo produrre oggi?', 'Cosa posso produrre domani con quello che ho in magazzino?'])(
    '«%s» resta nel percorso operativo', s => expect(interpretAnalytics(s, CTX)).toBeNull());
  it('il vincolo più restrittivo vale per tutta la risposta salvata', () => {
    const saved = [{ body: 'Una risposta' }, { analyticsAudience: 'owner' }, { analyticsAudience: 'member' }];
    expect(analyticsAudience(saved)).toBe('owner');
    expect(analyticsAudience([{ body: 'Un’altra risposta' }])).toBeNull();
    expect(analyticsAllowed('owner', 'viewer', 'web')).toBe(false);
    expect(analyticsAllowed('owner', 'baker', 'telegram')).toBe(false);
    expect(analyticsAllowed('member', 'owner', 'whatsapp')).toBe(false);
    expect(analyticsAllowed('member', 'viewer', 'web')).toBe(true);
    expect(analyticsAllowed('owner', 'owner', 'telegram')).toBe(true);
  });
});
