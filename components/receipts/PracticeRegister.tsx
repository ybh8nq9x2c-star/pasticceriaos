'use client';

// «Registra questo DDT» nel pannello della pratica (100): l'anteprima è quella della chat, calcolata adesso dal
// server; il tocco la ricontrolla e, se nel frattempo è cambiata (residuo dell'ordine, un'altra conferma), non
// registra nulla e mostra la ripartizione aggiornata. «Conferma intero ricevimento» resta un'altra azione.
import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { registerPracticeAction } from '@/modules/whatsapp/site-actions';
import type { PracticePreview } from '@/modules/whatsapp/site-practice';

export function PracticeRegister({ receiptId, documentId, label, initial, message }: { receiptId: string; documentId: string | null; label: string; initial: PracticePreview | null; message: string | null }) {
  const router = useRouter();
  const [preview, setPreview] = useState(initial);
  // La pagina riletta porta un'anteprima nuova (o nessuna): si segue, salvo dopo un esito già mostrato.
  const [seenInitial, setSeenInitial] = useState(initial?.seen ?? null);
  if ((initial?.seen ?? null) !== seenInitial) { setSeenInitial(initial?.seen ?? null); setPreview(initial); }
  const [requestKey] = useState(() => crypto.randomUUID());
  const [note, setNote] = useState<{ tone: 'warn' | 'error'; text: string } | null>(null);
  const [done, setDone] = useState<string[] | null>(null);
  const [pending, start] = useTransition();

  const register = () => start(async () => {
    if (!preview) return;
    const out = await registerPracticeAction({ receiptId, documentId, seen: preview.seen, requestKey });
    if (out.outcome === 'applied') { setDone(out.lines); setNote(null); router.refresh(); return; }
    if (out.outcome === 'changed') { setPreview(out.preview); setNote({ tone: 'warn', text: out.message }); router.refresh(); return; }
    setNote({ tone: 'error', text: out.message });
  });

  if (done) {
    return (
      <div className="rounded-lg border border-success-soft bg-success-light p-3 text-sm space-y-0.5" data-testid="practice-register-receipt">
        {done.map((x, i) => <p key={i} className={i === 0 ? 'font-semibold text-ink' : 'text-ink'}>{x}</p>)}
      </div>
    );
  }
  if (!preview) return message ? <p className="text-sm text-ink-muted" data-testid="practice-register-not-ready">{message}</p> : null;
  return (
    <div className="rounded-lg border border-border bg-surface p-3 space-y-2" data-testid="practice-register">
      <div className="text-sm space-y-0.5" data-testid="practice-register-preview">
        {preview.lines.map((x, i) => <p key={i} className={x.startsWith('   ') ? 'pl-4 text-ink-muted whitespace-pre-wrap' : 'text-ink whitespace-pre-wrap'}>{x.trim()}</p>)}
      </div>
      {note && <p className={note.tone === 'warn' ? 'text-sm text-warning-strong' : 'text-sm text-danger'} data-testid="practice-register-note">{note.text}</p>}
      <button type="button" onClick={register} disabled={pending} data-testid="practice-register-button"
        className="min-h-[44px] rounded-lg bg-primary px-4 text-sm font-semibold text-primary-fg border border-transparent hover:bg-primary-hover disabled:opacity-60">
        {pending ? 'Registro…' : preview.confirmLabel === 'È un’altra consegna' ? preview.confirmLabel : label}
      </button>
      <p className="text-xs text-ink-muted">Registra solo questo DDT: le bozze di altri DDT restano in bozza. L'intero ricevimento si conferma a parte, con «Conferma e aggiorna magazzino».</p>
    </div>
  );
}
