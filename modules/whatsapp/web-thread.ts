// =============================================================================
// modules/whatsapp/web-thread.ts — dagli eventi di una conversazione ai messaggi del pannello. PURO.
//
// La chat dell'agente nel sito non ha una tabella propria: la conversazione sono gli eventi del collegamento
// `web` (`whatsapp_events`), ognuno con ciò che la persona ha mandato e la risposta che il motore ha salvato
// prima di «consegnarla» (`reply`). Qui si traduce soltanto: nessuna regola, nessuna lettura.
// =============================================================================
import { BUSY_APPLYING, STALE_APPLYING } from './render';
import type { WebButton, WebMessage, WebOutcome, WebThread } from './web-types';

/** La parte di `EventRow` che serve al pannello. */
export interface ThreadEvent {
  id: string;
  wamid: string;
  kind: string;
  status: 'received' | 'done' | 'failed';
  media_id?: string | null;
  transcript_status?: string | null;
  transcript: Record<string, unknown> | null;
  reply: unknown[] | null;
  created_at: string;
}

interface Acquired { caption?: string | null; filename?: string | null; text?: string; buttonId?: string }

/** La parte di una proposta che serve a dirne l'esito nel pannello. */
export interface ThreadProposal {
  id: string;
  status: string;
  receipt: { lines: string[] } | null;
  error: string | null;
  /** Conferma ferma oltre il tempo di una scrittura normale (`isInterrupted`). */
  interrupted: boolean;
}

/** Frase di `settle.ts` (UNCONFIRMED): la conferma è partita e l'esito non è ancora noto. */
export const UNCONFIRMED_PREFIX = 'Non ho ancora la conferma dell\'esito.';
/** Gli errori con cui `settle.ts` e il database (095) chiudono una proposta dall'esito incerto. */
const UNCERTAIN_ERROR = /esito non confermato|certezza dell'esito|Esito non verificato/u;
const CONFIRM_TAP = /^p:([0-9a-f-]{36}):\d+:confirm$/u;
/** Risposte che dicono soltanto «è in corso»: l'esito vero è nella proposta. */
const withoutOutcome = (body: string) => body.startsWith(BUSY_APPLYING) || body.startsWith(STALE_APPLYING) || body.startsWith(UNCONFIRMED_PREFIX);

/** L'id della proposta confermata da un tocco, se il tocco era una conferma. */
export const confirmedProposal = (event: Pick<ThreadEvent, 'kind' | 'transcript'>): string | null =>
  (event.kind === 'button' && CONFIRM_TAP.exec((event.transcript as { acquired?: Acquired } | null)?.acquired?.buttonId ?? '')?.[1]) || null;

export function outcomeOf(p: ThreadProposal): WebOutcome | null {
  if (p.status === 'applied') return { proposalId: p.id, status: 'applied', lines: ['Esito: fatto, una volta sola.', ...(p.receipt?.lines ?? [])] };
  if (p.status === 'applying') {
    return { proposalId: p.id, status: 'applying', lines: [p.interrupted ? 'La conferma è rimasta senza risposta: ne verifico l\'esito, senza ripeterla.' : 'La conferma è ancora in corso: l\'esito compare qui.'], ...(p.interrupted ? { verify: true } : {}) };
  }
  if (p.status === 'failed') {
    // Esito non verificabile (azione non ripetibile senza rischio, conferma interrotta e poi accesso tolto): la
    // scrittura può essere avvenuta. Mai «riprova», mai «nulla è stato registrato».
    return UNCERTAIN_ERROR.test(p.error ?? '')
      ? { proposalId: p.id, status: 'uncertain', lines: ['Esito non verificabile da qui: controlla il registro prima di riprovare. Non la ripeto da solo.'] }
      : { proposalId: p.id, status: 'failed', lines: ['Esito: non è andata a buon fine.', ...(p.error ? [p.error] : [])] };
  }
  // Tornata aperta (il gestionale era cambiato: c'è un riepilogo nuovo) o chiusa senza effetto.
  if (p.status === 'open') return null;
  return { proposalId: p.id, status: 'closed', lines: ['Questa proposta è stata chiusa senza eseguire nulla.'] };
}

/** Un evento concluso senza risultato che si può far ripartire così com'è (stessa regola di `repository.isRetryable`). */
const retryable = (event: ThreadEvent): boolean =>
  event.status === 'failed'
  || (event.status === 'done' && event.transcript_status === 'errore_tecnico' && !!event.media_id && typeof event.transcript?.text !== 'string');

const WAITING: Record<string, string> = {
  image: 'Ho ricevuto la foto e la sto leggendo. Leggerla non esegue nessuna operazione.',
  document: 'Ho ricevuto il documento e lo sto leggendo. Leggerlo non esegue nessuna operazione.',
  audio: 'Ho ricevuto il vocale e lo sto ascoltando. Ascoltarlo non esegue nessuna operazione.',
};
/** La stessa frase che il motore manda in chat quando un'elaborazione fallisce (lì l'evento resta senza risposta). */
export const FAILED_NOTICE = 'Per un problema tecnico non sono riuscito a elaborare il messaggio. Non ho eseguito nessuna operazione: riprova tra poco.';
const ATTACHMENT: Record<string, string> = { image: 'Foto', document: 'Documento', audio: 'Vocale' };

