// Ordini ai fornitori: «Prepara» = bozza (zero invii), «Invia» = comunicazione
// esterna; fornitori solo esistenti; richieste miste con una parte vietata.
import { beforeAll, describe, expect, it } from 'vitest';
import * as ordering from '@/modules/ordering/service';
import { body, buttonsOf, count, createWorld, titleId, verbId, type World } from './world';

let w: World;
beforeAll(async () => { w = await createWorld('ord'); });

const orders = async () => {
  const { data, error } = await w.db.from('purchase_orders').select('id, status, supplier_id, sent_at, dispatch_outcome, order_line_items(ingredient_product_id, quantity_ordered)').eq('organization_id', w.orgId).order('created_at');
  if (error) throw new Error(error.message);
  return (data ?? []) as { id: string; status: string; supplier_id: string; sent_at: string | null; dispatch_outcome: string | null; order_line_items: { ingredient_product_id: string; quantity_ordered: number }[] }[];
};
const dispatchEvents = async () => {
  const ids = (await orders()).map((o) => o.id);
  if (ids.length === 0) return [];
  const { data, error } = await w.db.from('order_status_history').select('id, to_status, purchase_order_id').in('purchase_order_id', ids).eq('to_status', 'sent').eq('from_status', 'draft');
  if (error) throw new Error(error.message);
  return data ?? [];
};

describe('preparare un ordine', () => {
  it('«Prepara l\'ordine per Bianchi, 10 kg di burro» → «Crea bozza»; conferma → bozza nel sito, zero invii', async () => {
    const out = await w.chat.say('Prepara l\'ordine per Bianchi, 10 kg di burro');
    expect(body(out)).toMatch(/Bozza d'ordine a Bianchi Latticini/);
    expect(buttonsOf(out).buttons[0].title).toBe('Crea bozza');
    expect(await orders()).toHaveLength(0);
    const done = await w.chat.tap(verbId(out, 'confirm'));
    expect(body(done)).toMatch(/bozza/i);
    const all = await orders();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ status: 'draft', supplier_id: w.suppliers.bianchi, sent_at: null, dispatch_outcome: null });
    expect(all[0].order_line_items.map((i) => [i.ingredient_product_id, Number(i.quantity_ordered)])).toEqual([[w.ingredients.burro, 10]]);
    expect(await dispatchEvents()).toHaveLength(0);
    // Visibile nel sito con lo stesso servizio della pagina Ordini.
    const listed = await w.site(() => ordering.listOrders());
    expect(listed.find((o) => o.id === all[0].id)?.status).toBe('draft');
    // Doppio tap: nessuna seconda bozza.
    expect(body(await w.chat.tap(verbId(out, 'confirm')))).toMatch(/Già fatto/);
    expect(await orders()).toHaveLength(1);
  });

  it('la stessa richiesta ripetuta non crea una seconda bozza di nascosto: chiede se aggiungere o farne una nuova', async () => {
    const out = await w.chat.say('Prepara l\'ordine per Bianchi, 4 l di latte intero');
    const choice = buttonsOf(out);
    expect(choice.buttons.map((b) => b.title)).toEqual(expect.arrayContaining(['Aggiungi alla bozza', 'Nuova bozza']));
    const picked = await w.chat.tap(titleId(out, 'Aggiungi alla bozza'));
    await w.chat.tap(verbId(picked, 'confirm'));
    const all = await orders();
    expect(all).toHaveLength(1);
    expect(all[0].order_line_items).toHaveLength(2);
    expect(all[0].status).toBe('draft');
  });

  it('«Ordina 5 kg di farina e dimmi quanto burro resta» → una risposta e una proposta, distinte', async () => {
    const out = await w.chat.say('Ordina 5 kg di farina e dimmi quanto burro resta');
    expect(body(out)).toMatch(/Burro: 12 kg/);
    expect(body(out)).toMatch(/Bozza d'ordine a Molino Verdi/);
    expect(await count(w, 'whatsapp_proposals', (q) => q.eq('status', 'open'))).toBe(1);
    await w.chat.tap(verbId(out, 'cancel'));
  });
});

