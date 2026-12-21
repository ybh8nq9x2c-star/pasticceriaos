// =============================================================================
// modules/whatsapp/engine.ts — un messaggio in ingresso, dall'inizio alla fine.
//
//   1. DEDUPLICA sul wamid prima di qualunque lettura: una riconsegna non rilegge
//      il media e non riesegue nulla (rimanda la risposta già composta).
//   2. IDENTITÀ: il mittente vale solo se collegato dalla sessione BakeryOs
//      della PERSONA (ognuno il proprio canale); ruolo e collegamento si
//      ricontrollano a ogni messaggio.
//   2b. CONSEGNA: prima di inviare QUALSIASI risposta — quella appena composta
//      dopo una lettura lenta e quella memorizzata che una riconsegna farebbe
//      ripartire — si ricontrolla che il destinatario sia ancora collegato e
//      ancora nella pasticceria. Altrimenti parte solo un avviso senza dati.
//   3. TESTO digitato → interprete a regole, zero chiamate AI.
//      VOCALE / FOTO → una sola trascrizione MiMo per evento, salvata e riusata.
//      PDF con testo → parser esistente, zero chiamate AI.
//   4. CONSULTAZIONE → risposta diretta. SCRITTURA → riepilogo + un tap.
//   5. CONFERMA: presa in carico atomica della proposta (stato+revisione),
//      rilettura del gestionale, confronto con ciò che era stato mostrato,
//      esecuzione tramite il servizio di dominio, ricevuta salvata. Un secondo
//      tap riceve la ricevuta originale.
// Tutto ciò che tocca il gestionale gira come la persona collegata (session.ts).
// =============================================================================
import 'server-only';
import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z, ZodError } from 'zod';
import { referencedDeliveryNote } from '@/modules/documents/reading-detail';
import { AppError, BusinessRuleError } from '@/lib/errors';
import type { UnitOfMeasure } from '@/lib/database.types';
import { extractPdfText } from '@/modules/goods-receipts/pdf-text';
import { opusSeconds } from './audio';
import { webQuestion } from './web-question';
import type { ActionContext, ChannelRole, SourceMedia } from './contract';
import { loadCatalog } from './catalog';
import { suggestStockPlan } from './handlers/production';
import { stockRecovery } from './plan-guide';
import { buildFrame, type Built, type Catalog, type Draft, type Frame, type Pending, type RecipeDraft } from './frames';
import { laboratoryTurn } from './laboratory';
import { commercialMessage, commercialTurn } from './commercial';
import { protectedStockRequest, amendFrame, answerPending, interpret, interpretAnalytics, ddtPriceRequest, invoiceRequest, leavesOrderQuestion, preserveOriginal, type Outcome, type PreviousTopic } from './interpret';
import { analyticsAudience, analyticsAllowed } from './analytics-access';
import { ANALYTICS_OWNER, ANALYTICS_READ_ONLY } from './guide';
import { buildVocabulary, findDates, findQuantities, fold, formatDate, romeDay, tokenize } from './language';
import type { Inbound, OutMessage, Transport } from './meta';
import { MIMO_MODEL, transcribe, type MimoDeps, type MimoResult } from './mimo';
import { amountOf, assessSource, documentSummary, excerpt, looksLikeDocument, looksLikeRecipe, readDocument, type TranscriptIssue } from './reading';
import { ACTIONS, ActionRefused, FORBIDDEN_REPLY, previewWrite, readAnswer, userMessage, type Prepared } from './registry';
import { buttonId, ddtPage, receiptMessage, uncertainOutcome, CHANNEL_WORDS, HELP, IGNORED_REASON, acquiredConfirmedNotice, acquiredGiveUpNotice, acquiredNotice, calcMessage, linkClosedNotice, notMemberNotice, optionsMessage, parseButtonId, proposalMessage, revokedByOwnerNotice, simulationMessage, summaryText, text, type ChannelName, BUSY_APPLYING, STALE_APPLYING } from './render';
import { observeTurn, isPilotTurn, noteError, noteModelFailure, noteDuplicate, noteAction, notePath } from './learning';
import * as repo from './repository';
import { amendReceiving } from './receiving-amend';
import { CATALOG_ACTION, LEAVE_OPEN, RECEIVE_ACTION, isReceivingAction, patchReceiving, receivingRows } from './handlers/receiving';
import { addition, costFollowUp, describeScenario, naturalAnswer, restoreScenario, scenarioFrame, scenarioRequest, type Scenario } from './scenario';
import { PLAN_CHECK, SIMULATE } from './handlers/simulation';
import { PREPARE_SHARED } from './handlers/shared-arrival';
import { PRACTICE, PRACTICE_OPEN, RESUME, practiceAnswer, practiceEditHint, practiceOpenPayload, type PracticeOverride, type PracticePayload } from './handlers/practice';
import { matchSuppliers, ordinalOf } from '@/modules/goods-receipts/supplier-names';
import { attentionLine, joinItaliano } from '@/modules/goods-receipts/ddt-practice';
import { findPracticeByNumber, loadPractice } from '@/modules/goods-receipts/practice-state';
import { siteLink } from './site-link';
import { findMentions } from './resolve';
import { runAsMember } from './session';
import { legacyInterpretation, REENTER, UNCERTAIN, isInterrupted, recoverProposal, refusal, settleProposal, type StoredPayload } from './settle';
import { diagnosticKind, isTechnical, logTechnical } from './errors';
import { isPhraseActive, isTextAiActive, photoGoesToClaude, transcribePhoto, type ClaudeDeps } from './claude';
import { decide, deepReasons, describeTopic, isHypotheticalPlan, storedUnderstanding, understand, type TextContext } from './understand';
import { MAX_PHRASE_CHARS, keepsQuestion, looksLikeQuestion, phraseKey, rephrase, rereadPhrase, storedPhrase, unrecognised, type PhraseRecord } from './phrase';
import { PLAN_ORDER } from './handlers/plan-orders';
import { clarificationOnly, documentAnswer, documentPage, isPackage, packageAnswer, rowLabel, type Line as DocumentDraftLine } from './document-format';
import { channelReply, documentInstruction, invoicePriceRequest, newTopic, reminderLabel } from './conversation';
import { operationalAnswer, operationalRequest } from './operational-reads';
import { workshopIntent } from './workshop';
import { recipeInput, recipeRequest, recipeSheets } from './recipe-guide';
import { parseRecipeBlocks } from './recipe-blocks';
import { chooseRecipeLink, importQuestion, recipeFrom, recipeOutline, reviewRecipe } from './recipe-review';
import { consultation, protectConsultation } from './consultation';
import { queryPeriod, type QueryPeriod } from './query-period';
import { callsFor, planQuery, possibleFollowUp, respectsPeriod, wantsQuery } from './query-plan';
import { readMemory, type QueryMemory } from './query-model';
import { correctionSignal, operationalRefusal, previousRequests } from './misunderstanding';

export interface EngineDeps {
  transport: Transport;
  mimo: MimoDeps;
  /**
   * Claude per il canale (`claude.ts`): frasi libere non riconosciute e, se scelto, foto dei documenti.
   * Assente o spento = il comportamento di sempre, senza nessuna chiamata.
   */
  claude?: ClaudeDeps;
  now: () => Date;
  /** Messaggi al minuto per mittente (default 20). */
  ratePerMinute?: number;
  /**
   * Canale del trasporto (default 'whatsapp'). Decide in quale canale si cerca il collegamento del
   * mittente e le parole dei messaggi sul collegamento: mai le regole. Un codice generato per un
   * canale non collega un mittente dell'altro.
   */
  channel?: ChannelName;
  /** false = un mittente non collegato non riceve risposta e non può collegarsi con un codice. */
  acceptLinkCodes?: boolean;
  /** Dopo quanto una proposta ferma «in applicazione» si considera interrotta (default 45 s). */
  interruptedAfterMs?: number;
}

const PROPOSAL_TTL_MS = 30 * 60 * 1000;
const MAX_AUDIO_BYTES = 4 * 1024 * 1024;
const MAX_AUDIO_SECONDS = 120;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_PDF_BYTES = 10 * 1024 * 1024;
const RATE_PER_MINUTE = 20;
const isChannelRole = (role: string): role is ChannelRole => role === 'owner' || role === 'baker' || role === 'viewer';

interface StoredTranscript {
  reader?: { provider: 'claude' | 'mimo'; model: string; origin_event_id: string; fallback: false };
  reused_from?: string;
  text: string; issues: TranscriptIssue[]; status: string; source: 'typed' | 'mimo' | 'pdf' | 'reused'; acquired?: repo.Acquisition; understand?: unknown }

/**
 * Trascrizione da salvare per QUESTO evento: conserva la sua acquisizione (didascalia, nome del file) e non eredita
 * mai quella di un altro evento (riuso della stessa foto). Senza, un riavvio dopo la lettura perderebbe la didascalia.
 */
function forEvent(event: repo.EventRow, transcript: StoredTranscript): StoredTranscript {
  const rest: StoredTranscript = { ...transcript };
  delete rest.acquired;
  delete rest.understand;
  if (event.transcript?.text === transcript.text && event.transcript.understand !== undefined) {
    rest.understand = event.transcript.understand;
  }
  const own = (event.transcript as { acquired?: repo.Acquisition } | null)?.acquired;
  return own ? { ...rest, acquired: own } : rest;
}
/** `reply`: opzione che chiude senza scrivere nulla («Sto riportando il messaggio»): si risponde solo con il testo. */
interface StoredOption { label: string; value?: string; frame?: Frame; draft?: Draft; hints?: string[]; reply?: string }
type QueuedAsk = Extract<Built, { type: 'ask' }>;
interface StoredPending { field: string; frame?: Frame; index?: number; options?: StoredOption[]; draft?: Draft; caption?: string; queue?: QueuedAsk[] }

/** Esito «non capito» senza una spiegazione già pronta: l'unico che vale come «non era una richiesta». */
const blank = (o: Outcome): boolean => o.type === 'unknown' && !o.explained;

interface Turn {
  /** Vincolo fissato sul testo originale prima del recupero delle scritture. */
  readOnly?: true;
  calendar?: QueryPeriod;
  practiceTap?: boolean;
  deps: EngineDeps;
  link: repo.LinkRow;
  role: string;
  event: repo.EventRow;
  today: string;
  now: Date;
  catalog: Catalog;
  out: OutMessage[];
  /** Proposte nate in questo turno: se il tentativo perde la presa in carico, si ritirano con lui. */
  created: string[];
  /** Giorno di riferimento della pagina (chat del sito), o null: vedi `Inbound.hintDay`. */
  hintDay: string | null;
  /** Domande dello stesso messaggio ancora da fare: la prossima domanda aperta le porta con sé (una alla volta). */
  carry?: QueuedAsk[];
  /** `understand.ts`: il messaggio è già passato dal modello; il percorso di sempre non richiama `phrase.ts`. */
  aiText?: true;
  wording?: string;
}

const FRAME_ACTION: Record<Frame['kind'], string> = {
  preparation: 'production.make_preparation', commercial: 'quotes.save',
  plan: 'production.plan_set', produced: 'production.quick_produce', order: 'orders.draft_create', order_ref: 'orders.send',
  arrival: 'receipts.record', count: 'inventory.count', waste: 'inventory.waste', counter_waste: 'counter.waste',
  counter_close: 'counter.close', sale: 'sales.record', booking: 'bookings.create', booking_ref: 'bookings.set_status', recipe: 'recipes.import',
  check: 'production.plan_check', direct: 'direct', oven: 'production.oven_check',
};

/** Ogni proposta nuova porta l'evento del turno che l'ha creata: se quell'evento si rielabora, si ritrova (e non si duplica). */
const insertProposal = async (turn: Turn, row: Omit<Parameters<typeof repo.insertProposal>[0], 'originEventId'>) => {
  if (turn.readOnly) throw new Error('Proposta vietata durante una consultazione');
  const proposal = await repo.insertProposal({ ...row, payload: { ...(row.payload as StoredPayload), interpretationVersion: 2 }, originEventId: turn.event.id });
  turn.created.push(proposal.id);
  if (proposal.kind === 'choice' && ['quotes.query', 'bookings.balance'].includes(proposal.action_id)) {
    const target = repo.menuTarget(proposal.action_id, proposal.pending);
    if (target) await repo.supersedeMenus(proposal.user_id, proposal.organization_id, proposal.action_id, target, turn.event.created_at);
  }
  return proposal;
};
/** Una revisione resta della stessa origine. */
const keepOrigin = (replace: repo.ProposalRow, payload: StoredPayload): StoredPayload => {
  const origin = (replace.payload as { origin_event_id?: unknown }).origin_event_id;
  return typeof origin === 'string' ? ({ ...payload, interpretationVersion: 2, origin_event_id: origin } as StoredPayload) : payload;
};

const CONFIRM_WORDS = /^(?:ok|okay|okey|si|va bene|vabbene|confermo|conferma|confermato|procedi|vai|fatto|d accordo|certo|perfetto)$/u;
const CANCEL_WORDS = /^(?:annulla|no|lascia stare|lascia perdere|niente|stop|ferma|non farlo)$/u;
/** «riprendi», «riprendi sabato», «riprendi la simulazione di domani»: la bozza aperta nell'app continua qui. */
const RESUME_WORDS = /^riprendi(?:la)?(?: \S+){0,6}$/u;

// ── Ingresso ─────────────────────────────────────────────────────────────────
const claimAttempts = new Map<string, { count: number; resetAt: number }>();

/** Il destinatario può ancora ricevere dati della pasticceria? Letto ADESSO, mai dallo stato di inizio turno. */
type Gate = 'ok' | 'unlinked' | 'not_member' | 'restricted';
async function recipientGate(link: repo.LinkRow, message: Pick<Inbound, 'userId' | 'phone'>, reply?: unknown[]): Promise<Gate> {
  const current = await repo.getLink(link.id);
  const same = !!current && ((!!current.wa_user_id && current.wa_user_id === message.userId) || (!!current.wa_phone && current.wa_phone === message.phone));
  // Collegamento chiuso perché la persona è stata rimossa: lo si dice per quello che è, senza invitare a ricollegarsi.
  if (!current || current.status !== 'active' || !same) return current?.revoked_reason === 'member_removed' ? 'not_member' : 'unlinked';
  if (current.user_id !== link.user_id || current.organization_id !== link.organization_id || current.channel !== link.channel) return 'unlinked';
  const role = await repo.getMembershipRole(current.user_id, current.organization_id);
  if (!role || !isChannelRole(role)) return 'not_member';
  const audience = analyticsAudience(reply);
  return audience && !analyticsAllowed(audience, role, current.channel) ? 'restricted' : 'ok';
}
const gateNotice = (gate: Exclude<Gate, 'ok'>, channel: ChannelName): OutMessage => text(gate === 'restricted' ? ANALYTICS_OWNER : gate === 'not_member' ? notMemberNotice(channel) : linkClosedNotice(channel));

/**
 * Esito di un messaggio, per un trasporto che sa chiedere una riconsegna (Telegram: risposta non 2xx).
 *   • handled — fatto, o non c'era nulla da fare: una riconsegna non servirebbe;
 *   • busy — lo stesso messaggio è ancora in lavorazione: una riconsegna fra poco trova la risposta, o lo
 *     riprende se il primo tentativo si è perso (dopo due minuti);
 *   • undelivered — la risposta è salvata ma non è partita: una riconsegna la rimanda identica, senza
 *     rielaborare. Solo per pochi minuti dall'arrivo: un errore di consegna permanente non deve far
 *     ripetere lo stesso aggiornamento per ore.
 * WhatsApp lo ignora (Meta riconsegna da sé); il motore non cambia comportamento in base all'esito.
 */
export type InboundOutcome = 'handled' | 'busy' | 'undelivered';
const REDELIVERY_WINDOW_MS = 5 * 60_000;
const afterDelivery = (delivered: boolean, event: repo.EventRow, deps: EngineDeps): InboundOutcome => {
  if (delivered) return 'handled';
  // La finestra dei 503 limita la riconsegna del webhook. Un media già acquisito ha invece ricevuto il 200,
  // anche se dopo un riavvio è stato necessario attendere i cinque minuti della presa in carico.
  if (deps.channel === 'telegram' && isAcquired(event)) return 'undelivered';
  return deps.now().getTime() - new Date(event.created_at).getTime() >= REDELIVERY_WINDOW_MS ? 'handled' : 'undelivered';
};

/** Un evento non concluso si riprende solo dopo questo tempo, e uno solo alla volta (presa in carico). */
const STALE_MS = 120_000;
const isAcquired = (event: Pick<repo.EventRow, 'transcript'>): boolean => Boolean((event.transcript as { acquired?: unknown } | null)?.acquired);

export async function handleInbound(message: Inbound, deps: EngineDeps): Promise<InboundOutcome> {
  const channel: ChannelName = deps.channel ?? 'whatsapp';
  if (!message.phone && !message.userId) return 'handled'; // mittente non identificabile: nessuna risposta
  if (message.rawType.startsWith('system')) return 'handled'; // cambi di numero/identità: nessuna azione automatica

  const link = await repo.findActiveLink({ channel, waUserId: message.userId, waPhone: message.phone });
  if (!link) {
    if (deps.acceptLinkCodes !== false) await handleUnlinked(message, deps);
    return 'handled';
  }

  // 1) deduplica PRIMA di ogni inferenza. L'evento nasce già preso in carico da questo tentativo (`processed_at`):
  //    se resta VIVO oltre i due minuti e una riconsegna lo riprende, il recinto (`closeEvent`) fa sì che chi ha
  //    perso la presa non risponda e ritiri le proposte che ha creato. Un timeout non prova che il primo sia fermo.
  const { event, duplicate } = await repo.insertEvent({
    wamid: message.wamid, linkId: link.id, organizationId: link.organization_id, kind: message.kind,
    mediaId: message.media?.id ?? null, mediaMime: message.media?.mime ?? null, claimedAt: deps.now().toISOString(),
  });
  if (!duplicate) return processEvent(message, link, event, deps, { claimedAt: event.processed_at as string, created: [] });
  // L'evento appartiene al collegamento che lo ha ricevuto: una nuova identità o una nuova persona non lo eredita.
  if (event.link_id !== link.id) return 'handled';
  if (link.channel === 'telegram') noteDuplicate(link.organization_id, event.id);
  // Riconsegna: se la risposta non era partita la rimando identica, senza rielaborare.
  if (event.status === 'done') {
    // Durante il primo invio (compresa l'attesa di Learning) il webhook deve riprovare.
    if (channel === 'telegram' && (event.kind === 'text' || event.kind === 'button') &&
        !event.reply_sent && Array.isArray(event.reply)) {
      const owned = await repo.claimTelegramReply(event, STALE_MS);
      if (!owned) return 'busy';
      return resendStored(link, message, owned, deps);
    }
    return resendStored(link, message, event, deps);
  }
  // Media acquisito (Telegram): lo elabora chi ne ha la presa in carico, o il recupero; mai una riconsegna.
  if (isAcquired(event)) return 'handled';
  // Ancora in lavorazione da meno di due minuti: non parte una seconda elaborazione.
  if (deps.now().getTime() - new Date(event.created_at).getTime() < STALE_MS) return 'busy';
  // Tentativo fermo da oltre due minuti (processo interrotto, errore con l'avviso perso, oppure ancora vivo ma lento):
  // lo riprende UNA riconsegna, con la presa in carico. Se il primo era vivo e finisce dopo, perde lui (recinto).
  const claim = await repo.claimEvent(event.id, STALE_MS, deps.now(), ['received', 'failed']);
  if (!claim) return 'busy';
  return reprocess(message, link, claim.event, deps, { claimedAt: claim.event.processed_at as string, created: [] });
}

/**
 * Presa in carico di un evento (testo e pulsanti dall'inserimento, media acquisiti da `processAcquired`): chi la perde
 * (presa scaduta e ripresa da un altro tentativo) non chiude l'evento, non risponde e ritira le proposte che ha creato.
 */
interface Fence { claimedAt: string; created: string[] }

/**
 * Elaborazione di un evento del collegamento: ruolo riletto, limite di messaggi, lettura, proposta, risposta.
 * Con `fence` l'evento si chiude solo se la presa in carico è ancora di questo tentativo.
 */
async function processEvent(message: Inbound, link: repo.LinkRow, event: repo.EventRow, deps: EngineDeps, fence?: Fence): Promise<InboundOutcome> {
  if (link.channel !== (deps.channel ?? 'whatsapp') || event.link_id !== link.id || event.organization_id !== link.organization_id) return 'handled';
  if (link.channel !== 'telegram') return runTurn(message, link, event, deps, fence);
  return observeTurn(link.organization_id, event.id, () => runTurn(message, link, event, deps, fence), message.telegramOrigin,
    link.channel === 'telegram' && message.kind === 'text' ? message.text ?? undefined : undefined);
}

async function runTurn(message: Inbound, link: repo.LinkRow, event: repo.EventRow, deps: EngineDeps, fence?: Fence): Promise<InboundOutcome> {
  const recipient = { phone: message.phone, userId: message.userId };
  const created = fence?.created ?? [];
  // 2) ruolo e collegamento ricontrollati sullo stato corrente
  const member = await repo.getMemberRole(link.user_id, link.organization_id);
  // ADR 015: ogni persona agisce con il PROPRIO ruolo, riletto a ogni messaggio (declassamento e uscita valgono subito).
  if (!member || !isChannelRole(member.role)) {
    return afterDelivery(await withhold(deps, recipient, event, link, 'not_member', fence), event, deps);
  }
  await repo.touchLink(link.id, { waUserId: message.userId, waPhone: message.phone });
  const now = deps.now();
  if (await repo.countRecentEvents(link.id, new Date(now.getTime() - 60_000).toISOString()) > (deps.ratePerMinute ?? RATE_PER_MINUTE)) {
    return afterDelivery(await finish(deps, recipient, event, [text('Troppi messaggi in un minuto: aspetta un momento e riprova.')], undefined, fence), event, deps);
  }

  let out: OutMessage[];
  try {
    out = await runAsMember({ userId: link.user_id, email: member.email, surface: link.channel }, async () => {
      const turn: Turn = { deps, link, role: member.role, event, today: romeDay(now), now, catalog: await loadCatalog(), out: [], created, hintDay: message.hintDay ?? null };
      await dispatch(turn, message);
      return turn.out;
    });
  } catch (error) {
    noteError(isTechnical(error) ? 'infrastructure' : error instanceof AppError || error instanceof ZodError ? 'business' : 'software');
    // Nessun contenuto del messaggio nei log ordinari.
    console.error('[whatsapp] elaborazione fallita', { kind: message.kind, error: diagnosticKind(error) });
    // «Non ho eseguito nessuna operazione» deve restare vero: le proposte nate prima dell'errore non restano
    // confermabili (chat o sito). L'evento resta salvato (`failed`): non si dice «non ho registrato nulla».
    await repo.supersedeProposals(created).catch(() => undefined);
    // Anche l'avviso dell'errore passa dal cancello: chi è stato revocato o rimosso durante la lettura riceve solo il suo.
    const gate = await recipientGate(link, message).catch((): Gate => 'ok');
    if (gate !== 'ok') return afterDelivery(await withhold(deps, recipient, event, link, gate, fence), event, deps);
    if (!(await closeEvent(event, { status: 'failed' }, fence))) return 'handled';
    const told = await deliver(deps.transport, recipient, [text('Per un problema tecnico non sono riuscito a elaborare il messaggio. Non ho eseguito nessuna operazione: riprova tra poco.')]);
    // Avviso partito: la persona sa che deve riprovare. Avviso perso: una riconsegna riprende il messaggio dopo due minuti.
    return told ? 'handled' : afterDelivery(false, event, deps);
  }
  // L'elaborazione può essere durata a lungo (lettura di una foto): chi riceve si ricontrolla ora.
  return afterDelivery(await finish(deps, recipient, event, out.length > 0 ? out : [text(HELP)], { link, message }, fence), event, deps);
}

/**
 * Rielaborazione di un evento già tentato. Se una proposta nata da quel tentativo è stata confermata (dal sito: la
 * risposta in chat non era partita) non si rielabora, perché ne nascerebbe una seconda confermabile per lo stesso fatto.
 * Altrimenti le sue proposte ancora aperte smettono di valere, in chat e sul sito, e la rielaborazione ne crea di nuove.
 */
async function reprocess(message: Inbound, link: repo.LinkRow, event: repo.EventRow, deps: EngineDeps, fence?: Fence): Promise<InboundOutcome> {
  if (await settleRetake(link, event) === 'confirmed') {
    const recipient = { phone: message.phone, userId: message.userId };
    return afterDelivery(await finish(deps, recipient, event, [text(acquiredConfirmedNotice(event.kind))], { link, message }, fence), event, deps);
  }
  return processEvent(message, link, event, deps, fence);
}

async function settleRetake(link: repo.LinkRow, event: repo.EventRow): Promise<'clean' | 'confirmed'> {
  const earlier = await repo.listEventProposals(link.id, event.id);
  if (earlier.some((p) => p.status === 'applying' || p.status === 'applied')) return 'confirmed';
  if (earlier.some((p) => p.status === 'open')) await repo.supersedeEventProposals(link.id, event.id);
  return 'clean';
}

/** Riconsegna di una risposta salvata e non partita: identica, senza rielaborare, solo a chi può ancora riceverla. */
async function resendStored(
  link: repo.LinkRow, message: Pick<Inbound, 'userId' | 'phone'>, event: repo.EventRow, deps: EngineDeps,
  select?: (reply: OutMessage[]) => OutMessage[],
): Promise<InboundOutcome> {
  if (event.reply_sent || !Array.isArray(event.reply)) return 'handled';
  const recipient = { phone: message.phone, userId: message.userId };
  if (link.channel !== (deps.channel ?? 'whatsapp') || event.link_id !== link.id || event.organization_id !== link.organization_id) return 'handled';
  const gate = await recipientGate(link, message, event.reply);
  // Il contenuto memorizzato viene SOSTITUITO dall'avviso: nessuna riconsegna futura potrà rimandarlo.
  if (gate !== 'ok') return afterDelivery(await withhold(deps, recipient, event, link, gate), event, deps);
  // Il controllo precedente riguarda sempre la risposta intera, anche quando manca solo una parte.
  const reply = event.reply as OutMessage[];
  const messages = select ? select(reply) : reply;
  const sent = messages.length > 0 && await deliver(deps.transport, recipient, messages);
  await deliveryResult(deps, event, sent);
  return afterDelivery(sent, event, deps);
}

async function deliveryResult(deps: EngineDeps, event: repo.EventRow, sent: boolean) {
  if (sent) await repo.patchEvent(event.id, { reply_sent: true });
  else if (deps.channel === 'telegram' && (event.kind === 'text' || event.kind === 'button') && event.processed_at) {
    await repo.releaseTelegramReply(event.id, event.processed_at);
  }
}

async function deliver(transport: Transport, to: { phone: string | null; userId: string | null }, messages: OutMessage[]): Promise<boolean> {
  let ok = true;
  for (const message of messages) ok = (await transport.send(to, message)) && ok;
  return ok;
}

/** Chiude l'evento. Con una presa in carico, solo se è ancora di questo tentativo; altrimenti si ritira. */
async function closeEvent(event: repo.EventRow, patch: { status: 'done' | 'failed'; reply?: OutMessage[]; reply_sent?: boolean }, fence?: Fence): Promise<boolean> {
  const completedAt = new Date().toISOString();
  if (!fence) {
    await repo.patchEvent(event.id, { ...patch, processed_at: completedAt });
    event.processed_at = completedAt;
    return true;
  }
  if (await repo.completeClaimed(event.id, fence.claimedAt, patch, completedAt)) {
    event.processed_at = completedAt;
    return true;
  }
  console.warn('[whatsapp] presa in carico superata: il tentativo non risponde');
  await repo.supersedeProposals(fence.created);
  return false;
}

/**
 * Chiude il turno. Con `guard` (ogni risposta che può contenere dati) ricontrolla ADESSO collegamento e
 * appartenenza: una lettura lenta può finire dopo una revoca, e in quel caso parte solo l'avviso.
 * Limite inevitabile: ciò che è già stato consegnato non si può ritirare.
 */
