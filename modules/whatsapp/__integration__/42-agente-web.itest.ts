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
import * as production from '@/modules/production/service';
import { opusSeconds } from '../audio';
import { claudeDepsFromEnv, type ClaudeDeps } from '../claude';
import * as repo from '../repository';
import { confirmFromSite, listMyProposals } from '../site';
import { drainWebBackground, openWebThread, sendWebMessage, sweepWeb, uploadWebMedia, type WebDeps } from '../web';
import { forSite } from '../web-thread';
import type { WebAgentContext, WebMessage, WebResult, WebThread } from '../web-types';
import { TelegramTestChat, tgText, tgVerb } from './telegram-chat';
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
  private deps(): WebDeps { return { mimo: this.engine.deps().mimo, ratePerMinute: 100_000, ...(this.claude ? { claude: this.claude } : {}) }; }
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
    expect(plain(text(b))).toBe(plain(tgText(a)));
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
    const said = 'fammi vedere entrate e uscite del burro';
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

describe('nessuna regressione per Telegram', () => {
  it('Telegram continua a rispondere e a confermare come prima, senza giorno della pagina', async () => {
    const D = day(7);
    const reply = await tg.say(`il ${D.slice(8, 10)}/${D.slice(5, 7)} facciamo 40 brioche`);
    await tg.tap(tgVerb(reply, 'confirm'));
    expect(await plansOn(w, D)).toEqual(['2']);
    expect(await production.getPlanForDate(D).catch(() => null)).toBeNull();
  });
});