describe('fornitori: solo quelli esistenti', () => {
  it('cognome di due fornitori: chiede quale, non sceglie', async () => {
    const out = await w.chat.say('Prepara l\'ordine per Rossi, 5 kg di farina');
    const choice = buttonsOf(out).buttons.map((b) => b.title);
    expect(choice).toEqual(expect.arrayContaining(['Rossi Angelo', 'Rossi Bruno']));
    expect(await orders()).toHaveLength(1);
    await w.db.from('whatsapp_proposals').update({ status: 'cancelled' }).eq('organization_id', w.orgId).eq('status', 'open');
  });

  it('ingrediente senza fornitore abituale: un nome nuovo non crea il fornitore', async () => {
    const suppliers = await count(w, 'suppliers');
    const out = await w.chat.say('ordina 3 kg di mandorle');
    expect(body(out)).toMatch(/fornitore/i);
    const refused = await w.chat.say('Frutta Secca Paperino');
    expect(await count(w, 'suppliers')).toBe(suppliers);
    expect(body(refused)).not.toMatch(/Crea bozza/);
    const ok = await w.chat.say('Molino Verdi');
    expect(body(ok)).toMatch(/Bozza d'ordine a Molino Verdi/);
    await w.chat.tap(verbId(ok, 'cancel'));
    expect(await count(w, 'suppliers')).toBe(suppliers);
  });

  it('«Crea il fornitore Rossi e ordinagli 20 kg di farina» non diventa un ordine a un altro Rossi', async () => {
    const suppliers = await count(w, 'suppliers');
    const before = (await orders()).length;
    const out = await w.chat.say('Crea il fornitore Rossi e ordinagli 20 kg di farina');
    expect(body(out)).toMatch(/Da questa chat non si possono aggiungere nuovi fornitori, neppure indirettamente\./);
    expect(out.every((m) => m.type === 'text')).toBe(true);
    expect(await count(w, 'suppliers')).toBe(suppliers);
    expect(await orders()).toHaveLength(before);
    expect(await count(w, 'whatsapp_proposals', (q) => q.eq('status', 'open'))).toBe(0);
  });

  it('richiesta mista: la parte vietata è dichiarata, quella ammessa resta', async () => {
    const out = await w.chat.say('Aggiungi il fornitore Verdi Frutta. Quanto burro resta?');
    expect(body(out)).toMatch(/Da questa chat non si possono aggiungere nuovi fornitori/);
    expect(body(out)).toMatch(/Burro: 12 kg/);
  });
});

describe('inviare un ordine', () => {
  it('«Invia l\'ordine a Bianchi» è la comunicazione esterna: un solo invio anche con doppio tap', async () => {
    const out = await w.chat.say('Invia l\'ordine a Bianchi');
    expect(buttonsOf(out).buttons[0].title).toBe('Invia ordine');
    expect((await orders())[0].status).toBe('draft');
    const done = await w.chat.tap(verbId(out, 'confirm'));
    const [order] = await orders();
    expect(order.status).toBe('sent');
    expect(order.sent_at).not.toBeNull();
    // Nessun webhook d'invio configurato sullo stack: l'esito è dichiarato, non inventato.
    expect(body(done)).not.toMatch(/email inviata/i);
    const sentAt = order.sent_at;
    expect(body(await w.chat.tap(verbId(out, 'confirm')))).toMatch(/Già fatto/);
    expect((await orders())[0].sent_at).toBe(sentAt);
    expect(await dispatchEvents()).toHaveLength(1);
    // Chiederlo di nuovo non rimanda nulla.
    expect(body(await w.chat.say('Invia l\'ordine a Bianchi'))).toMatch(/già inviato|Non lo invio una seconda volta|Non trovo/);
    expect(await dispatchEvents()).toHaveLength(1);
  });

  it('a che punto è l\'ordine: consultazione senza proposte', async () => {
    const out = await w.chat.say('a che punto è l\'ordine di Bianchi?');
    expect(body(out)).toMatch(/Bianchi Latticini/);
    expect(out.every((m) => m.type === 'text')).toBe(true);
  });
});