async function finish(
  deps: EngineDeps, to: { phone: string | null; userId: string | null }, event: repo.EventRow, messages: OutMessage[],
  guard?: { link: repo.LinkRow; message: Pick<Inbound, 'userId' | 'phone'> }, fence?: Fence,
): Promise<boolean> {
  if (guard) {
    const gate = await recipientGate(guard.link, guard.message, messages);
    if (gate !== 'ok') return withhold(deps, to, event, guard.link, gate, fence);
  }
  // La risposta si salva PRIMA dell'invio: se il canale la perde, la riconsegna la ritrova.
  if (!(await closeEvent(event, { status: 'done', reply: messages, reply_sent: false }, fence))) return true;
  // La chiusura può aver atteso Learning. Una revoca nel frattempo vale anche
  // per la risposta in memoria. Non attestare la consegna di dati trattenuti.
  if (guard && guard.link.channel === 'telegram' && isPilotTurn(event.id)) {
    const gate = await recipientGate(guard.link, guard.message, messages).catch(() => null);
    if (gate === null) {
      console.warn('[telegram] verifica destinatario non disponibile');
      await deliveryResult(deps, event, false);
      return false;
    }
    if (gate !== 'ok') {
      if (event.processed_at) await repo.withholdTelegramReply(event.id, event.processed_at);
      console.info('[telegram] risposta trattenuta dopo Learning', { reason: gate });
      return true;
    }
  }
  const sent = await deliver(deps.transport, to, messages);
  await deliveryResult(deps, event, sent);
  return sent;
}

/** Destinatario non più autorizzato: niente dati, solo l'avviso; le proposte ancora aperte smettono di valere. */
async function withhold(
  deps: EngineDeps, to: { phone: string | null; userId: string | null }, event: repo.EventRow, link: repo.LinkRow, gate: Exclude<Gate, 'ok'>, fence?: Fence,
): Promise<boolean> {
  const notice = [gateNotice(gate, deps.channel ?? 'whatsapp')];
  if (gate !== 'restricted') await repo.revokeOpenProposals(link.id);
  if (!(await closeEvent(event, { status: 'done', reply: notice, reply_sent: false }, fence))) return true;
  console.info('[whatsapp] risposta trattenuta', { reason: gate });
  const sent = await deliver(deps.transport, to, notice);
  await deliveryResult(deps, event, sent);
  return sent;
}

// ── Media acquisiti (Telegram): risposta al webhook subito, lettura dopo ────────
//   1. ACQUISIZIONE (`acquireInbound`, prima della risposta HTTP): l'evento si registra con ciò che serve a
//      rielaborarlo (id del file, tipo, didascalia, nome). Nessuna lettura, nessuna chiamata AI.
//   2. ELABORAZIONE (`processAcquired`, dopo la risposta): presa in carico atomica, destinatario ricontrollato
//      PRIMA di scaricare o leggere, riscontro in chat, poi lo stesso percorso di ogni messaggio.
//   3. RECUPERO (`telegram-updates.sweepTelegram`): ciò che un riavvio ha interrotto si riprende dal database.
/** Chi elabora un media acquisito lo tiene per questo tempo; poi il recupero può riprenderlo. */
export const ACQUIRED_LEASE_MS = 5 * 60_000;

export interface Acquired {
  outcome: InboundOutcome;
  /** Evento da elaborare dopo la risposta HTTP (nuovo, o ancora da concludere). */
  eventId: string | null;
}

export async function acquireInbound(message: Inbound, deps: EngineDeps, replyTo?: repo.Acquisition['replyTo']): Promise<Acquired> {
  const none = (outcome: InboundOutcome = 'handled'): Acquired => ({ outcome, eventId: null });
  const channel: ChannelName = deps.channel ?? 'whatsapp';
  if (!message.phone && !message.userId) return none();
  const link = await repo.findActiveLink({ channel, waUserId: message.userId, waPhone: message.phone });
  if (!link) {
    if (deps.acceptLinkCodes !== false) await handleUnlinked(message, deps);
    return none();
  }
  const { event, duplicate } = await repo.insertEvent({
    wamid: message.wamid, linkId: link.id, organizationId: link.organization_id, kind: message.kind,
    mediaId: message.media?.id ?? null, mediaMime: message.media?.mime ?? null,
    acquired: {
      caption: message.media?.caption ?? null, filename: message.media?.filename ?? null,
      // Testo e tocchi acquisiti (chat del sito): il recupero li rielabora dal solo database.
      ...(message.kind === 'text' && message.text !== null ? { text: message.text } : {}),
      ...(message.kind === 'button' && message.buttonId ? { buttonId: message.buttonId } : {}),
      ...(message.hintDay ? { day: message.hintDay } : {}),
      ...(channel === 'web' && message.kind === 'text' && replyTo ? { replyTo } : {}),
    },
  });
  if (!duplicate) return { outcome: 'handled', eventId: event.id };
  if (event.link_id !== link.id) return none();
  if (channel === 'telegram') noteDuplicate(link.organization_id, event.id);
  // Per i media Telegram il reinvio ha una sola porta (claimResend), anche se il webhook viene riconsegnato.
  if (event.status === 'done' && channel === 'telegram' && isAcquired(event)) return none();
  if (event.status === 'done') return none(await resendStored(link, message, event, deps));
  if (event.status !== 'received') return none();
  if (!isAcquired(event)) {
    // Registrato dal codice di prima del rilascio e rimasto a metà: quel processo potrebbe ancora leggerlo. Come faceva
    // quel codice, per due minuti si chiede a Telegram di riconsegnare; poi lo si adotta, così il 200 non lascia un
    // lavoro senza recupero. Adozione non riuscita (cambiato nel frattempo): la prossima riconsegna rivede lo stato.
    if (deps.now().getTime() - new Date(event.created_at).getTime() < STALE_MS) return none('busy');
    const adopted = await repo.adoptAcquired(event, { caption: message.media?.caption ?? null, filename: message.media?.filename ?? null });
    if (!adopted) return none('busy');
  }
  // Ancora da concludere: lo elabora chi ottiene la presa in carico (questo lavoro, quello di prima o il recupero).
  return { outcome: 'handled', eventId: event.id };
}

/**
 * Elaborazione di un media acquisito. La presa in carico atomica è l'unica porta: due richieste, un riavvio e il
 * recupero non lo elaborano mai insieme. `retake` = un tentativo precedente si è interrotto: niente secondo
 * riscontro, e le sue proposte si sistemano prima di rileggere (`reprocess`).
 */
export async function processAcquired(message: Inbound, eventId: string, deps: EngineDeps, leaseMs: number = ACQUIRED_LEASE_MS): Promise<InboundOutcome> {
  const claim = await repo.claimEvent(eventId, leaseMs, deps.now());
  if (!claim) return 'handled'; // già concluso, oppure lo tiene un altro tentativo
  const { event, retake } = claim;
  const fence: Fence = { claimedAt: event.processed_at as string, created: [] };
  const recipient = { phone: message.phone, userId: message.userId };
  const link = event.link_id ? await repo.getLink(event.link_id) : null;
  if (!link) {
    await closeEvent(event, { status: 'failed' }, fence);
    return 'handled';
  }
  // Prima di scaricare o leggere: chi ha mandato il file può ancora ricevere dati della pasticceria?
  const gate = await recipientGate(link, message);
  if (gate !== 'ok') return afterDelivery(await withhold(deps, recipient, event, link, gate, fence), event, deps);
  // Riscontro, una volta sola. La lettura non esegue operazioni: ciò che ne nasce passa dal riepilogo e dal tap.
  if (!retake) await deps.transport.send(recipient, text(acquiredNotice(event.kind)));
  return retake ? reprocess(message, link, event, deps, fence) : processEvent(message, link, event, deps, fence);
}

/**
 * Ripresa, chiesta dalla persona, di un evento già CONCLUSO senza risultato (chat del sito): elaborazione fallita
 * (`failed`) o lettura del file non riuscita per un problema tecnico. Stesso evento, stesso file, stesse chiavi: non
 * nasce un secondo messaggio. Passa dalla rielaborazione (`reprocess`): se una proposta nata da quell'evento è stata
 * confermata non si rilegge nulla, e le sue proposte ancora aperte smettono di valere prima di crearne di nuove.
 */
export async function retryConcluded(message: Inbound, eventId: string, deps: EngineDeps, leaseMs: number = ACQUIRED_LEASE_MS): Promise<InboundOutcome> {
  if (!(await repo.reopenConcluded(eventId))) return 'handled'; // non ripetibile, o già ripreso da un altro
  const claim = await repo.claimEvent(eventId, leaseMs, deps.now());
  if (!claim) return 'handled';
  const { event } = claim;
  const fence: Fence = { claimedAt: event.processed_at as string, created: [] };
  const recipient = { phone: message.phone, userId: message.userId };
  const link = event.link_id ? await repo.getLink(event.link_id) : null;
  if (!link) {
    await closeEvent(event, { status: 'failed' }, fence);
    return 'handled';
  }
  const gate = await recipientGate(link, message);
  if (gate !== 'ok') return afterDelivery(await withhold(deps, recipient, event, link, gate, fence), event, deps);
  return reprocess(message, link, event, deps, fence);
}

/** Un solo reinvio della risposta salvata, limitato alle parti senza conferma se ne conosciamo gli esiti. */
export async function resendAcquired(
  message: Inbound, event: repo.EventRow, deps: EngineDeps, select?: (reply: OutMessage[]) => OutMessage[],
): Promise<boolean> {
  const claimed = await repo.claimResend(event, deps.now());
  if (!claimed?.link_id) return false;
  const link = await repo.getLink(claimed.link_id);
  if (!link) return false;
  console.info('[whatsapp] risposta non partita: nuovo invio dal recupero');
  await resendStored(link, message, claimed, deps, select);
  return true;
}

/** Recupero: media che nessun tentativo ha concluso in tempo. Si chiude con un avviso, senza dati e senza proposte aperte. */
export async function expireAcquired(message: Inbound, event: repo.EventRow, deps: EngineDeps): Promise<boolean> {
  const recipient = { phone: message.phone, userId: message.userId };
  const link = event.link_id ? await repo.getLink(event.link_id) : null;
  const gate: Gate = link ? await recipientGate(link, message) : 'unlinked';
  let notice: OutMessage;
  if (gate !== 'ok') {
    if (link) await repo.revokeOpenProposals(link.id);
    notice = gateNotice(gate, deps.channel ?? 'whatsapp');
  } else {
    notice = text(await settleRetake(link!, event) === 'confirmed' ? acquiredConfirmedNotice(event.kind) : acquiredGiveUpNotice(event.kind));
  }
  if (!(await repo.failAcquired(event, [notice]))) return false; // ripreso o chiuso da un altro nel frattempo
  console.info('[whatsapp] media acquisito non concluso: chiuso dal recupero');
  if (await deliver(deps.transport, recipient, [notice])) await repo.patchEvent(event.id, { reply_sent: true });
  return true;
}

/**
 * Mittente senza collegamento attivo: non legge dati, non crea proposte, non modifica nulla. Riceve
 * solo le istruzioni per collegarsi, oppure — con un codice generato dalla SUA sessione del sito —
 * completa il collegamento. Organizzazione e ruolo vengono dal collegamento avviato sul sito.
 */
async function handleUnlinked(message: Inbound, deps: EngineDeps): Promise<void> {
  const recipient = { phone: message.phone, userId: message.userId };
  const channel: ChannelName = deps.channel ?? 'whatsapp';
  const words = CHANNEL_WORDS[channel];
  const { duplicate } = await repo.insertEvent({ wamid: message.wamid, linkId: null, organizationId: null, kind: message.kind });
  if (duplicate) return;
  const code = message.kind === 'text' ? /^\s*collega\s+(\d{4})\s?(\d{4})\s*$/iu.exec(message.text ?? '') : null;
  if (!code) {
    // Se questa identità aveva un collegamento chiuso da altri, lo si dice (senza alcun dato della pasticceria).
    const last = await repo.findLastRevokedLink({ channel, waUserId: message.userId, waPhone: message.phone });
    const notice = last?.revoked_reason === 'member_removed' ? notMemberNotice(channel)
      : last?.revoked_reason === 'owner' ? revokedByOwnerNotice(channel) : words.unlinked;
    await deps.transport.send(recipient, text(notice));
    return;
  }

  const tooMany = `Troppi tentativi con codici non validi. Riprova tra dieci minuti con un codice nuovo, generato dal sito in ${words.settings}.`;
  const result = await claimChannelCode(message, channel, code[1] + code[2], deps.now());
  const replies: Record<string, string> = {
    linked: 'Collegamento riuscito: da adesso puoi scrivermi le operazioni della pasticceria, con il tuo account e il tuo ruolo. Le modifiche partono solo dopo il tuo tap di conferma.',
    unknown_code: `Codice non valido. Generane uno nuovo dal sito, in ${words.settings}.`,
    expired_code: `Codice scaduto. Generane uno nuovo dal sito, in ${words.settings}.`,
    not_member: 'Questo codice non vale più: chi lo ha generato non fa più parte della pasticceria.',
    sender_already_linked: `${words.sender} è già collegat${channel === 'telegram' ? 'a' : 'o'} a un altro account: va scollegat${channel === 'telegram' ? 'a' : 'o'} prima dal sito.`,
    no_identity: `Non riesco a identificare ${channel === 'telegram' ? 'questa chat' : 'questo numero'}.`,
    too_many_attempts: tooMany,
  };
  if (result.outcome === 'linked') {
    const link = result.link_id ? await repo.getLink(result.link_id).catch(() => null) : null;
    if (link && link.status === 'active' && link.channel === channel) {
      const role = await repo.getMembershipRole(link.user_id, link.organization_id).catch(() => null);
      if (role === 'viewer') replies.linked = 'Collegamento riuscito. Hai accesso in sola lettura. Prova «Prossimi ritiri» o «Stato del turno». Per registrare un’operazione chiedi al titolare di cambiare il tuo ruolo.';
      if (role === 'owner' || role === 'baker') replies.linked = `Collegamento riuscito. Sei ${role === 'owner' ? 'titolare' : 'responsabile del laboratorio'}. Prova «Stato del turno» o «Chiudi il banco». Le modifiche partono solo dopo il tuo tap di conferma. Se perdi la risposta, scrivi «Ultima ricevuta».`;
    }
  }
  await deps.transport.send(recipient, text(replies[result.outcome] ?? replies.unknown_code));
}

// I due canali condividono il limite locale e la verifica atomica in PostgreSQL.
export async function claimChannelCode(message: Inbound, channel: ChannelName, digits: string, now: Date): ReturnType<typeof repo.claimLink> {
  const key = `${channel}:${message.userId ?? message.phone ?? ''}`;
  const nowMs = now.getTime();
  const attempt = claimAttempts.get(key);
  if (attempt && attempt.resetAt > nowMs && attempt.count >= 5) {
    return { outcome: 'too_many_attempts' };
  }
  claimAttempts.set(key, attempt && attempt.resetAt > nowMs ? { ...attempt, count: attempt.count + 1 } : { count: 1, resetAt: nowMs + 600_000 });

  // Mai il numero o l'identificativo interi: solo un'etichetta per riconoscere il collegamento nelle Impostazioni.
  const hint = channel === 'telegram'
    ? `Telegram •••• ${(message.userId ?? '').replace(/\D/gu, '').slice(-4)}`
    : message.phone ? `•••• ${message.phone.slice(-4)}` : (message.profileName?.slice(0, 40) ?? 'WhatsApp');
  const result = await repo.claimLink({
    channel, codeHash: createHash('sha256').update(digits).digest('hex'),
    waUserId: message.userId, waPhone: message.phone, phoneNumberId: message.phoneNumberId, displayHint: hint,
  });
  if (result.outcome === 'linked') claimAttempts.delete(key);
  return result;
}

// ── Smistamento ──────────────────────────────────────────────────────────────
/** Il recupero può ripetere una scrittura interrotta. Si entra solo dopo aver escluso Analisi. */
async function beginOperations(turn: Turn): Promise<void> {
  await repo.expireProposals(turn.link.id);
  await recoverInterrupted(turn);
}

async function consultQuery(turn:Turn, body:string, message:Inbound, legacy: ReturnType<typeof interpretAnalytics>) {
  if (turn.link.channel !== 'telegram' || !isChannelRole(turn.role) || !body.trim()) return false;
  const calendar=queryPeriod(body,turn.today);
  const reading=consultation(body) || wantsQuery(body,calendar);
  const follow=possibleFollowUp(body,calendar);
  if (!reading && !legacy && !follow) return false;
  const legacyGuard=legacy && 'reply' in legacy && !legacy.reply.startsWith('Indica un periodo');
  if (legacyGuard && legacy.reply!==ANALYTICS_READ_ONLY) return false;
  if (legacy && 'actionId' in legacy && legacy.actionId==='analytics.production_need') {
    if (!respectsPeriod(legacy.actionId,legacy.payload,calendar,turn.today)) {
      turn.out.push(text('Per la produzione prevista indica un solo giorno valido.')); return true;
    }
    return false;
  }
  const who = {linkId:turn.link.id,userId:turn.link.user_id,organizationId:turn.link.organization_id,role:turn.role};
  const origin=message.telegramOrigin;
  let previous:QueryMemory|undefined;
  if (follow) {
    try {
      previous=readMemory(await repo.previousEvent(turn.event,turn.link.id),turn.event,turn.now.getTime(),who,turn.catalog,origin);
    } catch (error) { logTechnical('filo','queryContext',error); }
  }
  if (!reading && !legacy && !previous?.plan.pending) return false;
  const result=planQuery(body,calendar,turn.catalog,previous);
  if (legacyGuard && result?.read?.actionId!=='analytics.telegram_scenario' && result?.read?.actionId!=='analytics.telegram_price_scenario') return false;
  if (!result) {
    if (legacy && 'actionId' in legacy && !respectsPeriod(legacy.actionId,legacy.payload,calendar,turn.today)) {
      turn.out.push(text(calendar.issue ?? 'Questa lettura non copre il periodo richiesto. Indica una data o un intervallo diverso.'));
      return true;
    }
    if (reading) {
      turn.readOnly=true;
      if (calendar.explicit) turn.calendar=calendar;
    }
    return false;
  }
  turn.readOnly=true;
  const {plan,ask,prior,limit}=result;
  if (plan?.periods.some(p=>p.to>turn.today)) {
    turn.out.push(text('Per i dati storici scegli un periodo che termini entro oggi.')); return true;
  }
  try {
    if (ask) turn.out.push(text(ask));
    else if (plan) {
      const ctx=await contextFor(turn,randomUUID(),null);
      const lines:string[]=[];
      let owner=false;
      for (const {actionId,payload} of result.read ? [result.read] : callsFor(plan,turn.today)) {
        noteAction(actionId);
        if (!ACTIONS.get(actionId)?.roles.includes('viewer')) owner=true;
        const answer=await readAnswer(actionId,payload,turn.role,ctx);
        lines.push(...answer.lines);
      }
      if (limit) lines.push(limit);
      if (calendar.inferred) lines.unshift('Ho usato gli ultimi sei mesi civili completi.');
      turn.out.push({type:'text',body:lines.join('\n'),analyticsAudience:owner?'owner':'member'});
    }
    if (plan) {
      const queryContext:QueryMemory={...who, version:1, plan, prior, sent:origin?.telegramDate, update:origin?.updateId};
      // Conserva il normale testo acquisito, mai il testo di Analisi nel contesto per il modello.
      const typed = !legacy && message.kind==='text' && !turn.event.transcript?.text
        ? {text:body,issues:[],status:'leggibile',source:'typed'} : {};
      await saveContext(turn,{...typed,queryContext}).catch(err=>logTechnical('filo','salvaQuery',err));
    }
  } catch (error) {
    noteError(isTechnical(error)?'infrastructure':error instanceof AppError || error instanceof ZodError?'business':'software');
    logTechnical('lettura','query',error);
    turn.out.push(text(error instanceof ActionRefused && error.reason==='schema'
      ? 'Non ho potuto verificare i parametri della consultazione. Ricontrolla articolo, quantità e periodo.'
      : userMessage(error)));
  }
  return true;
}

async function consultAnalytics(turn: Turn, body: string, attachment = false, message?:Inbound): Promise<boolean> {
  if (turn.link.channel === 'whatsapp') return false;
  const question = interpretAnalytics(body, { today: turn.today, catalog: turn.catalog, defaultDay: turn.hintDay });
  if (message && await consultQuery(turn, body, message, question)) return true;
  if (!question) return false;
  if (!('reply' in question)) noteAction(question.actionId);
  if (attachment || 'reply' in question) {
    turn.out.push(text('reply' in question ? question.reply : ANALYTICS_READ_ONLY));
    return true;
  }
  try {
    const ctx = await contextFor(turn, randomUUID(), null);
    const { lines } = await readAnswer(question.actionId, question.payload, turn.role, ctx);
    // Marcatore sulla risposta, in un'unica scrittura. Nessun dato finanziario nel contesto AI.
    turn.out.push({ type: 'text', body: lines.join('\n'), analyticsAudience: question.actionId === 'analytics.period_result' ? 'owner' : 'member' });
  } catch (error) {
    noteError(isTechnical(error) ? 'infrastructure' : error instanceof AppError || error instanceof ZodError ? 'business' : 'software');
    logTechnical('lettura', question.actionId, error);
    turn.out.push(text(userMessage(error)));
  }
  return true;
}

function readOnlyCaption(turn: Turn, caption?: string | null): boolean {
  if (turn.link.channel !== 'telegram' || !caption || !consultation(caption)) return false;
  turn.out.push(text('Per consultare i dati scrivi la domanda senza allegati. Non ho aperto operazioni sul documento.'));
  return true;
}

async function dispatch(turn: Turn, message: Inbound): Promise<void> {
  // La persona ha scelto una domanda in «Da confermare». Anche dopo un riavvio valgono solo la
  // domanda e il testo acquisiti insieme. Nessun ripiego sull'ultima domanda o su un nuovo comando.
  const saved = turn.event.transcript?.acquired as repo.Acquisition | undefined;
  if (turn.link.channel === 'web' && saved?.replyTo) {
    const p = await repo.getProposal(saved.replyTo.id);
    const question = webQuestion(turn.link, p, saved.replyTo, turn.now);
    const body = saved.text?.trim();
    if (!p || !question?.acceptsText || !body) {
      turn.out.push(text('La domanda non è più disponibile per questa risposta. Controlla «Da confermare».'));
      return;
    }
    const bare = fold(body).replace(/[^\p{L}\d ]+/gu, ' ').replace(/\s+/gu, ' ').trim();
    if (CONFIRM_WORDS.test(bare) || CANCEL_WORDS.test(bare)
      || interpretAnalytics(body, { today: turn.today, catalog: turn.catalog })
      || !(await answer(turn, p, body))) {
      turn.out.push(text('Rispondi alla domanda selezionata. Per altre richieste, apri la chat dalla pagina Oggi.'));
    }
    return;
  }
  // Sfogliare un DDT non deve neppure tentare il recupero di altre conferme interrotte.
  if (message.kind === 'button') {
    const parsed = parseButtonId(message.buttonId ?? '');
    if (!parsed || isDdtView(parsed.verb)) return onButton(turn, message.buttonId ?? '');
  }
  if (message.kind !== 'text' && message.kind !== 'audio') {
    if (message.media?.caption && await consultAnalytics(turn, message.media.caption, true)) return;
    if (readOnlyCaption(turn, message.media?.caption)) return;
    await beginOperations(turn);
  }
  switch (message.kind) {
    case 'button': return onButton(turn, message.buttonId ?? '');
    case 'text': {
      const body = (message.text ?? '').trim();
      if (await consultAnalytics(turn, body, false, message)) return;
      if (turn.readOnly || (turn.link.channel === 'telegram' && consultation(body))) turn.readOnly = true;
      else await beginOperations(turn);
      if (/^\s*collega\s+\d{4}\s?\d{4}\s*$/iu.test(body)) {
        const chat = (turn.deps.channel ?? 'whatsapp') !== 'whatsapp';
        turn.out.push(text(`${chat ? 'Questa chat è già collegata' : 'Questo numero è già collegato'} alla tua pasticceria.`));
        return;
      }
      // Rielaborazione dello stesso evento: la riformulazione già pagata per questo testo resta sull'evento.
      const kept = storedPhrase(turn.event.transcript, body);
      const typed = { text: body, issues: [], status: 'leggibile', source: 'typed', ...(kept ? { rephrase: kept } : {}) } satisfies StoredTranscript & { rephrase?: PhraseRecord };
      // Con `forEvent` un testo acquisito (chat del sito) conserva ciò che serve a rielaborarlo dopo un'interruzione.
      const transcript = forEvent(turn.event, typed);
      await repo.patchEvent(turn.event.id, { transcript });
      turn.event.transcript = { ...transcript };
      return onText(turn, body);
    }
    case 'audio': {
      const transcript = await readMedia(turn, message, 'audio');
      if (!transcript) return;
      if (await consultAnalytics(turn, transcript.text, false, message)) return;
      if (turn.readOnly || (turn.link.channel === 'telegram' && consultation(transcript.text))) turn.readOnly = true;
      else await beginOperations(turn);
      turn.out.push(text(`🎙️ «${transcript.text.replace(/\s+/gu, ' ').trim()}»`));
      return onText(turn, transcript.text);
    }
    case 'image': {
      const transcript = await readMedia(turn, message, 'immagine');
      if (!transcript) return;
      return onMedia(turn, message.media?.caption?.trim() || await lateCaption(turn), transcript);
    }
    case 'document': {
      const transcript = await readPdf(turn, message);
      if (!transcript) return;
      return onMedia(turn, message.media?.caption?.trim() || await lateCaption(turn), transcript);
    }
    default:
      turn.out.push(text('Posso leggere messaggi di testo, vocali, foto e PDF.'));
  }
}

// ── Lettura dei media: al più UNA chiamata MiMo per evento ───────────────────
function mimoFailure(result: MimoResult, what: 'vocale' | 'foto'): string {
  switch (result.outcome) {
    case 'senza_contenuto_leggibile':
      return what === 'vocale' ? 'Nel vocale non sento parole comprensibili. Riprova più vicino al telefono, oppure scrivimelo.' : 'Nella foto non c\'è testo leggibile. Riprova con più luce e il foglio intero nell\'inquadratura.';
    case 'troncata':
      return 'La lettura si è interrotta prima della fine: non la uso, perché mancherebbero delle righe. Fotografa il documento in due parti.';
    case 'errore_tecnico':
      return result.reason === 'non_configurato'
        ? `La lettura di ${what === 'vocale' ? 'vocali' : 'foto'} non è attiva in questo ambiente: scrivimi il messaggio a parole.`
        : `Per un problema tecnico non sono riuscito a leggere ${what === 'vocale' ? 'il vocale' : 'la foto'}. Non significa che fosse ${what === 'vocale' ? 'vuoto' : 'vuota'}: rimandamel${what === 'vocale' ? 'o' : 'a'} tra poco.`;
    default:
      return 'Lettura non riuscita.';
  }
}

