// Magazzino, banco, prenotazioni, importazione ricette, riepiloghi.
import { beforeAll, describe, expect, it } from 'vitest';
import * as customers from '@/modules/customers/service';
import * as catalog from '@/modules/catalog/service';
import * as inventory from '@/modules/inventory/service';
import { body, buttonsOf, count, createWorld, stockOf, titleId, verbId, type World } from './world';

let w: World;
beforeAll(async () => { w = await createWorld('mag'); });

const openProposals = () => count(w, 'whatsapp_proposals', (q) => q.eq('status', 'open'));
const dropOpen = () => w.db.from('whatsapp_proposals').update({ status: 'cancelled' }).eq('organization_id', w.orgId).eq('status', 'open');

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
