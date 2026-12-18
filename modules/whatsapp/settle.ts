// =============================================================================
// modules/whatsapp/settle.ts — la CONFERMA di una proposta e il recupero di una
// conferma rimasta a metà. Una sola implementazione per la chat (engine.ts) e
// per il sito (site.ts): chi conferma per primo prende la proposta, l'altro
// trova l'esito già scritto.
//
//   presa in carico atomica (open → applying, stessa revisione)
//   → stato del gestionale RILETTO adesso, con i permessi di ADESSO
//   → impronta uguale al riepilogo? altrimenti nulla si applica
//   → valori in partenza salvati nella proposta
//   → servizio di dominio con la chiave della proposta
//   → ricevuta salvata
//
// Se il processo si ferma fra la scrittura e la ricevuta:
//   • azione idempotente (il servizio riconosce la chiave): si ripete con gli
//     STESSI valori e la STESSA chiave → stesso esito, nessun secondo effetto;
//   • altre azioni: esito incerto, detto una volta, mai ripetuto da soli.
// =============================================================================
import 'server-only';
import { ZodError } from 'zod';
import { AppError } from '@/lib/errors';
import type { ActionContext, DdtCard, Receipt, SimulationView } from './contract';
import { isTechnical, logTechnical } from './errors';
import type { Draft, Frame } from './frames';
import { ACTIONS, ActionRefused, FORBIDDEN_REPLY, applyWrite, channelRule, previewWrite, userMessage, type Prepared } from './registry';
import * as repo from './repository';

async function closePreviousMenu(proposal: repo.ProposalRow, resolved: unknown) {
  if (!resolved || typeof resolved !== 'object') return;
  const { orderId, id } = resolved as Record<string, unknown>;
  const quote = proposal.action_id === 'quotes.decide';
  if (!quote && proposal.action_id !== 'bookings.payment') return;
  const target = quote ? id : orderId;
  if (typeof target !== 'string') return;
  try {
    await repo.supersedeMenus(proposal.user_id, proposal.organization_id, quote ? 'quotes.query' : 'bookings.balance', target, proposal.updated_at);
  } catch (error) {
    // La ricevuta è già salvata. Un errore di pulizia non deve indurre a ripetere l'incasso.
    logTechnical('chiusura menu', proposal.action_id, error);
  }
}

export interface StoredPayload {
  interpretationVersion?: number;
  draft: Draft | null; frame: Frame | null; notes: string[]; title?: string; lines?: string[]; confirmLabel?: string;
  /** Simulazione del piano (production.plan_check): pulsanti, calcolo e domanda di «Modifica quantità». */
  sim?: SimulationView;
  ddt?: DdtCard;
  /** Chi ha prodotto l'ultima revisione: 'site' = cambiata nell'app, i pulsanti in chat sono di una versione vecchia. */
  origin?: 'chat' | 'site';
  /** Valori `resolved` consegnati al servizio alla conferma: servono al recupero dopo un'interruzione. */
  applying?: unknown;
  /** Esito non ripetibile, da verificare manualmente. */
  manualReview?: boolean;
  /** L'applicazione è terminata senza un esito leggibile: il recupero può partire subito. */
  interrupted?: boolean;
}

export type ContextFor = (requestKey: string, sourceEventId: string | null) => Promise<ActionContext>;

export type Settled =
  /** Qualcun altro (un secondo tap, il sito, la chat) l'ha già presa: `current` è lo stato di adesso. */
  | { outcome: 'taken'; current: repo.ProposalRow | null }
  | { outcome: 'refused'; message: string }
  /** Il gestionale è cambiato dopo il riepilogo: la proposta è ANCORA in carico al chiamante, che decide come ripresentarla. */
  | { outcome: 'changed'; claimed: repo.ProposalRow; stored: StoredPayload; prepared: Prepared }
  | { outcome: 'applied'; receipt: Receipt }
  | { outcome: 'failed'; message: string }
  /** Azione idempotente senza esito leggibile: resta in carico, la verifica il recupero. */
  | { outcome: 'unconfirmed'; message: string };

