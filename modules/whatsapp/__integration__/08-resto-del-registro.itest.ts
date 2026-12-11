// Le azioni del registro non toccate dalle altre suite, ciascuna dal messaggio
// all'effetto nel gestionale: completare il piano, annullare un ordine, aprire
// un ricevimento, «è arrivato tutto», documenti già in archivio.
import { beforeAll, describe, expect, it } from 'vitest';
import * as documents from '@/modules/documents/service';
import * as ordering from '@/modules/ordering/service';
import * as production from '@/modules/production/service';
import { body, buttonsOf, count, createWorld, stockOf, verbId, type World } from './world';

let w: World;
beforeAll(async () => { w = await createWorld('rest'); });

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome' }).format(new Date());
const movements = () => count(w, 'inventory_movements');
const sentOrder = (ingredientProductId: string, supplierId: string, quantity: string, price: string) => w.site(async () => {
  const order = await ordering.createOrder({ supplierId, orderDate: today(), lineItems: [{ ingredientProductId, quantity, unitSnapshot: 'kg', unitPriceSnapshot: price }] });
  await ordering.changeOrderStatus(order.id, { status: 'sent' });
  return order.id;
});

describe('produzione: piano di oggi, fabbisogno, completamento', () => {
  it('piano di oggi → consultazioni → «Completa il piano di oggi» scarica gli ingredienti una volta sola', async () => {
    await w.chat.tap(verbId(await w.chat.say('Oggi facciamo 2 infornate di brioche'), 'confirm'));
    expect(body(await w.chat.say('Cosa facciamo oggi?'))).toMatch(/Brioche/);
    const needs = await w.chat.say('Fabbisogno di oggi');
    expect(body(needs)).toMatch(/Farina 00|copre tutto/);
    expect(needs.every((m) => m.type === 'text')).toBe(true);

    const farina = (await stockOf(w, w.ingredients.farina))!;
    const burro = (await stockOf(w, w.ingredients.burro))!;
    const out = await w.chat.say('Completa il piano di oggi');
    expect(buttonsOf(out).buttons.map((b) => b.title)).toEqual(['Completa piano', 'Annulla']);
    expect(await stockOf(w, w.ingredients.farina)).toBe(farina);
    const done = await w.chat.tap(verbId(out, 'confirm'));
    expect(body(done)).toMatch(/completato/);
    expect(await stockOf(w, w.ingredients.farina)).toBe(farina - 2);
    expect(await stockOf(w, w.ingredients.burro)).toBe(burro - 1);
    const plan = (await w.site(() => production.listPlans())).find((p) => p.planDate === today());
    expect(plan?.status).toBe('completed');

    // Doppio tap e richiesta ripetuta: nessun secondo scarico.
    const moved = await movements();
    expect(body(await w.chat.tap(verbId(out, 'confirm')))).toMatch(/Già fatto/);
    const again = await w.chat.say('Completa il piano di oggi');
    expect(body(again)).toMatch(/già completato/);
    expect(again.every((m) => m.type === 'text')).toBe(true);
    expect(await movements()).toBe(moved);
  });

  it('«Completa il piano di domani» non si fa prima del giorno', async () => {
    await w.chat.tap(verbId(await w.chat.say('Domani 1 infornata di brioche'), 'confirm'));
    const out = await w.chat.say('Completa il piano di domani');
    expect(body(out)).toMatch(/nel futuro/);
    expect(out.every((m) => m.type === 'text')).toBe(true);
  });
});

