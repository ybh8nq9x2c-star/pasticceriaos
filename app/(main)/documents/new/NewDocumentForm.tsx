'use client';

// =============================================================================
// app/(main)/documents/new/NewDocumentForm.tsx
// Form registrazione documento (client). Le righe arrivano prefillate
// dall'ordine reale quando si parte da /documents/new?order=<id>.
// =============================================================================

import { businessToday } from '@/lib/business-calendar';
import { useState, useActionState } from 'react';
import Link from 'next/link';
import { IDLE_STATE } from '@/lib/utils';
import { createDocumentAction } from '@/modules/documents/actions';
import { SubmitButton } from '@/components/ui/SubmitButton';

export interface DocLinePrefill {
  orderLineItemId: string | null;
  ingredientProductId: string | null;
  description: string;
  quantity: string;
  unit: string;
  unitPrice: string;
  /** 106 — aliquota IVA della riga ('' = non indicata). */
  vatRate?: string;
}

/** `copied` = riga precompilata dall'ordine e non toccata: non è una lettura del documento (091). */
interface LineRow extends DocLinePrefill { key: number; copied: boolean }

let keyCounter = 0;
const fieldClass = 'min-h-[44px] w-full rounded-lg border border-border px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-focus-ring focus:border-focus bg-surface-2';
const labelClass = 'block text-sm font-medium text-ink mb-1.5';

const EMPTY_LINE = (): LineRow => ({
  key: ++keyCounter, orderLineItemId: null, ingredientProductId: null,
  description: '', quantity: '', unit: 'kg', unitPrice: '', copied: false,
});

