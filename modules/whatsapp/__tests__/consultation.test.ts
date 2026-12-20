import { describe, expect, it } from 'vitest';
import { CTX } from './fixtures';
import { interpret, type Outcome } from '../interpret';

const ctx = { ...CTX, catalog: { ...CTX.catalog, ingredients: [
  ...CTX.catalog.ingredients,
  { id: 'cream', name: 'Alba Crema UHT 6x2', unit: 'l' as const, supplierId: null, unitPrice: 3 },
] } };
const opens = (o: Outcome) => o.type === 'choice' || o.type === 'write' || o.type === 'ask' || o.type === 'reported';

describe('Il significato della richiesta intera prevale sulle frasi isolate', () => {
  it.each([
    'Solo i due Alba. Dammi i kg separati e totali e il valore complessivo ai prezzi dei lotti residui, non al prezzo del catalogo.',
    'Solo i due Alba',
    'Quanto costa il latte? Domani 2 kg di burro',
    'Quando scade il burro? Domani 2 kg di burro',
    'Soltanto le 3 Alba. Mostrami il totale in litri.',
    'Le due Alba, quanto valgono in totale?',
    'Per 100 cornetti alla crema, quanta farina serve nel solo impasto? Calcola anche il burro con dosi frazionabili.',
    'Per 8 crostate, quanta crema serve? Tieni le dosi frazionarie.',
    'Mi confronti le due farine? Farina 00 8 kg.',
    'Farina 00 8 kg. A quanto ammonta il valore dei lotti?',
    'Latte intero 4 litri. Vorrei sapere il costo totale.',
    'Confronta le consegne e le fatture di novembre. Associa il DDT 12 alla fattura 13?',
    'Per i due lotti di burro. Calcola la differenza di prezzo',
    'Quanto burro abbiamo buttato a ottobre? 3 kg di burro.',
    'Se consumassi 3 kg di burro, quanto avrei ancora in magazzino?',
    'Solo una simulazione. 8 kg di farina 00. Non salvare.',
  ])('non apre una pratica per «%s»', body => {
    const out = interpret(body, ctx);
    expect(out.length).toBeGreaterThan(0);
    expect(out.filter(opens)).toEqual([]);
  });
  it.each(['2 l di latte intero', '8 kg di burro', 'Sono arrivati 5 kg di burro', 'Ho contato 3 kg di burro',
    'Ho buttato 2 kg di burro', 'Puoi mettere 40 brioche per domani?', 'Ho sfornato 10 brioche',
  ])('mantiene la richiesta operativa «%s»', body => {
    expect(interpret(body, ctx).some(opens)).toBe(true);
  });
});
