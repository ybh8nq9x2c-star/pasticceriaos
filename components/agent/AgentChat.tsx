'use client';

// =============================================================================
// <AgentChat> — la conversazione con l'agente dentro il sito (modules/whatsapp/web.ts).
//
// Stesso agente di Telegram: testo libero, domande di chiarimento, pulsanti di scelta, conferma e annullamento,
// foto, PDF e vocali. Il pannello non decide nulla: manda testo, tocchi e file al server e mostra la
// conversazione che il server ha salvato. Per questo sopravvive a chiusura, ricaricamento e rete persa:
//   • un messaggio arrivato al server è nella conversazione, anche se la risposta si è persa;
//   • un messaggio NON arrivato resta qui con «Riprova» (stessa chiave: un ritentativo non lo duplica) e nel
//     dispositivo, così un ricaricamento non lo cancella;
//   • mentre il server legge un file il pannello rilegge la conversazione ogni pochi secondi.
// Si carica solo quando il pannello si apre (import dinamico da <AgentEntry>): nulla in Oggi finché non serve.
//
// PERSONE — il server dice di chi è la conversazione (`viewer`, chiave opaca di persona e pasticceria). Se in questo
// browser l'accesso cambia mentre il pannello è aperto (un'altra scheda), alla prima risposta che lo dice il
// pannello butta ciò che aveva in memoria della persona di prima (non inviati, testo nel campo, avvisi, vocale in
// registrazione) e mostra solo la conversazione di chi è collegato adesso. Ogni richiesta porta la chiave che il
// pannello stava mostrando: il server, se non è più quella, non acquisisce nulla.
// VOCALE — parte solo con «Ferma e invia». Annulla, chiusura del pannello, microfono scollegato o errore del
// registratore lo scartano, il microfono si spegne e il pannello lo dice.
// =============================================================================

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { FileText, Mic, Paperclip, SendHorizontal } from 'lucide-react';
import { cn } from '@/lib/utils';
import { openAgentThreadAction, retryAgentMessageAction, sendAgentMessageAction, uploadAgentMediaAction, verifyAgentOutcomeAction } from '@/modules/whatsapp/web-actions';
import type { WebAgentContext, WebMessage, WebQuestionRef, WebResult, WebThread } from '@/modules/whatsapp/web-types';

interface Unsent {
  clientId: string;
  kind: 'text' | 'button' | 'file';
  text: string;
  buttonId?: string;
  replyTo?: WebQuestionRef;
  /** Il file non ancora arrivato al server: in memoria e, finché non parte, nel deposito locale del browser. */
  file?: File;
  fileName?: string;
  state: 'sending' | 'error';
  error?: string;
}

const OUTBOX_KEY = 'bos-agent-outbox-v2';
const POLL_MS = 2500;
const POLL_MAX = 80;
const ACCEPT = 'image/jpeg,image/png,image/webp,application/pdf,audio/ogg,audio/webm,.ogg,.oga,.opus,.webm';
/** Formati che il server sa leggere come vocale: Ogg/Opus com'è, WebM/Opus rimesso in Ogg (webm-opus.ts). */
const VOICE_FORMATS = [{ mime: 'audio/ogg;codecs=opus', name: 'vocale.ogg', type: 'audio/ogg' }, { mime: 'audio/webm;codecs=opus', name: 'vocale.webm', type: 'audio/webm' }] as const;
const voiceFormat = () => (typeof MediaRecorder === 'undefined' ? undefined : VOICE_FORMATS.find((f) => MediaRecorder.isTypeSupported(f.mime)));

const IDENTITY_NOTICE = 'In questo browser l\'accesso è cambiato: questa è la conversazione di chi è collegato adesso. Nulla è stato inviato.';
const VOICE_CANCELLED = 'Registrazione annullata: il vocale non è stato inviato.';
const VOICE_CLOSED = 'Registrazione interrotta alla chiusura del pannello: il vocale non è stato inviato.';
const VOICE_BROKEN = 'La registrazione si è interrotta: il vocale non è stato inviato. Riprova, oppure scrivi il messaggio.';
// Una registrazione scartata perché il pannello si è chiuso: lo si dice alla riapertura, solo alla stessa persona.
let discardedOnClose: { viewer: string | null } | null = null;
const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;

const newId = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : '00000000-0000-4000-8000-000000000000'.replace(/0/gu, () => Math.floor(Math.random() * 16).toString(16)));