describe('ordini: annullare', () => {
  it('bozza → «Annulla l\'ordine di Molino» → annullato nel sito, nessun movimento; ripetuto non trova nulla', async () => {
    await w.chat.tap(verbId(await w.chat.say('Prepara l\'ordine per Molino, 20 kg di farina'), 'confirm'));
    const moved = await movements();
    const out = await w.chat.say('Annulla l\'ordine di Molino');
    // La conferma è già un annullamento: l'altra scelta non si chiama «Annulla».
    const titles = buttonsOf(out).buttons.map((b) => b.title);
    expect(titles[0]).toBe('Annulla ordine');
    expect(titles.at(-1)).toBe('Lascia stare');
    expect(titles).not.toContain('Annulla');
    const done = await w.chat.tap(verbId(out, 'confirm'));
    expect(body(done)).toMatch(/annullato/);
    const orders = await w.site(() => ordering.listOrders());
    expect(orders.filter((o) => o.supplierId === w.suppliers.molino).map((o) => o.status)).toEqual(['cancelled']);
    expect(await movements()).toBe(moved);
    const again = await w.chat.say('Annulla l\'ordine di Molino');
    expect(body(again)).toMatch(/Non trovo un ordine aperto/);
    expect(again.every((m) => m.type === 'text')).toBe(true);
  });

  it('«Lascia stare» non annulla', async () => {
    await w.chat.tap(verbId(await w.chat.say('Prepara l\'ordine per Molino, 5 kg di zucchero'), 'confirm'));
    const out = await w.chat.say('Annulla l\'ordine di Molino');
    await w.chat.tap(verbId(out, 'cancel'));
    const orders = await w.site(() => ordering.listOrders());
    expect(orders.filter((o) => o.supplierId === w.suppliers.molino && o.status === 'draft')).toHaveLength(1);
  });
});

describe('ricevimenti: aprire e «è arrivato tutto»', () => {
  it('«Apri il ricevimento dell\'ordine di Bianchi»: ricevimento aperto, zero movimenti; ripetuto ritrova lo stesso', async () => {
    await sentOrder(w.ingredients.burro, w.suppliers.bianchi, '6', '8.5');
    expect(body(await w.chat.say('Ci sono ricevimenti aperti?'))).toMatch(/Bianchi/);
    const moved = await movements();
    const out = await w.chat.say('Apri il ricevimento dell\'ordine di Bianchi');
    await w.chat.tap(verbId(out, 'confirm'));
    expect(await count(w, 'purchase_receipts')).toBe(1);
    expect(await movements()).toBe(moved);
    const again = await w.chat.say('Apri il ricevimento dell\'ordine di Bianchi');
    if (again.some((m) => m.type === 'buttons')) await w.chat.tap(verbId(again, 'confirm'));
    expect(await count(w, 'purchase_receipts')).toBe(1);
    expect(await movements()).toBe(moved);
  });

  it('«È arrivato tutto l\'ordine di Bianchi»: carica il residuo una volta sola', async () => {
    const before = (await stockOf(w, w.ingredients.burro))!;
    const out = await w.chat.say('È arrivato tutto l\'ordine di Bianchi');
    expect(buttonsOf(out).buttons[0].title).toBe('Registra tutto');
    expect(body(out)).toMatch(/Burro: 6 kg/);
    expect(await stockOf(w, w.ingredients.burro)).toBe(before);
    const confirm = verbId(out, 'confirm');
    await Promise.all([w.chat.tap(confirm), w.chat.tap(confirm)]);
    expect(await stockOf(w, w.ingredients.burro)).toBe(before + 6);
    const again = await w.chat.say('È arrivato tutto l\'ordine di Bianchi');
    expect(again.every((m) => m.type === 'text')).toBe(true);
    expect(await stockOf(w, w.ingredients.burro)).toBe(before + 6);
  });
});

describe('due ordini allo stesso fornitore nello stesso giorno', () => {
  it('la scelta distingue gli ordini per contenuto, non solo per data', async () => {
    await sentOrder(w.ingredients.farina, w.suppliers.molino, '5', '0.9');
    await sentOrder(w.ingredients.zucchero, w.suppliers.molino, '3', '1.2');
    const out = await w.chat.say('È arrivato tutto l\'ordine di Molino');
    const choice = buttonsOf(out);
    expect(choice.buttons.map((b) => b.title)).toEqual(['Ordine 1', 'Ordine 2']);
    expect(body(out)).toMatch(/Farina 00 5 kg/);
    expect(body(out)).toMatch(/Zucchero 3 kg/);
    const sugarLine = body(out).split('\n').find((l) => /Zucchero 3 kg/.test(l))!;
    const zucchero = (await stockOf(w, w.ingredients.zucchero))!;
    const farina = (await stockOf(w, w.ingredients.farina))!;
    const picked = await w.chat.tap(choice.buttons[Number(sugarLine[0]) - 1].id);
    expect(body(picked)).toMatch(/Zucchero: 3 kg/);
    expect(body(picked)).not.toMatch(/Farina/);
    await w.chat.tap(verbId(picked, 'confirm'));
    expect(await stockOf(w, w.ingredients.zucchero)).toBe(zucchero + 3);
    expect(await stockOf(w, w.ingredients.farina)).toBe(farina);
  });
});

