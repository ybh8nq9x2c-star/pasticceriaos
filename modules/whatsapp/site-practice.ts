// =============================================================================
// modules/whatsapp/site-practice.ts — «Registra questo DDT» dal pannello della pratica (100).
//
// Stessa azione della chat (`receipts.practice`, handlers/practice.ts): la stessa anteprima, gli stessi controlli
// del server e lo stesso comando di registrazione per documento (`receive_delivery_note` con `document_id`). Il
// pannello mostra l'anteprima calcolata adesso e ne tiene l'impronta; al tocco l'anteprima si rifà:
//   • diversa da quella vista (residuo dell'ordine cambiato, un collega ha caricato…) → nessuna scrittura, la pagina
//     mostra la ripartizione aggiornata e serve un altro tocco;
//   • uguale → si conferma con la presa in carico condivisa (`confirmFromSite`). Se in chat la stessa persona ha
//     aperto lo stesso riepilogo (stessa impronta) si conferma QUELLA riga: il vecchio pulsante in chat trova
//     «Già fatto» con la ricevuta. Altrimenti nasce una bozza dell'app (098, senza chat) e si conferma subito.
// Due conferme insieme (sito e chat) passano dallo stesso database: la seconda trova lo stato cambiato (P0290) e
// rilegge l'anteprima, che dice «già registrata». Nessuna lettura AI: la pratica è già letta.
// «Conferma intero ricevimento» resta un'altra azione (complete_purchase_receipt), distinta.
// =============================================================================
import 'server-only';
import { ZodError } from 'zod';
import { AppError } from '@/lib/errors';
import { requireSession } from '@/modules/identity/service';
import { loadCatalog } from './catalog';
import type { ActionContext } from './contract';
import { PRACTICE, type PracticePayload } from './handlers/practice';
import { romeDay } from './language';
import { ActionRefused, previewWrite } from './registry';
import { summaryText } from './render';
import * as repo from './repository';
import type { StoredPayload } from './settle';
import { confirmFromSite } from './site';

/** Una bozza dell'app vale un turno, come quelle della simulazione (098). */
const APP_DRAFT_TTL_MS = 12 * 60 * 60 * 1000;

export interface PracticePreview {
  title: string;
  lines: string[];
  confirmLabel: string;
  /** Impronta di ciò che la pagina mostra: la conferma la ricontrolla. */
  seen: string;
}

export type PracticePreviewOutcome =
  | { outcome: 'ready'; preview: PracticePreview }
  /** Non c'è nulla da registrare da qui (domande aperte, già registrata…): il messaggio dice perché. */
  | { outcome: 'not_ready'; message: string };

export type RegisterOutcome =
  | { outcome: 'applied'; lines: string[] }
  /** Il gestionale è cambiato dopo l'anteprima: nessuna scrittura, questa è quella di adesso. */
  | { outcome: 'changed'; preview: PracticePreview; message: string }
  | { outcome: 'closed'; message: string };

async function contextFor(requestKey: string): Promise<{ userId: string; organizationId: string; role: string; ctx: ActionContext }> {
  const session = await requireSession();
  const now = new Date();
  return {
    userId: session.userId, organizationId: session.organizationId, role: session.role,
    ctx: { today: romeDay(now), now, userId: session.userId, organizationId: session.organizationId, catalog: await loadCatalog(), source: null, requestKey },
  };
}

function reason(error: unknown): string {
  if (error instanceof ActionRefused || error instanceof AppError) return error.message;
  if (error instanceof ZodError) return 'I dati della pratica non sono validi: ricarica la pagina.';
  throw error;
}

const payloadOf = (receiptId: string, documentId: string | null): PracticePayload => ({ receiptId, ...(documentId ? { documentId } : {}) } as PracticePayload);

/** L'anteprima di «Registra carico» per questo DDT, come in chat. Sola lettura: nessuna riga nasce da qui. */
async function prepare(receiptId: string, documentId: string | null, requestKey: string) {
  const who = await contextFor(requestKey);
  const prepared = await previewWrite(PRACTICE, payloadOf(receiptId, documentId), who.role, who.ctx);
  const r = prepared.result;
  // Solo il riepilogo del carico (non le domande, non «completa i prezzi»): `resolved.kind === 'post'`.
  if (r.kind === 'ready' && (r.resolved as { kind?: string }).kind === 'post' && prepared.fingerprint) {
    return { who, prepared, preview: { title: r.title, lines: r.lines, confirmLabel: r.confirmLabel, seen: prepared.fingerprint } as PracticePreview };
  }
  const message = r.kind === 'blocked' || r.kind === 'done' ? r.message
    : r.kind === 'ask' ? `Prima della registrazione manca una risposta: ${r.question}`
    : 'Prima della registrazione manca una scelta: completala in chat con «riprendi DDT».';
  return { who, prepared, preview: null, message };
}

export async function practicePreview(receiptId: string, documentId: string | null): Promise<PracticePreviewOutcome> {
  try {
    const out = await prepare(receiptId, documentId, crypto.randomUUID());
    return out.preview ? { outcome: 'ready', preview: out.preview } : { outcome: 'not_ready', message: out.message! };
  } catch (error) {
    return { outcome: 'not_ready', message: reason(error) };
  }
}

