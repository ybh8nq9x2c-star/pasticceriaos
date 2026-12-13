// Telegram · una domanda su qualcosa di GIÀ FATTO resta una consultazione; «la farina, 30 kg, è in casa» chiede
// se è un conteggio o un arrivo. Motore, registro, servizi e RPC veri sullo stack Supabase locale, ingresso dal
// banco Telegram (`handleTelegramUpdate`), solo dati @example.test. Claude è ACCESO con un finto che conta le
// chiamate: tutto ciò che è qui passa dal percorso diretto, a zero chiamate.
//  · le otto domande del banco di misura (D06–D10, D12, D15, D16), con e senza «?»: nessuna proposta, nessuna
//    domanda di completamento, nessun movimento, nessun piano, ordine o ricevimento in più. «Le 40 brioche di domani
//    le ha messe qualcuno?» legge il piano e dice quante brioche ci sono DAVVERO (60, non le 40 della domanda);
//    «abbiamo poi contato le mandorle?» mostra i movimenti registrati delle mandorle;
//  · con una domanda di completamento aperta («Quanto Mandorle?») la domanda non ne è la risposta;
//  · i comandi corrispondenti aprono ancora la loro anteprima, ed esempi operativi nuovi restano a zero chiamate;
//  · «La farina, 30 kg, è in casa»: «hai contato 30 kg già presenti o sono appena arrivati?». «già presenti» porta
//    all'anteprima del conteggio (50 → 30), «sono appena arrivati» a quella dell'arrivo (+30): fino alla conferma
//    giacenza e movimenti restano fermi; alla conferma il conteggio IMPOSTA 30 e l'arrivo SOMMA 30.
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type Anthropic from '@anthropic-ai/sdk';
import { claudeDepsFromEnv, type ClaudeDeps } from '../claude';
import { TelegramTestChat, tgText, tgVerb, type TelegramSent } from './telegram-chat';
import * as ordering from '@/modules/ordering/service';
import { count, createWorld, linkTelegramChat, stockOf, type World } from './world';

const CHAT = 733_000_000 + Math.floor(Math.random() * 900_000);
/** Il testo intero di una risposta nel registro della prova: è la risposta OSSERVATA, non ricostruita dalle attese. */
const show = (said: string, replies: TelegramSent[]) => {
  const buttons = replies.flatMap((r) => r.buttons).map((b) => `[${b.text}]`).join(' ');
  console.info(`\n── dialogo ──\n> ${said}\n< ${tgText(replies)}${buttons ? `\n   ${buttons}` : ''}\n── fine ──`);
};

const show2 = (label: string, text: string) => { console.info(`\n── ${label} ──\n${text}\n── fine ──`); };

let w: World;
let tg: TelegramTestChat;
const calls: unknown[] = [];
const claude: ClaudeDeps = {
  ...claudeDepsFromEnv({} as NodeJS.ProcessEnv), phraseProvider: 'claude', phraseModel: 'claude-sonnet-5-5',
  create: async (request) => { calls.push(request); return { id: 'msg', type: 'message', role: 'assistant', model: 'claude-sonnet-5-5', stop_reason: 'end_turn', stop_sequence: null, content: [{ type: 'text', text: JSON.stringify({ tipo: 'non_pertinente', frase: '' }), citations: null }], usage: { input_tokens: 1, output_tokens: 1 } } as unknown as Anthropic.Message; },
};

const say = async (text: string) => { const replies = await tg.say(text); show(text, replies); return replies; };
const tap = async (label: string, data: string) => { const replies = await tg.tap(data); show(`[${label}]`, replies); return replies; };
const button = (replies: TelegramSent[], title: RegExp) => {
  const found = replies.flatMap((r) => r.buttons).find((b) => title.test(b.text));
  if (!found) throw new Error(`Nessun pulsante ${title} in: ${tgText(replies)}`);
  return found;
};

