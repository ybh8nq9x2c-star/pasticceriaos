import { describe, expect, it } from 'vitest';
import { channelReply, documentInstruction, invoicePriceRequest, newTopic } from '../conversation';
import { CATALOG } from './fixtures';

describe('scelta del documento', () => {
  it.each([
    ['archivia il DDT, non caricare niente', 'archive'],
    ['non caricarlo, conservalo', 'archive'],
    ['non archiviare il documento', 'none'],
    ['non aprire il ricevimento', 'none'],
    ['non voglio che sia archiviato il DDT', 'none'],
    ['non segnare il DDT come ricevuto', 'none'],
    ['non registrare il DDT come arrivato', 'none'],
    ['è arrivato tutto come da DDT', 'arrival'],
    ['merce arrivata senza ordine', 'arrival'],
    ['archivia e carica', 'conflict'],
    ['archivia e confronta', 'conflict'],
    ['questo', null],
  ])('%s', (body, result) => expect(documentInstruction(body!)).toBe(result));

  it('non perde il fornitore né sostituisce un codice fattura con un nome', () => {
    const invoice = (s: string) => invoicePriceRequest(s, CATALOG)?.[0];
    expect(invoice('fattura Molino Verdi: applica i prezzi')).toMatchObject({
      type: 'write', draft: { actionId: 'documents.apply_prices', payload: { supplierId: 's-molino', number: null } },
    });
    expect(invoice('fattura Molino Rosso: applica i prezzi')).toMatchObject({ type: 'unknown', explained: true });
    expect(invoice('applica i prezzi della fattura FT-R3-1001')).toBeUndefined();
    expect(invoice('non applicare i prezzi della fattura Molino Verdi')).toBeUndefined();
  });
});

describe('conversazione', () => {
  it.each(['Che margine ho sulla Crostata?', 'Ho contato 10 kg di farina', 'Chi sei?', 'Saldo del burro'])(
    '«%s» non completa una quantità in sospeso', text => expect(newTopic(text)).toBe(true));
  it.each(['2 kg', 'Brioche', '8', '3 dosi', 'venerdì alle 8'])(
    '«%s» resta disponibile per il chiarimento', text => expect(newTopic(text)).toBe(false));
  it.each(['quanto guadagna Paolo?', 'chiamami Molino Verdi', 'cancellami tutte le prenotazioni di domani',
    'cambia l’indirizzo di Molino Verdi', 'usa il burro scaduto', 'fammi una foto della torta'])(
    'non demanda al modello «%s»', text => expect(channelReply(text)).toBeTruthy());
});