// ── File non ancora inviati: restano nel dispositivo (IndexedDB), separati per persona ─────────────────────────────
// Un allegato che non è arrivato al server (rete assente, risposta persa prima dell'acquisizione, pannello chiuso)
// non va ricaricato a mano: sopravvive a chiusura e ricaricamento finché l'invio non riesce o la persona lo toglie.
const FILE_DB = 'bos-agent-outbox-files';
function fileStore(mode: IDBTransactionMode): Promise<IDBObjectStore | null> {
  return new Promise((resolve) => {
    try {
      const open = window.indexedDB.open(FILE_DB, 1);
      open.onupgradeneeded = () => { open.result.createObjectStore('files'); };
      open.onsuccess = () => resolve(open.result.transaction('files', mode).objectStore('files'));
      open.onerror = () => resolve(null);
    } catch { resolve(null); }
  });
}
const fileKey = (viewer: string, clientId: string) => `${viewer}:${clientId}`;
async function keepFile(viewer: string, clientId: string, file: File): Promise<void> {
  (await fileStore('readwrite'))?.put({ blob: file, name: file.name, type: file.type }, fileKey(viewer, clientId));
}
async function dropFile(viewer: string, clientId: string): Promise<void> {
  (await fileStore('readwrite'))?.delete(fileKey(viewer, clientId));
}
async function keptFile(viewer: string, clientId: string): Promise<File | null> {
  const store = await fileStore('readonly');
  if (!store) return null;
  return new Promise((resolve) => {
    const get = store.get(fileKey(viewer, clientId));
    get.onsuccess = () => {
      const row = get.result as { blob?: Blob; name?: string; type?: string } | undefined;
      resolve(row?.blob ? new File([row.blob], row.name ?? 'file', { type: row.type ?? row.blob.type }) : null);
    };
    get.onerror = () => resolve(null);
  });
}

function loadOutbox(viewer: string): Unsent[] {
  try {
    const raw = JSON.parse(window.localStorage.getItem(`${OUTBOX_KEY}:${viewer}`) ?? '[]') as unknown;
    if (!Array.isArray(raw)) return [];
    return raw.flatMap((r): Unsent[] => {
      const item = r as Partial<Unsent>;
      if (typeof item.clientId !== 'string' || typeof item.text !== 'string') return [];
      if (item.kind === 'text') return [{ clientId: item.clientId, kind: 'text', text: item.text, replyTo: item.replyTo, state: 'error', error: 'Non inviato' }];
      if (item.kind === 'file') return [{ clientId: item.clientId, kind: 'file', text: item.text, fileName: typeof item.fileName === 'string' ? item.fileName : 'File', state: 'error', error: 'Non inviato' }];
      return [];
    });
  } catch { return []; }
}
function saveOutbox(viewer: string, items: Unsent[]) {
  try {
    window.localStorage.setItem(`${OUTBOX_KEY}:${viewer}`, JSON.stringify(items.filter((i) => i.kind !== 'button')
      .map((i) => ({ clientId: i.clientId, kind: i.kind, text: i.text, replyTo: i.replyTo, ...(i.kind === 'file' ? { fileName: i.file?.name ?? i.fileName ?? 'File' } : {}) }))));
  } catch { /* spazio pieno o navigazione privata: resta in memoria */ }
}

/** `*grassetto*`, `_nota_` e indirizzi, come li scrive il motore per la chat. Nessun HTML dal server. */
function Rich({ text }: { text: string }) {
  const parts = text.split(/(\*[^*\n]+\*|_[^_\n]+_|https?:\/\/[^\s)]+)/gu);
  return (
    <>
      {parts.map((part, i) => {
        if (/^\*[^*\n]+\*$/u.test(part)) return <strong key={i}>{part.slice(1, -1)}</strong>;
        if (/^_[^_\n]+_$/u.test(part)) return <em key={i} className="text-ink-muted not-italic">{part.slice(1, -1)}</em>;
        if (/^https?:\/\//u.test(part)) {
          let href = part;
          let internal = false;
          try {
            const url = new URL(part);
            if (url.origin === window.location.origin) { href = `${url.pathname}${url.search}${url.hash}`; internal = true; }
          } catch { /* resta com'è */ }
          return internal
            ? <Link key={i} href={href} className="font-semibold text-primary link break-all">Apri nel sito</Link>
            : <a key={i} href={href} target="_blank" rel="noreferrer" className="font-semibold text-primary link break-all">{part}</a>;
        }
        return <span key={i}>{part}</span>;
      })}
    </>
  );
}

