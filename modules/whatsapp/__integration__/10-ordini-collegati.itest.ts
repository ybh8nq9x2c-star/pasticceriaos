// Ordini ai fornitori COLLEGATI a BakeryOs: dalla frase in chat all'ordine che il
// fornitore vede sul suo BakeryOs, con voci e prezzi del SUO catalogo condiviso.
// Nessuna bozza, nessun fornitore creato, nessun effetto sul magazzino.
import { beforeAll, describe, expect, it } from 'vitest';
import * as marketplace from '@/modules/marketplace/service';
import { body, buttonsOf, connectSupplierOrg, count, createWorld, stockOf, titleId, verbId, WEB_UNDER_TEST, type LinkedSupplier, type World } from './world';

let w: World;
let alpi: LinkedSupplier;
beforeAll(async () => {
  w = await createWorld('coll');
  alpi = await connectSupplierOrg(w, 'Caseificio Alpi', [
    { name: 'Burro', unit: 'kg', unitPrice: '9.2' },
    { name: 'Farina 00', unit: 'kg', unitPrice: '1.05' },
    { name: 'Latte intero bio', unit: 'l', unitPrice: '1.4' },
    { name: 'Zucchero semolato', unit: 'kg', unitPrice: '1.1' },
    { name: 'Zucchero a velo', unit: 'kg', unitPrice: '1.9' },
  ]);
});

const shared = async () => {
  const { data, error } = await w.db.from('marketplace_orders')
    .select('id, status, supplier_org_id, notes, marketplace_order_lines(catalog_item_id, quantity, unit_price_snapshot, name_snapshot)')
    .eq('customer_org_id', w.orgId).order('created_at');
  if (error) throw new Error(error.message);
  return (data ?? []) as { id: string; status: string; supplier_org_id: string; notes: string | null; marketplace_order_lines: { catalog_item_id: string; quantity: number; unit_price_snapshot: number | null; name_snapshot: string }[] }[];
};
const suppliersCount = () => count(w, 'suppliers', (q) => q.eq('organization_id', w.orgId));
const purchaseOrders = () => count(w, 'purchase_orders', (q) => q.eq('organization_id', w.orgId));

describe('ordinare a un fornitore collegato', () => {
  it('«Ordina 10 kg di burro e 25 kg di farina al Caseificio Alpi» → riepilogo con voci e prezzi suoi; conferma → ordine sul BakeryOs del fornitore', async () => {
    const before = { suppliers: await suppliersCount(), burro: await stockOf(w, w.ingredients.burro) };
    const out = await w.chat.say('Ordina 10 kg di burro e 25 kg di farina al Caseificio Alpi');
    const text = body(out);
    expect(text).toMatch(/Ordine a Caseificio Alpi \(collegato a BakeryOs\)/);
    // Prezzi del catalogo del fornitore (9,20 e 1,05), non quelli dell'anagrafica della pasticceria (8,50 e 0,90).
    expect(text).toMatch(/Burro: 10 kg × €9,20\/kg = €92,00/);
    expect(text).toMatch(/Farina 00: 25 kg × €1,05\/kg = €26,25/);
    expect(text).toMatch(/Totale: €118,25/);
    expect(text).toMatch(/non c'è una bozza/);
    expect(buttonsOf(out).buttons[0].title).toBe('Invia ordine');
    // Finché non si conferma, al fornitore non arriva nulla.
    expect(await shared()).toHaveLength(0);

    const done = await w.chat.tap(verbId(out, 'confirm'));
    expect(body(done)).toMatch(/Ordine inviato a Caseificio Alpi su BakeryOs \(inviato\)/);
    const all = await shared();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ status: 'submitted', supplier_org_id: alpi.supplierOrgId });
    expect(all[0].notes).toContain(WEB_UNDER_TEST ? 'via BakeryOS' : 'via WhatsApp');
    expect(all[0].marketplace_order_lines.map((l) => [l.catalog_item_id, Number(l.quantity), Number(l.unit_price_snapshot)]).sort()).toEqual(
      [[alpi.items['Burro'], 10, 9.2], [alpi.items['Farina 00'], 25, 1.05]].sort(),
    );
    // Il fornitore lo vede sul SUO BakeryOs, con lo stesso servizio della sua pagina Ordini.
    const seen = await alpi.as(() => marketplace.listOrders());
    expect(seen.find((o) => o.id === all[0].id)).toMatchObject({ status: 'submitted', lineCount: 2 });
    // Nessun fornitore creato, nessuna bozza d'acquisto, magazzino fermo.
    expect(await suppliersCount()).toBe(before.suppliers);
    expect(await purchaseOrders()).toBe(0);
    expect(await stockOf(w, w.ingredients.burro)).toBe(before.burro);
    // Doppio tap: nessun secondo ordine.
    expect(body(await w.chat.tap(verbId(out, 'confirm')))).toMatch(/Già fatto/);
    expect(await shared()).toHaveLength(1);
  });

  it('«A che punto sono gli ordini?» elenca anche l\'ordine su BakeryOs', async () => {
    const out = await w.chat.say('A che punto sono gli ordini?');
    expect(body(out)).toMatch(/Caseificio Alpi · su BakeryOs · inviato/);
  });

  it('prodotti non a catalogo o con più voci possibili: non sceglie da solo, chiede se inviare il resto e lo scrive nel riepilogo', async () => {
    const out = await w.chat.say('Ordina 5 kg di zucchero, 2 kg di mandorle e 4 l di latte intero al Caseificio Alpi');
    const text = body(out);
    expect(text).toMatch(/Zucchero \(nel suo catalogo ci sono più prodotti: /);
    expect(text).toMatch(/Mandorle \(non è nel suo catalogo\)/);
    expect(buttonsOf(out).buttons.map((b) => b.title)).toContain('Ordina il resto');
    expect(await shared()).toHaveLength(1);

    const rest = await w.chat.tap(titleId(out, 'Ordina il resto'));
    const summary = body(rest);
    // La voce proposta è quella del fornitore, e la sostituzione è dichiarata.
    expect(summary).toMatch(/Latte intero bio \(hai scritto «Latte intero»\): 4 l × €1,40\/l = €5,60/);
    expect(summary).toMatch(/Non ordinati perché non sono nel suo catalogo: Zucchero, Mandorle\./);
    expect(summary).toMatch(/oggi a Caseificio Alpi hai già inviato un ordine/);
    expect(await shared()).toHaveLength(1);
    await w.chat.tap(verbId(rest, 'confirm'));
    const all = await shared();
    expect(all).toHaveLength(2);
    expect(all[1].marketplace_order_lines.map((l) => [l.catalog_item_id, Number(l.quantity)])).toEqual([[alpi.items['Latte intero bio'], 4]]);
  });

  it('nulla di ciò che è scritto è a catalogo: nessuna proposta, lo dice', async () => {
    const out = await w.chat.say('Ordina 3 kg di mandorle al Caseificio Alpi');
    expect(body(out)).toMatch(/Nel catalogo condiviso di Caseificio Alpi non trovo/);
    expect(await shared()).toHaveLength(2);
  });

  it('il fornitore cambia il prezzo dopo il riepilogo: la versione vecchia non parte', async () => {
    const out = await w.chat.say('Ordina 2 kg di burro al Caseificio Alpi');
    expect(body(out)).toMatch(/€9,20\/kg/);
    const { error } = await w.db.from('supplier_catalog_items').update({ unit_price: 9.9 }).eq('id', alpi.items['Burro']);
    if (error) throw new Error(error.message);
    const again = await w.chat.tap(verbId(out, 'confirm'));
    expect(body(again)).toMatch(/qualcosa è cambiato/);
    expect(body(again)).toMatch(/€9,90\/kg/);
    expect(await shared()).toHaveLength(2);
    await w.chat.say('annulla');
  });
});

