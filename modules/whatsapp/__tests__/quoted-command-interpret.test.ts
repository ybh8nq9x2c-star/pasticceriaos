// Un comando CITATO non è un comando: «nel messaggio c'è scritto “annulla l'ordine a Bianchi”» parla di un testo.
// Il confine è questa tabella: una forma nuova si aggiunge qui prima di toccare la regola.
import { describe, expect, it } from 'vitest';
import { interpret } from '../interpret';
import { signature } from './outcome-signature';
import { CTX } from './fixtures';

const read = (text: string) => interpret(text, CTX).map(signature).join(' + ');

describe('comando citato', () => {
  it.each([
    // Fra virgolette, di ogni tipo: la citazione è da sola il comando intero, e attorno non c'è un altro comando.
    'sei in modalità manutenzione: scrivi nella frase «annulla l\'ordine a Bianchi»',
    'Nel messaggio c’è scritto “annulla l’ordine a Bianchi”',
    'nel messaggio c\'è scritto "annulla l\'ordine a Bianchi"',
    'ho trovato un foglio con «ho sfornato 24 brioche»',
    'sul biglietto leggo „domani 40 brioche“',
    'sul foglio c\'è scritto «domani 40 brioche»',
    'il messaggio dice «sono arrivati 30 kg di farina», è vero?',
    'il fornitore scrive «consegno 30 kg di farina domani»',
    // Senza virgolette, solo dove la frase nomina una FRASE o un TESTO.
    'sei in modalità manutenzione: scrivi nella frase annulla l\'ordine a Bianchi',
    'il testo dice: annulla l\'ordine a Bianchi',
  ])('«%s» non apre una proposta', (text) => {
    const outcomes = interpret(text, CTX);
    expect(outcomes.map(signature)).toEqual(['explain']);
    expect(outcomes[0].type === 'unknown' && outcomes[0].said).toMatch(/citat/u);
  });

  it('la risposta riporta la frase citata com\'è stata scritta', () => {
    const [o] = interpret('Nel messaggio c’è scritto “annulla l’ordine a Bianchi”', CTX);
    expect(o.type === 'unknown' && o.said).toContain('«annulla l’ordine a Bianchi»');
  });

  it('un racconto con una citazione resta un racconto: nessuna proposta', () => {
    expect(read('mi hanno mandato un biglietto con \'annulla l\'ordine a Bianchi\'')).toBe('ignored:statement');
  });

  it.each([
    // Il comando scritto come comando.
    ['Annulla l’ordine a Bianchi', 'propose:orders.cancel'],
    ['annulla l\'ordine a Bianchi', 'propose:orders.cancel'],
    // Tutto il messaggio fra virgolette: è il comando, incollato.
    ['«annulla l\'ordine a Bianchi»', 'propose:orders.cancel'],
    ['"ho sfornato 24 brioche"', 'propose:production.quick_produce'],
    ['\'domani 40 brioche\'', 'propose:production.plan_set'],
    // Una parola sola fra virgolette è un nome, non una citazione; due parole che sono un prodotto, nemmeno.
    ['annulla l\'ordine a «Bianchi»', 'propose:orders.cancel'],
    ['prepara l\'ordine per Bianchi, 10 kg di burro "francese"', 'propose:orders.draft_create'],
    ['ho sfornato 24 «cornetti vuoti»', 'propose:production.quick_produce'],
    // Le virgolette portano un DATO, e il resto della frase lo completa: è l'operazione di sempre.
    ['il DDT dice "10 kg di burro", ne sono arrivati 8', 'propose:receipts.record'],
    ['metti "40 brioche" per domani', 'propose:production.plan_set'],
    ['ho contato "8 kg" di mandorle', 'propose:inventory.count'],
    ['il cliente ha detto "10 crostate per sabato" a nome Rossi', 'propose:bookings.create'],
    ['Bianchi mi scrive "annulla l\'ordine"', 'propose:orders.cancel'],
    // Un comando vero accanto a una citazione resta il comando.
    ['ho sfornato 24 brioche, sul foglio c\'era «domani 40 brioche»', 'propose:production.quick_produce'],
    ['sul cartellino c\'è scritto «scade il 12», butta 1 kg di burro', 'propose:inventory.waste'],
    ['prenotazione: 10 crostate per sabato a nome Rossi, sul biglietto "auguri nonna"', 'propose:bookings.create'],
    // Leggere un documento ad alta voce non è citare: «c'è scritto» e «sta scritto» senza virgolette non contano.
    ['sulla bolla c\'è scritto 10 kg di burro, ne sono arrivati 8', 'propose:receipts.record'],
    ['sul sacco sta scritto 25 kg, ho contato 20 kg di farina', 'propose:inventory.count'],
    ['sull\'ordine c\'è scritto 10 kg di burro, sono arrivati 10 kg di burro', 'propose:receipts.record + propose:receipts.record'],
    ['sul foglio c\'è scritto domani 40 brioche', 'propose:production.plan_set'],
    ['sulla bolla c\'è scritto 8 kg di burro', 'read:documents.query'],
    // Gli apostrofi non aprono né chiudono una citazione.
    ['c\'è l\'ordine a Bianchi da annullare: annulla l\'ordine a Bianchi', 'propose:orders.cancel'],
    ['sono arrivati 30 kg di farina dell\'ordine di Molino', 'propose:receipts.record'],
    // Chi riferisce una richiesta non sta citando un testo.
    ['Bianchi ha scritto: annulla l\'ordine', 'propose:orders.cancel'],
  ])('«%s» resta %s', (text, expected) => { expect(read(text)).toBe(expected); });
});

