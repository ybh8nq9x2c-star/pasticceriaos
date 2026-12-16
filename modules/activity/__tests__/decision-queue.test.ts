// R5 — la coda «Da confermare» raggruppa per causa: una causa, una voce, una correzione.
import { describe, it, expect } from 'vitest';
import { MAX_ITEMS, causeItemHref, decisionQueue, documentReturnHref, failureCause, movementHref, queueTotals, returnIndex } from '../decision-queue';

const R1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const R3 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3';

const doc = (id: string, over: Record<string, unknown> = {}) => ({
  id, documentType: 'invoice', documentNumber: id.toUpperCase(), supplierName: 'Molino Test',
  documentStatus: 'pending' as const, openAnomalyTypes: {}, verificationLimit: null, purchaseOrderId: 'po-1', ...over,
});

describe('decisionQueue', () => {
  it('nessuna eccezione → nessun gruppo', () => {
    expect(decisionQueue({})).toEqual([]);
    expect(decisionQueue({ counter: [{ recipeId: 'r', recipeName: 'Brioche', balance: 3 }], documents: [doc('a', { documentStatus: 'matched' })] })).toEqual([]);
  });

  it('30 righe di scontrino ferme per lo stesso prodotto: UNA voce, UN collegamento che le sistema tutte', () => {
    const [g, ...rest] = decisionQueue({ unmapped: [{ externalProductRef: 'SKU 9/A', productName: 'Maritozzo', occurrences: 30 }] });
    expect(rest).toEqual([]);
    expect(g).toMatchObject({
      kind: 'pos_unmapped', count: 30,
      title: '«Maritozzo» non è collegato a una ricetta: 30 righe di scontrino ferme',
      fix: { label: 'Collega il prodotto', href: '/sales/pos?highlight=SKU%209%2FA', resolvesAll: true },
    });
    // Il collegamento è un'impostazione: la chat lo spiega, non lo fa.
    expect(g.channel).toEqual({ where: 'site', reason: expect.stringContaining('non si cambiano dalla chat') });
    expect(queueTotals([g])).toEqual({ occurrences: 30, causes: 1, oneFix: 1 });
  });

  it('una riga sola ferma: singolare, e non si vanta di «una correzione per tutte»', () => {
    const [g] = decisionQueue({ unmapped: [{ externalProductRef: 'X', productName: 'Bignè', occurrences: 1 }] });
    expect(g.title).toBe('«Bignè» non è collegato a una ricetta: 1 riga di scontrino ferma');
    expect(queueTotals([g]).oneFix).toBe(0);
  });

  it('scontrini non elaborati: raggruppati per causa dell\'errore, senza gli identificativi dentro', () => {
    expect(failureCause('store 12 non configurato per evento 8f1e2d3c-1111-4222-8333-444455556666')).toBe('store N non configurato per evento …');
    expect(failureCause(null)).toBe('errore non registrato');
    const groups = decisionQueue({
      failedEvents: [
        { id: '1', externalReceiptId: '101', errorText: 'store 12 non configurato' },
        { id: '2', externalReceiptId: '102', errorText: 'store 13 non configurato' },
        { id: '3', externalReceiptId: null, errorText: 'totale mancante' },
      ],
    });
    expect(groups.map((g) => [g.title, g.count])).toEqual([
      ['2 scontrini non elaborati: store N non configurato', 2],
      ['1 scontrino non elaborato: totale mancante', 1],
    ]);
    expect(groups[0].items.map((i) => i.label)).toEqual(['Scontrino n. 101', 'Scontrino n. 102']);
    expect(groups[1].items[0].label).toBe('Scontrino senza numero');
    expect(groups[0].fix.href).toBe('/sales/inbox?tab=failed');
  });

  it('documenti: stessa causa = un gruppo, ogni documento con il suo link; verificati e archiviati fuori', () => {
    const groups = decisionQueue({
      documents: [
        doc('a', { openAnomalyTypes: { price_mismatch: 1 } }),
        doc('b', { openAnomalyTypes: { price_mismatch: 1 }, documentType: 'delivery_note', supplierName: null }),
        doc('c', { verificationLimit: 'order_copy' }),
        doc('d', { documentStatus: 'matched', openAnomalyTypes: { price_mismatch: 1 } }),
        doc('e', { documentStatus: 'archived' }),
      ],
    });
    expect(groups.map((g) => g.title)).toEqual([
      '2 documenti: prezzo diverso dall\'ordine',
      '1 documento: righe copiate dall\'ordine, non ancora controllate sul documento',
    ]);
    expect(groups[0].items).toEqual([
      { label: 'Fattura n. A · Molino Test', href: '/documents/a' },
      { label: 'DDT n. B', href: '/documents/b' },
    ]);
    expect(groups[0].fix).toMatchObject({ href: '/documents/a', resolvesAll: false });
    expect(groups[0].channel).toEqual({ where: 'chat', say: 'Documenti da verificare' });
  });

  it('una causa diversa su un numero diverso di righe NON è la stessa causa', () => {
    const groups = decisionQueue({ documents: [doc('a', { openAnomalyTypes: { price_mismatch: 1 } }), doc('b', { openAnomalyTypes: { price_mismatch: 3 } })] });
    expect(groups).toHaveLength(2);
  });

  it('banco sotto zero: solo i negativi, dal peggiore; la correzione porta la ricetta con sé', () => {
    const [g] = decisionQueue({ counter: [
      { recipeId: R1, recipeName: 'Brioche', balance: -3 },
      { recipeId: 'r2', recipeName: 'Cornetti', balance: 12 },
      { recipeId: R3, recipeName: 'Crostata', balance: -8 },
      { recipeId: 'r4', recipeName: 'Bignè', balance: 0 },
    ] });
    expect(g).toMatchObject({ kind: 'counter_negative', count: 2, title: '2 prodotti a banco sotto zero' });
    expect(g.items.map((i) => i.label)).toEqual(['Crostata: -8 a banco', 'Brioche: -3 a banco']);
    expect(g.items[0].href).toBe(`/production?registra=1&recipe=${R3}#registra`);
    expect(g.fix.href).toBe('/production?registra=1#registra');
    expect(g.channel).toEqual({ where: 'chat', say: 'Ho sfornato [quantità effettiva] crostata' });
    // Un solo prodotto: la correzione nomina il prodotto e porta la sua ricetta.
    const [one] = decisionQueue({ counter: [{ recipeId: R1, recipeName: 'Brioche', balance: -3 }] });
    expect(one.fix).toMatchObject({ label: 'Registra la produzione di Brioche', href: `/production?registra=1&recipe=${R1}#registra` });
  });

  it('lotti: scaduti con merce dentro e lotti oltre il registro sono due cause distinte', () => {
    const groups = decisionQueue({ coverage: [
      { ingredientProductId: 'i1', ingredientName: 'Burro', unit: 'kg', expiredQuantity: 2.5, lotsExcessQuantity: 0 },
      { ingredientProductId: 'i2', ingredientName: 'Farina', unit: 'kg', expiredQuantity: 0, lotsExcessQuantity: 4 },
      { ingredientProductId: 'i3', ingredientName: 'Zucchero', unit: 'kg', expiredQuantity: 0, lotsExcessQuantity: 0 },
    ] });
    expect(groups.map((g) => [g.kind, g.count])).toEqual([['lots_expired', 1], ['lots_excess', 1]]);
    expect(groups[0].items[0]).toEqual({ label: 'Burro: 2,5 kg in lotti scaduti', href: '/inventory/scheda/materia/i1?pannello=nuovo-movimento&tipo=waste#movimenti' });
    expect(groups[0].channel).toEqual({ where: 'chat', say: 'Butto 2,5 kg di burro, scaduto' });
    expect(groups[1].items[0]).toEqual({ label: 'Farina: 4 kg nei lotti oltre il registro', href: '/inventory/scheda/materia/i2' });
    expect(movementHref()).toBe('/inventory/cerca?pannello=nuovo-movimento&tipo=waste');
  });

  it('ordine fisso per urgenza: cassa, banco, documenti, lotti', () => {
    const kinds = decisionQueue({
      coverage: [{ ingredientProductId: 'i1', ingredientName: 'Burro', unit: 'kg', expiredQuantity: 1, lotsExcessQuantity: 1 }],
      documents: [doc('a')],
      counter: [{ recipeId: 'r', recipeName: 'Brioche', balance: -1 }],
      unmapped: [{ externalProductRef: 'X', productName: 'Bignè', occurrences: 2 }],
      failedEvents: [{ id: '1', externalReceiptId: '1', errorText: 'x' }],
    }).map((g) => g.kind);
    expect(kinds).toEqual(['pos_failed', 'pos_unmapped', 'counter_negative', 'document', 'lots_expired', 'lots_excess']);
  });

  it('un gruppo lungo elenca i primi e conta il resto: nulla sparisce dal numero', () => {
    const many = Array.from({ length: MAX_ITEMS + 4 }, (_, i) => doc(`d${i}`));
    const [g] = decisionQueue({ documents: many });
    expect(g.count).toBe(MAX_ITEMS + 4);
    expect(g.items).toHaveLength(MAX_ITEMS);
    expect(g.more).toBe(4);
  });

  it('il sito raggiunge anche l’ottavo documento, la chat mantiene il limite', () => {
    const documents = Array.from({ length: 8 }, (_, i) => doc(`d${i}`));
    const [chat] = decisionQueue({ documents });
    const [site] = decisionQueue({ documents }, { site: true });
    expect(site.id).toBe(chat.id);
    expect(chat).toMatchObject({ count: 8, more: 3 });
    expect(site).toMatchObject({ count: 8, more: 0 });
    expect(site.items).toHaveLength(8);
    expect(causeItemHref(site, 7, true)).toContain('/documents/d7?da=conferme&');
    expect(causeItemHref(site, 7, false)).toBe(causeItemHref(site, 7, true));
    expect(causeItemHref(site, 8, true)).toBeNull();
    expect(site.fix.resolvesAll).toBe(false);
  });

  it('rientro dal documento per ID, poi per posizione se nel frattempo è stato risolto', () => {
    const [group] = decisionQueue({ documents: [doc('a'), doc('b'), doc('c')] }, { site: true });
    const input = { da: 'conferme', causa: group.id, indice: '1' };
    const back = documentReturnHref(input, 'b');
    expect(back).toBe(`/activity?coda=oggi&causa=${encodeURIComponent(group.id)}&indice=1&documento=b#cause`);
    const query = { ...input, documento: 'b' };
    expect(returnIndex(group, query)).toBe(1);
    const [changed] = decisionQueue({ documents: [doc('new'), doc('a'), doc('b'), doc('c')] });
    expect(returnIndex(changed, query)).toBe(2);
    const [removed] = decisionQueue({ documents: [doc('a'), doc('c')] });
    expect(removed.items[returnIndex(removed, query)!].href).toBe('/documents/c');
    expect(returnIndex(removed, { ...query, indice: '999' })).toBe(1);
    expect(returnIndex(removed, { ...query, causa: 'altro' })).toBeNull();
    expect(documentReturnHref({}, 'b')).toBeNull();
    expect(documentReturnHref({ ...input, causa: 'https://other.invalid' }, 'b')).toBe('/activity?coda=oggi#cause');
    expect(documentReturnHref({ ...input, indice: '-1' }, 'b')).toBe('/activity?coda=oggi#cause');
  });

  it('per chi consulta, schede di dettaglio al posto di movimenti, produzione e impostazioni', () => {
    const [failed, pos, negative, expired, excess] = decisionQueue({
      failedEvents: [{ id: 'e', externalReceiptId: null, errorText: null }],
      unmapped: [{ externalProductRef: 'SKU', productName: 'Maritozzo', occurrences: 2 }],
      counter: [{ recipeId: R1, recipeName: 'Brioche', balance: -4 }],
      coverage: [{ ingredientProductId: 'i1', ingredientName: 'Burro', unit: 'kg', expiredQuantity: 2, lotsExcessQuantity: 3 }],
    }, { site: true });
    expect(causeItemHref(failed, 0, false)).toBeNull();
    expect(causeItemHref(pos, 0, false)).toBeNull();
    expect(causeItemHref(negative, 0, false)).toBe(`/inventory/scheda/finito/${R1}/dettaglio`);
    expect(causeItemHref(expired, 0, false)).toBe('/inventory/scheda/materia/i1/dettaglio');
    expect(causeItemHref(excess, 0, false)).toBe('/inventory/scheda/materia/i1/dettaglio');
    expect(causeItemHref(expired, 0, true)).toBe(movementHref('i1'));
    expect(excess.channel).toMatchObject({ where: 'chat', say: 'Ho contato [quantità contata] kg di burro' });
  });

  it('cause lunghe e codici cassa simili restano distinti, anche con lo stesso codice da due sorgenti', () => {
    const groups = decisionQueue({
      unmapped: ['A', 'B'].flatMap(source => ['AB-1', 'AB/1'].map(externalProductRef => ({
        source, externalProductRef, productName: 'Brioche', occurrences: 2,
      }))),
      documents: [doc('a', { openAnomalyTypes: { price_mismatch: 1, missing_item: 1, unit_mismatch: 1 } }),
        doc('b', { openAnomalyTypes: { price_mismatch: 1, missing_item: 1, unit_mismatch: 2 } })],
    });
    expect(new Set(groups.map(g => g.id)).size).toBe(6);
  });

  it('ogni gruppo ha un id stabile e unico', () => {
    const groups = decisionQueue({
      unmapped: [{ externalProductRef: 'A', productName: 'Uno', occurrences: 1 }, { externalProductRef: 'B', productName: 'Due', occurrences: 1 }],
      documents: [doc('a'), doc('b', { verificationLimit: 'partial_reading' })],
    });
    expect(new Set(groups.map((g) => g.id)).size).toBe(groups.length);
  });
});

describe('lotti · misure per intero', () => {
  it('0,0004 kg in lotti scaduti si leggono interi, anche nella frase per la chat', () => {
    const [g] = decisionQueue({ coverage: [{ ingredientProductId: 'i9', ingredientName: 'Vaniglia', unit: 'kg', expiredQuantity: 0.0004, lotsExcessQuantity: 0 }] });
    expect(g.items[0].label).toBe('Vaniglia: 0,0004 kg in lotti scaduti');
    expect(g.channel).toEqual({ where: 'chat', say: 'Butto 0,0004 kg di vaniglia, scaduto' });
  });

  it('0,0004 kg nei lotti oltre il registro, interi', () => {
    const [g] = decisionQueue({ coverage: [{ ingredientProductId: 'i9', ingredientName: 'Vaniglia', unit: 'kg', expiredQuantity: 0, lotsExcessQuantity: 0.0004 }] });
    expect(g.items[0].label).toBe('Vaniglia: 0,0004 kg nei lotti oltre il registro');
  });
});
