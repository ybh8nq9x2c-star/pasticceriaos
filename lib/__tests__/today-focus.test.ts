import { describe, expect, it } from 'vitest';
import { includeDeviceDrafts, todayFocus } from '../today-focus';
import { sourceStampText } from '../source-status';

const read = { label: 'registro', ok: true, at: '2026-11-29T09:42:00.000Z' };
const reads = { orders: read, lots: read, counter: read, receipts: read, drafts: read };
const base = { reads, userId: 'me', today: '2026-11-29', closingTime: true, canWrite: true };
const order = { orderId: 'po', supplierName: 'Rossi', status: 'confirmed', expectedDate: base.today,
  orderDate: base.today, sentAt: null, lineItemsCount: 1, totalAmount: 0, dispatchOutcome: 'delivered' };
const lot = { batchId: 'lot', ingredientProductId: 'ing', ingredientName: 'burro', lotNumber: null,
  expiryDate: base.today, quantityRemaining: 3, unit: 'kg' as const, daysToExpiry: 0,
  supplierName: null, suggestedRecipes: [] };

describe('Come va: priorità e onestà delle letture', () => {
  it('ordina i problemi per urgenza e accorpa lotti omogenei', () => {
    const focus = todayFocus({ ...base, orders: [order], lots: [{ ...lot, batchId: 'secondo', daysToExpiry: 2 }, lot],
      counter: [{ remainingTheoretical: 7 }] });
    expect(focus.urgent?.kind).toBe('expiry');
    expect(focus.urgent?.text).toContain('2 lotti');
    expect(focus.others.map((item) => item.kind)).toEqual(['delivery', 'leftovers']);
  });

  it('presenta un ordine con ricevimento già aperto una volta sola', () => {
    const focus = todayFocus({ ...base, orders: [order], receipts: [{ purchaseOrderId: 'po', linesCount: 1, sourceDocumentId: null }] });
    expect(focus.urgent?.kind).toBe('receipt');
    expect(focus.others).toHaveLength(0);
  });

  it('riprende la bozza collegata anche senza righe o documento, senza proporre un nuovo carico', () => {
    const receipt = { id: 'rc', purchaseOrderId: order.orderId, linesCount: 0, sourceDocumentId: null };
    const focus = todayFocus({ ...base, orders: [order], receipts: [receipt] });
    expect(focus.urgent).toMatchObject({ kind: 'receipt', href: '/receipts/rc' });
    expect(focus.urgent?.orderId).toBeUndefined();
    expect(focus.others).toHaveLength(0);
    const second = { ...order, status: 'partial', orderId: 'po2' };
    const mixed = todayFocus({ ...base, orders: [order, second], receipts: [receipt] });
    expect(mixed.others).toMatchObject([{ kind: 'delivery', orderId: 'po2', href: '/orders/po2' }]);
  });

  it('offre la ricezione rapida per ID solo a chi scrive, su una consegna identificata e con ricevimenti letti', () => {
    const input = { ...base, orders: [order] };
    expect(todayFocus(input).urgent).toMatchObject({ kind: 'delivery', orderId: 'po', href: '/orders/po' });
    const viewer = todayFocus({ ...input, canWrite: false });
    expect(viewer.urgent).toMatchObject({ label: 'Vedi le consegne', href: '/orders' });
    expect(viewer.urgent?.orderId).toBeUndefined();
    const several = todayFocus({ ...base, orders: [order, { ...order, orderId: 'po2' }] });
    expect(several.urgent).toMatchObject({ label: 'Vedi le consegne', href: '/orders' });
    expect(several.urgent?.orderId).toBeUndefined();
    const down = todayFocus({ ...input, reads: { ...reads, receipts: { ...read, ok: false } } });
    expect(down.source.state).toBe('partial');
    expect(down.urgent).toMatchObject({ verify: true, href: '/orders/po' });
    expect(down.urgent?.orderId).toBeUndefined();
  });

  it('nomina il fornitore e porta al ricevimento, non a un elenco generico', () => {
    const receipt = { id: 'rc-1', supplierName: 'Molino Rossi', purchaseOrderId: null, linesCount: 1, sourceDocumentId: null };
    const focus = todayFocus({ ...base, receipts: [receipt] });
    expect(focus.urgent).toMatchObject({ kind: 'receipt', label: 'Completa il ricevimento di Molino Rossi', href: '/receipts/rc-1' });
    expect(focus.urgent?.text).toBe('Il ricevimento di Molino Rossi è da completare.');
    // Chi non può scrivere lo apre in lettura; più ricevimenti → la coda dei ricevimenti.
    expect(todayFocus({ ...base, canWrite: false, receipts: [receipt] }).urgent?.label).toBe('Vedi il ricevimento di Molino Rossi');
    const many = todayFocus({ ...base, receipts: [receipt, { ...receipt, id: 'rc-2', supplierName: 'Bianchi' }] });
    expect(many.urgent).toMatchObject({ label: 'Vedi i ricevimenti', href: '/receipts' });
    // Un ricevimento senza righe né documento non è ancora lavoro da riprendere.
    expect(todayFocus({ ...base, receipts: [{ ...receipt, linesCount: 0 }] }).allClear).toBe(true);
  });

  it('porta sopra il piano solo ciò che lo blocca: ingredienti che non bastano per il piano aperto', () => {
    const planRead = { ...reads, plan: read, requirements: read };
    const need = { ingredientName: 'Burro', unit: 'kg', totalRequired: 2, currentStock: 0.5, estimatedShortage: 1.5 };
    const focus = todayFocus({ ...base, reads: planRead, plan: { id: 'pl', status: 'draft' }, requirements: [need], lots: [lot] });
    expect(focus.blocker).toMatchObject({ kind: 'shortage', href: '/production/pl#mancanti', label: 'Verifica cosa manca' });
    const viewer = todayFocus({ ...base, reads: planRead, canWrite: false, plan: { id: 'pl', status: 'draft' }, requirements: [need] });
    expect(viewer.blocker).toMatchObject({ href: '/production/pl', label: 'Apri il piano' });
    expect(focus.blocker?.text).toBe('Burro non basta per il piano di oggi: servono 2 kg, in magazzino 0,5 kg.');
    expect(focus.urgent).toBe(focus.blocker);
    // Un lotto in scadenza è urgente ma non blocca: resta in coda, non sopra il piano.
    expect(focus.others.map((t) => t.kind)).toEqual(['expiry']);
    // Piano completato, piano assente o fabbisogno non letto: nessun blocco inferito.
    expect(todayFocus({ ...base, reads: planRead, plan: { id: 'pl', status: 'completed' }, requirements: [need] }).blocker).toBeUndefined();
    expect(todayFocus({ ...base, reads: planRead, plan: null, requirements: [need] }).blocker).toBeUndefined();
    const down = todayFocus({ ...base, reads: { ...planRead, requirements: { ...read, label: 'fabbisogno', ok: false } }, plan: { id: 'pl', status: 'draft' }, requirements: [need] });
    expect(down.blocker).toBeUndefined();
    expect(down.allClear).toBe(false);
    expect(sourceStampText(down.source)).toContain('fabbisogno');
  });

  it('dichiara il controllo solo a fonti complete, con orario di Roma', () => {
    const focus = todayFocus(base);
    expect(focus.allClear).toBe(true);
    expect(sourceStampText(focus.source)).toBe('Dati letti alle 10:42');
  });

  it('mantiene un problema noto ma non inferisce fatti dalla lettura fallita', () => {
    const missing = { ...reads, orders: { ...read, label: 'ordini fornitore', ok: false } };
    const partial = todayFocus({ ...base, reads: missing, orders: [order], lots: [lot] });
    expect(partial.source.state).toBe('partial');
    expect(partial.urgent?.kind).toBe('expiry');
    expect(partial.others).toHaveLength(0);
    const unknown = todayFocus({ ...base, reads: missing, orders: [order] });
    expect(unknown.urgent).toBeUndefined();
    expect(unknown.allClear).toBe(false);
    expect(sourceStampText(unknown.source)).toContain('Fonte non disponibile: ordini fornitore');
  });

  it('distingue un invio manuale da un ordine atteso e le bozze altrui', () => {
    const focus = todayFocus({ ...base, orders: [{ ...order, status: 'sent', dispatchOutcome: 'manual' }], drafts: [{ ownerId: 'other' }] });
    expect(focus.urgent?.kind).toBe('dispatch');
    expect(focus.urgent?.text).toContain('Da inviare a mano');
    expect(focus.others).toHaveLength(0);
  });
  it('accorpa le bozze del dispositivo e segnala se il browser non le può leggere', () => {
    const focus = todayFocus({ ...base, drafts: [{ ownerId: 'me' }] });
    const combined = includeDeviceDrafts(focus, 1, read.at);
    expect(combined.urgent?.text).toBe('Ci sono 2 bozze da riprendere.');
    expect(combined.others).toHaveLength(0);
    const unknown = includeDeviceDrafts(todayFocus(base), null, read.at);
    expect(unknown.allClear).toBe(false);
    expect(sourceStampText(unknown.source)).toContain('bozze del dispositivo');
  });

});