export const UNCONFIRMED = 'Non ho ancora la conferma dell\'esito. Lo verifico io al tuo prossimo messaggio: l\'operazione non viene registrata due volte.';
export const UNCERTAIN = 'Per un problema tecnico non ho la certezza dell\'esito. Controlla nel sito prima di riprovare: non ripeto l\'operazione da solo.';

export function refusal(error: unknown): string {
  const rule = channelRule(error);
  if (rule) return FORBIDDEN_REPLY[rule];
  if (error instanceof ActionRefused) return error.message;
  // Un guasto del database non è un motivo da riferire: ha la frase del problema tecnico.
  if ((error instanceof AppError || error instanceof ZodError) && !isTechnical(error)) return `Non posso prepararlo: ${userMessage(error)}`;
  return 'Per un problema tecnico non sono riuscito a leggere il gestionale. Non ho preparato nulla: riprova tra poco.';
}

/**
 * «Conosciuto» = il gestionale ha detto di no, quindi l'operazione NON è avvenuta. Un guasto del
 * database arriva incartato come errore dell'app ma non dice questo: la risposta può non essere
 * mai arrivata. Segue la strada degli errori tecnici (esito non certo, recupero con la chiave).
 */
const isKnown = (error: unknown) => channelRule(error) !== null || ((error instanceof AppError || error instanceof ZodError) && !isTechnical(error));
const isIdempotent = (actionId: string, resolved: unknown) => {
  const action = ACTIONS.get(actionId);
  return action?.kind === 'write' && (typeof action.idempotent === 'function'
    ? action.idempotent(resolved) : action.idempotent === true);
};

// Il vecchio testo può aver perso segno, unità o identità. La stessa anteprima
// ricalcolata sul payload già sbagliato non lo renderebbe sicuro.
export function legacyInterpretation(p: repo.ProposalRow): boolean {
  const data = p.payload as { origin_event_id?: string; interpretationVersion?: number };
  return p.status === 'open' && !!data?.origin_event_id && data.interpretationVersion !== 2 &&
    /^(?:inventory\.(?:count|waste)|receipts\.|documents\.|production\.(?:quick_produce|output_actual|plan_set)|bookings\.create|counter\.)/u.test(p.action_id);
}
export const REENTER = 'Questa proposta precede l’aggiornamento dei controlli. Riscrivi la richiesta per verificare prodotto e quantità.';

