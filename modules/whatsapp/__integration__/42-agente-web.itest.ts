// L'agente nel SITO è lo stesso agente di Telegram: un terzo canale dello stesso motore (`web.ts`, migration 101).
// Motore, registro, servizi, RLS, trigger e storage veri sullo stack Supabase locale; solo dati @example.test.
//
// Si prova ciò che l'incarico promette:
//   • stessa richiesta, stessi dati, stesso ruolo → stessa risposta su Telegram e sul sito;
//   • il giorno della pagina «Domani» vale dove la frase non dice un giorno, e una data scritta prevale;
//     passata la mezzanotte il messaggio non si acquisisce su un giorno diverso;
//   • conferma, correzione e annullamento dal pannello passano dalla stessa porta (`settle.ts`): un solo effetto
//     anche con doppio tocco, ritentativo dello stesso invio e conferma contemporanea da due superfici;
//   • una proposta nata in Telegram resta la stessa riga in «Da confermare», senza una copia nel sito;
//   • foto e PDF: acquisiti, letti dopo, mai una scrittura senza conferma; il recupero riprende dal solo database;
//   • identità dalla sessione: titolare, collaboratore, chi consulta, altra pasticceria, accesso revocato;
//   • la conversazione di una persona non è quella dei colleghi, e nulla esce verso Telegram.
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import type Anthropic from '@anthropic-ai/sdk';
import * as pdfText from '@/modules/goods-receipts/pdf-text';
import * as team from '@/modules/identity/team';
import * as inventory from '@/modules/inventory/service';
import * as production from '@/modules/production/service';
import { opusSeconds } from '../audio';
import { claudeDepsFromEnv, type ClaudeDeps } from '../claude';
import * as repo from '../repository';
import { confirmFromSite, listMyProposals } from '../site';
import { drainWebBackground, openWebThread, retryWebMessage, sendWebMessage, sweepWeb, uploadWebMedia, verifyWebOutcome, viewerKey, type WebDeps } from '../web';
import { forSite } from '../web-thread';
import type { WebAgentContext, WebMessage, WebResult, WebThread } from '../web-types';
import { TelegramTestChat, tgSummary, tgText, tgVerb } from './telegram-chat';
import { WEBM_OPUS_TONE_BASE64 } from '../__tests__/webm-opus.fixture';
import { addMember, count, createWorld, linkTelegramChat, oggVoice, pdf, png, stockOf, type Chat, type Member, type MimoScript, type World } from './world';

const rome = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome' }).format(d);
const day = (n: number) => rome(new Date(Date.now() + n * 24 * 3600 * 1000));
const DOMANI: WebAgentContext = { page: 'domani', day: day(1) };

type Site = Pick<Member, 'site'>;

/** Il pannello del sito di una persona: manda al server come fa <AgentChat> e legge la conversazione salvata. */
class Panel {
  thread: WebThread = { messages: [], pending: false, elsewhere: 0, role: '', viewer: '' };
  constructor(private readonly who: Site, private readonly engine: Chat) {}
  claude: ClaudeDeps | undefined = undefined;
  /** Limiti di prova (messaggi al minuto, file al giorno): di norma larghi, per non intralciare gli altri casi. */
  limits: Pick<WebDeps, 'ratePerMinute' | 'mediaPerDay'> = {};
  private deps(): WebDeps { return { mimo: this.engine.deps().mimo, ratePerMinute: 100_000, mediaPerDay: 100_000, ...this.limits, ...(this.claude ? { claude: this.claude } : {}) }; }
  private take(result: WebResult, from: number): WebMessage[] {
    if (!result.ok) throw new Error(`invio rifiutato: ${result.reason} ${result.message}`);
    this.thread = result.thread;
    return result.thread.messages.slice(from).filter((m) => m.from === 'agent');
  }
  /** Le risposte dell'agente a questo invio (la conversazione cresce solo in coda). */
  private async fresh(send: () => Promise<WebResult>): Promise<WebMessage[]> {
    const before = new Set(this.thread.messages.map((m) => m.key));
    const result = await this.who.site(send);
    if (!result.ok) throw new Error(`invio rifiutato: ${result.reason} ${result.message}`);
    this.thread = result.thread;
    return result.thread.messages.filter((m) => !before.has(m.key) && m.from === 'agent');
  }
  raw(text: string, context: WebAgentContext | null = null, clientId = randomUUID()) {
    return this.who.site(() => sendWebMessage({ kind: 'text', clientId, text, context }, this.deps()));
  }
  say(text: string, context: WebAgentContext | null = null, clientId = randomUUID()) {
    return this.fresh(() => sendWebMessage({ kind: 'text', clientId, text, context }, this.deps()));
  }
  tap(buttonId: string, clientId = randomUUID()) {
    return this.fresh(() => sendWebMessage({ kind: 'button', clientId, buttonId }, this.deps()));
  }
  rawTap(buttonId: string, clientId = randomUUID()) {
    return this.who.site(() => sendWebMessage({ kind: 'button', clientId, buttonId }, this.deps()));
  }
  /** Carica un file; `script` è ciò che la lettura finta restituirà. Non aspetta la lettura. */
  async upload(bytes: Buffer, name: string, type: string, script: MimoScript | null, caption: string | null = null, clientId = randomUUID()) {
    if (script) this.engine.mimoQueue.push(script);
    const form = new FormData();
    form.set('file', new File([new Uint8Array(bytes)], name, { type }));
    form.set('clientId', clientId);
    if (caption) form.set('caption', caption);
    return this.who.site(() => uploadWebMedia(form, this.deps()));
  }
  /** «Riprova» su un messaggio già acquisito: lo stesso evento, senza un nuovo invio. */
  async retry(clientId: string, script: MimoScript | null = null): Promise<WebThread> {
    if (script) this.engine.mimoQueue.push(script);
    const result = await this.who.site(() => retryWebMessage(clientId, this.deps()));
    if (!result.ok) throw new Error(`ripresa rifiutata: ${result.reason} ${result.message}`);
    await drainWebBackground();
    return this.open();
  }
  async open(): Promise<WebThread> {
    this.thread = await this.who.site(() => openWebThread());
    return this.thread;
  }
}

const text = (messages: WebMessage[]) => messages.map((m) => m.body).join('\n---\n');
const button = (messages: WebMessage[], verb: string) => {
  const found = [...messages].reverse().flatMap((m) => m.buttons ?? []).find((b) => b.id.endsWith(`:${verb}`));
  if (!found) throw new Error(`Nessun pulsante «${verb}» in: ${text(messages)}`);
  return found.id;
};
/** Solo la presentazione può differire: Telegram mostra il grassetto, il sito lo disegna dagli stessi segni. */
const plain = (s: string) => forSite(s).replace(/[*_]/gu, '').replace(/[ \t]+/gu, ' ').trim();

const plansOn = async (world: World, planDate: string) => {
  const { data, error } = await world.db.from('production_plans').select('id, status, production_plan_items(batch_count)')
    .eq('organization_id', world.orgId).eq('plan_date', planDate).neq('status', 'cancelled');
  if (error) throw new Error(error.message);
  return (data ?? []).map((p) => (p as { production_plan_items: { batch_count: number }[] }).production_plan_items.map((i) => i.batch_count).join('+'));
};
const webLinks = (world: World, userId: string) => count(world, 'whatsapp_links', (q) => q.eq('user_id', userId).eq('channel', 'web').eq('status', 'active'));

/**
 * L'elaborazione fallisce UNA volta, e solo nella conversazione di questa persona. Prima si aspetta ciò che i casi
 * precedenti hanno lasciato in lettura: un errore «alla prossima chiamata» finirebbe sull'evento sbagliato (una foto
 * ancora in lettura lo consuma, e il messaggio che doveva fallire riesce).
 */
async function failNextProcessing(world: World, userId: string) {
  await drainWebBackground();
  const { data, error } = await world.db.from('whatsapp_links').select('id').eq('user_id', userId).eq('organization_id', world.orgId).eq('channel', 'web').eq('status', 'active').single();
  if (error || !data) throw new Error('la persona non ha ancora la conversazione del sito');
  const linkId = (data as { id: string }).id;
  const real = repo.expireProposals;
  let used = false;
  return vi.spyOn(repo, 'expireProposals').mockImplementation(async (id: string) => {
    if (id === linkId && !used) { used = true; throw new Error('database non raggiungibile'); }
    return real(id);
  });
}

let w: World;
let other: World;
let baker: Member;
let viewer: Member;
let owner: Panel;
let tg: TelegramTestChat;
const TG = 730_000_000 + Math.floor(Math.random() * 1e6);

beforeAll(async () => {
  w = await createWorld('web', { link: false });
  other = await createWorld('web-b', { link: false });
  baker = await addMember(w, 'baker', { link: false });
  viewer = await addMember(w, 'viewer', { link: false });
  owner = new Panel(w, w.chat);
  await linkTelegramChat(w, TG);
  tg = new TelegramTestChat(TG, w.chat);
});

describe('identità: la sessione del sito, niente da collegare', () => {
  it('la conversazione nasce dal server alla prima apertura: nessun codice, nessun numero, un solo collegamento', async () => {
    expect(await webLinks(w, w.ownerId)).toBe(0);
    const thread = await owner.open();
    expect(thread).toMatchObject({ messages: [], pending: false, role: 'owner' });
    await owner.open();
    await Promise.all([owner.open(), owner.open()]);
    expect(await webLinks(w, w.ownerId)).toBe(1);
    const { data } = await w.db.from('whatsapp_links').select('channel, wa_user_id, wa_phone, organization_id, code_hash').eq('user_id', w.ownerId).eq('channel', 'web').single();
    expect(data).toEqual({ channel: 'web', wa_user_id: `web:${w.ownerId}`, wa_phone: null, organization_id: w.orgId, code_hash: null });
  });

  it('un messaggio dal sito non arriva in Telegram, e la conversazione Telegram non compare nel sito', async () => {
    const sent = tg.sent.length;
    const reply = await owner.say('quanto burro mi resta?');
    expect(text(reply)).toMatch(/Burro/u);
    expect(tg.sent.length).toBe(sent);
    await tg.say('quanta farina ho?');
    const thread = await owner.open();
    expect(JSON.stringify(thread.messages)).not.toMatch(/farina/iu);
  });
});