export function NewDocumentForm({
  suppliers,
  orders,
  prefillOrderId,
  prefillSupplierId,
  prefillLines,
}: {
  suppliers: { id: string; name: string }[];
  orders: { id: string; label: string; supplierId: string }[];
  prefillOrderId?: string;
  prefillSupplierId?: string;
  prefillLines?: DocLinePrefill[];
}) {
  const [state, formAction] = useActionState(createDocumentAction, IDLE_STATE);
  const [rows, setRows] = useState<LineRow[]>(
    prefillLines && prefillLines.length > 0
      ? prefillLines.map((l) => ({ ...l, key: ++keyCounter, copied: true }))
      : [EMPTY_LINE()],
  );
  // «Ho controllato le righe sul documento»: le righe precompilate diventano una dichiarazione dell'operatore.
  const [checked, setChecked] = useState(false);
  // Valori dell'ultimo invio: dopo un errore il form riparte da lì, non da vuoto.
  const [last, setLast] = useState<Record<string, string>>({});
  const copiedRows = rows.filter((r) => r.copied).length;
  const twinId = state.status === 'error' ? state.fieldErrors?.sameAs?.[0] ?? null : null;

  function updateRow(key: number, field: keyof DocLinePrefill, value: string) {
    // Toccare quantità, unità o prezzo significa averli scritti dal documento: la riga non è più una copia.
    const edits = field === 'quantity' || field === 'unit' || field === 'unitPrice';
    setRows((p) => p.map((r) => (r.key === key ? { ...r, [field]: value, copied: edits ? false : r.copied } : r)));
  }

  function handleSubmit(formData: FormData) {
    formData.set('lines', JSON.stringify(rows.map((r) => ({
      orderLineItemId:     r.orderLineItemId ?? '',
      ingredientProductId: r.ingredientProductId ?? '',
      description:         r.description,
      quantity:            r.quantity,
      unit:                r.unit,
      unitPrice:           r.unitPrice,
      vatRate:             r.vatRate ?? '',
      source:              r.copied && !checked ? 'order_copy' : 'operator',
    }))));
    const kept: Record<string, string> = {};
    for (const [k, v] of formData.entries()) if (typeof v === 'string' && k !== 'lines') kept[k] = v;
    setLast(kept);
    formAction(formData);
  }

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-2xl mx-auto">
      <div className="mb-6">
        <Link href="/documents" className="text-sm text-ink-muted hover:text-ink transition-colors">
          ← Documenti
        </Link>
        <h1 className="text-3xl font-bold text-ink mt-3">Registra documento</h1>
        <p className="text-sm text-ink-muted mt-1">
          Inserisci i dati del DDT o della fattura: il sistema li confronta con l'ordine.
        </p>
      </div>

      <form action={handleSubmit} className="space-y-6">
        {state.status === 'error' && (
          <div className="rounded-xl bg-danger-light border border-danger-soft p-3 text-sm text-danger" role="alert" data-testid="document-form-error">
            {state.error}
          </div>
        )}
        {twinId && (
          // 091: stessa identità di un documento già in archivio. Serve una scelta esplicita, mai un doppione silenzioso.
          <fieldset className="rounded-xl border border-border bg-surface-2 p-4 space-y-2" data-testid="document-twin-choice">
            <legend className="px-1 text-sm font-semibold text-ink">Che cos&apos;è questo documento?</legend>
            <p className="text-xs text-ink-muted">
              <Link href={`/documents/${twinId}`} target="_blank" className="font-semibold text-primary link">Apri quello già in archivio ↗</Link>
              {' '}per controllare. Se è lo stesso documento, non serve registrarlo di nuovo.
            </p>
            <label className="flex min-h-[44px] items-center gap-3 text-sm text-ink">
              <input type="radio" name="sameAs" value="correction" required className="h-5 w-5" />
              È una correzione di quel documento
            </label>
            <label className="flex min-h-[44px] items-center gap-3 text-sm text-ink">
              <input type="radio" name="sameAs" value="distinct" required className="h-5 w-5" />
              È un documento diverso con lo stesso numero
            </label>
            <p className="text-xs text-ink-muted">Se avevi allegato un file, selezionalo di nuovo prima di registrare.</p>
          </fieldset>
        )}

        <div className="bg-surface-2 rounded-xl border border-border p-6 space-y-5">
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label htmlFor="document-documentType" className={labelClass}>Tipo documento <span className="text-danger">*</span></label>
              <select id="document-documentType" name="documentType" required defaultValue={last.documentType ?? 'invoice'} className={fieldClass}>
                <option value="delivery_note">DDT (documento di trasporto)</option>
                <option value="invoice">Fattura</option>
                <option value="order_confirmation">Conferma ordine</option>
                <option value="credit_note">Nota di credito</option>
              </select>
            </div>
            <div>
              <label htmlFor="document-documentNumber" className={labelClass}>Numero documento</label>
              <input id="document-documentNumber" name="documentNumber" type="text" maxLength={100} placeholder="es. FT-2026/041" defaultValue={last.documentNumber ?? ''} className={fieldClass} />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div>
              <label htmlFor="document-supplierId" className={labelClass}>Fornitore <span className="text-danger">*</span></label>
              <select id="document-supplierId" name="supplierId" required defaultValue={last.supplierId ?? prefillSupplierId ?? ''} className={fieldClass}>
                <option value="">Seleziona…</option>
                {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="document-purchaseOrderId" className={labelClass}>Ordine collegato</label>
              <select id="document-purchaseOrderId" name="purchaseOrderId" defaultValue={last.purchaseOrderId ?? prefillOrderId ?? ''} className={fieldClass}>
                <option value="">Nessuno (lo associ dopo)</option>
                {orders.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-4">
            <div>
              <label htmlFor="document-documentDate" className={labelClass}>Data documento <span className="text-danger">*</span></label>
              <input id="document-documentDate" name="documentDate" type="date" required defaultValue={last.documentDate ?? businessToday()} className={fieldClass} />
            </div>
            <div>
              <label htmlFor="document-dueDate" className={labelClass}>Scadenza pagamento</label>
              <input id="document-dueDate" name="dueDate" type="date" defaultValue={last.dueDate ?? ''} className={fieldClass} />
            </div>
            <div>
              <label htmlFor="document-totalAmount" className={labelClass}>Totale documento (€)</label>
              <input id="document-totalAmount" name="totalAmount" type="number" step="0.01" min={0} placeholder="0,00" defaultValue={last.totalAmount ?? ''} className={fieldClass} />
            </div>
          </div>

          <div>
            <label htmlFor="document-notes" className={labelClass}>Note</label>
            <textarea id="document-notes" name="notes" rows={2} maxLength={2000} defaultValue={last.notes ?? ''} className={`${fieldClass} resize-none`} />
          </div>

          <div>
            <label htmlFor="document-file" className={labelClass}>
              File documento <span className="text-ink-muted font-normal text-xs">(PDF o foto, max 10MB — opz.)</span>
            </label>
            <input
              id="document-file"
              name="file"
              type="file"
              accept=".pdf,image/*"
              className="w-full text-sm text-ink-muted file:mr-3 file:min-h-[44px] file:px-4 file:rounded-xl file:border-0 file:bg-primary file:text-primary-fg file:text-sm file:font-semibold"
            />
          </div>
        </div>

        {/* Righe */}
        <div className="bg-surface-2 rounded-xl border border-border p-6">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-base font-bold text-ink">
              Righe documento <span className="text-danger">*</span>
            </h2>
            <button
              type="button"
              onClick={() => setRows((p) => [...p, EMPTY_LINE()])}
              className="inline-flex min-h-[44px] items-center text-sm font-semibold text-primary link"
            >
              + Aggiungi riga
            </button>
          </div>
          {prefillLines && prefillLines.length > 0 && (
            <div className="mb-3 bg-bg rounded-xl p-3 space-y-2" data-testid="document-copied-lines" data-copied={copiedRows}>
              <p className="text-xs text-ink-muted">
                Righe precompilate dall&apos;ordine: correggi quantità e prezzi con i valori
                REALI del documento — le differenze verranno rilevate come anomalie.
                {copiedRows > 0 && ' Una riga lasciata com\'è resta una copia dell\'ordine: da sola non verifica nulla.'}
              </p>
              {copiedRows > 0 && (
                <label className="flex min-h-[44px] items-center gap-3 text-sm text-ink">
                  <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} className="h-5 w-5" data-testid="document-lines-checked" />
                  Ho controllato le righe sul documento: quantità e prezzi sono quelli scritti lì
                </label>
              )}
            </div>
          )}

          <div className="space-y-3">
            {rows.map((row, idx) => (
              <div key={row.key} className="grid grid-cols-12 gap-2 items-center">
                <span className="col-span-1 text-xs text-ink-muted text-center font-mono">{idx + 1}</span>
                <input
                  type="text"
                  placeholder="Descrizione"
                  value={row.description}
                  onChange={(e) => updateRow(row.key, 'description', e.target.value)}
                  className="min-h-[44px] col-span-4 rounded-lg border border-border px-2 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-focus-ring"
                />
                <input
                  type="number" step="0.001" min="0" placeholder="Qtà"
                  value={row.quantity}
                  onChange={(e) => updateRow(row.key, 'quantity', e.target.value)}
                  className="min-h-[44px] col-span-2 rounded-lg border border-border px-2 py-2 text-sm text-center font-mono focus:outline-none focus:ring-2 focus:ring-focus-ring"
                />
                <select
                  value={row.unit}
                  onChange={(e) => updateRow(row.key, 'unit', e.target.value)}
                  className="min-h-[44px] col-span-1 rounded-lg border border-border px-2 py-2 text-sm bg-surface-2 focus:outline-none focus:ring-2 focus:ring-focus-ring"
                >
                  {['g','kg','ml','l','pz','bustina','foglio'].map((u) => <option key={u} value={u}>{u}</option>)}
                </select>
                <input
                  type="number" step="any" min="0" placeholder="€/u"
                  value={row.unitPrice}
                  onChange={(e) => updateRow(row.key, 'unitPrice', e.target.value)}
                  className="min-h-[44px] col-span-2 rounded-lg border border-border px-2 py-2 text-sm text-center font-mono focus:outline-none focus:ring-2 focus:ring-focus-ring"
                />
                <select
                  aria-label={`Aliquota IVA della riga ${idx + 1}`}
                  value={row.vatRate ?? ''}
                  onChange={(e) => setRows((p) => p.map((r) => (r.key === row.key ? { ...r, vatRate: e.target.value } : r)))}
                  className="min-h-[44px] col-span-1 rounded-lg border border-border px-1 py-2 text-sm bg-surface-2 focus:outline-none focus:ring-2 focus:ring-focus-ring"
                  data-testid="document-line-vat"
                >
                  <option value="">IVA</option>
                  {[4, 5, 10, 22].map((r) => <option key={r} value={r}>{r}%</option>)}
                </select>
                {rows.length > 1 && (
                  <button
                    type="button"
                    onClick={() => setRows((p) => p.filter((r) => r.key !== row.key))}
                    className="col-span-1 text-ink-muted hover:text-danger text-lg leading-none text-center"
                  >
                    ×
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>

        <div className="flex gap-3">
          <Link href="/documents" className="inline-flex items-center justify-center gap-2 min-h-[44px] flex-1 py-3 text-center rounded-lg border border-border text-sm font-semibold text-ink hover:bg-surface-offset">
            Annulla
          </Link>
          <SubmitButton
            pendingLabel="Registrazione…"
            className="inline-flex items-center justify-center gap-2 min-h-[44px] flex-1 py-3 bg-primary text-primary-fg rounded-lg text-sm font-semibold hover:bg-primary-hover transition-colors"
          >
            Registra e verifica
          </SubmitButton>
        </div>
      </form>
    </div>
  );
}
