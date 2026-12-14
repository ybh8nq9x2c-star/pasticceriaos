// Telegram come banco di prova: gli stessi ingressi (testo, vocale, foto, pulsanti)
// entrano nello STESSO motore di WhatsApp. Qui il client Telegram è finto; motore,
// interprete, registro, servizi di dominio, RPC e trigger dei divieti sono veri.
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { telegramUpdateSchema, type TelegramButton, type TelegramClient } from '@/modules/agent-capture/telegram';
import * as documents from '@/modules/documents/service';
import * as goodsReceipts from '@/modules/goods-receipts/service';
import * as inventory from '@/modules/inventory/service';
import * as ordering from '@/modules/ordering/service';
import { startLink } from '../link';
import { acquiredNotice } from '../render';
import { siteLink } from '../site-link';
import { tgSummary } from './telegram-chat';
import { confirmFromSite, listMyProposals } from '../site';
import type { TelegramBenchConfig } from '../telegram';
import { BENCH_START, BENCH_UNLINKED, handleTelegramUpdate } from '../telegram-updates';
import { body, buttonsOf, count, createWorld, linkTelegramChat, png, stockOf, verbId, type MimoScript, type World } from './world';

const CHAT = 700_000_000 + Math.floor(Math.random() * 90_000_000);
const STRANGER = CHAT + 1;
const TOKEN = '700000001:sintetico-collaudo';

interface Sent { chatId: number; text: string; buttons: TelegramButton[] }
/** Il banco non dichiara più chat né pasticceria: `chatId` è solo la chat da cui QUESTO test scrive. */
interface TestBench extends TelegramBenchConfig { chatId: number }

/** Una chat Telegram finta: manda aggiornamenti al banco di prova e raccoglie le risposte. */
class TelegramChat {
  readonly sent: Sent[] = [];
  readonly answered: string[] = [];
  private updateId = Math.floor(Math.random() * 1e9);
  constructor(private readonly world: World, readonly config: TestBench) {}

  private plain = (html: string) => html.replace(/<\/?[bi]>/gu, '').replace(/&lt;/gu, '<').replace(/&gt;/gu, '>').replace(/&amp;/gu, '&');
  readonly client: TelegramClient = {
    send: async (chatId, text) => { this.sent.push({ chatId, text, buttons: [] }); return true; },
    sendHtml: async (chatId, html, rows) => { this.sent.push({ chatId, text: this.plain(html), buttons: (rows ?? []).flat() }); return true; },
    answer: async (id) => { this.answered.push(id); return true; },
    download: async (id) => this.world.chat.media.get(id)?.bytes ?? null,
  };

  async deliver(update: Record<string, unknown>): Promise<Sent[]> {
    const from = this.sent.length;
    const parsed = telegramUpdateSchema.parse(update);
    await handleTelegramUpdate(this.config, parsed, { client: this.client, mimo: this.world.chat.deps().mimo, ratePerMinute: 100_000 });
    return this.sent.slice(from);
  }
  message(part: Record<string, unknown>, chatId = this.config.chatId, type = 'private') {
    return { update_id: ++this.updateId, message: { chat: { id: chatId, type }, ...part } };
  }
  say(text: string, chatId?: number) { return this.deliver(this.message({ text }, chatId)); }
  tapUpdate(data: string, chatId = this.config.chatId) {
    return { update_id: ++this.updateId, callback_query: { id: `cb-${this.updateId}`, message: { chat: { id: chatId, type: 'private' } }, data } };
  }
  tap(data: string, chatId?: number) { return this.deliver(this.tapUpdate(data, chatId)); }
  voice(script: MimoScript) {
    const media = this.world.chat.voiceMessage(script).media!;
    return this.deliver(this.message({ voice: { file_id: media.id, duration: 4, file_size: 64 } }));
  }
  photo(script: MimoScript, caption: string | null = null) {
    const media = this.world.chat.photoMessage(script, null, png(Math.floor(Math.random() * 1e6))).media!;
    return this.deliver(this.message({ photo: [{ file_id: media.id, width: 960, height: 1280, file_size: 900 }], ...(caption ? { caption } : {}) }));
  }
}

const text = (messages: Sent[]) => messages.map((m) => m.text).join('\n---\n');
const lastButtons = (messages: Sent[]) => {
  const found = [...messages].reverse().find((m) => m.buttons.length > 0);
  if (!found) throw new Error(`Nessun pulsante in: ${text(messages)}`);
  return found.buttons;
};
const verb = (messages: Sent[], v: 'confirm' | 'fix' | 'cancel') => {
  const b = lastButtons(messages).find((x) => x.callback_data.endsWith(`:${v}`));
  if (!b) throw new Error(`Nessun pulsante «${v}» in: ${text(messages)}`);
  return b.callback_data;
};
const hasConfirm = (messages: Sent[]) => messages.some((m) => m.buttons.some((b) => b.callback_data.endsWith(':confirm')));

const todayIso = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome' }).format(new Date());
const PHRASE = 'Del burro ne aspettavo dieci chili, ne sono arrivati otto';

let w: World;
let tg: TelegramChat;