/** Tutto ciò che una scrittura, una proposta o una domanda aperta cambierebbe. */
async function state() {
  return {
    proposte: await count(w, 'whatsapp_proposals'),
    aperte: await count(w, 'whatsapp_proposals', (q) => q.eq('status', 'open')),
    movimenti: await count(w, 'inventory_movements'),
    banco: await count(w, 'finished_goods_movements'),
    piani: await count(w, 'production_plans'),
    ordini: await count(w, 'purchase_orders'),
    ricevimenti: await count(w, 'purchase_receipts'),
    farina: await stockOf(w, w.ingredients.farina),
    burro: await stockOf(w, w.ingredients.burro),
    mandorle: await stockOf(w, w.ingredients.mandorle),
  };
}

const QUESTIONS = [
  'Hanno già mandato l\'ordine a Molino',
  'Qualcuno ha già mandato l\'ordine a Bianchi',
  'Le 40 brioche di domani le ha messe qualcuno',
  'Abbiamo poi contato le mandorle',
  'Le 24 brioche di stamattina risultano sfornate',
  'È stata registrata la consegna di 8 kg di burro',
  'Ci sono già arrivati i 30 kg di farina',
  'L\'inventario delle mandorle a 8 kg è già stato fatto',
];

describe('Telegram · domande su ciò che è già stato fatto', () => {
  beforeAll(async () => {
    w = await createWorld('giafatto', { link: false });
    await linkTelegramChat(w, CHAT);
    tg = new TelegramTestChat(CHAT, w.chat);
    tg.claude = claude;
    // Un piano VERO per domani, con un numero diverso da quello della domanda.
    await tap('Conferma', tgVerb(await say('domani 60 brioche'), 'confirm'));
    expect(await count(w, 'production_plans')).toBe(1);
  });

  // Ogni prova parte senza proposte aperte, anche se la precedente è fallita a metà.
  afterEach(async () => { await w.db.from('whatsapp_proposals').update({ status: 'cancelled' }).eq('organization_id', w.orgId).eq('status', 'open'); });

  it.each(QUESTIONS)('«%s?»: una consultazione, nessuna proposta e nessun movimento', async (text) => {
    const before = await state();
    const replies = await say(`${text}?`);
    expect(replies.flatMap((r) => r.buttons)).toEqual([]);
    expect(tgText(replies)).not.toContain('Non ho capito');
    expect(await state()).toEqual(before);
    expect(before.aperte).toBe(0);
  });

  it.each(QUESTIONS)('«%s» senza punto interrogativo: lo stesso', async (text) => {
    const before = await state();
    const replies = await say(text);
    expect(replies.flatMap((r) => r.buttons)).toEqual([]);
    expect(await state()).toEqual(before);
  });

  it('il piano dice quante brioche ci sono davvero; le mandorle mostrano i movimenti registrati', async () => {
    const plan = tgText(await tg.say('Le 40 brioche di domani le ha messe qualcuno?'));
    expect(plan).toMatch(/^Piano di domani/u);
    expect(plan).toMatch(/Brioche · .*60 brioche/u);
    expect(plan).not.toContain('40');
    const almonds = tgText(await tg.say('Abbiamo poi contato le mandorle?'));
    expect(almonds).toContain('Mandorle');
    expect(almonds).toContain('Un conteggio salvato compare fra i movimenti come «rettifica manuale»');
    expect(almonds).toContain('Fonte: movimenti registrati in magazzino');
    const nothing = tgText(await tg.say('Le 24 brioche di stamattina risultano sfornate?'));
    expect(nothing).toBe('Oggi non risultano pezzi a banco per i prodotti richiesti.');
  });

  it('con «Quanto Mandorle?» aperta, la domanda non ne è la risposta e non scrive nulla', async () => {
    const asked = await say('ho contato le mandorle');
    expect(tgText(asked)).toContain('Quanto Mandorle?');
    const before = await state();
    expect(before.aperte).toBe(1);
    const replies = await say('Abbiamo poi contato le mandorle?');
    expect(tgText(replies)).toContain('Fonte: movimenti registrati in magazzino');
    expect(await state()).toEqual(before);
    // La domanda aperta vale ancora: la quantità la completa, e si conferma solo col pulsante.
    const preview = await say('8 kg');
    expect(tgText(preview)).toContain('Conteggio di Mandorle');
    expect(await stockOf(w, w.ingredients.mandorle)).toBe(5);
    await tap('Annulla', tgVerb(preview, 'cancel'));
    expect((await state()).aperte).toBe(0);
  });

  it.each([
    ['ho contato 8 kg di mandorle', /Conteggio di Mandorle/u],
    ['ho sfornato 20 brioche', /Produzione di oggi/u],
    ['dopodomani 40 brioche', /^Piano di /u],
    // Esempi operativi nuovi, fuori dal banco di misura.
    ['ho contato 6 kg di zucchero', /Conteggio di Zucchero/u],
    ['ho sfornato 36 cornetti vuoti', /Produzione di oggi/u],
    ['inventario latte intero 7 litri', /Conteggio di Latte intero/u],
    ['dopodomani 24 cornetti vuoti', /^Piano di /u],
  ] as const)('il comando «%s» apre ancora la sua anteprima, senza chiamate', async (text, title) => {
    const before = await state();
    const replies = await say(text);
    expect(tgText(replies)).toMatch(title);
    const after = await state();
    await tap('Annulla', tgVerb(replies, 'cancel'));
    expect(after).toEqual({ ...before, proposte: before.proposte + 1, aperte: 1 });
    expect((await state()).aperte).toBe(0);
  });

  it('gli arrivi detti come arrivi restano arrivi', async () => {
    const before = await state();
    const replies = await say('sono arrivati 8 kg di burro');
    expect(tgText(replies)).toContain('Burro');
    expect((await state()).aperte).toBe(1);
    expect({ ...(await state()), proposte: 0, aperte: 0 }).toEqual({ ...before, proposte: 0, aperte: 0 });
    await w.db.from('whatsapp_proposals').update({ status: 'cancelled' }).eq('organization_id', w.orgId).eq('status', 'open');
  });

  it('«La farina, 30 kg, è in casa» → «già presenti»: anteprima del conteggio, poi 30 al posto di 50', async () => {
    const before = await state();
    expect(before.farina).toBe(50);
    const asked = await say('La farina, 30 kg, è in casa');
    expect(tgText(asked)).toBe('30 kg di Farina 00: hai contato 30 kg già presenti o sono appena arrivati?');
    expect(asked.flatMap((r) => r.buttons).map((b) => b.text)).toEqual(['Contati 30 kg', 'Arrivati 30 kg']);
    const preview = await say('già presenti');
    expect(tgText(preview)).toContain('Conteggio di Farina 00');
    expect(tgText(preview)).toMatch(/Prima: 50 kg[\s\S]*Dopo: 30 kg/u);
    // Fino alla conferma: né sommata né impostata.
    expect({ ...(await state()), proposte: 0, aperte: 0 }).toEqual({ ...before, proposte: 0, aperte: 0 });
    await tap('Conferma', tgVerb(preview, 'confirm'));
    const after = await state();
    expect(after.farina).toBe(30);
    expect(after.movimenti).toBe(before.movimenti + 1);
    expect(after.ricevimenti).toBe(before.ricevimenti);
  });

  it('«La farina, 30 kg, è in casa» → «sono appena arrivati»: anteprima dell\'arrivo, poi 30 in più', async () => {
    const before = await state();
    expect(before.farina).toBe(30);
    const asked = await say('La farina, 30 kg, è in casa');
    expect(tgText(asked)).toContain('hai contato 30 kg già presenti o sono appena arrivati?');
    let step = await say('sono appena arrivati');
    // Nessun ordine aperto aspetta la farina: prima dell'anteprima si chiede se è merce senza ordine.
    for (let i = 0; i < 3 && !step.flatMap((r) => r.buttons).some((b) => b.callback_data.endsWith(':confirm')); i++) {
      expect({ ...(await state()), proposte: 0, aperte: 0 }).toEqual({ ...before, proposte: 0, aperte: 0 });
      const yes = button(step, /senza ordine|s[iì]/iu);
      step = await tap(yes.text, yes.callback_data);
    }
    expect(tgText(step)).toMatch(/30 kg/u);
    expect(tgText(step)).toContain('Farina 00');
    expect({ ...(await state()), proposte: 0, aperte: 0 }).toEqual({ ...before, proposte: 0, aperte: 0 });
    await tap('Conferma', tgVerb(step, 'confirm'));
    const after = await state();
    expect(after.farina).toBe(60);
    expect(after.movimenti).toBe(before.movimenti + 1);
  });

  it('la stessa scelta con i pulsanti', async () => {
    const asked = await say('la farina, 12 kg, è in casa');
    const counted = button(asked, /^Contati 12 kg$/u);
    const preview = await tap(counted.text, counted.callback_data);
    expect(tgText(preview)).toMatch(/Prima: 60 kg[\s\S]*Dopo: 12 kg/u);
    expect(await stockOf(w, w.ingredients.farina)).toBe(60);
    await tap('Annulla', tgVerb(preview, 'cancel'));
    expect(await stockOf(w, w.ingredients.farina)).toBe(60);
  });

  it('dopo che la cosa è stata fatta davvero, la consultazione la mostra', async () => {
    // Conteggio (50 → 30) e arrivo (+30) della farina sono stati confermati qui sopra.
    const flour = tgText(await say('Ci sono già arrivati i 30 kg di farina?'));
    show2('farina', flour);
    expect(flour).toContain('Farina 00');
    expect(flour).toMatch(/\+30 kg/u);
    expect(flour).toMatch(/−20 kg|-20 kg/u);
    // Una dose rende 20 brioche. Per 24 pezzi, prima di scaricare serve sapere le dosi.
    const initial = await state();
    const asked = await say('ho sfornato 24 brioche');
    expect(tgText(asked)).toContain('Quante dosi hai impastato?');
    expect(() => tgVerb(asked, 'confirm')).toThrow();
    const choice = button(asked, /^1,2 dosi$/u);
    const preview = await tap(choice.text, choice.callback_data);
    expect(tgText(preview)).toContain('Brioche · 1,2 dosi · 24 a banco');
    expect(await state()).toMatchObject({ farina: initial.farina, movimenti: initial.movimenti, banco: initial.banco });
    await tap('Conferma', tgVerb(preview, 'confirm'));
    if (initial.farina === null) throw new Error('Manca il saldo iniziale della farina');
    expect(await stockOf(w, w.ingredients.farina)).toBeCloseTo(initial.farina - 1.2);
    const before = await state();
    const made = tgText(await say('Le 24 brioche di stamattina risultano sfornate?'));
    expect(made).toMatch(/^Banco di oggi/u);
    expect(made).toContain('Brioche · a banco 24 · per i ritiri 0 · liberi ora 24');
    expect(made).toContain('Prodotti 24, venduti 0, scartati 0.');
    expect(await state()).toEqual(before);
    // Un ordine inviato a Molino.
    await w.site(async () => {
      const order = await ordering.createOrder({ supplierId: w.suppliers.molino, orderDate: new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome' }).format(new Date()), lineItems: [{ ingredientProductId: w.ingredients.farina, quantity: '10', unitSnapshot: 'kg', unitPriceSnapshot: '0.9' }] });
      await ordering.changeOrderStatus(order.id, { status: 'sent' });
    });
    const sent = tgText(await say('Hanno già mandato l\'ordine a Molino?'));
    expect(sent).toContain('Molino Verdi');
    expect(sent).not.toContain('Nessun ordine aperto');
    expect(await count(w, 'purchase_orders')).toBe(before.ordini + 1);
  });

  it('nessuna chiamata a Claude fin qui', () => { expect(calls).toHaveLength(0); });

  it('controllo: una frase davvero non riconosciuta passa dal modello, una volta', async () => {
    const replies = await say('fammi vedere i passaggi del burro');
    expect(tgText(replies)).toContain('Non ho capito');
    expect(calls).toHaveLength(1);
  });
});
