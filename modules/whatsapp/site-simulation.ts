// =============================================================================
// modules/whatsapp/site-simulation.ts — «Cosa riesco a produrre?» dal sito.
//
// Stessa azione della chat (`production.plan_check`, handlers/simulation.ts), una sola bozza per due ingressi:
//   • simulazione nata in chat: la pagina apre la STESSA riga di `whatsapp_proposals` (solo chi l'ha aperta,
//     nella sua organizzazione). Ogni correzione fatta nella pagina diventa una revisione nuova di quella riga:
//     i pulsanti rimasti in chat appartengono a una versione vecchia e non confermano più nulla.
//   • simulazione nata nell'app (Oggi, dettaglio del piano, domanda scritta): alla prima correzione, al
//     salvataggio o a «Continua in chat» diventa una riga della stessa tabella SENZA chat (`link_id` null, 098),
//     mai a una semplice lettura. Proprietario, organizzazione, revisione, scadenza (12 ore) ed esito sono quelli
//     della riga; l'indirizzo della pagina diventa `?proposta=<id>` e il server rilegge chi può vederla (solo chi
//     l'ha aperta). Una sola bozza aperta per persona, azione e giorno: la si riusa con una revisione nuova; oltre
//     cinque le più vecchie smettono di valere. In chat «riprendi» la lega alla chat di chi l'ha aperta
//     (engine.ts): la pagina rimasta aperta con la revisione vecchia non salva più e mostra quella di adesso.
//     Chi non ha collegato Telegram lavora nell'app allo stesso modo: la bozza resta sul server.
// Il salvataggio passa sempre dalla presa in carico condivisa (`confirmFromSite`): chi arriva secondo trova
// l'esito già scritto. Chi consulta (ruolo viewer) simula nella pagina senza che nasca alcuna riga.
// =============================================================================
import 'server-only';
import { ZodError } from 'zod';
import { AppError, NotFoundError } from '@/lib/errors';
import { requireSession } from '@/modules/identity/service';
import * as production from '@/modules/production/service';
import { loadCatalog } from './catalog';
import type { ActionContext } from './contract';
import type { Frame, RecipeItem } from './frames';
import { checkSchema, PLAN_CHECK, type CheckPayload } from './handlers/simulation';
import { romeDay } from './language';
import { ActionRefused, previewWrite } from './registry';
import { summaryText } from './render';
import * as repo from './repository';
import type { StoredPayload } from './settle';
import { confirmFromSite } from './site';

const PROPOSAL_TTL_MS = 30 * 60 * 1000;
/** Una bozza nata nell'app dura un turno: chi viene interrotto la ritrova (nell'app o in chat) fino a 12 ore dopo. */
export const APP_DRAFT_TTL_MS = 12 * 60 * 60 * 1000;
/** Bozze aperte nell'app per persona, come `work_drafts` (ADR 011): oltre, le più vecchie smettono di valere. */
const APP_DRAFT_CAP = 5;
const ttlOf = (p: { link_id: string | null }) => (p.link_id ? PROPOSAL_TTL_MS : APP_DRAFT_TTL_MS);

export interface LinkedSimulation {
  proposalId: string;
  /** Revisione da citare a ogni correzione o salvataggio; null se la simulazione non è più modificabile. */
  revision: number | null;
  status: 'live' | 'applying' | 'applied' | 'closed';
  payload: CheckPayload;
  /** Ricevuta del salvataggio (già fatto, dalla chat o da qui). */
  receipt: string[] | null;
  /** Perché la simulazione della chat non vale più: la pagina riparte da una copia con gli stessi dati. */
  note: string | null;
  /** `chat`: la riga vive in una chat (nata lì o ripresa con «riprendi»); `app`: bozza dell'app, senza chat. */
  where: 'chat' | 'app';
}

const CLOSED_NOTE: Partial<Record<repo.ProposalStatus, string>> = {
  superseded: 'La simulazione della chat è stata sostituita: questa è una copia con le stesse quantità.',
  expired: 'La simulazione della chat è scaduta: questa è una copia con le stesse quantità, i pulsanti in chat non valgono più.',
  cancelled: 'La simulazione era stata annullata in chat: questa è una copia con le stesse quantità.',
  failed: 'Il salvataggio dalla chat non era riuscito: questa è una copia con le stesse quantità.',
  revoked: 'Il collegamento della chat è stato revocato: questa è una copia con le stesse quantità.',
};

