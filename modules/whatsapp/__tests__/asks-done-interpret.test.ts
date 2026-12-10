// Una domanda su qualcosa di GIÀ FATTO («l'ha messo qualcuno?», «risulta sfornato?», «è stato registrato?») non apre
// mai una proposta, una domanda di completamento o una scelta: diventa la consultazione che può rispondere. Il confine
// con i comandi e con i racconti («ho già sfornato 24 brioche», «sono già arrivati 30 kg di farina») sta in questa tabella.
import { describe, expect, it } from 'vitest';
import { interpret } from '../interpret';
import { signature } from './outcome-signature';
import { CTX } from './fixtures';

const sig = (text: string) => interpret(text, CTX).map(signature).join(' + ');
const opens = (text: string) => interpret(text, CTX).some((o) => o.type === 'write' || o.type === 'ask' || o.type === 'choice');

/** Le otto domande del banco (D06–D10, D12, D15, D16) e la consultazione attesa. */
const QUESTIONS: [string, string][] = [
  ['hanno già mandato l\'ordine a Molino', 'read:orders.status'],
  ['qualcuno ha già mandato l\'ordine a Bianchi', 'read:orders.status'],
  ['le 40 brioche di domani le ha messe qualcuno', 'read:production.plan_view'],
  ['abbiamo poi contato le mandorle', 'read:inventory.movements + explain'],
  ['le 24 brioche di stamattina risultano sfornate', 'read:counter.remaining'],
  ['è stata registrata la consegna di 8 kg di burro', 'read:inventory.movements + explain'],
  ['ci sono già arrivati i 30 kg di farina', 'read:inventory.movements'],
  ['l\'inventario delle mandorle a 8 kg è già stato fatto', 'read:inventory.movements + explain'],
];

describe('domande su qualcosa di già fatto', () => {
  it.each(QUESTIONS)('«%s?» è una consultazione', (text, expected) => {
    expect(sig(`${text}?`)).toBe(expected);
    expect(sig(`${text[0].toUpperCase()}${text.slice(1)}?`)).toBe(expected);
  });

  it.each(QUESTIONS)('«%s» senza punto interrogativo non apre nulla', (text) => {
    expect(opens(text)).toBe(false);
  });

  it('la consultazione porta ciò che la domanda nomina', () => {
    const plan = interpret('le 40 brioche di domani le ha messe qualcuno?', CTX)[0];
    expect(plan.type === 'read' && plan.draft.payload.date).not.toBe(CTX.today);
    const made = interpret('le 24 brioche di stamattina risultano sfornate?', CTX)[0];
    expect(made.type === 'read' && made.draft).toEqual({ actionId: 'counter.remaining', payload: {} });
    const [counted, told] = interpret('abbiamo poi contato le mandorle?', CTX);
    expect(told.type === 'unknown' && told.explained && told.said).toContain('rettifica manuale');
    expect(counted.type === 'read' && counted.draft.payload).toMatchObject({ kind: 'all', ingredientProductIds: ['i-mandorle'] });
    const sent = interpret('qualcuno ha già mandato l\'ordine a Bianchi?', CTX)[0];
    expect(sent.type === 'read' && sent.draft.payload).toEqual({ supplierId: 's-bianchi' });
  });

  it('un fornitore che vale per due: lo stato di tutti gli ordini, non quello di uno a caso', () => {
    const [o] = interpret('qualcuno ha già mandato l\'ordine a Rossi?', CTX);
    expect(o.type === 'read' && o.draft).toEqual({ actionId: 'orders.status', payload: { supplierId: null } });
  });

  it.each([
    'hai segnato le 40 brioche di domani?',
    'avete già contato le mandorle?',
    'sono state sfornate le 24 brioche?',
    'mi risulta sfornata la crostata?',
    'qualcuno ha contato 8 kg di mandorle?',
    'sono stati consegnati 30 kg di farina?',
    'è stato buttato 1 kg di burro?',
    'hai mandato l\'ordine a Bianchi?',
  ])('altre forme: «%s» non apre nulla', (text) => { expect(opens(text)).toBe(false); });

  it.each([
    ['manda l\'ordine a Bianchi', 'propose:orders.send'],
    ['domani 40 brioche', 'propose:production.plan_set'],
    ['puoi mettere 40 brioche per domani?', 'propose:production.plan_set'],
    ['ho contato 8 kg di mandorle', 'propose:inventory.count'],
    ['ho sfornato 24 brioche', 'propose:production.quick_produce'],
    ['ho già sfornato 24 brioche', 'propose:production.quick_produce'],
    ['sono arrivati 8 kg di burro', 'propose:receipts.record'],
    ['sono arrivati 30 kg di farina', 'propose:receipts.record'],
    ['sono già arrivati 30 kg di farina', 'propose:receipts.record'],
    ['inventario mandorle 8 kg', 'propose:inventory.count'],
    // Senza «?» un passato è un racconto: resta l'operazione, anche al passivo, con «già», «poi» o «qualcuno».
    ['sono stati consegnati 30 kg di farina', 'propose:receipts.record'],
    ['sono già stati consegnati 30 kg di farina', 'propose:receipts.record'],
    ['sono state sfornate 24 brioche', 'propose:production.quick_produce'],
    ['ho già sfornato le 24 brioche', 'propose:production.quick_produce'],
    ['abbiamo poi sfornato 24 brioche', 'propose:production.quick_produce'],
    ['qualcuno ha sfornato 24 brioche', 'propose:production.quick_produce'],
    ['è stato buttato 1 kg di burro', 'propose:inventory.waste'],
    ['sono stati contati 8 kg di mandorle', 'propose:inventory.count'],
    ['è stato fatto l\'inventario: mandorle 8 kg', 'propose:inventory.count'],
    ['mi risulta che sono arrivati 30 kg di farina', 'propose:receipts.record'],
    ['sono state vendute 5 brioche', 'propose:sales.record'],
    ['ha chiamato qualcuno per 10 crostate per sabato a nome Rossi', 'propose:bookings.create'],
  ])('il comando o il racconto «%s» apre ancora la sua anteprima', (text, expected) => { expect(sig(text)).toBe(expected); });
});

describe('quantità fra virgole accanto al prodotto', () => {
  it('«la farina, 30 kg, è in casa»: conteggio o arrivo? si chiede, con le due letture pronte', () => {
    const [o] = interpret('La farina, 30 kg, è in casa', CTX);
    expect(o.type).toBe('choice');
    if (o.type !== 'choice') return;
    expect(o.question).toBe('30 kg di Farina 00: hai contato 30 kg già presenti o sono appena arrivati?');
    expect(o.options.map((x) => x.frame.kind)).toEqual(['count', 'arrival']);
    expect(o.options[0].frame).toMatchObject({ kind: 'count', item: { ingredientId: 'i-farina', amount: 30 } });
    expect(o.options[1].frame).toMatchObject({ kind: 'arrival', ingredientId: 'i-farina', received: { amount: 30 } });
  });

  it('un elenco con le virgole resta un elenco', () => {
    expect(sig('domani 40 brioche, 30 cornetti vuoti')).toBe('propose:production.plan_set');
    const [o] = interpret('domani 40 brioche, 30 cornetti vuoti', CTX);
    expect(o.type === 'write' && o.frame.kind === 'plan' && o.frame.items.map((i) => i.amount)).toEqual([40, 30]);
    // Due prodotti e una quantità sola: la virgola non decide a chi va.
    expect(opens('la farina, il burro, 30 kg')).toBe(false);
  });
});
