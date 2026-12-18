// =============================================================================
// modules/whatsapp/site.ts — le proposte del canale viste e chiuse DAL SITO.
//
// Una proposta nata in chat è una riga di `whatsapp_proposals`: il sito mostra
// quella stessa riga, nello stesso stato, a chi l'ha aperta. Confermarla da qui
// passa dalla stessa presa in carico della chat (settle.ts): chi arriva secondo
// — il pulsante in chat o quello del sito — trova l'esito già scritto. La
// scrittura gira con la sessione del sito (ruolo corrente, nessun claim di
// canale), con la stessa chiave: lo stesso fatto converge sullo stesso id.
//
// Limite dichiarato: il file originale di una foto o di un PDF resta nella chat;
// le azioni che devono riallegarlo si confermano da lì.
// =============================================================================
import 'server-only';
import { BusinessRuleError, NotFoundError } from '@/lib/errors';
import { requireSession } from '@/modules/identity/service';
import { z } from 'zod';
import { needsOriginalFile } from './site-link';
import { loadCatalog } from './catalog';
import { WRITERS, type ActionContext, type SourceMedia } from './contract';
import { romeDay } from './language';
import { summaryText, uncertainOutcome } from './render';
import * as repo from './repository';
import { UNCERTAIN, isInterrupted, recoverProposal, settleProposal, type ContextFor, type StoredPayload } from './settle';

const PROPOSAL_TTL_MS = 30 * 60 * 1000;
/** Bozza nata nell'app (098): vale un turno, come in site-simulation.ts. */
const APP_DRAFT_TTL_MS = 12 * 60 * 60 * 1000;

export interface SiteProposal {
  id: string;
  revision: number;
  actionId: string;
  title: string;
  lines: string[];
  notes: string[];
  confirmLabel: string;
  /** `applying` = conferma partita e non ancora chiusa: il sito offre la verifica dell'esito. */
  status: 'open' | 'applying';
  createdAt: string;
  expiresAt: string;
  /** `app`: bozza nata nell'app (098), non ancora in una chat. */
  where: 'chat' | 'app';
  original?: string;
}

export type SiteOutcome =
  | { outcome: 'applied'; lines: string[] }
  /** Il gestionale è cambiato: questo è il riepilogo aggiornato, da riconfermare. */
  | { outcome: 'changed'; proposal: SiteProposal }
  | { outcome: 'pending'; message: string }
  /** Già chiusa altrove, scaduta, rifiutata o non riuscita: `message` dice quale. */
  | { outcome: 'closed'; message: string };

// Le pratiche già archiviate (receipts.practice) si possono invece confermare qui.
const originalNeeded = (p: repo.ProposalRow) => needsOriginalFile(p.action_id, !!p.source_event_id);
const originalLabel = (p: repo.ProposalRow) => p.whatsapp_links?.channel === 'telegram' ? 'Telegram'
  : p.whatsapp_links?.channel === 'whatsapp' ? 'WhatsApp' : 'chat';

const view = (p: repo.ProposalRow): SiteProposal => {
  const stored = p.payload as unknown as StoredPayload;
  return {
    id: p.id, revision: p.revision, actionId: p.action_id,
    ...(originalNeeded(p) ? { original: originalLabel(p) } : {}),
    title: stored.title ?? p.summary.split('\n')[0], lines: stored.lines ?? p.summary.split('\n').slice(1), notes: stored.notes ?? [],
    confirmLabel: stored.confirmLabel ?? 'Conferma', status: p.status === 'applying' ? 'applying' : 'open',
    createdAt: p.created_at, expiresAt: p.expires_at, where: p.link_id ? 'chat' : 'app',
  };
};

const CLOSED: Partial<Record<repo.ProposalStatus, string>> = {
  applied: 'Già fatto dalla chat: non viene ripetuto.',
  applying: 'La conferma è in corso: tra un momento vedi l\'esito.',
  cancelled: 'Questa proposta era stata annullata.',
  expired: 'Questa proposta è scaduta: riscrivi la richiesta.',
  revoked: 'Il collegamento della chat è stato revocato: questa proposta non vale più.',
  superseded: 'Questa proposta è stata sostituita da un riepilogo più recente.',
};
const closedMessage = (p: repo.ProposalRow | null): string => {
  if (!p) return 'Questa proposta non c\'è più.';
  if (p.status === 'applied') return ['Già fatto: non viene ripetuto.', ...(p.receipt?.lines ?? [])].join('\n');
  if (p.status === 'failed' && uncertainOutcome(p.error)) return UNCERTAIN;
  if (p.status === 'failed') return `Questa operazione non è andata a buon fine${p.error ? `: ${p.error}` : ''}.`;
  return CLOSED[p.status] ?? 'Questa proposta non è più valida.';
};

