// =============================================================================
// <OrderDocuments> — lato pasticceria: DDT e fatture che il fornitore ha inviato
// per un ordine condiviso. Il file originale si apre da qui, senza ricaricarlo;
// i documenti storici con soli riferimenti restano leggibili.
// =============================================================================

import Link from 'next/link';
import type { SentDocumentView } from '@/modules/documents/service';

const TYPE_LABEL: Record<string, string> = { delivery_note: 'DDT', invoice: 'Fattura', order_confirmation: 'Conferma d\'ordine', credit_note: 'Nota di credito' };

export function OrderDocuments({ documents }: { documents: SentDocumentView[] }) {
  if (documents.length === 0) return null;
  return (
    <section className="bg-surface-2 rounded-xl border border-border p-4 sm:p-5" aria-labelledby="order-docs-title" data-testid="order-documents">
      <h2 id="order-docs-title" className="font-semibold mb-2">Documenti del fornitore</h2>
      <ul className="divide-y divide-divider">
        {documents.map((d) => (
          <li key={d.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2 text-sm">
            <span className="min-w-0">
              <span className="font-medium">{TYPE_LABEL[d.documentType] ?? 'Documento'}{d.documentNumber ? ` n. ${d.documentNumber}` : ''}</span>
              <span className="text-ink-muted"> del {d.documentDate.split('-').reverse().join('/')}</span>
              {!d.hasFile && <span className="block text-xs text-ink-muted">Solo riferimenti: il fornitore non ha allegato il file</span>}
            </span>
            <span className="flex items-center gap-3 shrink-0">
              {d.fileUrl && (
                <a href={d.fileUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center min-h-[44px] text-xs font-semibold text-primary hover:underline" data-testid="order-document-file">
                  Apri l&apos;originale
                </a>
              )}
              <Link href={`/documents/${d.id}`} className="inline-flex items-center min-h-[44px] text-xs text-ink-muted hover:text-ink">
                Scheda documento
              </Link>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
