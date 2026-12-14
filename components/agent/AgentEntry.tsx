'use client';

// =============================================================================
// <AgentEntry> — l'agente dentro la pagina: poche domande predefinite sul record che si sta guardando.
//
// Telefono (< 768 px): pannello dal basso (BottomSheet), raggiungibile con una mano. Tablet e desktop: pannello
// laterale NON modale, il record resta visibile e utilizzabile accanto; sotto lg sta sopra la barra delle azioni
// e la barra di navigazione, che restano libere. Giorno e oggetto della richiesta sono sempre scritti in testa.
// Le risposte vengono dal registro della chat (site-agent.ts) con la sessione del sito; le azioni sono
// collegamenti alle pagine esistenti, dove la scrittura ha la sua conferma.
// Dove la pagina ha un tetto di gesti (Banco, F0b: al massimo 6) l'ingresso prende il posto di un collegamento
// della pagina, che resta nel pannello (`links`), e con una sola domanda risponde subito (`autoAsk`).
//
// Sotto, in ogni pannello, c'è la CONVERSAZIONE con l'agente (<AgentChat>, modules/whatsapp/web.ts): lo stesso
// agente di Telegram, con campo libero sempre disponibile, pulsanti, allegati e conferme. Le domande restano
// come scorciatoie: quelle con `say` partono come un messaggio scritto, quelle con `ask` rispondono qui sopra
// con i collegamenti alle pagine. Il codice della chat si scarica alla prima apertura del pannello, non con la
// pagina (`chat` porta il contesto della pagina, che il server verifica). Al tocco che apre partono INSIEME lo
// scaricamento del codice e la lettura della conversazione; la chat compare appena il codice c'è (import diretto e
// non `next/dynamic`: con un confine Suspense React aspetta 300 ms prima di sostituire il segnaposto).
// =============================================================================

import { useCallback, useEffect, useRef, useState, useTransition } from 'react';
import Link from 'next/link';
import { MessageCircleQuestion, X } from 'lucide-react';
import { BottomSheet } from '@/components/ui/BottomSheet';
import { cn } from '@/lib/utils';
import { askAgentAction } from '@/modules/whatsapp/site-agent-actions';
import type { AgentAsk, AgentReply } from '@/modules/whatsapp/site-agent-types';
import { openAgentThreadAction } from '@/modules/whatsapp/web-actions';
import type { WebAgentContext, WebQuestionRef, WebResult } from '@/modules/whatsapp/web-types';

type Chat = typeof import('./AgentChat').AgentChat;
let chatCode: Promise<Chat> | null = null;
/** Il codice della chat: una volta per pagina, dal primo tocco che apre un pannello. Se non arriva si può riprovare. */
function loadChat(): Promise<Chat> {
  chatCode ??= import('./AgentChat').then((m) => m.AgentChat).catch((error: unknown) => { chatCode = null; throw error; });
  return chatCode;
}

export interface AgentQuestion {
  label: string;
  /** Domanda con risposta nel pannello. */
  ask?: AgentAsk;
  /** Oppure: il flusso esistente dell'app che fa già questo. */
  href?: string;
  /** Nel pannello con la chat: la frase che la scorciatoia manda all'agente. */
  say?: string;
}

