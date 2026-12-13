// R4 · Produzione, resa, conteggi, lotti, scarti e fine turno (ADR 015, migrazione 092).
// Collaudi 11 e 12 della specifica con servizi e database veri, dati sintetici, stack locale:
//  11. produzione reinviata, ricetta modificata durante la proposta, piano completato dopo
//      produzione rapida: nessun doppio consumo. Ottenuto diverso dal previsto dichiarato.
//  12. conteggio con movimento concorrente, scarto sopra saldo e reso di lotto: controllo in
//      transazione e coerenza fra quantità di registro e tracciabilità dei lotti.
import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import * as catalog from '@/modules/catalog/service';
import * as inventory from '@/modules/inventory/service';
import * as production from '@/modules/production/service';
import * as sales from '@/modules/sales/service';
import { addMember, body, buttonsOf, count, createWorld, stockOf, verbId, type Member, type World } from './world';

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome' }).format(new Date());
const inDays = (n: number) => {
  const d = new Date(`${today()}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const noConfirm = (out: { type: string; buttons?: { id: string }[] }[]) =>
  !out.some((m) => m.type === 'buttons' && (m.buttons ?? []).some((b) => b.id.endsWith(':confirm')));

async function banco(w: World, recipeId: string): Promise<number> {
  const { data, error } = await w.db.from('finished_goods_levels').select('current_quantity').eq('organization_id', w.orgId).eq('recipe_id', recipeId).maybeSingle();
  if (error) throw new Error(error.message);
  return data ? Number((data as { current_quantity: number }).current_quantity) : 0;
}
const fgMoves = (w: World, recipeId: string, type: string) =>
  count(w, 'finished_goods_movements', (q) => q.eq('recipe_id', recipeId).eq('movement_type', type));
const usage = (w: World, ingredientId: string) =>
  count(w, 'inventory_movements', (q) => q.eq('ingredient_product_id', ingredientId).eq('movement_type', 'production_usage'));
const failure = async (fn: () => Promise<unknown>): Promise<string> => {
  try { await fn(); } catch (e) { return e instanceof Error ? e.message : String(e); }
  return '';
};

// ─────────────────────────────────────────────────────────────────────────────
describe('collaudo 11 · produzione: reinvio, ricetta cambiata, piano dopo la rapida, resa dichiarata', () => {
  let w: World;
  beforeAll(async () => { w = await createWorld('r4p'); });

  it('«Ho sfornato 92 brioche rispetto alle 100 previste»: a banco 92, ingredienti per 5 infornate intere (nessun −8% inventato)', async () => {
    const farina = (await stockOf(w, w.ingredients.farina))!;
    const burro = (await stockOf(w, w.ingredients.burro))!;
    const out = await w.chat.say('Ho sfornato 92 brioche rispetto alle 100 previste');
    expect(body(out)).toMatch(/Brioche · 5 dosi · ottenuti 92 su 100 previsti: a banco carico 92/);
    // Il consumo è dichiarato come calcolo di ricetta, non come misura.
    expect(body(out)).toMatch(/Gli ingredienti li scalo per le dosi intere, come da ricetta \(è un calcolo\): la resa diversa non cambia il consumo/);
    expect(await stockOf(w, w.ingredients.farina)).toBe(farina);
    const done = await w.chat.tap(verbId(out, 'confirm'));
    expect(body(done)).toMatch(/Produzione registrata/);
    expect(body(done)).toMatch(/92 pz a banco/);
    expect(body(done)).toMatch(/ottenuti 92 su 100 previsti \(ingredienti scalati per le dosi intere, come da ricetta\)/);
    // 5 infornate × (1 kg farina, 0,5 kg burro): né 4,6 kg né 2,3 kg.
    expect(await stockOf(w, w.ingredients.farina)).toBeCloseTo(farina - 5, 5);
    expect(await stockOf(w, w.ingredients.burro)).toBeCloseTo(burro - 2.5, 5);
    expect(await banco(w, w.recipes.brioche)).toBe(92);
    // Il movimento a banco dice «dichiarato» e porta il previsto.
    const { data } = await w.db.from('finished_goods_movements').select('quantity_delta, notes').eq('organization_id', w.orgId).eq('recipe_id', w.recipes.brioche).eq('movement_type', 'production_output');
    expect(data).toHaveLength(1);
    expect(Number((data as { quantity_delta: number }[])[0].quantity_delta)).toBe(92);
    expect((data as { notes: string }[])[0].notes).toMatch(/ottenuto 92 su 100 previsti \(dichiarato\)/);
  });

  it('«Ho sfornato 92 brioche» senza dire il previsto: l\'ottenuto resta 92, non i 100 delle infornate arrotondate', async () => {
    const before = await banco(w, w.recipes.brioche);
    const question = await w.chat.say('Ho sfornato 92 brioche');
    expect(body(question)).toContain('Quante dosi hai impastato?');
    expect(() => verbId(question, 'confirm')).toThrow();
    const out = await w.chat.say('5 dosi');
    expect(body(out)).toMatch(/ottenuti 92 su 100 previsti: a banco carico 92/);
    await w.chat.tap(verbId(out, 'confirm'));
    expect(await banco(w, w.recipes.brioche)).toBe(before + 92);
  });

  it('produzione reinviata: doppio tocco e stessa chiave dal sito → un solo consumo, un solo carico', async () => {
    const farina = (await stockOf(w, w.ingredients.farina))!;
    const usages = await usage(w, w.ingredients.farina);
    const out = await w.chat.say('Ho appena sfornato 24 cornetti vuoti');
    expect(body(out)).toMatch(/Cornetti vuoti · 2 dosi · 24 a banco/);
    const confirm = verbId(out, 'confirm');
    await w.chat.tap(confirm);
    expect(body(await w.chat.tap(confirm))).toMatch(/Già fatto/);
    expect(await stockOf(w, w.ingredients.farina)).toBeCloseTo(farina - 1.2, 5);
    expect(await usage(w, w.ingredients.farina)).toBe(usages + 1);
    expect(await banco(w, w.recipes.cornetti)).toBe(24);

    // Stessa richiesta dal sito con la STESSA chiave (risposta persa, modulo reinviato): esito uguale, nessun effetto.
    const key = randomUUID();
    const first = await w.site(() => production.quickProduce({ recipeId: w.recipes.cornetti, batchCount: 1, requestKey: key }));
    const afterFirst = (await stockOf(w, w.ingredients.farina))!;
    expect(afterFirst).toBeCloseTo(farina - 1.8, 5);
    const again = await w.site(() => production.quickProduce({ recipeId: w.recipes.cornetti, batchCount: 1, requestKey: key }));
    expect(again.report?.replayed).toBe(true);
    expect(again.summary).toMatch(/già registrato prima: non ripetuto/);
    expect(again.planId).toBe(first.planId);
    expect(await stockOf(w, w.ingredients.farina)).toBe(afterFirst);
    expect(await banco(w, w.recipes.cornetti)).toBe(36);
    // La stessa chiave con dati diversi non passa per buona.
    const clash = await failure(() => w.site(() => production.quickProduce({ recipeId: w.recipes.cornetti, batchCount: 3, requestKey: key })));
    expect(clash).not.toBe('');
    expect(await stockOf(w, w.ingredients.farina)).toBe(afterFirst);
  });

  it('ricetta modificata durante la proposta: la conferma vecchia non consuma con le dosi vecchie', async () => {
    const zucchero = (await stockOf(w, w.ingredients.zucchero))!;
    const farina = (await stockOf(w, w.ingredients.farina))!;
    const out = await w.chat.say('Ho sfornato 2 infornate di crostata');
    expect(body(out)).toMatch(/Crostata · 2 dosi/);
    // Dal sito cambia la dose di zucchero (0,2 → 0,5 kg) mentre la proposta è aperta.
    const stale = await w.site(() => production.getRecipeFingerprint(w.recipes.crostata));
    await w.site(() => catalog.updateRecipe(w.recipes.crostata, {
      ingredients: [
        { ingredientProductId: w.ingredients.farina, quantity: '0.4', unit: 'kg', sortOrder: 0 },
        { ingredientProductId: w.ingredients.zucchero, quantity: '0.5', unit: 'kg', sortOrder: 1 },
      ],
    }));
    expect(await w.site(() => production.getRecipeFingerprint(w.recipes.crostata))).not.toBe(stale);
    const tapped = await w.chat.tap(verbId(out, 'confirm'));
    expect(body(tapped)).toMatch(/qualcosa è cambiato/);
    expect(await stockOf(w, w.ingredients.zucchero)).toBe(zucchero);
    expect(await stockOf(w, w.ingredients.farina)).toBe(farina);
    // Anche chi salta il riepilogo (richiesta diretta con l'impronta vecchia) viene fermato NEL database.
    const refused = await failure(() => w.site(() => production.quickProduce({ recipeId: w.recipes.crostata, batchCount: 2, requestKey: randomUUID(), expectedFingerprint: stale! })));
    expect(refused).toMatch(/ricetta .*cambiat/i);
    expect(await stockOf(w, w.ingredients.zucchero)).toBe(zucchero);
    // Il riepilogo nuovo vale: consumo con le dosi correnti, una volta.
    await w.chat.tap(verbId(tapped, 'confirm'));
    expect(await stockOf(w, w.ingredients.zucchero)).toBeCloseTo(zucchero - 1, 5);
    expect(await stockOf(w, w.ingredients.farina)).toBeCloseTo(farina - 0.8, 5);
  });

  it('piano completato dopo una produzione rapida: le infornate già registrate non si consumano due volte; reinvio del completamento = stesso esito', async () => {
    // Il piano di oggi esiste già (lo hanno aperto le produzioni sopra). Dal sito si aggiungono 3 infornate di brioche da fare.
    const plan = (await w.site(() => production.getPlanForDate(today())))!;
    expect(plan.status).not.toBe('completed');
    const rows = plan.items.map((i, sortOrder) => ({ recipeId: i.recipeId, batchCount: i.recipeId === w.recipes.brioche ? i.batchCount + 3 : i.batchCount, sortOrder, notes: i.notes }));
    await w.site(() => production.updatePlan(plan.id, { items: rows }));
    const farina = (await stockOf(w, w.ingredients.farina))!;
    const burro = (await stockOf(w, w.ingredients.burro))!;
    const zucchero = (await stockOf(w, w.ingredients.zucchero))!;
    const briocheBefore = await banco(w, w.recipes.brioche);
    const cornettiBefore = await banco(w, w.recipes.cornetti);

    const out = await w.chat.say('completa il piano di oggi');
    expect(buttonsOf(out).buttons.map((b) => b.title)).toEqual(['Completa piano', 'Annulla']);
    const done = await w.chat.tap(verbId(out, 'confirm'));
    expect(body(done)).toMatch(/completato/);
    // Solo le 3 infornate nuove di brioche: 3 kg di farina, 1,5 kg di burro. Cornetti e crostata erano già scaricati.
    expect(await stockOf(w, w.ingredients.farina)).toBeCloseTo(farina - 3, 5);
    expect(await stockOf(w, w.ingredients.burro)).toBeCloseTo(burro - 1.5, 5);
    expect(await stockOf(w, w.ingredients.zucchero)).toBe(zucchero);
    expect(await banco(w, w.recipes.brioche)).toBe(briocheBefore + 60);
    expect(await banco(w, w.recipes.cornetti)).toBe(cornettiBefore);

    // Reinvio: doppio tocco dal canale e stessa richiesta dal sito. Nessun secondo scarico.
    expect(body(await w.chat.tap(verbId(out, 'confirm')))).toMatch(/Già fatto/);
    const key = randomUUID();
    const late = await failure(() => w.site(() => production.completePlan(plan.id, { requestKey: key })));
    expect(late).toMatch(/già completato/i);
    expect(await stockOf(w, w.ingredients.farina)).toBeCloseTo(farina - 3, 5);
    expect(await banco(w, w.recipes.brioche)).toBe(briocheBefore + 60);
  });

  it('completamento dal sito con chiave: il reinvio restituisce l\'esito già registrato, con l\'ottenuto dichiarato', async () => {
    const date = inDays(0);
    // Mondo nuovo: un piano di oggi con 2 infornate di brioche, mai registrate.
    const p = await createWorld('r4c');
    const created = await p.site(() => production.createPlan({ planDate: date, notes: '', items: [{ recipeId: p.recipes.brioche, batchCount: 2, sortOrder: 0 }] }));
    const farina = (await stockOf(p, p.ingredients.farina))!;
    const key = randomUUID();
    const first = await p.site(() => production.completePlan(created.id, { requestKey: key, actuals: [{ recipeId: p.recipes.brioche, actualOutput: 37 }] }));
    expect(first?.replayed).toBe(false);
    expect(first?.output[0]).toMatchObject({ quantity: 37, expectedQuantity: 40, yieldSource: 'declared', batches: 2 });
    expect(await stockOf(p, p.ingredients.farina)).toBeCloseTo(farina - 2, 5);
    expect(await banco(p, p.recipes.brioche)).toBe(37);
    const again = await p.site(() => production.completePlan(created.id, { requestKey: key, actuals: [{ recipeId: p.recipes.brioche, actualOutput: 37 }] }));
    expect(again?.replayed).toBe(true);
    expect(again?.output[0]).toMatchObject({ quantity: 37, expectedQuantity: 40 });
    expect(await stockOf(p, p.ingredients.farina)).toBeCloseTo(farina - 2, 5);
    expect(await banco(p, p.recipes.brioche)).toBe(37);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe('collaudo 12 · banco: conteggio con movimento concorrente, scarto sopra saldo, contati/conservati/scartati', () => {
  let w: World;
  let viewer: Member;
  beforeAll(async () => {
    w = await createWorld('r4b');
    viewer = await addMember(w, 'viewer');
    await w.site(() => production.quickProduce({ recipeId: w.recipes.brioche, batchCount: 2 }));
    await w.site(() => production.quickProduce({ recipeId: w.recipes.cornetti, batchCount: 1 }));
  });
  const sell = (recipeId: string, name: string, quantity: number) => w.site(() => sales.ingestSale('manual', {
    externalSaleId: `collaudo-${randomUUID()}`, source: 'manual',
    lines: [{ externalProductRef: recipeId, productName: name, quantity, recipeId }],
  }));

  it('«Sono rimaste 7 brioche» è la rilevazione: una vendita arrivata nel frattempo ferma la conferma vecchia, anche nel database', async () => {
    expect(await banco(w, w.recipes.brioche)).toBe(40);
    const out = await w.chat.say('Sono rimaste 7 brioche');
    expect(buttonsOf(out).buttons[0].title).toBe('Registra conteggio');
    expect(body(out)).toMatch(/Rimanenza a banco/);
    expect(body(out)).toMatch(/Brioche: registrati 40, contati 7 · differenza di conteggio −33 · restano a banco 7/);
    expect(body(out)).toMatch(/Non scarto niente/);
    expect(body(out)).not.toMatch(/invenduto/);
    // Movimento concorrente: dal sito si vendono 2 brioche mentre la proposta è aperta.
    await sell(w.recipes.brioche, 'Brioche', 2);
    expect(await banco(w, w.recipes.brioche)).toBe(38);
    const salesBefore = await count(w, 'sales');
    const stale = await w.chat.tap(verbId(out, 'confirm'));
    expect(body(stale)).toMatch(/qualcosa è cambiato/);
    expect(body(stale)).toMatch(/registrati 38, contati 7 · differenza di conteggio −31/);
    expect(await banco(w, w.recipes.brioche)).toBe(38);
    expect(await count(w, 'counter_counts')).toBe(0);
    // Chi invia la riga con il saldo vecchio saltando il riepilogo viene fermato dalla transazione (saldo sotto lock).
    const direct = await w.site(() => inventory.closeCounter({ lines: [{ key: randomUUID(), recipeId: w.recipes.brioche, counted: 7, waste: 0, expectedBalance: 40 }] }));
    expect(direct[0]).toMatchObject({ status: 'failed', counted: null });
    expect(direct[0].message).toMatch(/è cambiato dal conteggio/);
    expect(await banco(w, w.recipes.brioche)).toBe(38);
    expect(await count(w, 'counter_counts')).toBe(0);
    // Il riepilogo aggiornato si conferma: il banco va a 7 con UNA rettifica di conteggio.
    const done = await w.chat.tap(verbId(stale, 'confirm'));
    expect(body(done)).toMatch(/Conteggio del banco salvato/);
    expect(body(done)).toMatch(/Brioche: contati 7 · restano a banco 7 · differenza di conteggio −31/);
    expect(await banco(w, w.recipes.brioche)).toBe(7);
    // Nessuno scarto implicito e nessuna vendita inventata dalla differenza.
    expect(await fgMoves(w, w.recipes.brioche, 'waste')).toBe(0);
    expect(await fgMoves(w, w.recipes.brioche, 'manual_adjustment')).toBe(1);
    expect(await count(w, 'sales')).toBe(salesBefore);
    const { data } = await w.db.from('counter_counts').select('balance_before, counted, wasted, kept, difference').eq('organization_id', w.orgId).eq('recipe_id', w.recipes.brioche);
    expect((data as Record<string, number>[]).map((r) => [Number(r.balance_before), Number(r.counted), Number(r.wasted), Number(r.kept), Number(r.difference)])).toEqual([[38, 7, 0, 7, -31]]);
  });

  it('la stessa rilevazione ripetuta non scrive niente: il banco segna già quel numero', async () => {
    const out = await w.chat.say('Sono rimaste 7 brioche');
    expect(body(out)).toMatch(/a banco ne risultano già 7\. Nessuna correzione da registrare/);
    expect(out.every((m) => m.type === 'text')).toBe(true);
    expect(await count(w, 'counter_counts')).toBe(1);
  });

  it('«Butto 2 brioche e ne conservo 5»: scarto 2, conservati 5, nessuna vendita e nessun secondo conteggio', async () => {
    const salesBefore = await count(w, 'sales');
    const out = await w.chat.say('Butto 2 brioche e ne conservo 5');
    expect(body(out)).toMatch(/Banco: contati e scartati/);
    expect(body(out)).toMatch(/Brioche: registrati 7, contati 7 · da scartare 2 · restano a banco 5/);
    expect(body(out)).not.toMatch(/differenza di conteggio/);
    const confirm = verbId(out, 'confirm');
    const done = await w.chat.tap(confirm);
    expect(body(done)).toMatch(/Brioche: contati 7 · scartati 2 · restano a banco 5/);
    expect(body(await w.chat.tap(confirm))).toMatch(/Già fatto/);
    expect(await banco(w, w.recipes.brioche)).toBe(5);
    expect(await fgMoves(w, w.recipes.brioche, 'waste')).toBe(1);
    // La differenza di conteggio resta quella di prima: questo gesto non ne aggiunge un'altra.
    expect(await fgMoves(w, w.recipes.brioche, 'manual_adjustment')).toBe(1);
    expect(await count(w, 'sales')).toBe(salesBefore);
    const { data } = await w.db.from('counter_counts').select('counted, wasted, kept, difference').eq('organization_id', w.orgId).eq('recipe_id', w.recipes.brioche).order('created_at');
    expect((data as Record<string, number>[]).map((r) => [Number(r.counted), Number(r.wasted), Number(r.kept), Number(r.difference)])).toEqual([[7, 0, 7, -31], [7, 2, 5, 0]]);
  });

  it('scarto sopra saldo: non si scarta più di quanto risulta a banco, né dal canale né dal sito', async () => {
    const out = await w.chat.say('butto 9 brioche');
    expect(body(out)).toMatch(/a banco ne risultano 5, meno dei 9 da scartare/);
    expect(noConfirm(out)).toBe(true);
    const refused = await failure(() => w.site(() => inventory.recordFinishedGoodsWaste({ recipeId: w.recipes.brioche, quantity: '9', reason: 'Invenduto', requestKey: randomUUID() })));
    expect(refused).toMatch(/A banco risultano 5 pz/);
    expect(await banco(w, w.recipes.brioche)).toBe(5);
    expect(await fgMoves(w, w.recipes.brioche, 'waste')).toBe(1);
    // Entro il saldo passa, e la stessa chiave non scarica due volte.
    const key = randomUUID();
    await w.site(() => inventory.recordFinishedGoodsWaste({ recipeId: w.recipes.brioche, quantity: '1', reason: 'Danneggiato', requestKey: key }));
    await w.site(() => inventory.recordFinishedGoodsWaste({ recipeId: w.recipes.brioche, quantity: '1', reason: 'Danneggiato', requestKey: key }));
    expect(await banco(w, w.recipes.brioche)).toBe(4);
    expect(await fgMoves(w, w.recipes.brioche, 'waste')).toBe(2);
  });

  it('chiusura riuscita in parte: le righe salvate restano, quelle rifiutate si riprendono con la stessa chiave', async () => {
    const brioche = { key: randomUUID(), recipeId: w.recipes.brioche, counted: 4, waste: 1, expectedBalance: 4 };
    const cornetti = { key: randomUUID(), recipeId: w.recipes.cornetti, counted: 10, waste: 10, expectedBalance: 99 }; // saldo visto sbagliato
    // Gli esiti si abbinano per CHIAVE, come fanno sito e chat: il database lavora le righe in ordine di
    // ricetta (per non incrociare i lock), non nell'ordine d'invio. Questa prova prima li leggeva per
    // posizione e dipendeva dagli id casuali delle ricette.
    const byKey = (list: Awaited<ReturnType<typeof inventory.closeCounter>>) => new Map(list.map((o) => [o.key, o]));
    const outcomes = byKey(await w.site(() => inventory.closeCounter({ lines: [brioche, cornetti] })));
    expect(outcomes.size).toBe(2);
    expect(outcomes.get(brioche.key)?.status).toBe('recorded');
    expect(outcomes.get(cornetti.key)?.status).toBe('failed');
    expect(outcomes.get(brioche.key)).toMatchObject({ counted: 4, wasted: 1, kept: 3, difference: 0 });
    expect(outcomes.get(cornetti.key)?.message).toMatch(/è cambiato dal conteggio/);
    expect(await banco(w, w.recipes.brioche)).toBe(3);
    expect(await banco(w, w.recipes.cornetti)).toBe(12);
    // Si riprende SOLO la riga rifiutata, con il saldo riletto; quella riuscita, se reinviata, non si ripete.
    const retry = byKey(await w.site(() => inventory.closeCounter({ lines: [brioche, { ...cornetti, expectedBalance: 12 }] })));
    expect(retry.size).toBe(2);
    expect(retry.get(brioche.key)?.status).toBe('replayed');
    expect(retry.get(cornetti.key)?.status).toBe('recorded');
    expect(retry.get(cornetti.key)).toMatchObject({ counted: 10, wasted: 10, kept: 0, difference: -2 });
    expect(await banco(w, w.recipes.brioche)).toBe(3);
    expect(await banco(w, w.recipes.cornetti)).toBe(0);
    // Scarto maggiore del contato: rifiutato prima di arrivare al database.
    const over = await failure(() => w.site(() => inventory.closeCounter({ lines: [{ key: randomUUID(), recipeId: w.recipes.brioche, counted: 1, waste: 2, expectedBalance: 3 }] })));
    expect(over).not.toBe('');
    expect(await banco(w, w.recipes.brioche)).toBe(3);
  });

  it('un viewer legge la rimanenza ma non registra né conteggi né scarti', async () => {
    const read = await viewer.chat.say('quante brioche restano al banco?');
    expect(body(read)).toMatch(/Brioche/);
    for (const said of ['Sono rimaste 2 brioche', 'butto 1 brioche']) {
      const out = await viewer.chat.say(said);
      expect(noConfirm(out), said).toBe(true);
    }
    const refused = await failure(() => viewer.site(() => inventory.closeCounter({ lines: [{ key: randomUUID(), recipeId: w.recipes.brioche, counted: 2, waste: 0, expectedBalance: 3 }] })));
    expect(refused).not.toBe('');
    expect(await banco(w, w.recipes.brioche)).toBe(3);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe('collaudo 12 · lotti: scarto e reso coerenti fra registro e lotti, quantità senza lotto visibile, scaduti non usati in silenzio', () => {
  let w: World;
  let lotA: string;
  let lotB: string;
  const lot = async (id: string) => {
    const { data, error } = await w.db.from('ingredient_batches').select('quantity_remaining').eq('id', id).single();
    if (error) throw new Error(error.message);
    return Number((data as { quantity_remaining: number }).quantity_remaining);
  };
  const coverage = async (ingredientId: string) => (await w.site(() => inventory.getLotCoverage([ingredientId])))[0];

  beforeAll(async () => {
    w = await createWorld('r4l');
    // Burro: 12 kg nel registro, di cui 4 kg nel lotto A (scade fra 5 giorni) e 3 kg nel lotto B (fra 20). 5 kg senza lotto.
    lotA = await w.site(() => inventory.recordBatch({ ingredientProductId: w.ingredients.burro, lotNumber: 'BUR-A', expiryDate: inDays(5), quantity: '4', unit: 'kg' }));
    lotB = await w.site(() => inventory.recordBatch({ ingredientProductId: w.ingredients.burro, lotNumber: 'BUR-B', expiryDate: inDays(20), quantity: '3', unit: 'kg' }));
  });

  it('la quantità senza lotto si vede: registro 12, lotti 7, senza lotto 5', async () => {
    expect(await coverage(w.ingredients.burro)).toMatchObject({ ledgerQuantity: 12, lotsQuantity: 7, unattributedQuantity: 5, lotsExcessQuantity: 0, openLots: 2, expiredQuantity: 0 });
  });

  it('reso di lotto: con più lotti aperti va indicato quale; registro e lotto scendono insieme, una volta sola', async () => {
    const guess = await failure(() => w.site(() => inventory.recordStockExit({ ingredientProductId: w.ingredients.burro, kind: 'return_to_supplier', quantity: 2, unit: 'kg', requestKey: randomUUID() })));
    expect(guess).toMatch(/lott/i);
    expect(await stockOf(w, w.ingredients.burro)).toBe(12);
    // Più del residuo del lotto indicato: rifiutato, niente scarico parziale.
    const tooMuch = await failure(() => w.site(() => inventory.recordStockExit({ ingredientProductId: w.ingredients.burro, kind: 'return_to_supplier', quantity: 5, unit: 'kg', batchId: lotB, requestKey: randomUUID() })));
    expect(tooMuch).toMatch(/lotto/i);
    expect(await lot(lotB)).toBe(3);
    expect(await stockOf(w, w.ingredients.burro)).toBe(12);

    const key = randomUUID();
    const exit = await w.site(() => inventory.recordStockExit({ ingredientProductId: w.ingredients.burro, kind: 'return_to_supplier', quantity: 2000, unit: 'g', batchId: lotB, notes: 'Reso: confezione rotta', requestKey: key }));
    expect(exit).toMatchObject({ qtyBefore: 12, qtyAfter: 10, untrackedQuantity: 0, replayed: false });
    expect(exit.lots).toHaveLength(1);
    expect(exit.lots[0]).toMatchObject({ batchId: lotB, lotNumber: 'BUR-B' });
    expect(await lot(lotB)).toBe(1);
    expect(await lot(lotA)).toBe(4);
    expect(await stockOf(w, w.ingredients.burro)).toBe(10);
    // Reinvio con la stessa chiave: stesso esito, nessun secondo reso.
    const again = await w.site(() => inventory.recordStockExit({ ingredientProductId: w.ingredients.burro, kind: 'return_to_supplier', quantity: 2000, unit: 'g', batchId: lotB, notes: 'Reso: confezione rotta', requestKey: key }));
    expect(again.replayed).toBe(true);
    expect(again.movementId).toBe(exit.movementId);
    expect(await lot(lotB)).toBe(1);
    expect(await stockOf(w, w.ingredients.burro)).toBe(10);
    // Tracciabilità: il movimento di reso è legato al lotto, e il tipo è quello giusto.
    const { data } = await w.db.from('inventory_movement_lots').select('ingredient_batch_id, quantity, unit').eq('inventory_movement_id', exit.movementId);
    expect((data as { ingredient_batch_id: string; quantity: number }[]).map((r) => [r.ingredient_batch_id, Number(r.quantity)])).toEqual([[lotB, 2]]);
    const { data: mv } = await w.db.from('inventory_movements').select('movement_type, quantity_delta').eq('id', exit.movementId).single();
    expect(mv).toMatchObject({ movement_type: 'return_to_supplier' });
    expect(Number((mv as { quantity_delta: number }).quantity_delta)).toBe(-2);
    expect(await coverage(w.ingredients.burro)).toMatchObject({ ledgerQuantity: 10, lotsQuantity: 5, unattributedQuantity: 5 });
  });

  it('scarto dal canale: esce dal lotto che scade prima, e la ricevuta dice da dove', async () => {
    const out = await w.chat.say('Butta 1 kg di burro scaduto');
    expect(body(out)).toMatch(/Scarto di Burro/);
    const done = await w.chat.tap(verbId(out, 'confirm'));
    expect(body(done)).toMatch(/Burro: scarto di 1 kg salvato/);
    expect(body(done)).toMatch(/dal lotto BUR-A/);
    expect(body(done)).toMatch(/Adesso in magazzino: 9 kg/);
    expect(body(await w.chat.tap(verbId(out, 'confirm')))).toMatch(/Già fatto/);
    expect(await lot(lotA)).toBe(3);
    expect(await stockOf(w, w.ingredients.burro)).toBe(9);
    expect(await coverage(w.ingredients.burro)).toMatchObject({ ledgerQuantity: 9, lotsQuantity: 4, unattributedQuantity: 5 });
  });

  it('scarto oltre i lotti: la parte senza lotto è dichiarata, non attribuita a un lotto a caso', async () => {
    // Restano 3 kg in A e 1 kg in B (4 kg nei lotti) e 5 kg senza lotto: uno scarto di 6 kg svuota i lotti e ne lascia 2 senza attribuzione.
    const exit = await w.site(() => inventory.recordStockExit({ ingredientProductId: w.ingredients.burro, kind: 'waste', quantity: 6, unit: 'kg', requestKey: randomUUID() }));
    expect(exit.lots.map((l) => [l.lotNumber, l.quantity])).toEqual([['BUR-A', 3], ['BUR-B', 1]]);
    expect(exit.untrackedQuantity).toBe(2);
    expect(await lot(lotA)).toBe(0);
    expect(await lot(lotB)).toBe(0);
    expect(await stockOf(w, w.ingredients.burro)).toBe(3);
    expect(await coverage(w.ingredients.burro)).toMatchObject({ ledgerQuantity: 3, lotsQuantity: 0, unattributedQuantity: 3, openLots: 0 });
    // Sopra il saldo di registro non si scarta.
    const over = await failure(() => w.site(() => inventory.recordStockExit({ ingredientProductId: w.ingredients.burro, kind: 'waste', quantity: 4, unit: 'kg', requestKey: randomUUID() })));
    expect(over).not.toBe('');
    expect(await stockOf(w, w.ingredients.burro)).toBe(3);
  });

  it('un lotto scaduto non viene usato in silenzio dalla produzione: resta dov\'è e l\'esito lo dice', async () => {
    // Farina: un lotto scaduto ieri con 10 kg e uno valido con 30 kg.
    const expired = await w.site(() => inventory.recordBatch({ ingredientProductId: w.ingredients.farina, lotNumber: 'FAR-OLD', expiryDate: inDays(10), quantity: '10', unit: 'kg' }));
    const valid = await w.site(() => inventory.recordBatch({ ingredientProductId: w.ingredients.farina, lotNumber: 'FAR-NEW', expiryDate: inDays(60), quantity: '30', unit: 'kg' }));
    const aged = await w.db.from('ingredient_batches').update({ expiry_date: inDays(-1) }).eq('id', expired);
    if (aged.error) throw new Error(aged.error.message);
    expect(await coverage(w.ingredients.farina)).toMatchObject({ expiredQuantity: 10 });
    const out = await w.chat.say('Ho sfornato 40 brioche');
    const done = await w.chat.tap(verbId(out, 'confirm'));
    expect(body(done)).toMatch(/1 lotto scaduto non usato/);
    expect(await lot(expired)).toBe(10);
    expect(await lot(valid)).toBe(28);
  });
});