/**
 * «Registra questo DDT»: `seen` è l'impronta dell'anteprima mostrata, `requestKey` resta lo stesso per la pagina
 * (il secondo tocco ritrova la stessa bozza e il suo esito, nessun secondo carico).
 */
export async function registerPracticeFromSite(receiptId: string, documentId: string | null, seen: string, requestKey: string): Promise<RegisterOutcome> {
  const session = await requireSession();
  // Stessa pagina, secondo tocco: la bozza c'è già e ha il suo esito.
  const again = await repo.findMemberProposalByRequestKey(session.userId, session.organizationId, requestKey);
  if (again) {
    if (again.action_id !== PRACTICE) return { outcome: 'closed', message: 'Questa pagina è scaduta: ricaricala.' };
    if (again.status === 'applied') return { outcome: 'applied', lines: ['Già registrato: nessun secondo carico.', ...(again.receipt?.lines ?? [])] };
  }
  let out;
  try { out = await prepare(receiptId, documentId, requestKey); } catch (error) { return { outcome: 'closed', message: reason(error) }; }
  if (!out.preview) return { outcome: 'closed', message: out.message! };
  if (out.preview.seen !== seen) {
    return { outcome: 'changed', preview: out.preview, message: 'Dopo l\'anteprima il gestionale è cambiato (residuo dell\'ordine o righe della pratica): non ho registrato nulla. Questa è la ripartizione di adesso.' };
  }
  const r = out.prepared.result as Extract<typeof out.prepared.result, { kind: 'ready' }>;
  // Lo stesso riepilogo aperto in chat dalla stessa persona: si conferma quella riga (il pulsante in chat dirà «Già fatto»).
  const mine = await repo.listMemberProposals(session.userId, session.organizationId);
  const ofThis = (p: repo.ProposalRow) => {
    const pp = (p.payload as unknown as StoredPayload).draft?.payload as { receiptId?: string; documentId?: string | null } | undefined;
    return p.action_id === PRACTICE && pp?.receiptId === receiptId && (pp?.documentId ?? null) === documentId;
  };
  // Una conferma dello stesso DDT già in corso (in chat o da un'altra pagina): se ne attende l'esito, non se ne parte una seconda.
  const running = mine.find((p) => p.status === 'applying' && ofThis(p));
  if (running) {
    // Se è ferma da troppo, `confirmFromSite` ne verifica l'esito (recupero condiviso) senza un secondo effetto.
    let out;
    try { out = await confirmFromSite(running.id, running.revision); } catch (error) { return { outcome: 'closed', message: reason(error) }; }
    if (out.outcome === 'applied') return { outcome: 'applied', lines: out.lines };
    const message = out.outcome === 'closed' ? out.message : 'La registrazione di questo DDT è già in corso: ricarica tra un momento per vedere l\'esito.';
    return { outcome: 'closed', message: /in corso/u.test(message) ? 'La registrazione di questo DDT è già in corso (dalla chat o da un\'altra pagina): ricarica tra un momento per vedere l\'esito.' : message };
  }
  const same = mine.find((p) => p.status === 'open' && p.fingerprint === seen && ofThis(p));
  let row = same ?? (again?.status === 'open' && again.fingerprint === seen ? again : null);
  const ours = !same;
  if (!row) {
    const stored: StoredPayload = {
      draft: { actionId: PRACTICE, payload: payloadOf(receiptId, documentId) }, frame: null, notes: [],
      title: r.title, lines: r.lines, confirmLabel: r.confirmLabel, origin: 'site',
    } as unknown as StoredPayload;
    row = await repo.insertProposal({
      organizationId: session.organizationId, linkId: null, userId: session.userId, kind: 'write', actionId: PRACTICE,
      payload: stored, summary: summaryText(r.title, r.lines), fingerprint: seen, expiresAt: new Date(Date.now() + APP_DRAFT_TTL_MS).toISOString(), requestKey,
    });
  }
  let settled;
  try { settled = await confirmFromSite(row.id, row.revision); } catch (error) { return { outcome: 'closed', message: reason(error) }; }
  if (settled.outcome === 'applied') return { outcome: 'applied', lines: settled.lines };
  if (settled.outcome === 'changed') {
    // La bozza dell'app riaperta con la revisione nuova non serve: la pagina rifà l'anteprima e il tocco la ricrea.
    if (ours) await repo.transitionProposal(settled.proposal.id, { status: 'open', revision: settled.proposal.revision, unlinked: true }, { status: 'superseded' });
    const fresh = await prepare(receiptId, documentId, requestKey).catch(() => null);
    if (fresh?.preview) return { outcome: 'changed', preview: fresh.preview, message: 'Il gestionale è cambiato proprio adesso: non ho registrato nulla. Questa è la ripartizione di adesso.' };
    return { outcome: 'closed', message: fresh?.message ?? 'La pratica è cambiata: ricarica la pagina.' };
  }
  return { outcome: 'closed', message: settled.message };
}
