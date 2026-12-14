// =============================================================================
// modules/whatsapp/web.ts — la chat dell'agente nel sito: un TERZO canale dello stesso motore.
//
// «Chiedi all'agente» apre una conversazione con il motore di WhatsApp e Telegram (`engine.ts`): stesso
// interprete, stesso registro delle azioni, stessi servizi di dominio, stessa lettura dei media, stessa conferma
// (`settle.ts`). Qui c'è solo l'adattatore, come `telegram.ts` per Telegram:
//   • IDENTITÀ — la sessione del sito (`requireSession`): persona, pasticceria e ruolo si leggono sul server.
//     La conversazione è il collegamento `web` della persona (migration 101), creato dal server alla prima
//     apertura: nessun numero, nessun codice, nessun collegamento Telegram. Dal browser non arriva mai
//     un'identità: solo testo, id di un pulsante, un file e il contesto della pagina, che il server verifica.
//   • INGRESSO — ogni messaggio (testo, tocco, foto, PDF, vocale) si ACQUISISCE prima di elaborarlo
//     (`acquireInbound`): l'evento è nel database con ciò che serve a rielaborarlo. Sul sito nessuno riconsegna
//     un messaggio come fa Telegram, quindi il recupero (`sweepWeb`) legge solo il database, come per i media
//     di Telegram. Testo e tocchi si elaborano nella stessa richiesta; i media dopo la risposta (`after`).
//   • USCITA — il motore salva la risposta sull'evento PRIMA di consegnarla (`finish`): il pannello la legge
//     da lì (`web-thread.ts`). Il trasporto quindi non invia nulla, e niente passa a Telegram o WhatsApp.
//   • MEDIA — nel bucket privato `agent-media` (solo service role), dopo `prepareUpload` (magic byte, metadati
//     delle foto rimossi). Il motore li riscarica da lì per leggerli e per archiviarli alla conferma.
// Le operazioni girano come la persona (`runAsMember`, claim del canale): RLS, ruoli e i due divieti del canale
// (fornitori, impostazioni) valgono identici.
// =============================================================================
import 'server-only';
import { createHash } from 'node:crypto';
import { after } from 'next/server';
import { z } from 'zod';
import { AuthError, BusinessRuleError } from '@/lib/errors';
import { createAdminClient } from '@/lib/supabase/admin';
import { prepareUpload } from '@/lib/upload-validation';
import { requireSession } from '@/modules/identity/service';
import { getPlan } from '@/modules/production/service';
import { getAccountType } from '@/modules/identity/workspace';
import { opusSeconds } from './audio';
import { analyticsAllowed, analyticsAudience } from './analytics-access';
import { claudeDepsFromEnv } from './claude';
import { READERS } from './contract';
import { acquireInbound, expireAcquired, processAcquired, retryConcluded, type EngineDeps } from './engine';
import { formatDate, romeDay } from './language';
import type { Inbound, Transport } from './meta';
import { mimoDepsFromEnv } from './mimo';
import * as repo from './repository';
import { parseButtonId } from './render';
import { isChannelSessionConfigured } from './session';
import { isInterrupted } from './settle';
import { confirmFromSite } from './site';
import { checkContextDay, confirmedProposal, threadMessages, type ThreadProposal } from './web-thread';
import { isWebm, webmOpusToOgg } from './webm-opus';
import { webQuestion } from './web-question';
import type { WebAgentContext, WebQuestionRef, WebResult, WebSend, WebThread } from './web-types';

const BUCKET = 'agent-media';
const THREAD_EVENTS = 40;
const MAX_TEXT = 2000;
const MAX_AUDIO_BYTES = 4 * 1024 * 1024;
/** Lo stesso limite con cui il motore legge una foto (`engine.ts`). */
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
/** Chi elabora un messaggio del sito lo tiene per questo tempo; poi il recupero lo riprende. */
export const WEB_LEASE_MS = 150_000;
const RESUME_GRACE_MS = 45_000;
const GIVE_UP_MS = 30 * 60_000;
const SWEEP_WINDOW_MS = 2 * 60 * 60_000;
/** Lo stesso tetto del motore (20 messaggi al minuto), verificato PRIMA di acquisire: il messaggio resta a chi scrive. */
const RATE_PER_MINUTE = 20;
/** File per persona nelle 24 ore: con 10 MB a file, al più 600 MB al giorno per persona nel deposito dell'agente. */
export const WEB_MEDIA_PER_DAY = 60;
const TOO_MANY = 'Troppi messaggi in un minuto: aspetta un momento e riprova. Il messaggio resta qui.';
const TOO_MANY_FILES = 'Hai già mandato molti file oggi da qui: per altri documenti usa Magazzino › Documenti, oppure riprova domani.';