describe('R5 · una causa, una volta: i lotti già scaduti stanno nella coda per cause', () => {
  it('solo lotti scaduti: la voce dichiara che la coda per cause la copre', () => {
    const focus = todayFocus({ ...base, lots: [{ ...lot, daysToExpiry: -1 }, { ...lot, batchId: 'altro', daysToExpiry: -3 }] });
    expect(focus.urgent).toMatchObject({ kind: 'expiry', covers: 'lots_expired' });
  });
  it('un lotto che scade oggi o nei prossimi giorni NON è coperto: la coda per cause non lo mostra', () => {
    expect(todayFocus({ ...base, lots: [lot] }).urgent?.covers).toBeUndefined();
    expect(todayFocus({ ...base, lots: [{ ...lot, daysToExpiry: -1 }, { ...lot, batchId: 'altro', daysToExpiry: 2 }] }).urgent?.covers).toBeUndefined();
  });
});

describe('Come va: fabbisogno del piano di oggi con scorte in kg', () => {
  it('una mancanza di 0,4 g si legge per intero, non «servono 0 kg, in magazzino 0 kg»', () => {
    const planRead = { ...reads, plan: read, requirements: read };
    const need = { ingredientName: 'Vaniglia Bourbon', unit: 'kg', totalRequired: 0.0004, currentStock: 0, estimatedShortage: 0.0004 };
    const focus = todayFocus({ ...base, reads: planRead, plan: { id: 'pl', status: 'draft' }, requirements: [need] });
    expect(focus.blocker?.text).toBe('Vaniglia Bourbon non basta per il piano di oggi: servono 0,0004 kg, in magazzino 0 kg.');
  });
});