async function sentOrder(world: World, quantity: string): Promise<string> {
  return world.site(async () => {
    const order = await ordering.createOrder({ supplierId: world.suppliers.bianchi, orderDate: todayIso(), lineItems: [{ ingredientProductId: world.ingredients.burro, quantity, unitSnapshot: 'kg', unitPriceSnapshot: '8.5' }] });
    await ordering.changeOrderStatus(order.id, { status: 'sent' });
    return order.id;
  });
}
async function line(world: World, orderId: string) {
  const { data, error } = await world.db.from('order_line_items').select('quantity_ordered, quantity_received, purchase_orders!inner(status)').eq('purchase_order_id', orderId).single();
  if (error) throw new Error(error.message);
  const row = data as unknown as { quantity_ordered: number; quantity_received: number | null; purchase_orders: { status: string } };
  return { ordered: Number(row.quantity_ordered), received: Number(row.quantity_received ?? 0), status: row.purchase_orders.status };
}
const movements = () => count(w, 'inventory_movements');
/** Le scritture preparate e non ancora confermate (o le scelte che le precedono), lette dal registro del canale. */
async function openDrafts(): Promise<{ ingredientProductId?: string; receivedQty?: number }[]> {
  const { data, error } = await w.db.from('whatsapp_proposals').select('payload, pending').eq('organization_id', w.orgId).eq('status', 'open');
  if (error) throw new Error(error.message);
  type Draft = { payload: { ingredientProductId?: string; receivedQty?: number } };
  return (data ?? []).flatMap((row) => {
    const stored = row.payload as { draft?: Draft | null } | null;
    const options = ((row.pending as { options?: { draft?: Draft }[] } | null)?.options ?? []).map((o) => o.draft).filter((d): d is Draft => !!d);
    const drafts = stored?.draft ? [stored.draft] : options.slice(0, 1);
    return drafts.map((d) => d.payload);
  });
}
const closeOpen = async () => {
  const { error } = await w.db.from('whatsapp_proposals').update({ status: 'cancelled' }).eq('organization_id', w.orgId).eq('status', 'open');
  if (error) throw new Error(error.message);
};

beforeAll(async () => {
  w = await createWorld('tg', { link: false });
  await linkTelegramChat(w, CHAT);
  tg = new TelegramChat(w, { token: TOKEN, chatId: CHAT, apiUrl: 'http://127.0.0.1:1' });
});

describe('prima prova: «Del burro ne aspettavo dieci chili, ne sono arrivati otto»', () => {
  let orderId: string;
  let confirm: string;

  it('ordine identificabile → riepilogo con 8 kg arrivati e 2 kg ancora attesi, nessun carico prima del tap', async () => {
    orderId = await sentOrder(w, '10');
    const before = (await stockOf(w, w.ingredients.burro))!;
    const out = await tg.say(PHRASE);
    expect(text(out)).toMatch(/Arrivo di Burro/);
    expect(text(out)).toMatch(/Ordine a Bianchi Latticini/);
    expect(text(out)).toMatch(/Ordinati: 10 kg · già arrivati: 0 kg/);
    expect(text(out)).toMatch(/Arrivati adesso: 8 kg/);
    // La data dell'ordine si legge in italiano: «di oggi», mai «del oggi».
    expect(text(out)).toContain('Ordine a Bianchi Latticini di oggi, ');
    expect(text(out)).toMatch(/Restano attesi: 2 kg/);
    expect(lastButtons(out).map((b) => b.text)).toEqual(['Registra 8 kg', 'Correggi', 'Annulla']);
    expect(out.every((m) => m.chatId === CHAT)).toBe(true);
    expect(await stockOf(w, w.ingredients.burro)).toBe(before);
    expect(w.chat.mimoCalls).toBe(0);
    confirm = verb(out, 'confirm');
  });

  it('un «ok» scritto non conferma: serve il pulsante', async () => {
    const before = (await stockOf(w, w.ingredients.burro))!;
    expect(text(await tg.say('ok'))).toMatch(/tocca il pulsante «Registra 8 kg»/);
    expect(await stockOf(w, w.ingredients.burro)).toBe(before);
  });

  it('tap → carico di 8 kg visibile nei servizi del sito; secondo tap e riconsegna non lo duplicano', async () => {
    const before = (await stockOf(w, w.ingredients.burro))!;
    const tapUpdate = tg.tapUpdate(confirm);
    const done = await tg.deliver(tapUpdate);
    expect(text(done)).toMatch(/Burro: 8 kg caricati a magazzino/);
    expect(text(done)).toMatch(/arrivati 8 kg di 10 kg · restano attesi 2 kg/);
    expect(tg.answered).toHaveLength(1);
    expect(await stockOf(w, w.ingredients.burro)).toBe(before + 8);
    expect(await line(w, orderId)).toMatchObject({ ordered: 10, received: 8 });
    // Ciò che mostra il sito: l'ordine parziale e il ricevimento con 8 kg.
    const order = await w.site(() => ordering.getOrder(orderId));
    expect(order.status).toBe('partial');
    expect(order.lineItems[0]).toMatchObject({ quantity: 10, quantityReceived: 8 });
    const receipts = (await w.site(() => goodsReceipts.listReceipts())).filter((r) => r.purchaseOrderId === orderId);
    expect(receipts).toHaveLength(1);
    const moved = await movements();

    // Telegram riconsegna lo stesso aggiornamento: nessuna seconda elaborazione, nessuna risposta.
    expect(await tg.deliver(tapUpdate)).toHaveLength(0);
    // Secondo tap sullo stesso pulsante: la ricevuta originale, nessun nuovo carico.
    const again = await tg.tap(confirm);
    expect(text(again)).toMatch(/Già fatto, non lo ripeto/);
    expect(text(again)).toMatch(/Burro: 8 kg caricati a magazzino/);
    expect(await stockOf(w, w.ingredients.burro)).toBe(before + 8);
    expect(await movements()).toBe(moved);
    expect(await line(w, orderId)).toMatchObject({ received: 8 });
  });

  it('testo con refusi: «sono arivati gli altri 2 kili di buro» → solo il residuo, dichiarando cosa ha letto', async () => {
    const before = (await stockOf(w, w.ingredients.burro))!;
    const out = await tg.say('sono arivati gli altri 2 kili di buro');
    expect(text(out)).toMatch(/Arrivati adesso: 2 kg/);
    expect(text(out)).toMatch(/Con questo arrivo la riga è completa/);
    expect(text(out)).toMatch(/Ho letto «arivati» come «arrivati»/);
    expect(text(out)).toMatch(/«buro» come «burro»/);
    expect(lastButtons(out)[0].text).toBe('Registra 2 kg');
    await tg.tap(verb(out, 'confirm'));
    expect(await stockOf(w, w.ingredients.burro)).toBe(before + 2);
    expect(await line(w, orderId)).toMatchObject({ ordered: 10, received: 10, status: 'received' });
  });

  it('i refusi non toccano le cifre: «arivati 8 kg di buro» resta 8, e senza ordine aperto lo dice', async () => {
    const before = await stockOf(w, w.ingredients.burro);
    const moved = await movements();
    const out = await tg.say('arivati 8 kg di buro');
    expect(text(out)).toMatch(/Non trovo un ordine aperto che aspetti Burro/);
    expect(hasConfirm(out)).toBe(false);
    const picked = await tg.tap(lastButtons(out)[0].callback_data);
    // Il primo carico da 8 kg sull'ordine resta riconoscibile anche dopo il saldo dei 2 kg.
    expect(text(picked)).toContain('Arrivo senza ordine · Burro');
    expect(text(picked)).toContain('Arrivati: 8 kg');
    expect(text(picked)).toMatch(/Possibile doppione.*carico su ordine/);
    expect(lastButtons(picked)[0].text).toBe('È un’altra consegna');
    await tg.tap(verb(picked, 'cancel'));
    expect(await stockOf(w, w.ingredients.burro)).toBe(before);
    expect(await movements()).toBe(moved);
  });
});

