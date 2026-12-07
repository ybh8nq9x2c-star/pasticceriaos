// =============================================================================
// modules/whatsapp/site-simulation.ts — «Cosa riesco a produrre?» dal sito.
//
// Stessa azione della chat (`production.plan_check`, handlers/simulation.ts), due ingressi:
//   • simulazione nata in chat: la pagina apre la STESSA riga di `whatsapp_proposals` (solo chi l'ha aperta,
//     nella sua organizzazione). Ogni correzione fatta nella pagina diventa una revisione nuova di quella riga:
//     i pulsanti rimasti in chat appartengono a una versione vecchia e non confermano più nulla. Il salvataggio
//     passa dalla presa in carico condivisa (`confirmFromSite`): chi arriva secondo trova l'esito già scritto.
//   • simulazione nata nell'app (Oggi, dettaglio del piano): `whatsapp_proposals.link_id` è obbligatorio, quindi
//     niente riga condivisa. Lo stato vive nell'indirizzo della pagina; il salvataggio porta una chiave di
//     richiesta (un doppio tocco crea un piano solo) e l'impronta dei dati visti (se nel frattempo è cambiato
//     qualcosa, non scrive e ricarica). Contratto minimo per riprendere fra canali: rapporto del prototipo.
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
import { ActionRefused, applyWrite, previewWrite } from './registry';
import { summaryText } from './render';
import * as repo from './repository';
import type { StoredPayload } from './settle';
import { confirmFromSite } from './site';

const PROPOSAL_TTL_MS = 30 * 60 * 1000;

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
  const live = proposal.status === 'open' && proposal.kind === 'write' && new Date(proposal.expires_at).getTime() > Date.now();
  if (live) return { proposalId: proposal.id, revision: proposal.revision, status: 'live', payload, receipt: null, note: null };
  if (proposal.status === 'applying') return { proposalId: proposal.id, revision: null, status: 'applying', payload, receipt: null, note: 'Il salvataggio è in corso: tra un momento vedi il piano.' };
  if (proposal.status === 'applied') return { proposalId: proposal.id, revision: null, status: 'applied', payload, receipt: proposal.receipt?.lines ?? [], note: null };
  const note = proposal.status === 'open'
    ? (proposal.kind === 'write' ? CLOSED_NOTE.expired! : 'In chat aspetto ancora una scelta: qui puoi deciderla tu, sulla copia.')
    : CLOSED_NOTE[proposal.status] ?? 'La simulazione della chat non vale più: questa è una copia con le stesse quantità.';
  return { proposalId: proposal.id, revision: null, status: 'closed', payload, receipt: null, note };
}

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
    pending: null, fingerprint: prepared.fingerprint, expires_at: new Date(Date.now() + PROPOSAL_TTL_MS).toISOString(),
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

/**
 * Salva una simulazione nata nell'app. `requestKey` resta lo stesso per tutta la pagina: il secondo tocco
 * ritrova il piano già creato. `seen` è l'impronta dei dati con cui la pagina ha fatto il conto.
 */
export async function saveAppSimulation(raw: unknown, requestKey: string, seen: string): Promise<SaveOutcome> {
  let payload: CheckPayload;
  try { payload = checkSchema.parse(raw); } catch (error) { return { outcome: 'closed', message: reason(error) }; }
  const replay = await production.findPlanByRequestKey(requestKey);
  if (replay) return { outcome: 'applied', lines: ['Già salvato: il piano c\'è, una volta sola.'], planId: replay.id };
  const { role, ctx } = await contextFor(requestKey);
  try {
    const prepared = await previewWrite(PLAN_CHECK, payload, role, ctx);
    const result = prepared.result;
    if (result.kind === 'choose') return { outcome: 'changed', message: 'Per quel giorno adesso c\'è una bozza: scegli se le quantità la sostituiscono o si aggiungono.' };
    if (result.kind !== 'ready') return { outcome: 'closed', message: result.kind === 'blocked' || result.kind === 'done' ? result.message : 'Serve una scelta prima di salvare.' };
    if ((result.state as { world?: string }).world !== seen) {
      return { outcome: 'changed', message: 'Mentre guardavi è cambiato qualcosa nel gestionale (saldo, ricette o piano): non ho salvato. Ricarico la simulazione aggiornata.' };
    }
    const receipt = await applyWrite(PLAN_CHECK, result.resolved, role, ctx);
    return { outcome: 'applied', lines: receipt.lines, planId: await planIdFor(payload.planDate) };
  } catch (error) {
    return { outcome: 'closed', message: reason(error) };
  }
}
