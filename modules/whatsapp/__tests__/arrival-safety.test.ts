import { describe, expect, it } from 'vitest';
import { amendFrame, answerPending, interpret, preserveOriginal, protectedStockRequest } from '../interpret';
import { checkPhrase } from '../phrase';
import { amendReceiving } from '../receiving-amend';
import { findQuantities, tokenize } from '../language';
import { CTX } from './fixtures';

const run = (text: string) => interpret(text, CTX);
const grams = { ...CTX, catalog: { ...CTX.catalog, ingredients: CTX.catalog.ingredients.map(i =>
  i.id === 'i-burro' ? { ...i, unit: 'g' as const } : i) } };
const split = "arrivati 7 kg di burro: 4 sull'ordine e 3 senza";
const waiting = 'Del burro ne aspettavo dieci chili, ne sono arrivati otto';

describe('Lettura della richiesta originale di magazzino', () => {
  it.each(['segna la prenotazione di Rossi consegnata', 'la fattura di Rossi è arrivata', 'preventivo -100 euro', 'è arrivato tutto come da ddt'])('lascia al suo ambito %s', text => {
    expect(protectedStockRequest(text, CTX)).toBeNull();
  });
  it.each(['ho contato 8 kg di mandorle', 'ho contatto 8kg di mandorle'])('conserva il conteggio in %s', text => {
    expect(run(text)).toMatchObject([{ type: 'write', draft: { actionId: 'inventory.count', payload: { ingredientProductId: 'i-mandorle', countedQuantity: 8 } } }]);
  });
  it.each([['1.500 g', 1500], ['1.500,5g', 1500.5], ['0.125 kg', 0.125], ['1.5 kg', 1.5], ['1,5 chilo', 1.5]] as const)('legge %s', (text, amount) => {
    expect(findQuantities(tokenize(text), new Set())).toMatchObject([{ amount, unit: { kind: 'stock' } }]);
  });
  it('distingue la fine di una scorta da uno scarto', () => {
    expect(run('1.500 g di zucchero finiti')).toMatchObject([{ type: 'choice', question: expect.stringMatching(/1\.?500 g/u),
      options: [{ frame: { kind: 'count', item: { amount: 0 } } }, { frame: { kind: 'waste', item: { amount: 1500, unit: 'g' } } }] }]);
  });
  it.each([
    'Ricevuti 2 kg di burro, 3 kg di farina mancanti',
    'Ricevuti 2 kg di burro e mancano 3 kg di farina',
    'Mancano 3 kg di farina, arrivati 2 kg di burro',
    'Consegnati 2 kg di burro, 3 kg di farina in meno',
  ])('limita il carico alla parte ricevuta in «%s»', text => {
    const request = protectedStockRequest(text, CTX);
    expect(preserveOriginal(text, run(text))).toBe(true);
    expect(request).toMatchObject([{ type: 'write', draft: { actionId: 'receipts.record',
      payload: { ingredientProductId: 'i-burro', receivedQty: 2, unit: 'kg' } }, notes: [expect.stringContaining('Farina')] }]);
    expect(run(text)).toEqual(request);
  });
  it.each([
    '3 kg di farina mancanti',
    'Ricevuti 2 kg di burro e 3 kg di farina, manca 1 kg',
    'Sono arrivati 8 kg di burro, mancano 2 kg di burro',
    'Ricevuti 2 kg di burro 3 kg di farina mancanti',
    'Ho finito il turno con 2 kg di burro',
    'Abbiamo finito la giornata con 2 kg di burro',
    'Ho terminato il turno con 2 kg di burro',
    'A fine turno 2 kg di burro',
    'Ho chiuso la giornata con 2 kg di burro',
    'Ho finito la pulizia con 2 kg di burro',
  ])('non inventa carichi, azzeramenti o scarti in «%s»', text => {
    expect(protectedStockRequest(text, CTX)).toMatchObject([{ type: 'unknown', explained: true }]);
    expect(run(text)).toMatchObject([{ type: 'unknown', explained: true }]);
  });
  it('tiene esplicita la giacenza letta a fine turno', () => {
    const text = 'Ho finito il turno con 2 kg di burro';
    expect(preserveOriginal(text, run(text))).toBe(true);
    expect(run('Ho finito il turno con 2 kg di burro')).toMatchObject([
      { type: 'unknown', said: expect.stringContaining('2 kg di Burro') },
    ]);
  });
  it.each([
    'Ricevuti 2 kg di burro, 3 kg di farina non arrivati',
    'Sono arrivati 2 kg di burro, non sono arrivati 3 kg di farina',
    'Non sono arrivati 3 kg di farina',
  ])('non carica quanto negato in «%s»', text => {
    const out = run(text);
    expect(out.some(o => o.type === 'write' && o.frame.kind === 'arrival' && o.frame.ingredientId !== 'i-burro')).toBe(false);
  });
  it('propone solo il prodotto terminato, senza azzerare quello che sta finendo', () => {
    expect(run('tanto la farina sta finendo, ah e segna che ho finito il burro')).toMatchObject([
      { type: 'write', draft: { actionId: 'inventory.count', payload: { countedQuantity: 0, ingredientProductId: 'i-burro' } } },
    ]);
  });
  it('mantiene distinti atteso e ricevuto anche quando il prodotto è gestito in grammi', () => {
    expect(checkPhrase(waiting, 'Del burro ne aspettavo otto chili, ne sono arrivati dieci')).not.toBeNull();
    expect(checkPhrase(split, "arrivati 7 kg di burro: 3 sull'ordine e 4 senza")).not.toBeNull();
    expect(protectedStockRequest(waiting, grams)).toMatchObject([{ type: 'write', draft: { actionId: 'receipts.record',
      payload: { ingredientProductId: 'i-burro', receivedQty: 8000, unit: 'g', saidExpected: 10, saidExpectedUnit: 'kg' } } }]);
  });
  it.each([split, "arrivati 7 kg di burro, 3000 g senza ordine e 4 sull’ordine"])('separa le quote di %s', text => {
    expect(protectedStockRequest(text, CTX)).toMatchObject([
      { type: 'write', draft: { actionId: 'receipts.record', payload: { receivedQty: 4, split: true, ingredientProductId: 'i-burro' } } },
      { type: 'write', draft: { actionId: 'receipts.record_without_order', payload: { receivedQty: 3, split: true, ingredientProductId: 'i-burro' } } },
    ]);
  });
  it.each([split.replace('7 kg', '8 kg'), split.replace('3 senza', '3 l senza'), split.replace('burro', 'pistacchio'),
    split.replace('burro', 'burro e latte'), split.replace('3 senza', 'il resto senza'),
    'Latticini Nuovi Srl mi ha mandato 5 kg di panna', 'tutto arrivato per Molino Blu',
    'sono arrivati da Latticini Nuovi 5kg di burro', 'tutto arrivato per',
    'sono arrivati 4 kg di burro da Latticini Nuovi Srl', 'sono arrivati -2 kg di burro', 'sono arrivati −2kg di burro',
    'sono arrivati meno due chili di burro'])('ferma %s', text => {
    expect(protectedStockRequest(text, CTX)).toMatchObject([{ type: 'unknown', explained: true }]);
  });
  it('limita l’arrivo completo al fornitore nominato', () => {
    expect(protectedStockRequest('tutto arrivato per Molino Verdi', CTX)).toMatchObject([
      { type: 'write', draft: { actionId: 'receipts.receive_all', payload: { supplierId: 's-molino' } } },
    ]);
  });
  it('mantiene il segno anche nelle conferme e nel DDT', () => {
    const [proposal] = run('sono arrivati 10 kg di burro');
    if (proposal.type !== 'write') throw Error('Manca la proposta');
    expect(answerPending({ field: 'arrival_amount', frame: proposal.frame }, '-2 kg', CTX)).toMatchObject({ type: 'unknown' });
    expect(amendFrame(proposal.frame, '-2 kg', CTX)).toMatchObject({ type: 'unknown' });
    expect(amendReceiving('riga 1: -2 kg', [{ description: 'Burro', product: 'Burro' }], [])).toBeNull();
    expect(checkPhrase('Sono arrivati -2 kg di burro', 'Sono arrivati 2 kg di burro')).not.toBeNull();
  });
});
