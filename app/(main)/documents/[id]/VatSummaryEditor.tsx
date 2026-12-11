'use client';

// =============================================================================
// app/(main)/documents/[id]/VatSummaryEditor.tsx — 106.
// Il riepilogo IVA di una fattura registrata a mano o letta da una foto si
// scrive (o si corregge) qui, guardando il documento: aliquota, imponibile,
// imposta. Una fattura importata dal file XML non passa di qui.
// =============================================================================

import { useActionState, useState } from 'react';
import { IDLE_STATE, type ActionState } from '@/lib/utils';
import { setDocumentVatSummaryAction } from '@/modules/documents/actions';
import { SubmitButton } from '@/components/ui/SubmitButton';

interface Row { vatRate: string; taxable: string; tax: string }
const field = 'min-h-[44px] w-full rounded-lg border border-border bg-surface-2 px-2 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-focus-ring';
const money = (v: number) => v.toFixed(2).replace('.', ',');

export function VatSummaryEditor({ documentId, initial, hasSummary }: {
  documentId: string; initial: { vatRate: number; taxable: number; tax: number }[]; hasSummary: boolean;
}) {
  const bound = setDocumentVatSummaryAction.bind(null, documentId) as (prev: ActionState, formData: FormData) => Promise<ActionState>;
  const [state, formAction] = useActionState(bound, IDLE_STATE);
  const [rows, setRows] = useState<Row[]>(() => (initial.length > 0
    ? initial.map((r) => ({ vatRate: String(r.vatRate), taxable: money(r.taxable), tax: money(r.tax) }))
    : [{ vatRate: '', taxable: '', tax: '' }]));
  const set = (i: number, key: keyof Row, value: string) => setRows((p) => p.map((r, k) => (k === i ? { ...r, [key]: value } : r)));

  return (
    <details className="border-t border-divider pt-3" data-testid="doc-vat-editor">
      <summary className="inline-flex min-h-[44px] cursor-pointer items-center text-sm font-semibold text-primary">
        {hasSummary ? 'Correggi il riepilogo IVA' : 'Scrivi il riepilogo IVA'}
      </summary>
      <form action={formAction} className="mt-2 space-y-3">
        <p className="text-xs text-ink-muted">Copia le cifre dal piede del documento: per ogni aliquota, imponibile e imposta. Non calcolo nulla al posto tuo: controllo solo che tornino.</p>
        {rows.map((r, i) => (
          <div key={i} className="grid grid-cols-[minmax(0,5.5rem)_minmax(0,1fr)_minmax(0,1fr)_auto] items-end gap-2">
            <label className="block text-xs text-ink-muted">Aliquota
              <select name={`vatRate-${i}`} value={r.vatRate} onChange={(e) => set(i, 'vatRate', e.target.value)} className={field} data-testid="doc-vat-editor-rate">
                <option value="">—</option>
                {[4, 5, 10, 22].map((v) => <option key={v} value={v}>{v}%</option>)}
              </select>
            </label>
            <label className="block text-xs text-ink-muted">Imponibile (€)
              <input name={`taxable-${i}`} inputMode="decimal" value={r.taxable} onChange={(e) => set(i, 'taxable', e.target.value)} className={`${field} font-mono`} data-testid="doc-vat-editor-taxable" />
            </label>
            <label className="block text-xs text-ink-muted">Imposta (€)
              <input name={`tax-${i}`} inputMode="decimal" value={r.tax} onChange={(e) => set(i, 'tax', e.target.value)} className={`${field} font-mono`} data-testid="doc-vat-editor-tax" />
            </label>
            <button type="button" aria-label={`Togli la riga ${i + 1}`} onClick={() => setRows((p) => (p.length > 1 ? p.filter((_, k) => k !== i) : [{ vatRate: '', taxable: '', tax: '' }]))}
              className="min-h-[44px] min-w-[44px] rounded-lg text-lg text-ink-muted hover:text-danger">×</button>
          </div>
        ))}
        {rows.length < 8 && (
          <button type="button" onClick={() => setRows((p) => [...p, { vatRate: '', taxable: '', tax: '' }])} className="inline-flex min-h-[44px] items-center text-sm font-semibold text-primary">
            + Aggiungi un’aliquota
          </button>
        )}
        {state.status === 'error' && <p className="text-sm text-danger" role="alert" data-testid="doc-vat-editor-error">{state.error}</p>}
        {state.status === 'success' && <p className="text-sm text-success-strong" role="status" data-testid="doc-vat-editor-saved">{state.message}</p>}
        <SubmitButton pendingLabel="Salvo…" className="inline-flex min-h-[44px] items-center justify-center rounded-lg bg-primary px-4 text-sm font-semibold text-primary-fg hover:bg-primary-hover">
          Salva il riepilogo IVA
        </SubmitButton>
      </form>
    </details>
  );
}
