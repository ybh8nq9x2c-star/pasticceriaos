// R5 · Coda per cause, letture mancanti e GIORNATA COMPLETA per ruolo (ADR 015,
// collaudo 19). Servizi e database veri, dati sintetici, stack locale.
//
//  A. Le tre letture nuove (`costs.recipe_change`, `purchases.spend`, `queue.causes`)
//     dicono gli stessi numeri del sito e non aprono mai una proposta.
//  B. La coda «Da confermare» raggruppa per causa: 30 righe di scontrino ferme per
//     lo stesso prodotto sono UNA voce, e UN collegamento (dal sito) le chiude tutte.
//  C. Giornata completa: ogni attività del campione fissato prima dell'implementazione
//     viene svolta in chat dalla persona del suo ruolo. Per ognuna si contano messaggi
//     scritti, tocchi, media e chiamate al modello; il risultato (SIMULATO, non una
//     misura sul campo) è scritto in reports/reduction-system/day-simulation.json.
//  D. Cambio turno e rete intermittente: nessun dato ricopiato per riprendere.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import * as catalog from '@/modules/catalog/service';
import * as documents from '@/modules/documents/service';
import * as goodsReceipts from '@/modules/goods-receipts/service';
import * as inventory from '@/modules/inventory/service';
import * as ordering from '@/modules/ordering/service';
import { ingestPosEvent } from '@/modules/pos/ingest';
import type { IncomingSale } from '@/modules/pos/adapter';
import * as pos from '@/modules/pos/service';
import * as customers from '@/modules/customers/service';
import * as production from '@/modules/production/service';
import { costTrend } from '@/modules/reporting/cost-trend';
import * as reporting from '@/modules/reporting/service';
import type { SalesDb } from '@/modules/sales/repository';
import * as sales from '@/modules/sales/service';
import { readDecisionQueue } from '@/modules/activity/queue-service';
import type { OutMessage } from '../meta';
import { ACTIONS } from '../registry';
import { activateTestPos, addMember, body, buttonsOf, connectSupplierOrg, count, createWorld, stockOf, titleId, verbId, type Chat, type Member, type World } from './world';

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome' }).format(new Date());
const dmy = (iso: string) => iso.split('-').reverse().join('/');
const openProposals = (w: World) => count(w, 'whatsapp_proposals', (q) => q.eq('status', 'open'));
const closeOpenProposals = (w: World) => w.db.from('whatsapp_proposals').update({ status: 'cancelled' }).eq('organization_id', w.orgId).eq('status', 'open');

/** Preparazione dell'ambiente di prova (solo stack locale): retrodata gli eventi di prezzo dell'organizzazione sintetica. */
function backdatePriceEvents(orgId: string, days: number): void {
  if (!/^[0-9a-f-]{36}$/u.test(orgId)) throw new Error('organizzazione non valida');
  const container = process.env.BAKERYOS_E2E_DB_CONTAINER ?? 'supabase_db_bakeryos-e2e';
  execFileSync('docker', ['exec', container, 'psql', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-qAt', '-c',
    `update public.ingredient_price_events set recorded_at = recorded_at - interval '${days} days' where organization_id = '${orgId}'`]);
}