function Bubble({ message, onTap, onRetry, busy }: { message: WebMessage; onTap: (id: string, title: string) => void; onRetry: (clientId: string) => void; busy: boolean }) {
  const mine = message.from === 'me';
  const lines = message.body.split('\n');
  return (
    <li className={cn('flex', mine ? 'justify-end' : 'justify-start')} data-testid={mine ? 'agent-msg-me' : 'agent-msg-agent'} data-state={message.state ?? 'done'}>
      <div className={cn('max-w-[88%] rounded-xl px-3 py-2 text-sm', mine ? 'bg-primary text-primary-fg' : 'border border-border bg-bg text-ink',
        message.state === 'failed' && 'border-danger', message.state === 'pending' && 'text-ink-muted')}>
        {message.attachment && (
          <p className="flex items-center gap-1.5 font-semibold" data-testid="agent-attachment">
            <FileText size={14} aria-hidden="true" /> <span className="break-all">{message.attachment}</span>
          </p>
        )}
        {message.body && lines.map((l, i) => (
          <p key={i} className={cn('break-words tabular-nums', l === '' && 'h-2')}><Rich text={l} /></p>
        ))}
        {message.buttons && message.buttons.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-2">
            {message.buttons.map((b, i) => (
              <button key={b.id} type="button" disabled={busy} onClick={() => onTap(b.id, b.title)} data-testid="agent-button"
                className={cn('inline-flex min-h-[44px] items-center rounded-lg px-3 text-sm font-semibold disabled:opacity-60',
                  i === 0 ? 'bg-primary text-primary-fg hover:bg-primary-hover' : 'border border-border text-primary hover:bg-surface-offset')}>
                {b.title}
              </button>
            ))}
          </div>
        )}
        {message.outcome && (
          <div className={cn('mt-2 border-t border-divider pt-2', message.outcome.status === 'failed' || message.outcome.status === 'uncertain' ? 'text-danger' : 'text-ink')}
            data-testid="agent-outcome" data-status={message.outcome.status}>
            {message.outcome.lines.map((l, i) => <p key={i} className={cn('break-words tabular-nums', i === 0 && 'font-semibold')}>{l}</p>)}
          </div>
        )}
        {message.retry && (
          <button type="button" disabled={busy} onClick={() => onRetry(message.retry!)} data-testid="agent-retry-event"
            className="mt-1 inline-flex min-h-[44px] items-center font-semibold text-primary link disabled:opacity-60">
            Riprova
          </button>
        )}
      </div>
    </li>
  );
}