/**
 * Solo presentazione: i testi del motore nominano il canale per cui sono nati («Da WhatsApp non si possono…»).
 * Nel pannello del sito la stessa frase dice «chat». Significato, dati e divieti non cambiano.
 */
export const forSite = (body: string): string =>
  body.replace(/\bDa WhatsApp\b/gu, 'Dalla chat con l\'agente').replace(/\b(?:da|via) WhatsApp\b/gu, 'dalla chat')
    // Nel pannello il file è già acquisito: non si rimanda, si fa ripartire la lettura.
    .replace(/: rimandamel[oa] tra poco\./gu, ': tocca «Riprova» tra poco, il file è già qui.');

function outMessages(reply: unknown[] | null): { body: string; buttons: WebButton[] }[] {
  const out: { body: string; buttons: WebButton[] }[] = [];
  for (const raw of reply ?? []) {
    if (!raw || typeof raw !== 'object') continue;
    const m = raw as { type?: unknown; body?: unknown; buttons?: unknown };
    if (typeof m.body !== 'string') continue;
    const buttons: WebButton[] = [];
    if (m.type === 'buttons' && Array.isArray(m.buttons)) {
      for (const b of m.buttons) {
        const button = b as { id?: unknown; title?: unknown };
        if (typeof button?.id === 'string' && typeof button.title === 'string') buttons.push({ id: button.id, title: button.title });
      }
    }
    out.push({ body: forSite(m.body), buttons });
  }
  return out;
}

/**
 * I messaggi del pannello, dal più vecchio. Il testo di un tocco è il titolo del pulsante com'era nella risposta
 * che lo mostrava: lo si ritrova negli eventi precedenti, mai dal browser.
 */
export function threadMessages(events: readonly ThreadEvent[], proposals: ReadonlyMap<string, ThreadProposal> = new Map()): Pick<WebThread, 'messages' | 'pending'> {
  const titles = new Map<string, string>();
  const messages: WebMessage[] = [];
  let pending = false;
  for (const event of events) {
    const acquired = (event.transcript as { acquired?: Acquired } | null)?.acquired ?? {};
    const typed = event.transcript as { text?: unknown; source?: unknown } | null;
    const kind = event.kind === 'text' || event.kind === 'button' || event.kind === 'image' || event.kind === 'document' || event.kind === 'audio' ? event.kind : 'text';
    let body = '';
    let attachment: string | null = null;
    if (kind === 'text') body = acquired.text ?? (typed?.source === 'typed' && typeof typed.text === 'string' ? typed.text : '');
    else if (kind === 'button') body = (acquired.buttonId && titles.get(acquired.buttonId)) || 'Scelta dal pulsante';
    else {
      attachment = acquired.filename || ATTACHMENT[kind];
      body = acquired.caption ?? '';
    }
    const clientId = /^web:[0-9a-f-]{36}:([0-9a-f-]{36})$/u.exec(event.wamid)?.[1];
    messages.push({ key: `${event.id}:u`, from: 'me', body, kind, attachment, ...(clientId ? { clientId } : {}), at: event.created_at });

    const replies = outMessages(event.reply);
    const again = clientId && retryable(event) ? clientId : null;
    const confirmed = confirmedProposal(event);
    const settled = confirmed ? proposals.get(confirmed) : undefined;
    replies.forEach((r, i) => {
      for (const b of r.buttons) titles.set(b.id, b.title);
      // «La sto eseguendo» non è un esito: quello della stessa proposta si legge qui, appena c'è.
      const outcome = settled && withoutOutcome(r.body) ? outcomeOf(settled) : null;
      if (outcome?.status === 'applying') pending = true;
      messages.push({
        key: `${event.id}:a${i}`, from: 'agent', body: r.body, ...(r.buttons.length > 0 ? { buttons: r.buttons } : {}),
        ...(again && i === replies.length - 1 ? { retry: again } : {}), ...(outcome ? { outcome } : {}), at: event.created_at,
      });
    });
    if (event.status === 'received') {
      pending = true;
      messages.push({ key: `${event.id}:w`, from: 'agent', body: WAITING[kind] ?? 'Sto elaborando il messaggio…', state: 'pending', at: event.created_at });
    } else if (event.status === 'failed' && replies.length === 0) {
      messages.push({ key: `${event.id}:f`, from: 'agent', body: FAILED_NOTICE, state: 'failed', ...(again ? { retry: again } : {}), at: event.created_at });
    }
  }
  return { messages, pending };
}

/**
 * Il giorno di riferimento vale solo se è ancora quello che la pagina dichiara: `domani` di Roma, adesso.
 * Ritorna il giorno da usare, oppure il giorno corretto da mostrare se quello della pagina è superato.
 */
export function checkContextDay(context: { page: 'domani'; day: string } | null | undefined, today: string): { ok: true; day: string | null } | { ok: false; day: string } {
  if (!context) return { ok: true, day: null };
  const tomorrow = new Date(new Date(`${today}T12:00:00Z`).getTime() + 86_400_000).toISOString().slice(0, 10);
  return context.day === tomorrow ? { ok: true, day: tomorrow } : { ok: false, day: tomorrow };
}