async function ownSimulation(id: string): Promise<{ proposal: repo.ProposalRow; stored: StoredPayload; payload: CheckPayload }> {
  const session = await requireSession();
  const proposal = await repo.getProposal(id);
  // Solo chi l'ha aperta, nella sua organizzazione: una simulazione altrui «non esiste».
  if (!proposal || proposal.user_id !== session.userId || proposal.organization_id !== session.organizationId || proposal.action_id !== PLAN_CHECK) {
    throw new NotFoundError('Simulazione');
  }
  const stored = proposal.payload as unknown as StoredPayload;
  const parsed = checkSchema.safeParse(stored.draft?.payload);
  if (!parsed.success) throw new NotFoundError('Simulazione');
  return { proposal, stored, payload: parsed.data };
}

function linked(proposal: repo.ProposalRow, payload: CheckPayload): LinkedSimulation {
  const where = proposal.link_id ? 'chat' as const : 'app' as const;
  const base = { proposalId: proposal.id, payload, where };
  const live = proposal.status === 'open' && proposal.kind === 'write' && new Date(proposal.expires_at).getTime() > Date.now();
  if (live) return { ...base, revision: proposal.revision, status: 'live', receipt: null, note: null };
  if (proposal.status === 'applying') return { ...base, revision: null, status: 'applying', receipt: null, note: 'Il salvataggio è in corso: tra un momento vedi il piano.' };
  if (proposal.status === 'applied') return { ...base, revision: null, status: 'applied', receipt: proposal.receipt?.lines ?? [], note: null };
  if (where === 'app') {
    const note = APP_CLOSED_NOTE[proposal.status === 'open' ? 'expired' : proposal.status] ?? 'Questa bozza non vale più: questa è una copia con le stesse quantità.';
    return { ...base, revision: null, status: 'closed', receipt: null, note };
  }
  const note = proposal.status === 'open'
    ? (proposal.kind === 'write' ? CLOSED_NOTE.expired! : 'In chat aspetto ancora una scelta: qui puoi deciderla tu, sulla copia.')
    : CLOSED_NOTE[proposal.status] ?? 'La simulazione della chat non vale più: questa è una copia con le stesse quantità.';
  return { ...base, revision: null, status: 'closed', receipt: null, note };
}

const APP_CLOSED_NOTE: Partial<Record<repo.ProposalStatus, string>> = {
  superseded: 'Questa bozza è stata sostituita da una più recente: questa è una copia con le stesse quantità.',
  expired: 'La bozza è scaduta (vale 12 ore): questa è una copia con le stesse quantità.',
  cancelled: 'La bozza era stata annullata: questa è una copia con le stesse quantità.',
  failed: 'Il salvataggio non era riuscito: questa è una copia con le stesse quantità.',
};

/** La simulazione aperta in chat, così com'è adesso. */
export async function getLinkedSimulation(id: string): Promise<LinkedSimulation> {
  const { proposal, payload } = await ownSimulation(id);
  return linked(proposal, payload);
}

/** Il quadro della chat ricostruito dalle quantità della pagina: «Modifica quantità» in chat riparte da qui. */
function frameOf(payload: CheckPayload): Frame {
  const items: RecipeItem[] = payload.items.map((i) => (i.requestedPieces !== null
    ? { recipeId: i.recipeId, amount: i.requestedPieces, unit: 'pieces' }
    : { recipeId: i.recipeId, amount: i.batchCount, unit: 'batches' }));
  const yields = Object.fromEntries(payload.items.filter((i) => i.yieldOverride).map((i) => [i.recipeId, i.yieldOverride!]));
  return { kind: 'check', date: payload.planDate, items, ...(Object.keys(yields).length > 0 ? { yields } : {}), existing: payload.existing ?? null };
}

async function contextFor(requestKey: string): Promise<{ role: string; ctx: ActionContext }> {
  const session = await requireSession();
  const now = new Date();
  return {
    role: session.role,
    ctx: { today: romeDay(now), now, userId: session.userId, organizationId: session.organizationId, catalog: await loadCatalog(), source: null, requestKey },
  };
}

function reason(error: unknown): string {
  if (error instanceof ActionRefused || error instanceof AppError) return error.message;
  if (error instanceof ZodError) return 'I dati della simulazione non sono validi: ricarica la pagina.';
  throw error;
}

export type ReviseOutcome =
  | { outcome: 'revised'; revision: number }
  /** Cambiata altrove (in chat) dopo che la pagina l'aveva letta: questa è la versione di adesso. */
  | { outcome: 'changed'; simulation: LinkedSimulation }
  | { outcome: 'closed'; message: string; simulation: LinkedSimulation | null };

/**
 * Una correzione fatta nella pagina diventa la revisione nuova della simulazione della chat. Il conto lo rifà
 * il server con le sue letture: la pagina manda solo le quantità.
 */