async function readMedia(turn: Turn, message: Inbound, mode: 'audio' | 'immagine'): Promise<StoredTranscript | null> {
  const what = mode === 'audio' ? 'vocale' : 'foto';
  // Evento già letto (riapertura o rielaborazione): la trascrizione salvata vale.
  if (turn.event.transcript && typeof turn.event.transcript.text === 'string') return turn.event.transcript as unknown as StoredTranscript;
  if (!message.media) { turn.out.push(text('Non ho ricevuto il file.')); return null; }
  if (mode === 'immagine' && message.media.mime && !/^image\/(?:jpeg|png|webp)$/u.test(message.media.mime)) {
    turn.out.push(text('Formato immagine non supportato: mandami una foto JPEG o PNG.'));
    return null;
  }
  const file = await turn.deps.transport.media(message.media.id, mode === 'audio' ? MAX_AUDIO_BYTES : MAX_IMAGE_BYTES);
  if (!file) {
    await repo.patchEvent(turn.event.id, { transcript_status: 'errore_tecnico' });
    turn.out.push(text(`Non riesco a scaricare ${what === 'vocale' ? 'il vocale' : 'la foto'}: rimandalo${what === 'vocale' ? '' : 'la'}.`));
    return null;
  }
  const seconds = mode === 'audio' ? opusSeconds(file.bytes) : null;
  if (mode === 'audio' && seconds !== null && seconds > MAX_AUDIO_SECONDS) {
    turn.out.push(text('Il vocale è troppo lungo: mandamene uno sotto i due minuti, o dividilo.'));
    return null;
  }
  const sha = createHash('sha256').update(file.bytes).digest('hex');
  // Stesso file già letto per questo collegamento: si riusa la lettura, zero chiamate.
  const known = await repo.findTranscriptBySha(turn.link.id, sha);
  if (known?.transcript) {
    const reused = forEvent(turn.event, { ...(known.transcript as unknown as StoredTranscript), source: 'reused' as const, reused_from: known.id });
    await repo.patchEvent(turn.event.id, { transcript: reused, transcript_status: known.transcript_status ?? 'leggibile', media_sha256: sha });
    // Anche in memoria: l'azione chiesta nella didascalia parte in questo stesso turno e deve trovare la sorgente.
    turn.event.transcript = reused as unknown as Record<string, unknown>;
    turn.event.media_sha256 = sha;
    return reused;
  }
  const media = { mode, bytes: file.bytes, mime: file.mime ?? message.media.mime ?? (mode === 'audio' ? 'audio/ogg' : 'image/jpeg'), seconds };
  // Le foto vanno a Claude solo se scelto per il canale; i vocali restano a MiMo. Nessun ripiego da uno all'altro.
  const claude = mode === 'immagine' && photoGoesToClaude(turn.deps.claude) ? turn.deps.claude : null;
  const read = async () => {
    notePath('media');
    const r = claude ? await transcribePhoto(media, claude) : await transcribe(media, turn.deps.mimo);
    // Contatori e costi, mai il contenuto.
    await repo.insertAiCall({
      eventId: turn.event.id, organizationId: turn.link.organization_id, mode, model: claude ? claude.photoModel : MIMO_MODEL, outcome: r.outcome,
      inputTokens: r.usage.inputTokens, outputTokens: r.usage.outputTokens, latencyMs: r.usage.latencyMs, cost: r.usage.cost,
    }).catch(() => undefined);
    return r;
  };
  let result = await read();
  // Un vocale breve che torna «senza parole» o con un errore di lettura: un secondo tentativo, poi si dice (dal vivo
  // 11/12: 3 vocali su 4 persi). Una sola ripetizione, solo per i vocali; ogni chiamata resta contata.
  if (mode === 'audio' && (result.outcome === 'senza_contenuto_leggibile' || result.outcome === 'errore_tecnico')
      && !(result.outcome === 'errore_tecnico' && result.reason === 'non_configurato')) {
    const again = await read();
    // Vale il secondo solo se ha letto qualcosa: altrimenti si dice il primo esito (vuoto resta vuoto).
    if (again.outcome === 'leggibile' || again.outcome === 'parziale') result = again;
  }
  if (result.outcome !== 'leggibile' && result.outcome !== 'parziale') {
    noteModelFailure(result.outcome === 'errore_tecnico' ? result.reason : result.outcome);
    await repo.patchEvent(turn.event.id, { transcript_status: result.outcome === 'troncata' ? 'errore_tecnico' : result.outcome, media_sha256: sha });
    turn.out.push(text(mimoFailure(result, what)));
    return null;
  }
  const stored = forEvent(turn.event, { text: result.transcript.text, issues: result.transcript.issues, status: result.transcript.status, source: 'mimo',
    reader: { provider: claude ? 'claude' : 'mimo', model: claude ? claude.photoModel : MIMO_MODEL, origin_event_id: turn.event.id, fallback: false },
  });
  await repo.patchEvent(turn.event.id, { transcript: stored, transcript_status: result.outcome, media_sha256: sha });
  turn.event.transcript = stored as unknown as Record<string, unknown>;
  turn.event.media_sha256 = sha;
  return stored;
}

async function readPdf(turn: Turn, message: Inbound): Promise<StoredTranscript | null> {
  if (turn.event.transcript && typeof turn.event.transcript.text === 'string') return turn.event.transcript as unknown as StoredTranscript;
  if (!message.media || message.media.mime !== 'application/pdf') {
    turn.out.push(text('Posso leggere solo documenti PDF, oltre a foto e vocali.'));
    return null;
  }
  const file = await turn.deps.transport.media(message.media.id, MAX_PDF_BYTES);
  if (!file) { turn.out.push(text('Non riesco a scaricare il PDF: rimandalo.')); return null; }
  let body = '';
  try {
    // PDF con testo estraibile: parser esistente, nessuna chiamata AI.
    body = await extractPdfText(new File([new Uint8Array(file.bytes)], message.media.filename ?? 'documento.pdf', { type: 'application/pdf' }));
  } catch {
    turn.out.push(text('Non riesco ad aprire questo PDF. Mandami una foto delle pagine.'));
    return null;
  }
  if (body.trim().length < 20) {
    turn.out.push(text('Questo PDF non ha testo estraibile (è una scansione): mandami una foto delle pagine.'));
    return null;
  }
  const stored = forEvent(turn.event, { text: body, issues: [], status: 'leggibile', source: 'pdf' });
  const pdfSha = createHash('sha256').update(file.bytes).digest('hex');
  await repo.patchEvent(turn.event.id, { transcript: stored, transcript_status: 'leggibile', media_sha256: pdfSha });
  turn.event.transcript = stored as unknown as Record<string, unknown>;
  turn.event.media_sha256 = pdfSha;
  return stored;
}

// ── Contesto delle azioni ────────────────────────────────────────────────────
async function sourceOf(turn: Turn, eventId: string | null): Promise<SourceMedia | null> {
  if (!eventId) return null;
  const event = eventId === turn.event.id ? turn.event : await repo.getEvent(eventId);
  if (!event || event.link_id !== turn.link.id || !event.media_id || typeof event.transcript?.text !== 'string') return null;
  const transcript = event.transcript as unknown as StoredTranscript;
  return {
    eventId: event.id, text: transcript.text, issues: transcript.issues ?? [], sha256: event.media_sha256 ?? null,
    async file() {
      const media = await turn.deps.transport.media(event.media_id!, MAX_PDF_BYTES);
      if (!media) throw new BusinessRuleError('Non riesco a riscaricare il file originale: rimandamelo.');
      const mime = media.mime ?? event.media_mime ?? 'image/jpeg';
      const ext = mime === 'application/pdf' ? 'pdf' : mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : 'jpg';
      return new File([new Uint8Array(media.bytes)], `whatsapp-${event.id.slice(0, 8)}.${ext}`, { type: mime });
    },
  };
}

async function contextFor(turn: Turn, requestKey: string, sourceEventId: string | null): Promise<ActionContext> {
  return {
    today: turn.today, now: turn.now, userId: turn.link.user_id, organizationId: turn.link.organization_id,
    catalog: turn.catalog, channel: turn.link.channel, source: await sourceOf(turn, sourceEventId), requestKey,
  };
}

const RECIPE_FRAMES: ReadonlySet<string> = new Set(['plan', 'produced', 'preparation', 'commercial', 'booking', 'booking_ref', 'check', 'sale', 'counter_close', 'counter_waste']);
const isDdtArrival = (draft: Draft | null | undefined) =>
  !!draft && !draft.payload.invoiceId && draft.payload.arrivalChoice === undefined && (draft.actionId === RECEIVE_ACTION || draft.actionId === PRACTICE_OPEN);
const expiry = (turn: Turn) => new Date(turn.now.getTime() + PROPOSAL_TTL_MS).toISOString();

// ── Testo ────────────────────────────────────────────────────────────────────
async function onText(turn: Turn, body: string): Promise<void> {
  if (!body) { turn.out.push(text(HELP)); return; }
  // Anche con il provider non configurato, un'ipotesi non diventa un comando.
  if (turn.link.channel === 'telegram' && turn.deps.claude?.textMode === 'haiku' && addition(body)
      && (body.length > MAX_PHRASE_CHARS || !isTextAiActive(turn.deps.claude))) {
    turn.out.push(text('Non riesco a leggere questa simulazione. Riprova con giorno, quantità e ricetta.'));
    return;
  }
  // Una consultazione non completa una bozza, non cambia il giorno del piano
  // e non sceglie una voce di un menu precedente.
  if (turn.readOnly) return routeText(turn, body, []);
  const open = (await repo.listOpenProposals(turn.link.id)).filter(p => !legacyInterpretation(p));
  if (turn.link.channel === 'telegram' && await telegramRecipeTurn(turn, body, open)) {
    notePath('recipes');
    return;
  }
  const pending = open.find(p => isFormatChoice(p) || p.kind === 'question' || (p.kind === 'write' && (p.pending as StoredPending | null)?.field === 'amend'));
  notePath('routing');
  await routeText(turn, body, open);
  // Mai ripetere una vecchia anteprima come risposta a una lettura indipendente.
  if (!pending || !newTopic(body) || !turn.out.length || turn.role === 'viewer') return;
  // Se il nuovo turno ha chiesto un dato, la sua domanda resta in primo piano.
  if (turn.created.length && turn.out.some(m => m.type === 'buttons' && m.buttons.some(b =>
    ['answer', 'choice'].includes(parseButtonId(b.id)?.verb ?? '')))) return;
  const still = await repo.getProposal(pending.id);
  if (!still || still.status !== 'open' || still.revision !== pending.revision || !still.pending) return;
  const reminder = 'Resta in sospeso ' + (still.action_id === 'recipes.import' ? 'la ricetta' : reminderLabel(still.action_id)) + '.';
  // I pulsanti della nuova proposta restano gli ultimi della conversazione.
  if (turn.created.length) { turn.out.push(text(reminder)); return; }
  turn.out.push({ type: 'buttons', body: reminder,
    buttons: [{ id: buttonId(still.id, still.revision, 'resume'), title: 'Riprendi' }] });
}

function isFormatChoice(p?: repo.ProposalRow) {
  return p?.kind === 'choice' && p.action_id === 'documents.archive_source' &&
    (p.pending as StoredPending | null)?.options?.some(o => o.draft?.payload.packageMode === 'manual' && o.label === 'Riga per riga');
}

// Una risposta scritta durante la scelta vale solo per la confezione che identifica
// senza ambiguità. Non accetta in blocco gli altri formati né attiva la memoria.
async function replyToFormats(turn: Turn, proposal: repo.ProposalRow, body: string) {
  const stored = proposal.payload as unknown as StoredPayload;
  const draft = structuredClone(stored.draft);
  if (!draft || newTopic(body)) return false;
  const lines = draft.payload.lines as DocumentDraftLine[];
  const first = lines.find(isPackage);
  if (!first) return false;
  const matches = lines.flatMap((l, i) => {
    if (!isPackage(l) || l.uncertain || l.check || (l.doubt && l.doubt !== 'unit')) return [];
    const result = packageAnswer(l, i, body, draft.payload.packageMode === 'remember');
    return result ? [{ i, result }] : [];
  });
  if (matches.length === 1) {
    const { i, result } = matches[0];
    lines[i] = result;
    await takeChoice(turn, proposal, { draft, label: rowLabel(result) });
    return true;
  }
  if (!matches.length && !clarificationOnly(body, first)) return false;
  const options = (proposal.pending as StoredPending | null)?.options ?? [];
  turn.out.push(optionsMessage(proposal.id, proposal.revision, 'choice',
    'Non ho registrato nulla. Puoi indicare riga e formato, ad esempio «riga 2, 1 CFZ = 1,6 kg».\n' + proposal.summary,
    options.map(o => o.label)));
  return true;
}

function specificRequest(body: string, context: { today: string; catalog: Catalog; defaultDay: string | null }) {
  return ddtPriceRequest(body) ?? invoiceRequest(body) ?? protectedStockRequest(body, context)
    ?? invoicePriceRequest(body, context.catalog) ?? workshopIntent(body, context) ?? operationalRequest(body, context);
}

async function consultText(turn: Turn, body: string): Promise<void> {
  notePath('routing');
  const context = { today: turn.today, catalog: turn.catalog, defaultDay: turn.hintDay };
  const hint = channelReply(body);
  if (hint) { turn.out.push(text(hint)); return; }
  const specific = specificRequest(body, context);
  if (specific) return presentAll(turn, specific, null);
  if (!commercialMessage(body) && await aiText(turn, body, [])) return;
  const outcomes = interpret(body, { ...context, previous: await previousTopic(turn), defaultDay: turn.hintDay ?? await spokenDay(turn) });
  const again = outcomes.every(unrecognised) ? await freePhrase(turn, body) : null;
  await presentAll(turn, again?.outcomes ?? outcomes, null);
}

