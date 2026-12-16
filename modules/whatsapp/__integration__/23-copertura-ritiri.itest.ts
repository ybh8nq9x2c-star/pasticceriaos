// «Ho coperto tutti i ritiri di domani mattina?» dalla chat alla risposta, con motore, registro, servizi, RLS e
// trigger veri sullo stack Supabase locale; solo dati @example.test.
//
// Si prova ciò che la copertura promette: la risposta per fascia (72 entro le 9, 60 nel piano, 12 da pianificare),
// «Simula 1 dose in più» che non salva nulla finché non si conferma, gli 8 pezzi per il banco, le prenotazioni che
// restano come sono dopo il salvataggio, l'annullata non contata. Poi la voce scritta a mano che non identifica una
// ricetta: si chiede solo quella («È Brioche» → «Collega»), i ritiri ricalcolati tornano subito con il loro pulsante,
// il doppio tocco non ripete nulla. Chi è in sola lettura consulta e simula ma non collega; un'altra pasticceria non
// vede nulla; dopo la sfornata e al banco pianificato, prodotto, destinato, pronto e ritirato restano distinti.
import { beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import * as customers from '@/modules/customers/service';
import * as production from '@/modules/production/service';
import { sellPickup } from '@/modules/sales/service';
import { startProductionDay, addMember, body, buttonsOf, count, createWorld, titleId, verbId, type Member, type World } from './world';

const rome = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome' }).format(d);
const tomorrow = () => rome(new Date(Date.now() + 24 * 3600 * 1000));
const QUESTION = 'Ho coperto tutti i ritiri di domani mattina?';

type Booked = { orderId: string; itemId: string };
async function book(world: World, customerName: string, pickupTime: string, quantity: number, recipeId: string | null, status: 'pending' | 'confirmed' | 'cancelled', description = 'Brioche'): Promise<Booked> {
  const { id } = await world.site(() => customers.createCustomerOrder({ customerName, pickupDate: tomorrow(), pickupTime, items: [{ recipeId, description, quantity }] }));
  if (status !== 'pending') await world.site(() => customers.changeCustomerOrderStatus(id, { status }));
  const { data, error } = await world.db.from('customer_order_items').select('id').eq('customer_order_id', id).single();
  if (error) throw new Error(error.message);
  return { orderId: id, itemId: (data as { id: string }).id };
}
const statuses = async (world: World) => {
  const { data, error } = await world.db.from('customer_orders').select('customer_name, status').eq('organization_id', world.orgId).order('customer_name');
  if (error) throw new Error(error.message);
  return data;
};
const planOf = async (world: World) => {
  const { data, error } = await world.db.from('production_plans').select('id, status, production_plan_items(recipe_id, batch_count)')
    .eq('organization_id', world.orgId).eq('plan_date', tomorrow()).neq('status', 'cancelled');
  if (error) throw new Error(error.message);
  return (data ?? []) as { id: string; status: string; production_plan_items: { recipe_id: string; batch_count: number }[] }[];
};
const doses = async (world: World) => (await planOf(world)).map((p) => p.production_plan_items.map((i) => i.batch_count).join('+'));
const writes = (world: World) => count(world, 'whatsapp_proposals', (q) => q.eq('kind', 'write'));
const itemOf = async (world: World, itemId: string) => {
  const { data, error } = await world.db.from('customer_order_items').select('recipe_id, quantity, description').eq('id', itemId).single();
  if (error) throw new Error(error.message);
  return data as { recipe_id: string | null; quantity: number; description: string };
};

let w: World;
let other: World;
let viewer: Member;
let bar: Booked;
let hotel: Booked;

beforeAll(async () => {
  w = await createWorld('ritiri');
  other = await createWorld('ritiri-b');
  viewer = await addMember(w, 'viewer');
  // Entro le 9: 30 + 24 + 12 + 6 (da confermare) = 72 brioche; l'annullata non conta. Il piano: 3 dosi da 20 = 60.
  bar = await book(w, 'Bar Centrale', '07:30', 30, w.recipes.brioche, 'confirmed');
  hotel = await book(w, 'Hotel Roma', '08:00', 24, w.recipes.brioche, 'confirmed');
  await book(w, 'Sig.ra Bianchi', '08:30', 12, w.recipes.brioche, 'confirmed');
  await book(w, 'Sig. Verdi', '09:00', 6, w.recipes.brioche, 'pending');
  await book(w, 'Sig. Neri', '08:00', 20, w.recipes.brioche, 'cancelled');
  await w.site(() => production.createPlan({ planDate: tomorrow(), items: [{ recipeId: w.recipes.brioche, batchCount: 3 }] }));
  // Un'altra pasticceria con gli stessi nomi di prodotto e un suo cliente.
  await book(other, 'Cliente Altrove', '07:00', 40, other.recipes.brioche, 'confirmed');
});

describe('la domanda del titolare: fasce, piano e dose in più', () => {
  it('72 entro le 9, 60 nel piano: 12 da pianificare, per fascia; solo la consultazione, nessuna proposta di scrittura', async () => {
    const before = await writes(w);
    const out = await w.chat.say(QUESTION);
    const said = body(out);
    expect(said).toMatch(/Ritiri di domani, .+, fino alle 12: non tutti coperti dal piano\./u);
    expect(said).toMatch(/Brioche: 72 prenotate, 60 nel piano \(3 dosi da 20\)\. Restano da pianificare 12 brioche\./u);
    expect(said).toMatch(/• 07:30 Bar Centrale 30 · coperto/u);
    expect(said).toMatch(/• 08:30 Sig\.ra Bianchi 12 · ne mancano 6/u);
    expect(said).toMatch(/• 09:00 Sig\. Verdi 6, da confermare · ne mancano 6/u);
    expect(said).toMatch(/Non contata: 1 prenotazione annullata \(Sig\. Neri, 20\)\./u);
    expect(said).not.toMatch(/Cliente Altrove/u);
    expect(buttonsOf(out).buttons.map((b) => b.title)).toEqual(['Simula 1 dose in più']);
    expect(await writes(w)).toBe(before);
    expect(await doses(w)).toEqual(['3']);
  });

  it('«Simula 1 dose in più»: nuovo fabbisogno e 8 per il banco; si salva solo alla conferma, una volta, e le prenotazioni restano come sono', async () => {
    const booked = await statuses(w);
    const asked = await w.chat.say(QUESTION);
    const preview = await w.chat.tap(titleId(asked, 'Simula 1 dose in più'));
    const shown = body(preview);
    expect(shown).toMatch(/Per 80 brioche gli ingredienti bastano/u);
    expect(shown).toMatch(/72 brioche prenotate, coperte; con 80 ne restano 8 che puoi destinare al banco\./u);
    expect(await doses(w)).toEqual(['3']);
    const confirm = verbId(preview, 'confirm');
    const receipt = body(await w.chat.tap(confirm));
    expect(receipt).toMatch(/salvato in bozza/u);
    expect(receipt).toMatch(/Le prenotazioni restano come sono/u);
    expect(body(await w.chat.tap(confirm))).toMatch(/Già fatto/u);
    expect(await doses(w)).toEqual(['4']);
    // Un piano salvato non rende pronta nessuna prenotazione.
    expect(await statuses(w)).toEqual(booked);
  });

  it('di nuovo la domanda: coperti, 8 in più per il banco, nessun pulsante', async () => {
    const out = await w.chat.say(QUESTION);
    expect(body(out)).toMatch(/fino alle 12: tutti coperti dal piano\./u);
    expect(body(out)).toMatch(/Coperte: 8 in più che puoi destinare al banco\./u);
    expect(out.every((m) => m.type === 'text')).toBe(true);
  });
});

describe('una voce che non identifica una ricetta: si chiede solo quella', () => {
  let loose: Booked;
  beforeAll(async () => {
    loose = await book(w, 'Bar Stazione', '08:45', 12, null, 'confirmed', 'brioche vuote');
  });

  it('il resto resta calcolato; l\'unica domanda è «È Brioche»', async () => {
    const out = await w.chat.say(QUESTION);
    const said = body(out);
    expect(said).toMatch(/non posso dire se sono tutti coperti/u);
    expect(said).toMatch(/Brioche: 72 prenotate, 80 nel piano \(4 dosi da 20\)\. Coperte: 8 in più/u);
    expect(said).toMatch(/Non contata: «brioche vuote» di Bar Stazione \(12, alle 08:45\): non è collegata a una ricetta\./u);
    expect(buttonsOf(out).buttons.map((b) => b.title)).toEqual(['È Brioche']);
  });

  it('chi è in sola lettura legge la stessa risposta, senza il pulsante che collega', async () => {
    const out = await viewer.chat.say(QUESTION);
    expect(body(out)).toMatch(/Non contata: «brioche vuote» di Bar Stazione/u);
    expect(out.every((m) => m.type === 'text')).toBe(true);
    // Né dal canale con una chiamata diretta.
    await expect(viewer.channel(() => customers.assignItemRecipe(loose.itemId, w.recipes.brioche))).rejects.toThrow();
    expect((await itemOf(w, loose.itemId)).recipe_id).toBeNull();
  });

  it('un\'altra pasticceria non collega le voci di questa', async () => {
    await expect(other.site(() => customers.assignItemRecipe(loose.itemId, other.recipes.brioche))).rejects.toThrow();
    await expect(other.site(() => customers.assignItemRecipe(loose.itemId, w.recipes.brioche))).rejects.toThrow();
    expect((await itemOf(w, loose.itemId)).recipe_id).toBeNull();
  });

  it('«È Brioche» → «Collega»: cambia solo la ricetta; i ritiri ricalcolati arrivano subito con «Simula 1 dose in più»', async () => {
    const booked = await statuses(w);
    const asked = await w.chat.say(QUESTION);
    const preview = await w.chat.tap(titleId(asked, 'È Brioche'));
    expect(body(preview)).toMatch(/Collego «brioche vuote» \(12, ritiro domani, .+ alle 08:45\) alla ricetta Brioche\./u);
    expect(buttonsOf(preview).buttons[0].title).toBe('Collega');
    expect((await itemOf(w, loose.itemId)).recipe_id).toBeNull();
    const confirm = verbId(preview, 'confirm');
    const done = await w.chat.tap(confirm);
    const said = body(done);
    expect(said).toMatch(/Collegata: «brioche vuote» di Bar Stazione ora conta come Brioche\./u);
    // Il seguito: 84 prenotate, 80 nel piano, 4 da pianificare, con il pulsante (nessuna domanda da riscrivere).
    expect(said).toMatch(/Brioche: 84 prenotate, 80 nel piano \(4 dosi da 20\)\. Restano da pianificare 4 brioche\./u);
    // I pezzi vanno ai ritiri in ordine di orario: le 08:45 sono coperte, alle 09:00 ne mancano 4.
    expect(said).toMatch(/• 08:45 Bar Stazione 12 · coperto/u);
    expect(said).toMatch(/• 09:00 Sig\. Verdi 6, da confermare · ne mancano 4/u);
    expect(buttonsOf(done).buttons.map((b) => b.title)).toEqual(['Simula 1 dose in più']);
    expect(await itemOf(w, loose.itemId)).toEqual({ recipe_id: w.recipes.brioche, quantity: 12, description: 'brioche vuote' });
    expect(await statuses(w)).toEqual(booked);
    // Doppio tocco: già fatto, nessun secondo seguito.
    const again = await w.chat.tap(confirm);
    expect(body(again)).toMatch(/Già fatto/u);
    expect(again.every((m) => m.type === 'text')).toBe(true);
  });

  it('collegare di nuovo alla stessa ricetta non cambia nulla e non è un errore', async () => {
    await w.site(() => customers.assignItemRecipe(loose.itemId, w.recipes.brioche));
    await expect(w.site(() => customers.assignItemRecipe(loose.itemId, w.recipes.cornetti))).rejects.toThrow(/un'altra ricetta/u);
    expect((await itemOf(w, loose.itemId)).recipe_id).toBe(w.recipes.brioche);
  });
});

describe('dopo la sfornata e al banco: stati distinti', () => {
  it('6 in meno sfornate, Bar Centrale ritirato, Hotel Roma pronto: niente «da pianificare», mancano per fascia', async () => {
    const [plan] = await planOf(w);
    await startProductionDay(w, plan.id, tomorrow());
    await w.site(() => production.completePlan(plan.id, { actuals: [{ recipeId: w.recipes.brioche, actualOutput: 74 }] }));
    for (const step of ['in_production', 'ready'] as const) await w.site(() => customers.changeCustomerOrderStatus(bar.orderId, { status: step }));
    await w.site(() => sellPickup({
      externalSaleId: randomUUID(), lines: [{ externalProductRef: 'Brioche', recipeId: w.recipes.brioche, quantity: 30, unitPrice: 1 }],
    }, { orderId: bar.orderId, requestKey: randomUUID(), previousSales: 0, expectedPaid: 0, collect: 30 }));
    for (const step of ['in_production', 'ready'] as const) await w.site(() => customers.changeCustomerOrderStatus(hotel.orderId, { status: step }));
    const out = await w.chat.say('Ho coperto tutti i ritiri di oggi mattina?');
    const said = body(out);
    expect(said).toMatch(/Brioche: 84 prenotate, 80 nel piano \(4 dosi da 20\), 74 già sfornate\. Ne mancano 10\./u);
    expect(said).toContain('Riservati 44 su 54.');
    expect(said).not.toMatch(/Restano da pianificare/u);
    // Un ritiro già fatto non ha esito da dare: solo «ritirata».
    expect(said).toMatch(/• 07:30 Bar Centrale 30, ritirata\n/u);
    expect(said).toMatch(/• 08:00 Hotel Roma 24, pronta · coperto/u);
    expect(said).toMatch(/• 08:45 Bar Stazione 12 · ne mancano 4/u);
    expect(said).toMatch(/Pianificate 80 · prodotte 74 · destinate ai ritiri 54 \(6 da confermare\) · pronte 24 · ritirate 30\./u);
    // Il piano sfornato non si riscrive: nessun pulsante di simulazione.
    expect(out.every((m) => m.type === 'text')).toBe(true);
  });

  it('l\'altra pasticceria vede solo il suo cliente', async () => {
    const out = await other.chat.say(QUESTION);
    const said = body(out);
    expect(said).toMatch(/Cliente Altrove/u);
    expect(said).not.toMatch(/Bar Centrale|Bar Stazione|Hotel Roma/u);
  });
});