export function AgentChat({ context, replyTo, shortcuts = [], autoFocus = false, placeholder = 'Scrivi all\'agente…', opening }: {
  /** Contesto della pagina («Domani» o dettaglio del piano): il server lo verifica a ogni invio. */
  context?: WebAgentContext | null;
  /** Solo all'apertura da «Da confermare». La risposta vale per questa revisione. */
  replyTo?: WebQuestionRef;
  /** Scorciatoie: frasi pronte che partono come un messaggio scritto. Il campo libero resta sempre. */
  shortcuts?: { label: string; say: string }[];
  autoFocus?: boolean;
  /** Esempio di richiesta nel campo vuoto. */
  placeholder?: string;
  /** La lettura della conversazione già partita al tocco che apre il pannello (una volta sola), se c'è. */
  opening?: () => Promise<WebResult> | null;
}) {
  const [thread, setThread] = useState<WebThread | null>(null);
  const [answered, setAnswered] = useState(false);
  const target = answered ? undefined : replyTo;
  const question = target && thread?.question?.id === target.id && thread.question.revision === target.revision ? thread.question : null;
  const [loadError, setLoadError] = useState<string | null>(null);
  const [outbox, setOutbox] = useState<Unsent[]>([]);
  const [draft, setDraft] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [day, setDay] = useState(context?.day ?? null);
  const [busy, setBusy] = useState(false);
  const [mic, setMic] = useState<'idle' | 'asking' | 'recording'>('idle');
  const [seconds, setSeconds] = useState(0);
  const [canRecord, setCanRecord] = useState(false);
  const [polls, setPolls] = useState(0);
  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  /** Il vocale parte solo se la registrazione è stata fermata con «Ferma e invia». */
  const sendVoice = useRef(false);
  const voiceEnd = useRef<string | null>(null);
  const alive = useRef(true);
  /** La persona di cui il pannello sta mostrando la conversazione (chiave data dal server). */
  const shown = useRef<string | null>(null);
  const verified = useRef(new Set<string>());
  const [restoredViewer, setRestoredViewer] = useState<string | null>(null);

  const stopVoice = useCallback((send: boolean, why: string | null = null) => {
    sendVoice.current = send;
    voiceEnd.current = why;
    const rec = recorder.current;
    if (rec && rec.state !== 'inactive') rec.stop();
  }, []);

  /** Tutto ciò che il pannello teneva della persona di prima sparisce; nel dispositivo resta sotto la SUA chiave. */
  const forget = useCallback(() => {
    stopVoice(false, null);
    setOutbox([]);
    setDraft('');
    verified.current.clear();
    setRestoredViewer(null);
    setNotice(IDENTITY_NOTICE);
  }, [stopVoice]);

  /** L'unico punto da cui una conversazione arriva sullo schermo: se è di un'altra persona, prima si dimentica. */
  const show = useCallback((next: WebThread) => {
    if (shown.current !== null && shown.current !== next.viewer) forget();
    shown.current = next.viewer;
    // La verifica automatica di una ricevuta aggiorna lo storico, senza cambiare la domanda scelta.
    setThread(current => current?.viewer === next.viewer && next.question === undefined && current.question
      ? { ...next, question: current.question } : next);
    setLoadError(null);
  }, [forget]);

  const ctx = useMemo<WebAgentContext | null>(() => (context && day ? { ...context, day } : null), [context, day]);

  const latestLoad = useRef(0);
  const reload = useCallback(async (started?: Promise<WebResult> | null) => {
    const load = ++latestLoad.current;
    try {
      const result = await (started ?? openAgentThreadAction(replyTo));
      if (!alive.current || load !== latestLoad.current) return;
      if (result.ok) show(result.thread);
      else if (result.reason === 'error') setLoadError(result.message);
    } catch {
      if (alive.current && load === latestLoad.current) setLoadError('Connessione assente: la conversazione è salvata, riprova tra poco.');
    }
  }, [show, replyTo]);

  /** Il server ha rifiutato perché la sessione è di un'altra persona: si dimentica e si rilegge chi c'è adesso. */
  const identityChanged = useCallback(() => {
    forget();
    setThread(null);
    shown.current = null;
    void reload();
  }, [forget, reload]);

  const takeOpening = useRef(opening);
  useEffect(() => {
    alive.current = true;
    setCanRecord(Boolean(voiceFormat()) && Boolean(navigator.mediaDevices?.getUserMedia));
    const started = takeOpening.current?.() ?? null;
    takeOpening.current = undefined;
    void reload(started);
    return () => {
      alive.current = false;
      // Pannello chiuso durante una registrazione: il microfono si spegne e il vocale NON parte.
      if (recorder.current && recorder.current.state !== 'inactive') {
        discardedOnClose = { viewer: shown.current };
        sendVoice.current = false;
        recorder.current.stop();
      }
    };
  }, [reload]);

  // Tornando su questa scheda si rilegge: se intanto l'accesso è cambiato altrove, la conversazione di prima sparisce.
  useEffect(() => {
    const onVisible = () => { if (document.visibilityState === 'visible') void reload(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [reload]);

  useEffect(() => { if (autoFocus) inputRef.current?.focus(); }, [autoFocus, question?.acceptsText]);

  // Mentre il server legge un file (o riprende un messaggio rimasto a metà) si rilegge la conversazione.
  useEffect(() => {
    if (!thread?.pending || polls >= POLL_MAX) return;
    const t = window.setTimeout(() => { setPolls((n) => n + 1); void reload(); }, POLL_MS);
    return () => window.clearTimeout(t);
  }, [thread, polls, reload]);

  // Un invio già arrivato al server (la sua chiave è nella conversazione) non resta fra i «non inviati».
  const arrived = useMemo(() => new Set((thread?.messages ?? []).flatMap((m) => (m.clientId ? [m.clientId] : []))), [thread]);
  const waiting = useMemo(() => outbox.filter((i) => !arrived.has(i.clientId)), [outbox, arrived]);
  // I testi non inviati restano nel dispositivo, separati per persona (chiave data dal server): si ricaricano
  // quando la conversazione dice di chi è, e solo allora si riscrivono.
  const viewer = thread?.viewer ?? null;
  useEffect(() => {
    if (!viewer) return;
    // Una lettura degli allegati può concludersi dopo un cambio di account.
    // La coda vuota del primo render non deve sovrascrivere quella del dispositivo.
    let cancelled = false;
    if (discardedOnClose) {
      if (discardedOnClose.viewer === viewer) setNotice(VOICE_CLOSED);
      discardedOnClose = null;
    }
    const kept = loadOutbox(viewer);
    if (kept.length === 0) { setRestoredViewer(viewer); return; }
    void (async () => {
      // Un file tenuto nel dispositivo torna con il suo contenuto; se il browser non l'ha conservato, lo si dice.
      const withFiles = await Promise.all(kept.map(async (k) => (k.kind === 'file' ? { ...k, file: (await keptFile(viewer, k.clientId)) ?? undefined } : k)));
      if (cancelled || !alive.current || shown.current !== viewer) return;
      setOutbox((all) => [...withFiles.filter((k) => !all.some((i) => i.clientId === k.clientId)), ...all]);
      setRestoredViewer(viewer);
    })();
    return () => { cancelled = true; };
  }, [viewer]);
  // Un invio arrivato al server non ha più bisogno della copia locale del file.
  useEffect(() => {
    if (!viewer) return;
    for (const m of thread?.messages ?? []) if (m.clientId && m.attachment) void dropFile(viewer, m.clientId);
  }, [viewer, thread]);
  useEffect(() => {
    if (viewer && restoredViewer === viewer && shown.current === viewer) saveOutbox(viewer, waiting);
  }, [viewer, restoredViewer, waiting]);

  useEffect(() => { endRef.current?.scrollIntoView({ block: 'end' }); }, [thread?.messages.length, waiting.length, question]);

  const deliver = useCallback(async (item: Unsent) => {
    setBusy(true);
    setNotice(null);
    setOutbox((all) => [...all.filter((i) => i.clientId !== item.clientId), { ...item, state: 'sending', error: undefined }]);
    if (item.kind === 'file' && item.file && viewer) void keepFile(viewer, item.clientId, item.file);
    const fail = (error: string) => setOutbox((all) => all.map((i) => (i.clientId === item.clientId ? { ...i, state: 'error', error } : i)));
    try {
      let result: WebResult;
      if (item.kind === 'file' && item.file) {
        const form = new FormData();
        form.set('file', item.file);
        form.set('clientId', item.clientId);
        if (item.text) form.set('caption', item.text);
        if (ctx) form.set('context', JSON.stringify(ctx));
        if (viewer) form.set('viewer', viewer);
        result = await uploadAgentMediaAction(form);
      } else if (item.kind === 'button' && item.buttonId) {
        result = await sendAgentMessageAction({ kind: 'button', clientId: item.clientId, buttonId: item.buttonId, replyTo: item.replyTo, context: ctx, viewer });
      } else {
        result = await sendAgentMessageAction({ kind: 'text', clientId: item.clientId, text: item.text, replyTo: item.replyTo, context: item.replyTo ? null : ctx, viewer });
      }
      // Se un rientro sulla scheda ha già caricato la nuova persona, una risposta
      // partita con la vecchia sessione non può più sostituire la conversazione.
      if (!alive.current || shown.current !== viewer) return;
      if (result.ok) {
        setPolls(0);
        // Se il server segnala un cambio, show dimentica la conversazione precedente.
        const same = shown.current === null || shown.current === result.thread.viewer;
        show(result.thread);
        if (same && target && item.replyTo?.id === target.id && item.replyTo.revision === target.revision && !result.thread.question) {
          setAnswered(true);
          setDraft('');
        }
        if (same) setOutbox((all) => all.filter((i) => i.clientId !== item.clientId));
      } else if (result.reason === 'identity_changed') {
        identityChanged();
      } else if (result.reason === 'day_changed') {
        // Nulla è stato letto: il testo torna nel campo, con il giorno aggiornato in vista.
        setDay(result.day);
        setNotice(result.message);
        // Un file resta fra i non inviati (non si ricarica): «Riprova» lo manda con il giorno aggiornato.
        if (item.kind === 'file') fail('Non inviato: il giorno di riferimento è cambiato. Controlla e tocca «Riprova».');
        else setOutbox((all) => all.filter((i) => i.clientId !== item.clientId));
        if (item.kind === 'text') setDraft(item.text);
      } else {
        fail(result.message);
      }
    } catch {
      if (alive.current) fail('Non inviato: controlla la connessione e riprova.');
    } finally {
      if (alive.current) setBusy(false);
    }
  }, [ctx, viewer, show, identityChanged, target]);

  // «Riprova» su un messaggio già acquisito: riparte lo stesso evento sul server, senza riscrivere né ricaricare.
  const retryEvent = useCallback(async (clientId: string) => {
    setBusy(true);
    setNotice(null);
    try {
      const result = await retryAgentMessageAction(clientId, shown.current);
      if (!alive.current) return;
      if (result.ok) { setPolls(0); show(result.thread); }
      else if (result.reason === 'identity_changed') identityChanged();
      else if (result.reason === 'error') setNotice(result.message);
    } catch {
      if (alive.current) setNotice('Connessione assente: il messaggio è salvato, riprova tra poco.');
    } finally {
      if (alive.current) setBusy(false);
    }
  }, [show, identityChanged]);

  // Una conferma rimasta senza risposta: se ne verifica l'esito una volta, senza ripeterla.
  useEffect(() => {
    const stuck = (thread?.messages ?? []).flatMap((m) => (m.outcome?.verify ? [m.outcome.proposalId] : [])).find((id) => !verified.current.has(id));
    if (!stuck) return;
    verified.current.add(stuck);
    void (async () => {
      try {
        const result = await verifyAgentOutcomeAction(stuck, shown.current);
        if (!alive.current) return;
        if (result.ok) { setPolls(0); show(result.thread); } else if (result.reason === 'identity_changed') identityChanged();
      } catch { /* la prossima rilettura riprova a mostrarlo */ }
    })();
  }, [thread, show, identityChanged]);

  const discard = (item: Unsent) => {
    setOutbox((all) => all.filter((i) => i.clientId !== item.clientId));
    if (viewer && item.kind === 'file') void dropFile(viewer, item.clientId);
  };

  const sendText = (text: string) => {
    const body = text.trim();
    if (!body || busy || (target && !question?.acceptsText)) return;
    setDraft('');
    void deliver({ clientId: newId(), kind: 'text', text: body, replyTo: target, state: 'sending' });
  };
  const tap = (buttonId: string, title: string) => {
    if (busy) return;
    void deliver({ clientId: newId(), kind: 'button', text: title, buttonId, replyTo: target, state: 'sending' });
  };
  const sendFile = (file: File) => {
    const caption = draft.trim();
    setDraft('');
    void deliver({ clientId: newId(), kind: 'file', text: caption, file, state: 'sending' });
  };

  const startRecording = async () => {
    if (mic !== 'idle' || busy) return;
    const format = voiceFormat();
    if (!format) return;
    setMic('asking');
    setNotice(null);
    let stream: MediaStream | null = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const tracks = stream.getTracks();
      // Il permesso è arrivato a pannello ormai chiuso: il microfono si spegne subito, nulla si registra.
      if (!alive.current) { tracks.forEach((t) => t.stop()); return; }
      const rec = new MediaRecorder(stream, { mimeType: format.mime });
      const chunks: BlobPart[] = [];
      const started = Date.now();
      const timer = window.setInterval(() => { if (alive.current) setSeconds(Math.floor((Date.now() - started) / 1000)); }, 500);
      rec.ondataavailable = (e) => { if (e.data.size > 0) chunks.push(e.data); };
      rec.onstop = () => {
        window.clearInterval(timer);
        tracks.forEach((t) => { t.onended = null; t.stop(); });
        if (recorder.current === rec) recorder.current = null;
        const send = sendVoice.current;
        const why = voiceEnd.current;
        sendVoice.current = false;
        voiceEnd.current = null;
        if (!alive.current) return;
        setMic('idle');
        setSeconds(0);
        if (send && chunks.length > 0) sendFile(new File(chunks, format.name, { type: format.type }));
        else if (why) setNotice(why);
      };
      rec.onerror = () => stopVoice(false, VOICE_BROKEN);
      // Microfono scollegato o permesso tolto durante la registrazione: non è un «invia».
      tracks.forEach((t) => { t.onended = () => stopVoice(false, VOICE_BROKEN); });
      recorder.current = rec;
      sendVoice.current = false;
      voiceEnd.current = null;
      setSeconds(0);
      rec.start();
      setMic('recording');
    } catch {
      stream?.getTracks().forEach((t) => t.stop());
      if (alive.current) {
        setMic('idle');
        setNotice('Non riesco a usare il microfono: controlla il permesso del browser, oppure scrivi il messaggio.');
      }
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3" data-testid="agent-chat">
      {!target && shortcuts.length > 0 && (
        <ul className="flex flex-wrap gap-2" aria-label="Domande suggerite">
          {shortcuts.map((s) => (
            <li key={s.label}>
              <button type="button" disabled={busy} onClick={() => sendText(s.say)} data-testid="agent-shortcut"
                className="inline-flex min-h-[44px] items-center rounded-lg border border-border px-3 text-left text-sm font-semibold text-primary hover:bg-surface-offset disabled:opacity-60">
                {s.label}
              </button>
            </li>
          ))}
        </ul>
      )}

      <div className="min-h-[8rem] flex-1 overflow-y-auto" data-testid="agent-thread">
        {thread === null && !loadError && <p className="text-sm text-ink-muted">Apro la conversazione…</p>}
        {loadError && (
          <p className="text-sm font-semibold text-danger" role="alert">
            {loadError}{' '}
            <button type="button" onClick={() => void reload()} className="font-semibold text-primary link">Riprova</button>
          </p>
        )}
        {!target && thread && thread.messages.length === 0 && waiting.length === 0 && (
          <p className="text-sm text-ink-muted" data-testid="agent-empty">
            Scrivi cosa ti serve, come faresti in chat: una domanda, un&apos;operazione, oppure allega la foto di un documento. Le modifiche partono solo dopo la tua conferma.
          </p>
        )}
        <ol role="log" aria-live="polite" aria-label="Conversazione con l'agente" className="flex flex-col gap-2">
          {thread?.messages.map((m) => <Bubble key={m.key} message={target ? { ...m, buttons: undefined } : m} onTap={tap} onRetry={(id) => void retryEvent(id)} busy={busy || !!target} />)}
          {waiting.map((item) => (
            <li key={item.clientId} className="flex justify-end" data-testid="agent-msg-unsent" data-state={item.state}>
              <div className={cn('max-w-[88%] rounded-xl px-3 py-2 text-sm', item.state === 'error' ? 'border border-danger bg-bg text-ink' : 'bg-primary/70 text-primary-fg')}>
                {item.kind === 'file' && <p className="flex items-center gap-1.5 font-semibold"><FileText size={14} aria-hidden="true" /> <span className="break-all">{item.file?.name ?? item.fileName ?? 'File'}</span></p>}
                {item.text && <p className="break-words">{item.text}</p>}
                {item.state === 'sending' ? <p className="text-xs opacity-80">Invio…</p> : (
                  <p className="mt-1 flex flex-wrap items-center gap-x-3 text-xs">
                    <span className="font-semibold text-danger">{item.error ?? 'Non inviato'}</span>
                    {(item.kind !== 'file' || item.file) && (
                      <button type="button" disabled={busy || (!!target && (target.id !== item.replyTo?.id || target.revision !== item.replyTo.revision))} onClick={() => void deliver(item)} data-testid="agent-retry" className="inline-flex min-h-[44px] items-center font-semibold text-primary link">Riprova</button>
                    )}
                    <button type="button" onClick={() => discard(item)} data-testid="agent-discard" className="inline-flex min-h-[44px] items-center font-semibold text-ink-muted link">Scarta</button>
                  </p>
                )}
              </div>
            </li>
          ))}
        </ol>
        {thread?.pending && polls >= POLL_MAX && (
          <p className="mt-2 text-sm text-ink-muted">
            Sta richiedendo più del previsto.{' '}
            <button type="button" onClick={() => { setPolls(0); void reload(); }} className="font-semibold text-primary link">Ricontrolla</button>
          </p>
        )}
        {target && thread && (
          <section aria-label="Domanda selezionata" className="mt-3 space-y-2 rounded-xl border border-primary bg-surface-2 p-3 text-sm" data-testid="agent-selected-question">
            {question ? (
              <>
                <p className="whitespace-pre-line break-words font-semibold"><Rich text={question.body} /></p>
                {question.buttons.map(b => (
                  <button type="button" key={b.id} disabled={busy} onClick={() => tap(b.id, b.title)}
                    className="block min-h-[44px] w-full break-words rounded-lg border border-border bg-bg px-3 py-2 text-left font-semibold text-primary hover:bg-surface-offset disabled:opacity-60">
                    {b.title}
                  </button>
                ))}
              </>
            ) : <p role="status">La domanda è cambiata o è già chiusa. Controlla «Da confermare».</p>}
          </section>
        )}
        <div ref={endRef} />
      </div>

      {notice && <p className="text-sm font-semibold text-warning-strong" role="status" data-testid="agent-notice">{notice}</p>}
      {!target && thread && thread.elsewhere > 0 && (
        <p className="text-sm text-ink-muted" data-testid="agent-elsewhere">
          {thread.elsewhere === 1 ? 'Hai una proposta aperta' : `Hai ${thread.elsewhere} proposte aperte`} in un&apos;altra chat o nell&apos;app:{' '}
          <Link href="/activity?coda=oggi" className="font-semibold text-primary link">Da confermare</Link>
        </p>
      )}

      {(!target || question?.acceptsText) && <form className="flex items-end gap-2 border-t border-divider pt-3" onSubmit={(e) => { e.preventDefault(); sendText(draft); }}>
        {!target && <input ref={fileRef} type="file" accept={ACCEPT} className="sr-only" tabIndex={-1} aria-hidden="true" data-testid="agent-file"
          onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) sendFile(f); }} />}
        {!target && mic !== 'recording' && <button type="button" onClick={() => fileRef.current?.click()} disabled={busy} aria-label="Allega una foto, un PDF o un vocale" data-testid="agent-attach"
          className="inline-flex size-11 shrink-0 items-center justify-center rounded-lg border border-border text-primary hover:bg-surface-offset disabled:opacity-60">
          <Paperclip size={18} aria-hidden="true" />
        </button>}
        {!target && canRecord && mic !== 'recording' && (
          <button type="button" onClick={() => void startRecording()} disabled={busy || mic === 'asking'} aria-label="Registra un vocale" data-testid="agent-record"
            className="inline-flex size-11 shrink-0 items-center justify-center rounded-lg border border-border text-primary hover:bg-surface-offset disabled:opacity-60">
            <Mic size={18} aria-hidden="true" />
          </button>
        )}
        {mic === 'recording' && (
          // In registrazione il campo lascia il posto a due scelte scritte: nessun gesto ambiguo manda un vocale.
          <div className="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-2" data-testid="agent-recording">
            <p className="mr-auto flex items-center gap-2 text-sm font-semibold text-danger tabular-nums" role="status">
              <span className="size-2.5 rounded-full bg-danger motion-safe:animate-pulse" aria-hidden="true" /> Registro… {clock(seconds)}
            </p>
            <button type="button" onClick={() => stopVoice(false, VOICE_CANCELLED)} data-testid="agent-record-cancel"
              className="inline-flex min-h-[44px] items-center rounded-lg border border-border px-3 text-sm font-semibold text-primary hover:bg-surface-offset">
              Annulla
            </button>
            <button type="button" onClick={() => stopVoice(true)} data-testid="agent-record-send"
              className="inline-flex min-h-[44px] items-center rounded-lg bg-primary px-3 text-sm font-semibold text-primary-fg hover:bg-primary-hover">
              Ferma e invia
            </button>
          </div>
        )}
        {mic !== 'recording' && <>
        <label htmlFor="agent-input" className="sr-only">Messaggio per l&apos;agente</label>
        <textarea id="agent-input" ref={inputRef} value={draft} onChange={(e) => setDraft(e.target.value)} rows={1} maxLength={2000} data-testid="agent-input"
          disabled={!!target && busy} placeholder={target ? 'Scrivi la risposta…' : placeholder} enterKeyHint="send"
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); sendText(draft); } }}
          className="max-h-32 min-h-[44px] min-w-0 flex-1 resize-none rounded-xl border border-border bg-bg px-3 py-2.5 text-base" />
        <button type="submit" disabled={busy || draft.trim() === ''} aria-label="Invia" data-testid="agent-send"
          className="inline-flex size-11 shrink-0 items-center justify-center rounded-xl bg-primary text-primary-fg hover:bg-primary-hover disabled:opacity-60">
          <SendHorizontal size={18} aria-hidden="true" />
        </button>
        </>}
      </form>}
    </div>
  );
}
