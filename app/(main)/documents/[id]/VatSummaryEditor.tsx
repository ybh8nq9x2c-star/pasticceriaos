'use client';

// =============================================================================
// app/(main)/documents/[id]/VatSummaryEditor.tsx — 106.
// Il riepilogo IVA di una fattura registrata a mano o letta da una foto si
// scrive (o si corregge) qui, guardando il documento: aliquota, imponibile,
// imposta. Una fattura importata dal file XML non passa di qui.
// =============================================================================

import { useActionState, useState } from 'react';
import { ChevronDown, Plus, Trash2 } from 'lucide-react';
import { IDLE_STATE, type ActionState } from '@/lib/utils';
import { setDocumentVatSummaryAction } from '@/modules/documents/actions';
import { SubmitButton } from '@/components/ui/SubmitButton';

interface Row { vatRate: string; taxable: string; tax: string }
const field = 'mt-1 min-h-11 w-full min-w-0 rounded-lg border border-border bg-surface-2 px-2 py-2 text-base text-ink focus:outline-none focus:ring-2 focus:ring-focus-ring sm:text-sm';
const money = (v: number) => v.toFixed(2).replace('.', ',');

export function VatSummaryEditor({ documentId, initial, hasSummary, estimated = false }: {
  documentId: string; initial: { vatRate: number; taxable: number; tax: number }[]; hasSummary: boolean; estimated?: boolean;
}) {
  const bound = setDocumentVatSummaryAction.bind(null, documentId) as (prev: ActionState, formData: FormData) => Promise<ActionState>;
  const [state, formAction] = useActionState(bound, IDLE_STATE);
  const [rows, setRows] = useState<Row[]>(() => (initial.length > 0
    ? initial.map((r) => ({ vatRate: String(r.vatRate), taxable: money(r.taxable), tax: money(r.tax) }))
    : [{ vatRate: '', taxable: '', tax: '' }]));
  const [verified, setVerified] = useState(false);
  const update = (change: (current: Row[]) => Row[]) => {
    setVerified(false);
    setRows(change);
  };
  const set = (i: number, key: keyof Row, value: string) => update((p) => p.map((r, k) => (k === i ? { ...r, [key]: value } : r)));

  return (
    <details className="group border-t border-divider pt-1" data-testid="doc-vat-editor">
      <summary className="flex min-h-11 cursor-pointer items-center justify-between gap-2 text-sm font-semibold text-primary">
        {estimated ? 'Verifica la stima IVA' : hasSummary ? 'Correggi il riepilogo IVA' : 'Scrivi il riepilogo IVA'}
        <ChevronDown aria-hidden size={18} className="group-open:rotate-180" />
      </summary>
      <form action={formAction} className="mt-2 space-y-3">
        <p className="text-sm text-ink-muted">
          {estimated ? 'Confronta aliquote, imponibili e imposte con la fattura originale o con il suo XML. Correggi eventuali differenze prima di salvare.'
            : 'Copia dal riepilogo in fondo al documento l’imponibile e l’imposta di ogni aliquota.'}
        </p>
        {rows.map((r, i) => (
          <div key={i} className="grid grid-cols-2 items-end gap-2 border-t border-divider pt-3 sm:grid-cols-[minmax(0,5.5rem)_minmax(0,1fr)_minmax(0,1fr)_auto]">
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
            <button type="button" aria-label={`Togli la riga ${i + 1}`} onClick={() => update((p) => (p.length > 1 ? p.filter((_, k) => k !== i) : [{ vatRate: '', taxable: '', tax: '' }]))}
              className="col-start-2 row-start-1 inline-flex min-h-11 min-w-11 items-center justify-center justify-self-end rounded-lg text-ink-muted hover:bg-surface-offset hover:text-danger sm:col-auto sm:row-auto">
              <Trash2 size={17} aria-hidden />
            </button>
          </div>
        ))}
        {rows.length < 8 && (
          <button type="button" onClick={() => update((p) => [...p, { vatRate: '', taxable: '', tax: '' }])} className="inline-flex min-h-[44px] items-center text-sm font-semibold text-primary">
            <Plus aria-hidden size={17} className="mr-1" /> Aggiungi un’aliquota
          </button>
        )}
        {state.status === 'error' && <p className="text-sm text-danger" role="alert" data-testid="doc-vat-editor-error">{state.error}</p>}
        {state.status === 'success' && <p className="text-sm text-success-strong" role="status" data-testid="doc-vat-editor-saved">{state.message}</p>}
        {estimated && (
          <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm font-medium text-ink">
            <input type="checkbox" required checked={verified} onChange={event => setVerified(event.target.checked)}
              className="size-5 shrink-0 accent-primary" data-testid="doc-vat-verified" />
            Ho verificato le aliquote e gli importi sulla fattura.
          </label>
        )}
        <SubmitButton pendingLabel="Salvo…" disabled={estimated && !verified} className="min-h-11 rounded-lg bg-primary px-4 text-sm font-semibold text-primary-fg hover:bg-primary-hover max-sm:w-full">
          Salva il riepilogo IVA
        </SubmitButton>
      </form>
    </details>
  );
}