async function routeText(turn: Turn, body: string, open: repo.ProposalRow[]): Promise<void> {
  const bare = fold(body).replace(/[^\p{L}\d ]+/gu, ' ').replace(/\s+/gu, ' ').trim();

  if (/^(?:mostra(?:mi)? |fammi vedere )?(?:l )?(?:ultima ricevuta|ultime ricevute|ultima conferma|ultima operazione)$/u.test(bare)) {
    const work = await repo.memberWork(turn.link.user_id, turn.link.organization_id);
    const receipts = work.receipts.slice(0, bare.includes('ultime') ? 5 : 1);
    if (!receipts.length) turn.out.push(text('Non trovo ricevute delle tue conferme in chat.'));
    for (const receipt of receipts) {
      const when = new Date(receipt.at).toLocaleString('it-IT', { timeZone: 'Europe/Rome', dateStyle: 'short', timeStyle: 'short' });
      turn.out.push(text(`Ricevuta del ${when}`, ...(turn.link.channel === 'whatsapp' ? receipt.lines : receipt.overview ?? receipt.lines)));
    }
    return;
  }
  if (turn.readOnly) return consultText(turn, body);
  // Una risposta scritta non conferma mai una scrittura: serve il pulsante.
  if (CONFIRM_WORDS.test(bare)) {
    const waiting = open.find((p) => p.kind === 'write' && !p.pending);
    turn.out.push(text(waiting
      ? `Per confermare tocca il pulsante «${(waiting.payload as unknown as StoredPayload).confirmLabel ?? 'Conferma'}» sotto il riepilogo: una risposta scritta non conferma un'operazione.`
      : 'Non c\'è nessuna proposta in attesa di conferma.'));
    return;
  }
  if (bare === 'scarta la proposta del piano') {
    const proposals = open.filter(p => {
      const frame = (p.payload as unknown as StoredPayload)?.frame;
      return p.action_id === 'production.plan_set' && frame?.kind === 'plan' && frame.stockCount;
    });
    if (proposals.length === 1) {
      await onButton(turn, `p:${proposals[0].id}:${proposals[0].revision}:cancel`);
    } else turn.out.push(text(proposals.length
      ? 'Hai più piani aperti. Scegli la proposta da annullare in Attività nell’app.'
      : 'Non ci sono proposte dalle scorte da scartare.'));
    return;
  }
  if (CANCEL_WORDS.test(bare)) {
    if (open.length === 1) {
      await repo.transitionProposal(open[0].id, { status: 'open', revision: open[0].revision }, { status: 'cancelled' });
      turn.out.push(text('Va bene, non faccio nulla.'));
    } else {
      turn.out.push(text(open.length === 0 ? 'Non c\'è nulla da annullare.' : 'Ci sono più proposte aperte: tocca «Annulla» su quella che vuoi fermare.'));
    }
    return;
  }

  // 100 — «riprendi DDT 3304»: la pratica com'è nel gestionale (anche dopo l'app o il giorno dopo), nessuna lettura.
  const resume = RESUME.exec(body.trim());
  if (resume) {
    const found = await findPracticeByNumber(resume[1]);
    if (found.length === 1) {
      await propose(turn, { actionId: PRACTICE, payload: { receiptId: found[0].receiptId, ...(found[0].documentId ? { documentId: found[0].documentId } : {}) } }, null, [], null, null);
      return;
    }
    turn.out.push(text(found.length === 0
      ? `Non trovo una pratica aperta per il DDT ${resume[1]}. Se è appena arrivato mandami la foto.`
      : `Ci sono più pratiche aperte con il numero ${resume[1]}: aprila dall'app (Magazzino › Ricevimenti).`));
    return;
  }
  if (/^riprendi (?:il )?piano$/u.test(bare) && await resumeYieldPlan(turn)) return;
  if (isFormatChoice(open[0]) && await replyToFormats(turn, open[0], body)) return;
  if (await routeRecipe(turn, body, bare, open)) return;
  if (RESUME_WORDS.test(bare)) { await resumeDraft(turn, body); return; }

  const hint = channelReply(body);
  if (hint) { turn.out.push(text(hint)); return; }
  // La richiesta di carico durante il controllo di una fattura non è una
  // correzione di riga, una ricerca di documenti o una conferma del confronto.
  const latest = open[0];
  if (latest?.kind === 'write' && latest.action_id === 'documents.archive_source'
      && draftOf(latest)?.payload.documentType === 'invoice'
      && /^(?:salva|inserisci|carica|registra|conferma)\b/u.test(bare)
      && /\bmagaz{1,2}ino\b/u.test(bare) && /\b(?:fattura|documento|inserimento|carico)\b/u.test(bare)
      && !/\b(?:non|senza|ddt|bolla)\b/u.test(bare)) {
    turn.out.push({
      type: 'buttons',
      body: 'Prima salva la fattura in Magazzino › Documenti. Poi scegli «Ricevi merce» sotto la ricevuta oppure apri Magazzino › Ricevimenti. Verifica le quantità prima di confermare il carico.\nNon ho registrato nulla con questo messaggio.',
      buttons: [{ id: buttonId(latest.id, latest.revision, 'summary'), title: 'Torna al riepilogo' }],
    });
    return;
  }
  const doc = documentInstruction(body);
  const forDocument = /\b(?:ddt|d d t|bolla|documento)\b/u.test(bare);
  const menus = open.filter(p => p.kind === 'choice' && p.action_id === 'documents.archive_source' &&
    (p.pending as StoredPending | null)?.options?.some(o => o.draft?.payload.documentType === 'delivery_note'));
  const menu = menus[0];
  if (forDocument || (menu && /^(?:non |senza )?(?:archivi\w*|caric\w*|conserv\w*|salv\w*|apri\w* (?:il )?ricevimento)\b/u.test(bare) && !/\bfattura\b/u.test(bare))) {
    if (doc === 'none') { turn.out.push(text('Non ho archiviato il documento né registrato un carico.')); return; }
    if (doc === 'conflict') { turn.out.push(text('Quale operazione vuoi fare sul documento? Scegli una sola opzione sotto la foto.')); return; }
    if (menu && doc === 'archive' && !/[?«»"]|\b(?:se|forse|scritto|dice)\b/u.test(fold(body)) && !/\d/u.test(body)) {
      if (menus.length > 1) { turn.out.push(text('Ci sono più DDT in sospeso. Tocca «Archivia DDT» sotto la foto giusta.')); return; }
      const archive = (menu.pending as StoredPending | null)?.options?.find(o => o.draft?.payload.mode === 'archive');
      if (archive) { await takeChoice(turn, menu, archive); return; }
    }
  }

  // Un importo destinato a un cliente non risponde a una domanda sul magazzino
  // e non viene riscritto da un modello, neppure durante una correzione.
  const current = open.find(p => p.kind === 'question' || (p.kind === 'write' && (p.pending as StoredPending | null)?.field === 'amend'));
  const waitingFor = current?.pending as StoredPending | null;
  if (current?.action_id === 'documents.archive_source' && !newTopic(body)) {
    const index = waitingFor?.index ?? -1;
    const line = (waitingFor?.draft?.payload.lines as DocumentDraftLine[] | undefined)?.[index];
    if (waitingFor?.field === 'payload.line_quantity' && line) {
      if (await answer(turn, current, body)) return;
      if (clarificationOnly(body, line)) {
        turn.out.push(text(`Non ho registrato nulla. Sto controllando la riga ${index + 1} «${rowLabel(line)}».`,
          isPackage(line) ? `Leggo ${line.quantity} ${line.unitSaid}. Scrivi il totale con l’unità oppure completa «1 ${line.unitSaid} = … kg». Per fermarti scrivi «annulla».`
            : 'Scrivi una sola quantità con la sua unità, per esempio «5 kg». Per fermarti scrivi «annulla».'));
        return;
      }
    }
    if (waitingFor?.field === 'amend' && /^(?:la )?riga\b/iu.test(bare)) {
      if (!await answer(turn, current, body)) turn.out.push(text('Non ho cambiato la bozza. Indica una sola riga e il totale con l’unità, ad esempio «riga 3, 8 kg».'));
      return;
    }
  }
  const currentFrame = (current?.payload as StoredPayload | undefined)?.frame;
  if (current && !newTopic(body) && currentFrame?.kind === 'commercial') {
    if (await answer(turn, current, body)) return;
    const field = (current.pending as StoredPending | null)?.field;
    if ((field === 'quote_total' || field === 'amend') && /^(?:[+\-−–€\d]|totale\b|prezzo\b|acconto\b|caparra\b)/iu.test(body.trim())) {
      turn.out.push(text(currentFrame.items.length > 1
        ? 'Per cambiare i prezzi riscrivi il preventivo con tutte le righe. Per il solo acconto scrivi «acconto richiesto 20 euro».'
        : 'Controlla gli importi. Scrivi un solo totale in cifre, con al massimo due decimali, ad esempio «60,50 euro».'));
      return;
    }
  }
  const context = { today: turn.today, catalog: turn.catalog, defaultDay: turn.hintDay };
  const specific = specificRequest(body, context);
  if (specific) {
    // Conserva i divieti e i comandi citati anche su un percorso specializzato.
    const unsafe = specific.some(o => o.type === 'write' || o.type === 'choice' || o.type === 'ask');
    if (unsafe) {
      const restrictions = interpret(body, context).filter(o => o.type === 'forbidden' || o.type === 'reported' || (o.type === 'unknown' && o.citedCommand));
      if (restrictions.length) { await presentAll(turn, restrictions, null); return; }
    }
    await presentRequest(turn, specific, open);
    return;
  }

  if (commercialMessage(body)) {
    const commercial = interpret(body, { today: turn.today, catalog: turn.catalog, defaultDay: turn.hintDay });
    await presentRequest(turn, commercial, open);
    return;
  }
  // Rettifica a un riepilogo di merce arrivata («del burro ne sono arrivati 8 kg», «riga 3: 8 kg»,
  // «la riga 2 è Farina 00»): cambia SOLO quella riga della stessa bozza; la conferma resta il pulsante.
  const scenarioQuestion = turn.link.channel === 'telegram' && turn.deps.claude?.textMode === 'haiku'
    && (addition(body) || costFollowUp(body));
  if (!scenarioQuestion && await amendOpenReceiving(turn, open, body)) return;
  // «Il piano di domani, non oggi»: il giorno dell'ultimo piano, non una negazione da scartare (dal vivo, 11/12).
  if (!scenarioQuestion && await moveDay(turn, body)) return;
  if (!scenarioQuestion && await followStockPlan(turn, open[0], body, bare)) return;
  if (turn.deps.claude?.textMode !== 'hybrid' && turn.deps.claude?.textMode !== 'haiku' && await aiText(turn, body, open)) return;

  // Risposta breve: vale solo per la proposta che aspetta un dato.
  let waiting = open.find((p) => p.kind === 'question' || (p.kind === 'write' && (p.pending as StoredPending | null)?.field === 'amend'));
  // Una nuova domanda non fornisce la quantità attesa.
  const interruption = newTopic(body) || scenarioQuestion || (isTextAiActive(turn.deps.claude) && turn.link.channel === 'telegram'
    && turn.deps.claude.textMode === 'haiku' && looksLikeQuestion(body));
  if (waiting && !interruption) {
    // Il chiarimento richiesto nell'ultima lettura prevale sulla bozza più vecchia.
    const previous = await previousTopic(turn);
    if (previous?.asked) {
      const follow = interpret(body, { ...context, previous });
      if (follow.length === 1 && follow[0].type === 'read' && follow[0].draft.actionId === previous.actionId) {
        await presentRequest(turn, follow, open);
        return;
      }
    }
    if (await answer(turn, waiting, body)) return;
  }
  // Le domande dell'arrivo su un ordine superate da merce senza ordine o da un prodotto sconosciuto: si chiudono tutte,
  // così né la risposta successiva («3 kg», «3 kg di burro») né i loro pulsanti caricano merce su un ordine.
  const left = await leaveOrderQuestions(turn, open, body);
  if (waiting && left.has(waiting.id)) waiting = undefined;

  // L'etichetta di un'opzione scritta per intero («Merce arrivata», «Apri ricevimento») è quella scelta.
  const asked = open.find((p) => p.kind === 'choice');
  const labels = (asked?.pending as StoredPending | null)?.options ?? [];
  const exact = labels.filter((o) => fold(o.label) === fold(body.trim()));
  if (asked && exact.length === 1) { await takeChoice(turn, asked, exact[0]); return; }

  // «È arrivato tutto come da DDT»: la merce del documento, non il residuo di un ordine. Vale per
  // l'opzione già offerta o per l'ultimo DDT letto in questa chat: la foto non va rimandata.
  if (doc === 'arrival' && DOCUMENT_ARRIVAL.test(bare) && await arrivalFromDocument(turn, open, asked ?? null, labels, body)) return;
  // Menu di un DDT aperto: poche parole che nominano UNA sua opzione («apri il ricevimento», «aggiungi i
  // prodotti al catalogo») scelgono quella, prima che l'interprete le legga come una richiesta sugli ordini.
  const named = asked && !newTopic(body) && !/[«»“”"]|\b(?:se|forse|scritto|dice|non|senza)\b/u.test(fold(body)) && doc !== 'none' && doc !== 'conflict' && labels.some((o) => isDdtArrival(o.draft)) ? typedOption(body, labels) : -1;
  if (asked && named >= 0) { await takeChoice(turn, asked, labels[named]); return; }

  if (looksLikeRecipe(body) && body.split('\n').length >= 3) { await onRecipes(turn, body, null); return; }
  if ((turn.deps.claude?.textMode === 'hybrid' || turn.deps.claude?.textMode === 'haiku') && await aiText(turn, body, open)) return;

  const outcomes = interpret(body, { today: turn.today, catalog: turn.catalog, previous: await previousTopic(turn), defaultDay: turn.hintDay ?? await spokenDay(turn) });
  if (scenarioQuestion && !keepsQuestion(outcomes)) {
    const blocked = outcomes.filter(o => o.type === 'forbidden');
    if (blocked.length) await presentAll(turn, blocked, null);
    else turn.out.push(text('Per simulare, indicami il giorno e le quantità per ogni ricetta.'));
    return;
  }
  // «Conteggio o arrivo?» aperta e la risposta è solo «sono appena arrivati»: da sola l'interprete la legge come un
  // arrivo senza prodotto («Quanto è arrivato?»). È la scelta dell'opzione, con il prodotto e la quantità già detti.
  const bareArrival = outcomes.length === 1 && outcomes[0].type === 'ask' && outcomes[0].pending.frame.kind === 'arrival' && !outcomes[0].pending.frame.ingredientId;
  if (asked && bareArrival && labels.some((o) => o.hints) && !/\d/u.test(body)) {
    const index = typedOption(body, labels);
    if (index >= 0) { await takeChoice(turn, asked, labels[index]); return; }
  }
  if (waiting && !interruption && outcomes.every(blank)) {
    turn.out.push(text(`Non ho capito la risposta. ${waiting.summary}`));
    return;
  }
  if (outcomes.every(blank)) {
    // «Archivia» scritto dopo «Cosa ne faccio?»: sceglie l'opzione, la scrittura resta da confermare col pulsante.
    const choice = open.find((p) => p.kind === 'choice');
    const options = (choice?.pending as StoredPending | null)?.options ?? [];
    const index = interruption || doc === 'none' || doc === 'conflict' ? -1 : typedOption(body, options);
    if (choice && index >= 0) { await takeChoice(turn, choice, options[index]); return; }
    // L'istruzione è arrivata mentre la foto è ancora in lettura: vale come didascalia di quella foto.
    const reading = await repo.findMediaBeingRead(turn.link.id, new Date(turn.now.getTime() - LATE_CAPTION_MS).toISOString());
    if (reading && reading.id !== turn.event.id) {
      const file = reading.kind === 'image' ? 'la foto' : 'il documento';
      turn.out.push(text(turn.link.channel === 'telegram'
        ? `Sto ancora leggendo ${file}. Terrò conto di «${body.slice(0, 80)}».`
        : `Sto ancora leggendo ${file} che mi hai mandato: appena ho finito tengo conto di «${body.slice(0, 80)}».`));
      return;
    }
  }
  // Frase libera che l'interprete non riconosce (oggi: l'aiuto generico). Se il canale ha Claude acceso, una sola
  // chiamata la riscrive in una forma nota e la forma ripassa dall'interprete: tutto il resto è il percorso di sempre.
  if (!waiting && outcomes.every(unrecognised)) {
    const again = await freePhrase(turn, body);
    if (again) {
      turn.out.push(text(`Ho capito: «${again.phrase}»`));
      await presentRequest(turn, again.outcomes, open);
      return;
    }
  }
  await presentRequest(turn, outcomes, open);
}

// Una nuova operazione sulle ricette supera le domande precedenti anche se la frase è stata
// riformulata. Una lettura lascia aperta la domanda. Le correzioni e le conferme hanno vita propria.
async function presentRequest(turn: Turn, outcomes: Outcome[], open: repo.ProposalRow[]): Promise<void> {
  const planDays = new Set(outcomes.flatMap(o => {
    const frames = o.type === 'ask' ? [o.pending.frame] : o.type === 'write' ? [o.frame]
      : o.type === 'choice' && o.options.every(opt => opt.frame.kind === 'plan') ? o.options.map(opt => opt.frame) : [];
    return frames.flatMap(frame => frame.kind === 'plan' ? [frame.date] : []);
  }));
  const newRecipe = outcomes.some(o => o.type === 'write' ? RECIPE_FRAMES.has(o.frame.kind)
    : o.type === 'ask' ? RECIPE_FRAMES.has(o.pending.frame.kind)
    : o.type === 'choice' && o.options.some(x => RECIPE_FRAMES.has(x.frame.kind)));
  const newCommercial = commercialTurn(outcomes) && outcomes.some(o => o.type === 'ask' || o.type === 'write');
  for (const old of open) {
    const prior = (old.payload as unknown as StoredPayload)?.frame;
    if (old.action_id === 'production.plan_set' && prior?.kind === 'plan' && prior.stockCount && planDays.has(prior.date)) {
      await repo.transitionProposal(old.id, { status: 'open', revision: old.revision }, { status: 'superseded' });
      continue;
    }
    if (old.kind !== 'question') continue;
    const kind = (old.pending as StoredPending | null)?.frame?.kind;
    if ((newRecipe && kind && RECIPE_FRAMES.has(kind)) || (newCommercial && kind === 'commercial')) {
      await repo.transitionProposal(old.id, { status: 'open', revision: old.revision }, { status: 'superseded' });
    }
  }
  await presentAll(turn, outcomes, null);
}

/**
 * Riformulazione di una frase non riconosciuta. Al più UNA chiamata per evento: l'esito resta sull'evento prima di
 * agire, e una riconsegna o una rielaborazione lo riusa. Al modello va solo il testo del messaggio. Ritorna null
 * quando vale la risposta di oggi (spento, errore, non pertinente, scartata dai controlli, ancora non capita).
 */
async function freePhrase(turn: Turn, body: string): Promise<{ phrase: string; outcomes: Outcome[] } | null> {
  const claude = turn.deps.claude;
  if (turn.aiText || !isPhraseActive(claude) || body.length > MAX_PHRASE_CHARS) return null;
  let stored = storedPhrase(turn.event.transcript, body);
  // Un errore tecnico non è una lettura: la rielaborazione può ritentare. Ogni altro esito vale e non si ripaga.
  if (!stored || stored.outcome === 'errore_tecnico') {
    notePath('rephrase');
    stored = { ...(await rephrase(body, claude)), of: phraseKey(body) };
    if (stored.outcome === 'errore_tecnico') noteModelFailure(stored.rejected ?? null);
    // La lettura riformulata espone al filo solo la riformulazione (collaudo 32).
    const typed = turn.event.transcript ? {} : { text: body, issues: [], status: 'leggibile', source: 'typed' };
    await repo.patchEvent(turn.event.id, { transcript: { ...typed, ...(turn.event.transcript ?? {}), rephrase: stored } });
    turn.event.transcript = { ...(turn.event.transcript ?? {}), rephrase: stored };
  }
  if (turn.event.transcript?.source === 'typed' && !turn.event.transcript.acquired) {
    turn.event.transcript = { rephrase: stored };
  }
  // Riletta dall'interprete; una domanda non diventa un'operazione (`rereadPhrase`).
  const outcomes = rereadPhrase(stored, body, { today: turn.today, catalog: turn.catalog, defaultDay: turn.hintDay });
  return outcomes && stored.phrase ? { phrase: stored.phrase, outcomes } : null;
}

// ── Comprensione contestuale del testo Telegram (`understand.ts`) ────────────────────
const AI_CONTEXT_MS = 10 * 60_000;
/** Una risposta breve a una domanda aperta («8», «Bianchi», «2 dosi»): va al percorso di sempre, senza modello. */
const isBareAnswer = (body: string) => !looksLikeQuestion(body) && fold(body).replace(/[^\p{L}\d ]+/gu, ' ').trim().split(/\s+/u).length <= 3;

/**
 * true = il messaggio ha avuto la sua risposta dal percorso del modello. false = vale il percorso di sempre (modalità
 * spenta, altro canale, risposta breve, modello muto o lettura che non regge ai controlli). Al più due chiamate per
 * evento; l'esito resta sull'evento PRIMA di agire, così una ripresa lo riusa senza chiamare di nuovo.
 */
async function aiText(turn: Turn, body: string, open: repo.ProposalRow[]): Promise<boolean> {
  const claude = turn.deps.claude;
  if (!isTextAiActive(claude) || turn.link.channel !== 'telegram' || body.length > MAX_PHRASE_CHARS) return false;
  turn.aiText = true;
  const waiting = open.find((p) => p.kind === 'question' || (p.kind === 'write' && (p.pending as StoredPending | null)?.field === 'amend'));
  const asked = open.find((p) => p.kind === 'choice');
  if ((waiting || asked) && isBareAnswer(body) && !costFollowUp(body) && !addition(body)) return false;
  const labels = (asked?.pending as StoredPending | null)?.options ?? [];
  if (labels.some((o) => fold(o.label) === fold(body.trim()))) return false;

  const previous = await previousTopic(turn);
  const spoken = turn.hintDay ?? await spokenDay(turn);
  const topics: string[] = [];
  let scenario: Scenario | null = null;
  let scenarioClosed = false;
  let lastAsk: { message: string; question: string } | null = null;
  try {
    const since = new Date(turn.now.getTime() - AI_CONTEXT_MS).toISOString();
    const recent = await repo.recentEvents(turn.event, turn.link.id, since, 6);
    for (const [i, e] of recent.entries()) {
      const tr = e.transcript as { topic?: { actionId: string; payload: Record<string, unknown>; userId?: string }; understand?: { asked?: { message: string; question: string } } } | null;
      if (!scenarioClosed && claude.textMode === 'haiku' && e.status === 'done' && e.organization_id === turn.link.organization_id) {
        if (e.transcript?.scenario !== undefined || (tr?.topic && !tr.topic.actionId.startsWith('inventory.'))) {
          scenario = restoreScenario(e.transcript?.scenario, turn.link.user_id, turn.link.organization_id, turn.catalog, turn.today);
          scenarioClosed = true;
          if (scenario) topics.unshift(describeScenario(scenario, turn.catalog, turn.today));
        }
      }
      if (tr?.topic && tr.topic.userId === turn.link.user_id && topics.length < 3) {
        const line = describeTopic(tr.topic, turn.catalog, turn.today);
        if (line && !topics.includes(line)) topics.push(line);
      }
      if (i === 0 && tr?.understand?.asked) lastAsk = tr.understand.asked;
    }
  } catch (error) {
    logTechnical('modello', 'contesto', error);
  }
  const pending = waiting?.pending as StoredPending | null;
  const active = pending?.frame;
  if (!scenario && scenarioFrame(active) && waiting && turn.now.getTime() - Date.parse(waiting.created_at) <= AI_CONTEXT_MS && waiting.user_id === turn.link.user_id
      && waiting.organization_id === turn.link.organization_id && active.date >= turn.today
      && active.items.every(item => turn.catalog.recipes.some(r => r.id === item.recipeId))) {
    scenario = active;
    topics.unshift(describeScenario(active, turn.catalog, turn.today));
  }
  const openQuestion = scenarioFrame(active) && pending?.field === 'recipe_yield'
    ? 'Quanti pezzi ottieni da una dose per la simulazione?'
    : waiting || asked ? 'Una domanda di BakeryOs è ancora aperta.' : null;
  const ctx: TextContext = { today: turn.today, openQuestion, topics, spokenDay: spoken, lastAsk };
  const interpretCtx = { today: turn.today, catalog: turn.catalog, previous, defaultDay: spoken };
  const hasOpen = Boolean(waiting);
  const direct = interpret(body, interpretCtx);
  // Letture di lotto e carichi si basano sui nomi e sulle cifre originali, anche con Haiku attivo.
  if (laboratoryTurn(direct) || waiting?.action_id === 'production.make_preparation' || preserveOriginal(body, direct)) return false;

  const signals = { openQuestion: Boolean(openQuestion), recentTopic: Boolean(previous) || topics.length > 0 || Boolean(lastAsk) };
  const needsStockChoice = direct.some((outcome) => outcome.type === 'choice'
    && outcome.options.some((option) => option.frame.kind === 'count'));
  if (claude.textMode === 'hybrid' || claude.textMode === 'haiku') {
    // Divieti, comandi riportati e scelte di magazzino già determinate conservano la risposta del gestionale.
    if (direct.some((outcome) => outcome.type === 'forbidden' || outcome.type === 'reported'
      || (outcome.type === 'unknown' && (outcome.courtesy || outcome.citedCommand))
      || (outcome.type === 'ignored' && (outcome.reason === 'negated' || outcome.reason === 'dependent'))
      )) return false;
    if (claude.textMode === 'hybrid' && needsStockChoice) return false;

    const singleRead = direct.length === 1 && direct[0].type === 'read' ? direct[0] : null;
    const wording = fold(body.trim());
    const preciseFollowUp = singleRead?.draft.actionId === 'orders.status' && Boolean(singleRead.draft.payload.supplierId)
      && /^solo\b/u.test(wording);
    // «Fammi vedere entrate e uscite» contiene parole operative, ma chiede esplicitamente una lettura.
    const explicitRead = /^(?:fammi vedere|mostra(?:mi)?)\b/u.test(wording);
    const reasons = deepReasons(body, signals).filter((reason) => !explicitRead || reason !== 'operazione');
    if (claude.textMode === 'hybrid' && singleRead && (preciseFollowUp || reasons.length === 0)) {
      await presentAll(turn, direct, null);
      return true;
    }
  }

  let stored = storedUnderstanding(turn.event.transcript, body, claude.textMode);
  if (!stored) {
    notePath('understand');
    stored = await understand(body, claude.textMode, ctx, signals, claude,
      (reply) => decide(reply, body, ctx, interpretCtx, hasOpen, direct).kind === 'present');
    const typed = turn.event.transcript ? {} : { text: body, issues: [], status: 'leggibile', source: 'typed' };
    for (const call of stored.calls) noteModelFailure(call.outcome);
    const transcript = { ...typed, ...(turn.event.transcript ?? {}), understand: stored };
    try {
      await repo.patchEvent(turn.event.id, { transcript });
      turn.event.transcript = transcript;
    } catch (error) {
      logTechnical('modello', 'salva', error);
    }
  }
  const hypothesis = claude.textMode === 'haiku' && addition(body);
  const cost = claude.textMode === 'haiku' && costFollowUp(body);
  const decision = claude.textMode === 'haiku' && needsStockChoice
    ? { kind: 'present' as const, outcomes: direct }
    : decide(stored.reply, body, ctx, interpretCtx, hasOpen, direct);
  // Che cosa ne ha fatto BakeryOs (usata, chiarimento, risposta, ripiego con la ragione): resta sull'evento, mai il testo.
  const askedNote = !cost && !hypothesis && decision.kind === 'clarify' ? { asked: { message: body.slice(0, MAX_PHRASE_CHARS), question: decision.question } } : {};
  const outcome = hypothesis ? 'simulation' : cost ? 'scenario_cost' : decision.kind === 'fallback' ? `ripiego:${decision.reason}` : decision.kind;
  const transcript = { ...(turn.event.transcript ?? {}), understand: { ...stored, ...askedNote, decision: outcome } };
  await repo.patchEvent(turn.event.id, { transcript }).then(() => { turn.event.transcript = transcript; }).catch((error) => logTechnical('modello', 'esito', error));
  if (claude.textMode === 'haiku') {
    turn.wording = stored.reply?.risposta;
    const dates = findDates(tokenize(body), turn.today);
    if (hypothesis) {
      const result = scenarioRequest(body, turn.catalog, turn.today, spoken, scenario);
      if (result.type !== 'unknown') {
        for (const old of open) {
          const prior = old.pending as StoredPending | null;
          if (scenarioFrame(prior?.frame) || prior?.options?.some(o => scenarioFrame(o.frame))) {
            await repo.transitionProposal(old.id, { status: 'open', revision: old.revision }, { status: 'superseded' });
          }
        }
      }
      await presentAll(turn, [result], null);
      return true;
    }
    if (scenario && /^(?:e )?(?:che cosa|cosa|quanto) (?:mi )?(?:manca|mancherebbe|mancano|mancherebbero)[?!. ]*$/u.test(fold(body))) {
      const current = buildFrame(scenario, turn.catalog, []);
      if (current.type === 'write') await showScenario(turn, scenario, current.draft, 'simulate');
      else turn.out.push(text(current.question));
      return true;
    }
    if (cost && scenario) {
      const selected = scenario;
      const built = buildFrame(selected, turn.catalog, []);
      if (built.type === 'write') await showScenario(turn, selected, built.draft, 'cost');
      else {
        const perBatch: Scenario = { ...selected, items: selected.items.map(item => ({ recipeId: item.recipeId, amount: 1, unit: 'batches' })) };
        const unit = buildFrame(perBatch, turn.catalog, []);
        if (unit.type === 'write') await showScenario(turn, selected, unit.draft, 'unit');
        turn.out.push(text('Per il totale mi manca la resa. ' + built.question));
      }
      return true;
    }
    if (cost && (!previous || previous.actionId === 'production.coverage' || asked)) {
      turn.out.push(text('Di quale ricetta e di quante dosi o pezzi vuoi sapere il costo?'));
      return true;
    }
    if (dates.length === 1 && !dates[0].past &&
        [...direct, ...(decision.kind === 'present' ? decision.outcomes : [])].some(o => o.type === 'read' && o.draft.actionId === 'production.coverage')) {
      await saveContext(turn, { planDay: dates[0].iso });
    }
    if (waiting && (looksLikeQuestion(body) || newTopic(body))) {
      const reads = direct.every(o => o.type === 'read') ? direct :
        decision.kind === 'present' && decision.outcomes.every(o => o.type === 'read') ? decision.outcomes : null;
      if (reads?.length) {
        await presentAll(turn, reads, null);
        return true;
      }
      if (decision.kind === 'answer') return false;
    }
  }
  if (decision.kind === 'present') {
    if (turn.readOnly) await presentAll(turn, decision.outcomes, null);
    else await presentRequest(turn, decision.outcomes, open);
    return true;
  }
  if (decision.kind === 'clarify') { turn.out.push(text(decision.question)); return true; }
  if (decision.kind === 'answer' && waiting && !newTopic(body) && await answer(turn, waiting, body)) return true;
  if ((claude.textMode === 'hybrid' || claude.textMode === 'haiku') && isHypotheticalPlan(body) && !keepsQuestion(direct)) {
    turn.out.push(text('Vuoi fare una simulazione? Indicami il giorno e le quantità che vuoi provare.'));
    return true;
  }
  return false;
}

// ── Il filo delle domande consecutive («e per la crostata?») ─────────────────
// Dopo una CONSULTAZIONE il turno ricorda quale lettura ha fatto: solo l'id dell'azione e i suoi parametri
// (id, date, numeri — nessun nome, nessuna quantità di magazzino, nessun testo del messaggio), sull'evento
// stesso. Vale per il messaggio IMMEDIATAMENTE successivo della stessa chat, per pochi minuti, e solo se
// collegamento, organizzazione e persona sono gli stessi. Non riapre mai una scrittura: il registro la
// riesegue come lettura, con il ruolo e il catalogo di ADESSO.
const TOPIC_TTL_MS = 10 * 60_000;
const MAX_TOPIC_BYTES = 2000;
const topicSchema = z.object({
  actionId: z.string().min(1).max(80),
  payload: z.record(z.unknown()),
  asked: z.boolean().optional(),
  userId: z.string().uuid(),
}).strict();

async function previousTopic(turn: Turn): Promise<PreviousTopic | null> {
  try {
    const last = await repo.previousEvent(turn.event, turn.link.id);
    if (!last || last.status !== 'done' || last.link_id !== turn.link.id || last.organization_id !== turn.link.organization_id) return null;
    if (new Date(last.created_at).getTime() < turn.now.getTime() - TOPIC_TTL_MS) return null;
    const parsed = topicSchema.safeParse((last.transcript as { topic?: unknown } | null)?.topic);
    if (!parsed.success || parsed.data.userId !== turn.link.user_id) return null;
    const action = ACTIONS.get(parsed.data.actionId);
    if (!action || action.kind !== 'read' || !action.roles.includes(turn.role as ChannelRole)) return null;
    return { actionId: parsed.data.actionId, payload: parsed.data.payload, ...(parsed.data.asked ? { asked: true } : {}) };
  } catch (error) {
    // Senza filo la domanda ellittica viene chiesta per intero: non è un motivo per fermare il turno.
    logTechnical('filo', 'previousTopic', error);
    return null;
  }
}

/** L'ultima consultazione del turno (o la domanda rimasta aperta su una consultazione), se c'è. */
function topicOf(outcomes: Outcome[]): { actionId: string; payload: Record<string, unknown>; asked?: true } | null {
  const reads = outcomes.filter((o): o is Extract<Outcome, { type: 'read' }> => o.type === 'read');
  const asked = outcomes.filter((o): o is Extract<Outcome, { type: 'unknown' }> & { topic: Draft } => o.type === 'unknown' && !!o.topic);
  if (asked.length > 0) return { ...asked[asked.length - 1].topic, asked: true };
  return reads.length > 0 ? { ...reads[reads.length - 1].draft } : null;
}

// ── «Domani, non oggi»: cambia il giorno dell'ultimo piano ────────────────────
const DAY_WORD = '(?:oggi|domani|dopodomani|lunedi|martedi|mercoledi|giovedi|venerdi|sabato|domenica)';
const NOT_DAY = new RegExp(`\\bnon (?:per |il |di |a |e )?(?:(?:il )?piano (?:di |per )?)?(${DAY_WORD})\\b`, 'u');
const DAY_FIX = new RegExp(`\\b(?:volevo dire|intendevo|era per|spostal\\w*|sposta(?:re)?|spostiamo\\w*|mettil\\w*)\\b.*\\b${DAY_WORD}\\b`, 'u');
const MOVE_TTL_MS = 30 * 60_000;

/** true = il messaggio correggeva il giorno dell'ultimo piano proposto o salvato in questa chat. */
async function moveDay(turn: Turn, body: string): Promise<boolean> {
  const t = fold(body);
  if (/\d/u.test(t) || t.length > 120) return false;
  const negated = NOT_DAY.exec(t);
  if (!negated && !DAY_FIX.test(t)) return false;
  const dayIso = (word: string) => findDates(tokenize(word), turn.today)[0]?.iso ?? (word === 'oggi' ? turn.today : null);
  const words = [...t.matchAll(new RegExp(`\\b${DAY_WORD}\\b`, 'gu'))].map((m) => ({ word: m[0], at: m.index ?? 0 }));
  const wrongAt = negated ? (negated.index ?? 0) + negated[0].length - negated[1].length : -1;
  const target = words.find((w) => w.at !== wrongAt);
  const to = target ? dayIso(target.word) : null;
  const wrong = negated ? dayIso(negated[1]) : null;
  if (!to || to < turn.today) return false;
  const since = new Date(turn.now.getTime() - MOVE_TTL_MS).toISOString();
  const last = (await repo.recentProposals(turn.link.id, 'production.plan_set', since))
    .find((p) => p.status === 'open' || p.status === 'applied');
  const draft = last ? draftOf(last) : null;
  const payload = draft?.payload as { planDate?: string; items?: { recipeId: string }[] } | undefined;
  if (!last || !draft || !payload?.planDate || !payload.items?.length) return false;
  if (payload.planDate === to || (wrong && wrong !== payload.planDate)) return false;
  if (last.status === 'open') {
    const stored = last.payload as unknown as StoredPayload;
    const frame = stored.frame && stored.frame.kind === 'plan' ? { ...stored.frame, date: to } : stored.frame;
    await propose(turn, { actionId: draft.actionId, payload: { ...payload, planDate: to } }, frame, stored.notes ?? [], turn.event.id, last);
    return true;
  }
  await propose(turn, { actionId: 'production.plan_move', payload: { from: payload.planDate, to, recipeIds: [...new Set(payload.items.map((i) => i.recipeId))] } }, { kind: 'direct' }, [], turn.event.id, null);
  return true;
}

// ── Il giorno di cui si sta parlando ─────────────────────────────────────────
// «Cosa manca per il piano di domani?» … «Facciamo 10 torte»: il piano va su domani, non su oggi (dal vivo, 11/12).
// Il giorno di un piano, di una simulazione o di un fabbisogno detto negli ultimi 30 minuti vale per la frase
// successiva che NON dice un giorno (solo dove vale già il giorno della pagina: piano, simulazione, fabbisogno,
// ritiri). Una data detta vince sempre; l'anteprima scrive il giorno per intero prima di ogni conferma.
const DAY_TTL_MS = 30 * 60_000;
const PLAN_DAY_ACTIONS = new Set(['production.plan_set', 'production.plan_check', 'production.requirements', 'production.plan_view', PLAN_ORDER]);

function dayOf(outcomes: Outcome[]): string | null {
  for (const o of [...outcomes].reverse()) {
    const draft = o.type === 'read' || o.type === 'write' ? o.draft : null;
    if (draft && PLAN_DAY_ACTIONS.has(draft.actionId)) {
      const p = draft.payload as { date?: unknown; planDate?: unknown; from?: unknown; to?: unknown };
      const day = p.planDate ?? p.date ?? (p.from === p.to ? p.from : null);
      if (typeof day === 'string') return day;
    }
    const frame = o.type === 'ask' ? o.pending.frame : null;
    if (frame && (frame.kind === 'plan' || frame.kind === 'check') && typeof frame.date === 'string') return frame.date;
  }
  return null;
}

async function rememberDay(turn: Turn, outcomes: Outcome[]): Promise<void> {
  // Il giorno della pagina (chat del sito) è un contesto di quella pagina: non si porta ai messaggi dopo.
  const day = turn.hintDay ? null : dayOf(outcomes);
  if (!day) return;
  try {
    const transcript = { ...(turn.event.transcript ?? {}), planDay: day };
    await repo.patchEvent(turn.event.id, { transcript });
    turn.event.transcript = transcript;
  } catch (error) {
    logTechnical('filo', 'rememberDay', error);
  }
}

async function spokenDay(turn: Turn): Promise<string | null> {
  // Sul sito il giorno lo dà la pagina da cui si scrive (Oggi/Domani): niente giorno trascinato dai messaggi prima.
  if (turn.link.channel === 'web') return null;
  try {
    const since = new Date(turn.now.getTime() - DAY_TTL_MS).toISOString();
    for (const e of await repo.recentEvents(turn.event, turn.link.id, since)) {
      const day = (e.transcript as { planDay?: unknown } | null)?.planDay;
      if (typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/u.test(day)) return day > turn.today ? day : null;
    }
  } catch (error) {
    logTechnical('filo', 'spokenDay', error);
  }
  return null;
}

async function rememberTopic(turn: Turn, outcomes: Outcome[]): Promise<void> {
  const topic = topicOf(outcomes);
  const action = topic ? ACTIONS.get(topic.actionId) : undefined;
  if (!topic || action?.kind !== 'read') return;
  // Il filo delle letture non deve conservare i nomi dei clienti.
  if ('customerName' in topic.payload) return;
  const stored = { ...topic, userId: turn.link.user_id };
  if (JSON.stringify(stored).length > MAX_TOPIC_BYTES) return;
  try {
    const transcript = { ...(turn.event.transcript ?? {}), topic: stored };
    await repo.patchEvent(turn.event.id, { transcript });
    turn.event.transcript = transcript;
  } catch (error) {
    logTechnical('filo', 'rememberTopic', error);
  }
}

const LATE_CAPTION_MS = 3 * 60_000;
/** Un arrivo riferito al DOCUMENTO («come da DDT», «tutto come in bolla»). */
const DOCUMENT_ARRIVAL = /^(?=.*\b(?:ddt|d d t|bolla|documento)\b)(?=.*\b(?:arrivat\w*|ricevut\w*|consegnat\w*|caric\w*)\b)/u;
const RECENT_DOCUMENT_MS = 12 * 60 * 60_000;

const draftOf = (proposal: repo.ProposalRow): Draft | null =>
  (proposal.payload as unknown as StoredPayload).draft ?? (proposal.pending as StoredPending | null)?.draft ?? null;

/** true = il messaggio era una rettifica alla bozza di merce arrivata aperta, ed è stata applicata (o chiarita). */
async function amendOpenReceiving(turn: Turn, open: repo.ProposalRow[], body: string): Promise<boolean> {
  if (await amendOpenPractice(turn, open, body)) return true;
  const proposal = open.find((p) => isReceivingAction(draftOf(p)?.actionId));
  const draft = proposal ? draftOf(proposal) : null;
  if (!proposal || !draft) return false;
  const rows = receivingRows(draft.payload, turn.catalog);
  const amend = amendReceiving(body, rows, turn.catalog.ingredients);
  if (!amend) return false;
  if (amend.kind === 'ambiguous') {
    turn.out.push(text(
      draft.payload.invoiceId ? 'Più righe della fattura corrispondono a quello che hai scritto.' : 'Più righe del DDT corrispondono a quello che hai scritto:',
      ...amend.rows.slice(0, 6).map((i) => `${i + 1}. ${rows[i].description}`),
      `Dimmi quale con il numero della riga, ad esempio «riga ${amend.rows[0] + 1}: 8 kg». Non ho cambiato nulla.`,
    ));
    return true;
  }
  const patched = patchReceiving(draft.payload, amend.patches);
  if (!patched) return false;
  const stored = proposal.payload as unknown as StoredPayload;
  const changed = amend.patches.map((p) => `riga ${p.index + 1}`).join(', ');
  const notes = [...(stored.notes ?? []).filter((n) => !n.startsWith('Corretto:')), `Corretto: ${changed}. Il resto è com'era.`];
  if (proposal.kind === 'write') {
    // Stessa proposta, revisione nuova: i pulsanti del riepilogo precedente smettono di valere.
    await propose(turn, { actionId: draft.actionId, payload: patched }, null, notes, proposal.source_event_id, proposal);
  } else {
    await repo.transitionProposal(proposal.id, { status: 'open', revision: proposal.revision }, { status: 'superseded' });
    await propose(turn, { actionId: draft.actionId, payload: patched }, null, notes, proposal.source_event_id, null);
  }
  return true;
}

/**
 * Pratica del DDT (100): la rettifica scritta al riepilogo «Registra carico» aperto («riga 3: 2 kg», «il lievito
 * non è arrivato», «la riga 2 è Farina 00») diventa una correzione della PROPOSTA (`overrides`), come nella 094:
 * nessuna scrittura finché non si tocca «Registra carico»; i pulsanti del riepilogo di prima smettono di valere.
 */
async function amendOpenPractice(turn: Turn, open: repo.ProposalRow[], body: string): Promise<boolean> {
  // «Correggi» può riguardare un riepilogo precedente a quello arrivato per ultimo in chat.
  const earlier = open.length >= 10 ? await repo.latestPracticeEdit(turn.link.id) : null;
  const candidates = earlier && !legacyInterpretation(earlier) ? [earlier, ...open] : open;
  const cards = candidates.filter((p) => p.kind === 'write' && draftOf(p)?.actionId === PRACTICE
    && !(draftOf(p)!.payload as { answer?: unknown }).answer && ['Registra carico', 'È un’altra consegna'].includes((p.payload as unknown as StoredPayload).confirmLabel ?? ''));
  const selected = cards.filter(p => p.pending?.field === 'amend').sort((a, b) => b.updated_at.localeCompare(a.updated_at))[0];
  const proposal = selected ?? cards[0];
  if (!proposal) return false;
  const draft = draftOf(proposal)!;
  const payload = draft.payload as PracticePayload;
  const practice = await loadPractice(payload.receiptId, payload.documentId).catch(() => null);
  if (!practice) return false;
  const read = practice.lines.filter((l) => l.read && l.position !== null).sort((a, b) => a.position! - b.position!);
  const rows = read.map((l) => ({ description: l.read!.description, product: l.productName }));
  const amend = amendReceiving(body, rows, turn.catalog.ingredients);
  if (!amend) {
    if (!selected || !(selected.payload as unknown as StoredPayload).ddt || !/^(?:la )?riga\b/iu.test(body.trim())) return false;
    turn.out.push(text('Non ho modificato il DDT.', selected.summary));
    return true;
  }
  if (amend.kind === 'ambiguous') {
    turn.out.push(text(
      'Più righe del DDT corrispondono a quello che hai scritto:',
      ...amend.rows.slice(0, 6).map((i) => `${read[i].position}. ${rows[i].description}`),
      `Dimmi quale con il numero della riga, ad esempio «riga ${read[amend.rows[0]].position}: 8 kg». Non ho cambiato nulla.`,
    ));
    return true;
  }
  const overrides = [...(payload.overrides ?? [])];
  const intake = payload.intake && structuredClone(payload.intake);
  for (const patch of amend.patches) {
    const line = read[patch.index];
    if (!line) return false;
    const hint = practiceEditHint(line);
    if (hint) {
      turn.out.push(text(hint, 'Non ho modificato il DDT.'));
      return true;
    }
    const prior = overrides.findIndex((o) => o.position === line.position);
    const next: PracticeOverride = { ...(prior >= 0 ? overrides[prior] : { position: line.position! }) };
    if (patch.received && intake?.mode === 'initial') {
      if (patch.received.unit && patch.received.unit !== line.unit) {
        turn.out.push(text(`Scrivi la giacenza della riga ${line.position} in ${line.unit}.`));
        return true;
      }
      const remaining = intake.remaining?.find(x => x.position === line.position);
      if (!remaining) return false;
      remaining.quantity = patch.received.quantity;
    } else if (patch.received) next.received = patch.received;
    if (patch.link) next.link = patch.link;
    if (prior >= 0) overrides[prior] = next; else overrides.push(next);
  }
  const stored = proposal.payload as unknown as StoredPayload;
  const changed = amend.patches.map((p) => `riga ${read[p.index].position}`).join(', ');
  const notes = [...(stored.notes ?? []).filter((n) => !n.startsWith('Corretto:')), `Corretto: ${changed}. Il resto è com'era.`];
  await propose(turn, { actionId: PRACTICE, payload: { ...payload, intake, overrides } }, null, notes, proposal.source_event_id, proposal);
  return true;
}

/** «È arrivato tutto come da DDT» senza foto in questo messaggio. true = servito. */
async function arrivalFromDocument(turn: Turn, open: repo.ProposalRow[], choice: repo.ProposalRow | null, options: readonly StoredOption[], body: string): Promise<boolean> {
  const offered = options.find((o) => isDdtArrival(o.draft));
  if (choice && offered) { await takeChoice(turn, choice, offered); return true; }
  // Una bozza di merce arrivata è già aperta: si ripresenta quella (stato riletto), non ne nasce una seconda.
  const current = open.find((p) => isDdtArrival(draftOf(p)));
  if (current) {
    const stored = current.payload as unknown as StoredPayload;
    const draft = draftOf(current)!;
    if (current.kind === 'write') await propose(turn, draft, null, stored.notes ?? [], current.source_event_id, current);
    else {
      await repo.transitionProposal(current.id, { status: 'open', revision: current.revision }, { status: 'superseded' });
      await propose(turn, draft, null, stored.notes ?? [], current.source_event_id, null);
    }
    return true;
  }
  const recent = await repo.listReadMedia(turn.link.id, new Date(turn.now.getTime() - RECENT_DOCUMENT_MS).toISOString());
  for (const event of recent) {
    const transcript = event.transcript as unknown as StoredTranscript | null;
    if (!transcript || typeof transcript.text !== 'string' || !looksLikeDocument(transcript.text)) continue;
    if (readDocument(transcript.text, transcript.issues ?? [], turn.catalog).documentType !== 'delivery_note') continue;
    await onMedia(turn, body, transcript, event.id);
    return true;
  }
  return false;
}

/**
 * Indice dell'UNICA opzione nominata da una risposta scritta, altrimenti -1. Vale una parola
 * uguale o con lo stesso inizio («archivialo» ↔ «Archivia DDT»); se le opzioni nominate sono due, nessuna.
 */
function typedOption(reply: string, options: readonly StoredOption[]): number {
  const words = (value: string) => fold(value).replace(/[^\p{L}\d ]+/gu, ' ').split(/\s+/u).filter((w) => w.length >= 4);
  const said = words(reply);
  if (said.length === 0 || said.length > 6) return -1;
  const same = (a: string, b: string) => a === b || (Math.min(a.length, b.length) >= 5 && a.slice(0, 6) === b.slice(0, 6));
  const hits = options.map((o, i) => ([...words(o.label), ...(o.hints ?? []).flatMap(words)].some((w) => said.some((x) => same(w, x))) ? i : -1)).filter((i) => i >= 0);
  return hits.length === 1 ? hits[0] : -1;
}

async function takeChoice(turn: Turn, proposal: repo.ProposalRow, option: StoredOption): Promise<void> {
  const stored = proposal.payload as unknown as StoredPayload;
  const taken = await repo.transitionProposal(proposal.id, { status: 'open', revision: proposal.revision }, { status: 'superseded' });
  if (!taken) { turn.out.push(statusReply(turn, await repo.getProposal(proposal.id))); return; }
  if (option.reply) turn.out.push(text(option.reply));
  else if (option.frame) await presentBuilt(turn, buildFrame(option.frame, turn.catalog, stored.notes ?? []), proposal.source_event_id);
  // Una simulazione scelta da chi è in sola lettura: la stessa risposta, senza il pulsante che salva.
  else if (option.draft?.actionId === PLAN_CHECK && turn.role === 'viewer') {
    await present(turn, { type: 'read', draft: { actionId: SIMULATE, payload: option.draft.payload } }, proposal.source_event_id);
  } else if (option.draft && ACTIONS.get(option.draft.actionId)?.kind === 'read') {
    await presentAll(turn, [{ type: 'read', draft: option.draft }], proposal.source_event_id);
  } else if (option.draft) {
    const immutable = ['bookings.payment', 'quotes.decide', 'bookings.plan', 'documents.confirm_vat'].includes(option.draft.actionId);
    await propose(turn, option.draft, immutable ? { kind: 'direct' } : stored.frame, stored.notes ?? [], proposal.source_event_id, null);
  }
}

/**
 * Istruzione scritta DOPO l'invio della foto, mentre era in lettura («Archivia»): vale come
 * didascalia solo se da sola non era una richiesta (altrimenti è già stata servita per conto suo).
 */
async function lateCaption(turn: Turn): Promise<string | null> {
  const later = await repo.latestTextAfter(turn.link.id, turn.event.created_at);
  const said = typeof later?.transcript?.text === 'string' ? later.transcript.text.trim() : '';
  if (!said || said.length > 200) return null;
  return interpret(said, { today: turn.today, catalog: turn.catalog }).every(blank) ? said : null;
}

async function saveContext(turn: Turn, fields: Record<string, unknown>) {
  const transcript = { ...turn.event.transcript, ...fields };
  await repo.patchEvent(turn.event.id, { transcript });
  turn.event.transcript = transcript;
}

async function rememberScenario(turn: Turn, frame: Scenario) {
  const { date, items, yields } = frame;
  await saveContext(turn, { planDay: date, scenario: { date, items, yields, userId: turn.link.user_id, organizationId: turn.link.organization_id } });
}

async function showScenario(turn: Turn, frame: Scenario, draft: Draft, mode: 'simulate' | 'cost' | 'unit') {
  await rememberScenario(turn, frame);
  await present(turn, { type: 'read', draft: { actionId: SIMULATE,
    payload: { ...draft.payload, scenario: mode, wording: turn.wording } } }, null);
}

async function presentAll(turn: Turn, outcomes: Outcome[], sourceEventId: string | null): Promise<void> {
  // Vale anche per una parafrasi del modello e per i percorsi specializzati.
  if (turn.readOnly) outcomes = protectConsultation(outcomes);
  const calendar=turn.calendar;
  if (calendar && outcomes.some(o=>o.type==='read' && !respectsPeriod(o.draft.actionId,o.draft.payload,calendar,turn.today))) {
    turn.out.push(text(calendar.issue ?? 'Questa consultazione non copre il periodo richiesto. Non ho usato i dati di oggi.'));
    return;
  }
  const firstReply = turn.out.length;
  const skipped: string[] = [];
  const unknown: Extract<Outcome, { type: 'unknown' }>[] = [];
  // Più domande da un solo messaggio (un vocale lungo): una alla volta. Due domande aperte insieme si rubavano la
  // risposta (dal vivo, 11/12): la seconda parte quando la prima ha avuto risposta.
  const asks = outcomes.filter((o): o is Extract<Outcome, { type: 'ask' }> => o.type === 'ask');
  const later = asks.slice(1);
  for (const outcome of outcomes) {
    if (outcome.type === 'ignored') skipped.push(`«${outcome.said}» — ${IGNORED_REASON[outcome.reason]}`);
    else if (outcome.type === 'unknown') unknown.push(outcome);
    else if (outcome.type === 'ask' && later.includes(outcome)) continue;
    else {
      if (outcome === asks[0] && later.length > 0) turn.carry = later;
      await present(turn, outcome, sourceEventId);
    }
  }
  const acted = outcomes.some((o) => o.type !== 'ignored' && o.type !== 'unknown');
  if (unknown.length > 0) {
    // Un messaggio già formulato (frase intera) si riporta com'è; un frammento si cita.
    const explained = unknown.filter((u) => u.explained).map((u) => u.said);
    const plain = unknown.filter((u) => !u.explained).map((u) => u.said);
    for (const e of explained) turn.out.push(text(e));
    if (plain.length > 0) turn.out.push(text(acted || skipped.length > 0 || explained.length > 0 ? `Non ho capito: ${plain.map((u) => `«${u}»`).join(', ')}.` : HELP));
  }
  if (skipped.length > 0) turn.out.push(text('Non ho registrato:', ...skipped.map((s) => `• ${s}`)));
  if (turn.readOnly && turn.out.length>firstReply+1) {
    // Un solo testo per il turno analitico, mantenendo il vincolo di visibilità più restrittivo.
    const replies=turn.out.slice(firstReply);
    if (replies.every(r=>r.type==='text')) {
      const body=[...new Set(replies.map(r=>r.body))].join('\n\n');
      const audience=analyticsAudience(replies);
      if (body.length<=3900) turn.out.splice(firstReply,replies.length,
        {type:'text',body,...(audience ? {analyticsAudience:audience} : {})});
    }
  }
  for (const outcome of outcomes) {
    if (outcome.type === 'read') noteAction(outcome.draft.actionId);
  }
  await rememberTopic(turn, outcomes);
  await rememberDay(turn, outcomes);
}

async function present(turn: Turn, outcome: Exclude<Outcome, { type: 'ignored' | 'unknown' }>, sourceEventId: string | null): Promise<void> {
  // Verifica il permesso prima di chiedere nome, prezzo o quantità. Le simulazioni restano consultabili.
  const frames = outcome.type === 'ask' ? [outcome.pending.frame] : outcome.type === 'choice' ? outcome.options.map(o => o.frame) : [];
  if (turn.role === 'viewer' && frames.length && frames.every(frame => {
    const action = ACTIONS.get(FRAME_ACTION[frame.kind]);
    return action?.kind === 'write' && !['check', 'oven', 'commercial', 'preparation'].includes(frame.kind)
      && !action.roles.some(role => role === 'viewer');
  })) {
    turn.out.push(text('Il tuo profilo è in sola lettura. Puoi chiedere «Prossimi ritiri» o «Stato del turno». Per registrare operazioni chiedi al titolare di abilitarti nelle impostazioni del team.'));
    return;
  }
  if (turn.role === 'viewer' && outcome.type === 'ask' && outcome.pending.frame.kind === 'commercial') {
    turn.out.push(text('Il tuo profilo è in sola lettura. Puoi consultare preventivi, prenotazioni e saldi.'));
    return;
  }
  if (turn.role === 'viewer' && (outcome.type === 'ask' || outcome.type === 'choice') && laboratoryTurn([outcome])) {
    turn.out.push(text('Il tuo profilo è in sola lettura. Puoi consultare lotti e semilavorati.'));
    return;
  }
  switch (outcome.type) {
    case 'forbidden':
      turn.out.push(text(`${FORBIDDEN_REPLY[outcome.rule]}`, `Non eseguo: «${outcome.said}».`));
      return;
    case 'read':
      try {
        // Un pulsante precedente o un testo riformulato non possono aggirare il turno
        // isolato, che associa alle cifre il vincolo per la riconsegna e la cronologia.
        if (outcome.draft.actionId.startsWith('analytics.') || outcome.draft.actionId==='purchases.history') {
          turn.out.push(text(ANALYTICS_READ_ONLY));
          return;
        }
        const answer = await readAnswer(outcome.draft.actionId, outcome.draft.payload, turn.role, await contextFor(turn, randomUUID(), sourceEventId));
        // Alla consultazione manca un dato della persona: la domanda resta aperta, la risposta breve la rifà.
        if (answer.ask) {
          if (turn.readOnly) { turn.out.push(text(...answer.lines)); return; }
          await askFrame(turn, { type: 'ask', question: answer.lines.join('\n'), pending: { field: answer.ask.field, frame: answer.ask.frame }, notes: [] }, sourceEventId);
          return;
        }
        // Niente pulsanti verso scritture che il ruolo non può fare («È Brioche» a chi è in sola lettura); la
        // simulazione del piano resta: per chi è in sola lettura diventa la consultazione senza salvataggio.
        const offers = turn.readOnly ? [] : answer.offers.filter((o) => o.actionId === PLAN_CHECK || (ACTIONS.get(o.actionId)?.roles ?? []).some((r) => r === turn.role));
        if (offers.length === 0) {
          const phrased = naturalAnswer(turn.wording, { dati: answer.lines.join('\n') });
          turn.out.push(phrased ? text(phrased) : text(...answer.lines));
          return;
        }
        // Una consultazione che propone il passo successivo («Simula 1 dose in più»): la risposta resta quella,
        // i pulsanti portano ad altre azioni, ognuna con anteprima e conferma sue.
        const options: StoredOption[] = offers.map((o) => ({ label: o.label, draft: { actionId: o.actionId, payload: o.payload } }));
        const question = answer.lines.join('\n');
        const proposal = await insertProposal(turn, {
          organizationId: turn.link.organization_id, linkId: turn.link.id, userId: turn.link.user_id, kind: 'choice',
          actionId: outcome.draft.actionId, payload: { draft: outcome.draft, frame: null, notes: [] } satisfies StoredPayload,
          summary: question, pending: { field: 'choice', options } satisfies StoredPending, sourceEventId, expiresAt: expiry(turn),
        });
        turn.out.push(optionsMessage(proposal.id, proposal.revision, 'choice', question, options.map((o) => o.label)));
      } catch (error) {
        // Un errore di lettura non è un valore: si dichiara, non si risponde zero.
        noteError(isTechnical(error) ? 'infrastructure' : error instanceof AppError || error instanceof ZodError ? 'business' : 'software');
        logTechnical('lettura', outcome.draft.actionId, error);
        turn.out.push(text((error instanceof AppError || error instanceof ZodError) && !isTechnical(error)
          ? `Non riesco a darti questo dato: ${userMessage(error)}`
          : 'Per un problema tecnico non sono riuscito a leggere il dato dal gestionale. Non ho un valore da darti: riprova tra poco.'));
      }
      return;
    case 'choice': {
      if (scenarioFrame(outcome.options[0]?.frame)) await saveContext(turn, { scenario: null });
      const options: StoredOption[] = outcome.options.map((o) => ({ label: o.label, frame: o.frame, ...(o.hints ? { hints: o.hints } : {}) }));
      const proposal = await insertProposal(turn, {
        organizationId: turn.link.organization_id, linkId: turn.link.id, userId: turn.link.user_id, kind: 'choice',
        actionId: FRAME_ACTION[outcome.options[0].frame.kind], payload: { draft: null, frame: null, notes: outcome.notes } satisfies StoredPayload,
        summary: outcome.question, pending: { field: 'choice', options } satisfies StoredPending, sourceEventId, expiresAt: expiry(turn),
      });
      turn.out.push(optionsMessage(proposal.id, proposal.revision, 'choice', outcome.question, options.map((o) => o.label), outcome.notes));
      return;
    }
    case 'reported': {
      // Comando riportato («c'è scritto annulla…»): si chiede che cosa vuole chi scrive. Nessuna proposta di scrittura:
      // la riga è un chiarimento (azione `channel.reported`), l'anteprima nasce solo da «Voglio annullarlo».
      const options: StoredOption[] = [
        { label: outcome.confirmLabel, frame: outcome.command.frame, hints: ['voglio farlo', 'fallo', 'annullalo', 'procedi'] },
        // Etichetta entro i 20 caratteri dei pulsanti; scritta per intero vale come suggerimento.
        { label: 'Sto riportando', reply: 'Va bene: è un messaggio riportato, non tocco nulla.', hints: ['sto riportando il messaggio', 'riporto il messaggio', 'era il messaggio', 'niente'] },
      ];
      const proposal = await insertProposal(turn, {
        organizationId: turn.link.organization_id, linkId: turn.link.id, userId: turn.link.user_id, kind: 'choice',
        actionId: 'channel.reported', payload: { draft: null, frame: null, notes: outcome.command.notes } satisfies StoredPayload,
        summary: outcome.question, pending: { field: 'choice', options } satisfies StoredPending, sourceEventId, expiresAt: expiry(turn),
      });
      turn.out.push(optionsMessage(proposal.id, proposal.revision, 'choice', outcome.question, options.map((o) => o.label)));
      return;
    }
    case 'ask':
      if (turn.readOnly) { turn.out.push(text(outcome.question)); return; }
      await askFrame(turn, outcome, sourceEventId);
      return;
    case 'write':
      if (scenarioFrame(outcome.frame)) {
        await showScenario(turn, outcome.frame, outcome.draft, 'simulate');
        return;
      }
      // Simulazione chiesta da chi è in sola lettura: la stessa risposta, senza il pulsante che salva.
      if (outcome.draft.actionId === PLAN_CHECK && (turn.readOnly || turn.role === 'viewer')) {
        await present(turn, { type: 'read', draft: { actionId: SIMULATE, payload: outcome.draft.payload } }, sourceEventId);
        return;
      }
      await propose(turn, outcome.draft, outcome.frame, outcome.notes, sourceEventId, null);
  }
}

async function askFrame(turn: Turn, built: Extract<Built, { type: 'ask' }>, sourceEventId: string | null): Promise<void> {
  if (scenarioFrame(built.pending.frame)) {
    const frame = built.pending.frame;
    await rememberScenario(turn, frame);
    const item = frame.items[built.pending.index ?? 0];
    const name = turn.catalog.recipes.find(r => r.id === item?.recipeId)?.name;
    if (built.pending.field === 'recipe_yield' && item && name) {
      built = { ...built, question: 'Per ' + formatDate(frame.date, turn.today) + ' vuoi simulare ' + item.amount + ' pezzi di ' + name + '. Quanti pezzi ottieni da una dose? Puoi anche indicare direttamente le dosi.' };
    }
  }
  const queue = turn.carry ?? [];
  turn.carry = undefined;
  const pending: StoredPending = { field: built.pending.field, frame: built.pending.frame, index: built.pending.index, options: built.pending.options, ...(queue.length > 0 ? { queue } : {}) };
  const notes = queue.length > 0 ? [...built.notes, queue.length === 1 ? 'Poi un\'altra domanda.' : `Poi altre ${queue.length} domande.`] : built.notes;
  built = { ...built, notes };
  const proposal = await insertProposal(turn, {
    organizationId: turn.link.organization_id, linkId: turn.link.id, userId: turn.link.user_id, kind: 'question',
    actionId: FRAME_ACTION[built.pending.frame.kind], payload: { draft: null, frame: built.pending.frame, notes: built.notes } satisfies StoredPayload,
    summary: built.question, pending, sourceEventId, expiresAt: expiry(turn),
  });
  turn.out.push(pending.options && pending.options.length > 0
    ? optionsMessage(proposal.id, proposal.revision, 'answer', built.question, pending.options.map((o) => o.label), built.notes)
    : text(built.question, ...built.notes.map((n) => `_${n}_`)));
}

// ── «Riprendi» ───────────────────────────────────────────────────────────────
const planDateOf = (p: repo.ProposalRow): string =>
  String(((p.payload as unknown as StoredPayload).draft?.payload as { planDate?: unknown } | undefined)?.planDate ?? '');

/**
 * «Riprendi»: la simulazione che la persona ha aperto nell'app (riga senza chat, 098) o lasciato a metà qui
 * continua in questa chat. Riprendere vuol dire RILEGGERE lo stato (saldo, piano, arrivi, ruolo di adesso) e
 * salire di revisione: la pagina rimasta aperta con la versione vecchia non salva più e mostra quella nuova.
 * Solo le bozze della stessa persona e organizzazione: quelle di un collega qui non esistono.
 */
async function resumeDraft(turn: Turn, body: string): Promise<void> {
  const drafts = (await repo.listResumableDrafts(turn.link.user_id, turn.link.organization_id, turn.link.id))
    .filter((p) => p.action_id === PLAN_CHECK);
  const [asked] = findDates(tokenize(body), turn.today).filter((d) => !d.past);
  const pool = asked ? drafts.filter((p) => planDateOf(p) === asked.iso) : drafts;
  const day = (iso: string) => formatDate(iso, turn.today);
  if (pool.length === 0) {
    // Scaduta (per quel giorno, se è detto): lo si dice, invece di «non c'è nulla».
    const latest = await repo.findLatestAppDraft(turn.link.user_id, turn.link.organization_id, PLAN_CHECK, asked?.iso);
    if (latest && (latest.status === 'expired' || new Date(latest.expires_at).getTime() <= turn.now.getTime())) {
      turn.out.push(text(`La simulazione che avevi aperto nell'app per ${day(planDateOf(latest))} è scaduta (le bozze dell'app valgono 12 ore). Riscrivi la richiesta, ad esempio «Per domani riesco a fare 60 brioche?»: la rifaccio con i dati di adesso.`));
      return;
    }
    if (asked && drafts.length > 0) {
      const days = [...new Set(drafts.map(planDateOf))].map(day).join(', ');
      turn.out.push(text(`Per ${day(asked.iso)} non ho simulazioni da riprendere. Ne hai per ${days}: scrivi «riprendi» seguito dal giorno.`));
      return;
    }
    turn.out.push(text('Non hai simulazioni da riprendere. Scrivi cosa vuoi produrre, ad esempio «Per domani riesco a fare 60 brioche?».'));
    return;
  }
  const target = pool[0];
  const stored = target.payload as unknown as StoredPayload;
  const draft = stored.draft!;
  let prepared: Prepared;
  try {
    // Con il ruolo di adesso: chi nel frattempo è passato a consultare riceve il rifiuto, la bozza resta com'è.
    prepared = await previewWrite(draft.actionId, draft.payload, turn.role, await contextFor(turn, target.request_key, null));
  } catch (error) {
    logTechnical('riprendi', draft.actionId, error);
    turn.out.push(text(refusal(error)));
    return;
  }
  // Legata a questa chat solo se è ancora senza chat: due «riprendi» contemporanei non la prendono due volte.
  const bound = target.link_id === null
    ? await repo.transitionProposal(target.id, { status: 'open', revision: target.revision, unlinked: true, notExpired: true }, { link_id: turn.link.id, revision: target.revision + 1 })
    : target;
  if (!bound) { turn.out.push(text('Questa simulazione è cambiata proprio adesso: scrivi di nuovo «riprendi».')); return; }
  const others = drafts.filter((p) => p.id !== target.id);
  const preface = [
    `Riprendo la simulazione per ${day(planDateOf(target))}, ${target.link_id === null ? 'aperta nell\'app' : 'lasciata qui'}: l'ho rifatta con saldo, piano e arrivi di adesso.`,
    ...(others.length > 0 ? [`Ne hai anche per ${[...new Set(others.map(planDateOf))].map(day).join(', ')}: scrivi «riprendi» seguito dal giorno.`] : []),
  ].join('\n');
  await showPrepared(turn, draft, stored.frame ?? null, stored.notes ?? [], null, bound, target.request_key, prepared, preface);
}

/** La resa può essere stata confermata dal sito. La richiesta resta nella
 * chat di origine e non si riapre se nel frattempo è già nata una proposta. */
async function resumeYieldPlan(turn: Turn): Promise<boolean> {
  const since = new Date(turn.now.getTime() - PROPOSAL_TTL_MS).toISOString();
  const [last] = await repo.recentProposals(turn.link.id, 'recipes.set_yield', since, 1);
  if (!last || last.status !== 'applied' || last.user_id !== turn.link.user_id || last.organization_id !== turn.link.organization_id) return false;
  const frame = (last.payload as unknown as StoredPayload).frame;
  if (frame?.kind !== 'plan' || frame.date < turn.today || (turn.hintDay && turn.hintDay !== frame.date) ||
      !frame.items.every(item => turn.catalog.recipes.some(r => r.id === item.recipeId))) return false;
  const [newer] = await repo.recentProposals(turn.link.id, 'production.plan_set', last.created_at, 1);
  if (newer) return false;
  await present(turn, buildFrame(frame, turn.catalog, []), null);
  return true;
}

/** Il seguito vale solo per la proposta più recente di questa persona nella stessa chat.
 * Anche «crea il piano» ripresenta la selezione. Solo confirm può salvarla. */
async function followStockPlan(turn: Turn, proposal: repo.ProposalRow | undefined, body: string, bare: string): Promise<boolean> {
  if (!proposal || proposal.kind !== 'write' || proposal.action_id !== 'production.plan_set' || proposal.pending ||
      proposal.user_id !== turn.link.user_id || proposal.organization_id !== turn.link.organization_id ||
      proposal.link_id !== turn.link.id || turn.now.getTime() - Date.parse(proposal.created_at) > AI_CONTEXT_MS) return false;
  const stored = proposal.payload as unknown as StoredPayload;
  const frame = stored.frame;
  if (frame?.kind !== 'plan' || !frame.stockCount || !stored.draft || frame.date < turn.today) return false;
  if (turn.hintDay && turn.hintDay !== frame.date && !/\bpiano\b/u.test(bare)) return false;
  if (/^(?:cambia (?:i )?prodotti|altri prodotti|cambia (?:le )?ricette|modifica (?:le )?quantita)$/u.test(bare)) {
    await onButton(turn, `p:${proposal.id}:${proposal.revision}:${bare.startsWith('modifica') ? 'fix' : 'swap'}`);
    return true;
  }
  if (!/\bpiano\b/u.test(bare)) return false;
  const outcomes = interpret(body, { today: turn.today, catalog: turn.catalog, defaultDay: turn.hintDay ?? frame.date });
  const [first] = outcomes;
  if (outcomes.length !== 1 || first.type !== 'ask' || first.pending.field !== 'plan_start' ||
      first.pending.frame.kind !== 'plan' || first.pending.frame.date !== frame.date) return false;
  await propose(turn, stored.draft, frame, stored.notes, proposal.source_event_id, proposal);
  return true;
}

/** Il riepilogo di una scrittura nasce dai valori `resolved` che andranno al servizio. */
async function propose(turn: Turn, draft: Draft, frame: Frame | null, notes: string[], sourceEventId: string | null, replace: repo.ProposalRow | null): Promise<void> {
  if (draft.actionId === 'production.plan_set' && frame?.kind === 'plan' && frame.stockCount && !frame.items.length) {
    if (!ACTIONS.get(draft.actionId)?.roles.some(role => role === turn.role)) {
      turn.out.push(text('Il tuo profilo è in sola lettura. Puoi chiedere «Mostrami il piano».'));
      return;
    }
    const previous = (replace?.payload as unknown as StoredPayload | undefined)?.frame;
    const avoidRecipeIds = previous?.kind === 'plan' ? previous.items.map(item => item.recipeId) : undefined;
    try {
      const selected = await suggestStockPlan({ planDate: frame.date, count: frame.stockCount, avoidRecipeIds });
      if (!selected.items.length) {
        const reason = selected.message ?? 'Controlla le scorte e le ricette.';
        if (replace) turn.out.push(text(reason, 'Puoi ancora modificare le quantità nella proposta precedente.'));
        else await askFrame(turn, stockRecovery(frame, reason), sourceEventId);
        return;
      }
      const built = buildFrame({ ...frame, items: selected.items.map(item => ({
        recipeId: item.recipeId, amount: item.batchCount, unit: 'batches' as const,
      })) }, turn.catalog, notes);
      if (built.type !== 'write') return askFrame(turn, built, sourceEventId);
      draft = built.draft;
      frame = built.frame;
    } catch (error) {
      logTechnical('riepilogo', draft.actionId, error);
      turn.out.push(text('Non riesco a verificare le scorte in questo momento. Riprova tra poco.'));
      return;
    }
  }
  // Una nuova foto dello stesso DDT o «riprendi DDT» deve conservare le rettifiche ancora da confermare.
  if (!replace && draft.actionId === PRACTICE) {
    const p = draft.payload as { receiptId: string; documentId?: string | null };
    if (Object.keys(p).every((key) => key === 'receiptId' || key === 'documentId')) {
      const current = await repo.findPracticeProposal(turn.link.user_id, turn.link.organization_id, p.receiptId, p.documentId ?? null, turn.link.id);
      if (current?.status === 'applying') {
        turn.out.push(text('La registrazione di questo DDT è in corso. Controlla la ricevuta prima di continuare.'));
        return;
      }
      if (current) {
        const stored = current.payload as unknown as StoredPayload;
        if (stored.draft?.actionId !== PRACTICE) {
          turn.out.push(text('Non riesco a recuperare la proposta. Controlla la pratica nell’app.'));
          return;
        }
        replace = current;
        draft = stored.draft;
        notes = stored.notes ?? [];
        sourceEventId = current.source_event_id;
      }
    }
  }
  const requestKey = replace?.request_key ?? randomUUID();
  let prepared: Prepared;
  try {
    prepared = await previewWrite(draft.actionId, draft.payload, turn.role, await contextFor(turn, requestKey, sourceEventId));
  } catch (error) {
    if (replace) await repo.transitionProposal(replace.id, { status: 'open', revision: replace.revision }, { status: 'superseded' });
    logTechnical('riepilogo', draft.actionId, error);
    turn.out.push(text(refusal(error)));
    return;
  }
  await showPrepared(turn, draft, frame, notes, sourceEventId, replace, requestKey, prepared, null);
}

async function showPrepared(
  turn: Turn, draft: Draft, frame: Frame | null, notes: string[], sourceEventId: string | null,
  replace: repo.ProposalRow | null, requestKey: string, prepared: Prepared, preface: string | null,
): Promise<void> {
  const result = prepared.result;
  const base = { organizationId: turn.link.organization_id, linkId: turn.link.id, userId: turn.link.user_id, sourceEventId, expiresAt: expiry(turn) };
  const retire = async () => {
    if (replace) await repo.transitionProposal(replace.id, { status: replace.status, revision: replace.revision }, { status: 'superseded' });
  };
  switch (result.kind) {
    case 'continue':
      await retire();
      turn.out.push(text(...(preface ? [preface] : []), result.preface));
      await propose(turn, result.next, draft.actionId === PREPARE_SHARED ? frame : null, notes, sourceEventId, null);
      return;
    case 'blocked':
    case 'done':
      if (result.kind === 'blocked' && frame?.kind === 'plan' && frame.stockCount && draft.actionId === 'production.plan_set') {
        await retire();
        await askFrame(turn, stockRecovery(frame, [preface, result.message].filter(Boolean).join('\n')), sourceEventId);
        return;
      }
      if (result.kind === 'done' && draft.actionId === 'inventory.count' && typeof draft.payload.ingredientProductId === 'string') {
        await repo.supersedeCounts(turn.link.user_id, turn.link.organization_id, draft.payload.ingredientProductId, turn.event.created_at);
      }
      await retire();
      turn.out.push(text(...(preface ? [preface] : []), result.message, ...notes.map((n) => `_${n}_`)));
      return;
    case 'choose': {
      await retire();
      const options: StoredOption[] = result.options.map((o) => ({ label: o.label, draft: { actionId: o.actionId ?? draft.actionId, payload: o.payload } }));
      const proposal = await insertProposal(turn, {
        ...base, kind: 'choice', actionId: draft.actionId, payload: { draft, frame, notes } satisfies StoredPayload,
        summary: result.question, pending: { field: 'choice', options } satisfies StoredPending,
      });
      turn.out.push(optionsMessage(proposal.id, proposal.revision, 'choice', [preface, result.question].filter(Boolean).join('\n'), options.map((o) => o.label), notes));
      return;
    }
    case 'ask': {
      await retire();
      if (result.field === 'production_doses' && result.production) {
        const { recipeId, obtained } = result.production;
        const index = result.index ?? 0;
        const items = frame?.kind === 'produced' ? [...frame.items] : [];
        if (!turn.catalog.recipes.some(r => r.id === recipeId) || index > items.length) {
          turn.out.push(text('La ricetta è cambiata. Controlla la sfornata prima di registrarla.'));
          return;
        }
        items[index] = { recipeId, obtained, unit: 'batches', amount: null };
        if (preface) turn.out.push(text(preface));
        await askFrame(turn, { type: 'ask', question: result.question, pending: {
          field: 'recipe_batches', frame: { kind: 'produced', items }, index, options: result.options,
        }, notes }, sourceEventId);
        return;
      }
      // Arrivo oltre il residuo dell'ordine (`receipts.record`): nessuna proposta di conferma, la stessa domanda del
      // quadro («Quanto è arrivato?»). La risposta («8 kg») passa da `answerPending` e rifà il quadro, come quando
      // la quantità mancava; ordine, fornitore e prodotto già scelti restano quelli.
      if (result.field === 'arrival_amount' && frame?.kind === 'arrival') {
        const said = draft.payload as { orderId?: string | null; supplierId?: string | null; ingredientProductId?: string | null };
        const pinned: Frame = {
          ...frame, orderId: result.pin?.orderId ?? said.orderId ?? frame.orderId, supplierId: result.pin?.supplierId ?? said.supplierId ?? frame.supplierId,
          ingredientId: result.pin?.ingredientProductId ?? said.ingredientProductId ?? frame.ingredientId,
        };
        if (preface) turn.out.push(text(preface));
        await askFrame(turn, { type: 'ask', question: result.question, pending: { field: 'arrival_amount', frame: pinned, options: result.options }, notes }, sourceEventId);
        return;
      }
      if (result.field === 'arrival_amount') {
        // Senza il quadro dell'arrivo non c'è una domanda da riaprire: si dice e basta, senza proposta.
        turn.out.push(text(...(preface ? [preface] : []), result.question, 'Riscrivimi l\'arrivo con la quantità giusta.', ...notes.map((n) => `_${n}_`)));
        return;
      }
      const options: StoredOption[] | undefined = result.options?.map((o) => ({ label: o.label, value: o.value }));
      const proposal = await insertProposal(turn, {
        ...base, kind: 'question', actionId: draft.actionId, payload: { draft, frame, notes } satisfies StoredPayload,
        summary: result.question, pending: { field: `payload.${result.field}`, index: result.index, options, draft } satisfies StoredPending,
      });
      turn.out.push(options && options.length > 0
        ? optionsMessage(proposal.id, proposal.revision, 'answer', [preface, result.question].filter(Boolean).join('\n'), options.map((o) => o.label), notes)
        : text(...(preface ? [preface] : []), result.question));
      return;
    }
    case 'ready': {
      const stored: StoredPayload = {
        draft, frame, notes, title: result.title, lines: result.lines, confirmLabel: result.confirmLabel,
        ...(result.sim ? { sim: result.sim, origin: 'chat' as const } : {}),
        ...(result.ddt ? { ddt: result.ddt } : {}),
      };
      const summary = summaryText(result.title, result.lines);
      const proposal = replace
        ? await repo.transitionProposal(replace.id, { status: replace.status, revision: replace.revision }, {
            status: 'open', revision: replace.revision + 1, payload: keepOrigin(replace, stored), summary, pending: null, fingerprint: prepared.fingerprint, expires_at: expiry(turn),
          })
        : await insertProposal(turn, { ...base, kind: 'write', actionId: draft.actionId, payload: stored, summary, fingerprint: prepared.fingerprint, requestKey });
      if (!proposal) { turn.out.push(text('Questa proposta è cambiata nel frattempo: riscrivimi la richiesta.')); return; }
      if (!replace && draft.actionId === 'inventory.count' && typeof draft.payload.ingredientProductId === 'string') {
        // Una riconsegna dello stesso evento non può ritirare il riepilogo del tentativo che ha vinto.
        await repo.supersedeCounts(proposal.user_id, proposal.organization_id, draft.payload.ingredientProductId, turn.event.created_at);
      }
      if (preface) turn.out.push(text(preface));
      // Pratica del DDT (100): il tocco su «Merce arrivata» È la conferma dell'apertura (archivia la foto e apre la
      // pratica, nessun carico). Stesso percorso idempotente di una conferma; subito dopo la prima domanda o
      // «Registra carico»: un DDT pulito costa due tocchi, come prima.
      if (draft.actionId === PRACTICE_OPEN && !replace && turn.practiceTap) { await confirm(turn, proposal); return; }
      turn.out.push(result.sim
        ? simulationMessage({ proposalId: proposal.id, revision: proposal.revision, title: result.title, lines: result.lines, notes, confirmLabel: result.confirmLabel, verdict: result.sim.verdict, fit: result.sim.fitLabel })
        : proposalMessage({
          proposalId: proposal.id, revision: proposal.revision, title: result.title, lines: result.lines, notes,
          ddt: result.ddt, confirmLabel: result.confirmLabel, canFix: frame?.kind !== 'direct' && draft.actionId !== 'recipes.set_yield',
          stockPlan: draft.actionId === 'production.plan_set' && frame?.kind === 'plan' && !!frame.stockCount,
          channel: turn.deps.channel ?? 'whatsapp', actionId: draft.actionId, hasSource: !!sourceEventId,
        }));
    }
  }
}

// ── Risposte a una domanda aperta ────────────────────────────────────────────
function answerPayload(pending: StoredPending, reply: string, turn: Turn): Record<string, unknown> | null {
  const payload = structuredClone(pending.draft!.payload) as Record<string, unknown>;
  const names = [...turn.catalog.recipes, ...turn.catalog.ingredients, ...turn.catalog.suppliers].map((r) => r.name);
  const tokens = tokenize(reply, buildVocabulary(names));
  switch (pending.field) {
    case 'payload.supplier': {
      // Solo un fornitore ESISTENTE, e solo se il nome ne indica uno: mai il più simile.
      const found = findMentions(tokens, turn.catalog.suppliers);
      if (found.mentions.length !== 1 || found.ambiguous.length > 0) return null;
      const supplier = found.mentions[0].ref.id;
      if (pending.draft?.actionId === 'documents.archive_source' && payload.supplierId && payload.supplierId !== supplier) {
        // Un formato verificato con un altro fornitore deve essere nuovamente proposto.
        delete payload.packageMode;
        payload.lines = (payload.lines as DocumentDraftLine[]).map(l => {
          if (!l.conversion) return l;
          const reset = { ...l, unit: null, quantity: l.conversion.count, doubt: 'unit' };
          delete reset.conversion;
          delete reset.corrected;
          return reset;
        });
      }
      payload.supplierId = supplier;
      return payload;
    }
    case 'payload.date': {
      const [day] = findDates(tokens, turn.today);
      if (!day) return null;
      payload.date = day.iso;
      return payload;
    }
    case 'payload.number': {
      // Il numero del documento si prende com'è scritto: nessuna correzione, nessuna deduzione.
      const said = reply.trim();
      if (/^senza numero$/iu.test(said)) { payload.number = null; payload.numberOpen = false; return payload; }
      const code = /^(?:(?:ddt|fattura|documento|numero|n[°.]?)\s*[:.]?\s*)*([A-Za-z0-9][A-Za-z0-9\-/.]{0,29})$/iu.exec(said);
      if (!code || !/\d/u.test(code[1])) return null;
      payload.number = code[1];
      payload.numberOpen = false;
      return payload;
    }
    case 'payload.lot': {
      const lots = payload.lots as { lotNumber: string | null; unreadable: boolean }[] | undefined;
      const lot = lots?.[pending.index ?? -1];
      if (!lot) return null;
      const said = reply.trim();
      if (/^senza lotto$/iu.test(said)) { lot.unreadable = false; return payload; }
      // Un lotto si prende com'è scritto: nessuna correzione per somiglianza.
      const code = /^(?:lotto\s*[:.]?\s*)?([A-Za-z0-9][A-Za-z0-9\-./]{1,24})$/u.exec(said);
      if (!code) return null;
      lot.lotNumber = code[1];
      lot.unreadable = false;
      return payload;
    }
    case 'payload.line_quantity': {
      const lines = payload.lines as (DocumentDraftLine & { skip?: boolean; received?: { quantity: number; unit: UnitOfMeasure | null } | null })[] | undefined;
      const line = lines?.[pending.index ?? -1];
      // «Lascia aperta» vale solo dove è stata offerta: la riga resta nel ricevimento senza quantità, con il motivo.
      if (line && fold(reply.trim()) === fold(LEAVE_OPEN) && pending.options?.some((o) => fold(o.value ?? o.label) === fold(LEAVE_OPEN))) {
        line.skip = true;
        return payload;
      }
      if (lines && line && pending.draft?.actionId === 'documents.archive_source') {
        const index = pending.index!;
        const result = documentAnswer(line, index, reply, payload.packageMode === 'remember');
        if (!result) return null;
        lines[index] = result;
        return payload;
      }
      const [quantity] = findQuantities(tokens, new Set());
      if (!line || !quantity || quantity.unitHole || !(quantity.amount > 0)) return null;
      // La risposta chiude il dubbio su questa riga: la quantità ora è quella detta da chi ha il foglio.
      const settled = () => { delete line.doubt; delete line.check; return payload; };
      // Merce arrivata: se ciò che il documento riporta è già chiaro, la risposta dice quanto è ARRIVATO
      // (una quantità detta), e ciò che il documento riporta resta com'è.
      if (isReceivingAction(pending.draft?.actionId) && line.quantity !== null && line.unit !== null && line.doubt !== 'arithmetic' && line.doubt !== 'cut') {
        const only = tokens.filter((t) => t.kind !== 'punct').length === quantity.end - quantity.start;
        if (quantity.unit?.kind === 'stock') { line.received = { quantity: quantity.amount, unit: quantity.unit.unit! }; delete line.skip; return payload; }
        if (quantity.unit || !only) return null;
        line.received = { quantity: quantity.amount, unit: null };
        delete line.skip;
        return payload;
      }
      if (quantity.unit?.kind === 'stock') {
        line.quantity = quantity.amount;
        line.unit = quantity.unit.unit!;
        return settled();
      }
      // Solo il numero («4»): vale se l'unità si leggeva sul documento e la risposta è soltanto quel numero.
      // «2 cartoni» non si converte, e un numero dentro un'altra frase non è la risposta.
      const only = tokens.filter((t) => t.kind !== 'punct').length === quantity.end - quantity.start;
      if (quantity.unit || !line.unit || !only) return null;
      line.quantity = quantity.amount;
      return settled();
    }
    default: {
      // 100 — pratica del DDT: la risposta riguarda la riga `index` (posizione sul foglio).
      if (!pending.field.startsWith('payload.practice_')) return null;
      const field = pending.field.slice('payload.'.length);
      if (field === 'practice_pack_unit') {
        const choice = pending.options?.find(o => o.value === reply || fold(o.label) === fold(reply.trim()));
        return choice?.value ? practiceAnswer(field, pending.index, choice.value, payload, turn.today, null) : null;
      }
      let supplierId: string | null = null;
      if (field === 'practice_supplier') {
        // «il primo», «2»: l'elenco MOSTRATO in questa domanda (le sue opzioni, nello stesso ordine), anche se nel
        // frattempo in anagrafica è comparso un altro fornitore. Poi lo stesso nome (a meno di maiuscole,
        // punteggiatura e forma societaria): uno solo. Il resto lo cerca la pratica e lo propone.
        const shown = (pending.options ?? []).flatMap((o) => (o.value?.startsWith('fornitore:') ? [o.value] : []));
        const at = ordinalOf(reply);
        if (at !== null && shown.length > 0) {
          const picked = at === -1 ? shown[shown.length - 1] : shown[at];
          return picked ? practiceAnswer(field, pending.index, picked, payload, turn.today, null) : null;
        }
        const same = matchSuppliers(reply, turn.catalog.suppliers).exact;
        if (same.length === 1) supplierId = same[0].id;
      }
      // «la riga 3 è Latte intero»: un ingrediente ESISTENTE nominato senza dubbi (mai il più simile).
      if (field === 'practice_link') {
        const row = /^la riga (\d+) (?:e|è)\b/iu.exec(reply.trim());
        const found = findMentions(tokens, turn.catalog.ingredients);
        if ((!row || Number(row[1]) === pending.index) && found.mentions.length === 1 && found.ambiguous.length === 0) {
          return practiceAnswer(field, pending.index, `prodotto:${found.mentions[0].ref.id}`, payload, turn.today, null);
        }
      }
      return practiceAnswer(field, pending.index, reply, payload, turn.today, supplierId);
    }
  }
}

/** true = la risposta ha completato (o aggiornato) la proposta che aspettava un dato. */
/** Il quadro da correggere. Simulazione: la scelta «sostituiscono / si aggiungono» presa prima resta valida. */
function amendBase(stored: StoredPayload): Frame | null {
  if (!stored.frame) return null;
  return stored.frame.kind === 'check' && stored.draft
    ? { ...stored.frame, existing: (stored.draft.payload as { existing?: 'add' | 'replace' | null }).existing ?? stored.frame.existing ?? null }
    : stored.frame;
}

/**
 * Le domande dell'arrivo su un ordine ancora aperte che il messaggio supera (`leavesOrderQuestion`): si chiudono tutte,
 * anche quelle dietro la più recente (burro e poi farina oltre il residuo: il «4 kg» del burro non resta valido).
 * Ritorna gli id chiusi.
 */
async function leaveOrderQuestions(turn: Turn, open: repo.ProposalRow[], body: string): Promise<Set<string>> {
  const asked = open.flatMap((proposal) => {
    const pending = proposal.pending as StoredPending | null;
    if (proposal.kind !== 'question' || pending?.field !== 'arrival_amount' || pending.frame?.kind !== 'arrival' || pending.frame.withoutOrder) return [];
    return [{ proposal, pending: { field: pending.field, frame: pending.frame, index: pending.index, options: pending.options as Pending['options'] } satisfies Pending }];
  });
  const closed = new Set<string>();
  if (asked.length === 0 || !leavesOrderQuestion(asked[0].pending, body, { today: turn.today, catalog: turn.catalog })) return closed;
  for (const { proposal } of asked) {
    if (await repo.transitionProposal(proposal.id, { status: 'open', revision: proposal.revision }, { status: 'superseded' })) closed.add(proposal.id);
  }
  return closed;
}

async function answer(turn: Turn, proposal: repo.ProposalRow, reply: string, button = false): Promise<boolean> {
  const pending = proposal.pending as StoredPending | null;
  const stored = proposal.payload as unknown as StoredPayload;
  if (!pending) return false;
  // Due schede possono rispondere insieme. Solo la prima può proseguire con una nuova domanda o proposta.
  const takeQuestion = async () => {
    const taken = await repo.transitionProposal(proposal.id, { status: 'open', revision: proposal.revision }, { status: 'superseded' });
    if (!taken) turn.out.push(text('La domanda è già cambiata. Controlla l’ultimo messaggio.'));
    return !!taken;
  };
  const ictx = { today: turn.today, catalog: turn.catalog, defaultDay: turn.hintDay };

  if (stored.frame?.kind === 'recipe' && proposal.action_id === 'recipes.import') {
    const [recipe, ...rest] = stored.frame.recipes;
    if (pending.field === 'recipe_intent') {
      const bare = fold(reply).replace(/[.!]+$/u, '').trim();
      const yes = button ? reply === 'preview' : /^(?:si|certo|va bene|prepara(?: le| l['’])? ?anteprim[ae]|(?:si[, ]+)?(?:registral[ae]|salval[ae]|importal[ae]|(?:voglio )?(?:registra|salva|importa)(?:re)? (?:le|la|queste|questa) ricett[ae]))$/u.test(bare);
      if (!yes && !(button && reply === 'skip')) return false;
      if (await takeQuestion()) {
        if (yes) await reviewRecipes(turn, stored.frame.recipes, proposal.source_event_id);
        else turn.out.push(text('Non importo le ricette.'));
      }
      return true;
    }
    if (pending.field === 'recipe_link') {
      if (!button && (newTopic(reply) || commercialMessage(reply) || looksLikeDocument(reply))) return false;
      const selected = chooseRecipeLink(recipe, pending.index ?? 0, reply, turn.catalog, button);
      const step = selected && reviewRecipe(selected, turn.catalog);
      if (!selected || step?.type === 'blocked') {
        if (step?.type === 'blocked') turn.out.push(text(step.reason));
        await onButton(turn, buttonId(proposal.id, proposal.revision, 'resume'));
      } else if (await takeQuestion()) {
        await reviewRecipes(turn, [selected, ...rest], proposal.source_event_id);
      }
      return true;
    }
    // «250 g burro» può essere una dose. «Mi hanno consegnato 250 g di burro» è un'altra operazione.
    if (newTopic(reply) || commercialMessage(reply) || looksLikeDocument(reply)) return false;
    const alone = interpret(reply, ictx);
    if (alone.some(o => o.type === 'read' || o.type === 'write' || o.type === 'forbidden' ||
        o.type === 'reported' || (o.type === 'unknown' && o.citedCommand))) return false;
    const next = recipeInput(reply, turn.catalog, recipe, pending.field, pending.index);
    if (!next) {
      if (!/^(?:\d|[−-]\s*\d)/u.test(reply.trim())) return false;
      turn.out.push(text('Non ho modificato la ricetta.', proposal.summary));
      return true;
    }
    const updated = recipeFrom(next);
    const reviewed = reviewRecipe(updated, turn.catalog);
    if (reviewed.type === 'blocked') {
      turn.out.push(text(reviewed.reason, 'La bozza precedente resta invariata.'));
    } else if (pending.field === 'amend' && reviewed.type === 'write') {
      await propose(turn, reviewed.draft, reviewed.frame, reviewed.notes, proposal.source_event_id, proposal);
    } else if (await takeQuestion()) {
      await reviewRecipes(turn, [updated, ...rest], proposal.source_event_id);
    }
    return true;
  }

  if (pending.field === 'sheet') {
    const source = proposal.source_event_id ? await repo.getEvent(proposal.source_event_id) : null;
    const transcript = source?.transcript as unknown as StoredTranscript | null | undefined;
    if (!source || !transcript || typeof transcript.text !== 'string') return false;
    // Una richiesta completa per conto suo («quanto burro ho?», «ho sfornato 24 cornetti») non è la
    // risposta sul foglio: si serve da sola e la domanda resta aperta.
    const alone = interpret(reply, ictx);
    if (alone.some((o) => o.type === 'write' || o.type === 'forbidden')) return false;
    const sheet = transcript.text.split(/\r?\n/u).map((l) => l.trim()).filter(Boolean).join(', ');
    const together = interpret(`${reply.replace(/[.!?:]+$/u, '')}: ${sheet}`, ictx);
    if (alone.some((o) => o.type === 'read') && !together.some((o) => o.type === 'write' || o.type === 'ask' || o.type === 'choice')) return false;
    if (!(await takeQuestion())) return true;
    await onMedia(turn, reply, transcript, source.id);
    return true;
  }

  if (pending.field === 'cut') {
    // La lettura segnalava un taglio: decide il titolare. È una scelta su COME leggere, non una scrittura:
    // ciò che ne nasce passa comunque dal riepilogo e dal pulsante di conferma.
    const said = fold(reply).replace(/[^\p{L}\d ]+/gu, ' ').trim();
    const options = pending.options ?? [];
    const typed = /\b(?:rimand\w*|rifaccio|rifar\w*|nuova foto|altra foto)\b/u.test(said) ? 'resend'
      : /\b(?:usa|usala|usalo|usali|leggi|leggila|tienila|tieni)\b/u.test(said) && said.split(' ').length <= 6 ? 'use' : null;
    const picked = options.find((o) => o.value === reply.trim() || fold(o.label) === fold(reply.trim())) ?? options.find((o) => o.value === typed);
    if (!picked) return false;
    const source = proposal.source_event_id ? await repo.getEvent(proposal.source_event_id) : null;
    const transcript = source?.transcript as unknown as StoredTranscript | null | undefined;
    if (!(await takeQuestion())) return true;
    if (picked.value !== 'use' || !source || !transcript || typeof transcript.text !== 'string') {
      turn.out.push(text('Va bene, aspetto la nuova foto: inquadra tutto il foglio, senza altro attorno.'));
      return true;
    }
    await onMedia(turn, pending.caption ?? null, transcript, source.id, true);
    return true;
  }

  if (pending.field === 'amend') {
    if (stored.draft?.actionId === PRACTICE && stored.ddt) return amendOpenPractice(turn, [proposal], reply);
    if (stored.frame) {
      const amended = amendFrame(amendBase(stored)!, reply, ictx);
      if (!amended || (amended.type !== 'write' && amended.type !== 'ask')) return false;
      if (amended.type === 'write') await propose(turn, amended.draft, amended.frame, amended.notes, proposal.source_event_id, proposal);
      else {
        if (!(await takeQuestion())) return true;
        await askFrame(turn, amended, proposal.source_event_id);
      }
      return true;
    }
    if (!stored.draft) return false;
    if (stored.draft.actionId === 'documents.archive_source' && /^(?:la )?riga\b/iu.test(reply.trim())) {
      const match = /^(?:la )?riga\s*(\d{1,3})(?:\s*[:,]\s*|\s+)(.+)$/iu.exec(reply.trim());
      if (!match) return false;
      const index = Number(match[1]) - 1;
      const draft = structuredClone(stored.draft);
      const lines = draft.payload.lines as DocumentDraftLine[];
      const line = lines[index];
      if (!line) return false;
      const updated = documentAnswer(line, index, reply, !!line.conversion?.remember);
      if (!updated) return false;
      lines[index] = updated;
      await propose(turn, draft, null, stored.notes, proposal.source_event_id, proposal);
      return true;
    }
    const base: StoredPending = { field: 'payload.supplier', draft: stored.draft };
    const patched = answerPayload(base, reply, turn) ?? answerPayload({ ...base, field: 'payload.date' }, reply, turn);
    if (!patched) return false;
    await propose(turn, { actionId: stored.draft.actionId, payload: patched }, null, stored.notes, proposal.source_event_id, proposal);
    return true;
  }

  if (pending.field === 'conflict') {
    // Foglio e didascalia dicevano numeri diversi: vale quello scelto, niente medie né preferenze.
    const said = reply.trim();
    const picked = pending.options?.find((o) => o.value === said || fold(o.label) === fold(said) || o.label.startsWith(`${said} `));
    if (!picked?.value) return false;
    if (!(await takeQuestion())) return true;
    const outcomes = interpret(picked.value, ictx);
    for (const o of outcomes) if ('notes' in o) o.notes.push(`Uso ${picked.label}.`);
    await presentAll(turn, outcomes, proposal.source_event_id);
    return true;
  }

  if (pending.field.startsWith('payload.')) {
    // «Il fornitore è Molino Verdi», «è Molino Verdi»: conta il nome, non la frase intorno (dal vivo, 10/12).
    if (pending.field === 'payload.supplier' || pending.field === 'payload.practice_supplier') {
      const named = reply.replace(/^\s*(?:(?:il|lo|un)\s+)?(?:fornitore\s+)?(?:è|e'|é|e’)\s+/iu, '');
      reply = (named !== reply ? named : reply.replace(/^\s*il\s+fornitore\s*:\s*/iu, '')).trim() || reply;
    }
    // Pratica del DDT: un comando nuovo scritto mentre la domanda sul fornitore è aperta non è un nome da cercare.
    if (pending.field === 'payload.practice_supplier' && !(pending.options ?? []).some((o) => o.value === reply.trim())
      && ordinalOf(reply) === null && matchSuppliers(reply, turn.catalog.suppliers).exact.length === 0
      && interpret(reply, ictx).some((o) => o.type !== 'unknown')) return false;
    const patched = pending.draft ? answerPayload(pending, reply, turn) : null;
    if (!patched) {
      if (pending.field === 'payload.supplier' || pending.field === 'payload.practice_supplier') {
        // La risposta è un comando nuovo? Allora non è una risposta a questa domanda.
        if (interpret(reply, ictx).some((o) => o.type !== 'unknown')) return false;
        const names = turn.catalog.suppliers.map((s) => s.name);
        turn.out.push(text(
          `«${reply.trim().slice(0, 80)}» non è tra i tuoi fornitori. ${FORBIDDEN_REPLY.suppliers}`,
          names.length > 0 ? `Quelli presenti: ${names.slice(0, 12).join(', ')}${names.length > 12 ? '…' : ''}. Il documento resta in attesa.` : 'In anagrafica non ci sono fornitori: aggiungili dall\'app.',
        ));
        return true;
      }
      return false;
    }
    if (!(await takeQuestion())) return true;
    await propose(turn, { actionId: pending.draft!.actionId, payload: patched }, stored.frame, stored.notes, proposal.source_event_id, null);
    return true;
  }

  if (!pending.frame) return false;
  const info: Pending = { field: pending.field, frame: pending.frame, index: pending.index, options: pending.options as Pending['options'] };
  const built = operationalAnswer(info, reply, ictx) ?? answerPending(info, reply, ictx);
  if (!built || built.type === 'unknown' || built.type === 'ignored' || built.type === 'forbidden') return false;
  if (!(await takeQuestion())) return true;
  // Le domande rimaste dallo stesso messaggio: se la risposta apre un'altra domanda la seguono, altrimenti parte la prossima.
  if (pending.queue?.length) turn.carry = pending.queue;
  await present(turn, built, proposal.source_event_id);
  if (turn.carry?.length) {
    const [next, ...rest] = turn.carry;
    turn.carry = rest;
    await askFrame(turn, next, proposal.source_event_id);
  }
  turn.carry = undefined;
  return true;
}

async function presentBuilt(turn: Turn, built: Built, sourceEventId: string | null): Promise<void> {
  if (built.type === 'write' && scenarioFrame(built.frame)) await showScenario(turn, built.frame, built.draft, 'simulate');
  else if (built.type === 'ask') await askFrame(turn, built, sourceEventId);
  else await propose(turn, built.draft, built.frame, built.notes, sourceEventId, null);
}

// ── Pulsanti ─────────────────────────────────────────────────────────────────
function statusReply(turn: Turn, proposal: repo.ProposalRow | null): OutMessage {
  if (!proposal) return text('Questo pulsante non è più valido.');
  switch (proposal.status) {
    case 'applied': return receiptMessage(proposal.id, proposal.revision, proposal.receipt ?? { lines: [] }, turn.link.channel,
      proposal.receipt?.ddt && turn.link.channel !== 'whatsapp' ? 'Già fatto, non lo ripeto.' : 'Già fatto, non lo ripeto. La ricevuta era:');
    case 'applying':
      if ((proposal.payload as unknown as StoredPayload)?.manualReview) return text(UNCERTAIN);
      return text(turn.now.getTime() - new Date(proposal.created_at).getTime() > PROPOSAL_TTL_MS + 180_000
        ? STALE_APPLYING
        : BUSY_APPLYING);
    case 'failed':
      if (uncertainOutcome(proposal.error)) return text(UNCERTAIN);
      return text(`Questa operazione non è andata a buon fine${proposal.error ? `: ${proposal.error}` : ''}. Se vuoi riprovare, riscrivimi la richiesta.`);
    case 'cancelled': return text('Questa proposta era stata annullata: non faccio nulla.');
    case 'expired': return text('Questa proposta è scaduta: riscrivimi la richiesta.');
    case 'revoked': return text('Il collegamento WhatsApp è stato revocato: questa proposta non vale più.');
    default: return text('Pulsante superato: usa quelli dell\'ultimo messaggio.');
  }
}

const isDdtView = (verb: string) => verb === 'items' || verb === 'prices' || verb === 'overview';

/** Solo lettura della revisione vista in questa chat. Una conferma già conclusa mostra solo la ricevuta. */
function viewDdt(turn: Turn, p: repo.ProposalRow, request: NonNullable<ReturnType<typeof parseButtonId>>): OutMessage {
  const channel = turn.link.channel;
  if (channel === 'whatsapp' || p.kind !== 'write' || p.action_id !== PRACTICE
    || !ACTIONS.get(PRACTICE)?.roles.some(role => role === turn.role)) return text('Questo pulsante non è valido.');
  if (p.revision !== request.revision || p.pending) return text('Il DDT è cambiato. Usa i pulsanti del riepilogo più recente.');
  const stored = p.payload as unknown as StoredPayload;
  const { verb, index } = request;
  if (p.status === 'applied' && p.receipt?.ddt) {
    if (verb === 'overview') return receiptMessage(p.id, p.revision, p.receipt, channel);
    const card = p.receipt.ddt;
    // Anche i prezzi senza sconto fanno parte della proposta vista prima della conferma.
    const prices = stored.ddt?.prices.length ? [...stored.ddt.prices, ...(card.priceNotice ? [card.priceNotice] : [])] : card.prices;
    return ddtPage(p.id, p.revision, { ...card, prices }, verb === 'prices' ? 'prices' : 'items', index!);
  }
  if (p.status !== 'open') return statusReply(turn, p);
  if (new Date(p.expires_at).getTime() <= turn.now.getTime()) return statusReply(turn, { ...p, status: 'expired' });
  if (legacyInterpretation(p) || stored.draft?.actionId !== PRACTICE || !stored.ddt || !stored.title || !stored.lines || !stored.confirmLabel) {
    return text('Riapri il DDT per vedere il riepilogo aggiornato.');
  }
  if (verb === 'items' || verb === 'prices') return ddtPage(p.id, p.revision, stored.ddt, verb, index!);
  return proposalMessage({
    proposalId: p.id, revision: p.revision, channel, actionId: PRACTICE, hasSource: !!p.source_event_id,
    title: stored.title, lines: stored.lines, notes: stored.notes, confirmLabel: stored.confirmLabel,
    ddt: stored.ddt, canFix: stored.frame?.kind !== 'direct',
  });
}

async function onButton(turn: Turn, rawId: string): Promise<void> {
  notePath('button');
  const parsed = parseButtonId(rawId);
  if (!parsed) { turn.out.push(text('Questo pulsante non è valido.')); return; }
  const proposal = await repo.getProposal(parsed.proposalId);
  // La proposta deve appartenere a QUESTO collegamento, utente e organizzazione.
  if (!proposal || proposal.link_id !== turn.link.id || proposal.user_id !== turn.link.user_id || proposal.organization_id !== turn.link.organization_id) {
    turn.out.push(text('Questo pulsante non è valido.'));
    return;
  }
  if (isDdtView(parsed.verb)) {
    turn.out.push(viewDdt(turn, proposal, parsed));
    return;
  }
  if (proposal.status !== 'open' || proposal.revision !== parsed.revision) {
    // Il recupero di inizio turno può averla già chiusa: si risponde con lo stato di ADESSO.
    const current = proposal.status === 'applying' ? (await repo.getProposal(proposal.id)) ?? proposal : proposal;
    const now = current.payload as unknown as StoredPayload;
    if (current.status === 'open' && !current.pending && now.sim && now.origin === 'site') {
      // Cambiata nell'app: il pulsante vecchio non conferma nulla; si mostra la versione di adesso.
      turn.out.push(text('Questa simulazione è stata cambiata nell\'app: il pulsante di prima non vale più. Ecco la versione di adesso:'));
      turn.out.push(simulationMessage({
        proposalId: current.id, revision: current.revision, title: now.title ?? current.summary, lines: now.lines ?? [], notes: now.notes ?? [],
        confirmLabel: now.confirmLabel ?? 'Salva piano', verdict: now.sim.verdict, fit: now.sim.fitLabel,
      }));
      return;
    }
    turn.out.push(statusReply(turn, current.status === 'open' ? { ...current, status: 'superseded' } : current));
    return;
  }
  if (new Date(proposal.expires_at).getTime() <= turn.now.getTime()) {
    await repo.transitionProposal(proposal.id, { status: 'open', revision: proposal.revision }, { status: 'expired' });
    turn.out.push(statusReply(turn, { ...proposal, status: 'expired' }));
    return;
  }
  const pending = proposal.pending as StoredPending | null;
  const stored = proposal.payload as unknown as StoredPayload;

  if (legacyInterpretation(proposal) && parsed.verb !== 'cancel') {
    await repo.transitionProposal(proposal.id, { status: 'open', revision: proposal.revision }, { status: 'superseded' });
    turn.out.push(text(REENTER));
    return;
  }
  switch (parsed.verb) {
    case 'summary': {
      if (proposal.kind !== 'write' || stored.draft?.actionId !== 'documents.archive_source'
          || (pending && pending.field !== 'amend') || !stored.title || !stored.lines || !stored.confirmLabel) {
        turn.out.push(text('Usa il riepilogo più recente del documento.')); return;
      }
      if (pending) {
        // «Correggi» ha invalidato i vecchi pulsanti. Riprepara la bozza senza applicarla.
        await propose(turn, stored.draft, stored.frame, stored.notes, proposal.source_event_id, proposal);
      } else {
        // Sfogliare i prodotti non cambia né la revisione né la preferenza sui formati.
        turn.out.push(proposalMessage({
          proposalId: proposal.id, revision: proposal.revision, title: stored.title, lines: stored.lines,
          notes: stored.notes, confirmLabel: stored.confirmLabel, canFix: stored.frame?.kind !== 'direct',
          channel: turn.deps.channel ?? 'whatsapp', actionId: stored.draft.actionId, hasSource: !!proposal.source_event_id,
        }));
      }
      return;
    }
    case 'rows':
    case 'remember': {
      if (proposal.kind !== 'write' || pending || stored.draft?.actionId !== 'documents.archive_source') {
        turn.out.push(text('Usa il riepilogo più recente del documento.')); return;
      }
      const draft = structuredClone(stored.draft);
      const lines = draft.payload.lines as DocumentDraftLine[];
      const eligible = lines.filter(l => l.code && !l.uncertain && l.conversion?.perPack);
      const remember = eligible.some(l => l.conversion!.remember);
      if (parsed.verb === 'remember') {
        if (!eligible.length) return;
        for (const l of eligible) l.conversion!.remember = !remember;
        draft.payload.packageMode = remember ? 'once' : 'remember';
        await propose(turn, draft, null, stored.notes, proposal.source_event_id, proposal);
        return;
      }
      const page = parsed.index ?? 0;
      const pages = Math.ceil(lines.length / 6);
      if (page >= pages) { turn.out.push(text('Questa pagina non esiste.')); return; }
      const id = (verb: string) => buttonId(proposal.id, proposal.revision, verb);
      turn.out.push({
        type: 'buttons',
        body: [`Prodotti · pagina ${page + 1} di ${pages}`, ...documentPage(lines, page),
          'Il documento è ancora in bozza. Dal riepilogo puoi confermare o annullare.'].join('\n'),
        buttons: [
          ...(page + 1 < pages ? [{ id: id('rows:' + (page + 1)), title: 'Altri prodotti' }] : []),
          { id: id('fix'), title: 'Correggi' },
          ...(eligible.length ? [{ id: id('remember'), title: remember ? 'Solo questa volta' : 'Ricorda formati' }] : []),
          { id: id('summary'), title: 'Torna al riepilogo' },
        ],
      });
      return;
    }
    case 'resume': {
      if (isFormatChoice(proposal) && pending?.options) {
        turn.out.push(optionsMessage(proposal.id, proposal.revision, 'choice', proposal.summary, pending.options.map(o => o.label)));
        return;
      }
      if (!pending || (proposal.kind !== 'question' && pending.field !== 'amend')) {
        turn.out.push(text('La richiesta non è più in attesa di una risposta.')); return;
      }
      turn.out.push(pending.options?.length
        ? optionsMessage(proposal.id, proposal.revision, 'answer', proposal.summary, pending.options.map(o => o.label))
        : text(proposal.summary));
      return;
    }
    case 'cancel':
      await repo.transitionProposal(proposal.id, { status: 'open', revision: proposal.revision }, { status: 'cancelled' });
      turn.out.push(text('Va bene, non faccio nulla.'));
      return;
    case 'swap': {
      const frame = stored.frame;
      if (proposal.kind !== 'write' || pending || proposal.action_id !== 'production.plan_set' || !stored.draft ||
          frame?.kind !== 'plan' || !frame.stockCount) { turn.out.push(text('Questo pulsante non è valido.')); return; }
      await propose(turn, stored.draft, { ...frame, items: [] }, [], proposal.source_event_id, proposal);
      return;
    }
    case 'fix': {
      if (proposal.kind !== 'write' || proposal.action_id === 'recipes.set_yield' || stored.frame?.kind === 'direct') { turn.out.push(text('Questo pulsante non è valido.')); return; }
      // Nuova revisione: i pulsanti del riepilogo precedente smettono di valere.
      const options: StoredOption[] = (stored.sim?.fixOptions ?? []).map((o) => ({ label: o.label, value: o.value }));
      const edit = stored.ddt && stored.draft?.actionId === PRACTICE && turn.link.channel !== 'whatsapp'
        ? [stored.ddt.overview[0], 'Scrivi la riga e la quantità corretta, per esempio «riga 3, 8 kg». Ti mostro il nuovo riepilogo prima di registrare il carico.'].join('\n')
        : null;
      const bumped = await repo.transitionProposal(proposal.id, { status: 'open', revision: proposal.revision }, {
        ...(edit ? { summary: edit } : {}),
        revision: proposal.revision + 1, pending: { field: 'amend', ...(options.length > 0 ? { options } : {}) } satisfies StoredPending,
      });
      if (!bumped) { turn.out.push(statusReply(turn, await repo.getProposal(proposal.id))); return; }
      if (stored.frame?.kind === 'plan' && stored.frame.stockCount) {
        const example = stored.frame.items[0]?.recipeId;
        const name = turn.catalog.recipes.find(recipe => recipe.id === example)?.name;
        turn.out.push(text(`Indica il prodotto e la nuova quantità${name ? `, ad esempio «2 dosi di ${name}»` : ''}. Tengo le altre righe e ricontrollo le scorte.`));
        return;
      }
      if (stored.sim) {
        turn.out.push(options.length > 0
          ? optionsMessage(proposal.id, bumped.revision, 'answer', stored.sim.fixPrompt, options.map((o) => o.label))
          : text(stored.sim.fixPrompt));
        return;
      }
      if (stored.frame?.kind === 'commercial') {
        turn.out.push(text(stored.frame.items.length > 1
          ? 'Puoi correggere cliente, ritiro o acconto richiesto. Per cambiare i prezzi riscrivi il preventivo con tutte le righe.'
          : 'Scrivi la correzione, ad esempio «totale 60 euro», «venerdì alle 16» o «a nome Maria». Ti mostro il nuovo riepilogo.'));
        return;
      }
      if (stored.frame?.kind === 'recipe') {
        turn.out.push(text('Scrivi la modifica, per esempio «nome: Frolla al cacao», «12 porzioni» o «200 g burro». Per una nuova riga scrivi «aggiungi 50 g cacao».'));
        return;
      }
      if (stored.frame?.kind === 'preparation') {
        turn.out.push(text('Scrivi la correzione, ad esempio «3 dosi» oppure «7,5 kg». Tengo il resto e ti mostro il nuovo riepilogo.'));
        return;
      }
      if (edit) {
        turn.out.push(text(edit));
        return;
      }
      if (stored.draft?.actionId === 'documents.archive_source') {
        turn.out.push({
          type: 'buttons',
          body: 'Indica la riga e il totale, ad esempio «riga 3, 8 kg». Puoi anche correggere la data o scegliere un fornitore già presente.',
          buttons: [{ id: buttonId(proposal.id, bumped.revision, 'summary'), title: 'Torna al riepilogo' }],
        });
        return;
      }
      if (stored.draft?.payload.invoiceId && isReceivingAction(stored.draft.actionId)) {
        turn.out.push(text('Dimmi cosa cambiare, una riga alla volta. Ad esempio «la riga 2 è Farina 00» oppure «la riga 2 è un prodotto nuovo». La fattura salvata conserva i dati originali.'));
        return;
      }
      turn.out.push(text(stored.frame
        ? 'Dimmi solo cosa cambiare, ad esempio «le brioche sono 60» oppure «venerdì». Il resto lo tengo com\'è.'
        : isReceivingAction(stored.draft?.actionId)
          ? 'Dimmi cosa cambiare, una riga alla volta: «riga 3: 8 kg», «del burro ne sono arrivati 8 kg», «il lievito non è arrivato», «la riga 2 è Farina 00», «la riga 2 è un prodotto nuovo». Oppure il fornitore (uno già presente) o la data. Il resto lo tengo com\'è.'
          : 'Dimmi cosa cambiare: il fornitore (uno già presente) o la data del documento. Per le righe rimandami la foto.'));
      return;
    }
    case 'choice': {
      const option = proposal.kind === 'choice' ? pending?.options?.[parsed.index ?? -1] : undefined;
      if (!option) { turn.out.push(text('Questo pulsante non è valido.')); return; }
      turn.practiceTap = option.draft?.actionId === PRACTICE_OPEN;
      await takeChoice(turn, proposal, option);
      return;
    }
    case 'answer': {
      const amending = proposal.kind === 'write' && pending?.field === 'amend';
      const option = proposal.kind === 'question' || amending ? pending?.options?.[parsed.index ?? -1] : undefined;
      // Solo il pulsante conferma la conservazione del DDT, mai un nome digitato.
      if (option?.value === 'practice:hold' && pending?.field === 'payload.supplier'
          && pending.draft?.actionId === 'documents.archive_source' && pending.draft.payload.mode === 'archive'
          && pending.draft.payload.documentType === 'delivery_note') {
        const source = await sourceOf(turn, proposal.source_event_id);
        if (!source) { turn.out.push(text('Non trovo più il documento originale. Rimandami il DDT.')); return; }
        // La lettura salvata contiene lotti e scadenze. Anche se l'anagrafica è cambiata,
        // resta una pratica senza fornitore finché l'utente non ne sceglie uno.
        const reading = readDocument(source.text, source.issues, turn.catalog);
        if (reading.documentType !== 'delivery_note' || !reading.lines.length) {
          turn.out.push(text('Non riesco a ricostruire le righe del DDT. Controlla il documento dal sito.'));
          return;
        }
        const payload = practiceOpenPayload({ ...reading, supplierId: null, lines: reading.lines.map(l => ({ ...l, doubt: l.doubt ?? null })) });
        turn.practiceTap = true;
        await takeChoice(turn, proposal, { label: option.label, draft: { actionId: PRACTICE_OPEN, payload } });
        return;
      }
      if (!option || !(await answer(turn, proposal, option.value ?? option.label, true))) turn.out.push(text('Questo pulsante non è valido.'));
      return;
    }
    case 'fit': {
      // «Usa 2 crostate»: la stessa correzione di «Modifica quantità» → «2 crostate», con un tocco. Ricalcola con i
      // dati di adesso e mostra la nuova versione (revisione nuova); il salvataggio resta il suo tocco.
      const option = stored.sim?.fixOptions?.[0];
      const base = amendBase(stored);
      if (proposal.kind !== 'write' || pending || !stored.sim?.fitLabel || !option || !base) { turn.out.push(text('Questo pulsante non è valido.')); return; }
      const amended = amendFrame(base, option.value ?? option.label, { today: turn.today, catalog: turn.catalog });
      if (!amended || amended.type !== 'write') { turn.out.push(text('Questo pulsante non è valido.')); return; }
      await propose(turn, amended.draft, amended.frame, amended.notes, proposal.source_event_id, proposal);
      return;
    }
    case 'calc':
      if (proposal.kind !== 'write' || pending || !stored.sim) { turn.out.push(text('Questo pulsante non è valido.')); return; }
      // Il conto è già nella proposta: nessuna seconda lettura, nessuna nuova revisione.
      turn.out.push(calcMessage(proposal.id, proposal.revision, stored.sim.calc, stored.confirmLabel ?? 'Salva piano'));
      return;
    case 'open': {
      if (proposal.kind !== 'write' || !stored.sim) { turn.out.push(text('Questo pulsante non è valido.')); return; }
      const link = siteLink(`/production/simula?proposta=${proposal.id}`);
      turn.out.push(text(
        link ? `Apri la simulazione nell'app, con le stesse quantità: ${link}` : 'Apri l\'app: Produzione › Verifica cosa manca, con le stesse quantità.',
        'Se cambi una quantità lì, i pulsanti di questa chat non valgono più: conta l\'ultima versione.',
      ));
      return;
    }
    case 'confirm':
      if (proposal.kind !== 'write' || pending) { turn.out.push(text('Questo pulsante non è valido.')); return; }
      await confirm(turn, proposal);
  }
}

async function confirm(turn: Turn, proposal: repo.ProposalRow): Promise<void> {
  const settled = await settleProposal(proposal, turn.role, (requestKey, sourceEventId) => contextFor(turn, requestKey, sourceEventId));
  switch (settled.outcome) {
    case 'taken': turn.out.push(statusReply(turn, settled.current)); return;
    case 'applied':
      turn.out.push(receiptMessage(proposal.id, proposal.revision, settled.receipt, turn.link.channel));
      if (proposal.action_id === 'recipes.set_yield') {
        const frame = (proposal.payload as unknown as StoredPayload).frame;
        if (frame?.kind === 'plan') {
          try {
            turn.catalog = await loadCatalog();
            if (frame.items.every(item => turn.catalog.recipes.some(r => r.id === item.recipeId))) {
              await presentBuilt(turn, buildFrame(frame, turn.catalog, []), null);
              return;
            }
          } catch (error) {
            logTechnical('riepilogo', proposal.action_id, error);
          }
          turn.out.push(text('Resa salvata. Il piano è ancora da preparare. Scrivimi di nuovo i prodotti e le quantità.'));
        }
        return;
      }
      // Il seguito dichiarato dall'azione: una consultazione con i suoi pulsanti, oppure (pratica del DDT, 100)
      // il passo successivo della stessa pratica, riletto dal gestionale: un'altra anteprima, un'altra conferma.
      if (settled.receipt.next && ACTIONS.get(settled.receipt.next.actionId)?.kind === 'read') {
        const next = { type: 'read' as const, draft: settled.receipt.next };
        if (next.draft.actionId === 'production.allergens') await presentAll(turn, [next], proposal.source_event_id);
        else await present(turn, next, next.draft.actionId === 'documents.invoice_steps' ? null : proposal.source_event_id);
      } else if (settled.receipt.next && proposal.action_id === PREPARE_SHARED) {
        const original = proposal.payload as unknown as StoredPayload;
        await propose(turn, settled.receipt.next, original.frame, original.notes ?? [], proposal.source_event_id, null);
      } else if (settled.receipt.next?.actionId === PRACTICE || settled.receipt.next?.actionId === PLAN_ORDER) {
        await propose(turn, settled.receipt.next, null, [], proposal.source_event_id, null);
      }
      return;
    case 'changed': {
      // Qualcosa è cambiato dopo il riepilogo: il vecchio non si applica.
      const { claimed, stored, prepared } = settled;
      const preface = 'Dopo il mio riepilogo qualcosa è cambiato nel gestionale: non ho applicato la versione vecchia.';
      await showPrepared(turn, stored.draft!, stored.frame, stored.notes ?? [], claimed.source_event_id, claimed, claimed.request_key, prepared,
        prepared.result.kind === 'ready' ? `${preface} Questa è quella aggiornata:` : preface);
      return;
    }
    default: turn.out.push(text(settled.message));
  }
}

/** Conferme rimaste a metà (risposta persa, processo interrotto): l'esito si verifica al primo passaggio utile. */
async function recoverInterrupted(turn: Turn): Promise<void> {
  const stuck = (await repo.listApplyingProposals(turn.link.id)).filter((p) => isInterrupted(p, turn.now, turn.deps.interruptedAfterMs));
  for (const proposal of stuck) {
    const recovered = await recoverProposal(proposal, turn.role, (requestKey, sourceEventId) => contextFor(turn, requestKey, sourceEventId));
    if (recovered.outcome === 'applied') turn.out.push(receiptMessage(proposal.id, proposal.revision, recovered.receipt, turn.link.channel, 'Ho verificato un\'operazione rimasta senza risposta: è registrata, una volta sola.'));
    else if (recovered.outcome === 'failed') turn.out.push(text(recovered.message));
    else if (recovered.outcome === 'uncertain') {
      turn.out.push(text('Un\'operazione di prima risulta avviata ma non ho la conferma dell\'esito. Controlla nel sito prima di riprovare: non la ripeto da solo.', `Era: ${proposal.summary.split('\n')[0]}`));
    }
  }
}

// ── Foto e PDF ───────────────────────────────────────────────────────────────
// La richiesta esplicita apre una domanda locale anche senza nome o distinta.
// Il campo atteso ha precedenza su una lettura generica di «250 g burro».
// Ogni riepilogo è una proposta autonoma. Una sola domanda alla volta:
// le schede in attesa viaggiano nella stessa revisione della domanda attiva.
async function reviewRecipes(turn: Turn, recipes: RecipeDraft[], source: string | null, showDrafts = false) {
  const waiting: RecipeDraft[] = [];
  let question: QueuedAsk | undefined;
  const names = recipes.map(r => fold(r.name));
  for (const [i, recipe] of recipes.entries()) {
    if (names[i] && names.indexOf(names[i]) !== names.lastIndexOf(names[i])) {
      if (names.indexOf(names[i]) === i) turn.out.push(text('«' + recipe.name + '» compare più volte. Rimandami le schede con nomi distinti.'));
      continue;
    }
    const step = reviewRecipe(recipe, turn.catalog);
    if (step.type === 'blocked') turn.out.push(text(step.reason));
    else if (step.type === 'write') await present(turn, step, source);
    else {
      if (showDrafts) turn.out.push(text(recipeOutline(recipe, i + 1)));
      waiting.push(recipeFrom(step));
      question ??= step;
    }
  }
  if (question) {
    question.pending.frame = { kind: 'recipe', recipes: waiting };
    await present(turn, question, source);
  }
}

function pendingRecipes(row: repo.ProposalRow): RecipeDraft[] {
  const frame = (row.payload as unknown as StoredPayload).frame;
  return row.action_id === 'recipes.import' && frame?.kind === 'recipe' ? frame.recipes : [];
}

async function startRecipeReview(turn: Turn, recipes: RecipeDraft[], explicit: boolean, open: repo.ProposalRow[]) {
  if (!ACTIONS.get('recipes.import')?.roles.some(role => role === turn.role)) {
    turn.out.push(text('Il tuo profilo è in sola lettura. Per registrare ricette chiedi al titolare di abilitarti.'));
    return;
  }
  if (recipes.length > 10) {
    turn.out.push(text('Ho letto ' + recipes.length + ' ricette. Mandamene fino a dieci per volta per poterle controllare separatamente.'));
    return;
  }
  const pending = open.find(p => p.kind === 'question' && p.action_id === 'recipes.import');
  const held = new Set(open.flatMap(pendingRecipes).map(r => fold(r.name)).filter(Boolean));
  const duplicate = recipes.find(r => held.has(fold(r.name)));
  if (duplicate) {
    turn.out.push(text('Hai già una bozza per «' + duplicate.name + '». Controllala prima di inviare di nuovo le ricette.'));
    if (pending) await onButton(turn, buttonId(pending.id, pending.revision, 'resume'));
    return;
  }
  if (pending) {
    const current = pendingRecipes(pending)[0];
    if (current?.name || current?.ingredients.length) {
      turn.out.push(text('Completa la domanda aperta o scrivi «Annulla ricetta» prima di inviare altre ricette.'));
      await onButton(turn, buttonId(pending.id, pending.revision, 'resume'));
      return;
    }
    if (!await repo.transitionProposal(pending.id, { status: 'open', revision: pending.revision }, { status: 'superseded' })) {
      turn.out.push(text('La domanda è già cambiata. Controlla l’ultimo messaggio.'));
      return;
    }
    explicit = true;
  }
  if (explicit) return reviewRecipes(turn, recipes, null, true);
  recipes.forEach((recipe, i) => turn.out.push(text(recipeOutline(recipe, i + 1))));
  await present(turn, importQuestion(recipes), null);
}

// Rivalutare un testo non significa rigiocare un comando. Nessuna chiamata a
// routeText, al modello o a una scrittura, neanche se il turno precedente era operativo.
async function clarifyTelegram(turn: Turn, body: string, signal: 'repair' | 'recipes', open: repo.ProposalRow[]) {
  let messages: string[] = [];
  try {
    const since = new Date(turn.now.getTime() - TOPIC_TTL_MS).toISOString();
    messages = previousRequests(await repo.recentEvents(turn.event, turn.link.id, since, 6), {
      linkId: turn.link.id, userId: turn.link.user_id, orgId: turn.link.organization_id, now: turn.now,
    });
  } catch (error) {
    logTechnical('lettura', 'telegram.correction', error);
  }
  const prior = messages[0];
  const blocks = prior && parseRecipeBlocks(prior);
  if (blocks && blocks.problem) { turn.out.push(text(blocks.problem)); return; }
  const drafts = blocks ? blocks.recipes : [];
  const matches = (r: RecipeDraft) => drafts.some(d => fold(d.name) === fold(r.name));
  const topic = !prior && await previousTopic(turn);
  if (drafts.length && messages.slice(1).some(msg => parseRecipeBlocks(msg)?.recipes.length)) {
    turn.out.push(text('Ho trovato ricette in più messaggi. Quali vuoi usare? Se vuoi sostituire la bozza, scrivi «Annulla ricetta» e rimandami le schede insieme.'));
    return;
  }
  const active = prior && open.find(p => p.kind === 'question' && p.action_id === 'recipes.import' &&
    (drafts.length ? pendingRecipes(p).some(matches) : recipeRequest(prior) !== null));
  if (active) {
    if (active.pending?.field === 'recipe_intent' && !isDeepStrictEqual(drafts, pendingRecipes(active))) {
      turn.out.push(text('La bozza aperta e il messaggio precedente sono diversi. Quali dosi vuoi usare? Per ricominciare scrivi «Annulla ricetta».'));
    } else if (signal === 'recipes' && active.pending?.field === 'recipe_intent') {
      await answer(turn, active, 'sì');
    } else if (active.pending?.field === 'recipe_intent') {
      const names = drafts.map(r => r.name || 'senza titolo');
      const reread = /\b(?:rilegg\w*|riguarda|leggi)\b/iu.test(body);
      if (reread) drafts.forEach((r, i) => turn.out.push(text(recipeOutline(r, i + 1))));
      const summary = reread ? 'Ho separato le dosi di ' : 'Ho riletto le dosi per ';
      const question = summary + joinItaliano(names) + '. Vuoi registrare ' +
        (names.length === 1 ? 'questa ricetta' : 'queste ' + names.length + ' ricette') +
        (reread ? ' con queste dosi? Per correggere le dosi scegli «Non importare» e rimandami le schede.' :
          /\bcontinui\b/iu.test(body) ? '? Se volevi fare altro, dimmi quale risultato ti serve.' :
          ' o ti serve un calcolo sulle quantità?') + ' Ogni ricetta richiede una conferma.';
      turn.out.push(optionsMessage(active.id, active.revision, 'answer', question, ['Prepara anteprime', 'Non importare']));
    } else {
      turn.out.push(text('Riprendiamo dalla ricetta. Non ho salvato nulla con questo messaggio.'));
      await onButton(turn, buttonId(active.id, active.revision, 'resume'));
    }
    return;
  }
  if (drafts.length) {
    if (open.some(p => pendingRecipes(p).some(matches))) {
      turn.out.push(text('Le anteprime sono già pronte. Quale ricetta vuoi correggere? Tocca «Modifica» sotto la sua anteprima.'));
      return;
    }
    await startRecipeReview(turn, drafts, signal === 'recipes', open);
    return;
  }
  if (signal === 'recipes' || prior && recipeRequest(prior) !== null) {
    turn.out.push(text('Quali ricette vuoi registrare? Rimandami i nomi con gli ingredienti e le dosi.'));
    return;
  }
  if (prior || topic) {
    const topics = prior ? interpret(prior, { today: turn.today, catalog: turn.catalog, defaultDay: turn.hintDay }) : [];
    const kind = topic ? topic.actionId : topics.find(o => o.type === 'read' || o.type === 'write')?.draft.actionId;
    const words = fold(prior ?? '');
    if (kind?.startsWith('orders.') || /\bordin\w*\b/u.test(words)) {
      turn.out.push(text('Volevi consultare gli ordini o prepararne uno nuovo?')); return;
    }
    if (kind?.startsWith('recipes.') || kind?.startsWith('costs.recipe') || /\b(?:ricett[ae]|ingredienti)\b/u.test(words)) {
      turn.out.push(text('Volevi consultare una ricetta o registrarne una nuova?')); return;
    }
    if (kind?.startsWith('inventory.') || /\b(?:saldo|giacenza|scorte|quanto|quanta|contato|arrivato)\b/u.test(words)) {
      turn.out.push(text('Volevi sapere quanto hai in magazzino, indicare un conteggio o registrare un arrivo?')); return;
    }
  }
  turn.out.push(text('Quale richiesta devo riprendere? Rimandami il messaggio e dimmi cosa volevi ottenere.'));
}

async function telegramRecipeTurn(turn: Turn, body: string, open: repo.ProposalRow[]): Promise<boolean> {
  const signal = correctionSignal(body);
  if (signal) {
    await clarifyTelegram(turn, body, signal, open);
    return true;
  }
  const current = open.find(p => p.kind === 'question' || p.pending?.field === 'amend');
  const intent = current?.action_id === 'recipes.import' && current.pending?.field === 'recipe_intent';
  const bare = fold(body).replace(/[.!]+$/u, '').trim();
  if (operationalRefusal(body)) {
    if (current?.action_id !== 'recipes.import' && !/^non (?:registrare|ordinare|modificare la ricetta)$/u.test(bare)) return false;
    if (intent && /^non (?:registrare|importare|salvare)(?: (?:le|la|quest[ae]) ricett[ae])?$/u.test(bare)) {
      await repo.transitionProposal(current.id, { status: 'open', revision: current.revision }, { status: 'cancelled' });
    }
    turn.out.push(text('Non eseguo questa operazione.'));
    return true;
  }
  // «Sì» può chiedere le anteprime, mai confermare una scrittura.
  if (intent && current === open[0] && await answer(turn, current, body)) return true;
  const blocks = parseRecipeBlocks(body);
  if (!blocks) return false;
  if (!blocks.problem && !blocks.explicit && blocks.recipes.length === 1 && !blocks.recipes[0].name &&
      current?.action_id === 'recipes.import' && current.pending?.field === 'recipe_ingredients') return false;
  if (blocks.problem) turn.out.push(text(blocks.problem));
  else await startRecipeReview(turn, blocks.recipes, blocks.explicit, open);
  return true;
}

async function routeRecipe(turn: Turn, body: string, bare: string, open: repo.ProposalRow[]): Promise<boolean> {
  const active = open.find(p => p.kind === 'question' || (p.kind === 'write' && (p.pending as StoredPending | null)?.field === 'amend'));
  const current = active?.action_id === 'recipes.import' ? active : undefined;
  if (/^(?:annulla|riprendi) (?:la )?(?:nuova )?ricetta$/u.test(bare)) {
    const recipes = open.filter(p => p.action_id === 'recipes.import');
    const chosen = current ?? (recipes.length === 1 ? recipes[0] : null);
    if (!chosen) turn.out.push(text(recipes.length ? 'Hai più ricette aperte. Scegli la ricetta in «Da confermare».' : 'Non ci sono ricette in sospeso.'));
    else if (bare.startsWith('annulla')) await onButton(turn, buttonId(chosen.id, chosen.revision, 'cancel'));
    else if (chosen.pending) await onButton(turn, buttonId(chosen.id, chosen.revision, 'resume'));
    else turn.out.push(text(chosen.summary, 'Puoi confermare dal riepilogo originale.'));
    return true;
  }
  const input = recipeRequest(body);
  if (input !== null) {
    if (!input && current?.kind === 'question') turn.out.push(text(current.summary));
    else await onRecipes(turn, input, null, current?.kind === 'question' ? current : undefined);
    return true;
  }
  if (!current || newTopic(body) || looksLikeDocument(body)) return false;
  if (body.includes('\n') && current.kind === 'question' && looksLikeRecipe(body)) {
    await onRecipes(turn, body, null, current);
    return true;
  }
  return answer(turn, current, body);
}

async function onRecipes(turn: Turn, body: string, sourceEventId: string | null, current?: repo.ProposalRow): Promise<void> {
  const frame = (current?.payload as StoredPayload | undefined)?.frame;
  const previous = frame?.kind === 'recipe' ? frame.recipes[0] : undefined;
  const recipes = body.includes('\n') || sourceEventId ? recipeSheets(body, turn.catalog, previous) : [];
  if (!recipes.length) {
    const step = recipeInput(body, turn.catalog, previous, (current?.pending as StoredPending | null)?.field);
    if (!step) {
      turn.out.push(text(current?.summary ?? 'Scrivimi il nome della ricetta e gli ingredienti con le quantità o mandami una foto.'));
      return;
    }
    recipes.push(step);
  }
  if (current && !await repo.transitionProposal(current.id, { status: 'open', revision: current.revision }, { status: 'superseded' })) {
    turn.out.push(text('La domanda è già cambiata. Controlla l’ultimo messaggio.'));
    return;
  }
  const tail = frame?.kind === 'recipe' ? frame.recipes.slice(1) : [];
  await reviewRecipes(turn, [...recipes.map(recipeFrom), ...tail], sourceEventId, recipes.length > 1);
}

async function onMedia(turn: Turn, caption: string | null, transcript: StoredTranscript, sourceEventId: string = turn.event.id, acceptCut = false): Promise<void> {
  const body = transcript.text;
  const said = (caption ?? '').trim();
  // Una didascalia può arrivare anche durante la lettura del documento.
  if (readOnlyCaption(turn, said)) return;
  const eventId = sourceEventId;
  const ictx = { today: turn.today, catalog: turn.catalog, defaultDay: turn.hintDay };

  // Una didascalia che chiede qualcosa di vietato ferma tutto: niente lettura «a metà».
  const captionOutcomes = said ? interpret(said, ictx) : [];
  const forbidden = captionOutcomes.find((o) => o.type === 'forbidden');
  if (forbidden && forbidden.type === 'forbidden') { turn.out.push(text(FORBIDDEN_REPLY[forbidden.rule], `Non eseguo: «${forbidden.said}».`)); return; }

  // Una foto nuova chiude la domanda rimasta aperta su una foto tagliata precedente.
  if (sourceEventId === turn.event.id) {
    for (const stale of (await repo.listOpenProposals(turn.link.id)).filter((p) => (p.pending as StoredPending | null)?.field === 'cut')) {
      await repo.transitionProposal(stale.id, { status: 'open', revision: stale.revision }, { status: 'superseded' });
    }
  }
  // Il trascrittore segnala i tagli; QUI si valuta se possono nascondere dati che servono (righe della
  // tabella, un campo non collocabile) oppure no (uno slogan interrotto, ciò che sta attorno al foglio).
  const reading = looksLikeDocument(body) ? readDocument(body, transcript.issues, turn.catalog) : null;
  const source = reading ? reading.source : assessSource(body, transcript.issues);
  const cut = source.blocking;
  const docSupplier = reading ? turn.catalog.suppliers.find((s) => s.id === reading.supplierId)?.name ?? reading.supplierSaid : null;
  const shown = excerpt(body);
  const readLine = shown.more ? `Estratto di ciò che leggo (il testo continua): «${shown.text}»` : `Nella foto leggo: «${shown.text}»`;
  // DOVE la lettura ha visto il taglio che conta: serve a capire se riguarda il foglio o ciò che gli sta attorno.
  const cutWhere = source.cuts.filter((c) => c.zone === 'table' || c.zone === 'unknown').map((c) => c.where).filter(Boolean).slice(0, 2).join('; ').slice(0, 200);
  if (cut && !acceptCut) {
    // Un taglio che può nascondere dati: lo decide il titolare, vedendo ciò che è stato riconosciuto.
    // Da qui si salva solo la domanda: nessuna operazione del gestionale (magazzino, documenti, prezzi) parte.
    const options: StoredOption[] = [{ label: 'Usa ciò che leggo', value: 'use' }, { label: 'Rimando la foto', value: 'resend' }];
    const summary = 'La foto potrebbe essere tagliata: tocca «Usa ciò che leggo» oppure «Rimando la foto».';
    const proposal = await insertProposal(turn, {
      organizationId: turn.link.organization_id, linkId: turn.link.id, userId: turn.link.user_id, kind: 'question', actionId: 'media.context',
      payload: { draft: null, frame: null, notes: [] } satisfies StoredPayload, summary,
      pending: { field: 'cut', options, ...(said ? { caption: said.slice(0, 500) } : {}) } satisfies StoredPending, sourceEventId: eventId, expiresAt: expiry(turn),
    });
    turn.out.push(optionsMessage(proposal.id, proposal.revision, 'answer', [
      `La foto sembra tagliata${cutWhere ? `. Punto segnalato: ${cutWhere}` : ''}.`,
      ...(reading
        ? [...documentSummary(reading, docSupplier), 'Potrebbero mancare righe o dati. Se manca un pezzo del foglio rimandamela con tutto il documento nell\'inquadratura. Se uso ciò che leggo, il documento resta una lettura parziale e non risulterà verificato; prima di ogni scrittura vedi comunque il riepilogo.']
        : [readLine, 'Se manca un pezzo del foglio rimandamela con tutto il documento nell\'inquadratura. Se il taglio riguarda solo ciò che sta attorno al foglio posso lavorare su quello che leggo: prima di ogni scrittura vedi comunque il riepilogo.']),
    ].join('\n'), options.map((o) => o.label)));
    return;
  }
  const unsure = transcript.issues.filter((i) => i.kind === 'associazione_incerta');
  const notes = unsure.length > 0 ? [`Controlla ${unsure.length === 1 ? 'questo punto' : `questi ${unsure.length} punti`} sul foglio (${unsure.map((i) => i.where).slice(0, 3).join(' · ')}).`] : [];
  if (cut) notes.unshift(`La lettura segnalava un possibile taglio${cutWhere ? ` (${cutWhere})` : ''}: uso ciò che si legge perché me l'hai chiesto tu. Controlla che non manchino righe.`);
  const bare = fold(said);

  if (reading) {
    const docPayload = (mode: 'archive' | 'compare') => ({
      mode, documentType: reading.documentType, supplierId: reading.supplierId, supplierSaid: reading.supplierSaid, number: reading.number, date: reading.date,
      ...(reading.numberOpen ? { numberOpen: true } : {}),
      lines: reading.lines.map((l) => ({
        ...(l.code ? { code: l.code.slice(0, 100) } : {}),
        description: l.description.slice(0, 300), quantity: l.quantity, unit: l.unit, ingredientProductId: l.ingredientProductId,
        ...(l.unitSaid ? { unitSaid: l.unitSaid.slice(0, 20) } : {}), ...(l.doubt ? { doubt: l.doubt } : {}), ...(l.check ? { check: l.check } : {}),
        // Quantità, prezzo netto e importo stampati: servono a salvare il prezzo solo se i conti tornano.
        ...(l.printed ? { printed: l.printed } : {}),
        ...(l.cells ? { cells: l.cells } : {}),
        ...(l.uncertain ? { uncertain: true } : {}),
        ...(l.vatSource ? { vatSource: l.vatSource } : {}),
        // 106: aliquota IVA stampata sulla riga, se la tabella ha la colonna.
        ...(l.vatRate ? { vatRate: l.vatRate } : {}),
      })), orderId: null,
      ...(amountOf(reading.total) !== null ? { total: amountOf(reading.total) } : {}),
    });
    const receiptPayload = () => ({
      supplierId: reading.supplierId, supplierSaid: reading.supplierSaid, orderId: null, number: reading.number, date: reading.date,
      ...(reading.numberOpen ? { numberOpen: true } : {}),
      lots: reading.lines.map((l) => ({ ingredientProductId: l.ingredientProductId, name: l.description.slice(0, 300), lotNumber: l.lotNumber, unreadable: l.lotUnreadable })),
      // 4C — la lettura già fatta, riga per riga: la pratica del ricevimento la riusa (nessuna nuova lettura).
      ...(reading.lines.length > 0 ? {
        lines: reading.lines.map((l) => ({
          code: l.code ? l.code.slice(0, 100) : null, description: l.description.slice(0, 300), quantity: l.quantity, unit: l.unit,
          ...(l.unitSaid ? { unitSaid: l.unitSaid.slice(0, 20) } : {}), ...(l.doubt ? { doubt: l.doubt } : {}), ...(l.check ? { check: l.check } : {}),
          ...(l.uncertain ? { uncertain: true } : {}),
          read: { quantity: l.quantity, unit: l.unit },
        })),
      } : {}),
      ...(reading.uncertainUnplaced?.length ? { unplaced: reading.uncertainUnplaced.slice(0, 5) } : {}),
    });
    // Merce arrivata / solo catalogo (094): le righe portano il codice articolo e la lettura originale.
    const arrivalPayload = () => ({
      supplierId: reading.supplierId, supplierSaid: reading.supplierSaid, number: reading.number, date: reading.date,
      ...(reading.numberOpen ? { numberOpen: true } : {}), orderId: null,
      lines: reading.lines.map((l) => ({
        code: l.code ? l.code.slice(0, 100) : null, description: l.description.slice(0, 300), quantity: l.quantity, unit: l.unit,
        ...(l.unitSaid ? { unitSaid: l.unitSaid.slice(0, 20) } : {}), ...(l.doubt ? { doubt: l.doubt } : {}), ...(l.check ? { check: l.check } : {}),
        read: { quantity: l.quantity, unit: l.unit },
      })),
    });
    // 100 — ogni DDT con righe lette: la merce arrivata passa dalla pratica, che tiene lotti, scadenze, confezioni e
    // prezzi del documento fino al carico (addendum all'ADR 015). Un DDT pulito costa gli stessi due tocchi di prima.
    const opening = practiceOpenPayload({ ...reading, lines: reading.lines.map((l) => ({ ...l, doubt: l.doubt ?? null })) });
    const viaPractice = reading.documentType === 'delivery_note' && reading.lines.length > 0;
    const arrival: Draft = viaPractice ? { actionId: PRACTICE_OPEN, payload: opening } : { actionId: RECEIVE_ACTION, payload: arrivalPayload() };
    const toCatalog: Draft = { actionId: CATALOG_ACTION, payload: arrivalPayload() };
    const isDdt = reading.documentType === 'delivery_note';
    const archive: Draft = { actionId: 'documents.archive_source', payload: docPayload('archive') };
    const compare: Draft = { actionId: 'documents.archive_source', payload: docPayload('compare') };
    const receipt: Draft = { actionId: 'receipts.open_from_document', payload: receiptPayload() };
    const instruction = documentInstruction(said);
    if (instruction === 'none' || instruction === 'conflict') {
      turn.out.push(text(...documentSummary(reading, docSupplier), instruction === 'none'
        ? 'Nessuna operazione eseguita.' : 'Vuoi solo archiviare il documento o dichiarare la merce arrivata?'));
      return;
    }
    if (reading.lines.some((l) => l.handwritten)) notes.push('Sul foglio ci sono annotazioni a penna: uso i dati stampati, le annotazioni non li sostituiscono.');
    // «Aggiungi i prodotti al catalogo»: solo catalogo, nessun carico. Prima di «archivia» («metti…»).
    if (isDdt && reading.lines.length > 0 && /\b(?:aggiung\w*|crea\w*|inserisc\w*|metti\w*)\b.*\b(?:catalogo|prodott\w*|ingredient\w*)\b/u.test(bare)) return propose(turn, toCatalog, null, notes, eventId, null);
    if (instruction === 'archive' || (instruction !== 'arrival' && /\b(?:salva\w*|metti\w* via|tieni\w*)\b/u.test(bare))) return propose(turn, archive, null, notes, eventId, null);
    if (/\b(?:confront\w*|controll\w*|verific\w*)\b/u.test(bare)) return propose(turn, compare, null, notes, eventId, null);
    // «Apri il ricevimento»: lo apre e basta. «È arrivato / ricevuto / carica»: la merce del documento,
    // con le sue quantità, dopo UNA conferma. Senza righe lette resta solo l'apertura.
    if (isDdt && (/\bapri\w*\b/u.test(bare) || (reading.lines.length === 0 && /\b(?:ricev\w*|arriv\w*|caric\w*)\b/u.test(bare)))) return propose(turn, receipt, null, notes, eventId, null);
    if (isDdt && /\b(?:ricev\w*|arriv\w*|caric\w*|consegnat\w*)\b/u.test(bare)) return propose(turn, arrival, null, notes, eventId, null);
    if (!isDdt && /\b(?:ricev\w*|arriv\w*|caric\w*)\b/u.test(bare)) notes.push(
      referencedDeliveryNote(body)
        ? 'La fattura richiama un DDT. Per evitare un doppio carico, verifica la consegna in Ricevimenti.'
        : 'Dopo il salvataggio scegli «Ricevi merce» e verifica il carico prima di confermarlo.');
    // Senza didascalia la stessa foto può voler dire cose diverse: un solo messaggio dice che cosa è
    // stato riconosciuto (dai campi estratti, non da un pezzo di trascrizione) e fa scegliere l'operazione.
    const summary = documentSummary(reading, docSupplier);
    if (viaPractice) {
      // Subito dopo la lettura: che cosa richiede attenzione, in una riga.
      // Confezioni e quantità le dice già il «Da completare» della lettura: qui solo ciò che aggiunge la pratica.
      const attention = attentionLine({ number: reading.number, lines: opening.lines, supplierKnown: !!reading.supplierId, skip: ['pack', 'quantity'] });
      // Solo se c'è qualcosa da dire: il riepilogo del documento dice già numero e righe.
      if (attention.items.length > 0) summary.push(`Da verificare: ${joinItaliano(attention.items)}.`);
    }
    if (reading.lines.length === 0) {
      // Niente righe: archiviare o confrontare non si può. Resta ciò che non dipende dalle righe.
      if (reading.documentType === 'invoice') {
        turn.out.push(text(...summary, 'Per registrarla con le sue righe usa il sito, in Magazzino › Documenti: la foto non va rimandata per questo.', ...notes));
        return;
      }
      const options: StoredOption[] = [{ label: 'Apri ricevimento', draft: receipt }];
      const question = [...summary, 'Posso aprire il ricevimento con questa foto allegata (cosa è arrivato me lo dici tu). Per archiviarlo con le righe usa il sito, in Magazzino › Documenti.'].join('\n');
      const proposal = await insertProposal(turn, {
        organizationId: turn.link.organization_id, linkId: turn.link.id, userId: turn.link.user_id, kind: 'choice', actionId: 'receipts.open_from_document',
        payload: { draft: null, frame: null, notes } satisfies StoredPayload, summary: question,
        pending: { field: 'choice', options } satisfies StoredPending, sourceEventId: eventId, expiresAt: expiry(turn),
      });
      turn.out.push(optionsMessage(proposal.id, proposal.revision, 'choice', question, options.map((o) => o.label), notes));
      return;
    }
    const options: StoredOption[] = reading.documentType === 'invoice'
      ? [{ label: 'Archivia fattura', draft: archive }, { label: 'Confronta ordine', draft: compare }]
      // Tre pulsanti (il limite del canale); le altre due operazioni si scelgono scrivendole.
      : [{ label: 'Merce arrivata', draft: arrival }, { label: 'Archivia DDT', draft: archive }, { label: 'Confronta ordine', draft: compare },
        { label: 'Apri ricevimento', draft: receipt }, { label: 'Aggiungi prodotti', draft: toCatalog }];
    const question = [...summary, isDdt
      ? 'Cosa vuoi fare? «Merce arrivata» salva il DDT senza caricare le scorte. Puoi anche scrivermi «apri ricevimento» o «aggiungi i prodotti».'
      : 'Cosa vuoi fare? In entrambi i casi salvi la fattura in Magazzino › Documenti. Le scorte restano invariate.'].join('\n');
    const proposal = await insertProposal(turn, {
      organizationId: turn.link.organization_id, linkId: turn.link.id, userId: turn.link.user_id, kind: 'choice', actionId: 'documents.archive_source',
      payload: { draft: null, frame: null, notes } satisfies StoredPayload, summary: question,
      pending: { field: 'choice', options } satisfies StoredPending, sourceEventId: eventId, expiresAt: expiry(turn),
    });
    turn.out.push(optionsMessage(proposal.id, proposal.revision, 'choice', question, options.map((o) => o.label), notes));
    return;
  }

  const waiting = (await repo.listOpenProposals(turn.link.id)).find(p => p.kind === 'question');
  const recipe = waiting?.action_id === 'recipes.import' ? waiting : undefined;
  if (looksLikeRecipe(body) || /\bricett/u.test(bare) ||
      (recipe && !said && recipeSheets(body, turn.catalog).length > 0)) {
    if (cut) turn.out.push(text(notes[0]));
    await onRecipes(turn, body, eventId, recipe);
    return;
  }

  // Foglio di lavoro (piano, conteggi, avanzi): le righe diventano una richiesta sola.
  const sheet = body.split(/\r?\n/u).map((l) => l.trim()).filter(Boolean).join(', ');
  const CORRECTION = /\b(?:corregg\w*|invece|sbagliat\w*)\b|\bnon \d+(?:[.,]\d+)? ma\b|\bda \d+(?:[.,]\d+)? a \d+/u;
  const pieces = said.split(/[,;.]\s+|\n/u).map((p) => p.trim()).filter(Boolean);
  const corrections = pieces.filter((p) => CORRECTION.test(fold(p)));
  const context = pieces.filter((p) => !CORRECTION.test(fold(p))).join(', ');
  const bareNumber = /^\d+(?:[.,]\d+)?$/u.test(said) ? said : null;

  if (bareNumber) {
    // Solo un numero nella didascalia: se il foglio ne ha UNO e diverso, le due fonti sono in conflitto.
    const onSheet = sheet.match(/\d+(?:[.,]\d+)?/gu) ?? [];
    if (onSheet.length === 1 && Number(onSheet[0].replace(',', '.')) !== Number(bareNumber.replace(',', '.'))) {
      const options: StoredOption[] = [
        { label: `${onSheet[0]} dal foglio`, value: sheet },
        { label: `${bareNumber} dal messaggio`, value: sheet.replace(onSheet[0], bareNumber) },
      ];
      const question = `Sul foglio leggo «${sheet.slice(0, 120)}», nel messaggio hai scritto ${bareNumber}. Quale quantità uso?`;
      const proposal = await insertProposal(turn, {
        organizationId: turn.link.organization_id, linkId: turn.link.id, userId: turn.link.user_id, kind: 'question', actionId: 'production.plan_set',
        payload: { draft: null, frame: null, notes } satisfies StoredPayload, summary: question,
        pending: { field: 'conflict', options } satisfies StoredPending, sourceEventId: eventId, expiresAt: expiry(turn),
      });
      turn.out.push(optionsMessage(proposal.id, proposal.revision, 'answer', question, options.map((o) => o.label), notes));
      return;
    }
    if (onSheet.length > 1) notes.push(`Non so a quale riga si riferisce «${bareNumber}» nella didascalia: se devo cambiare una quantità, tocca «Correggi».`);
  }

  // Didascalia come contesto («piano di domani»): si legge insieme al foglio.
  const alone = interpret(sheet, ictx);
  const withContext = context && !bareNumber ? interpret(`${context.replace(/[.!?:]+$/u, '')}: ${sheet}`, ictx) : alone;
  let useful = withContext.some((o) => !blank(o)) ? withContext : alone;
  if (useful.every(blank)) {
    const hint = 'Dimmi cos\'è, ad esempio «piano di domani»: lo leggo insieme al foglio, senza che tu rimandi la foto.';
    const question = said
      ? `Con «${said.slice(0, 80)}» non riconosco ancora un'operazione su questo foglio. ${hint}`
      : `Non riconosco un'operazione da fare. ${hint}`;
    // La risposta successiva vale come didascalia di QUESTA foto: non serve rimandarla.
    await insertProposal(turn, {
      organizationId: turn.link.organization_id, linkId: turn.link.id, userId: turn.link.user_id, kind: 'question', actionId: 'media.context',
      payload: { draft: null, frame: null, notes: [] } satisfies StoredPayload, summary: hint,
      pending: { field: 'sheet' } satisfies StoredPending, sourceEventId: eventId, expiresAt: expiry(turn),
    });
    turn.out.push(said ? text(question) : text(readLine, question));
    return;
  }

  // «correggi le crostate da 12 a 17»: vale la didascalia, dichiarando che il foglio diceva altro.
  for (const correction of corrections) {
    let applied = false;
    const amend = (frame: Frame): Frame => {
      const amended = amendFrame(frame, correction, ictx);
      if (amended?.type === 'write') { applied = true; return amended.frame; }
      if (amended?.type === 'ask') { applied = true; return amended.pending.frame; }
      return frame;
    };
    useful = useful.map((o): Outcome => {
      if (o.type === 'write') return { ...buildFrame(amend(o.frame), turn.catalog, o.notes) };
      if (o.type === 'ask') return { ...buildFrame(amend(o.pending.frame), turn.catalog, o.notes) };
      if (o.type === 'choice') return { ...o, options: o.options.map((x) => ({ ...x, frame: amend(x.frame) })) };
      return o;
    });
    notes.push(applied
      ? `Il foglio diceva altro: ho usato la correzione della didascalia («${correction.slice(0, 80)}»).`
      : `Non sono riuscito ad applicare «${correction.slice(0, 80)}»: controlla il riepilogo o tocca «Correggi».`);
  }
  for (const o of useful) if ('notes' in o) o.notes.push(...notes);
  await presentAll(turn, useful, eventId);
}