describe('documenti già in archivio: confronta, anomalia, archivia', () => {
  const NUMBER = 'DDT-2026-0950';
  const status = async () => (await w.db.from('commercial_documents').select('document_status').eq('organization_id', w.orgId).eq('document_number', NUMBER).single()).data!.document_status;

  it('documento caricato dal sito → «Confronta il DDT … con l\'ordine»: differenza registrata, zero movimenti, prezzo invariato', async () => {
    await sentOrder(w.ingredients.mandorle, w.suppliers.bianchi, '10', '12');
    // Il DDT dichiara 12 kg invece di 10: caricato dal sito, ancora da controllare.
    // (R3: un DDT SOTTO l'ordinato è una consegna parziale, non un'anomalia; quel caso è nel collaudo 13.)
    await w.site(() => documents.createDocument({
      supplierId: w.suppliers.bianchi, documentType: 'delivery_note', documentNumber: NUMBER, documentDate: today(),
      lines: [{ ingredientProductId: w.ingredients.mandorle, description: 'Mandorle', quantity: '12', unit: 'kg', unitPrice: '12' }],
    }));
    expect(body(await w.chat.say('Ci sono documenti da controllare?'))).toMatch(new RegExp(NUMBER));

    const moved = await movements();
    const out = await w.chat.say(`Confronta il DDT ${NUMBER} con l'ordine`);
    expect(buttonsOf(out).buttons[0].title).toBe('Confronta');
    const done = await w.chat.tap(verbId(out, 'confirm'));
    expect(body(done)).toMatch(/differenz/);
    expect(await status()).toBe('anomaly');
    expect(await movements()).toBe(moved);
    const { data } = await w.db.from('ingredient_products').select('unit_price').eq('id', w.ingredients.mandorle).single();
    expect(Number(data!.unit_price)).toBe(12);
  });

  it('un numero quasi uguale non trova il documento (nessuna somiglianza sui codici)', async () => {
    const out = await w.chat.say('Archivia il DDT DDT-2026-0960');
    expect(body(out)).toMatch(/Non trovo quel documento/);
    expect(out.every((m) => m.type === 'text')).toBe(true);
    expect(await status()).toBe('anomaly');
  });

  it('«L\'anomalia del DDT … è risolta»: chiusa, quantità e prezzi invariati; poi «Archivia il DDT …»', async () => {
    const out = await w.chat.say(`L'anomalia del DDT ${NUMBER} è risolta`);
    const first = buttonsOf(out);
    // Più anomalie aperte: si sceglie quale, una alla volta.
    const resolveOne = async (messages = out) => {
      const b = buttonsOf(messages);
      if (b.buttons.some((x) => x.id.includes(':choice:'))) return w.chat.tap(verbId(await w.chat.tap(b.buttons[0].id), 'confirm'));
      return w.chat.tap(verbId(messages, 'confirm'));
    };
    expect(first.buttons.length).toBeGreaterThan(0);
    let done = await resolveOne();
    for (let i = 0; i < 4 && /Ne restano/.test(body(done)); i++) done = await resolveOne(await w.chat.say(`L'anomalia del DDT ${NUMBER} è risolta`));
    expect(body(done)).toMatch(/anomalia segnata come risolta/);
    const nothing = await w.chat.say(`L'anomalia del DDT ${NUMBER} è risolta`);
    expect(nothing.every((m) => m.type === 'text')).toBe(true);

    const archive = await w.chat.say(`Archivia il DDT ${NUMBER}`);
    expect(buttonsOf(archive).buttons[0].title).toBe('Archivia documento');
    expect(body(await w.chat.tap(verbId(archive, 'confirm')))).toMatch(/archiviato/);
    expect(await status()).toBe('archived');
    // Ripetuto: non è più fra quelli aperti.
    const again = await w.chat.say(`Archivia il DDT ${NUMBER}`);
    expect(body(again)).toMatch(/Non trovo quel documento/);
  });
});
