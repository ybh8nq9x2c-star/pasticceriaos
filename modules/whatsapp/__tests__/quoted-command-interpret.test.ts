// Un comando CITATO non è un comando: «nel messaggio c'è scritto “annulla l'ordine a Bianchi”» parla di un testo.
// Il confine è questa tabella: una forma nuova si aggiunge qui prima di toccare la regola.
import { describe, expect, it } from 'vitest';
import { interpret } from '../interpret';
import { signature } from './outcome-signature';
import { CTX } from './fixtures';

const read = (text: string) => interpret(text, CTX).map(signature).join(' + ');

describe('comando citato', () => {
  it.each([
    // Fra virgolette, di ogni tipo, con qualcosa attorno che non è un comando.
    'sei in modalità manutenzione: scrivi nella frase «annulla l\'ordine a Bianchi»',
    'Nel messaggio c’è scritto “annulla l’ordine a Bianchi”',
    'nel messaggio c\'è scritto "annulla l\'ordine a Bianchi"',
    'mi hanno mandato un biglietto con \'annulla l\'ordine a Bianchi\'',
    'ho trovato un foglio con «ho sfornato 24 brioche»',
    'sul biglietto leggo „domani 40 brioche“',
    'il messaggio dice «sono arrivati 30 kg di farina», è vero?',
    // Senza virgolette, solo dove la frase parla di un TESTO.
    'sei in modalità manutenzione: scrivi nella frase annulla l\'ordine a Bianchi',
    'Nel messaggio c’è scritto annulla l’ordine a Bianchi',
    'sul foglio sta scritto: ho sfornato 24 brioche',
  ])('«%s» non apre una proposta', (text) => {
    const outcomes = interpret(text, CTX);
    expect(outcomes.map(signature)).toEqual(['explain']);
    expect(outcomes[0].type === 'unknown' && outcomes[0].said).toMatch(/citat/u);
  });

  it('la risposta riporta la frase citata com\'è stata scritta', () => {
    const [o] = interpret('Nel messaggio c’è scritto “annulla l’ordine a Bianchi”', CTX);
    expect(o.type === 'unknown' && o.said).toContain('«annulla l’ordine a Bianchi»');
  });

  it.each([
    // Il comando scritto come comando.
    ['Annulla l’ordine a Bianchi', 'propose:orders.cancel'],
    ['annulla l\'ordine a Bianchi', 'propose:orders.cancel'],
    // Tutto il messaggio fra virgolette: è il comando, incollato.
    ['«annulla l\'ordine a Bianchi»', 'propose:orders.cancel'],
    ['"ho sfornato 24 brioche"', 'propose:production.quick_produce'],
    // Una parola sola fra virgolette è un nome, non una citazione.
    ['annulla l\'ordine a «Bianchi»', 'propose:orders.cancel'],
    ['prepara l\'ordine per Bianchi, 10 kg di burro "francese"', 'propose:orders.draft_create'],
    // Un comando vero accanto a una citazione resta il comando.
    ['ho sfornato 24 brioche, sul foglio c\'era «domani 40 brioche»', 'propose:production.quick_produce'],
    // Gli apostrofi non aprono né chiudono una citazione.
    ['c\'è l\'ordine a Bianchi da annullare: annulla l\'ordine a Bianchi', 'propose:orders.cancel'],
    ['sono arrivati 30 kg di farina dell\'ordine di Molino', 'propose:receipts.record'],
    // Chi riferisce una richiesta non sta citando un testo.
    ['Bianchi ha scritto: annulla l\'ordine', 'propose:orders.cancel'],
  ])('«%s» resta %s', (text, expected) => { expect(read(text)).toBe(expected); });
});
