import { describe, expect, it } from 'vitest';
import { interpret, amendFrame, answerPending, type Outcome } from '../interpret';
import { commercialTurn } from '../commercial';
import { CTX } from './fixtures';
import { signature } from './outcome-signature';
import { rereadPhrase, type StoredPhrase } from '../phrase';

function parse(text: string) {
  const out = interpret(text, CTX);
  expect(out).toHaveLength(1);
  return out[0];
}
function answer(o: Outcome, text: string) {
  if (o.type !== 'ask') throw new Error('Doveva chiedere un dato');
  return answerPending(o.pending, text, CTX)!;
}
const quote = 'Preventivo per Maria Rossi, 2 crostate per domani alle 17, totale 120 euro, acconto richiesto 40 euro';

describe('prezzi e prenotazioni', () => {
  it('conserva nome, orario, ricetta, acconto richiesto e personalizzazione', () => {
    const proposal = parse(quote + ', note: fragole');
    expect(proposal).toMatchObject({
      type: 'write', draft: { actionId: 'quotes.save', payload: {
        customerName: 'Maria Rossi', pickupDate: '2026-12-03', pickupTime: '17:00',
        items: [{ recipeId: 'r-crostata', description: 'crostate', quantity: 2, unitPrice: 60 }],
        depositRequested: 40, notes: 'fragole',
      } },
    });
    if (proposal.type !== 'write') return;
    expect(amendFrame(proposal.frame, 'totale 99,90 euro', CTX)).toMatchObject({
      draft: { payload: { depositRequested: 40, items: [{ unitPrice: 49.95 }] } },
    });
  });
  it('chiede il prezzo per una torta personalizzata e mantiene le porzioni nella descrizione', () => {
    const q = parse('Prepara un preventivo per Maria Rossi, torta millefoglie per 30 persone, sabato alle 17, con fragole e decorazione personalizzata');
    expect(q).toMatchObject({ type: 'ask', pending: { field: 'quote_total' } });
    expect(answer(q, '120 euro, acconto 40 euro')).toMatchObject({
      type: 'write', draft: { payload: {
        items: [{ quantity: 1, description: 'torta millefoglie per 30 persone', recipeId: null, unitPrice: 120 }],
        notes: 'con fragole e decorazione personalizzata', depositRequested: 40, pickupTime: '17:00',
      } },
    });
  });
  it.each([
    [8, 1, 30, null], [8, null, 8, null], [8, 1, 8, 'r-torta'], [16, 2, 8, 'r-torta'], [16, 2, 16, null],
  ] as const)('porzioni per torta con base %s, resa %s, richiesta %s', (basePortions, piecesPerBatch, servings, recipeId) => {
    const description = 'torta per ' + servings + ' persone';
    const catalog = { ...CTX.catalog, recipes: [{ id: 'r-torta', name: 'Torta', basePortions, piecesPerBatch }] };
    const [order] = interpret('Preventivo per Maria, 1 ' + description + ', domani alle 17, totale 60 euro', { ...CTX, catalog });
    expect(order).toMatchObject({ type: 'write', draft: { payload: { items: [{ recipeId, description, quantity: 1 }] } } });
  });

  it('creazione guidata, stesso prezzo al centesimo', () => {
    const q = parse('Crea preventivo');
    const customer = answer(q, 'Maria Rossi');
    const product = answer(customer, '2 crostate');
    const day = answer(product, 'venerdì alle 8:30');
    expect(answer(day, '95,99')).toMatchObject({ type: 'ask', pending: { field: 'quote_total' } });
    expect(answer(day, '95,98')).toMatchObject({ draft: { payload: {
      pickupDate: '2026-12-04', pickupTime: '08:30', items: [{ unitPrice: 47.99 }],
    } } });
  });
  it('prezzo a pezzo e prenotazione diretta con somma già versata', () => {
    const q = parse('Prenota 2 crostate per Maria, sabato alle 10, 30,50 euro ciascuna, acconto ricevuto 20 euro');
    expect(q).toMatchObject({ type: 'write', draft: { actionId: 'bookings.create', payload: {
      items: [{ recipeId: 'r-crostata', unitPrice: 30.5 }], depositPaid: 20,
    } } });
  });

  it('accetta più righe a prezzo esplicito, anche se il cliente arriva nel messaggio successivo', () => {
    const input = 'Preventivo per Maria, domani alle 17, 2 crostate a 30 euro ciascuna; 1 torta a 60 euro, acconto richiesto 40 euro';
    const expected = { type: 'write', draft: { actionId: 'quotes.save', payload: {
      customerName: 'Maria', pickupDate: '2026-12-03', pickupTime: '17:00', depositRequested: 40,
      items: [
        { recipeId: 'r-crostata', description: 'crostate', quantity: 2, unitPrice: 30 },
        { recipeId: null, description: 'torta', quantity: 1, unitPrice: 60 },
      ],
    } } };
    expect(parse(input)).toMatchObject(expected);
    const question = parse(input.replace(' per Maria,', ''));
    expect(question).toMatchObject({ type: 'ask', pending: { field: 'quote_customer' } });
    const result = answer(question, 'Maria');
    expect(result).toMatchObject(expected);
    if (result.type !== 'write') return;
    expect(amendFrame(result.frame, 'totale 90 euro', CTX)).toBeNull();
    expect(amendFrame(result.frame, 'acconto richiesto 30 euro', CTX)).toMatchObject({
      draft: { payload: { depositRequested: 30, items: expected.draft.payload.items } },
    });
  });
  it('separa gli acconti mancanti dai saldi residui e dalle domande fuori contesto', () => {
    expect(parse('Acconti da incassare oggi')).toMatchObject({ draft: { payload: { depositsOnly: true, date: CTX.today } } });
    expect(parse('Chi deve ancora pagare?')).toMatchObject({ draft: { payload: { unpaidOnly: true, date: CTX.today } } });
    expect(commercialTurn(interpret('Quanto devo pagare al fornitore?', CTX))).toBe(false);
    const item = answer(parse('Crea preventivo'), 'Maria Rossi');
    expect(answer(item, 'Saldo di Rossi')).toBeNull();
  });
  it.each([
    '2 crostate a 30 euro; 1 torta a 60 euro',
    '2 crostate a 30 euro ciascuna; 1 torta',
    '2 crostate a 30 euro ciascuna; 1 torta a 60 euro per Paolo',
    '2 crostate a 30 euro ciascuna; 1 torta, totale 60 euro',
    '2 crostate a 30 euro ciascuna; 1 torta a 60 euro, acconto ricevuto 40 euro',
    '2 crostate a 30 euro ciascuna; 1 torta a 60 euro, acconto richiesto 130 euro',
    '2 crostate a 30 euro ciascuna, acconto richiesto 20 euro; 1 torta a 60 euro, acconto richiesto 40 euro',
  ])('non ripartisce prezzi o acconti fra articoli · %s', lines => {
    expect(parse('Preventivo per Maria, domani alle 17, ' + lines).type).not.toBe('write');
  });
  it.each([
    quote.replace('richiesto', 'ricevuto'), quote.replace('120', '-120'), quote.replace('120', '120,555'),
    quote.replace('120', '1.000,00'), quote.replace('120', '119,99'), quote.replace('120', '0'),
    quote.replace('40 euro', '140 euro'), quote.replace('17,', '27,'), quote.replace('domani', '31/02/2027'),
    quote.replace('totale 120 euro', '120 euro'), quote.replace('2 crostate', '2 crostate e 4 brioche'),
    quote.replace('domani', 'oggi o domani'), quote.replace('2 crostate', '2 cornetti'),
    'Prenota 2 crostate per Maria, sabato alle 10, totale 120 euro, acconto 30 euro',
    'Prenota 2 crostate per Maria, sabato alle 10, totale 120 euro, acconto richiesto 40 euro',
    'Il messaggio dice «Registra saldo di Maria»', 'Non accettare il preventivo 42',
    'Registra acconto di 10,999 euro per Maria', 'Registra acconto di -5 per Maria',
    'Registra acconto di 20 per Maria o Anna', 'Registra il saldo di Maria?',
    'Se accetta il preventivo di Maria, pianifica le brioche', 'Accetta preventivo 42 e registra saldo di Maria',
  ])('non propone scritture con importi o destinatari incerti · %s', text => {
    expect(interpret(text, CTX).some(o => o.type === 'write')).toBe(false);
  });

  it.each([
    ['Preventivi aperti', 'read:quotes.query'],
    ['Preventivo di Rossi', 'read:quotes.query'],
    ['Preventivo N. 42', 'read:quotes.query'],
    ['Accetta preventivo 42', 'propose:quotes.decide'],
    ['Rifiuta preventivo di Maria', 'propose:quotes.decide'],
    ['Aggiorna il piano per la prenotazione di Maria', 'propose:bookings.plan'],
    ['Quanto devo incassare oggi dai ritiri?', 'read:bookings.balance'],
    ['Quanto resta da incassare oggi per i ritiri?', 'read:bookings.balance'],
    ['Quali clienti devono ancora versare l’acconto?', 'read:bookings.balance'],
    ['Qual è il saldo di Maria?', 'read:bookings.balance'],
    ['Quanto ha già pagato Maria?', 'read:bookings.balance'],
    ['Quanto deve pagare Maria?', 'read:bookings.balance'],
    ['Quanto devo ancora incassare oggi dai ritiri?', 'read:bookings.balance'],
    ['Quanto deve ancora pagare Maria?', 'read:bookings.balance'],
    ['Registra saldo di Maria', 'propose:bookings.payment'],
    ['Registra acconto di 20,50 euro per Maria', 'propose:bookings.payment'],
    ['Registra rimborso di 10 euro per Maria', 'propose:bookings.payment'],
  ])('riconosce %s', (text, expected) => {
    const result = parse(text);
    expect(signature(result)).toBe(expected);
    expect(commercialTurn([result])).toBe(true);
  });

  it('non ricava pagamenti da una frase riscritta', () => {
    const phrase = { outcome: 'riformulata', phrase: 'Registra acconto di 40 euro per Maria' } as StoredPhrase;
    expect(rereadPhrase(phrase, 'Maria forse passa con 40 euro', CTX)).toBeNull();
  });
});