describe('parità: stessa richiesta, stessi dati, stesso ruolo → stessa risposta su Telegram e sul sito', () => {
  const ASKS = [
    'quanto burro mi resta?', 'cosa manca?', 'cosa scade?', 'che ricette posso fare?', 'cosa facciamo domani?', 'fabbisogno di domani',
    'ordini aperti', 'cosa devo ricevere?', 'prenotazioni di domani', 'riepilogo di oggi', 'quanto ho speso questo mese?',
    'come si fa la crostata?', 'quanto mi costa una brioche?', 'ultimi movimenti del burro', 'cosa c\'è da sistemare?',
    'per domani riesco a fare 60 brioche?', 'una cosa che non c\'entra niente', 'aiuto',
  ];
  for (const ask of ASKS) {
    it(`«${ask}»`, async () => {
      const onTelegram = tgText(await tg.say(ask));
      const onSite = text(await owner.say(ask));
      expect(onSite.length).toBeGreaterThan(0);
      expect(plain(onSite)).toBe(plain(onTelegram));
    });
  }

  it('una scrittura: stesso riepilogo, stessi pulsanti; annullata da entrambe le parti non lascia nulla', async () => {
    const D = day(3);
    const phrase = `il ${D.slice(8, 10)}/${D.slice(5, 7)} facciamo 40 brioche`;
    const a = await tg.say(phrase);
    const b = await owner.say(phrase);
    expect(plain(text(b))).toBe(plain(tgText(tgSummary(a))));
    expect((b.at(-1)?.buttons ?? []).map((x) => x.title)).toEqual(a.at(-1)!.buttons.map((x) => x.text));
    expect(plain(text(await owner.tap(button(b, 'cancel'))))).toBe(plain(tgText(await tg.tap(tgVerb(a, 'cancel')))));
    expect(await plansOn(w, D)).toEqual([]);
  });

  it('i divieti del canale valgono uguali: fornitori e impostazioni non si toccano dall\'agente', async () => {
    for (const ask of ['aggiungi il fornitore Latteria Nuova', 'cambia la mail del fornitore Molino Verdi']) {
      const onSite = text(await owner.say(ask));
      expect(plain(onSite)).toBe(plain(tgText(await tg.say(ask))));
      // Sul sito non si legge mai il nome di un altro canale.
      expect(onSite).toMatch(/^(?:Da questa chat|Dalla chat con l'agente) non si possono/u);
      expect(onSite).not.toMatch(/WhatsApp/u);
    }
    expect(await count(w, 'suppliers', (q) => q.eq('organization_id', w.orgId))).toBe(4);
  });
});

describe('aperta da «Domani»: il giorno della pagina è un contesto, non un recinto', () => {
  it('«riesco a fare 60 brioche?» è la simulazione di domani; la stessa frase senza pagina resta la copertura', async () => {
    const withPage = text(await owner.say('riesco a fare 60 brioche?', DOMANI));
    const explicit = tgText(await tg.say('per domani riesco a fare 60 brioche?'));
    expect(plain(withPage)).toBe(plain(explicit));
    const without = text(await owner.say('riesco a fare 60 brioche?'));
    expect(plain(without)).not.toBe(plain(withPage));
  });

  it('simulazione libera e richieste successive: due ricette, la domanda di chiarimento, la risposta, poi «e se fossero 80?»', async () => {
    const payloadOf = async (buttonId: string) => {
      const { data } = await w.db.from('whatsapp_proposals').select('action_id, payload, status, link_id').eq('id', buttonId.split(':')[1]).single();
      const row = data as { action_id: string; payload: { draft: { payload: { planDate: string; items: { recipeName: string; batchCount: number; requestedPieces: number | null }[] } } }; status: string; link_id: string };
      return { action_id: row.action_id, link_id: row.link_id, payload: row.payload.draft.payload };
    };
    // La crostata non ha una resa in pezzi: l'agente la chiede, come in Telegram.
    const asked = await owner.say('riesco a fare 60 brioche e 3 crostate?', DOMANI);
    expect(text(asked)).toMatch(/crostat/iu);
    expect(text(asked)).toMatch(/\?/u);
    const answered = await owner.say('8', DOMANI);
    const first = await payloadOf(button(answered, 'confirm'));
    expect(first.action_id).toBe('production.plan_check');
    expect(first.payload.planDate).toBe(DOMANI.day);
    expect(first.payload.items.map((i) => i.recipeName).sort()).toEqual(['Brioche', 'Crostata']);
    // Richiesta successiva sulla stessa simulazione: cambia solo ciò che si dice, il giorno resta domani.
    await owner.tap(button(answered, 'fix'));
    const revised = await owner.say('le brioche sono 80', DOMANI);
    expect(text(revised)).toMatch(/80/u);
    const second = await payloadOf(button(revised, 'confirm'));
    expect(second.payload.planDate).toBe(DOMANI.day);
    expect(second.payload.items.find((i) => i.recipeName === 'Brioche')?.requestedPieces).toBe(80);
    // Simulare non salva: nessun piano per domani finché non si tocca «Salva piano».
    expect(await plansOn(w, DOMANI.day)).toEqual([]);
    // E una richiesta che con domani non c'entra resta possibile dalla stessa conversazione.
    expect(text(await owner.say('quanto burro mi resta?', DOMANI))).toMatch(/Burro/u);
    const link = await repo.findActiveLink({ channel: 'web', waUserId: `web:${w.ownerId}`, waPhone: null });
    expect(second.link_id).toBe(link!.id);
    await repo.supersedeProposals([button(revised, 'confirm').split(':')[1]]);
  });

  it('«le brioche»: nel dubbio fra piano e sfornate, la scelta nomina domani', async () => {
    const reply = await owner.say('40 brioche', DOMANI);
    expect(text(reply)).toMatch(/piano di domani o sono già sfornate/u);
    expect(reply.flatMap((m) => m.buttons ?? []).map((b) => b.title)).toContain('Piano di domani');
    // Su Telegram vale il giorno di cui si è parlato (prima «per domani…»): riportato a oggi, la scelta nomina oggi.
    await tg.say('cosa c\'è nel piano di oggi?');
    const same = tgText(await tg.say('40 brioche'));
    expect(same).toMatch(/piano di oggi o sono già sfornate/u);
  });

  it('una data scritta prevale sul giorno della pagina', async () => {
    const D = day(4);
    const reply = await owner.say(`il ${D.slice(8, 10)}/${D.slice(5, 7)} facciamo 20 brioche`, DOMANI);
    await owner.tap(button(reply, 'confirm'));
    expect(await plansOn(w, D)).toEqual(['1']);
    expect(await plansOn(w, DOMANI.day)).toEqual([]);
  });

  it('senza data, il piano va su domani: lo dice il riepilogo prima della conferma', async () => {
    const reply = await owner.say('facciamo 40 brioche', DOMANI);
    const [, m, d] = DOMANI.day.split('-');
    expect(text(reply)).toMatch(new RegExp(`${Number(d)} |${d}/${m}|domani`, 'iu'));
    await owner.tap(button(reply, 'confirm'));
    expect(await plansOn(w, DOMANI.day)).toEqual(['2']);
    expect(await plansOn(w, day(0))).toEqual([]);
  });

  it('il piano aperto fissa la data anche oltre domani. Il server la rilegge prima della proposta', async () => {
    const d = day(12);
    const plan = await w.site(() => production.createPlan({ planDate: d, items: [{ recipeId: w.recipes.brioche, batchCount: 1 }] }));
    const ctx: WebAgentContext = { page: 'piano', planId: plan.id, day: d };
    await expect(owner.raw('facciamo 2 dosi di brioche', { ...ctx, day: day(0) })).rejects.toThrow(/data del piano/);
    const proposal = await owner.say('facciamo 3,5 dosi di brioche', ctx);
    await owner.tap(button(proposal, 'confirm'));
    expect(await plansOn(w, d)).toEqual(['3.5']);
    expect(await plansOn(w, day(0))).toEqual([]);
    const completion = await owner.say('completa il piano', ctx);
    expect(text(completion)).toContain('nel futuro');
    expect(() => button(completion, 'confirm')).toThrow();
  });

  it('passata la mezzanotte il «domani» della pagina non vale più: il messaggio non si acquisisce e torna il giorno giusto', async () => {
    const events = await count(w, 'whatsapp_events', (q) => q.eq('organization_id', w.orgId));
    const proposals = await count(w, 'whatsapp_proposals', (q) => q.eq('organization_id', w.orgId));
    const stale = await owner.raw('facciamo 60 cornetti vuoti', { page: 'domani', day: day(0) });
    expect(stale).toMatchObject({ ok: false, reason: 'day_changed', day: DOMANI.day });
    // Un giorno scelto dal browser non è un'autorità.
    expect(await owner.raw('facciamo 60 cornetti vuoti', { page: 'domani', day: day(9) })).toMatchObject({ ok: false, reason: 'day_changed' });
    expect(await count(w, 'whatsapp_events', (q) => q.eq('organization_id', w.orgId))).toBe(events);
    expect(await count(w, 'whatsapp_proposals', (q) => q.eq('organization_id', w.orgId))).toBe(proposals);
  });
});

describe('conferma, correzione, annullamento: una proposta, un effetto', () => {
  it('correzione dal pannello, poi conferma: il piano è quello corretto', async () => {
    const D = day(5);
    const dm = `${D.slice(8, 10)}/${D.slice(5, 7)}`;
    const first = await owner.say(`il ${dm} facciamo 40 brioche`);
    const fixing = await owner.tap(button(first, 'fix'));
    expect(text(fixing).length).toBeGreaterThan(0);
    const fixed = await owner.say('60 brioche');
    expect(text(fixed)).toMatch(/60/u);
    const done = await owner.tap(button(fixed, 'confirm'));
    expect(text(done).length).toBeGreaterThan(0);
    expect(await plansOn(w, D)).toEqual(['3']);
    // Il pulsante della revisione superata non conferma nulla.
    await owner.tap(button(first, 'confirm'));
    expect(await plansOn(w, D)).toEqual(['3']);
  });

  it('doppio tocco e ritentativo dello stesso invio: una sola scrittura', async () => {
    const before = await stockOf(w, w.ingredients.mandorle);
    const reply = await owner.say('buttati 1 kg di mandorle');
    const id = button(reply, 'confirm');
    const clientId = randomUUID();
    // Due tocchi insieme (stessa chiave: risposta persa e ritentativo) e un terzo tocco distinto.
    await Promise.all([owner.rawTap(id, clientId), owner.rawTap(id, clientId), owner.rawTap(id)]);
    await owner.rawTap(id, clientId);
    expect(await stockOf(w, w.ingredients.mandorle)).toBe((before ?? 0) - 1);
    const thread = await owner.open();
    expect(thread.messages.filter((m) => m.clientId === clientId)).toHaveLength(1);
  });

  it('lo stesso messaggio rimandato (risposta persa) non si legge due volte', async () => {
    const clientId = randomUUID();
    const D = day(6);
    const phrase = `il ${D.slice(8, 10)}/${D.slice(5, 7)} facciamo 20 cornetti vuoti`;
    const openPlans = () => count(w, 'whatsapp_proposals', (q) => q.eq('user_id', w.ownerId).eq('status', 'open').eq('action_id', 'production.plan_set').eq('kind', 'write'));
    const before = await openPlans();
    await Promise.all([owner.raw(phrase, null, clientId), owner.raw(phrase, null, clientId)]);
    await owner.raw(phrase, null, clientId);
    const thread = await owner.open();
    expect(thread.messages.filter((m) => m.clientId === clientId)).toHaveLength(1);
    expect(await openPlans()).toBe(before + 1);
    await owner.tap(button(thread.messages, 'cancel'));
  });

  it('conferma contemporanea della stessa proposta dal pannello e da «Da confermare»: un solo effetto', async () => {
    const before = await stockOf(w, w.ingredients.zucchero);
    const reply = await owner.say('buttati 2 kg di zucchero');
    const id = button(reply, 'confirm');
    const [, proposalId, revision] = id.split(':');
    const [fromPanel, fromQueue] = await Promise.all([
      owner.rawTap(id),
      w.site(() => confirmFromSite(proposalId, Number(revision))),
    ]);
    expect(fromPanel.ok).toBe(true);
    expect(['applied', 'already', 'busy', 'done']).toContain(fromQueue.outcome);
    expect(await stockOf(w, w.ingredients.zucchero)).toBe((before ?? 0) - 2);
    expect(await count(w, 'whatsapp_proposals', (q) => q.eq('id', proposalId).eq('status', 'applied'))).toBe(1);
  });

  it('una proposta nata in Telegram resta la stessa riga: il sito la mostra in «Da confermare», senza copie; confermata lì, il tocco in Telegram non la ripete', async () => {
    const before = await stockOf(w, w.ingredients.latte);
    const elsewhere = (await owner.open()).elsewhere;
    const onTelegram = await tg.say('buttati 1 l di latte');
    const proposals = await count(w, 'whatsapp_proposals', (q) => q.eq('organization_id', w.orgId));
    const thread = await owner.open();
    expect(thread.elsewhere).toBe(elsewhere + 1);
    expect(JSON.stringify(thread.messages)).not.toMatch(/Scarto di Latte|1 l di latte/iu);
    expect(await count(w, 'whatsapp_proposals', (q) => q.eq('organization_id', w.orgId))).toBe(proposals);
    const [mine] = (await w.site(() => listMyProposals())).filter((p) => /Latte/u.test(p.title));
    expect(mine).toBeTruthy();
    // Dal pannello il pulsante di un'altra chat non vale: la proposta vive in quella chat e in «Da confermare».
    await owner.tap(tgVerb(onTelegram, 'confirm'));
    expect(await stockOf(w, w.ingredients.latte)).toBe(before);
    await w.site(() => confirmFromSite(mine.id, mine.revision));
    await tg.tap(tgVerb(onTelegram, 'confirm'));
    expect(await stockOf(w, w.ingredients.latte)).toBe((before ?? 0) - 1);
  });
});

describe('foto e documenti: acquisiti subito, letti dopo, mai una scrittura senza conferma', () => {
  const ddt = (n: string) => [
    'MOLINO VERDI - Farine e zuccheri', 'Via Po 1, 10100 Torino - P.IVA 01234567890', '', 'DOCUMENTO DI TRASPORTO (DDT)', `Numero: ${n}    Data: 01/12/2026`,
    'Destinatario: Pasticceria Sintetica', '', 'RIGA  DESCRIZIONE                  QTA      PREZZO    TOTALE',
    '1     Farina 00                    25 kg    0,90      22,50', '2     Zucchero                     10 kg    1,20      12,00', '', 'Totale merce: EUR 34,50',
  ];
  const eventOf = async (clientId: string) => {
    const { data } = await w.db.from('whatsapp_events').select('id, status, reply, processed_at').eq('wamid', `web:${w.ownerId}:${clientId}`).single();
    return data as { id: string; status: string; reply: { body: string }[] | null; processed_at: string | null };
  };

  it('PDF di un DDT: in conversazione subito, la lettura arriva dopo; nulla cambia finché non confermi', async () => {
    const farina = await stockOf(w, w.ingredients.farina);
    const documents = await count(w, 'commercial_documents', (q) => q.eq('organization_id', w.orgId));
    const clientId = randomUUID();
    // L'estrazione del testo (pdf-parse) è simulata come nel collaudo 04: il vecchio pdf.js non apre un PDF scritto
    // a mano. Caricamento, archivio dell'agente, riscaricamento, parser DDT e proposta sono veri.
    const extract = vi.spyOn(pdfText, 'extractPdfText').mockResolvedValue(ddt('W-101').join('\n'));
    const result = await owner.upload(pdf(ddt('W-101')), 'ddt-w101.pdf', 'application/pdf', null, null, clientId);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const mine = result.thread.messages.find((m) => m.clientId === clientId);
    expect(mine).toMatchObject({ kind: 'document', attachment: 'ddt-w101.pdf' });
    await drainWebBackground();
    const thread = await owner.open();
    expect(thread.pending).toBe(false);
    const after = thread.messages.slice(thread.messages.findIndex((m) => m.clientId === clientId) + 1);
    expect(text(after)).toMatch(/DDT n\. W-101 di Molino Verdi/u);
    expect(after.flatMap((m) => m.buttons ?? []).length).toBeGreaterThan(0);
    expect(await stockOf(w, w.ingredients.farina)).toBe(farina);
    expect(await count(w, 'commercial_documents', (q) => q.eq('organization_id', w.orgId))).toBe(documents);
    // Lo stesso invio ripetuto non crea un secondo evento né una seconda lettura.
    await owner.upload(pdf(ddt('W-101')), 'ddt-w101.pdf', 'application/pdf', null, null, clientId);
    await drainWebBackground();
    expect((await owner.open()).messages.filter((m) => m.clientId === clientId)).toHaveLength(1);
    expect(extract).toHaveBeenCalledTimes(1);
    extract.mockRestore();
  });

  it('foto letta e operazione con la SUA conferma: archiviata una volta, con il file del sito', async () => {
    const documents = await count(w, 'commercial_documents', (q) => q.eq('organization_id', w.orgId));
    const clientId = randomUUID();
    await owner.upload(png(4242), 'bolla.png', 'image/png', { text: ddt('W-202').join('\n') }, null, clientId);
    await drainWebBackground();
    const thread = await owner.open();
    const after = thread.messages.slice(thread.messages.findIndex((m) => m.clientId === clientId) + 1);
    expect(text(after)).toMatch(/W-202|Farina/u);
    expect(await count(w, 'commercial_documents', (q) => q.eq('organization_id', w.orgId))).toBe(documents);
    const withButtons = after.filter((m) => (m.buttons ?? []).length > 0);
    expect(withButtons.length).toBeGreaterThan(0);
  });

  it('vocale Ogg/Opus: ascoltato dopo la risposta, con la stessa trascrizione di Telegram; nessuna scrittura senza conferma', async () => {
    const before = await stockOf(w, w.ingredients.mandorle);
    const clientId = randomUUID();
    const sent = await owner.upload(oggVoice(randomBytes(64)), 'vocale.ogg', 'audio/ogg', { text: 'ho contato 3 kg di mandorle' }, null, clientId);
    expect(sent.ok && sent.thread.messages.find((m) => m.clientId === clientId)).toMatchObject({ kind: 'audio' });
    await drainWebBackground();
    const thread = await owner.open();
    const after = thread.messages.slice(thread.messages.findIndex((m) => m.clientId === clientId) + 1);
    expect(text(after)).toMatch(/Mandorle/u);
    expect(await stockOf(w, w.ingredients.mandorle)).toBe(before);
    await owner.tap(button(after, 'confirm'));
    expect(await stockOf(w, w.ingredients.mandorle)).toBe(3);
  });

  it('vocale WebM/Opus (Chrome, Edge, Safari): al motore arriva in Ogg/Opus, come da Telegram', async () => {
    const clientId = randomUUID();
    const sent = await owner.upload(Buffer.from(WEBM_OPUS_TONE_BASE64, 'base64'), 'vocale.webm', 'audio/webm', { text: 'quanto zucchero mi resta' }, null, clientId);
    expect(sent.ok).toBe(true);
    await drainWebBackground();
    const { data } = await w.db.from('whatsapp_events').select('kind, media_id, media_mime, status').eq('wamid', `web:${w.ownerId}:${clientId}`).single();
    expect(data).toMatchObject({ kind: 'audio', media_mime: 'audio/ogg', status: 'done' });
    const stored = await w.db.storage.from('agent-media').download((data as { media_id: string }).media_id);
    const bytes = Buffer.from(await stored.data!.arrayBuffer());
    expect(bytes.subarray(0, 4).toString('ascii')).toBe('OggS');
    expect(opusSeconds(bytes)).toBeCloseTo(3.0135, 3);
    const thread = await owner.open();
    expect(text(thread.messages.slice(thread.messages.findIndex((m) => m.clientId === clientId) + 1))).toMatch(/Zucchero/u);
  });

  it('un file che non è ciò che dichiara è rifiutato prima di essere acquisito', async () => {
    const events = await count(w, 'whatsapp_events', (q) => q.eq('organization_id', w.orgId));
    await expect(owner.upload(Buffer.from('<html>non un pdf</html>'), 'finto.pdf', 'application/pdf', null)).rejects.toThrow();
    await expect(owner.upload(Buffer.from('OggS-ma-non-opus'), 'finto.ogg', 'audio/ogg', null)).rejects.toThrow(/vocale/iu);
    await expect(owner.upload(Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), randomBytes(200)]), 'finto.webm', 'audio/webm', null)).rejects.toThrow(/vocale/iu);
    expect(await count(w, 'whatsapp_events', (q) => q.eq('organization_id', w.orgId))).toBe(events);
  });

  it('lavoro interrotto: un messaggio acquisito e mai elaborato lo riprende il recupero, dal solo database', async () => {
    const link = await repo.findActiveLink({ channel: 'web', waUserId: `web:${w.ownerId}`, waPhone: null });
    const clientId = randomUUID();
    // Come se il server si fosse fermato subito dopo l'acquisizione: evento presente, nessuna presa in carico.
    const { error } = await w.db.from('whatsapp_events').insert({
      wamid: `web:${w.ownerId}:${clientId}`, link_id: link!.id, organization_id: w.orgId, kind: 'text',
      transcript: { acquired: { caption: null, filename: null, text: 'quanto zucchero mi resta?' } },
      created_at: new Date(Date.now() - 5 * 60_000).toISOString(),
    });
    expect(error).toBeNull();
    expect(await eventOf(clientId)).toMatchObject({ status: 'received', reply: null, processed_at: null });
    const report = await sweepWeb({ mimo: w.chat.deps().mimo, ratePerMinute: 100_000 });
    expect(report).toMatchObject({ resumed: 1, failed: 0 });
    const done = await eventOf(clientId);
    expect(done.status).toBe('done');
    expect(done.reply?.map((r) => r.body).join(' ')).toMatch(/Zucchero/u);
    // Un secondo passaggio non rielabora nulla.
    expect((await sweepWeb({ mimo: w.chat.deps().mimo, ratePerMinute: 100_000 })).resumed).toBe(0);
  });

  it('un messaggio fermo da troppo si chiude con l\'avviso, senza proposte confermabili', async () => {
    const link = await repo.findActiveLink({ channel: 'web', waUserId: `web:${w.ownerId}`, waPhone: null });
    const clientId = randomUUID();
    await w.db.from('whatsapp_events').insert({
      wamid: `web:${w.ownerId}:${clientId}`, link_id: link!.id, organization_id: w.orgId, kind: 'text',
      transcript: { acquired: { caption: null, filename: null, text: 'buttati 3 kg di farina' } },
      created_at: new Date(Date.now() - 45 * 60_000).toISOString(),
    });
    const open = await count(w, 'whatsapp_proposals', (q) => q.eq('user_id', w.ownerId).eq('status', 'open'));
    expect((await sweepWeb({ mimo: w.chat.deps().mimo, ratePerMinute: 100_000 })).expired).toBe(1);
    const closed = await eventOf(clientId);
    expect(closed.status).toBe('failed');
    expect(closed.reply?.[0].body).toMatch(/non ho eseguito nessuna operazione/u);
    expect(await count(w, 'whatsapp_proposals', (q) => q.eq('user_id', w.ownerId).eq('status', 'open'))).toBe(open);
  });
});

