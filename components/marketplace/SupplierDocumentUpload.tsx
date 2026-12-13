'use client';

// =============================================================================
// components/marketplace/SupplierDocumentUpload.tsx
// Il fornitore invia il DDT (o la fattura) di un ordine col file originale, numero
// e data. La pasticceria lo trova sull'ordine e nella sua area Documenti, con le
// righe dell'ordine già pronte per il confronto.
//
// Campi controllati e file tenuto in memoria: se l'invio si interrompe (rete,
// errore del server) tutto resta compilato e «Riprova» rimanda lo stesso file.
// Il server riconosce lo stesso file: un nuovo tentativo non crea un secondo documento.
// L'azione gira in una transizione con try/catch: una connessione caduta è un
// messaggio qui, non la pagina d'errore.
// =============================================================================

import { businessToday } from '@/lib/business-calendar';
import { useId, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { supplierUploadDocumentAction } from '@/modules/documents/actions';
import type { SentDocumentView } from '@/modules/documents/service';

const MAX_BYTES = 10 * 1024 * 1024; // come il bucket (031) e lib/upload-validation
const ACCEPT = 'application/pdf,image/jpeg,image/png,image/webp';
const field = 'min-h-[44px] w-full rounded-lg border border-border px-3 py-2.5 text-base sm:text-sm bg-surface-2 focus:outline-none focus:ring-2 focus:ring-focus-ring focus:border-focus';

const TYPE_LABEL: Record<string, string> = { delivery_note: 'DDT', invoice: 'Fattura' };

function sizeLabel(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1).replace('.', ',')} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function dateLabel(iso: string): string {
  return iso.split('-').reverse().join('/');
}

type Phase =
  | { kind: 'idle' }
  | { kind: 'sending' }
  | { kind: 'sent'; message: string }
  | { kind: 'error'; message: string; network: boolean };