const viewerSchema = z.string().regex(/^[0-9a-f]{24}$/u).nullish();
const contextSchema = z.discriminatedUnion('page', [
  z.object({ page: z.literal('domani'), day: z.string().date() }).strict(),
  z.object({ page: z.literal('piano'), day: z.string().date(), planId: z.string().uuid() }).strict(),
]).nullish();

// Il piano ha una data fissa, verificata con la sessione dell'utente anche per vocali e allegati.
async function verifiedDay(context: WebAgentContext | null | undefined, today: string) {
  if (context?.page !== 'piano') return checkContextDay(context, today);
  const plan = await getPlan(context.planId);
  if (plan.planDate !== context.day) throw new BusinessRuleError('La data del piano è cambiata. Ricarica il piano e riprova.');
  return { ok: true as const, day: plan.planDate };
}
const questionSchema = z.object({ id: z.string().uuid(), revision: z.number().int().min(0).max(999999) }).strict();
const sendSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('text'), clientId: z.string().uuid(), text: z.string().trim().min(1).max(MAX_TEXT), replyTo: questionSchema.optional(), context: contextSchema, viewer: viewerSchema }).strict(),
  z.object({ kind: z.literal('button'), clientId: z.string().uuid(), buttonId: z.string().min(1).max(120), replyTo: questionSchema.optional(), context: contextSchema, viewer: viewerSchema }).strict(),
]);

/** Il trasporto del sito: la risposta è già salvata sull'evento, il file sta nel bucket dell'agente. */
export function createWebTransport(organizationId: string): Transport {
  return {
    async send() { return true; },
    async media(id, maxBytes) {
      // Il percorso viene dall'evento, scritto dal server: resta comunque dentro la cartella della pasticceria.
      if (!id.startsWith(`${organizationId}/`) || id.includes('..')) return null;
      const { data, error } = await createAdminClient().storage.from(BUCKET).download(id);
      if (error || !data) return null;
      const bytes = Buffer.from(await data.arrayBuffer());
      if (bytes.length > maxBytes) return null;
      return { bytes, mime: data.type || null };
    },
  };
}

export interface WebDeps { now?: () => Date; mimo?: EngineDeps['mimo']; claude?: EngineDeps['claude']; interruptedAfterMs?: number; ratePerMinute?: number; mediaPerDay?: number }

export function webEngineDeps(organizationId: string, deps: WebDeps = {}): EngineDeps {
  return {
    transport: createWebTransport(organizationId),
    mimo: deps.mimo ?? mimoDepsFromEnv(),
    claude: deps.claude ?? claudeDepsFromEnv(),
    now: deps.now ?? (() => new Date()),
    channel: 'web',
    // Un mittente senza collegamento non entra: il collegamento del sito lo apre solo il server.
    acceptLinkCodes: false,
    ...(deps.ratePerMinute ? { ratePerMinute: deps.ratePerMinute } : {}),
    ...(deps.interruptedAfterMs !== undefined ? { interruptedAfterMs: deps.interruptedAfterMs } : {}),
  };
}

interface Member { userId: string; organizationId: string; role: string }

/** Persona, pasticceria e ruolo di ADESSO, dalla sessione del sito. Solo il workspace della pasticceria. */
async function member(): Promise<Member> {
  if (!isChannelSessionConfigured()) throw new BusinessRuleError('L\'agente non è disponibile in questo ambiente.');
  const [session, accountType] = await Promise.all([requireSession(), getAccountType()]);
  if (accountType !== 'customer') throw new AuthError('L\'agente è disponibile solo per la pasticceria.');
  return { userId: session.userId, organizationId: session.organizationId, role: session.role };
}