describe('ruoli, altra pasticceria, revoca', () => {
  it('ognuno ha la sua conversazione: il collaboratore non vede quella del titolare', async () => {
    const mine = new Panel(baker, w.chat);
    const thread = await mine.open();
    expect(thread).toMatchObject({ messages: [], role: 'baker' });
    expect(text(await mine.say('quanto burro mi resta?'))).toMatch(/Burro/u);
    const ownerThread = await owner.open();
    expect(ownerThread.messages.length).toBeGreaterThan(thread.messages.length + 2);
    expect((await mine.open()).messages).toHaveLength(2);
  });

  it('il collaboratore scrive con la sua identità: il movimento è attribuito a lui', async () => {
    const mine = new Panel(baker, w.chat);
    const before = await stockOf(w, w.ingredients.burro);
    const reply = await mine.say('buttati 1 kg di burro');
    await mine.tap(button(reply, 'confirm'));
    expect(await stockOf(w, w.ingredients.burro)).toBe((before ?? 0) - 1);
    const { data } = await w.db.from('inventory_movements').select('performed_by').eq('organization_id', w.orgId).eq('ingredient_product_id', w.ingredients.burro)
      .order('created_at', { ascending: false }).limit(1).single();
    expect((data as { performed_by: string }).performed_by).toBe(baker.userId);
  });

  it('chi consulta legge e non scrive, come in Telegram', async () => {
    const mine = new Panel(viewer, w.chat);
    expect((await mine.open()).role).toBe('viewer');
    expect(text(await mine.say('quanto burro mi resta?'))).toMatch(/Burro/u);
    const before = await stockOf(w, w.ingredients.burro);
    const refused = await mine.say('buttati 1 kg di burro');
    expect(refused.flatMap((m) => m.buttons ?? []).filter((b) => b.id.endsWith(':confirm'))).toEqual([]);
    expect(await stockOf(w, w.ingredients.burro)).toBe(before);
  });

  it('il ruolo è quello di ADESSO: declassato a consultazione, il pulsante di prima non conferma', async () => {
    const mine = new Panel(baker, w.chat);
    const before = await stockOf(w, w.ingredients.farina);
    const reply = await mine.say('buttati 1 kg di farina');
    await w.db.from('org_members').update({ role: 'viewer' }).eq('organization_id', w.orgId).eq('user_id', baker.userId);
    await mine.tap(button(reply, 'confirm'));
    expect(await stockOf(w, w.ingredients.farina)).toBe(before);
    await w.db.from('org_members').update({ role: 'baker' }).eq('organization_id', w.orgId).eq('user_id', baker.userId);
  });

  it('chi passa a un\'altra pasticceria ricomincia da capo: la conversazione di prima non si legge, la proposta di prima non vale', async () => {
    const mover = await addMember(w, 'baker', { link: false });
    const mine = new Panel(mover, w.chat);
    const before = await stockOf(w, w.ingredients.zucchero);
    const reply = await mine.say('buttati 1 kg di zucchero');
    const proposalId = button(reply, 'confirm').split(':')[1];
    const old = await repo.findActiveLink({ channel: 'web', waUserId: `web:${mover.userId}`, waPhone: null });
    expect(old?.organization_id).toBe(w.orgId);
    // La persona cambia pasticceria (un account, una pasticceria): al prossimo ingresso il server apre un'altra conversazione.
    const moved = await w.db.from('org_members').update({ organization_id: other.orgId }).eq('user_id', mover.userId);
    expect(moved.error).toBeNull();
    const thread = await mine.open();
    expect(thread.messages).toEqual([]);
    const now = await repo.findActiveLink({ channel: 'web', waUserId: `web:${mover.userId}`, waPhone: null });
    expect(now?.organization_id).toBe(other.orgId);
    expect(now?.id).not.toBe(old!.id);
    const { data: closed } = await w.db.from('whatsapp_links').select('status').eq('id', old!.id).single();
    expect((closed as { status: string }).status).not.toBe('active');
    const { data: proposal } = await w.db.from('whatsapp_proposals').select('status').eq('id', proposalId).single();
    expect((proposal as { status: string }).status).not.toBe('open');
    // Il pulsante di prima, toccato dalla nuova pasticceria, non scrive in quella vecchia né in quella nuova.
    await mine.tap(button(reply, 'confirm'));
    expect(await stockOf(w, w.ingredients.zucchero)).toBe(before);
    expect(JSON.stringify((await mine.open()).messages)).not.toMatch(/zucchero: \d|Scarto di Zucchero/iu);
    expect(await count(w, 'inventory_movements', (q) => q.eq('performed_by', mover.userId))).toBe(0);
  });

  it('un\'altra pasticceria: dati suoi, conversazione sua, e il pulsante di un altro non vale', async () => {
    const theirs = new Panel(other, other.chat);
    const reply = await owner.say('buttati 1 kg di mandorle');
    const before = await stockOf(w, w.ingredients.mandorle);
    expect((await theirs.open()).messages).toEqual([]);
    await theirs.tap(button(reply, 'confirm'));
    expect(await stockOf(w, w.ingredients.mandorle)).toBe(before);
    expect(JSON.stringify((await theirs.open()).messages)).not.toMatch(/mandorle/iu);
    await owner.tap(button(reply, 'cancel'));
  });

  it('accesso revocato: la chat del sito si chiude con la persona, le proposte aperte non si confermano più', async () => {
    const mine = new Panel(baker, w.chat);
    const before = await stockOf(w, w.ingredients.zucchero);
    const reply = await mine.say('buttati 1 kg di zucchero');
    const id = button(reply, 'confirm');
    await w.db.from('org_members').delete().eq('organization_id', w.orgId).eq('user_id', baker.userId);
    expect(await webLinks(w, baker.userId)).toBe(0);
    // La sessione del sito non ha più una pasticceria: nessuna azione passa.
    await expect(mine.rawTap(id)).rejects.toThrow();
    await expect(mine.open()).rejects.toThrow();
    expect(await stockOf(w, w.ingredients.zucchero)).toBe(before);
    expect(await webLinks(w, baker.userId)).toBe(0);
  });
});