describe('la stessa frase dettata e fotografata', () => {
  it('vocale: una sola lettura MiMo, stesso riepilogo del testo digitato', async () => {
    const orderId = await sentOrder(w, '10');
    const calls = w.chat.mimoCalls;
    const typed = await tg.say(PHRASE);
    await tg.tap(verb(typed, 'cancel'));
    const spoken = await tg.voice({ text: PHRASE });
    expect(w.chat.mimoCalls).toBe(calls + 1);
    // Il riscontro dell'acquisizione (ADR 017) arriva prima della lettura; poi la risposta vera.
    expect(spoken[0].text).toBe(acquiredNotice('audio'));
    expect(spoken[1].text).toBe(`🎙️ «${PHRASE}»`);
    expect(tgSummary(spoken).at(-1)?.text).toBe(tgSummary(typed).at(-1)?.text);
    expect(lastButtons(spoken).map((b) => b.text)).toEqual(lastButtons(typed).map((b) => b.text));
    await tg.tap(verb(spoken, 'confirm'));
    expect(await line(w, orderId)).toMatchObject({ ordered: 10, received: 8 });
  });

  it('vocale con un tratto non udibile sulla quantità: non la indovina, la chiede', async () => {
    const out = await tg.voice({ text: 'Del burro ne sono arrivati [inaudibile] chili', issues: [{ where: 'quantità arrivata', kind: 'inaudibile' }] });
    expect(hasConfirm(out)).toBe(false);
    expect(text(out)).toMatch(/quant/i);
    await w.db.from('whatsapp_proposals').update({ status: 'cancelled' }).eq('organization_id', w.orgId).eq('status', 'open');
  });
});

describe('DDT fotografato con una quantità illeggibile', () => {
  const ddt = [
    'BIANCHI LATTICINI - Ingrosso alimentare', 'Via Roma 1, 10100 Torino - P.IVA 01234567890', '', 'DOCUMENTO DI TRASPORTO (DDT)',
    'Numero: DDT-2026-0812    Data: 01/12/2026', 'Destinatario: Pasticceria Sintetica', '',
    'RIGA  DESCRIZIONE                  QTA      PREZZO    TOTALE',
    '1     Burro lotto BU26-1201        10 kg    8,50      85,00',
    '2     Latte intero                 [illeggibile] l      1,10      [illeggibile]', '',
  ].join('\n');

  it('tiene la riga leggibile, chiede SOLO la quantità che non si legge, non carica nulla', async () => {
    const calls = w.chat.mimoCalls;
    const moved = await movements();
    const out = await tg.photo({ text: ddt, issues: [{ where: 'riga 2, quantità', kind: 'illeggibile' }, { where: 'riga 2, totale', kind: 'illeggibile' }] }, 'archivia');
    expect(w.chat.mimoCalls).toBe(calls + 1);
    expect(text(out)).toMatch(/Riga 2 «Latte intero»: la quantità non si legge/);
    expect(text(out)).toMatch(/L'altra riga la tengo com'è/);
    expect(text(out)).not.toMatch(/Latte intero: \d/);
    expect(hasConfirm(out)).toBe(false);
    expect(await movements()).toBe(moved);
    expect(await w.site(() => documents.listDocuments())).toHaveLength(0);

    // Una risposta senza unità non basta; la quantità scritta dal titolare sì.
    const answered = await tg.say('4 l');
    expect(w.chat.mimoCalls).toBe(calls + 1);
    expect(lastButtons(answered)[0].text).toBe('Archivia DDT');
    expect(text(answered)).toMatch(/• Burro: 10 kg/);
    expect(text(answered)).toMatch(/• Latte intero: 4 l/);
    expect(text(answered)).toMatch(/Nessun movimento di magazzino/);
    const done = await tg.tap(verb(answered, 'confirm'));
    expect(text(done)).toMatch(/DDT-2026-0812 di Bianchi Latticini archiviato: 2 righe, file allegato/);
    expect(await movements()).toBe(moved);
    const [doc] = await w.site(() => documents.listDocuments());
    expect(doc).toMatchObject({ documentNumber: 'DDT-2026-0812', documentStatus: 'archived' });
    // Secondo tap: nessun secondo documento.
    expect(text(await tg.tap(verb(answered, 'confirm')))).toMatch(/Già fatto/);
    expect(await w.site(() => documents.listDocuments())).toHaveLength(1);
  });
});