/**
 * Chiave opaca di persona e pasticceria per ciò che il browser tiene in attesa: su un tablet condiviso i messaggi non
 * inviati di un collega (o della stessa persona in un'altra pasticceria) non compaiono a chi accede dopo.
 */
export const viewerKey = (who: Pick<Member, 'userId' | 'organizationId'>) =>
  createHash('sha256').update(`agent-outbox:${who.userId}:${who.organizationId}`).digest('hex').slice(0, 24);

const IDENTITY_CHANGED: WebResult = {
  ok: false, reason: 'identity_changed',
  message: 'In questo browser l\'accesso è cambiato: non ho inviato nulla. Questa è la conversazione di chi è collegato adesso.',
};
/**
 * Il pannello dice di chi era la conversazione che mostrava. Se la sessione di adesso è di un'altra persona (accesso
 * cambiato in un'altra scheda, richiesta rimasta in attesa) non si acquisisce, non si riprende e non si verifica
 * nulla: il testo scritto da uno non diventa il messaggio di un altro.
 */
const otherViewer = (expected: string | null | undefined, who: Member) => Boolean(expected) && expected !== viewerKey(who);

const wamidOf = (userId: string, clientId: string) => `web:${userId}:${clientId}`;

function inbound(userId: string, clientId: string, part: Pick<Inbound, 'kind' | 'text' | 'buttonId' | 'media'>, hintDay: string | null): Inbound {
  return {
    wamid: wamidOf(userId, clientId), phone: null, userId: repo.webSender(userId), phoneNumberId: 'web', profileName: null,
    rawType: part.kind, hintDay, ...part,
  };
}

async function readThread(link: repo.LinkRow, who: Member, target?: WebQuestionRef): Promise<WebThread> {
  const [history, mine, selected] = await Promise.all([
    repo.listThreadEvents(link.id, THREAD_EVENTS),
    repo.listMemberProposals(who.userId, who.organizationId),
    target ? repo.getProposal(target.id) : null,
  ]);
  // La persona potrebbe essere stata declassata durante la richiesta o dopo un vecchio messaggio.
  // Si protegge anche la domanda, che può contenere l'importo digitato dalla persona.
  let events = history;
  if (target || history.some(e => analyticsAudience(e.reply))) {
    const [active, role] = await Promise.all([repo.getLink(link.id), repo.getMembershipRole(who.userId, who.organizationId)]);
    if (!active || active.status !== 'active' || active.channel !== 'web' || active.user_id !== who.userId
      || active.organization_id !== who.organizationId || !role
      || (target && !READERS.some(r => r === role && r === who.role))) throw new AuthError('Accesso cambiato. Riapri la conversazione.');
    events = history.filter(e => {
      const audience = analyticsAudience(e.reply);
      return !audience || (e.organization_id === who.organizationId && e.link_id === active.id
        && analyticsAllowed(audience, role, active.channel) && analyticsAllowed(audience, who.role, active.channel));
    });
  }
  // Esito definitivo delle proposte confermate da qui: dopo un doppio tocco o una conferma arrivata insieme da
  // un'altra superficie la risposta dice solo «la sto eseguendo»; l'esito si legge dalla stessa proposta.
  const confirmed = [...new Set(events.flatMap((e) => confirmedProposal(e) ?? []))];
  const now = new Date();
  const proposals = new Map<string, ThreadProposal>((await repo.listProposalsByIds(confirmed))
    .filter((p) => p.user_id === who.userId && p.organization_id === who.organizationId)
    .map((p) => [p.id, { id: p.id, status: p.status, receipt: p.receipt, error: p.error, interrupted: isInterrupted(p, now) }]));
  return {
    ...threadMessages(events, proposals), elsewhere: mine.filter((p) => p.link_id !== link.id).length, role: who.role,
    viewer: viewerKey(who),
    ...(target ? { question: webQuestion(link, selected, target, now) } : {}),
  };
}

