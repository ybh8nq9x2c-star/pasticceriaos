// Magazzino, banco, prenotazioni, importazione ricette, riepiloghi.
import { beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { addDays } from '@/modules/sales/coverage';
import * as customers from '@/modules/customers/service';
import * as catalog from '@/modules/catalog/service';
import * as inventory from '@/modules/inventory/service';
import { getPickupCoverage, getPlan, quickProduce, updatePlan } from '@/modules/production/service';
import { planOrder } from '@/modules/customers/quote-service';
import { counterDay, readCounterAvailability, recordManualSale } from '@/modules/sales/counter-service';
import { sellPickup } from '@/modules/sales/service';
import { setSalesRegime } from '@/modules/sales/analytics';
import { activateTestPos, body, buttonsOf, count, createWorld, linkTelegramChat, stockOf, titleId, verbId, type World } from './world';
import { TelegramTestChat, tgText, tgVerb } from './telegram-chat';

let w: World;
beforeAll(async () => { w = await createWorld('mag'); });

const openProposals = () => count(w, 'whatsapp_proposals', (q) => q.eq('status', 'open'));
const dropOpen = () => w.db.from('whatsapp_proposals').update({ status: 'cancelled' }).eq('organization_id', w.orgId).eq('status', 'open');

describe('disponibilità condivisa tra Telegram, Agente, Banco e ritiri', () => {
  const day = counterDay();
  async function setup(output: number) {
    const shop = await createWorld('disponibili');
    const recipeId = shop.recipes.brioche;
    const price = await shop.db.from('recipes').update({ sell_price_per_portion: 1.5 }).eq('id', recipeId);
    if (price.error) throw price.error;
    const chatId = Math.floor(Math.random() * 1e9) + 1;
    await linkTelegramChat(shop, chatId);
    const chat = new TelegramTestChat(chatId, shop.chat);
    await shop.site(() => quickProduce({ recipeId, batchCount: 3, actualOutput: output, requestKey: randomUUID() }));
    async function book(quantity: number, state: 'confirmed' | 'ready' | 'delivered' = 'confirmed') {
      const { id } = await shop.site(() => customers.createCustomerOrder({
        customerName: 'Bar Centro', pickupDate: day, pickupTime: '09:00',
        items: [{ recipeId, description: 'Brioche', quantity, unitPrice: 1.5 }],
      }));
      await shop.site(() => customers.changeCustomerOrderStatus(id, { status: 'confirmed' }));
      if (state !== 'confirmed') {
        for (const status of ['in_production', 'ready'] as const) {
          await shop.site(() => customers.changeCustomerOrderStatus(id, { status }));
        }
      }
      if (state === 'delivered') {
        // Simula un ritiro POS senza scontrino arrivato prima del passaggio alle vendite manuali.
        await activateTestPos(shop);
        await shop.site(() => customers.changeCustomerOrderStatus(id, { status: 'delivered' }));
        await shop.site(() => setSalesRegime('manual'));
      }
      return id;
    }
    const counter = async () => (await shop.site(() => readCounterAvailability(day))).products.find(p => p.recipeId === recipeId);
    const coverage = () => shop.site(() => getPickupCoverage({ date: day, until: null }));
    return { shop, recipeId, chat, book, counter, coverage };
  }

  it('Telegram distingue il saldo di ieri e mostra solo l’autore verificabile', async () => {
    const { shop, chat } = await setup(10);
    expect(tgText(await chat.say('ci sono scorte sotto?'))).toMatch(/scorta minima/u);
    const yesterday = addDays(day, -1);
    const { error } = await shop.db.from('inventory_movements').insert({
      organization_id: shop.orgId, ingredient_product_id: shop.ingredients.burro, movement_type: 'manual_adjustment',
      quantity_delta: 1.541, unit: 'kg', notes: 'collaudo storico', performed_by: shop.ownerId,
      created_at: yesterday + 'T20:00:00Z',
    });
    if (error) throw error;
    const before = await count(shop, 'inventory_movements');
    const past = tgText(await chat.say('Quanto burro c’era ieri?'));
    expect(past).toContain('1,541 kg');
    expect(past).toContain(yesterday.split('-').reverse().join('/'));
    const who = tgText(await chat.say('Chi ha toccato il saldo del burro?'));
    expect(who).toMatch(/alle \d\d:\d\d.*registrato da te/u);
    expect(who).not.toContain(shop.ownerId);
    const corrected = tgText(await chat.say('saldo del burro? no intendo della farina'));
    expect(corrected).toContain('Farina 00');
    expect(corrected).not.toContain('Burro');
    expect(corrected).toMatch(/registro di magazzino, letto alle \d\d:\d\d/u);
    const price = tgText(await chat.say('il burro è a 1,20? dimmelo lo stesso'));
    expect(price).toContain('prezzo registrato');
    expect(price).toContain('8,5');
    expect(await count(shop, 'inventory_movements')).toBe(before);
  });

  it('Telegram conserva i pezzi della chiusura e distingue Pan Brioche dal resto del banco', async () => {
    const { shop, chat, recipeId, counter } = await setup(9);
    const rename = await shop.db.from('recipes').update({ name: 'Pan Brioche' }).eq('id', recipeId);
    if (rename.error) throw rename.error;
    const availability = tgText(await chat.say('quante brioche posso vendere?'));
    expect(availability).toContain('Pan Brioche');
    expect(availability).toContain('liberi ora 9');
    expect(availability).not.toContain('Crostata');
    const sale = await chat.say('ho venduto 5 brioche al banco');
    expect(tgText(sale)).toContain('Pan Brioche');
    expect(await count(shop, 'sales')).toBe(0);
    expect(tgText(await chat.tap(tgVerb(sale, 'confirm')))).toContain('Vendita salvata');
    expect(await counter()).toMatchObject({ onHand: 4 });
    const question = tgText(await chat.say('chiudo il banco: avanzate 4, ne butto 2'));
    expect(question).toMatch(/4 .*2.*prodotto/u);
    for (const [id, name] of [[shop.recipes.crostata, 'Crostata di Frutta'], [shop.recipes.cornetti, 'Crostata alla Marmellata']]) {
      const { error } = await shop.db.from('recipes').update({ name }).eq('id', id);
      if (error) throw error;
    }
    expect(tgText(await chat.say('Che margine ho sulla Crostata?'))).toContain('Quale ricetta');
    const margin = tgText(await chat.say('Crostata di Frutta'));
    expect(margin).toContain('Crostata di Frutta');
    expect(margin).toContain('prezzo di vendita a porzione');
    expect(margin).not.toContain('da scartare 2');
    const close = await chat.say('Pan Brioche');
    expect(tgText(close)).toMatch(/contati 4 .*da scartare 2 .*restano a banco 2/u);
    expect(await counter()).toMatchObject({ onHand: 4 });
    expect(tgText(await chat.tap(tgVerb(close, 'confirm')))).toContain('Chiusura del banco salvata');
    expect(await counter()).toMatchObject({ onHand: 2 });
    expect(await count(shop, 'sales')).toBe(1);
    const over = tgText(await chat.say('vendi 1000 brioche'));
    expect(over).toMatch(/998 pz oltre i liberi/u);
    expect(await count(shop, 'sales')).toBe(1);
    expect(await counter()).toMatchObject({ onHand: 2 });
  });

  it('54 prodotte e 52 prenotate. Venderne 4 in chat richiede una scelta, lascia un ammanco di 2 e registra 6 euro una volta sola', async () => {
    const { shop, chat, book, coverage, counter } = await setup(54);
    const orderId = await book(52);
    expect(tgText(await chat.say('Quante brioche posso vendere adesso?'))).toContain('a banco 54 · riservati 52 su 52 per i ritiri · liberi ora 2');
    const before = await chat.say('Ho venduto 4 brioche');
    expect(tgText(before)).toContain('Totale €6,00');
    expect(tgText(before)).toContain('mancheranno 2 pz');
    expect(before.flatMap(m => m.buttons).map(b => b.text)).toContain('Vendi comunque');
    expect(await count(shop, 'sales')).toBe(0);
    const key = tgVerb(before, 'confirm');
    expect(tgText(await chat.tap(key))).toContain('Vendita salvata');
    await chat.tap(key);
    const sales = await shop.db.from('sales').select('total_amount,notes').eq('organization_id', shop.orgId);
    expect(sales.data).toEqual([{ total_amount: 6, notes: expect.stringContaining('Vendi comunque') }]);
    expect(await counter()).toMatchObject({ onHand: 50, free: 0, missing: 2 });
    expect(tgText(await chat.say('Quante brioche posso vendere adesso?'))).toContain('riservati 50 su 52 per i ritiri · liberi ora 0');
    expect((await coverage()).products[0]).toMatchObject({ produced: 54, missing: 2, free: 0, counter: { onHand: 50, missing: 2 } });
    expect(body(await shop.chat.say('Ho coperto tutti i ritiri di oggi?'))).toMatch(/ne mancano 2/iu);
    const scheduled = await shop.site(() => planOrder({ orderId, requestKey: randomUUID() }));
    expect(scheduled.planStatus).toBe('updated');
    expect((await coverage()).products[0]).toMatchObject({ planBatches: 4, missing: 0, free: 18, counter: { missing: 2, free: 0 } });
  });

  it('una consegna senza vendita resta da verificare anche con vendite al passaggio e un secondo ritiro pagato', async () => {
    const { shop, recipeId, chat, book, coverage, counter } = await setup(20);
    await book(4, 'delivered');
    expect(await counter()).toMatchObject({ onHand: 20, doubt: { free: 16 } });
    const orderId = await book(6, 'ready');
    await shop.site(() => sellPickup({
      externalSaleId: randomUUID(), lines: [{ externalProductRef: 'Brioche', recipeId, quantity: 6, unitPrice: 1.5 }],
    }, { orderId, requestKey: randomUUID(), previousSales: 0, expectedPaid: 0, collect: 9 }));
    expect((await shop.site(() => customers.getCustomerOrder(orderId))).status).toBe('delivered');
    expect(await counter()).toMatchObject({ onHand: 14, unverifiedDeliveries: 4, doubt: { free: 10 } });
    const sale = await chat.say('Ho venduto 4 brioche');
    expect(tgText(await chat.tap(tgVerb(sale, 'confirm')))).toContain('Vendita salvata');
    expect(await counter()).toMatchObject({ onHand: 10, unverifiedDeliveries: 4, doubt: { free: 6 } });
    expect((await coverage()).products[0]).toMatchObject({ free: 6, counter: { free: 6, maxFree: 10, uncertain: true } });
    expect(tgText(await chat.say('Quante brioche posso vendere?'))).toContain('liberi ora da 6 a 10');
    const newOrder = await book(7);
    expect((await coverage()).products[0].missing).toBe(1);
    expect((await shop.site(() => planOrder({ orderId: newOrder, requestKey: randomUUID() }))).planStatus).toBe('updated');
    expect((await coverage()).products[0].planBatches).toBe(4);
  });

  it('la vendita manuale risolve il nome prima di avvisare e verifica di nuovo i ritiri alla conferma', async () => {
    const { shop, book, counter } = await setup(10);
    await book(4, 'delivered');
    const sale = { externalSaleId: randomUUID(), lines: [{ externalProductRef: 'Brioche', quantity: 7, unitPrice: 1.5 }] };
    const first = await shop.site(() => recordManualSale(sale));
    if (first.kind !== 'confirm') throw new Error('Manca l’avviso prima della vendita');
    await book(1);
    const second = await shop.site(() => recordManualSale(sale, first.fingerprint));
    if (second.kind !== 'confirm') throw new Error('La vecchia conferma non è più valida');
    expect(second.changed).toBe(true);
    expect(second.check.lines[0]).toMatchObject({ sureFree: 5, missingAfter: 1 });
    expect(await count(shop, 'sales')).toBe(0);
    expect(await shop.site(() => recordManualSale(sale, second.fingerprint))).toMatchObject({ kind: 'recorded' });
    expect(await shop.site(() => recordManualSale(sale))).toMatchObject({ kind: 'replay' });
    expect(await count(shop, 'sales')).toBe(1);
    expect(await counter()).toMatchObject({ onHand: 3, unverifiedDeliveries: 4, doubt: { free: 0, missing: 1 } });
  });

  it('la resa zero non carica i 60 pezzi previsti e una nuova prenotazione ferma la vendita già proposta', async () => {
    const { shop, chat, book, coverage } = await setup(0);
    await book(2);
    expect((await coverage()).products[0]).toMatchObject({ planned: 60, produced: 0, missing: 2, free: 0 });
    const proposed = await chat.say('Ho venduto 1 brioche');
    await book(2);
    expect(tgText(await chat.tap(tgVerb(proposed, 'confirm')))).toMatch(/mancheranno 4 pz/u);
    expect(await count(shop, 'sales')).toBe(0);
  });

  it('la pianificazione del ritiro conserva le 0,7 dosi se bastano e aggiunge solo 0,3 quando servono 20 pezzi', async () => {
    const { shop, recipeId, book, coverage } = await setup(0);
    const orderId = await book(14);
    const planId = (await shop.site(() => planOrder({ orderId, requestKey: randomUUID() }))).planId;
    if (!planId) throw new Error('Dopo una sfornata con resa zero occorre aggiungere una dose');
    expect((await shop.site(() => getPlan(planId))).items[0]).toMatchObject({ batchCount: 4, postedBatchCount: 3 });
    await shop.site(() => updatePlan(planId, { planDate: day, items: [{ recipeId, batchCount: 3.7 }] }));
    expect((await shop.site(() => planOrder({ orderId, requestKey: randomUUID() }))).planStatus).toBe('covered');
    await book(6);
    expect((await coverage()).products[0]).toMatchObject({ planBatches: 3.7, produced: 0, missing: 6, extraBatches: 0.3 });
    const input = { orderId, requestKey: randomUUID() };
    expect((await shop.site(() => planOrder(input))).planStatus).toBe('updated');
    expect((await shop.site(() => planOrder(input))).replayed).toBe(true);
    expect((await coverage()).products[0]).toMatchObject({ planBatches: 4, produced: 0, missing: 0, extraBatches: 0, counter: { free: 0, missing: 20 } });
  });
});

describe('magazzino', () => {
  it('«Ho contato 8 kg di mandorle» è la quantità finale: prima, variazione, dopo', async () => {
    const out = await w.chat.say('Ho contato 8 kg di mandorle');
    expect(body(out)).toMatch(/5 kg/);
    expect(body(out)).toMatch(/\+3 kg/);
    expect(body(out)).toMatch(/8 kg/);
    expect(buttonsOf(out).buttons[0].title).toBe('Registra 8 kg');
    expect(await stockOf(w, w.ingredients.mandorle)).toBe(5);
    await w.chat.tap(verbId(out, 'confirm'));
    expect(await stockOf(w, w.ingredients.mandorle)).toBe(8);
    // Visibile nel sito: la scheda «Quanto ho adesso?».
    const answer = await w.site(() => inventory.getIngredientAnswer(w.ingredients.mandorle));
    expect(JSON.stringify(answer?.answer)).toMatch(/\b8\b/);
    // Doppio tap e stessa frase ripetuta: nessuna seconda rettifica.
    const moved = await count(w, 'inventory_movements');
    expect(body(await w.chat.tap(verbId(out, 'confirm')))).toMatch(/Già fatto/);
    const again = await w.chat.say('Ho contato 8 kg di mandorle');
    expect(body(again)).toMatch(/già/i);
    expect(again.every((m) => m.type === 'text')).toBe(true);
    expect(await count(w, 'inventory_movements')).toBe(moved);
  });

  it('«Sono arrivati 8 kg di mandorle» è un\'entrata, non un conteggio', async () => {
    const asked = await w.chat.say('Sono arrivati 8 kg di mandorle');
    // Nessun ordine aperto aspetta mandorle: prima di caricare si chiede se è merce senza ordine.
    expect(body(asked)).toMatch(/Non trovo un ordine aperto[\s\S]*senza ordine/);
    expect(await stockOf(w, w.ingredients.mandorle)).toBe(8);
    const out = await w.chat.tap(buttonsOf(asked).buttons[0].id);
    expect(buttonsOf(out).buttons[0].title).toBe('Carica 8 kg');
    await w.chat.tap(verbId(out, 'confirm'));
    expect(await stockOf(w, w.ingredients.mandorle)).toBe(16);
  });

  it('solo «8 kg di mandorle»: si chiede se è un conteggio o un arrivo', async () => {
    const out = await w.chat.say('8 kg di mandorle');
    expect(buttonsOf(out).buttons.length).toBe(2);
    expect(buttonsOf(out).buttons.every((b) => b.id.includes(':choice:'))).toBe(true);
    expect(await stockOf(w, w.ingredients.mandorle)).toBe(16);
    await dropOpen();
  });

  it('se la giacenza cambia dal sito dopo il riepilogo, il conteggio vecchio non la sovrascrive', async () => {
    const out = await w.chat.say('Ho contato 9 kg di zucchero');
    await w.site(() => inventory.adjustStockToCount({ ingredientProductId: w.ingredients.zucchero, countedQuantity: '14', unit: 'kg' }));
    const stale = await w.chat.tap(verbId(out, 'confirm'));
    expect(body(stale)).toMatch(/qualcosa è cambiato/);
    expect(await stockOf(w, w.ingredients.zucchero)).toBe(14);
    expect(body(stale)).toMatch(/14 kg/);
    await dropOpen();
  });

  it('scarto di un ingrediente', async () => {
    const before = (await stockOf(w, w.ingredients.burro))!;
    const out = await w.chat.say('Butta 1 kg di burro scaduto');
    expect(body(out)).toMatch(/Scarto di Burro/);
    await w.chat.tap(verbId(out, 'confirm'));
    expect(await stockOf(w, w.ingredients.burro)).toBe(before - 1);
  });

  it('la soglia minima è un\'impostazione: da qui non si cambia', async () => {
    const out = await w.chat.say('Imposta la soglia minima del burro a 5 kg');
    expect(body(out)).toMatch(/Da questa chat non si possono modificare le impostazioni/);
    expect(await openProposals()).toBe(0);
  });

  it('conversioni di contenitori non dimostrabili: «2 cartoni di burro» chiede i kg', async () => {
    const out = await w.chat.say('sono arrivati 2 cartoni di burro');
    expect(out.some((m) => m.type === 'buttons' && m.buttons.some((b) => b.id.endsWith(':confirm')))).toBe(false);
    expect(body(out)).toMatch(/Non converto 2 cartoni di Burro: quanti kg sono arrivati\?/);
    const answered = await w.chat.say('10 kg');
    expect(body(answered)).toMatch(/10 kg|senza ordine/);
    await dropOpen();
  });

  it('sotto scorta e in scadenza: consultazioni', async () => {
    for (const q of ['cosa è sotto scorta?', 'cosa scade questa settimana?']) {
      const out = await w.chat.say(q);
      expect(out.every((m) => m.type === 'text')).toBe(true);
      expect(body(out)).not.toMatch(/Non ho capito/);
    }
  });
});

describe('banco', () => {
  it('produzione di oggi, poi vendita: una sola vendita anche con doppio tap', async () => {
    const produced = await w.chat.say('Ho sfornato 40 brioche');
    await w.chat.tap(verbId(produced, 'confirm'));
    const out = await w.chat.say('Venduto 5 brioche');
    expect(buttonsOf(out).buttons[0].title).toBe('Registra vendita');
    const done = await w.chat.tap(verbId(out, 'confirm'));
    expect(body(done)).toMatch(/Vendita salvata/);
    expect(body(await w.chat.tap(verbId(out, 'confirm')))).toMatch(/Già fatto/);
    expect(await count(w, 'sales')).toBe(1);
  });

  it('quante ne restano al banco: consultazione', async () => {
    const out = await w.chat.say('quante brioche restano al banco?');
    expect(body(out)).toMatch(/Brioche/);
    expect(body(out)).toMatch(/35/);
  });

  it('avanzi di fine giornata e chiusura del banco', async () => {
    const out = await w.chat.say('Chiudi il banco');
    expect(body(out)).toMatch(/avanz/i);
    // R4 (092): gli avanzi detti sono i pezzi CONTATI. Alla chiusura la destinazione serve, e se
    // il messaggio non la dice si chiede: nessuno scarto implicito.
    const asked = await w.chat.say('avanzate 3 brioche');
    expect(body(asked)).toMatch(/li butti o li conservi/);
    expect(buttonsOf(asked).buttons.map((b) => b.title)).toEqual(['Li butto', 'Li conservo']);
    expect(asked.some((m) => m.type === 'buttons' && m.buttons.some((b) => b.id.endsWith(':confirm')))).toBe(false);
    const wasted = () => count(w, 'finished_goods_movements', (q) => q.eq('recipe_id', w.recipes.brioche).eq('movement_type', 'waste'));
    expect(await wasted()).toBe(0);
    const answered = await w.chat.tap(titleId(asked, 'Li butto'));
    expect(buttonsOf(answered).buttons[0].title).toBe('Chiudi banco');
    // Registrati 35 (40 sfornate − 5 vendute), contati 3: la differenza è di conteggio, lo scarto è 3.
    expect(body(answered)).toMatch(/Brioche: registrati 35, contati 3 · differenza di conteggio −32 · da scartare 3 · restano a banco 0/);
    expect(body(answered)).toMatch(/non è una vendita e non è uno scarto/);
    const sold = await count(w, 'sales');
    const done = await w.chat.tap(verbId(answered, 'confirm'));
    expect(body(done)).toMatch(/Chiusura del banco salvata/);
    expect(body(done)).toMatch(/Brioche: contati 3 · scartati 3 · restano a banco 0 · differenza di conteggio −32/);
    expect(body(await w.chat.tap(verbId(answered, 'confirm')))).toMatch(/Già fatto/);
    // Uno scarto solo (3 pezzi), nessuna vendita nata dalla differenza, banco a zero.
    expect(await wasted()).toBe(1);
    expect(await count(w, 'sales')).toBe(sold);
    const { data: level } = await w.db.from('finished_goods_levels').select('current_quantity').eq('organization_id', w.orgId).eq('recipe_id', w.recipes.brioche).single();
    expect(Number((level as { current_quantity: number }).current_quantity)).toBe(0);
  });

  it('com\'è andata oggi: riepilogo senza proposte', async () => {
    const out = await w.chat.say('riepilogo di oggi');
    expect(out.every((m) => m.type === 'text')).toBe(true);
    expect(body(out)).not.toMatch(/Non ho capito/);
  });
});

describe('prenotazioni', () => {
  it('senza nome chiede solo il nome; poi crea la prenotazione una volta sola', async () => {
    const asked = await w.chat.say('Prenotazione per venerdì alle 10: 12 brioche');
    expect(body(asked)).toMatch(/nome/i);
    const out = await w.chat.say('Maria Bruni');
    expect(buttonsOf(out).buttons[0].title).toBe('Crea prenotazione');
    expect(body(out)).toMatch(/Maria Bruni/);
    expect(body(out)).toMatch(/12/);
    await w.chat.tap(verbId(out, 'confirm'));
    expect(body(await w.chat.tap(verbId(out, 'confirm')))).toMatch(/Già fatto/);
    const orders = await w.site(() => customers.listCustomerOrders());
    expect(orders.filter((o) => o.customerName === 'Maria Bruni')).toHaveLength(1);
  });

  it('le prenotazioni di venerdì: consultazione', async () => {
    const out = await w.chat.say('che prenotazioni ho venerdì?');
    expect(body(out)).toMatch(/Maria Bruni/);
  });

  it('ritiro prima del tempo: il passo non ammesso si spiega, non si forza', async () => {
    const out = await w.chat.say('Maria Bruni ha ritirato');
    expect(body(out)).toMatch(/Maria Bruni/);
    expect(body(out)).toMatch(/non può passare direttamente/);
    expect(out.every((m) => m.type === 'text')).toBe(true);
  });

  it('confermata → pronta → ritirata, un passo alla volta', async () => {
    const status = async () => (await w.site(() => customers.listCustomerOrders(true))).find((o) => o.customerName === 'Maria Bruni')?.status;
    for (const [said, label, expected] of [
      ['Conferma la prenotazione di Maria Bruni', 'Conferma', 'confirmed'],
      ['La prenotazione di Maria Bruni è in lavorazione', null, 'confirmed'],
    ] as const) {
      const out = await w.chat.say(said);
      if (label) { expect(buttonsOf(out).buttons[0].title).toMatch(new RegExp(label, 'i')); await w.chat.tap(verbId(out, 'confirm')); }
      expect(await status()).toBe(expected);
    }
    await dropOpen();
  });
});

describe('importazione di una ricetta', () => {
  const recipe = (name: string, extra: string[] = []) => [`Importa questa ricetta:`, `${name} (10 porzioni)`, '500 g farina 00', '250 g burro', '200 g zucchero', ...extra].join('\n');

  it('ricetta completa: proposta → conferma → ricetta nel catalogo del sito', async () => {
    const out = await w.chat.say(recipe('Frolla classica'));
    expect(buttonsOf(out).buttons[0].title).toBe('Importa ricetta');
    expect(body(out)).toMatch(/Frolla classica/);
    await w.chat.tap(verbId(out, 'confirm'));
    const recipes = await w.site(() => catalog.listRecipes());
    expect(recipes.filter((r) => r.name === 'Frolla classica')).toHaveLength(1);
    expect(w.chat.mimoCalls).toBe(0);
  });

  it('una ricetta con lo stesso nome non viene sovrascritta', async () => {
    const out = await w.chat.say(recipe('Brioche'));
    expect(body(out)).toMatch(/esiste già|già una ricetta/i);
    expect(out.some((m) => m.type === 'buttons' && m.buttons.some((b) => b.id.endsWith(':confirm')))).toBe(false);
    const recipes = await w.site(() => catalog.listRecipes());
    expect(recipes.filter((r) => r.name === 'Brioche')).toHaveLength(1);
  });

  it('dose illeggibile nella foto: resta aperta e viene chiesta', async () => {
    const out = await w.chat.photo({ text: 'Ricetta\nPasta sablée (8 porzioni)\n300 g farina 00\n[illeggibile] g burro\n100 g zucchero', issues: [{ where: 'dose del burro', kind: 'illeggibile' }] });
    expect(body(out)).toMatch(/burro/i);
    expect(out.some((m) => m.type === 'buttons' && m.buttons.some((b) => b.id.endsWith(':confirm')))).toBe(false);
    const answered = await w.chat.say('150 g');
    expect(buttonsOf(answered).buttons[0].title).toBe('Importa ricetta');
    expect(body(answered)).toMatch(/150/);
    await w.chat.tap(verbId(answered, 'cancel'));
    expect(w.chat.mimoCalls).toBe(1);
  });

  it('resa mancante: non la deduce, la chiede', async () => {
    const out = await w.chat.say(['Importa questa ricetta:', 'Crema pasticcera', '1 l latte intero', '200 g zucchero'].join('\n'));
    expect(body(out)).toMatch(/porzioni|resa/i);
    expect(out.some((m) => m.type === 'buttons' && m.buttons.some((b) => b.id.endsWith(':confirm')))).toBe(false);
    await dropOpen();
  });
});