/** Le proposte di scrittura che la persona ha aperte in chat, come le vede lì. */
export async function listMyProposals(): Promise<SiteProposal[]> {
  const session = await requireSession();
  return (await repo.listMemberProposals(session.userId, session.organizationId)).map(view);
}

async function personalWrite(id: string, session: { userId: string; organizationId: string }) {
  const proposal = await repo.getProposal(id);
  // Solo chi l'ha aperta, nella sua organizzazione: una proposta altrui «non esiste».
  return proposal?.user_id === session.userId && proposal.organization_id === session.organizationId && proposal.kind === 'write'
    ? proposal : null;
}

export type LinkedProposal =
  | { kind: 'open'; proposal: SiteProposal; changed: boolean; canWrite: boolean }
  | { kind: 'notice' | 'receipt'; lines: string[] };

const linkParams = z.object({ id: z.string().uuid(), revision: z.string().regex(/^\d{1,6}$/u) });

/** Un vecchio link resta legato alla stessa riga anche quando esce dalle cinque ricevute recenti.
 * La revisione nel link serve solo ad avvisare. L'azione richiede quella riletta e un tocco esplicito. */
export async function readLinkedProposal(id: unknown, revision: unknown): Promise<LinkedProposal> {
  const session = await requireSession();
  const input = linkParams.safeParse({ id, revision });
  const p = input.success ? await personalWrite(input.data.id, session) : null;
  if (!p) return { kind: 'notice', lines: ['Proposta non disponibile. Controlla di aver aperto il link con lo stesso account della chat.'] };
  if (p.status !== 'open' && p.status !== 'applying') {
    return { kind: p.status === 'applied' ? 'receipt' : 'notice', lines: closedMessage(p).split('\n') };
  }
  if (p.status === 'open' && !(Date.parse(p.expires_at) > Date.now())) {
    return { kind: 'notice', lines: [CLOSED.expired!] };
  }
  if (p.pending || originalNeeded(p)) {
    return { kind: 'notice', lines: [p.status === 'applying'
      ? 'Conferma in corso. Controlla l’esito nella chat originale.'
      : 'Riprendi la richiesta nella chat originale.'] };
  }
  return { kind: 'open', proposal: view(p), changed: p.revision !== Number(revision), canWrite: WRITERS.includes(session.role) };
}

async function own(id: string): Promise<{ proposal: repo.ProposalRow; role: string; contextFor: ContextFor }> {
  const session = await requireSession();
  const proposal = await personalWrite(id, session);
  if (!proposal) throw new NotFoundError('Proposta');
  const now = new Date();
  const catalog = await loadCatalog();
  const contextFor: ContextFor = async (requestKey, sourceEventId): Promise<ActionContext> => ({
    today: romeDay(now), now, userId: session.userId, organizationId: session.organizationId, catalog,
    channel: proposal.whatsapp_links?.channel, source: await sourceOf(proposal, sourceEventId), requestKey,
  });
  return { proposal, role: session.role, contextFor };
}

async function sourceOf(proposal: repo.ProposalRow, eventId: string | null): Promise<SourceMedia | null> {
  if (!eventId) return null;
  const event = await repo.getEvent(eventId);
  // Un media acquisito ma non ancora letto (Telegram: `transcript.acquired` senza testo) non è una sorgente.
  if (!event || event.link_id !== proposal.link_id || !event.media_id || typeof event.transcript?.text !== 'string') return null;
  const transcript = event.transcript as unknown as { text: string; issues?: SourceMedia['issues'] };
  return {
    eventId: event.id, text: transcript.text, issues: transcript.issues ?? [], sha256: event.media_sha256 ?? null,
    async file() { throw new BusinessRuleError('Il file originale è nella chat: questa operazione si conferma da lì.'); },
  };
}