/** Apertura del pannello: la conversazione della persona, com'è adesso. Nessuna scrittura di dominio. */
export async function openWebThread(rawTarget?: WebQuestionRef): Promise<WebThread> {
  const target = questionSchema.optional().parse(rawTarget);
  const who = await member();
  const link = await repo.ensureWebLink(who.userId, who.organizationId);
  // Un messaggio rimasto a metà (riavvio, scheda chiusa durante la lettura) si riprende anche da qui, senza far
  // aspettare chi apre: il pannello rilegge finché c'è qualcosa in preparazione.
  void sweepWebSoon();
  return readThread(link, who, target);
}

function dayChanged(day: string, today: string): WebResult {
  return {
    ok: false, reason: 'day_changed', day,
    message: `Il giorno di riferimento è cambiato: «domani» adesso è ${formatDate(day, today)}. Non ho letto il messaggio: controlla e rimandalo.`,
  };
}

/** Testo o tocco di un pulsante: acquisito, elaborato dal motore, e la conversazione aggiornata come risposta. */
export async function sendWebMessage(raw: WebSend, deps: WebDeps = {}): Promise<WebResult> {
  const input = sendSchema.parse(raw);
  if (input.kind === 'button' && input.replyTo) {
    const button = parseButtonId(input.buttonId);
    if (!button || button.proposalId !== input.replyTo.id || button.revision !== input.replyTo.revision
      || (button.verb !== 'answer' && button.verb !== 'choice')) throw new BusinessRuleError('La scelta non corrisponde alla domanda.');
  }
  const who = await member();
  if (otherViewer(input.viewer, who)) return IDENTITY_CHANGED;
  const engine = webEngineDeps(who.organizationId, deps);
  const day = await verifiedDay(input.context, romeDay(engine.now()));
  if (!day.ok) return dayChanged(day.day, romeDay(engine.now()));
  // Troppi messaggi: si rifiuta PRIMA di acquisire, così il testo resta nel pannello e riparte con la stessa chiave.
  // Un invio già acquisito (ritentativo) non conta di nuovo. Le due letture non dipendono l'una dall'altra.
  const [link, known] = await Promise.all([
    repo.ensureWebLink(who.userId, who.organizationId),
    repo.getEventByWamid(wamidOf(who.userId, input.clientId)),
  ]);
  if (!known && await overRate(link.id, engine, deps)) return { ok: false, reason: 'error', message: TOO_MANY };
  const message = input.kind === 'text'
    ? inbound(who.userId, input.clientId, { kind: 'text', text: input.text, buttonId: null, media: null }, day.day)
    : inbound(who.userId, input.clientId, { kind: 'button', text: null, buttonId: input.buttonId, media: null }, day.day);
  const target = input.replyTo;
  const acquired = await acquireInbound(message, engine, target);
  if (acquired.eventId) await processAcquired(message, acquired.eventId, engine, WEB_LEASE_MS);
  // Stesso invio rimandato dopo un'elaborazione fallita: riparte lo stesso evento, non ne nasce un altro.
  else if (known && known.link_id === link.id && known.status === 'failed') await retryConcluded(message, known.id, engine, WEB_LEASE_MS);
  return { ok: true, thread: await readThread(link, who, target) };
}

async function overRate(linkId: string, engine: EngineDeps, deps: WebDeps): Promise<boolean> {
  const since = new Date(engine.now().getTime() - 60_000).toISOString();
  return await repo.countRecentEvents(linkId, since) >= (deps.ratePerMinute ?? RATE_PER_MINUTE);
}

/**
 * «Riprova» su un messaggio già acquisito e concluso senza risultato (errore tecnico nell'elaborazione o nella
 * lettura del file): riparte LO STESSO evento, con il testo o il file di allora. Nulla si riscrive e nulla si
 * ricarica; se una proposta nata da quel messaggio è già stata confermata non si rilegge niente.
 */