export async function settleProposal(proposal: repo.ProposalRow, role: string, contextFor: ContextFor): Promise<Settled> {
  if (legacyInterpretation(proposal)) {
    const retired = await repo.transitionProposal(proposal.id, { status: 'open', revision: proposal.revision }, { status: 'superseded' });
    return retired ? { outcome: 'refused', message: REENTER } : { outcome: 'taken', current: await repo.getProposal(proposal.id) };
  }
  // Presa in carico atomica: un secondo tap, una riconsegna o l'altra superficie non passano di qui.
  const claimed = await repo.transitionProposal(proposal.id, { status: 'open', revision: proposal.revision, notExpired: true }, { status: 'applying' });
  if (!claimed) return { outcome: 'taken', current: await repo.getProposal(proposal.id) };
  const stored = claimed.payload as unknown as StoredPayload;
  const from = { status: 'applying' as const, revision: claimed.revision };
  if (!stored.draft) {
    await repo.transitionProposal(claimed.id, from, { status: 'failed', error: 'proposta senza dati' });
    return { outcome: 'refused', message: 'Questa proposta non è valida: riscrivimi la richiesta.' };
  }
  const ctx = await contextFor(claimed.request_key, claimed.source_event_id);

  // Stato corrente del gestionale, riletto adesso.
  let prepared: Prepared;
  try {
    prepared = await previewWrite(claimed.action_id, stored.draft.payload, role, ctx);
  } catch (error) {
    logTechnical('rilettura alla conferma', claimed.action_id, error);
    await repo.transitionProposal(claimed.id, from, { status: 'failed', error: refusal(error) });
    return { outcome: 'refused', message: refusal(error) };
  }
  if (prepared.result.kind !== 'ready' || prepared.fingerprint !== claimed.fingerprint) return { outcome: 'changed', claimed, stored, prepared };

  // I valori che partono verso il servizio restano scritti nella proposta: se il processo si ferma fra
  // la scrittura e la ricevuta, il recupero riparte da QUESTI, non da un'anteprima rifatta a cose fatte.
  const staged = await repo.transitionProposal(claimed.id, { ...from, beforeDispatch: true }, {
    payload: { ...stored, applying: prepared.result.resolved } satisfies StoredPayload,
  });
  if (!staged) return { outcome: 'taken', current: await repo.getProposal(claimed.id) };
  let receipt: Receipt;
  try {
    receipt = await applyWrite(claimed.action_id, prepared.result.resolved, role, ctx);
  } catch (error) {
    if (isKnown(error)) {
      const message = channelRule(error) ? FORBIDDEN_REPLY[channelRule(error)!] : `Non fatto: ${userMessage(error)}`;
      const refused = await repo.transitionProposal(claimed.id, from, { status: 'failed', error: message });
      if (refused?.status !== 'failed') return { outcome: 'taken', current: refused ?? await repo.getProposal(claimed.id) };
      return { outcome: 'failed', message };
    }
    console.error('[whatsapp] applicazione fallita', { proposal: claimed.id, action: claimed.action_id, error: error instanceof Error ? error.name : 'unknown', ...(isTechnical(error) ? { code: (error as { pgCode?: string }).pgCode || 'senza_codice' } : {}) });
    if (isIdempotent(claimed.action_id, prepared.result.resolved)) {
      // La scrittura può essere avvenuta: resta in carico e il recupero la verifica con la stessa chiave.
      await repo.transitionProposal(claimed.id, from, { payload: { ...stored, applying: prepared.result.resolved, interrupted: true } satisfies StoredPayload });
      return { outcome: 'unconfirmed', message: UNCONFIRMED };
    }
    await repo.transitionProposal(claimed.id, from, {
      payload: { ...stored, applying: prepared.result.resolved, manualReview: true }, error: UNCERTAIN,
    });
    return { outcome: 'unconfirmed', message: UNCERTAIN };
  }
  // Il dominio ha già risposto. Un errore nel salvataggio della ricevuta non è un rifiuto.
  try {
    const saved = await saveReceipt(claimed, receipt, prepared.result.resolved);
    return saved ? { outcome: 'applied', receipt } : { outcome: 'taken', current: await repo.getProposal(claimed.id) };
  } catch (error) {
    logTechnical('ricevuta', claimed.action_id, error);
    return { outcome: 'unconfirmed', message: isIdempotent(claimed.action_id, prepared.result.resolved) ? UNCONFIRMED : UNCERTAIN };
  }
}

async function saveReceipt(proposal: repo.ProposalRow, receipt: Receipt, resolved: unknown) {
  const saved = await repo.transitionProposal(proposal.id, { status: 'applying', revision: proposal.revision },
    {
      status: 'applied', receipt, error: null, applied_at: new Date().toISOString(),
      payload: { ...(proposal.payload as unknown as StoredPayload), applying: resolved, manualReview: undefined, interrupted: undefined } satisfies StoredPayload,
    });
  if (saved) await closePreviousMenu(saved, resolved);
  return saved;
}

/** Dopo quanto una proposta ferma «in applicazione» si considera interrotta (un'applicazione dura pochi secondi). */
export const INTERRUPTED_AFTER_MS = 45_000;

export const isInterrupted = (proposal: repo.ProposalRow, now: Date, afterMs: number = INTERRUPTED_AFTER_MS): boolean =>
  proposal.status === 'applying'
  && ((proposal.payload as unknown as StoredPayload).manualReview === true
    || (proposal.payload as unknown as StoredPayload).interrupted === true
    || now.getTime() - new Date(proposal.updated_at ?? proposal.created_at).getTime() > afterMs);

export type Recovered =
  | { outcome: 'applied'; receipt: Receipt }
  /** Nessun nuovo invio senza prova che sia sicuro. */
  | { outcome: 'uncertain' }
  | { outcome: 'failed'; message: string }
  /** Ancora un problema tecnico: resta in carico, si riprova al prossimo passaggio. */
  | { outcome: 'again' }
  /** Nel frattempo l'ha chiusa qualcun altro. */
  | { outcome: 'taken' };