export async function reviseLinkedSimulation(id: string, revision: number, raw: unknown): Promise<ReviseOutcome> {
  const { proposal } = await ownSimulation(id);
  const current = linked(proposal, (proposal.payload as unknown as StoredPayload).draft!.payload as CheckPayload);
  if (current.status !== 'live') return { outcome: 'closed', message: current.note ?? 'Questa simulazione non si può più modificare.', simulation: current };
  if (proposal.revision !== revision) return { outcome: 'changed', simulation: current };
  let payload: CheckPayload;
  try { payload = checkSchema.parse(raw); } catch (error) { return { outcome: 'closed', message: reason(error), simulation: current }; }
  const { role, ctx } = await contextFor(proposal.request_key);
  let prepared;
  try { prepared = await previewWrite(PLAN_CHECK, payload, role, ctx); } catch (error) { return { outcome: 'closed', message: reason(error), simulation: current }; }
  const result = prepared.result;
  if (result.kind !== 'ready') {
    return { outcome: 'closed', message: result.kind === 'blocked' || result.kind === 'done' ? result.message : 'Serve una scelta prima di continuare.', simulation: current };
  }
  const stored: StoredPayload = {
    draft: { actionId: PLAN_CHECK, payload }, frame: frameOf(payload), notes: [],
    title: result.title, lines: result.lines, confirmLabel: result.confirmLabel, ...(result.sim ? { sim: result.sim } : {}), origin: 'site',
  };
  const next = await repo.transitionProposal(id, { status: 'open', revision }, {
    status: 'open', revision: revision + 1, payload: stored, summary: summaryText(result.title, result.lines),
    pending: null, fingerprint: prepared.fingerprint, expires_at: new Date(Date.now() + ttlOf(proposal)).toISOString(),
  });
  if (!next) return { outcome: 'changed', simulation: await getLinkedSimulation(id) };
  return { outcome: 'revised', revision: next.revision };
}

export type SaveOutcome =
  | { outcome: 'applied'; lines: string[]; planId: string | null }
  /** I dati letti sono cambiati (saldo, ricette, bozza del giorno, arrivi): nulla scritto, la pagina ricarica. */
  | { outcome: 'changed'; message: string }
  | { outcome: 'closed'; message: string };

async function planIdFor(planDate: string): Promise<string | null> {
  return (await production.getPlanForDate(planDate))?.id ?? null;
}

/** Salva la simulazione della chat: stessa presa in carico del pulsante in chat. */
export async function saveLinkedSimulation(id: string, revision: number): Promise<SaveOutcome> {
  const { payload } = await ownSimulation(id);
  let outcome;
  try { outcome = await confirmFromSite(id, revision); } catch (error) { return { outcome: 'closed', message: reason(error) }; }
  if (outcome.outcome === 'applied') return { outcome: 'applied', lines: outcome.lines, planId: await planIdFor(payload.planDate) };
  if (outcome.outcome === 'changed') return { outcome: 'changed', message: 'La simulazione è cambiata dopo il calcolo (in chat o nei dati del gestionale): non ho salvato la versione vecchia. Ti mostro quella di adesso.' };
  const latest = await getLinkedSimulation(id);
  if (latest.status === 'applied') return { outcome: 'applied', lines: latest.receipt ?? [], planId: await planIdFor(payload.planDate) };
  return { outcome: 'closed', message: outcome.message };
}

export type StartOutcome =
  | { outcome: 'started'; simulation: LinkedSimulation }
  /** I dati letti sono cambiati dopo il conto della pagina: nessuna bozza, la pagina ricarica. */
  | { outcome: 'changed'; message: string }
  | { outcome: 'closed'; message: string };

/**
 * La simulazione nata nell'app diventa una bozza sul server (098). La chiamano un'azione della pagina (prima
 * correzione, salvataggio, «Continua in chat»), mai una lettura. `requestKey` resta lo stesso per tutta la pagina:
 * un secondo tocco ritrova la stessa bozza; `seen` è l'impronta dei dati con cui la pagina ha fatto il conto.
 * Chi consulta soltanto riceve il rifiuto del registro (la simulazione è un'azione di chi scrive): nessuna riga.
 */