// ─────────────────────────────────────────────────────────────────────────────
describe('A · letture nuove: stessi numeri del sito, nessuna proposta', () => {
  let w: World;
  let viewer: Member;
  beforeAll(async () => {
    w = await createWorld('r5a');
    viewer = await addMember(w, 'viewer');
  });

  it('costo della ricetta senza storico: dice il costo di oggi e perché non confronta', async () => {
    const out = body(await w.chat.say('perché il costo della brioche è cambiato?'));
    // 1 kg farina (0,90) + 0,5 kg burro (8,50) = 5,15 su 20 porzioni.
    expect(out).toMatch(/Brioche: oggi il costo ingredienti è €0,26 a porzione\./);
    expect(out).toMatch(/Non posso confrontarlo con 30 giorni fa: allora mancava il prezzo registrato/);
    expect(await openProposals(w)).toBe(0);
  });

  it('prezzo del burro cambiato dopo 40 giorni: aumento, motivo e fonte come nel sito', async () => {
    backdatePriceEvents(w.orgId, 40);
    await w.site(() => catalog.recordIngredientPrice({ ingredientProductId: w.ingredients.burro, unitPrice: 10.2, unit: 'kg', source: 'manual' }));
    const calls = w.chat.mimoCalls;
    const out = body(await w.chat.say('perché il costo della brioche è cambiato?'));
    expect(out).toMatch(/Brioche: il costo ingredienti per porzione è aumentato di €0,04, da €0,26 a €0,30\./);
    expect(out).toMatch(/• Burro: da €8,50\/kg a €10,20\/kg, prezzo registrato il /);
    expect(out).toMatch(/Inserito a mano/);
    expect(out).toMatch(/È un calcolo: la ricetta di oggi ai prezzi di allora/);
    expect(out).not.toMatch(/Farina/);
    expect(w.chat.mimoCalls).toBe(calls);
    expect(await openProposals(w)).toBe(0);

    // Stesso confronto che mostra il sito (Oggi → Costi): stessi servizi, stessa funzione.
    const site = await w.site(async () => {
      const [recipe, lines] = await Promise.all([catalog.getRecipe(w.recipes.brioche), reporting.getRecipeCostBreakdown(w.recipes.brioche)]);
      const events = await catalog.getPriceTimeline(lines.map((l) => l.ingredientProductId));
      return costTrend({ basePortions: recipe.basePortions, lines, events, since: new Date(Date.now() - 30 * 86_400_000).toISOString() });
    });
    expect(site).toMatchObject({ kind: 'comparable', direction: 'up' });
    if (site.kind === 'comparable') {
      expect(site.previousPerPortion).toBeCloseTo(0.2575, 6);
      expect(site.currentPerPortion).toBeCloseTo(0.3, 6);
      expect(site.changes.map((c) => c.ingredientName)).toEqual(['Burro']);
    }
  });

  it('la ricetta che non usa il burro resta invariata; il viewer legge, non scrive', async () => {
    const out = body(await viewer.chat.say('il costo della crostata è cambiato?'));
    expect(out).toMatch(/Crostata: costo ingredienti per porzione invariato, €0,08\./);
    expect(await openProposals(w)).toBe(0);
  });

  it('ricetta con un prezzo mancante: nessun numero inventato, dice che cosa manca', async () => {
    await w.site(async () => {
      const vaniglia = await catalog.createIngredient({ name: 'Vaniglia in bacche', unit: 'pz', supplierId: null, unitPrice: '' });
      await catalog.createRecipe({ name: 'Crema pasticcera', basePortions: 10, ingredients: [
        { ingredientProductId: w.ingredients.latte, quantity: '1', unit: 'l', sortOrder: 0 },
        { ingredientProductId: vaniglia.id, quantity: '1', unit: 'pz', sortOrder: 1 },
      ] });
    });
    const out = body(await w.chat.say('quanto costa una porzione di crema pasticcera?'));
    expect(out).toMatch(/Crema pasticcera: il costo non è completo/);
    expect(out).toMatch(/Manca un prezzo utilizzabile per: Vaniglia in bacche\./);
    expect(out).not.toMatch(/€\d/);
  });

  it('spesa del periodo: prima nessun ordine ricevuto, poi lo stesso totale di Analytics; i pagamenti non sono inventati', async () => {
    const empty = body(await w.chat.say('quanto abbiamo speso questo mese?'));
    expect(empty).toMatch(/Spesa per acquisti di questo mese:/);
    expect(empty).toMatch(/\(in corso\): nessun ordine ricevuto/);

    const orderId = await w.site(async () => {
      const order = await ordering.createOrder({
        supplierId: w.suppliers.bianchi, orderDate: today(),
        lineItems: [{ ingredientProductId: w.ingredients.burro, quantity: '10', unitSnapshot: 'kg', unitPriceSnapshot: '8.5' }],
      });
      await ordering.changeOrderStatus(order.id, { status: 'sent' });
      await goodsReceipts.receiveOrderInFull(order.id);
      return order.id;
    });
    expect(orderId).toBeTruthy();
    const site = await w.site(() => reporting.getMonthlySpend(1));
    expect(site).toHaveLength(1);
    expect(site[0]).toMatchObject({ ordersReceived: 1, totalSpend: 85 });

    const out = body(await viewer.chat.say('quanto abbiamo speso questo mese?'));
    expect(out).toMatch(/\(in corso\): €85,00 · 1 ordine ricevuto/);
    expect(out).toMatch(/non sono le fatture né i pagamenti/);
    const three = body(await w.chat.say('spesa degli ultimi 3 mesi'));
    expect(three).toMatch(/Spesa per acquisti, ultimi 3 mesi:/);
    expect(three.match(/nessun ordine ricevuto/g)).toHaveLength(2);
    expect(three).toMatch(/Totale del periodo: €85,00\./);
    expect(await openProposals(w)).toBe(0);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe('B · coda per cause: una causa, una voce, una correzione', () => {
  let w: World;
  let baker: Member;
  let other: World;
  const client = () => w.db as unknown as SalesDb;
  const receipt = (id: string): IncomingSale => ({
    provider: 'mipos', external_receipt_id: id, store_id: 'CASSA-1', sold_at: new Date().toISOString(), total_cents: 180, is_reversal: false,
    lines: [{ pos_item_id: 'PLU-MAR', pos_item_name: 'Maritozzo', quantity: 1, unit_price_cents: 180 }],
  });
  const kinds = async (who: Pick<World, 'site'> | Member = w) => (await who.site(() => readDecisionQueue())).groups.map((g) => g.kind);

  beforeAll(async () => {
    w = await createWorld('r5b');
    baker = await addMember(w, 'baker');
    other = await createWorld('r5x');
  });

  it('nessuna eccezione: lo dice, con fonte e orario', async () => {
    expect(await kinds()).toEqual([]);
    const out = body(await w.chat.say('cosa c\'è da decidere?'));
    expect(out).toMatch(/Nessuna eccezione aperta/);
    expect(out).toMatch(/Dati letti alle \d{2}:\d{2}/);
  });

  it('30 scontrini con lo stesso prodotto non collegato: UNA voce da 30, correzione solo dal sito', async () => {
    for (let i = 1; i <= 30; i++) {
      expect(await ingestPosEvent(w.orgId, receipt(`M${String(i).padStart(3, '0')}`), client())).toMatchObject({ status: 'created', unlinked: ['PLU-MAR'] });
    }
    const { groups, source } = await w.site(() => readDecisionQueue());
    expect(source.state).toBe('ok');
    const unmapped = groups.filter((g) => g.kind === 'pos_unmapped');
    expect(unmapped).toHaveLength(1);
    expect(unmapped[0]).toMatchObject({ count: 30, fix: { label: 'Collega il prodotto', resolvesAll: true }, channel: { where: 'site' } });
    expect(unmapped[0].fix.href).toBe('/sales/pos?highlight=PLU-MAR');

    const out = body(await baker.chat.say('cosa c\'è da decidere?'));
    expect(out).toMatch(/«Maritozzo» non è collegato a una ricetta: 30 righe di scontrino ferme/);
    expect(out).toMatch(/Una sola correzione sistema tutte le 30 occorrenze\./);
    expect(out).toMatch(/non si cambiano dalla chat/);
    // La chat non offre il collegamento: nessuna proposta, nessun pulsante.
    expect(await openProposals(w)).toBe(0);
    // Chiederlo in chat resta vietato, come ogni impostazione della cassa.
    expect(body(await w.chat.say('collega il pos'))).toMatch(/Da questa chat non si possono modificare le impostazioni/);
  });

  it('un solo collegamento dal sito chiude tutte e 30 le occorrenze: la voce sparisce dalla coda', async () => {
    await w.site(() => pos.upsertPosMapping({ source: 'pos:mipos', posItemId: 'PLU-MAR', posItemName: 'Maritozzo', recipeId: w.recipes.brioche, portionsPerUnit: 1 }));
    expect(await w.site(() => pos.relinkEventsForRef('pos:mipos', 'PLU-MAR'))).toMatchObject({ relinked: 30, failures: 0 });
    expect((await kinds()).filter((k) => k === 'pos_unmapped')).toEqual([]);
    expect(await count(w, 'sale_lines', (q) => q.eq('status', 'unlinked'))).toBe(0);
  });

  it('le 30 vendite hanno portato il banco sotto zero: la causa nuova è detta, con la frase per correggerla in chat', async () => {
    const { groups } = await w.site(() => readDecisionQueue());
    const negative = groups.find((g) => g.kind === 'counter_negative');
    expect(negative).toMatchObject({ count: 1, channel: { where: 'chat', say: 'Ho sfornato [quantità effettiva] brioche' } });
    expect(negative!.items[0].label).toBe('Brioche: -30 a banco');
    expect(negative!.fix.href).toBe(`/production?registra=1&recipe=${w.recipes.brioche}#registra`);

    // La correzione si fa in chat, con la frase suggerita: 2 infornate, 40 pezzi → restano ancora −… no: 40 − 30 = 10.
    const produced = await baker.chat.say('Ho sfornato 40 brioche');
    await baker.chat.tap(verbId(produced, 'confirm'));
    expect((await kinds()).includes('counter_negative')).toBe(false);
  });

  it('documenti con la stessa causa stanno in una voce; lotto scaduto con merce: causa a parte, correggibile in chat', async () => {
    const acquire = (number: string) => w.site(() => documents.acquireDocument({
      supplierId: w.suppliers.molino, purchaseOrderId: '', documentType: 'delivery_note', documentNumber: number, documentDate: today(), totalAmount: null,
      lines: [{ ingredientProductId: w.ingredients.farina, description: 'Farina 00', quantity: '5', unit: 'kg', unitPrice: null, source: 'operator' }],
    }));
    await acquire('DDT-R5-0001');
    await acquire('DDT-R5-0002');
    const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    await w.site(() => inventory.recordBatch({ ingredientProductId: w.ingredients.latte, lotNumber: 'LAT-SCAD', expiryDate: yesterday, quantity: '2', unit: 'l' }));

    const { groups } = await w.site(() => readDecisionQueue());
    const docs = groups.filter((g) => g.kind === 'document');
    expect(docs).toHaveLength(1);
    expect(docs[0]).toMatchObject({ count: 2, title: '2 documenti: non ancora confrontato con un ordine' });
    expect(docs[0].items.map((i) => i.label)).toEqual(expect.arrayContaining(['DDT n. DDT-R5-0001 · Molino Verdi', 'DDT n. DDT-R5-0002 · Molino Verdi']));
    const expired = groups.find((g) => g.kind === 'lots_expired');
    expect(expired).toMatchObject({ count: 1, channel: { where: 'chat', say: 'Butto 2 l di latte intero, scaduto' } });
    expect(expired!.items[0]).toEqual({ label: 'Latte intero: 2 l in lotti scaduti', href: `/inventory/scheda/materia/${w.ingredients.latte}?pannello=nuovo-movimento&tipo=waste#movimenti` });

    const chat = body(await baker.chat.say('cosa devo sistemare?'));
    expect(chat).toMatch(/Da decidere adesso: 3 cose, 2 cause\./);
    expect(chat).toMatch(/2 documenti: non ancora confrontato con un ordine/);
    expect(chat).toMatch(/Scrivi: «Butto 2 l di latte intero, scaduto»/);
  });

  it('la frase suggerita funziona così com\'è: lo scarto esce dal lotto scaduto e la causa si chiude', async () => {
    const out = await baker.chat.say('Butto 2 l di latte intero, scaduto');
    const done = body(await baker.chat.tap(verbId(out, 'confirm')));
    expect(done).toMatch(/dal lotto LAT-SCAD/);
    expect((await kinds()).includes('lots_expired')).toBe(false);
  });

  it('la coda è dell\'organizzazione: un\'altra pasticceria non vede nulla; il sito e la chat leggono gli stessi gruppi', async () => {
    expect(await kinds(other)).toEqual([]);
    expect(body(await other.chat.say('cosa c\'è da decidere?'))).toMatch(/Nessuna eccezione aperta/);
    expect(await kinds(baker)).toEqual(await kinds(w));
  });
});

// ─────────────────────────────────────────────────────────────────────────────
type Step =
  | { say: string }
  | { tap: 'confirm' | 'first' }
  | { tapTitle: string }
  | { photo: { text: string }; caption?: string };

interface Flow {
  id: string;
  who: 'owner' | 'admin' | 'receiving' | 'lab' | 'counter' | 'viewer';
  /** Preparazione che NON fa parte dell'attività (altre attività della giornata o dati dell'ambiente). */
  before?: () => Promise<unknown>;
  steps: () => Step[];
  /** Che cosa deve dire l'ultima risposta perché l'attività sia conclusa. */
  done: RegExp;
  /** Verifica dell'effetto sul gestionale, quando c'è. */
  effect?: () => Promise<void>;
  /** Se l'azione prosegue sul sito, la risposta in chat non conclude l'attività. */
  finishOnSite?: string;
}

interface Measured { id: string; persona: string; role: string; actionId: string | null; concludedInChat: boolean; typed: number; taps: number; media: number; modelCalls: number; reason?: string }

describe('C · giornata completa per ruolo: ogni attività del campione, in chat', () => {
  const sample = JSON.parse(readFileSync(join(process.cwd(), 'reports/reduction-system/activity-sample.json'), 'utf8')) as {
    activities: { id: string; persona: string; orgRole: string; activity: string; actionId: string | null; siteAtBase: string }[];
  };
  let w: World;
  let people: Record<Flow['who'], { chat: Chat }>;
  const results: Measured[] = [];
  const NUMBER = 'DDT-R5-0950';
  const INVOICE = 'FT-R5-1001';
  const ddtText = (number: string, rows: string[]) => [
    'MOLINO VERDI - Farine', 'Via Po 1, 10100 Torino - P.IVA 01234567890', '', 'DOCUMENTO DI TRASPORTO (DDT)',
    `Numero: ${number}    Data: ${dmy(today())}`, 'Destinatario: Pasticceria Sintetica', '',
    'RIGA  DESCRIZIONE                  QTA      PREZZO    TOTALE', ...rows,
  ].join('\n');
  const sentOrder = (supplier: keyof World['suppliers'], ingredient: keyof World['ingredients'], quantity: string, price: string) => w.site(async () => {
    const order = await ordering.createOrder({
      supplierId: w.suppliers[supplier], orderDate: today(),
      lineItems: [{ ingredientProductId: w.ingredients[ingredient], quantity, unitSnapshot: 'kg', unitPriceSnapshot: price }],
    });
    await ordering.changeOrderStatus(order.id, { status: 'sent' });
    return order.id;
  });

  beforeAll(async () => {
    w = await createWorld('r5c');
    const [admin, receiving, lab, counter] = await Promise.all([addMember(w, 'baker'), addMember(w, 'baker'), addMember(w, 'baker'), addMember(w, 'baker')]);
    const viewer = await addMember(w, 'viewer');
    people = { owner: w, admin, receiving, lab, counter, viewer };
    // Dati dell'ambiente che il campione ESCLUDE dal canale (configurazione, fornitore collegato): si preparano dal sito.
    await connectSupplierOrg(w, 'Caseificio Alpi', [{ name: 'Burro', unit: 'kg', unitPrice: '9.2' }, { name: 'Farina 00', unit: 'kg', unitPrice: '1.05' }]);
    const weekday = new Date(`${today()}T12:00:00Z`).getUTCDay();
    await w.site(() => production.saveWeekTemplate({ items: [0, 1, 2, 3, 4, 5, 6].filter((d) => d !== weekday).map((d) => ({ weekday: d, recipeId: w.recipes.cornetti, batchCount: 1 })) }));
    backdatePriceEvents(w.orgId, 40);
    await w.site(() => catalog.recordIngredientPrice({ ingredientProductId: w.ingredients.burro, unitPrice: 9, unit: 'kg', source: 'manual' }));
  }, 120_000);

  const FLOWS: Flow[] = [
    // ── laboratorio, mattina ────────────────────────────────────────────────
    { id: 'T02', who: 'owner', steps: () => [{ say: 'Oggi facciamo 2 infornate di brioche' }, { tap: 'confirm' }], done: /Piano/i },
    { id: 'T01', who: 'owner', steps: () => [{ say: 'Cosa facciamo oggi?' }], done: /Brioche/ },
    { id: 'T03', who: 'owner', steps: () => [{ say: 'Fabbisogno di oggi' }], done: /Farina 00|copre tutto/ },
    { id: 'T04', who: 'owner', steps: () => [{ say: 'applica la settimana tipo' }, { tap: 'confirm' }], done: /pian/i },
    { id: 'L01', who: 'lab', steps: () => [{ say: 'Cosa facciamo oggi?' }], done: /Brioche/ },
    { id: 'L02', who: 'lab', steps: () => [{ say: 'Ho appena sfornato 24 cornetti vuoti' }, { tap: 'confirm' }], done: /Produzione registrata/ },
    { id: 'L03', who: 'lab', steps: () => [{ say: 'Ho sfornato 92 brioche rispetto alle 100 previste' }, { tap: 'confirm' }], done: /Produzione registrata/,
      effect: async () => { expect(await count(w, 'finished_goods_movements', (q) => q.eq('recipe_id', w.recipes.brioche).eq('quantity_delta', 92))).toBe(1); } },
    { id: 'L05', who: 'lab', steps: () => [{ say: 'Quanto burro abbiamo?' }], done: /Burro: / },
    { id: 'L06', who: 'lab', steps: () => [{ say: 'Ho contato 19 kg di zucchero' }, { tap: 'confirm' }], done: /Zucchero/,
      effect: async () => { expect(await stockOf(w, w.ingredients.zucchero)).toBe(19); } },
    { id: 'L07', who: 'lab', steps: () => [{ say: 'Butto 1 kg di burro scaduto' }, { tap: 'confirm' }], done: /scarto di 1 kg salvato/ },
    // ── ordini e ricevimento ────────────────────────────────────────────────
    { id: 'T06', who: 'owner', steps: () => [{ say: 'Prepara l\'ordine per Bianchi, 10 kg di burro' }, { tap: 'confirm' }], done: /bozza/i },
    { id: 'T07', who: 'owner', steps: () => [{ say: 'Invia l\'ordine a Bianchi' }, { tap: 'confirm' }], done: /Bianchi Latticini/ },
    { id: 'T05', who: 'owner', steps: () => [{ say: 'A che punto sono gli ordini?' }], done: /Bianchi Latticini/ },
    { id: 'T08', who: 'owner', steps: () => [{ say: 'Ordina 2 kg di burro al Caseificio Alpi' }, { tap: 'confirm' }], done: /Caseificio Alpi/ },
    { id: 'T09', who: 'owner', before: async () => { await w.chat.tap(verbId(await w.chat.say('Prepara l\'ordine per Molino, 20 kg di farina'), 'confirm')); },
      steps: () => [{ say: 'Annulla l\'ordine di Molino' }, { tap: 'confirm' }], done: /annullato/ },
    { id: 'R01', who: 'receiving', before: async () => { await w.chat.tap(verbId(await w.chat.say('Apri il ricevimento dell\'ordine di Bianchi'), 'confirm')); },
      steps: () => [{ say: 'Ci sono ricevimenti aperti?' }], done: /Bianchi/ },
    { id: 'R02', who: 'receiving', steps: () => [{ say: 'Di burro ne aspettavo 10 kg, ne sono arrivati 8, gli altri venerdì' }, { tapTitle: 'Ordine esterno' }, { tap: 'confirm' }], done: /Burro/ },
    { id: 'R03', who: 'receiving', steps: () => [{ say: 'È arrivato tutto l\'ordine di Bianchi' }, { tap: 'confirm' }], done: /Burro/ },
    { id: 'R04', who: 'receiving', steps: () => [{ say: 'Sono arrivati 8 kg di mandorle' }, { tap: 'first' }, { tap: 'confirm' }], done: /Mandorle: 8 kg caricati a magazzino \(senza ordine\)/,
      effect: async () => { expect(await stockOf(w, w.ingredients.mandorle)).toBe(13); } },
    { id: 'R05', who: 'receiving', before: () => sentOrder('molino', 'farina', '25', '0.9'),
      steps: () => [{ photo: { text: ddtText('DDT-R5-0600', ['1     Farina 00                    25 kg    0,90      22,50']) }, caption: 'apri il ricevimento' }, { tap: 'confirm' }], done: /Ricevimento aperto/ },
    { id: 'R07', who: 'receiving', steps: () => [{ say: 'Cosa scade?' }], done: /scad|lott/i },
    // ── amministrazione ─────────────────────────────────────────────────────
    { id: 'A02', who: 'admin', steps: () => [{ photo: { text: ddtText('DDT-R5-0700', ['1     Zucchero                     3 kg     1,20      3,60']) }, caption: 'archivia' }, { tap: 'confirm' }], done: /archivi|salvat/i },
    { id: 'A01', who: 'admin', steps: () => [{ say: 'Ci sono documenti da controllare?' }], done: /DDT/ },
    { id: 'A03', who: 'admin',
      before: async () => {
        const orderId = await sentOrder('bianchi', 'mandorle', '10', '12');
        await w.site(() => documents.createDocument({
          supplierId: w.suppliers.bianchi, purchaseOrderId: orderId, documentType: 'delivery_note', documentNumber: NUMBER, documentDate: today(), totalAmount: null,
          lines: [{ ingredientProductId: w.ingredients.mandorle, description: 'Mandorle', quantity: '12', unit: 'kg', unitPrice: '12' }],
        }));
      },
      steps: () => [{ say: `Confronta il DDT ${NUMBER} con l'ordine` }, { tap: 'confirm' }], done: /differenz/ },
    { id: 'A04', who: 'admin', steps: () => [{ say: `L'anomalia del DDT ${NUMBER} è risolta` }, { tap: 'first' }, { tap: 'confirm' }], done: /anomalia segnata come risolta|Ne restano/ },
    { id: 'A05', who: 'admin',
      before: async () => {
        const orderId = await sentOrder('molino', 'zucchero', '2', '1.3456');
        await w.site(() => goodsReceipts.receiveOrderInFull(orderId));
        await w.site(() => documents.acquireDocument({
          supplierId: w.suppliers.molino, purchaseOrderId: orderId, documentType: 'invoice', documentNumber: INVOICE, documentDate: today(), totalAmount: null,
          lines: [{ ingredientProductId: w.ingredients.zucchero, description: 'Zucchero', quantity: '2', unit: 'kg', unitPrice: '1.3456', source: 'operator' }],
        }));
      },
      steps: () => [{ say: `Applica i prezzi della fattura ${INVOICE}` }, { tap: 'confirm' }], done: /un prezzo applicato su 1/,
      effect: async () => { expect(Number((await w.db.from('ingredient_products').select('unit_price').eq('id', w.ingredients.zucchero).single()).data!.unit_price)).toBe(1.3456); } },
    // ── banco ───────────────────────────────────────────────────────────────
    { id: 'B01', who: 'counter',
      before: () => w.site(() => sales.ingestSale('manual', { externalSaleId: `r5-${w.tag}-1`, source: 'manual', lines: [{ externalProductRef: 'Brioche', productName: 'Brioche', recipeId: w.recipes.brioche, quantity: 5 }] })),
      steps: () => [{ say: 'quante brioche restano al banco?' }], done: /Brioche/ },
    { id: 'B05', who: 'counter', steps: () => [{ say: 'Prenotazione per venerdì alle 10: 12 brioche' }, { say: 'Maria Bruni' }, { tap: 'confirm' }], done: /Maria Bruni|Prenotazione/ },
    { id: 'B04', who: 'counter', steps: () => [{ say: 'che prenotazioni ho venerdì?' }], done: /Maria Bruni/ },
    { id: 'B06', who: 'counter',
      before: async () => {
        await w.chat.tap(verbId(await w.chat.say('Conferma la prenotazione di Maria Bruni'), 'confirm'));
        await w.chat.tap(verbId(await w.chat.say('La prenotazione di Maria Bruni è pronta'), 'confirm'));
      },
      steps: () => [{ say: 'Maria Bruni ha ritirato' }], done: /conferma insieme la consegna e la vendita/,
      finishOnSite: 'Il ritiro non ha un prezzo concordato. Il banco lo completa sul sito prima della consegna.',
      effect: async () => { expect((await w.site(() => customers.listCustomerOrders(true))).find((o) => o.customerName === 'Maria Bruni')?.status).toBe('ready'); } },
    { id: 'B02', who: 'counter', steps: () => [{ say: 'Butto 3 brioche' }, { tap: 'confirm' }], done: /Brioche/ },
    { id: 'B07', who: 'counter', steps: () => [{ say: 'scontrini di oggi' }], done: /Scontrini di oggi/ },
    { id: 'B03', who: 'counter', steps: () => [{ say: 'Chiudo il banco: butto 4 brioche' }, { tap: 'confirm' }], done: /Chiusura del banco salvata/ },
    // ── fine giornata ───────────────────────────────────────────────────────
    { id: 'L04', who: 'lab', steps: () => [{ say: 'Completa il piano di oggi' }, { tap: 'confirm' }], done: /completato/ },
    { id: 'A06', who: 'admin', steps: () => [{ say: 'fammi vedere gli scontrini di oggi' }], done: /Scontrini di oggi/ },
    { id: 'A07', who: 'admin', steps: () => [{ say: 'quanto abbiamo speso questo mese?' }, { say: 'quanto abbiamo venduto questo mese?' }], done: /Vendite di/ },
    { id: 'T10', who: 'owner', steps: () => [{ say: 'riepilogo di oggi' }], done: /Riepilogo di oggi/ },
    { id: 'T11', who: 'owner', steps: () => [{ say: 'quanto abbiamo venduto oggi?' }], done: /Vendite di oggi/ },
    { id: 'T12', who: 'owner', steps: () => [{ say: 'cosa si vende di più negli ultimi 7 giorni?' }], done: /Brioche/ },
    { id: 'T13', who: 'owner', steps: () => [{ say: 'perché il costo della brioche è cambiato?' }], done: /Brioche: il costo ingredienti per porzione è aumentato/ },
    { id: 'T14', who: 'owner', steps: () => [{ say: 'cosa manca?' }], done: /sotto scorta|sotto soglia|Niente|Nessun/i },
    { id: 'T15', who: 'owner', steps: () => [{ photo: { text: 'Ricetta\nFrolla alle mandorle (10 porzioni)\n500 g farina 00\n250 g burro\n100 g mandorle' } }, { tap: 'confirm' }], done: /Frolla alle mandorle/ },
    { id: 'V01', who: 'viewer', steps: () => [{ say: 'Quanto burro abbiamo?' }], done: /Burro: / },
  ];

  it('il copione copre tutte le attività del campione che hanno un\'azione, una volta sola', () => {
    const withAction = sample.activities.filter((a) => a.actionId).map((a) => a.id).sort();
    expect(FLOWS.map((f) => f.id).sort()).toEqual(withAction);
    expect(sample.activities.filter((a) => !a.actionId).map((a) => a.id)).toEqual(['R06']);
  });

  for (const flow of FLOWS) {
    it(`${flow.id} · ${sample.activities.find((a) => a.id === flow.id)?.activity ?? ''}`, async () => {
      const activity = sample.activities.find((a) => a.id === flow.id)!;
      const role = flow.who === 'owner' ? 'owner' : flow.who === 'viewer' ? 'viewer' : 'baker';
      // La persona che svolge l'attività ha il ruolo dichiarato nel campione, e il registro glielo permette.
      expect(role).toBe(activity.orgRole);
      expect(ACTIONS.get(activity.actionId!)?.roles).toContain(role);
      if (flow.before) await flow.before();
      await closeOpenProposals(w);

      const chat = people[flow.who].chat;
      const calls = chat.mimoCalls;
      const m: Measured = { id: flow.id, persona: activity.persona, role, actionId: activity.actionId, concludedInChat: false, typed: 0, taps: 0, media: 0, modelCalls: 0 };
      let out: OutMessage[] = [];
      for (const step of flow.steps()) {
        if ('say' in step) { out = await chat.say(step.say); m.typed++; }
        else if ('photo' in step) { out = await chat.photo(step.photo, step.caption ?? null); m.media++; }
        else if ('tapTitle' in step) { out = await chat.tap(titleId(out, step.tapTitle)); m.taps++; }
        else if (step.tap === 'first') {
          // Una domanda con più risposte (quando c'è): si tocca la prima; se la proposta è già pronta non serve.
          const b = buttonsOf(out);
          if (!b.buttons.some((x) => x.id.endsWith(':confirm'))) { out = await chat.tap(b.buttons[0].id); m.taps++; }
        } else { out = await chat.tap(verbId(out, 'confirm')); m.taps++; }
      }
      m.modelCalls = chat.mimoCalls - calls;
      const said = body(out);
      expect(said, `${flow.id} · ultima risposta`).toMatch(flow.done);
      expect(said, flow.id).not.toMatch(/non ho la certezza|Non ho capito|Non posso/i);
      if (flow.effect) await flow.effect();
      // Anche un rinvio al sito deve lasciare la chat senza proposte aperte.
      expect(await openProposals(w), `${flow.id} · proposte aperte`).toBe(0);
      if (flow.finishOnSite) m.reason = flow.finishOnSite;
      else m.concludedInChat = true;
      results.push(m);
    });
  }

  it('misura SIMULATA della giornata: copertura per persona e gesti, scritta nel rapporto', () => {
    const done = new Map(results.map((r) => [r.id, r]));
    const rows: Measured[] = sample.activities.map((a) => done.get(a.id) ?? {
      id: a.id, persona: a.persona, role: a.orgRole, actionId: a.actionId, concludedInChat: false, typed: 0, taps: 0, media: 0, modelCalls: 0,
      reason: a.id === 'R06' ? 'lettore fisico dei colli collegato al sito: nessun gesto equivalente in chat' : 'non conclusa in questa corsa',
    });
    const byPersona: Record<string, { concluded: number; all: number; typed: number; taps: number; media: number; modelCalls: number }> = {};
    for (const r of rows) {
      const p = (byPersona[r.persona] ??= { concluded: 0, all: 0, typed: 0, taps: 0, media: 0, modelCalls: 0 });
      p.all++; if (r.concludedInChat) p.concluded++;
      p.typed += r.typed; p.taps += r.taps; p.media += r.media; p.modelCalls += r.modelCalls;
    }
    const concluded = rows.filter((r) => r.concludedInChat).length;
    const report = {
      kind: 'simulated',
      note: 'Risultato SIMULATO: una giornata sintetica svolta in chat da un collaudo d\'integrazione (servizi e database veri locali, trasporto simulato). Non è una misura sul campo: non contiene tempi, attese, errori di persone reali né richieste di assistenza.',
      producedBy: 'modules/whatsapp/__integration__/15-giornata-completa-r5.itest.ts',
      sample: 'reports/reduction-system/activity-sample.json',
      target: 0.9,
      total: { concluded, all: rows.length, ratio: Number((concluded / rows.length).toFixed(4)) },
      byPersona,
      activities: rows,
    };
    // Scritto solo quando la giornata è stata svolta per intero (non su una corsa parziale del file).
    if (results.length === FLOWS.length) writeFileSync(join(process.cwd(), 'reports/reduction-system/day-simulation.json'), `${JSON.stringify(report, null, 2)}\n`);

    expect(results).toHaveLength(FLOWS.length);
    expect(report.total).toEqual({ concluded: 42, all: 44, ratio: 0.9545 });
    expect(Object.fromEntries(Object.entries(byPersona).map(([k, v]) => [k, `${v.concluded}/${v.all}`]))).toEqual({
      titolare: '15/15', amministrazione: '7/7', ricevimento: '6/7', laboratorio: '7/7', banco: '6/7', consultazione: '1/1',
    });
    // Riduzione: nessuna attività chiede più di un gesto di conferma; il modello serve solo per i media.
    for (const r of rows.filter((x) => x.concludedInChat)) {
      // Prima della conferma si sceglie l’anomalia, il tipo di ordine o la merce senza ordine.
      expect(r.taps, `${r.id} · conferme`).toBeLessThanOrEqual(['A04', 'R02', 'R04'].includes(r.id) ? 2 : 1);
      expect(r.modelCalls, `${r.id} · chiamate al modello`).toBe(r.media);
    }
    expect(rows.filter((r) => r.typed + r.media > 1).map((r) => r.id).sort()).toEqual(['A07', 'B05']);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
describe('D · cambio turno e rete intermittente: si riprende senza ricopiare', () => {
  let w: World;
  let morning: Member;
  let evening: Member;
  beforeAll(async () => {
    w = await createWorld('r5d');
    [morning, evening] = await Promise.all([addMember(w, 'baker'), addMember(w, 'baker')]);
  });

  it('cambio turno: chi arriva dopo trova il lavoro del mattino e lo chiude con un solo messaggio', async () => {
    await morning.chat.tap(verbId(await morning.chat.say('Oggi facciamo 2 infornate di brioche'), 'confirm'));
    // Difetto chiuso dalla 093: «ho sfornato» si sommava al piano (2 → 3) e il completamento scaricava 3 infornate per 2 fatte.
    const produced = await morning.chat.say('Ho sfornato 20 brioche');
    expect(body(produced)).toMatch(/Il piano di oggi prevede 2 dosi di Brioche: questa la conto fra quelle, non in più\. Ne resterà 1 da fare\./);
    expect(body(await morning.chat.tap(verbId(produced, 'confirm')))).toMatch(/contata fra le 2 del piano: ne resta 1 da fare/);
    const plan = await w.site(() => production.getPlanForDate(today()));
    expect(plan?.items.find((i) => i.recipeId === w.recipes.brioche)).toMatchObject({ batchCount: 2, postedBatchCount: 1 });
    // Il turno della sera non riscrive il piano: lo legge e lo completa.
    expect(body(await evening.chat.say('Cosa facciamo oggi?'))).toMatch(/Brioche/);
    const farina = await stockOf(w, w.ingredients.farina);
    const out = await evening.chat.say('Completa il piano di oggi');
    expect(body(await evening.chat.tap(verbId(out, 'confirm')))).toMatch(/completato/);
    // Solo l'infornata che mancava: quella del mattino non viene scaricata di nuovo.
    expect(await stockOf(w, w.ingredients.farina)).toBeCloseTo((farina ?? 0) - 1, 5);
    // In tutto: 2 infornate fatte, 2 scaricate, 40 pezzi caricati a banco.
    expect(await count(w, 'finished_goods_movements', (q) => q.eq('recipe_id', w.recipes.brioche).eq('movement_type', 'production_output'))).toBe(2);
    // Un'infornata in più, a piano completato: si aggiunge e lo dice.
    const extra = await evening.chat.say('Ho sfornato 20 brioche');
    expect(body(extra)).toMatch(/previste dal piano di oggi sono già registrate: questa è in più/);
    expect(body(await evening.chat.tap(verbId(extra, 'confirm')))).toMatch(/in più rispetto al piano \(le 2 dosi previste erano già registrate\)/);
  });

  it('con la cassa POS «ha ritirato» include i passi intermedi solo dopo la conferma della prenotazione', async () => {
    await activateTestPos(w);
    const status = async (name: string) => (await w.site(() => customers.listCustomerOrders(true))).find((o) => o.customerName === name)?.status;
    await morning.chat.say('Prenotazione per venerdì alle 10: 12 brioche');
    await morning.chat.tap(verbId(await morning.chat.say('Lucia Neri'), 'confirm'));
    expect(await status('Lucia Neri')).toBe('pending');
    // Da confermare: il ritiro non salta la conferma, che è una decisione.
    const early = await evening.chat.say('Lucia Neri ha ritirato');
    expect(body(early)).toContain('non può passare direttamente da «Da confermare» a «Consegnato»');
    expect(early.every((m) => m.type === 'text')).toBe(true);
    await evening.chat.tap(verbId(await evening.chat.say('Conferma la prenotazione di Lucia Neri'), 'confirm'));
    expect(await status('Lucia Neri')).toBe('confirmed');
    // Confermata: un messaggio e una conferma, senza passare da «In produzione» e «Pronto» a mano.
    const out = await evening.chat.say('Lucia Neri ha ritirato');
    expect(body(out)).toMatch(/Stato: da «Confermato» a «Consegnato»\.\nSegno anche i passi in mezzo \(«In produzione», «Pronto»\): non devi farlo tu\./);
    expect(buttonsOf(out).buttons[0].title).toBe('Segna ritirata');
    expect(body(await evening.chat.tap(verbId(out, 'confirm')))).toMatch(/Prenotazione di Lucia Neri segnata come ritirata/);
    expect(await status('Lucia Neri')).toBe('delivered');
  });

  it('una proposta lasciata aperta dal mattino non si conferma dalla chat di un collega', async () => {
    const pending = await morning.chat.say('Ho contato 30 kg di farina');
    const id = verbId(pending, 'confirm');
    const stock = await stockOf(w, w.ingredients.farina);
    const refused = body(await evening.chat.tap(id));
    expect(refused).not.toMatch(/salvat/i);
    expect(await stockOf(w, w.ingredients.farina)).toBe(stock);
    // Chi l'ha aperta la ritrova e la conferma: il conteggio non va riscritto.
    expect(body(await morning.chat.tap(id))).toMatch(/Farina 00/);
    expect(await stockOf(w, w.ingredients.farina)).toBe(30);
  });

  it('rete intermittente: la risposta alla conferma si perde, il secondo tocco ritrova l\'esito e l\'effetto resta uno', async () => {
    const out = await evening.chat.say('Ho contato 18 kg di zucchero');
    const id = verbId(out, 'confirm');
    const before = await count(w, 'inventory_movements', (q) => q.eq('ingredient_product_id', w.ingredients.zucchero));
    evening.chat.dropReplies = true;
    await evening.chat.tap(id);
    evening.chat.dropReplies = false;
    expect(await stockOf(w, w.ingredients.zucchero)).toBe(18);
    const again = body(await evening.chat.tap(id));
    expect(again).toMatch(/Già fatto|una volta sola|Zucchero/);
    expect(await count(w, 'inventory_movements', (q) => q.eq('ingredient_product_id', w.ingredients.zucchero))).toBe(before + 1);
    // E il messaggio riscritto uguale non crea un secondo conteggio: non c'è differenza da registrare.
    const retyped = await evening.chat.say('Ho contato 18 kg di zucchero');
    if (retyped.some((m) => m.type === 'buttons')) await evening.chat.tap(verbId(retyped, 'confirm'));
    expect(await count(w, 'inventory_movements', (q) => q.eq('ingredient_product_id', w.ingredients.zucchero))).toBe(before + 1);
  });
});