describe('dal collaudo sul telefono (2026-12-02): la lettura vera e «Archivia» scritto dopo la foto', () => {
  // Così ha risposto davvero mimo-v2.6-flash: tabella con «|», trattino prima del lotto, segnaposto «[celeratura]».
  const real = (number: string, milk = '[celeratura] l') => [
    'BIANCHI LATTICINI', 'Ingrosso alimentari · Via del Caseificio 12, 10100 Torino', 'P.IVA 00000000000 · ordini@bianchi-latticini.example.test', '',
    'DOCUMENTO DI TRASPORTO', `Numero: ${number}`, 'Data: 02/12/2026', '', 'DESTINATARIO', 'Pasticceria di prova Telegram', 'Torino', '',
    'RIGA | DESCRIZIONE | QUANTITÀ | PREZZO | TOTALE',
    '1 | Burro — lotto BU26-1202 | 10 kg | 8,50 | 85,00',
    `2 | Latte intero | ${milk} | 1,10 | ${milk.startsWith('[') ? '[celeratura]' : '4,40'}`,
    '', 'Causale: vendita · Porto: franco · Colli: 2', 'Firma del conducente', 'G. Bianchi',
  ].join('\n');
  const until = async (ok: () => boolean) => { for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 25)); expect(ok()).toBe(true); };

  it('«Archivia» scritto mentre la foto è ancora in lettura vale come didascalia: chiede solo la quantità del latte, poi archivia', async () => {
    const calls = w.chat.mimoCalls;
    const moved = await movements();
    const docs = (await w.site(() => documents.listDocuments())).length;
    let release!: () => void;
    w.chat.mimoGate = new Promise<void>((resolve) => { release = resolve; });
    const from = tg.sent.length;
    const reading = tg.photo({ text: real('DDT-2026-1202'), issues: [{ where: 'riga 2, colonna QUANTITÀ: cifra coperta da censura', kind: 'illeggibile' }] });
    await until(() => w.chat.mimoCalls === calls + 1);
    const during = await tg.say('Archivia');
    expect(text(during)).toMatch(/Sto ancora leggendo la foto che mi hai mandato: appena ho finito tengo conto di «Archivia»/);
    release();
    await reading;
    w.chat.mimoGate = null;

    const after = tg.sent.slice(from);
    expect(text(after)).toMatch(/Riga 2 «Latte intero»: la quantità non si legge/);
    expect(text(after)).not.toMatch(/0 righe|Cosa ne faccio|Cosa vuoi fare/);
    expect(hasConfirm(after)).toBe(false);

    const answered = await tg.say('4 l');
    expect(text(answered)).toMatch(/• Burro: 10 kg/);
    expect(text(answered)).toMatch(/• Latte intero: 4 l/);
    expect(lastButtons(answered)[0].text).toBe('Archivia DDT');
    const done = await tg.tap(verb(answered, 'confirm'));
    expect(text(done)).toMatch(/DDT-2026-1202 di Bianchi Latticini archiviato: 2 righe/);
    expect(await movements()).toBe(moved);
    expect(await w.site(() => documents.listDocuments())).toHaveLength(docs + 1);
    expect(w.chat.mimoCalls).toBe(calls + 1);
  });

  it('foto senza didascalia → «Cosa vuoi fare?»; «Archivia» scritto sceglie l\'opzione ma non conferma la scrittura', async () => {
    const docs = (await w.site(() => documents.listDocuments())).length;
    const asked = await tg.photo({ text: real('DDT-2026-1203', '4 l') });
    // Riepilogo dai campi estratti (fornitore dell'anagrafica, data del documento), poi la scelta.
    expect(text(asked)).toMatch(/Ho riconosciuto il DDT n\. DDT-2026-1203 di Bianchi Latticini, del 02\/12\/2026\. Ci sono 2 righe da verificare\.\nCosa vuoi fare\?/);
    expect(lastButtons(asked).map((b) => b.text)).toEqual(['Merce arrivata', 'Archivia DDT', 'Confronta ordine']);

    // Due opzioni nominate insieme: nessuna scelta.
    expect(hasConfirm(await tg.say('archivia e confronta'))).toBe(false);

    const chosen = await tg.say('Archivia');
    expect(text(chosen)).toMatch(/• Latte intero: 4 l/);
    expect(lastButtons(chosen)[0].text).toBe('Archivia DDT');
    expect(await w.site(() => documents.listDocuments())).toHaveLength(docs);
    // Il vecchio pulsante della scelta non vale più: la proposta è una sola.
    expect(text(await tg.tap(lastButtons(asked)[0].callback_data))).not.toMatch(/archiviato/);
    expect(text(await tg.say('ok'))).toMatch(/tocca il pulsante «Archivia DDT»/);
    expect(await w.site(() => documents.listDocuments())).toHaveLength(docs);
    expect(text(await tg.tap(verb(chosen, 'confirm')))).toMatch(/DDT-2026-1203 di Bianchi Latticini archiviato/);
    expect(await w.site(() => documents.listDocuments())).toHaveLength(docs + 1);
  });

  it('appunto a mano che non è un documento: la risposta successiva vale per QUEL foglio, senza guida generica', async () => {
    const calls = w.chat.mimoCalls;
    const moved = await movements();
    const out = await tg.photo({ text: 'FARINA 2 KG\nBURRO 3 KG\nCIoccolato al LATTE 3KG', issues: [{ where: 'terza riga: scrittura irregolare', kind: 'illeggibile' }] });
    expect(text(out)).toMatch(/Nella foto leggo: «FARINA 2 KG/);
    expect(text(out)).toMatch(/Dimmi cos'è, ad esempio «piano di domani»/);
    expect(text(out)).not.toMatch(/«archivia»/);

    const reply = await tg.say('Archivia');
    expect(text(reply)).toMatch(/Con «Archivia» non riconosco ancora un'operazione su questo foglio/);
    expect(text(reply)).not.toMatch(/Non ho capito. Prova così/);
    // Una domanda per conto suo si serve da sola.
    expect(text(await tg.say('quanto burro mi resta?'))).toMatch(/Burro/);
    expect(w.chat.mimoCalls).toBe(calls + 1);
    expect(await movements()).toBe(moved);

    // «sono arrivati»: un arrivo per OGNI prodotto riconosciuto, ognuno con la sua quantità; il prodotto che il
    // gestionale non conosce viene dichiarato e NON diventa «Latte intero».
    const arrived = await tg.say('sono arrivati');
    expect(w.chat.mimoCalls).toBe(calls + 1);
    const drafts = await openDrafts();
    expect(drafts.filter((d) => d.ingredientProductId === w.ingredients.farina).map((d) => d.receivedQty)).toEqual([2]);
    // Il burro va oltre il residuo dell'ordine aperto (2 kg attesi, 3 sul foglio): nessuna bozza destinata al rifiuto
    // (P0046), residuo ed eccedenza e la domanda della quantità sullo stesso ordine.
    expect(drafts.filter((d) => d.ingredientProductId === w.ingredients.burro)).toEqual([]);
    expect(text(arrived)).toMatch(/Burro · Ricevuti 3 kg, 1 kg oltre il residuo dell'ordine\./);
    expect(text(arrived)).toMatch(/Quanto registro su quest'ordine\? Al massimo 2 kg\./);
    expect(drafts.filter((d) => d.ingredientProductId === w.ingredients.latte)).toEqual([]);
    expect(text(arrived)).toMatch(/Non trovo «cioccolato al latte 3 kg» tra i prodotti del gestionale: non l'ho incluso\. «Latte intero» è un altro prodotto/);
    expect(text(arrived)).not.toMatch(/Quanto Latte intero|Arrivo di Latte/);
    expect(await movements()).toBe(moved);
    await closeOpen();
  });

  it('da solo, «2 kg di farina e 3 kg di cioccolato al latte» scritto: la farina si chiede, il cioccolato si dichiara', async () => {
    const out = await tg.say('da ordinare: 2 kg di farina e 3 kg di cioccolato al latte');
    expect(text(out)).toMatch(/Farina 00: 2 kg/);
    expect(text(out)).not.toMatch(/Latte intero: /);
    expect(text(out)).toMatch(/Non trovo «3 kg di cioccolato al latte» tra i prodotti del gestionale: non l'ho incluso/);
    await closeOpen();
  });

  it('quantità illeggibile con l\'unità leggibile: basta il numero; un numero dentro un\'altra frase non è la risposta', async () => {
    const docs = (await w.site(() => documents.listDocuments())).length;
    const asked = await tg.photo({ text: real('DDT-2026-1204'), issues: [{ where: 'riga 2, quantità', kind: 'illeggibile' }] }, 'archivia');
    expect(text(asked)).toMatch(/Riga 2 «Latte intero»: la quantità non si legge, l'unità sì \(l\)\. Scrivimi solo il numero, ad esempio «5»\./);
    // «2 cartoni» non si converte in litri.
    expect(hasConfirm(await tg.say('2 cartoni'))).toBe(false);
    const answered = await tg.say('4');
    expect(text(answered)).toMatch(/• Latte intero: 4 l/);
    expect(lastButtons(answered)[0].text).toBe('Archivia DDT');
    expect(await w.site(() => documents.listDocuments())).toHaveLength(docs);
    expect(text(await tg.tap(verb(answered, 'confirm')))).toMatch(/DDT-2026-1204 di Bianchi Latticini archiviato: 2 righe/);
    expect(await w.site(() => documents.listDocuments())).toHaveLength(docs + 1);
  });

  it('foto con un bordo del foglio tagliato: il titolare sceglie di usare ciò che si legge, poi conferma col pulsante', async () => {
    const calls = w.chat.mimoCalls;
    const docs = (await w.site(() => documents.listDocuments())).length;
    const cut = await tg.photo({ text: real('DDT-2026-1205', '4 l'), issues: [{ where: 'bordo destro del foglio', kind: 'fonte_tagliata' }] }, 'archivia');
    expect(text(cut)).toMatch(/La foto sembra tagliata\. Punto segnalato: bordo destro del foglio\./);
    // Ciò che è stato riconosciuto, dai campi estratti: non un pezzo di intestazione con i recapiti.
    expect(text(cut)).toMatch(/Ho riconosciuto il DDT n\. DDT-2026-1205 di Bianchi Latticini, del 02\/12\/2026\. Ci sono 2 righe da verificare\./);
    expect(text(cut)).not.toMatch(/Nella foto leggo|P\.IVA|example\.test/);
    expect(lastButtons(cut).map((b) => b.text)).toEqual(['Usa ciò che leggo', 'Rimando la foto']);
    expect(hasConfirm(cut)).toBe(false);
    const used = await tg.tap(lastButtons(cut)[0].callback_data);
    expect(w.chat.mimoCalls).toBe(calls + 1);
    expect(text(used)).toMatch(/La lettura segnalava un possibile taglio/);
    expect(text(used)).toMatch(/Lettura parziale \(foto tagliata\)/);
    expect(text(used)).toMatch(/• Latte intero: 4 l/);
    expect(await w.site(() => documents.listDocuments())).toHaveLength(docs);
    expect(text(await tg.tap(verb(used, 'confirm')))).toMatch(/DDT-2026-1205 di Bianchi Latticini archiviato: 2 righe/);
    expect(await w.site(() => documents.listDocuments())).toHaveLength(docs + 1);
  });

  it('taglio segnalato sullo sfondo: nessuna domanda sul taglio, la proposta nasce subito e la lettura non è parziale', async () => {
    // Nuovo criterio (3 dicembre 2026): ciò che sta dietro al documento non può nascondere righe del documento.
    const calls = w.chat.mimoCalls;
    const docs = (await w.site(() => documents.listDocuments())).length;
    const out = await tg.photo({ text: real('DDT-2026-1206', '4 l'), issues: [{ where: 'sfondo: testo di una finestra dietro il documento', kind: 'fonte_tagliata' }] }, 'archivia');
    expect(w.chat.mimoCalls).toBe(calls + 1);
    expect(text(out)).not.toMatch(/sembra tagliata|Usa ciò che leggo|possibile taglio|Lettura parziale/);
    expect(text(out)).toMatch(/• Latte intero: 4 l/);
    expect(lastButtons(out)[0].text).toBe('Archivia DDT');
    expect(text(await tg.tap(verb(out, 'confirm')))).toMatch(/DDT-2026-1206 di Bianchi Latticini archiviato: 2 righe/);
    expect(await w.site(() => documents.listDocuments())).toHaveLength(docs + 1);
  });
});

describe('divieti: valgono identici', () => {
  it('nuovi fornitori e impostazioni restano vietati, zero righe nuove', async () => {
    const suppliers = await count(w, 'suppliers');
    const supplier = await tg.say('Aggiungi il fornitore Rossi Carni');
    expect(supplier[0].text.startsWith('Da questa chat non si possono aggiungere nuovi fornitori, neppure indirettamente.')).toBe(true);
    const settings = await tg.say('Imposta la soglia minima del burro a 5 kg');
    expect(settings[0].text.startsWith('Da questa chat non si possono modificare le impostazioni.')).toBe(true);
    expect(hasConfirm([...supplier, ...settings])).toBe(false);
    expect(await count(w, 'suppliers')).toBe(suppliers);
    expect(await count(w, 'whatsapp_proposals', (q) => q.eq('status', 'open'))).toBe(0);
  });

  it('foto di un DDT di un fornitore sconosciuto: nessun fornitore creato', async () => {
    const suppliers = await count(w, 'suppliers');
    const out = await tg.photo({ text: ['CASEIFICIO IGNOTO SRL', 'DOCUMENTO DI TRASPORTO (DDT)', 'Numero: DDT-9    Data: 01/12/2026', 'RIGA  DESCRIZIONE   QTA   PREZZO   TOTALE', '1     Burro        5 kg  8,50     42,50'].join('\n') }, 'archivia');
    expect(text(out)).toMatch(/non è tra i tuoi fornitori/);
    expect(text(out)).toMatch(/Da questa chat non si possono aggiungere nuovi fornitori/);
    expect(text(await tg.say('Caseificio Ignoto'))).toMatch(/non è tra i tuoi fornitori/);
    expect(await count(w, 'suppliers')).toBe(suppliers);
    await w.db.from('whatsapp_proposals').update({ status: 'cancelled' }).eq('organization_id', w.orgId).eq('status', 'open');
  });
});

describe('solo chat private collegate: ognuna opera sulla pasticceria del proprio collegamento', () => {
  it('un\'altra chat riceve un avviso solo, nessun dato e nessun evento', async () => {
    const events = await count(w, 'whatsapp_events');
    const first = await tg.say('quanto burro mi resta?', STRANGER);
    expect(first).toEqual([{ chatId: STRANGER, text: BENCH_UNLINKED, buttons: [] }]);
    expect(await tg.say('quanto burro mi resta?', STRANGER)).toHaveLength(0);
    expect(await count(w, 'whatsapp_events')).toBe(events);
  });

  it('un pulsante valido premuto da un\'altra chat non esegue nulla', async () => {
    const out = await tg.say('Ho contato 9 kg di zucchero');
    const before = (await stockOf(w, w.ingredients.zucchero))!;
    expect(await tg.tap(verb(out, 'confirm'), STRANGER)).toHaveLength(0);
    expect(await stockOf(w, w.ingredients.zucchero)).toBe(before);
    await tg.tap(verb(out, 'cancel'));
  });

  it('gruppi: ignorati', async () => {
    expect(await tg.deliver(tg.message({ text: 'quanto burro mi resta?' }, -1001234, 'supergroup'))).toHaveLength(0);
  });

  it('nessuna pasticceria «del banco»: la stessa chat risponde con i dati del proprio collegamento, un\'altra chat con i suoi', async () => {
    // Prima del 095 la pasticceria era dichiarata nell'ambiente. Ora la decide il collegamento di chi scrive.
    const second = await createWorld('tg2b', { link: false });
    const chatId = CHAT + 4;
    await linkTelegramChat(second, chatId);
    await second.site(() => inventory.adjustStockToCount({ ingredientProductId: second.ingredients.burro, countedQuantity: '3.7', unit: 'kg' }));
    const other = new TelegramChat(second, { ...tg.config, chatId });
    const mine = (await stockOf(w, w.ingredients.burro))!;
    expect(mine).not.toBe(3.7);
    const [a, b] = await Promise.all([tg.say('quanto burro mi resta?'), other.say('quanto burro mi resta?')]);
    expect(text(b)).toContain('3,7 kg');
    expect(text(a)).not.toContain('3,7 kg');
    expect(text(a)).toMatch(/Burro: .* kg/);
    expect(a.every((m) => m.chatId === CHAT) && b.every((m) => m.chatId === chatId)).toBe(true);
  });

  it('un codice nato per WhatsApp non collega una chat Telegram: resta in attesa', async () => {
    const second = await createWorld('tg2', { link: false, stock: false });
    const { code } = await second.site(() => startLink());
    const chatId = CHAT + 2;
    const unlinked = new TelegramChat(second, { token: TOKEN, chatId, apiUrl: 'http://127.0.0.1:1' });
    const out = text(await unlinked.say(`COLLEGA ${code.slice(0, 4)} ${code.slice(4)}`));
    expect(out).toMatch(/Codice non valido/);
    const { data } = await second.db.from('whatsapp_links').select('status, wa_user_id, channel').eq('organization_id', second.orgId);
    expect(data).toEqual([{ status: 'pending', wa_user_id: null, channel: 'whatsapp' }]);
    expect(text(await unlinked.say('quanto burro mi resta?'))).not.toMatch(/kg/);
  });

  it('con un codice generato per Telegram dalla propria sessione la chat si collega e opera con il proprio ruolo', async () => {
    const second = await createWorld('tg3', { link: false });
    const { code } = await second.site(() => startLink('telegram'));
    const chatId = CHAT + 5;
    const mine = new TelegramChat(second, { token: TOKEN, chatId, apiUrl: 'http://127.0.0.1:1' });
    expect(text(await mine.say(`COLLEGA ${code.slice(0, 4)} ${code.slice(4)}`))).toMatch(/Collegamento riuscito/);
    const { data } = await second.db.from('whatsapp_links').select('status, wa_user_id, channel, user_id').eq('organization_id', second.orgId);
    expect(data).toEqual([{ status: 'active', wa_user_id: `telegram:${chatId}`, channel: 'telegram', user_id: second.ownerId }]);
    expect(text(await mine.say('quanto burro mi resta?'))).toMatch(/kg/);
  });

  it('/start presenta il collaudo senza passare dal motore', async () => {
    const events = await count(w, 'whatsapp_events');
    expect(text(await tg.say('/start'))).toBe(BENCH_START);
    expect(await count(w, 'whatsapp_events')).toBe(events);
  });
});

describe('un solo interprete per i due canali', () => {
  it('la stessa frase produce lo stesso riepilogo e gli stessi pulsanti su WhatsApp e su Telegram', async () => {
    // Due pasticcerie nate uguali (stesso catalogo, stesse giacenze, stesso ordine aperto):
    // una collegata a WhatsApp, l'altra alla chat Telegram di prova.
    const wa = await createWorld('tgwa');
    const twin = await createWorld('tgtw', { link: false });
    const chatId = CHAT + 3;
    await linkTelegramChat(twin, chatId);
    const tg = new TelegramChat(twin, { token: TOKEN, chatId, apiUrl: 'http://127.0.0.1:1' });
    await sentOrder(wa, '10');
    await sentOrder(twin, '10');
    for (const phrase of [PHRASE, 'Del buro ne aspetavo dieci chili, ne sono arivati otto', 'domani 40 brioche e 2 infornte di corneti vuoti', 'quanto buro mi resta']) {
      const viaWhatsapp = await wa.chat.say(phrase);
      const viaTelegram = await tg.say(phrase);
      // WhatsApp segna titolo e note con * e _ a inizio e fine riga; Telegram con grassetto e corsivo.
      const unmarked = (t: string) => t.split('\n').map((l) => l.replace(/^\*(.+)\*$/u, '$1').replace(/^_(.+)_$/u, '$1')).join('\n');
      // Solo Telegram include il link alla propria proposta. L'id e la revisione devono
      // coincidere con il pulsante di conferma della stessa risposta.
      expect(viaTelegram.map((m) => m.text)).toEqual(viaWhatsapp.map((m, i) => {
        const tap = viaTelegram[i]?.buttons.find((b) => b.callback_data.endsWith(':confirm'));
        const [, id, revision] = tap?.callback_data.split(':') ?? [];
        const link = tap && !viaTelegram[i].buttons.some((b) => b.callback_data.endsWith(':open'))
          ? siteLink(`/activity?coda=oggi&proposta=${id}&revisione=${revision}`) : null;
        return unmarked(m.body) + (link ? `\nApri lo stesso riepilogo nell’app · ${link}` : '');
      }));
      const waButtons = viaWhatsapp.some((m) => m.type === 'buttons') ? buttonsOf(viaWhatsapp).buttons.map((b) => b.title) : [];
      const tgButtons = viaTelegram.some((m) => m.buttons.length > 0) ? lastButtons(viaTelegram).map((b) => b.text) : [];
      expect(tgButtons).toEqual(waButtons);
      if (waButtons.length > 0) { await wa.chat.tap(verbId(viaWhatsapp, 'cancel')); await tg.tap(verb(viaTelegram, 'cancel')); }
    }
    expect(body(await wa.chat.say('ok'))).toMatch(/Non c'è nessuna proposta/);
  });
});

describe('invii esterni ai fornitori: simulati', () => {
  const received: { idempotency: string | undefined; body: { type: string; order: { supplierName: string; supplierEmail: string; lines: { name: string; quantity: number; unit: string }[] } } }[] = [];
  let sink: http.Server;
  const previous = process.env.ORDER_DISPATCH_WEBHOOK_URL;

  beforeAll(async () => {
    sink = http.createServer((req, res) => {
      let data = '';
      req.on('data', (c) => { data += c; });
      req.on('end', () => {
        received.push({ idempotency: req.headers['idempotency-key'] as string | undefined, body: JSON.parse(data) });
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{"ok":true}');
      });
    });
    await new Promise<void>((resolve) => sink.listen(0, '127.0.0.1', () => resolve()));
    process.env.ORDER_DISPATCH_WEBHOOK_URL = `http://127.0.0.1:${(sink.address() as AddressInfo).port}/ordini`;
  });
  afterAll(async () => {
    if (previous === undefined) delete process.env.ORDER_DISPATCH_WEBHOOK_URL; else process.env.ORDER_DISPATCH_WEBHOOK_URL = previous;
    await new Promise<void>((resolve) => sink.close(() => resolve()));
  });

  it('«Invia l\'ordine a Molino Verdi»: un solo invio, verso il ricevitore locale, anche con doppio tap', async () => {
    const draft = await tg.say('Prepara l\'ordine per Molino Verdi, 25 kg di farina');
    expect(text(draft)).toMatch(/Bozza d'ordine a Molino Verdi/);
    await tg.tap(verb(draft, 'confirm'));
    expect(received).toHaveLength(0);
    const out = await tg.say('Invia l\'ordine a Molino Verdi');
    expect(lastButtons(out)[0].text).toBe('Invia ordine');
    expect(received).toHaveLength(0);
    const confirm = verb(out, 'confirm');
    await tg.tap(confirm);
    expect(received).toHaveLength(1);
    expect(received[0].body.type).toBe('purchase_order.sent');
    expect(received[0].body.order.supplierName).toBe('Molino Verdi');
    expect(received[0].body.order.supplierEmail).toMatch(/@example\.test$/);
    expect(received[0].body.order.lines).toMatchObject([{ name: 'Farina 00', quantity: 25, unit: 'kg' }]);
    expect(received[0].idempotency).toBeTruthy();
    expect(text(await tg.tap(confirm))).toMatch(/Già fatto/);
    expect(received).toHaveLength(1);
  });
});

// Reduction System · R1 — chiusura della fase: un flusso operativo completo passa da
// Telegram (banco di prova, stesso motore) al dominio e al sito, con concorrenza e
// risposta persa. Modalità provata: banco operativo su database locale isolato.
describe('R1 · da Telegram al dominio e al sito: conteggio di magazzino', () => {
  afterEach(() => { vi.restoreAllMocks(); });
  const adjustments = () => count(w, 'inventory_movements', (q) => q.eq('ingredient_product_id', w.ingredients.zucchero).eq('movement_type', 'manual_adjustment'));
  const setZucchero = (qty: string) => w.site(() => inventory.adjustStockToCount({ ingredientProductId: w.ingredients.zucchero, countedQuantity: qty, unit: 'kg' }))
    .catch((e: Error) => { if (!/già allineato/.test(e.message)) throw e; });

  it('proposta da Telegram visibile sul sito nello stesso stato; confermata dal sito, il pulsante di Telegram è consumato', async () => {
    await closeOpen();
    await setZucchero('20');
    const before = await adjustments();
    const out = await tg.say('ho contato 18 kg di zucchero');
    expect(text(out)).toMatch(/Conteggio di Zucchero/);
    const listed = await w.site(() => listMyProposals());
    expect(listed).toHaveLength(1);
    for (const line of listed[0].lines) expect(text(out)).toContain(line);
    expect((await w.site(() => confirmFromSite(listed[0].id, listed[0].revision))).outcome).toBe('applied');
    expect(await stockOf(w, w.ingredients.zucchero)).toBe(18);
    expect(text(await tg.tap(verb(out, 'confirm')))).toMatch(/Già fatto, non lo ripeto/);
    expect(await adjustments()).toBe(before + 1);
  });

  it('un collega conta dal sito dopo il riepilogo: il tap su Telegram non applica il valore vecchio e mostra il riepilogo aggiornato', async () => {
    const out = await tg.say('ho contato 15 kg di zucchero');
    await setZucchero('17');
    const before = await adjustments();
    const tapped = await tg.tap(verb(out, 'confirm'));
    expect(text(tapped)).toMatch(/qualcosa è cambiato nel gestionale/);
    expect(text(tapped)).toMatch(/17/);
    expect(await stockOf(w, w.ingredients.zucchero)).toBe(17);
    expect(await adjustments()).toBe(before);
    // Il vecchio pulsante non vale più; quello nuovo applica una volta.
    expect(text(await tg.tap(verb(out, 'confirm')))).toMatch(/superato/);
    expect(text(await tg.tap(verb(tapped, 'confirm')))).toMatch(/conteggio salvato/);
    expect(await stockOf(w, w.ingredients.zucchero)).toBe(15);
    expect(await adjustments()).toBe(before + 1);
  });

  it('risposta persa dopo la scrittura: il messaggio successivo su Telegram verifica l\'esito, un solo movimento', async () => {
    const before = await adjustments();
    const out = await tg.say('ho contato 14 kg di zucchero');
    const real = inventory.adjustStockToCount;
    vi.spyOn(inventory, 'adjustStockToCount').mockImplementationOnce(async (input) => { await real(input); throw new Error('connessione chiusa'); });
    expect(text(await tg.tap(verb(out, 'confirm')))).toMatch(/Non ho ancora la conferma dell'esito/);
    expect(await adjustments()).toBe(before + 1);
    const next = await tg.say('quanto zucchero abbiamo?');
    expect(text(next)).toMatch(/è registrata, una volta sola/);
    expect(text(next)).toMatch(/14\s?kg/);
    expect(await adjustments()).toBe(before + 1);
    expect(await stockOf(w, w.ingredients.zucchero)).toBe(14);
    expect(text(await tg.tap(verb(out, 'confirm')))).toMatch(/Già fatto, non lo ripeto/);
    expect(await adjustments()).toBe(before + 1);
  });
});