describe('frasi libere con Claude: come in Telegram, e la conversazione resta leggibile', () => {
  it('una parafrasi persa passa dalla riformulazione; nel pannello resta ciò che la persona ha scritto', async () => {
    const calls: Anthropic.MessageCreateParamsNonStreaming[] = [];
    const queue: object[] = [];
    const claude: ClaudeDeps = {
      ...claudeDepsFromEnv({} as NodeJS.ProcessEnv), phraseProvider: 'claude', phraseModel: 'claude-sonnet-5-5',
      create: async (request) => {
        calls.push(request);
        return {
          id: 'msg_sintetico', type: 'message', role: 'assistant', model: 'claude-sonnet-5-5', stop_reason: 'end_turn', stop_sequence: null,
          content: [{ type: 'text', text: JSON.stringify(queue.shift()), citations: null }], usage: { input_tokens: 1000, output_tokens: 50 },
        } as unknown as Anthropic.Message;
      },
    };
    const said = 'fammi vedere i passaggi del burro';
    owner.claude = claude;
    tg.claude = claude;
    queue.push({ tipo: 'domanda', frase: 'movimenti del burro' }, { tipo: 'domanda', frase: 'movimenti del burro' });
    const onSite = await owner.say(said);
    const onTelegram = await tg.say(said);
    owner.claude = undefined;
    tg.claude = undefined;
    expect(text(onSite)).toContain('Ho capito: «movimenti del burro»');
    expect(plain(text(onSite))).toBe(plain(tgText(onTelegram)));
    expect(calls).toHaveLength(2);
    // Al modello arriva solo il testo, senza il giorno della pagina né l'identità.
    expect(calls[0].messages).toEqual([{ role: 'user', content: [{ type: 'text', text: said }] }]);
    const thread = await owner.open();
    expect(thread.messages.filter((m) => m.from === 'me').at(-1)?.body).toBe(said);
  });
});

describe('azioni che la matrice dava come non esercitate dal sito', () => {
  it('forno: il dato che manca si dice in conversazione, «Salva per il futuro» scrive solo dopo la conferma', async () => {
    const { data, error } = await w.db.from('production_resources').insert({ organization_id: w.orgId, kind: 'oven', name: 'Forno', capacity_loads: 2 }).select('id').single();
    if (error) throw new Error(`forno: ${error.message}`);
    const profile = async () => (await w.db.from('recipe_oven_profiles').select('pieces_per_load, prep_minutes, rest_minutes, bake_minutes').eq('recipe_id', w.recipes.cornetti).maybeSingle()).data;
    const { error: failed } = await w.db.from('recipe_oven_profiles').upsert({ recipe_id: w.recipes.cornetti, organization_id: w.orgId, resource_id: (data as { id: string }).id, pieces_per_load: 12, prep_minutes: 60, rest_minutes: null, bake_minutes: 20 });
    if (failed) throw new Error(`profilo: ${failed.message}`);
    const asked = await owner.say('Riesco a consegnare 40 cornetti dopodomani per le 6:00?');
    expect(text(asked)).toContain('Quanto dura il riposo o la lievitazione di cornetti vuoti prima di infornare?');
    const answered = await owner.say('10 ore');
    expect(text(answered)).toContain('Detto ora, solo per questa simulazione: riposo o lievitazione 10 h.');
    const save = answered.flatMap((m) => m.buttons ?? []).find((b) => b.title === 'Salva per il futuro');
    expect(save).toBeTruthy();
    const preview = await owner.tap(save!.id);
    expect(text(preview)).toContain('Salvo per Cornetti vuoti, per i prossimi lavori');
    expect((await profile())?.rest_minutes).toBeNull();
    const saved = await owner.tap(button(preview, 'confirm'));
    expect(text(saved)).toContain('Salvato per Cornetti vuoti: riposo o lievitazione 10 h.');
    expect(await profile()).toEqual({ pieces_per_load: 12, prep_minutes: 60, rest_minutes: 600, bake_minutes: 20 });
  });

  it('chi consulta soltanto simula dal sito: la stessa risposta, senza il pulsante che salva', async () => {
    const mine = new Panel(viewer, w.chat);
    await mine.open();
    const answer = await mine.say('riesco a fare 40 brioche?', DOMANI);
    expect(text(answer)).toMatch(/Per \d+ brioche/u);
    expect(text(answer)).toContain('Il tuo profilo è in sola lettura: posso simulare');
    expect(answer.flatMap((m) => m.buttons ?? []).map((b) => b.title)).not.toContain('Salva piano');
    expect(await count(w, 'whatsapp_proposals', (q) => q.eq('user_id', viewer.userId).eq('kind', 'write'))).toBe(0);
  });
});