describe('annullare un ordine su BakeryOs', () => {
  it('due ordini non ancora accettati: chiede quale; conferma → il fornitore lo vede annullato', async () => {
    const out = await w.chat.say('Annulla l\'ordine al Caseificio Alpi');
    expect(body(out)).toMatch(/Quale ordine devo annullare\?/);
    const picked = await w.chat.tap(titleId(out, 'Ordine 1'));
    expect(body(picked)).toMatch(/Annullare l'ordine a Caseificio Alpi su BakeryOs/);
    const done = await w.chat.tap(verbId(picked, 'confirm'));
    expect(body(done)).toMatch(/annullato su BakeryOs/);
    const all = await shared();
    expect(all.filter((o) => o.status === 'cancelled')).toHaveLength(1);
    const seen = await alpi.as(() => marketplace.listOrders());
    expect(seen.filter((o) => o.status === 'cancelled')).toHaveLength(1);
  });

  it('ordine già accettato dal fornitore: da qui non si annulla', async () => {
    const open = (await shared()).find((o) => o.status === 'submitted')!;
    await alpi.as(() => marketplace.changeOrderStatus({ orderId: open.id, toStatus: 'accepted' }));
    const out = await w.chat.say('Annulla l\'ordine al Caseificio Alpi');
    expect(body(out)).toMatch(/è già accettato: da qui non si può più annullare/);
    expect((await shared()).find((o) => o.id === open.id)?.status).toBe('accepted');
  });
});

describe('ciò che resta com\'era', () => {
  it('«Invia l\'ordine al Caseificio Alpi» senza nulla da inviare: spiega che per lui non c\'è una bozza', async () => {
    const out = await w.chat.say('Invia l\'ordine al Caseificio Alpi');
    expect(body(out)).toMatch(/per lui non c'è una bozza da inviare/);
  });

  it('un fornitore NON collegato resta una bozza', async () => {
    const out = await w.chat.say('Prepara l\'ordine per Bianchi, 10 kg di burro');
    expect(body(out)).toMatch(/Bozza d'ordine a Bianchi Latticini/);
    expect(buttonsOf(out).buttons[0].title).toBe('Crea bozza');
    await w.chat.say('annulla');
  });

  it('collegamento revocato dal sito: il canale non manda più ordini condivisi a quel fornitore', async () => {
    await w.site(() => marketplace.revokeConnection({ connectionId: alpi.connectionId }));
    const before = (await shared()).length;
    const out = await w.chat.say('Ordina 2 kg di burro al Caseificio Alpi');
    expect(body(out)).toMatch(/Bozza d'ordine a Caseificio Alpi/);
    await w.chat.say('annulla');
    expect(await shared()).toHaveLength(before);
  });
});