export async function retryWebMessage(rawClientId: string, deps: WebDeps = {}, viewer?: string | null): Promise<WebResult> {
  const clientId = z.string().uuid().parse(rawClientId);
  const who = await member();
  if (otherViewer(viewerSchema.parse(viewer), who)) return IDENTITY_CHANGED;
  const engine = webEngineDeps(who.organizationId, deps);
  const link = await repo.ensureWebLink(who.userId, who.organizationId);
  const event = await repo.getEventByWamid(wamidOf(who.userId, clientId));
  // Solo un messaggio di questa conversazione: quello di un'altra pasticceria o di un collegamento chiuso «non esiste».
  const job = event && event.link_id === link.id && repo.isRetryable(event) ? webInboundFromEvent(event) : null;
  if (event && job) {
    if (job.message.kind === 'text' || job.message.kind === 'button') await retryConcluded(job.message, event.id, engine, WEB_LEASE_MS);
    else {
      const run = async () => {
        try { await retryConcluded(job.message, event.id, engine, WEB_LEASE_MS); } catch (error) {
          console.error('[web-agent] ripresa non conclusa: resta al recupero', { error: error instanceof Error ? error.name : 'unknown' });
        }
      };
      // La riapertura avviene subito (il pannello vede «sto leggendo»); la lettura dopo la risposta.
      try { after(run); } catch { trackWebBackground(run()); }
    }
  }
  return { ok: true, thread: await readThread(link, who) };
}

/**
 * Esito di una conferma rimasta senza risposta, chiesto dal pannello: la stessa verifica di «Da confermare»
 * (`confirmFromSite` → `recoverProposal`). Vale solo per una proposta ancora «in applicazione»: non conferma
 * mai una proposta aperta e non ripete una scrittura.
 */
export async function verifyWebOutcome(rawProposalId: string, viewer?: string | null): Promise<WebResult> {
  const proposalId = z.string().uuid().parse(rawProposalId);
  const who = await member();
  if (otherViewer(viewerSchema.parse(viewer), who)) return IDENTITY_CHANGED;
  const link = await repo.ensureWebLink(who.userId, who.organizationId);
  const proposal = await repo.getProposal(proposalId);
  if (proposal && proposal.user_id === who.userId && proposal.organization_id === who.organizationId && proposal.status === 'applying') {
    await confirmFromSite(proposal.id, proposal.revision);
  }
  return { ok: true, thread: await readThread(link, who) };
}

const OGG = Buffer.from('OggS', 'ascii');

interface PreparedMedia { kind: 'audio' | 'image' | 'document'; mime: string; extension: string; body: Uint8Array }

/**
 * Il file com'è davvero, dal contenuto e non da ciò che dichiara il browser. Vocali: Ogg/Opus com'è (Firefox, un
 * vocale inoltrato) oppure WebM/Opus (Chrome, Edge, Safari recenti) rimesso in Ogg senza ricodifica: al motore
 * arriva lo stesso formato di Telegram. Foto e PDF: stessa validazione degli altri caricamenti del sito
 * (magic byte, metadati delle foto rimossi).
 */
export async function prepareWebMedia(file: File): Promise<PreparedMedia> {
  const head = Buffer.from(await file.slice(0, 4).arrayBuffer());
  const voice = head.equals(OGG) ? 'ogg' : isWebm(head) ? 'webm' : null;
  if (voice) {
    if (file.size > MAX_AUDIO_BYTES) throw new BusinessRuleError('Il vocale è troppo grande: mandamene uno sotto i due minuti.');
    const raw = Buffer.from(await file.arrayBuffer());
    const bytes = voice === 'ogg' ? raw : webmOpusToOgg(raw);
    if (!bytes || opusSeconds(bytes) === null) throw new BusinessRuleError('Questo file audio non è un vocale leggibile: registralo di nuovo, oppure scrivi il messaggio.');
    return { kind: 'audio', mime: 'audio/ogg', extension: 'ogg', body: bytes };
  }
  const upload = await prepareUpload(file);
  if (!upload.ok) throw new BusinessRuleError(upload.message);
  // Una foto oltre il limite di lettura del motore verrebbe salvata e poi mai letta: si rifiuta prima, con il motivo.
  if (upload.type !== 'application/pdf' && upload.body.byteLength > MAX_IMAGE_BYTES) throw new BusinessRuleError('La foto è troppo grande (oltre 8 MB): scattala a risoluzione più bassa, oppure manda il PDF.');
  return { kind: upload.type === 'application/pdf' ? 'document' : 'image', mime: upload.type, extension: upload.extension, body: upload.body };
}