/**
 * Risposta persa o processo interrotto fra la scrittura e la ricevuta. I permessi sono
 * quelli di ADESSO: un mittente declassato non recupera una scrittura.
 */
export async function recoverProposal(proposal: repo.ProposalRow, role: string, contextFor: ContextFor): Promise<Recovered> {
  const from = { status: 'applying' as const, revision: proposal.revision };
  const stored = proposal.payload as unknown as StoredPayload;
  if (stored.applying === undefined) {
    const stopped = await repo.transitionProposal(proposal.id, { ...from, beforeDispatch: true },
      { status: 'failed', error: 'esito non confermato' });
    return stopped ? { outcome: 'uncertain' } : { outcome: 'taken' };
  }
  const stock = proposal.action_id === 'inventory.count' || proposal.action_id === 'inventory.waste';
  if (stored.manualReview && !stock) return { outcome: 'uncertain' };
  if (!isIdempotent(proposal.action_id, stored.applying)) {
    // Il primo processo potrebbe essere ancora attivo. Lasciargli salvare la ricevuta.
    const pending = await repo.transitionProposal(proposal.id, from, {
      payload: { ...stored, manualReview: true }, error: UNCERTAIN,
    });
    return pending ? { outcome: 'uncertain' } : { outcome: 'taken' };
  }
  // Una sola ripresa può reinviare un comando interrotto. Una rilettura tardiva può
  // solo verificarlo. Se manca la chiave il primo processo potrebbe ancora scrivere.
  const retry = stock && !stored.manualReview && stored.interrupted === true;
  if (retry && !await repo.transitionProposal(proposal.id, { ...from, interrupted: true }, {
    payload: { ...stored, interrupted: false },
  })) return { outcome: 'taken' };
  let receipt: Receipt;
  try {
    const ctx = await contextFor(proposal.request_key, proposal.source_event_id);
    receipt = await applyWrite(proposal.action_id, stored.applying, role, { ...ctx, recovering: retry ? 'retry' : 'inspect' });
  } catch (error) {
    if (stock && !retry) {
      // Conservare la possibilità di ricevere l'esito del primo processo. Nessun invio.
      if (stored.manualReview) return { outcome: 'uncertain' };
      const pending = await repo.transitionProposal(proposal.id, { ...from, inspecting: true }, {
        payload: { ...stored, manualReview: true, interrupted: false }, error: UNCERTAIN,
      });
      return pending ? { outcome: 'uncertain' } : { outcome: 'taken' };
    }
    if (stock && await repo.hasStockCommand(proposal)) {
      await repo.transitionProposal(proposal.id, from, {
        payload: { ...stored, interrupted: false, manualReview: true }, error: UNCERTAIN,
      });
      return { outcome: 'uncertain' };
    }
    if (!isKnown(error) && !(error instanceof ActionRefused)) {
      if (retry) await repo.transitionProposal(proposal.id, from, { payload: stored });
      console.error('[whatsapp] recupero fallito', { proposal: proposal.id, action: proposal.action_id, error: error instanceof Error ? error.name : 'unknown', ...(isTechnical(error) ? { code: (error as { pgCode?: string }).pgCode || 'senza_codice' } : {}) });
      return { outcome: 'again' };
    }
    const message = `Un'operazione rimasta senza risposta non risulta registrata: ${channelRule(error) ? FORBIDDEN_REPLY[channelRule(error)!] : error instanceof ActionRefused ? error.message : userMessage(error)}`;
    const refused = await repo.transitionProposal(proposal.id, from, { status: 'failed', error: message });
    return refused?.status === 'failed' ? { outcome: 'failed', message } : { outcome: 'taken' };
  }
  try {
    const saved = await saveReceipt(proposal, receipt, stored.applying);
    return saved ? { outcome: 'applied', receipt } : { outcome: 'taken' };
  } catch (error) {
    logTechnical('ricevuta', proposal.action_id, error);
    return { outcome: 'again' };
  }
}