export function AgentEntry({ day, subject, questions, className, label = 'Chiedi all\'agente', links = [], autoAsk = false, refreshToken, chat = {}, waiting }: {
  /** Giorno della richiesta, già in parole («domani, martedì 8 dicembre»). */
  day: string;
  /** Oggetto della richiesta («Piano di produzione», «Ricevimento di Molino Rossi»). */
  subject: string;
  questions: AgentQuestion[];
  className?: string;
  /** Testo del pulsante che apre il pannello. */
  label?: string;
  /** Collegamenti della pagina che restano a portata nel pannello. */
  links?: { label: string; href: string }[];
  /** Con una sola domanda: la risposta parte all'apertura, senza un secondo tocco. */
  autoAsk?: boolean;
  /** Una sola conversazione per tutte le domande web della coda. */
  waiting?: (WebQuestionRef & { question: string })[];
  refreshToken?: string | null;
  /** La conversazione del pannello. `context`: la pagina da cui si apre (il server lo verifica). */
  chat?: { context?: WebAgentContext | null; placeholder?: string };
}) {
  const [open, setOpen] = useState(false);
  const [replyTo, setReplyTo] = useState<WebQuestionRef>();
  const [phone, setPhone] = useState(false);
  const [asked, setAsked] = useState<string | null>(null);
  const [reply, setReply] = useState<AgentReply | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const [Chat, setChat] = useState<Chat | null>(null);
  const [chatFailed, setChatFailed] = useState(false);
  /** La lettura della conversazione partita al tocco: la chat la prende una volta, appena montata. */
  const opening = useRef<Promise<WebResult> | null>(null);
  const takeOpening = useCallback(() => { const p = opening.current; opening.current = null; return p; }, []);
  const fetchChat = useCallback(() => {
    setChatFailed(false);
    loadChat().then((c) => setChat(() => c), () => setChatFailed(true));
  }, []);

  useEffect(() => {
    const mq = window.matchMedia('(max-width: 767px)');
    const sync = () => setPhone(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);
  const close = useCallback(() => setOpen(false), []);
  useEffect(() => {
    if (!open || phone) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, phone]);

  const shown = useRef(refreshToken);
  const run = useCallback((q: AgentQuestion) => {
    if (!q.ask) return;
    setAsked(q.label); setReply(null); setError(null);
    const ask = q.ask;
    start(async () => {
      const res = await askAgentAction(ask);
      if ('error' in res) setError(res.error); else setReply(res);
    });
  }, []);
  // Aggiorna solo la consultazione automatica. La conversazione e il testo in corso restano intatti.
  useEffect(() => {
    if (!autoAsk || !open || pending || shown.current === refreshToken) return;
    shown.current = refreshToken;
    const current = questions.find(q => q.ask && q.label === asked);
    if (current) run(current);
  }, [autoAsk, open, pending, refreshToken, questions, asked, run]);
  const toggle = (target?: WebQuestionRef) => {
    const next = !open;
    if (next) setReplyTo(target);
    setOpen(next);
    if (next) {
      if (!Chat) fetchChat();
      opening.current = openAgentThreadAction(target);
      // Se nessuno la prende (codice non arrivato) l'errore non resta senza gestione: la chat rilegge da sé.
      opening.current.catch(() => undefined);
    }
    const predefined = questions.filter(q => q.ask);
    const only = predefined.length === 1 ? predefined[0] : null;
    if (next && autoAsk && only?.ask && !reply && !pending) run(only);
  };

  const trigger = cn('inline-flex min-h-[44px] items-center gap-2 rounded-lg border border-border px-3 text-sm font-semibold text-primary hover:bg-surface-offset disabled:opacity-60', className);
  const subjectLine = (
    <p className="text-sm text-ink" data-testid="agent-subject">
      <span className="font-semibold">{day.charAt(0).toUpperCase() + day.slice(1)}</span> · {subject}
    </p>
  );
  const structured = questions.filter((q) => !q.say);
  const body = (
    <div className="flex min-h-0 flex-1 flex-col gap-3" data-testid="agent-panel-body">
      {!waiting && subjectLine}
      {(structured.length > 0 || links.length > 0) && (
        <div className="max-h-[45%] shrink-0 space-y-3 overflow-y-auto">
      {structured.length > 0 && <ul className="flex flex-col gap-2">
        {structured.map((q) => (
          <li key={q.label}>
            {q.href ? (
              <Link href={q.href} data-testid="agent-question" className="flex min-h-[44px] w-full items-center rounded-lg border border-border px-3 text-left text-sm font-semibold text-primary hover:bg-surface-offset">
                {q.label}
              </Link>
            ) : (
              <button type="button" onClick={() => run(q)} disabled={pending} data-testid="agent-question" aria-pressed={asked === q.label}
                className={cn('flex min-h-[44px] w-full items-center rounded-lg border px-3 text-left text-sm font-semibold hover:bg-surface-offset disabled:opacity-60',
                  asked === q.label ? 'border-primary text-ink' : 'border-border text-primary')}>
                {q.label}
              </button>
            )}
          </li>
        ))}
      </ul>}
      {structured.length > 0 && <div aria-live="polite" className="space-y-2" data-testid="agent-answer">
        {pending && <p className="text-sm text-ink-muted">Controllo…</p>}
        {error && <p className="text-sm font-semibold text-danger">{error}</p>}
        {reply && (
          <>
            <div className="space-y-1">
              {reply.lines.map((l, i) => <p key={i} className={cn('break-words text-sm text-ink tabular-nums', i === 0 && 'font-semibold')}>{l}</p>)}
            </div>
            {reply.actions.length > 0 && (
              <div className="flex flex-wrap gap-2 pt-1">
                {reply.actions.map((a, i) => (
                  <Link key={a.href + a.label} href={a.href} data-testid="agent-action"
                    className={cn('inline-flex min-h-[44px] items-center rounded-lg px-3 text-sm font-semibold',
                      i === 0 ? 'bg-primary text-primary-fg hover:bg-primary-hover' : 'border border-border text-primary hover:bg-surface-offset')}>
                    {a.label}
                  </Link>
                ))}
              </div>
            )}
          </>
        )}
      </div>}
      {links.length > 0 && (
        <div className="flex flex-wrap gap-2 border-t border-divider pt-3">
          {links.map((l) => (
            <Link key={l.href + l.label} href={l.href} data-testid="agent-link"
              className="inline-flex min-h-[44px] items-center font-semibold text-primary link">
              {l.label}
            </Link>
          ))}
        </div>
      )}
        </div>
      )}
      {Chat ? (
        <Chat replyTo={replyTo} context={chat.context ?? null} autoFocus={!phone && !autoAsk} placeholder={chat.placeholder} opening={takeOpening}
          shortcuts={questions.flatMap((q) => (q.say ? [{ label: q.label, say: q.say }] : []))} />
      ) : chatFailed ? (
        <p className="text-sm font-semibold text-danger" role="alert">
          Connessione assente: la conversazione non si è aperta.{' '}
          <button type="button" onClick={fetchChat} className="font-semibold text-primary link">Riprova</button>
        </p>
      ) : <p className="text-sm text-ink-muted">Apro la conversazione…</p>}
    </div>
  );

  return (
    <>
      {waiting ? waiting.length > 0 && <ul className="divide-y divide-divider">{waiting.map(({ id, revision, question }) => (
        <li key={id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 py-3">
          <p id={`waiting-${id}`} className="min-w-0 grow basis-56 break-words">{question}</p>
          <button type="button" aria-describedby={`waiting-${id}`} onClick={() => toggle({ id, revision })}
            aria-expanded={open && replyTo?.id === id} disabled={open && replyTo?.id !== id}
            data-testid="agent-entry" className={trigger}>
            <MessageCircleQuestion size={16} aria-hidden="true" /> {label}
          </button>
        </li>
      ))}</ul> : (
        <button type="button" onClick={() => toggle()} aria-expanded={open} data-testid="agent-entry" className={trigger}>
          <MessageCircleQuestion size={16} aria-hidden="true" /> {label}
        </button>
      )}
      {phone ? (
        <BottomSheet open={open} onClose={close} title={waiting ? "Rispondi all’agente" : "Chiedi all'agente"}>
          <div data-testid="agent-panel" className={cn("flex h-[70dvh] flex-col", !waiting && "px-5 py-3")}>{body}</div>
        </BottomSheet>
      ) : open && (
        <aside aria-label="Agente" data-testid="agent-panel"
          className="fixed right-4 top-20 z-30 flex w-[min(24rem,42vw)] flex-col overflow-hidden rounded-xl border border-border bg-surface-2 shadow-lg bottom-[calc(var(--tabbar-h,56px)+env(safe-area-inset-bottom)+5.5rem)] lg:bottom-6 lg:top-[4.5rem]">
          <div className="flex items-center justify-between border-b border-divider px-4 py-2">
            <p className="font-bold text-ink">{waiting ? 'Rispondi all’agente' : "Chiedi all'agente"}</p>
            <button type="button" onClick={close} aria-label="Chiudi" className="-mr-2 inline-flex size-11 items-center justify-center rounded-lg text-ink-muted hover:bg-surface-offset hover:text-ink">
              <X size={18} aria-hidden="true" />
            </button>
          </div>
          <div className="flex min-h-0 flex-1 flex-col px-4 py-3">{body}</div>
        </aside>
      )}
    </>
  );
}