/** La lettura di un file parte dopo la risposta: se non parte o si interrompe, l'evento resta al recupero. */
function runAfterResponse(message: Inbound, eventId: string, engine: EngineDeps): void {
  const job = async () => {
    try {
      await processAcquired(message, eventId, engine, WEB_LEASE_MS);
    } catch (error) {
      // Mai il contenuto nei log.
      console.error('[web-agent] lettura dopo la risposta non conclusa: la riprende il recupero', { error: error instanceof Error ? error.name : 'unknown' });
    }
  };
  try { after(job); } catch { trackWebBackground(job()); }
}

/**
 * Foto, PDF o vocale: validato dal contenuto, archiviato nel bucket dell'agente, acquisito. La lettura parte dopo
 * la risposta; se non parte o si interrompe, la riprende il recupero. Il file non esegue nessuna operazione.
 */
export async function uploadWebMedia(form: FormData, deps: WebDeps = {}): Promise<WebResult> {
  const file = form.get('file');
  const clientId = z.string().uuid().parse(form.get('clientId'));
  const caption = z.string().trim().max(MAX_TEXT).nullish().parse(form.get('caption') ?? null) || null;
  const rawContext = form.get('context');
  const context = contextSchema.parse(typeof rawContext === 'string' && rawContext ? JSON.parse(rawContext) : null);
  const viewer = viewerSchema.parse(form.get('viewer') || null);
  if (!(file instanceof File) || file.size === 0) throw new BusinessRuleError('Non ho ricevuto il file.');

  const who = await member();
  if (otherViewer(viewer, who)) return IDENTITY_CHANGED;
  const engine = webEngineDeps(who.organizationId, deps);
  const day = await verifiedDay(context, romeDay(engine.now()));
  if (!day.ok) return dayChanged(day.day, romeDay(engine.now()));
  const link = await repo.ensureWebLink(who.userId, who.organizationId);

  // Stesso invio ripetuto (risposta persa, doppio tocco): l'evento c'è già e il suo file non si sostituisce. Ciò che
  // una conferma archivierà è il file acquisito la prima volta, non uno arrivato dopo con la stessa chiave.
  const wamid = wamidOf(who.userId, clientId);
  const already = await repo.getEventByWamid(wamid);
  if (already) {
    if (already.link_id !== link.id) throw new BusinessRuleError('Messaggio non valido: rimandalo.');
    const again = webInboundFromEvent(already);
    if (again && already.status === 'received') runAfterResponse(again.message, already.id, engine);
    return { ok: true, thread: await readThread(link, who) };
  }
  // Limiti PRIMA di salvare il file: né un evento né un oggetto nel deposito per un invio rifiutato.
  if (await overRate(link.id, engine, deps)) return { ok: false, reason: 'error', message: TOO_MANY };
  const dayAgo = new Date(engine.now().getTime() - 86_400_000).toISOString();
  if (await repo.countRecentMedia(link.id, dayAgo) >= (deps.mediaPerDay ?? WEB_MEDIA_PER_DAY)) return { ok: false, reason: 'error', message: TOO_MANY_FILES };
  const prepared = await prepareWebMedia(file);
  const path = `${who.organizationId}/${who.userId}/${clientId}.${prepared.extension}`;
  const { error } = await createAdminClient().storage.from(BUCKET)
    .upload(path, new Blob([prepared.body as BlobPart], { type: prepared.mime }), { contentType: prepared.mime, upsert: false });
  // Due invii identici arrivati insieme: il file del primo resta, il secondo prosegue con quello.
  if (error && !/exists|duplicate/iu.test(error.message)) throw new BusinessRuleError('Non sono riuscito a salvare il file: riprova tra poco.');

  const message = inbound(who.userId, clientId, {
    kind: prepared.kind, text: null, buttonId: null,
    media: { id: path, mime: prepared.mime, sha256: null, caption, filename: file.name ? file.name.slice(0, 120) : null },
  }, day.day);
  const acquired = await acquireInbound(message, engine);
  if (acquired.eventId) runAfterResponse(message, acquired.eventId, engine);
  return { ok: true, thread: await readThread(link, who) };
}

