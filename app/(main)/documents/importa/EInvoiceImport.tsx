'use client';

import Link from 'next/link';
import { useRef, useState, useTransition } from 'react';
import { DOCUMENT_TYPE_LABELS } from '@/modules/documents/types';
import { vatKeyLabel } from '@/modules/fiscal/document-vat';
import { importEInvoiceAction, previewEInvoiceAction, type EInvoiceImportState, type EInvoicePreviewState } from './actions';

const fieldClass = 'min-h-[44px] w-full rounded-lg border border-border px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-focus-ring focus:border-focus bg-surface-2';
const primary = 'inline-flex min-h-[44px] items-center justify-center rounded-lg bg-primary px-4 py-2.5 text-sm font-semibold text-primary-fg hover:bg-primary-hover disabled:opacity-60';
const eur = (v: number) => `${v.toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
const day = (iso: string) => iso.split('-').reverse().join('/');

export function EInvoiceImport({ suppliers }: { suppliers: { id: string; name: string }[] }) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<EInvoicePreviewState>({ status: 'idle' });
  const [result, setResult] = useState<EInvoiceImportState>({ status: 'idle' });
  const [supplierId, setSupplierId] = useState('');
  const [pending, start] = useTransition();

  const fileData = () => {
    const fd = new FormData();
    const file = fileRef.current?.files?.[0];
    if (file) fd.set('file', file);
    return fd;
  };

  function read() {
    setResult({ status: 'idle' });
    start(async () => {
      const next = await previewEInvoiceAction(fileData());
      setPreview(next);
      setSupplierId(next.status === 'preview' ? next.preview.supplierMatch?.id ?? '' : '');
    });
  }

  function confirm() {
    start(async () => {
      const fd = fileData();
      fd.set('supplierId', supplierId);
      setResult(await importEInvoiceAction(fd));
    });
  }

  const p = preview.status === 'preview' ? preview.preview : null;
  const importable = p?.bodies.filter((b) => !b.blocked && b.twin !== 'same_file') ?? [];

  if (result.status === 'done') {
    const o = result.outcome;
    return (
      <section className="space-y-3 rounded-xl border border-border bg-surface-2 p-5" data-testid="einvoice-done" aria-live="polite">
        <h2 className="text-lg font-semibold text-ink">Fatto</h2>
        <ul className="space-y-2 text-sm text-ink">
          {o.documents.map((d) => (
            <li key={d.documentId} data-testid="einvoice-done-document" data-result={d.result} data-vat={d.vatStatus}>
              {DOCUMENT_TYPE_LABELS[d.documentType]} n. {d.number}:{' '}
              {d.result === 'imported' ? 'importata.' : d.result === 'correction' ? 'importata; sostituisce la registrazione che c’era già (nel riepilogo IVA conta solo questa).' : 'era già in archivio, non l’ho riscritta.'}{' '}
              {d.vatStatus !== 'ok' && <span className="font-semibold text-warning-strong">L’IVA non torna: controllala nel documento. </span>}
              <Link href={`/documents/${d.documentId}`} className="link font-semibold text-primary">Apri →</Link>
            </li>
          ))}
          {o.skipped.map((s) => <li key={s.number} className="text-warning-strong">N. {s.number} non importata: {s.reason}</li>)}
        </ul>
        {o.supplierVatSaved && <p className="text-xs text-ink-muted">Ho salvato la partita IVA sul fornitore: le prossime fatture lo riconoscono da sole.</p>}
        {o.ingredientRatesSet > 0 && <p className="text-xs text-ink-muted">Ho indicato l’aliquota IVA d’acquisto su {o.ingredientRatesSet} {o.ingredientRatesSet === 1 ? 'ingrediente che non l’aveva' : 'ingredienti che non l’avevano'}, com’è scritta in fattura.</p>}
        {o.signed && <p className="text-xs text-ink-muted">Il file era firmato: ho estratto il contenuto, la firma non è stata verificata.</p>}
        <p className="text-xs text-ink-muted">Il file XML non viene archiviato qui: l’originale resta nel tuo cassetto fiscale.</p>
      </section>
    );
  }

  return (
    <div className="space-y-5">
      <section className="space-y-3 rounded-xl border border-border bg-surface-2 p-5">
        <label htmlFor="einvoice-file" className="block text-sm font-medium text-ink">File della fattura</label>
        <input id="einvoice-file" ref={fileRef} type="file" accept=".xml,.p7m,text/xml,application/xml,application/pkcs7-mime" className={fieldClass}
          onChange={() => { setPreview({ status: 'idle' }); setResult({ status: 'idle' }); }} data-testid="einvoice-file" />
        <button type="button" onClick={read} disabled={pending} className={primary} data-testid="einvoice-read">
          {pending && !p ? 'Leggo…' : 'Leggi il file'}
        </button>
        {preview.status === 'error' && <p role="alert" className="text-sm font-semibold text-danger" data-testid="einvoice-error">{preview.error}</p>}
      </section>

      {p && (
        <section className="space-y-4 rounded-xl border border-border bg-surface-2 p-5" data-testid="einvoice-preview">
          <div>
            <h2 className="text-lg font-semibold text-ink">{p.supplier.name ?? 'Fornitore senza nome'}</h2>
            <p className="text-xs text-ink-muted">Partita IVA {p.supplier.vatNumber ?? 'non indicata'}{p.signed ? ' · file firmato (firma non verificata)' : ''}</p>
          </div>

          {p.bodies.map((b) => (
            <div key={b.index} className="space-y-2 border-t border-divider pt-3" data-testid="einvoice-body" data-vat={b.vatStatus}>
              <p className="text-sm font-semibold text-ink">
                {b.docTypeLabel} n. {b.number} del {day(b.date)}{b.total !== null ? ` · totale ${eur(b.total)}` : ''} · {b.linesCount} {b.linesCount === 1 ? 'riga' : 'righe'}
              </p>
              <table className="w-full text-sm" data-testid="einvoice-summary">
                <thead><tr className="text-left text-xs text-ink-muted"><th className="py-1 font-medium">IVA</th><th className="py-1 text-right font-medium">Imponibile</th><th className="py-1 text-right font-medium">Imposta</th></tr></thead>
                <tbody>
                  {b.summary.map((s) => (
                    <tr key={`${s.vatRate}-${s.vatNature ?? ''}`} className="border-t border-divider">
                      <td className="py-1">{vatKeyLabel(s.vatRate, s.vatNature)}</td>
                      <td className="py-1 text-right font-mono tnum">{eur(s.taxable)}</td>
                      <td className="py-1 text-right font-mono tnum">{eur(s.tax)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className={`text-sm ${b.vatStatus === 'ok' ? 'text-success-strong' : 'font-semibold text-warning-strong'}`} data-testid="einvoice-vat-check">{b.vatHeadline}</p>
              {b.vatIssues.length > 0 && <ul className="list-disc space-y-1 pl-5 text-sm text-ink">{b.vatIssues.map((t) => <li key={t}>{t}</li>)}</ul>}
              {b.blocked && <p className="text-sm font-semibold text-warning-strong" data-testid="einvoice-blocked">Non la importo: {b.blocked}</p>}
              {b.twin === 'same_file' && <p className="text-sm text-ink-muted" data-testid="einvoice-twin">Questo file è già in archivio: non verrà riscritto.</p>}
              {b.twin === 'same_identity' && <p className="text-sm text-ink-muted" data-testid="einvoice-twin">Una fattura con lo stesso fornitore, numero e data è già in archivio (da un altro file, da una foto o scritta a mano): questo XML la sostituisce, e nel riepilogo IVA conterà solo questo.</p>}
            </div>
          ))}

          {importable.length > 0 && (
            <div className="space-y-3 border-t border-divider pt-3">
              <label htmlFor="einvoice-supplier" className="block text-sm font-medium text-ink">Fornitore in anagrafica</label>
              <select id="einvoice-supplier" value={supplierId} onChange={(e) => setSupplierId(e.target.value)} className={fieldClass} data-testid="einvoice-supplier">
                <option value="">Scegli il fornitore…</option>
                {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
              <p className="text-xs text-ink-muted">
                {p.supplierMatch ? `Riconosciuto ${p.supplierMatch.by === 'vat' ? 'dalla partita IVA' : 'dal nome'}: ${p.supplierMatch.name}.`
                  : 'Non riconosco questo fornitore: scegli tu quello giusto. Salvo la sua partita IVA, così la prossima volta lo riconosco.'}{' '}
                {suppliers.length === 0 && <Link href="/suppliers/new" className="link font-semibold text-primary">Aggiungi il fornitore →</Link>}
              </p>
              <button type="button" onClick={confirm} disabled={pending || supplierId === ''} className={primary} data-testid="einvoice-import">
                {pending ? 'Importo…' : importable.length === 1 ? 'Importa la fattura' : `Importa ${importable.length} fatture`}
              </button>
              {result.status === 'error' && <p role="alert" className="text-sm font-semibold text-danger" data-testid="einvoice-import-error">{result.error}</p>}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