export async function confirmFromSite(id: string, revision: number): Promise<SiteOutcome> {
  const { proposal, role, contextFor } = await own(id);
  if (originalNeeded(proposal) && (proposal.status === 'open' || proposal.status === 'applying')) {
    if (proposal.status === 'applying') return { outcome: 'pending', message: 'Conferma in corso. Controlla l’esito nella chat con il file originale.' };
    if (!(Date.parse(proposal.expires_at) > Date.now())) return { outcome: 'closed', message: CLOSED.expired! };
    return { outcome: 'closed', message: 'Riprendi la conferma nella chat con il file originale.' };
  }
  if (proposal.status === 'applying') {
    // Conferma rimasta a metà (anche partita dalla chat): se ne verifica l'esito, senza un secondo effetto.
    if (!isInterrupted(proposal, new Date())) return { outcome: 'pending', message: CLOSED.applying! };
    const recovered = await recoverProposal(proposal, role, contextFor);
    if (recovered.outcome === 'applied') return { outcome: 'applied', lines: ['Verificato: è registrata, una volta sola.', ...recovered.receipt.lines] };
    if (recovered.outcome === 'failed') return { outcome: 'closed', message: recovered.message };
    if (recovered.outcome === 'uncertain' && ['inventory.count', 'inventory.waste'].includes(proposal.action_id)) {
      return { outcome: 'pending', message: 'Esito da verificare. Controlla il registro dei movimenti prima di riprovare. Non invierò un altro movimento.' };
    }
    if (recovered.outcome === 'uncertain') return { outcome: 'closed', message: 'L\'operazione risulta avviata ma senza un esito verificabile da qui: controlla il registro prima di riprovare.' };
    if (recovered.outcome === 'again') return { outcome: 'pending', message: 'Non riesco ancora a verificare l\'esito per un problema tecnico: riprova tra poco. Nulla viene registrato due volte.' };
    return { outcome: 'closed', message: closedMessage(await repo.getProposal(id)) };
  }
  if (proposal.status !== 'open' || proposal.pending) return { outcome: 'closed', message: closedMessage(proposal) };
  if (proposal.revision !== revision) return { outcome: 'changed', proposal: view(proposal) };

  const settled = await settleProposal(proposal, role, contextFor);
  switch (settled.outcome) {
    case 'applied': {
      const resume = proposal.action_id === 'recipes.set_yield' && (proposal.payload as unknown as StoredPayload).frame?.kind === 'plan';
      return { outcome: 'applied', lines: resume
        ? [...settled.receipt.lines, 'Per rivedere le dosi prima di salvare il piano, scrivi «Riprendi piano» nella chat di partenza.']
        : settled.receipt.lines };
    }
    case 'taken': return settled.current?.status === 'applying'
      ? { outcome: 'pending', message: CLOSED.applying! }
      : { outcome: 'closed', message: closedMessage(settled.current) };
    case 'unconfirmed': return { outcome: 'pending', message: settled.message };
    case 'changed': {
      const { claimed, stored, prepared } = settled;
      const from = { status: 'applying' as const, revision: claimed.revision };
      if (prepared.result.kind === 'ready') {
        // Stessa riga, revisione nuova: il pulsante del vecchio riepilogo (in chat e qui) non vale più.
        const next: StoredPayload = {
          draft: stored.draft, frame: stored.frame, notes: stored.notes ?? [], title: prepared.result.title, lines: prepared.result.lines, confirmLabel: prepared.result.confirmLabel, ddt: prepared.result.ddt,
          ...(prepared.result.sim ? { sim: prepared.result.sim, origin: 'site' as const } : {}),
        };
        const reopened = await repo.transitionProposal(claimed.id, from, {
          status: 'open', revision: claimed.revision + 1, payload: next, summary: summaryText(prepared.result.title, prepared.result.lines),
          pending: null, fingerprint: prepared.fingerprint, expires_at: new Date(Date.now() + (claimed.link_id ? PROPOSAL_TTL_MS : APP_DRAFT_TTL_MS)).toISOString(),
        });
        if (reopened) return { outcome: 'changed', proposal: view(reopened) };
        return { outcome: 'closed', message: closedMessage(await repo.getProposal(id)) };
      }
      await repo.transitionProposal(claimed.id, from, { status: 'superseded' });
      const why = prepared.result.kind === 'blocked' || prepared.result.kind === 'done' ? prepared.result.message : 'Serve un chiarimento: riscrivi la richiesta in chat.';
      return { outcome: 'closed', message: `Dopo il riepilogo qualcosa è cambiato nel gestionale: non è stato applicato nulla. ${why}` };
    }
    default: return { outcome: 'closed', message: settled.message };
  }
}

export async function cancelFromSite(id: string, revision: number): Promise<SiteOutcome> {
  const { proposal } = await own(id);
  const cancelled = proposal.status === 'open' ? await repo.transitionProposal(id, { status: 'open', revision }, { status: 'cancelled' }) : null;
  return { outcome: 'closed', message: cancelled ? 'Annullata: nessuna operazione eseguita.' : closedMessage(await repo.getProposal(id)) };
}