export function SupplierDocumentUpload({ orderId, sent }: { orderId: string; sent: SentDocumentView[] }) {
  const router = useRouter();
  const id = useId();
  const fileInput = useRef<HTMLInputElement>(null);
  const [documentType, setDocumentType] = useState('delivery_note');
  const [documentNumber, setDocumentNumber] = useState('');
  const [documentDate, setDocumentDate] = useState(() => businessToday());
  const [file, setFile] = useState<File | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const [pending, startTransition] = useTransition();
  const busy = pending || phase.kind === 'sending';

  function pickFile(f: File | null) {
    setPhase({ kind: 'idle' });
    if (f && f.size > MAX_BYTES) {
      setFile(null);
      if (fileInput.current) fileInput.current.value = '';
      setPhase({ kind: 'error', message: `Il file pesa ${sizeLabel(f.size)}: il massimo è 10 MB.`, network: false });
      return;
    }
    setFile(f);
  }

  function send(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return; // doppio tocco: un solo invio
    if (!file) { setPhase({ kind: 'error', message: 'Scegli il file del documento (PDF o foto).', network: false }); fileInput.current?.focus(); return; }
    if (!documentNumber.trim()) { setPhase({ kind: 'error', message: 'Scrivi il numero del documento.', network: false }); return; }
    const fd = new FormData();
    fd.set('marketplaceOrderId', orderId);
    fd.set('documentType', documentType);
    fd.set('documentNumber', documentNumber.trim());
    fd.set('documentDate', documentDate);
    fd.set('file', file);
    setPhase({ kind: 'sending' });
    startTransition(async () => {
      try {
        const r = await supplierUploadDocumentAction({ status: 'idle' }, fd);
        if (r.status === 'success') {
          setPhase({ kind: 'sent', message: r.message });
          setFile(null);
          setDocumentNumber('');
          if (fileInput.current) fileInput.current.value = '';
          router.refresh();
        } else if (r.status === 'error') {
          setPhase({ kind: 'error', message: r.error, network: false });
        }
      } catch {
        setPhase({
          kind: 'error',
          network: true,
          message: 'Connessione interrotta: non so se il documento è arrivato. Riprova: lo stesso file non viene inviato due volte.',
        });
      }
    });
  }

  return (
    <div className="bg-surface-2 rounded-xl border border-border p-4 sm:p-5" data-testid="supplier-document-upload">
      <h2 className="font-semibold mb-1">Invia il DDT o la fattura</h2>
      <p className="text-xs text-ink-muted mb-3">
        Allega il file originale con numero e data. La pasticceria lo trova su questo ordine e fra i suoi documenti.
        L&apos;invio non carica la merce a magazzino: lo fa la pasticceria quando la riceve.
      </p>

      {sent.length > 0 && (
        <ul className="mb-4 divide-y divide-divider rounded-lg border border-border" aria-label="Documenti già inviati" data-testid="supplier-sent-documents">
          {sent.map((d) => (
            <li key={d.id} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
              <span className="min-w-0">
                <span className="font-medium">{TYPE_LABEL[d.documentType] ?? 'Documento'}{d.documentNumber ? ` n. ${d.documentNumber}` : ''}</span>
                <span className="text-ink-muted"> del {dateLabel(d.documentDate)}</span>
                {!d.hasFile && <span className="block text-xs text-ink-muted">Solo riferimenti, senza file</span>}
              </span>
              {d.fileUrl && (
                <a href={d.fileUrl} target="_blank" rel="noopener noreferrer" className="shrink-0 inline-flex items-center min-h-[44px] text-xs font-semibold text-primary hover:underline">
                  Apri il file
                </a>
              )}
            </li>
          ))}
        </ul>
      )}

      <form onSubmit={send} className="space-y-3" noValidate>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label htmlFor={`${id}-type`} className="block text-xs text-ink-muted mb-1">Tipo</label>
            <select id={`${id}-type`} name="documentType" value={documentType} onChange={(e) => setDocumentType(e.target.value)} className={field} disabled={busy}>
              <option value="delivery_note">DDT</option>
              <option value="invoice">Fattura</option>
            </select>
          </div>
          <div>
            <label htmlFor={`${id}-number`} className="block text-xs text-ink-muted mb-1">Numero</label>
            <input id={`${id}-number`} name="documentNumber" type="text" maxLength={100} required value={documentNumber} onChange={(e) => setDocumentNumber(e.target.value)} placeholder="es. 142/2026" className={field} disabled={busy} />
          </div>
        </div>
        <div>
          <label htmlFor={`${id}-date`} className="block text-xs text-ink-muted mb-1">Data del documento</label>
          <input id={`${id}-date`} name="documentDate" type="date" required value={documentDate} onChange={(e) => setDocumentDate(e.target.value)} className={field} disabled={busy} />
        </div>
        <div>
          <label htmlFor={`${id}-file`} className="block text-xs text-ink-muted mb-1">File (PDF, JPEG, PNG o WebP, massimo 10 MB)</label>
          <input
            ref={fileInput}
            id={`${id}-file`}
            name="file"
            type="file"
            accept={ACCEPT}
            onChange={(e) => pickFile(e.target.files?.[0] ?? null)}
            className="block w-full text-sm file:mr-3 file:min-h-[44px] file:rounded-lg file:border file:border-border file:bg-surface file:px-3 file:text-sm"
            disabled={busy}
          />
          {file && (
            <p className="mt-1 text-xs text-ink-muted" data-testid="supplier-document-file">
              {file.name} · {sizeLabel(file.size)}
            </p>
          )}
        </div>

        <div aria-live="polite" className="min-h-[1rem]">
          {phase.kind === 'sending' && <p className="text-sm text-ink-muted">Invio di {file?.name ?? 'documento'} in corso…</p>}
          {phase.kind === 'sent' && <p role="status" className="text-sm text-success-strong" data-testid="supplier-document-sent">{phase.message}</p>}
          {phase.kind === 'error' && <p role="alert" className="text-sm text-danger" data-testid="supplier-document-error">{phase.message}</p>}
        </div>

        <button
          type="submit"
          disabled={busy}
          className="inline-flex items-center justify-center gap-2 min-h-[44px] w-full py-2.5 bg-primary text-primary-fg rounded-lg text-sm font-semibold hover:bg-primary-hover transition-colors disabled:opacity-60"
        >
          {busy ? 'Invio in corso…' : phase.kind === 'error' && phase.network ? 'Riprova l\'invio' : `Invia ${documentType === 'invoice' ? 'la fattura' : 'il DDT'}`}
        </button>
      </form>
    </div>
  );
}