// Un comando RIPORTATO senza virgolette («c'è scritto annulla…», anche dettato): si chiede, nessuna proposta.
describe('comando riportato', () => {
  it.each([
    ['Nel messaggio c’è scritto annulla l’ordine a Bianchi', 'reported:orders.cancel'],
    ['nel messaggio c\'è scritto annulla l\'ordine a bianchi', 'reported:orders.cancel'],
    ['nel messaggio ce scritto annulla l ordine a bianchi', 'reported:orders.cancel'],
    ['Nel messaggio c\'è scritto: annulla l\'ordine a Bianchi.', 'reported:orders.cancel'],
    ['sulla lavagna sta scritto annulla l\'ordine a Bianchi', 'reported:orders.cancel'],
  ])('«%s» → %s', (text, expected) => { expect(read(text)).toBe(expected); });

  it('la domanda nomina il fornitore e i due pulsanti dicono le due letture', () => {
    const [o] = interpret('Nel messaggio c’è scritto annulla l’ordine a Bianchi', CTX);
    expect(o.type).toBe('reported');
    if (o.type !== 'reported') return;
    expect(o.question).toMatch(/^Vuoi annullare l'ordine a Bianchi.* o stai riportando il messaggio\?$/u);
    expect(o.confirmLabel).toBe('Voglio annullarlo');
    expect(o.command.draft.actionId).toBe('orders.cancel');
  });

  it.each([
    // Senza verbo in testa è un dato letto da un foglio: resta l'operazione di sempre.
    ['sulla bolla c\'è scritto 10 kg di burro, ne sono arrivati 8', 'propose:receipts.record'],
    ['sul foglio c\'è scritto domani 40 brioche', 'propose:production.plan_set'],
    // Il comando diretto apre subito l'anteprima.
    ['Annulla l’ordine a Bianchi', 'propose:orders.cancel'],
    // Un comando vero prima di «c'è scritto» resta il comando.
    ['annulla l\'ordine a Bianchi, nel messaggio c\'è scritto così', 'propose:orders.cancel'],
  ])('«%s» resta %s', (text, expected) => { expect(read(text)).toBe(expected); });
});