export async function startAppSimulation(raw: unknown, requestKey: string, seen: string): Promise<StartOutcome> {
  let payload: CheckPayload;
  try { payload = checkSchema.parse(raw); } catch (error) { return { outcome: 'closed', message: reason(error) }; }
  const session = await requireSession();
  const again = await repo.findMemberProposalByRequestKey(session.userId, session.organizationId, requestKey);
  // Stessa pagina (doppio tocco, richiesta ripetuta): la bozza c'è già, con la sua revisione. Le correzioni
  // successive passano da `reviseLinkedSimulation`, che controlla la revisione: qui non si sovrascrive nulla.
  if (again) {
    if (again.action_id !== PLAN_CHECK) return { outcome: 'closed', message: 'Questa pagina è scaduta: ricaricala.' };
    return { outcome: 'started', simulation: linked(again, (again.payload as unknown as StoredPayload).draft!.payload as CheckPayload) };
  }
  const { role, ctx } = await contextFor(requestKey);
  let prepared;
  try { prepared = await previewWrite(PLAN_CHECK, payload, role, ctx); } catch (error) { return { outcome: 'closed', message: reason(error) }; }
  const result = prepared.result;
  if (result.kind === 'choose') return { outcome: 'changed', message: 'Per quel giorno adesso c\'è una bozza: scegli se le quantità la sostituiscono o si aggiungono.' };
  if (result.kind !== 'ready') return { outcome: 'closed', message: result.kind === 'blocked' || result.kind === 'done' ? result.message : 'Serve una scelta prima di continuare.' };
  if ((result.state as { world?: string }).world !== seen) {
    return { outcome: 'changed', message: 'Mentre guardavi è cambiato qualcosa nel gestionale (saldo, ricette o piano): non ho salvato. Ricarico la simulazione aggiornata.' };
  }
  const stored: StoredPayload = {
    draft: { actionId: PLAN_CHECK, payload }, frame: frameOf(payload), notes: [],
    title: result.title, lines: result.lines, confirmLabel: result.confirmLabel, ...(result.sim ? { sim: result.sim } : {}), origin: 'site',
  };
  const fields = {
    payload: stored, summary: summaryText(result.title, result.lines), fingerprint: prepared.fingerprint,
    expires_at: new Date(Date.now() + APP_DRAFT_TTL_MS).toISOString(),
  };
  // Una bozza aperta per persona, azione e giorno: la si riusa con una revisione nuova.
  const open = await repo.findOpenAppDraft(session.userId, session.organizationId, PLAN_CHECK, payload.planDate);
  if (open) {
    const next = await repo.transitionProposal(open.id, { status: 'open', revision: open.revision, unlinked: true }, { ...fields, status: 'open', revision: open.revision + 1, pending: null });
    if (next) return { outcome: 'started', simulation: linked(next, payload) };
  }
  // Tetto: oltre cinque bozze aperte nell'app, le più vecchie smettono di valere (sostituite).
  const mine = await repo.listOpenAppDrafts(session.userId, session.organizationId);
  for (const old of mine.slice(APP_DRAFT_CAP - 1)) {
    await repo.transitionProposal(old.id, { status: 'open', revision: old.revision, unlinked: true }, { status: 'superseded' });
  }
  const row = await repo.insertProposal({
    organizationId: session.organizationId, linkId: null, userId: session.userId, kind: 'write', actionId: PLAN_CHECK,
    payload: stored, summary: fields.summary, fingerprint: fields.fingerprint, expiresAt: fields.expires_at, requestKey,
  });
  return { outcome: 'started', simulation: linked(row, payload) };
}

/**
 * Salva una simulazione nata nell'app: diventa la sua bozza sul server (stessa riga se c'è già) e si conferma con
 * la stessa presa in carico della chat. Il secondo tocco ritrova il piano già creato (stessa chiave).
 */
export async function saveAppSimulation(raw: unknown, requestKey: string, seen: string): Promise<SaveOutcome> {
  const replay = await production.findPlanByRequestKey(requestKey);
  if (replay) return { outcome: 'applied', lines: ['Già salvato: il piano c\'è, una volta sola.'], planId: replay.id };
  const started = await startAppSimulation(raw, requestKey, seen);
  if (started.outcome !== 'started') return started;
  const sim = started.simulation;
  if (sim.status === 'applied') return { outcome: 'applied', lines: sim.receipt ?? [], planId: await planIdFor(sim.payload.planDate) };
  if (sim.status !== 'live' || sim.revision === null) return { outcome: 'closed', message: sim.note ?? 'Questa simulazione non si può più salvare.' };
  return saveLinkedSimulation(sim.proposalId, sim.revision);
}

/** La bozza aperta dalla persona per quel giorno (Oggi la ripropone dopo un'interruzione). */
export async function myOpenSimulation(day: string): Promise<{ proposalId: string; title: string; where: 'chat' | 'app' } | null> {
  const session = await requireSession();
  if (session.role === 'viewer') return null;
  const rows = await repo.listMemberProposals(session.userId, session.organizationId);
  const row = rows.find((p) => p.action_id === PLAN_CHECK && p.status === 'open'
    && ((p.payload as unknown as StoredPayload).draft?.payload as { planDate?: string } | undefined)?.planDate === day);
  if (!row) return null;
  const stored = row.payload as unknown as StoredPayload;
  return { proposalId: row.id, title: stored.title ?? row.summary.split('\n')[0], where: row.link_id ? 'chat' : 'app' };
}