// ── Recupero: solo dal database ──────────────────────────────────────────────
/** Il messaggio di un evento del sito ricostruito dal solo database (persona nel `wamid`: `web:<utente>:<invio>`). */
export function webInboundFromEvent(event: repo.EventRow): { organizationId: string; message: Inbound } | null {
  const parts = /^web:([0-9a-f-]{36}):([0-9a-f-]{36})$/u.exec(event.wamid);
  if (!parts || !event.organization_id) return null;
  const acquired = (event.transcript as { acquired?: repo.Acquisition } | null)?.acquired;
  if (!acquired) return null;
  const kind = event.kind as Inbound['kind'];
  if (kind !== 'text' && kind !== 'button' && kind !== 'image' && kind !== 'document' && kind !== 'audio') return null;
  if (kind === 'text' && typeof acquired.text !== 'string') return null;
  if (kind === 'button' && !acquired.buttonId) return null;
  return {
    organizationId: event.organization_id,
    message: inbound(parts[1], parts[2], {
      kind, text: kind === 'text' ? acquired.text ?? null : null, buttonId: kind === 'button' ? acquired.buttonId ?? null : null,
      media: event.media_id ? { id: event.media_id, mime: event.media_mime, sha256: null, caption: acquired.caption ?? null, filename: acquired.filename ?? null } : null,
    }, acquired.day ?? null),
  };
}

export interface WebSweepReport { resumed: number; expired: number; failed: number }

/**
 * Un passaggio del recupero: messaggi del sito acquisiti e fermi (mai presi o presa scaduta) si riprendono con la
 * presa in carico; quelli troppo vecchi si chiudono con l'avviso, senza proposte confermabili. Le operazioni non
 * si ripetono: la conferma è atomica (`settle.ts`) e una proposta già confermata non si rielabora (`reprocess`).
 */
export async function sweepWeb(deps: WebDeps = {}): Promise<WebSweepReport> {
  const now = (deps.now ?? (() => new Date()))();
  const work = await repo.listAcquiredWork({
    now, graceMs: RESUME_GRACE_MS, leaseMs: WEB_LEASE_MS, giveUpMs: GIVE_UP_MS, settleMs: GIVE_UP_MS, windowMs: SWEEP_WINDOW_MS, prefix: 'web:',
  });
  const report: WebSweepReport = { resumed: 0, expired: 0, failed: 0 };
  const each = async (events: repo.EventRow[], key: 'resumed' | 'expired') => {
    for (const event of events) {
      const job = webInboundFromEvent(event);
      if (!job) continue;
      try {
        const engine = webEngineDeps(job.organizationId, deps);
        if (key === 'expired') { if (await expireAcquired(job.message, event, engine)) report.expired += 1; }
        else { await processAcquired(job.message, event.id, engine, WEB_LEASE_MS); report.resumed += 1; }
      } catch (error) {
        report.failed += 1;
        console.error('[web-agent] recupero: evento non ripreso', { error: error instanceof Error ? error.name : 'unknown' });
      }
    }
  };
  await each(work.expired, 'expired');
  await each(work.resume, 'resumed');
  if (report.resumed + report.expired + report.failed > 0) console.info('[web-agent] recupero', report);
  return report;
}

const SWEEP_EVERY_MS = 20_000;
let lastSweep = 0;
let sweeping: Promise<unknown> | null = null;
/** Un passaggio alla volta per processo, e non più spesso di così (apertura del pannello, avvio del server). */
export async function sweepWebSoon(deps: WebDeps = {}): Promise<void> {
  const nowMs = Date.now();
  if (sweeping || nowMs - lastSweep < SWEEP_EVERY_MS) return;
  lastSweep = nowMs;
  sweeping = sweepWeb(deps).catch((error) => {
    console.error('[web-agent] recupero non riuscito', { error: error instanceof Error ? error.name : 'unknown' });
  });
  try { await sweeping; } finally { sweeping = null; }
}

// Fuori da una richiesta (collaudi) il lavoro dopo la risposta parte staccato e si traccia qui. Non è una coda:
// l'evento è nel database.
const background = new Set<Promise<unknown>>();
function trackWebBackground(task: Promise<unknown>): void {
  background.add(task);
  const forget = () => { background.delete(task); };
  task.then(forget, forget);
}
export async function drainWebBackground(): Promise<void> {
  while (background.size > 0) await Promise.allSettled([...background]);
}