describe('errori senza riscrivere: stesso evento, stessa proposta, stesse chiavi', () => {
  const events = (clientId: string) => count(w, 'whatsapp_events', (q) => q.eq('wamid', `web:${w.ownerId}:${clientId}`));
  const eventRow = async (clientId: string) => {
    const { data } = await w.db.from('whatsapp_events').select('id, status, transcript_status, media_id, reply').eq('wamid', `web:${w.ownerId}:${clientId}`).single();
    return data as { id: string; status: string; transcript_status: string | null; media_id: string | null; reply: { body: string }[] | null };
  };
  const stored = async () => (await w.db.storage.from('agent-media').list(`${w.orgId}/${w.ownerId}`, { limit: 1000 })).data?.length ?? 0;
  const proposalRow = async (id: string) => (await w.db.from('whatsapp_proposals').select('status, receipt, error').eq('id', id).single()).data as { status: string; receipt: { lines: string[] } | null; error: string | null };

  it('errore PRIMA dell\'acquisizione (troppi messaggi): nulla è salvato, e lo stesso invio riparte con la stessa chiave', async () => {
    const clientId = randomUUID();
    owner.limits = { ratePerMinute: 0 };
    const refused = await owner.raw('quanto burro mi resta?', null, clientId);
    owner.limits = {};
    expect(refused).toMatchObject({ ok: false, reason: 'error' });
    if (!refused.ok && refused.reason === 'error') expect(refused.message).toMatch(/Troppi messaggi.*resta qui/u);
    expect(await events(clientId)).toBe(0);
    // «Riprova» del pannello = lo stesso invio, con la stessa chiave: ora entra, una volta.
    const again = await owner.raw('quanto burro mi resta?', null, clientId);
    expect(again.ok).toBe(true);
    expect(await events(clientId)).toBe(1);
    expect((await eventRow(clientId)).reply?.map((r) => r.body).join(' ')).toMatch(/Burro/u);
  });

  it('errore tecnico nell\'elaborazione: «Riprova» fa ripartire LO STESSO evento, e la scrittura resta una', async () => {
    const before = await stockOf(w, w.ingredients.mandorle);
    const clientId = randomUUID();
    const broken = await failNextProcessing(w, w.ownerId);
    const first = await owner.raw('buttati 1 kg di mandorle', null, clientId);
    broken.mockRestore();
    expect(first.ok).toBe(true);
    const failed = await eventRow(clientId);
    expect(failed.status).toBe('failed');
    const notice = (await owner.open()).messages.find((m) => m.key === `${failed.id}:f`);
    // Il pannello non chiede di riscrivere: offre la ripresa, con la chiave dello stesso invio.
    expect(notice).toMatchObject({ state: 'failed', retry: clientId });
    const thread = await owner.retry(clientId);
    const resumed = await eventRow(clientId);
    expect(resumed).toMatchObject({ id: failed.id, status: 'done' });
    expect(await events(clientId)).toBe(1);
    expect(thread.messages.filter((m) => m.clientId === clientId)).toHaveLength(1);
    expect(thread.messages.some((m) => m.key === `${failed.id}:f`)).toBe(false);
    const reply = thread.messages.filter((m) => m.key.startsWith(`${failed.id}:a`));
    expect(text(reply)).toMatch(/Mandorle/u);
    // Una seconda ripresa di un evento ormai concluso non fa nulla.
    await owner.retry(clientId);
    expect(await count(w, 'whatsapp_proposals', (q) => q.eq('user_id', w.ownerId).eq('status', 'open').eq('action_id', 'inventory.waste'))).toBe(1);
    await owner.tap(button(reply, 'confirm'));
    expect(await stockOf(w, w.ingredients.mandorle)).toBe((before ?? 0) - 1);
  });

  it('lo stesso invio rimandato dal dispositivo dopo un\'elaborazione fallita riprende lo stesso evento', async () => {
    const clientId = randomUUID();
    const broken = await failNextProcessing(w, w.ownerId);
    await owner.raw('quanto zucchero mi resta?', null, clientId);
    broken.mockRestore();
    const failed = await eventRow(clientId);
    expect(failed.status).toBe('failed');
    await owner.raw('quanto zucchero mi resta?', null, clientId);
    expect(await eventRow(clientId)).toMatchObject({ id: failed.id, status: 'done' });
    expect(await events(clientId)).toBe(1);
  });

  it('errore transitorio nella lettura di una foto: il file resta, «Riprova» lo rilegge senza ricaricarlo', async () => {
    const clientId = randomUUID();
    const objects = await stored();
    const result = await owner.upload(png(7002 + Math.floor(Math.random() * 1e6)), 'bolla.png', 'image/png', { fail: 'http' }, null, clientId);
    expect(result.ok).toBe(true);
    await drainWebBackground();
    const failed = await eventRow(clientId);
    expect(failed).toMatchObject({ status: 'done', transcript_status: 'errore_tecnico' });
    expect(await stored()).toBe(objects + 1);
    const told = (await owner.open()).messages.filter((m) => m.key.startsWith(`${failed.id}:a`));
    // Non «rimandamela»: il file è già acquisito, la ripresa parte da lì.
    expect(text(told)).toMatch(/tocca «Riprova» tra poco, il file è già qui/u);
    expect(text(told)).not.toMatch(/rimandamel/u);
    expect(told.at(-1)).toMatchObject({ retry: clientId });
    const thread = await owner.retry(clientId, { text: 'Promemoria: chiamare il tecnico del forno giovedì.' });
    const read = await eventRow(clientId);
    expect(read).toMatchObject({ id: failed.id, status: 'done', media_id: failed.media_id });
    expect(read.transcript_status).not.toBe('errore_tecnico');
    expect(await stored()).toBe(objects + 1);
    expect(await events(clientId)).toBe(1);
    expect(thread.messages.filter((m) => m.key.startsWith(`${failed.id}:a`)).some((m) => m.retry)).toBe(false);
  });

  it('errore permanente del contenuto: nessuna ripresa offerta, perché rileggere lo stesso file non cambia nulla', async () => {
    const clientId = randomUUID();
    await owner.upload(png(7003 + Math.floor(Math.random() * 1e6)), 'vuota.png', 'image/png', { text: '' }, null, clientId);
    await drainWebBackground();
    const event = await eventRow(clientId);
    expect(event.status).toBe('done');
    expect(event.transcript_status).not.toBe('errore_tecnico');
    const told = (await owner.open()).messages.filter((m) => m.key.startsWith(`${event.id}:a`));
    expect(told.some((m) => m.retry)).toBe(false);
    // E la ripresa chiesta comunque (richiesta costruita a mano) non riapre l'evento.
    await owner.retry(clientId);
    expect(await eventRow(clientId)).toMatchObject({ id: event.id, status: 'done', reply: event.reply });
  });

  it('limiti dei file PRIMA di salvarli: né evento né oggetto nel deposito per un caricamento rifiutato', async () => {
    const objects = await stored();
    const overRate = randomUUID();
    owner.limits = { ratePerMinute: 0 };
    const a = await owner.upload(png(7004 + Math.floor(Math.random() * 1e6)), 'a.png', 'image/png', null, null, overRate);
    owner.limits = { mediaPerDay: 0 };
    const overDay = randomUUID();
    const b = await owner.upload(png(7005 + Math.floor(Math.random() * 1e6)), 'b.png', 'image/png', null, null, overDay);
    owner.limits = {};
    expect(a).toMatchObject({ ok: false, reason: 'error' });
    expect(b).toMatchObject({ ok: false, reason: 'error' });
    if (!b.ok && b.reason === 'error') expect(b.message).toMatch(/molti file oggi/u);
    expect(await events(overRate)).toBe(0);
    expect(await events(overDay)).toBe(0);
    expect(await stored()).toBe(objects);
  });

  it('una foto oltre il limite di lettura è rifiutata prima di salvarla: niente file che «Riprova» non potrebbe mai leggere', async () => {
    const objects = await stored();
    const clientId = randomUUID();
    const small = png(7900 + Math.floor(Math.random() * 1e6));
    // Un PNG con un blocco di dati immagine in più (IDAT) che lo porta oltre 8 MB.
    const pad = Buffer.alloc(8 * 1024 * 1024 + 64, 0x41);
    const head = Buffer.alloc(8); head.writeUInt32BE(pad.length, 0); head.write('IDAT', 4, 'ascii');
    const big = Buffer.concat([small.subarray(0, small.length - 12), head, pad, Buffer.alloc(4), small.subarray(small.length - 12)]);
    await expect(owner.upload(big, 'grande.png', 'image/png', null, null, clientId)).rejects.toThrow(/troppo grande/u);
    expect(await events(clientId)).toBe(0);
    expect(await stored()).toBe(objects);
  });

  it('un vocale oltre 4 MB è rifiutato prima di salvarlo, con il suo motivo (non quello della foto)', async () => {
    const objects = await stored();
    const clientId = randomUUID();
    const big = Buffer.concat([Buffer.from('OggS'), Buffer.alloc(4 * 1024 * 1024 + 16, 0)]);
    await expect(owner.upload(big, 'vocale.ogg', 'audio/ogg', null, null, clientId)).rejects.toThrow(/vocale è troppo grande/u);
    expect(await events(clientId)).toBe(0);
    expect(await stored()).toBe(objects);
  });

  it('la ripresa non attraversa le persone: il messaggio di un collega «non esiste»', async () => {
    const clientId = randomUUID();
    const broken = await failNextProcessing(w, w.ownerId);
    await owner.raw('quanto latte mi resta?', null, clientId);
    broken.mockRestore();
    const failed = await eventRow(clientId);
    expect(failed.status).toBe('failed');
    // Un collega della stessa pasticceria, con accesso valido (quello di prima è stato tolto nei casi sopra).
    const colleague = await addMember(w, 'baker', { link: false });
    await new Panel(colleague, w.chat).retry(clientId);
    expect((await eventRow(clientId)).status).toBe('failed');
    await owner.retry(clientId);
    expect((await eventRow(clientId)).status).toBe('done');
  });

  it('doppio tocco mentre la conferma è in corso: il pannello mostra l\'esito definitivo della STESSA proposta', async () => {
    const before = await stockOf(w, w.ingredients.zucchero);
    const reply = await owner.say('buttati 1 kg di zucchero');
    const id = button(reply, 'confirm');
    const [, proposalId, revision] = id.split(':');
    // La prima conferma è partita (da un altro tocco o da «Da confermare») e non ha ancora finito.
    expect(await repo.transitionProposal(proposalId, { status: 'open', revision: Number(revision) }, { status: 'applying' })).toBeTruthy();
    const second = await owner.tap(id);
    expect(text(second)).toMatch(/Sto già eseguendo questa operazione/u);
    // In corso: l'esito non c'è ancora, il pannello lo dice e continua a rileggere.
    expect(second[0].outcome).toMatchObject({ proposalId, status: 'applying' });
    expect(owner.thread.pending).toBe(true);
    // La prima conferma arriva in fondo (qui: dalla coda del sito, sulla stessa riga).
    expect(await repo.transitionProposal(proposalId, { status: 'applying', revision: Number(revision) }, { status: 'open' })).toBeTruthy();
    expect((await w.site(() => confirmFromSite(proposalId, Number(revision)))).outcome).toBe('applied');
    const thread = await owner.open();
    const same = thread.messages.find((m) => m.key === second[0].key);
    const row = await proposalRow(proposalId);
    expect(same?.outcome).toMatchObject({ proposalId, status: 'applied' });
    // La ricevuta mostrata è quella salvata sulla proposta, non un testo rifatto.
    expect(same?.outcome?.lines.slice(1)).toEqual(row.receipt?.lines);
    expect(thread.pending).toBe(false);
    expect(await stockOf(w, w.ingredients.zucchero)).toBe((before ?? 0) - 1);
  });

  it('operazione applicata ma risposta persa: il pannello verifica l\'esito, non invita a ripetere, e il movimento resta uno', async () => {
    const target = Math.round((await stockOf(w, w.ingredients.mandorle)) ?? 0) + 3;
    const moves = () => count(w, 'inventory_movements', (q) => q.eq('ingredient_product_id', w.ingredients.mandorle).eq('movement_type', 'manual_adjustment'));
    const reply = await owner.say(`ho contato ${target} kg di mandorle`);
    const id = button(reply, 'confirm');
    const proposalId = id.split(':')[1];
    const before = await moves();
    const real = inventory.adjustStockToCount;
    const spy = vi.spyOn(inventory, 'adjustStockToCount').mockImplementationOnce(async (input) => {
      await real(input);
      throw new Error('connessione chiusa prima della risposta');
    });
    const tapped = await owner.tap(id);
    expect(text(tapped)).toMatch(/Non ho ancora la conferma dell'esito/u);
    expect(text(tapped)).not.toMatch(/riprova|riscriv/iu);
    expect(await moves()).toBe(before + 1);
    expect((await proposalRow(proposalId)).status).toBe('applying');
    // Esito ancora incerto: il pannello chiede la VERIFICA della stessa proposta, non un nuovo messaggio.
    expect(tapped[0].outcome).toMatchObject({ proposalId, status: 'applying', verify: true });
    const verified = await w.site(() => verifyWebOutcome(proposalId));
    expect(verified.ok).toBe(true);
    if (!verified.ok) return;
    const same = verified.thread.messages.find((m) => m.key === tapped[0].key);
    expect(same?.outcome).toMatchObject({ proposalId, status: 'applied' });
    expect(same?.outcome?.lines.join(' ')).toMatch(/Mandorle: conteggio salvato/u);
    expect(spy).toHaveBeenCalledTimes(2);
    expect(await moves()).toBe(before + 1);
    expect(await stockOf(w, w.ingredients.mandorle)).toBe(target);
    spy.mockRestore();
  });

  it('la verifica dell\'esito non conferma una proposta aperta, e non vale per quella di un altro', async () => {
    const before = await stockOf(w, w.ingredients.latte);
    const reply = await owner.say('buttati 1 l di latte');
    const proposalId = button(reply, 'confirm').split(':')[1];
    await w.site(() => verifyWebOutcome(proposalId));
    const colleague = await addMember(w, 'baker', { link: false });
    await colleague.site(() => verifyWebOutcome(proposalId));
    expect((await proposalRow(proposalId)).status).toBe('open');
    expect(await stockOf(w, w.ingredients.latte)).toBe(before);
    await owner.tap(button(reply, 'cancel'));
  });
});

describe('vecchie proposte «receipts.receive_document» (prima della 100): l\'azione non nasce più, ma resta eseguibile', () => {
  const ddtText = (n: string) => [
    'MOLINO VERDI - Farine e zuccheri', 'Via Po 1, 10100 Torino - P.IVA 01234567890', '', 'DOCUMENTO DI TRASPORTO (DDT)', `Numero: ${n}    Data: 01/12/2026`,
    'Destinatario: Pasticceria Sintetica', '', 'RIGA  DESCRIZIONE                  QTA      PREZZO    TOTALE', '1     Farina 00                    25 kg    0,90      22,50', '', 'Totale merce: EUR 22,50',
  ];
  /** Una proposta come la creava il codice di prima della 100: stessa azione, stesso schema, nata da un documento vero. */
  const legacy = async (who: { userId: string; panel: Panel }, number: string) => {
    const clientId = randomUUID();
    const extract = vi.spyOn(pdfText, 'extractPdfText').mockResolvedValue(ddtText(number).join('\n'));
    await who.panel.upload(pdf(ddtText(number)), `ddt-${number}.pdf`, 'application/pdf', null, null, clientId);
    await drainWebBackground();
    extract.mockRestore();
    const { data: event } = await w.db.from('whatsapp_events').select('id, link_id').eq('wamid', `web:${who.userId}:${clientId}`).single();
    // Le scelte nate dalla lettura di adesso (pratica) si tolgono: resta solo la proposta di allora.
    await w.db.from('whatsapp_proposals').update({ status: 'superseded' }).eq('source_event_id', (event as { id: string }).id).eq('status', 'open');
    const payload = {
      supplierId: w.suppliers.molino, supplierSaid: null, number, date: '2026-12-01', orderId: null,
      lines: [{ code: null, description: 'Farina 00', quantity: 25, unit: 'kg', read: { quantity: 25, unit: 'kg' }, link: { kind: 'existing', productId: w.ingredients.farina } }],
    };
    return repo.insertProposal({
      organizationId: w.orgId, linkId: (event as { link_id: string }).link_id, userId: who.userId, kind: 'write', actionId: 'receipts.receive_document',
      payload: { draft: { actionId: 'receipts.receive_document', payload }, frame: null, notes: [], title: `Merce arrivata: DDT n. ${number} di Molino Verdi`, lines: ['Farina 00: 25 kg'], confirmLabel: 'Conferma' },
      summary: `Merce arrivata: DDT n. ${number} di Molino Verdi\nFarina 00: 25 kg`, sourceEventId: (event as { id: string }).id, expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
    });
  };
  const receipts = (number: string) => count(w, 'purchase_receipts', (q) => q.eq('organization_id', w.orgId).eq('ddt_number', number).neq('status', 'cancelled'));

  it('il pulsante di una vecchia proposta: prima rilegge e fa riconfermare, poi carica UNA volta; il vecchio pulsante non ripete', async () => {
    const farina = (await stockOf(w, w.ingredients.farina)) ?? 0;
    const proposal = await legacy({ userId: w.ownerId, panel: owner }, 'W-303');
    const old = `p:${proposal.id}:${proposal.revision}:confirm`;
    // Il vecchio riepilogo non si applica alla cieca: il gestionale si rilegge e il riepilogo aggiornato va riconfermato.
    const first = await owner.tap(old);
    expect(text(first)).toMatch(/non ho applicato la versione vecchia/u);
    expect(await stockOf(w, w.ingredients.farina)).toBe(farina);
    expect(await receipts('W-303')).toBe(0);
    const done = await owner.tap(button(first, 'confirm'));
    expect(text(done)).toMatch(/DDT n\. W-303 di Molino Verdi: merce registrata a magazzino/u);
    expect(await stockOf(w, w.ingredients.farina)).toBe(farina + 25);
    expect(await receipts('W-303')).toBe(1);
    // Vecchio pulsante e doppio tocco sul nuovo: nessun secondo carico.
    expect(text(await owner.tap(old))).toMatch(/Pulsante superato|Già fatto, non lo ripeto/u);
    expect(text(await owner.tap(button(first, 'confirm')))).toMatch(/Già fatto, non lo ripeto/u);
    expect(await stockOf(w, w.ingredients.farina)).toBe(farina + 25);
    expect(await receipts('W-303')).toBe(1);
  });

  it('ruolo di ADESSO e scadenza valgono anche per la vecchia proposta: chi consulta non carica, una scaduta non si conferma', async () => {
    const farina = await stockOf(w, w.ingredients.farina);
    const proposal = await legacy({ userId: w.ownerId, panel: owner }, 'W-304');
    // Scaduta (oltre i 30 minuti di ogni proposta): il pulsante lo dice e non fa nulla.
    await w.db.from('whatsapp_proposals').update({ expires_at: new Date(Date.now() - 60_000).toISOString() }).eq('id', proposal.id);
    expect(text(await owner.tap(`p:${proposal.id}:${proposal.revision}:confirm`))).toMatch(/scadut/u);
    // Di un'altra persona: il pulsante «non esiste»; di chi oggi consulta soltanto: rifiutata dal ruolo.
    const reader = await addMember(w, 'viewer', { link: false });
    const readerPanel = new Panel(reader, w.chat);
    await readerPanel.open();
    const fresh = await legacy({ userId: w.ownerId, panel: owner }, 'W-305');
    expect(text(await readerPanel.tap(`p:${fresh.id}:${fresh.revision}:confirm`))).not.toMatch(/registrata a magazzino/u);
    const link = await repo.findActiveLink({ channel: 'web', waUserId: `web:${reader.userId}`, waPhone: null });
    const theirs = await repo.insertProposal({
      organizationId: w.orgId, linkId: link!.id, userId: reader.userId, kind: 'write', actionId: 'receipts.receive_document',
      payload: fresh.payload, summary: fresh.summary, sourceEventId: null, expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
    });
    expect(text(await readerPanel.tap(`p:${theirs.id}:${theirs.revision}:confirm`))).not.toMatch(/registrata a magazzino/u);
    expect((await repo.getProposal(theirs.id))?.status).not.toBe('applied');
    expect(await stockOf(w, w.ingredients.farina)).toBe(farina);
    expect(await receipts('W-304')).toBe(0);
    expect(await receipts('W-305')).toBe(0);
    await owner.tap(`p:${fresh.id}:${fresh.revision}:cancel`);
    expect((await repo.getProposal(fresh.id))?.status).toBe('cancelled');
  });
});

describe('equivalenti sul sito dei collaudi del canale che dipendono dal trasporto', () => {
  const eventOf = async (userId: string, clientId: string) => {
    const { data } = await w.db.from('whatsapp_events').select('id, status, transcript, transcript_status, reply').eq('wamid', `web:${userId}:${clientId}`).single();
    return data as { id: string; status: string; transcript: Record<string, unknown> | null; transcript_status: string | null; reply: { body: string }[] | null };
  };
  const proposalsOf = (userId: string, status: string) => count(w, 'whatsapp_proposals', (q) => q.eq('user_id', userId).eq('status', status));
  const lastProposal = async (userId: string) => (await w.db.from('whatsapp_proposals').select('id, status, error').eq('user_id', userId).order('created_at', { ascending: false }).limit(1).single()).data as { id: string; status: string; error: string | null };
  const adjustments = (ingredientId: string) => count(w, 'inventory_movements', (q) => q.eq('ingredient_product_id', ingredientId).eq('movement_type', 'manual_adjustment'));
  const rejoin = async (userId: string) => expect((await w.db.from('org_members').insert({ organization_id: w.orgId, user_id: userId, role: 'baker' })).error).toBeNull();

  it('rimosso mentre la foto è in lettura: ciò che è stato letto non entra nella conversazione, nemmeno dopo il rientro (18·13)', async () => {
    const m = await addMember(w, 'baker', { link: false });
    const mine = new Panel(m, w.chat);
    await mine.open();
    let release!: () => void;
    w.chat.mimoGate = new Promise<void>((resolve) => { release = resolve; });
    const calls = w.chat.mimoCalls;
    const clientId = randomUUID();
    await mine.upload(png(8101 + Math.floor(Math.random() * 1e6)), 'listino.png', 'image/png', { text: 'Listino riservato del fornitore: Burro 10 kg 8,50' }, null, clientId);
    await vi.waitFor(() => expect(w.chat.mimoCalls).toBe(calls + 1), { timeout: 10_000 });
    await w.site(() => team.removeMember({ userId: m.userId }));
    release();
    await drainWebBackground();
    w.chat.mimoGate = null;
    // Recupero e permessi: la lettura finita dopo la rimozione non lascia né testo né proposte.
    const event = await eventOf(m.userId, clientId);
    expect(JSON.stringify(event.reply)).not.toMatch(/Listino|riservato|8,50/u);
    expect(await proposalsOf(m.userId, 'open')).toBe(0);
    expect(await webLinks(w, m.userId)).toBe(0);
    // Identità: la sessione non ha più una pasticceria, il pannello non si apre.
    await expect(mine.open()).rejects.toThrow();
    // Riammessa: la conversazione ricomincia vuota, quella di prima non si rilegge.
    await rejoin(m.userId);
    const back = await new Panel(m, w.chat).open();
    expect(back.messages).toEqual([]);
    expect(JSON.stringify(back)).not.toMatch(/Listino|riservato|8,50/u);
  });

  it('conferma rimasta a metà, poi rimozione: nessuna ripetizione, esito dichiarato non verificato; al rientro non riparte (18·13)', async () => {
    const m = await addMember(w, 'baker', { link: false });
    const mine = new Panel(m, w.chat);
    const before = await adjustments(w.ingredients.mandorle);
    const stock = await stockOf(w, w.ingredients.mandorle);
    const target = Math.round(stock ?? 0) + 4;
    const reply = await mine.say(`ho contato ${target} kg di mandorle`);
    const id = button(reply, 'confirm');
    const spy = vi.spyOn(inventory, 'adjustStockToCount').mockImplementationOnce(async () => { throw new Error('socket hang up'); });
    expect(text(await mine.tap(id))).toMatch(/Non ho ancora la conferma dell'esito/u);
    expect((await lastProposal(m.userId)).status).toBe('applying');
    await w.site(() => team.removeMember({ userId: m.userId }));
    const closed = await lastProposal(m.userId);
    expect(closed.status).toBe('failed');
    expect(closed.error).toMatch(/Esito non verificato/u);
    await expect(mine.rawTap(id)).rejects.toThrow();
    await expect(m.site(() => verifyWebOutcome(closed.id))).rejects.toThrow();
    // Riammessa: nuova conversazione; la vecchia conferma non riparte né da sola, né dal vecchio pulsante, né dalla verifica.
    await rejoin(m.userId);
    const again = new Panel(m, w.chat);
    expect((await again.open()).messages).toEqual([]);
    const next = text(await again.say('quanto burro mi resta?'));
    expect(next).toMatch(/Burro/u);
    expect(next).not.toMatch(/una volta sola|conteggio salvato/u);
    expect(text(await again.tap(id))).not.toMatch(/conteggio salvato/u);
    await m.site(() => verifyWebOutcome(closed.id));
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
    expect(await adjustments(w.ingredients.mandorle)).toBe(before);
    expect(await stockOf(w, w.ingredients.mandorle)).toBe(stock);
    expect((await lastProposal(m.userId)).status).toBe('failed');
  });

  it('conferma rimasta a metà, poi declassamento: la verifica dal pannello non scrive con i privilegi di prima (18·13)', async () => {
    const m = await addMember(w, 'baker', { link: false });
    const mine = new Panel(m, w.chat);
    const before = await adjustments(w.ingredients.mandorle);
    const stock = await stockOf(w, w.ingredients.mandorle);
    const reply = await mine.say(`ho contato ${Math.round(stock ?? 0) + 5} kg di mandorle`);
    const id = button(reply, 'confirm');
    const spy = vi.spyOn(inventory, 'adjustStockToCount').mockImplementationOnce(async () => { throw new Error('socket hang up'); });
    const tapped = await mine.tap(id);
    expect(tapped[0].outcome).toMatchObject({ status: 'applying', verify: true });
    await w.site(() => team.setMemberRole({ userId: m.userId, role: 'viewer' }));
    const verified = await m.site(() => verifyWebOutcome(id.split(':')[1]));
    expect(verified.ok).toBe(true);
    if (!verified.ok) return;
    const outcome = verified.thread.messages.find((x) => x.key === tapped[0].key)?.outcome;
    // Con il ruolo di ADESSO la scrittura è rifiutata: l'esito lo dice sulla stessa proposta, senza ripeterla.
    expect(outcome?.status).toBe('failed');
    expect(outcome?.lines.join(' ')).toMatch(/non risulta registrata/u);
    expect(outcome?.lines.join(' ')).toMatch(/sola lettura/u);
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
    expect((await lastProposal(m.userId)).status).toBe('failed');
    expect(text(await mine.tap(id))).not.toMatch(/conteggio salvato/u);
    expect(await adjustments(w.ingredients.mandorle)).toBe(before);
    expect(await stockOf(w, w.ingredients.mandorle)).toBe(stock);
  });

  it('il ruolo è quello di ADESSO anche in salita: da sola lettura a collaboratore la nuova proposta si applica (01)', async () => {
    const m = await addMember(w, 'viewer', { link: false });
    const mine = new Panel(m, w.chat);
    const stock = await stockOf(w, w.ingredients.latte);
    const refused = await mine.say('buttati 1 l di latte');
    expect(refused.flatMap((x) => x.buttons ?? []).filter((b) => b.id.endsWith(':confirm'))).toEqual([]);
    await w.site(() => team.setMemberRole({ userId: m.userId, role: 'baker' }));
    expect((await mine.open()).role).toBe('baker');
    const reply = await mine.say('buttati 1 l di latte');
    await mine.tap(button(reply, 'confirm'));
    expect(await stockOf(w, w.ingredients.latte)).toBe((stock ?? 0) - 1);
    const { data } = await w.db.from('inventory_movements').select('performed_by').eq('ingredient_product_id', w.ingredients.latte).order('created_at', { ascending: false }).limit(1).single();
    expect((data as { performed_by: string }).performed_by).toBe(m.userId);
  });

  it('sito e Telegram della stessa persona: due collegamenti distinti, bozze separate nei due versi, stessi dati (18·15)', async () => {
    const { data } = await w.db.from('whatsapp_links').select('channel, wa_user_id').eq('user_id', w.ownerId).eq('status', 'active');
    const links = (data ?? []) as { channel: string; wa_user_id: string }[];
    expect(links.map((l) => l.channel).sort()).toEqual(['telegram', 'web']);
    expect(links.find((l) => l.channel === 'web')!.wa_user_id).toBe(`web:${w.ownerId}`);
    expect(links.find((l) => l.channel === 'telegram')!.wa_user_id).toBe(`telegram:${TG}`);
    const before = await adjustments(w.ingredients.zucchero);
    const stock = await stockOf(w, w.ingredients.zucchero);
    // Bozza aperta sul sito: da Telegram non si conferma e non si vede.
    const viaSite = await owner.say(`ho contato ${Math.round(stock ?? 0) + 2} kg di zucchero`);
    expect(tgText(await tg.tap(button(viaSite, 'confirm')))).toMatch(/non è valido/u);
    expect(tgText(await tg.say('ok'))).not.toMatch(/[Zz]ucchero|conteggio/u);
    // Bozza aperta su Telegram: dal sito (pannello) non si conferma.
    const viaTelegram = await tg.say(`ho contato ${Math.round(stock ?? 0) + 3} kg di zucchero`);
    expect(text(await owner.tap(tgVerb(viaTelegram, 'confirm')))).toMatch(/non è valido/u);
    expect(await adjustments(w.ingredients.zucchero)).toBe(before);
    // Ogni superficie chiude la propria.
    await owner.tap(button(viaSite, 'cancel'));
    expect(tgText(await tg.tap(tgVerb(viaTelegram, 'confirm')))).toMatch(/conteggio salvato/u);
    expect(await stockOf(w, w.ingredients.zucchero)).toBe(Math.round(stock ?? 0) + 3);
    expect(await adjustments(w.ingredients.zucchero)).toBe(before + 1);
  });

  it('file non più scaricabile: nessuna lettura, nessun dato inventato, e la ripresa resta offerta (07)', async () => {
    // Una persona con la conversazione vuota: il messaggio resta fra gli ultimi che il pannello mostra.
    const m = await addMember(w, 'baker', { link: false });
    const mine = new Panel(m, w.chat);
    await mine.open();
    const link = await repo.findActiveLink({ channel: 'web', waUserId: `web:${m.userId}`, waPhone: null });
    const clientId = randomUUID();
    const calls = w.chat.mimoCalls;
    const { error } = await w.db.from('whatsapp_events').insert({
      wamid: `web:${m.userId}:${clientId}`, link_id: link!.id, organization_id: w.orgId, kind: 'image',
      media_id: `${w.orgId}/${m.userId}/${clientId}.png`, media_mime: 'image/png',
      transcript: { acquired: { caption: null, filename: 'sparita.png' } }, created_at: new Date(Date.now() - 5 * 60_000).toISOString(),
    });
    expect(error).toBeNull();
    const proposals = await proposalsOf(m.userId, 'open');
    expect((await sweepWeb({ mimo: w.chat.deps().mimo, ratePerMinute: 100_000 })).resumed).toBe(1);
    const event = await eventOf(m.userId, clientId);
    expect(event).toMatchObject({ status: 'done', transcript_status: 'errore_tecnico' });
    expect(event.reply?.map((r) => r.body).join(' ')).toMatch(/Non riesco a scaricare la foto/u);
    expect(w.chat.mimoCalls).toBe(calls);
    expect(await proposalsOf(m.userId, 'open')).toBe(proposals);
    const told = (await mine.open()).messages.filter((x) => x.key.startsWith(`${event.id}:a`));
    expect(told.at(-1)?.retry).toBe(clientId);
    expect(text(told)).not.toMatch(/WhatsApp/u);
  });
  it('il filo delle domande: sull\'evento resta l\'azione con i suoi parametri (più il testo, che sul sito È la conversazione); dopo dieci minuti scade (21·2)', async () => {
    const m = await addMember(w, 'baker', { link: false });
    const mine = new Panel(m, w.chat);
    const clientId = randomUUID();
    await mine.say('che cosa mi manca per la crostata?', null, clientId);
    const { transcript } = await eventOf(m.userId, clientId);
    // Stesso filo di WhatsApp e Telegram: azione, parametri, persona. In più solo ciò che la persona ha scritto.
    expect(transcript?.topic).toEqual({ actionId: 'production.coverage', payload: { items: [{ recipeId: w.recipes.crostata, batches: 1 }] }, userId: m.userId });
    expect(Object.keys(transcript ?? {}).sort()).toEqual(['acquired', 'topic']);
    const link = await repo.findActiveLink({ channel: 'web', waUserId: `web:${m.userId}`, waPhone: null });
    const age = async (minutes: number) => {
      const { data } = await w.db.from('whatsapp_events').select('id, created_at').eq('link_id', link!.id);
      for (const row of (data ?? []) as { id: string; created_at: string }[]) {
        await w.db.from('whatsapp_events').update({ created_at: new Date(new Date(row.created_at).getTime() - minutes * 60_000).toISOString() }).eq('id', row.id);
      }
    };
    await age(9);
    expect(text(await mine.say('e per 3 infornate?'))).toMatch(/Crostata, 3 dosi/u);
    await age(11);
    const late = text(await mine.say('E per la crostata?'));
    expect(late).toMatch(/non ho una domanda recente a cui collegarla/u);
    expect(late).not.toMatch(/Crostata, 1 dose/u);
  });

  it('con Claude: lo stesso invio rimandato (anche insieme, anche dopo un\'interruzione) costa una sola chiamata e riusa la riformulazione salvata (32)', async () => {
    const m = await addMember(w, 'baker', { link: false });
    const mine = new Panel(m, w.chat);
    const calls: Anthropic.MessageCreateParamsNonStreaming[] = [];
    mine.claude = {
      ...claudeDepsFromEnv({} as NodeJS.ProcessEnv), phraseProvider: 'claude', phraseModel: 'claude-sonnet-5-5',
      create: async (request) => {
        calls.push(request);
        await new Promise((resolve) => setTimeout(resolve, 300));
        return {
          id: 'msg_sintetico', type: 'message', role: 'assistant', model: 'claude-sonnet-5-5', stop_reason: 'end_turn', stop_sequence: null,
          content: [{ type: 'text', text: JSON.stringify({ tipo: 'domanda', frase: 'cosa è sotto scorta?' }), citations: null }], usage: { input_tokens: 1000, output_tokens: 50 },
        } as unknown as Anthropic.Message;
      },
    };
    const said = 'fammi il punto sulle scorte';
    const clientId = randomUUID();
    // Due invii identici insieme (risposta persa e ritentativo), poi un terzo.
    await Promise.all([mine.raw(said, null, clientId), mine.raw(said, null, clientId)]);
    await mine.raw(said, null, clientId);
    expect(calls).toHaveLength(1);
    const thread = await mine.open();
    expect(thread.messages.filter((x) => x.clientId === clientId)).toHaveLength(1);
    expect(thread.messages.filter((x) => x.from === 'agent' && x.body.includes('Ho capito: «cosa è sotto scorta?»'))).toHaveLength(1);
    const event = await eventOf(m.userId, clientId);
    expect(event.transcript?.rephrase).toMatchObject({ outcome: 'riformulata', model: 'claude-sonnet-5-5', inputTokens: 1000, outputTokens: 50 });
    expect((event.transcript?.rephrase as { of: string }).of).toMatch(/^[0-9a-f]{64}$/u);
    // Sul sito il testo scritto resta sull'evento (è la conversazione): solo lì, non nella riformulazione né nel filo.
    expect(Object.keys(event.transcript ?? {}).sort()).toEqual(['acquired', 'rephrase', 'topic']);
    expect(JSON.stringify({ rephrase: event.transcript?.rephrase, topic: event.transcript?.topic })).not.toContain(said);
    // Interruzione: evento fermo e ripreso dal recupero → la riformulazione salvata si riusa, nessuna seconda chiamata.
    const old = new Date(Date.now() - 10 * 60_000).toISOString();
    await w.db.from('whatsapp_events').update({ status: 'received', created_at: old, processed_at: old, reply: null, reply_sent: false }).eq('id', event.id);
    expect((await sweepWeb({ mimo: w.chat.deps().mimo, claude: mine.claude, ratePerMinute: 100_000 })).resumed).toBe(1);
    const again = await eventOf(m.userId, clientId);
    expect(again.status).toBe('done');
    expect(again.reply?.map((r) => r.body).join(' ')).toContain('Ho capito: «cosa è sotto scorta?»');
    expect(calls).toHaveLength(1);
  });

  it('il titolare non «scollega» la chat del sito di un collega: chiusa per id, le proposte sono revocate, nulla si scrive e la conversazione riparte vuota (18·16–17, 11, 24)', async () => {
    const m = await addMember(w, 'baker', { link: false });
    const mine = new Panel(m, w.chat);
    const stock = await stockOf(w, w.ingredients.burro);
    const reply = await mine.say('buttati 1 kg di burro');
    const id = button(reply, 'confirm');
    // L'elenco delle persone non mostra la chat del sito come collegamento da chiudere.
    const overview = await w.site(() => team.getTeamOverview());
    expect(overview.members.find((x) => x.userId === m.userId)?.links).toEqual([]);
    const link = await repo.findActiveLink({ channel: 'web', waUserId: `web:${m.userId}`, waPhone: null });
    await w.site(() => team.revokeMemberLink({ linkId: link!.id }));
    expect((await lastProposal(m.userId)).status).toBe('revoked');
    // La persona è ancora nella pasticceria: riapre il pannello e trova una conversazione nuova; il vecchio pulsante non vale.
    const fresh = new Panel(m, w.chat);
    expect((await fresh.open()).messages).toEqual([]);
    expect(text(await fresh.tap(id))).toMatch(/non è (?:più )?valido|non vale più/u);
    expect(await stockOf(w, w.ingredients.burro)).toBe(stock);
    expect(await webLinks(w, m.userId)).toBe(1);
  });
});

describe('nessuna regressione per Telegram', () => {
  it('Telegram continua a rispondere e a confermare come prima, senza giorno della pagina', async () => {
    const D = day(7);
    const reply = await tg.say(`il ${D.slice(8, 10)}/${D.slice(5, 7)} facciamo 40 brioche`);
    await tg.tap(tgVerb(reply, 'confirm'));
    expect(await plansOn(w, D)).toEqual(['2']);
    expect(await production.getPlanForDate(D).catch(() => null)).toBeNull();
  });
});

// ── Due persone, lo stesso browser ──────────────────────────────────────────────────────────────────────────
// X ha il pannello aperto; poi nello stesso browser la sessione diventa di Y (un'altra scheda, un tablet condiviso).
// Ciò che il pannello di X aveva in sospeso arriva al server con la sessione di Y. Si prova che: (1) con la chiave
// del pannello il server non acquisisce nulla; (2) anche senza chiave (richiesta costruita a mano) pulsanti,
// verifiche e file di X non producono effetti né compaiono a Y; (3) una richiesta di X ancora in elaborazione non
// lascia nulla nella conversazione di Y.
describe('due persone nello stesso browser: nulla attraversa', () => {
  let x: Panel;
  let y: Panel;
  let yMember: Member;
  let viewerX = '';
  const deps = (): WebDeps => ({ mimo: w.chat.deps().mimo, ratePerMinute: 100_000, mediaPerDay: 100_000 });
  const eventsOf = (userId: string) => count(w, 'whatsapp_events', (q) => q.like('wamid', `web:${userId}:%`));
  const filesOf = async (userId: string) => (await w.db.storage.from('agent-media').list(`${w.orgId}/${userId}`, { limit: 1000 })).data?.length ?? 0;
  const eventOf = async (userId: string, clientId: string) =>
    (await w.db.from('whatsapp_events').select('id, status, media_id, reply').eq('wamid', `web:${userId}:${clientId}`).maybeSingle()).data as { id: string; status: string; media_id: string | null; reply: { body: string }[] | null } | null;
  const proposal = async (id: string) => (await w.db.from('whatsapp_proposals').select('status, user_id').eq('id', id).single()).data as { status: string; user_id: string };
  const upload = (who: Site, clientId: string, viewer: string | null) => {
    const form = new FormData();
    form.set('file', new File([new Uint8Array(png(9100 + Math.floor(Math.random() * 1e6)))], 'foto.png', { type: 'image/png' }));
    form.set('clientId', clientId);
    if (viewer) form.set('viewer', viewer);
    return who.site(() => uploadWebMedia(form, deps()));
  };

  beforeAll(async () => {
    await drainWebBackground();
    x = owner;
    yMember = await addMember(w, 'baker', { link: false });
    y = new Panel(yMember, w.chat);
    viewerX = (await x.open()).viewer;
  });

  it('la chiave del pannello è di QUELLA persona in QUELLA pasticceria, e non dice chi è', async () => {
    const viewerY = (await y.open()).viewer;
    expect(viewerX).toMatch(/^[0-9a-f]{24}$/u);
    expect(viewerY).toMatch(/^[0-9a-f]{24}$/u);
    expect(viewerY).not.toBe(viewerX);
    expect(viewerX).toBe(viewerKey({ userId: w.ownerId, organizationId: w.orgId }));
    // Stessa persona, altra pasticceria: i non inviati della prima non compaiono nella seconda.
    expect(viewerKey({ userId: w.ownerId, organizationId: other.orgId })).not.toBe(viewerX);
    expect(viewerX).not.toContain(w.ownerId.slice(0, 8));
  });

  it('ciò che il pannello di X aveva in sospeso, mandato con la sessione di Y: il server non acquisisce, non riprende, non verifica', async () => {
    const zucchero = await stockOf(w, w.ingredients.zucchero);
    const mandorle = await stockOf(w, w.ingredients.mandorle);
    // X: una proposta aperta, un messaggio fallito da riprendere, una conferma rimasta «in applicazione».
    const open = button(await x.say('buttati 1 kg di zucchero'), 'confirm');
    const openId = open.split(':')[1];
    const failedId = randomUUID();
    const broken = await failNextProcessing(w, w.ownerId);
    await x.raw('quanto latte mi resta?', null, failedId);
    broken.mockRestore();
    expect((await eventOf(w.ownerId, failedId))?.status).toBe('failed');
    const stuck = button(await x.say('buttati 1 kg di mandorle'), 'confirm');
    const [, stuckId, stuckRevision] = stuck.split(':');
    expect(await repo.transitionProposal(stuckId, { status: 'open', revision: Number(stuckRevision) }, { status: 'applying' })).toBeTruthy();

    const eventsY = await eventsOf(yMember.userId);
    const filesY = await filesOf(yMember.userId);
    const eventsX = await eventsOf(w.ownerId);
    const refused = { ok: false, reason: 'identity_changed' };
    // Il testo che X non era riuscito a mandare, il suo tocco su «Conferma», il suo file, la sua ripresa, la sua verifica.
    expect(await yMember.site(() => sendWebMessage({ kind: 'text', clientId: randomUUID(), text: 'buttati 5 kg di zucchero', viewer: viewerX }, deps()))).toMatchObject(refused);
    expect(await yMember.site(() => sendWebMessage({ kind: 'button', clientId: randomUUID(), buttonId: open, viewer: viewerX }, deps()))).toMatchObject(refused);
    expect(await upload(yMember, randomUUID(), viewerX)).toMatchObject(refused);
    expect(await yMember.site(() => retryWebMessage(failedId, deps(), viewerX))).toMatchObject(refused);
    expect(await yMember.site(() => verifyWebOutcome(stuckId, viewerX))).toMatchObject(refused);
    await drainWebBackground();
    // Nulla per Y, nulla di nuovo per X, nessuna scrittura.
    expect(await eventsOf(yMember.userId)).toBe(eventsY);
    expect(await filesOf(yMember.userId)).toBe(filesY);
    expect(await eventsOf(w.ownerId)).toBe(eventsX);
    expect((await proposal(openId)).status).toBe('open');
    expect((await proposal(stuckId)).status).toBe('applying');
    expect((await eventOf(w.ownerId, failedId))?.status).toBe('failed');
    expect(await stockOf(w, w.ingredients.zucchero)).toBe(zucchero);
    expect(await stockOf(w, w.ingredients.mandorle)).toBe(mandorle);
    // Con la propria chiave Y lavora normalmente: il rifiuto riguarda solo la chiave di un altro.
    const mine = await yMember.site(() => sendWebMessage({ kind: 'text', clientId: randomUUID(), text: 'quanto burro mi resta?', viewer: y.thread.viewer }, deps()));
    expect(mine.ok).toBe(true);
    // Si rimette a posto ciò che è servito: la conferma ferma torna aperta e X la annulla insieme all'altra.
    expect(await repo.transitionProposal(stuckId, { status: 'applying', revision: Number(stuckRevision) }, { status: 'open' })).toBeTruthy();
    await x.open();
  });

  it('senza la chiave (richiesta costruita a mano): pulsante, verifica, ripresa e file di X non valgono per Y e non gli compaiono', async () => {
    const zucchero = await stockOf(w, w.ingredients.zucchero);
    const reply = await x.say('buttati 2 kg di zucchero');
    const confirm = button(reply, 'confirm');
    const [, proposalId, revision] = confirm.split(':');
    // Un file di X già acquisito e una sua conferma «in applicazione».
    const photoId = randomUUID();
    expect((await x.upload(png(9300 + Math.floor(Math.random() * 1e6)), 'bolla-di-x.png', 'image/png', { fail: 'http' }, 'bolla riservata di x', photoId)).ok).toBe(true);
    await drainWebBackground();
    const photoX = await eventOf(w.ownerId, photoId);
    const filesX = await filesOf(w.ownerId);
    const failedId = randomUUID();
    const broken = await failNextProcessing(w, w.ownerId);
    await x.raw('quanto zucchero mi resta?', null, failedId);
    broken.mockRestore();

    const tapped = await y.rawTap(confirm);
    expect(tapped.ok).toBe(true);
    expect((await proposal(proposalId)).status).toBe('open');
    expect(await repo.transitionProposal(proposalId, { status: 'open', revision: Number(revision) }, { status: 'applying' })).toBeTruthy();
    await yMember.site(() => verifyWebOutcome(proposalId));
    expect((await proposal(proposalId)).status).toBe('applying');
    expect(await repo.transitionProposal(proposalId, { status: 'applying', revision: Number(revision) }, { status: 'open' })).toBeTruthy();
    await yMember.site(() => retryWebMessage(failedId, deps()));
    expect((await eventOf(w.ownerId, failedId))?.status).toBe('failed');
    // La stessa chiave d'invio di X, con la sessione di Y: è un invio di Y, in una cartella di Y; quello di X non si tocca.
    expect((await upload(yMember, photoId, null)).ok).toBe(true);
    await drainWebBackground();
    expect(await eventOf(w.ownerId, photoId)).toEqual(photoX);
    expect(await filesOf(w.ownerId)).toBe(filesX);
    expect((await eventOf(yMember.userId, photoId))?.media_id).toMatch(new RegExp(`^${w.orgId}/${yMember.userId}/`, 'u'));
    expect(await stockOf(w, w.ingredients.zucchero)).toBe(zucchero);
    // Ciò che Y vede: solo la sua conversazione. Né testi, né nomi di file, né proposte, né esiti di X.
    const seen = JSON.stringify(await y.open());
    const xEvents = (await w.db.from('whatsapp_events').select('id').like('wamid', `web:${w.ownerId}:%`)).data as { id: string }[];
    expect(seen).not.toMatch(/bolla-di-x|bolla riservata di x|buttati 2 kg/u);
    expect(seen).not.toContain(proposalId);
    for (const e of xEvents) expect(seen).not.toContain(e.id);
    expect(y.thread.viewer).not.toBe(viewerX);
    // Le proposte aperte di X non contano fra quelle «altrove» di Y.
    expect(y.thread.elsewhere).toBe(0);
  });

  it('richiesta di X ancora in elaborazione mentre Y apre e scrive: la risposta resta sull\'evento di X, a Y non arriva nulla', async () => {
    await drainWebBackground();
    const { data } = await w.db.from('whatsapp_links').select('id').eq('user_id', w.ownerId).eq('organization_id', w.orgId).eq('channel', 'web').eq('status', 'active').single();
    const linkX = (data as { id: string }).id;
    const real = repo.expireProposals;
    let release = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let entered = () => {};
    const inFlight = new Promise<void>((resolve) => { entered = resolve; });
    const held = vi.spyOn(repo, 'expireProposals').mockImplementation(async (id: string) => {
      if (id === linkX) { entered(); await gate; }
      return real(id);
    });
    const clientId = randomUUID();
    const pending = x.raw('quanto zucchero mi resta?', null, clientId);
    await inFlight;
    // X è «in volo»: acquisito, non ancora risposto. Intanto la sessione è di Y.
    expect((await eventOf(w.ownerId, clientId))?.status).not.toBe('done');
    const during = await y.open();
    expect(during.pending).toBe(false);
    expect(JSON.stringify(during)).not.toMatch(/ucchero/u);
    const answer = await y.say('quanto burro mi resta?');
    expect(text(answer)).toMatch(/Burro/u);
    expect(text(answer)).not.toMatch(/ucchero/u);
    release();
    const done = await pending;
    held.mockRestore();
    // La risposta alla richiesta di X: nella conversazione di X (la sua chiave), salvata sul suo evento.
    expect(done.ok).toBe(true);
    if (done.ok) {
      expect(done.thread.viewer).toBe(viewerX);
      expect(JSON.stringify(done.thread)).toMatch(/Zucchero/u);
    }
    const row = await eventOf(w.ownerId, clientId);
    expect(row?.status).toBe('done');
    expect(row?.reply?.map((r) => r.body).join(' ')).toMatch(/Zucchero/u);
    const after = await y.open();
    expect(JSON.stringify(after)).not.toMatch(/ucchero/u);
    expect(JSON.stringify(after)).not.toContain(row!.id);
    expect(after.viewer).not.toBe(viewerX);
  });
});
