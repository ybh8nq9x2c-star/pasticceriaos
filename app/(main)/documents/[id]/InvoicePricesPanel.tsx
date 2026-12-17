'use client';

// =============================================================================
// app/(main)/documents/[id]/InvoicePricesPanel.tsx — ADR 007, decisione 2.
// Fattura verificata: i prezzi sono PROPOSTI, con il prima/dopo per riga
// nell'unità dell'ingrediente. «Applica» registra un evento `invoice` per
// riga (RPC record_ingredient_price); niente viene scritto da solo.
// =============================================================================

import Link from 'next/link';
import { useActionState } from 'react';
import { IDLE_STATE, UNIT_SHORT, cn, type ActionState } from '@/lib/utils';
import { applyInvoicePricesAction } from '@/modules/documents/actions';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { LinkPending } from '@/components/ui/LinkPending';
import { formatPriceAmount as eur } from '@/lib/price-format';
import { applyPricesLabel, type InvoicePriceProposal, type InvoicePriceStatus } from '@/modules/documents/invoice-prices';


const STATUS_NOTE: Record<Exclude<InvoicePriceStatus, 'apply'>, string> = {
  same: 'Prezzo invariato',
  applied: 'Prezzo già applicato',
  superseded: 'Vale l’ultima riga di questo ingrediente',
  unconvertible: 'Unità non convertibile. Prezzo escluso.',
  late: 'Conferma separata per la fattura più vecchia del prezzo corrente.',
};

const itDate = (iso: string | null | undefined) => (iso ? iso.split('-').reverse().join('/') : '');

export function InvoicePricesPanel({ documentId, proposal, canWrite }: { documentId: string; proposal: InvoicePriceProposal; canWrite: boolean }) {
  const bound = applyInvoicePricesAction.bind(null, documentId) as (
    prev: ActionState,
    formData: FormData,
  ) => Promise<ActionState>;
  const [state, formAction, pending] = useActionState(bound, IDLE_STATE);

  if (proposal.rows.length === 0) {
    return (
      <div className="bg-surface-2 rounded-xl border border-border p-5" data-testid="invoice-prices">
        <h2 className="text-lg font-bold text-ink">Prezzi della fattura</h2>
        <p className="mt-1 text-sm text-ink-muted">Nessuna riga con prezzo è collegata a un ingrediente.</p>
      </div>
    );
  }

  return (
    <div className="bg-surface-2 rounded-xl border border-border overflow-hidden" data-testid="invoice-prices" data-to-apply={proposal.toApply}>
      <div className="border-b border-divider px-4 py-3 sm:px-5">
        <h2 className="text-lg font-bold text-ink">Prezzi della fattura</h2>
        <p className="mt-1 text-xs text-ink-muted">
          Il confronto usa l’unità dell’ingrediente. I prezzi cambiano solo dopo la conferma.
        </p>
      </div>
      <form action={formAction}>
        <div className="overflow-x-auto">
          <table aria-label="Prezzi degli ingredienti" className="w-full text-sm max-sm:block sm:table-fixed">
            <thead className="border-b border-divider bg-surface-offset text-right text-xs text-ink-muted max-sm:sr-only">
              <tr>
                <th scope="col" className="w-[34%] px-4 py-2 text-left">Ingrediente</th>
                {['In fattura', 'Prima', 'Dopo'].map(label => <th key={label} scope="col" className="px-3 py-2">{label}</th>)}
              </tr>
            </thead>
            <tbody className="divide-y divide-divider max-sm:block">
              {proposal.rows.map((r) => (
                <tr key={r.lineId} data-testid="invoice-price-row" data-status={r.status}
                  className={cn('max-sm:grid max-sm:grid-cols-3 max-sm:gap-2 max-sm:p-4', r.status !== 'apply' && 'text-ink-muted')}>
                  <th scope="row" className="min-w-0 text-left font-normal max-sm:col-span-full sm:px-4 sm:py-2">
                    {canWrite && r.status === 'apply' && <input type="hidden" name="lineId" value={r.lineId} />}
                    <Link href={`/ingredients/${r.ingredientProductId}#prezzo`} prefetch={false}
                      className="link relative inline-flex min-h-11 items-center font-semibold text-primary">
                      {r.ingredientName}<LinkPending />
                    </Link>
                    {r.status !== 'apply' && (
                      <span className={cn('block text-xs', r.status === 'late' && 'text-warning-strong')}>
                        {STATUS_NOTE[r.status]}
                        {r.status === 'late' && r.currentPriceDate ? ` Prezzo in vigore dal ${itDate(r.currentPriceDate)}.` : ''}
                      </span>
                    )}
                  </th>
                  <td className="tnum min-w-0 sm:px-3 sm:py-3 sm:text-right">
                    <span aria-hidden className="block text-xs text-ink-muted sm:hidden">In fattura</span>
                    €{eur(r.invoicePrice)}/{UNIT_SHORT[r.invoiceUnit]}
                  </td>
                  <td className="tnum min-w-0 sm:px-3 sm:py-3 sm:text-right">
                    <span aria-hidden className="block text-xs text-ink-muted sm:hidden">Prima</span>
                    {r.beforeProvisional && <span className="block text-xs text-warning-strong">Provvisorio da DDT</span>}
                    {r.before === null ? <span className="text-warning-strong">nessuno</span> : `€${eur(r.before)}/${UNIT_SHORT[r.productUnit]}`}
                  </td>
                  <td className="tnum min-w-0 font-semibold sm:px-3 sm:py-3 sm:text-right">
                    <span aria-hidden className="block text-xs font-normal text-ink-muted sm:hidden">Dopo</span>
                    {r.after === null ? '—' : `€${eur(r.after)}/${UNIT_SHORT[r.productUnit]}`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {canWrite && <div className="space-y-2 border-t border-divider px-4 py-4 sm:px-5">
          {state.status === 'error' && <p role="alert" className="text-sm text-danger">{state.error}</p>}
          {state.status === 'success' && <p role="status" className="text-sm text-success-strong">{state.message}</p>}
          {proposal.toApply > 0 ? (
            <SubmitButton
              pendingLabel="Applico…"
              disabled={pending}
              className="inline-flex items-center justify-center gap-2 min-h-[44px] w-full sm:w-auto px-5 py-2.5 bg-primary text-primary-fg rounded-lg text-sm font-semibold hover:bg-primary-hover transition-colors"
            >
              {applyPricesLabel(proposal.toApply)}
            </SubmitButton>
          ) : (
            <p className="text-xs text-ink-muted">
              {proposal.late > 0 ? 'Restano solo i prezzi che richiedono una conferma separata.' : 'Nessun prezzo da applicare.'}
            </p>
          )}
        </div>}
      </form>
      {canWrite && proposal.late > 0 && (
        // Regola temporale (091): una fattura più vecchia del prezzo corrente non lo cambia.
        // Resta possibile applicarla, ma è una scelta a parte, mai inclusa nel pulsante principale.
        <form action={formAction} className="space-y-2 border-t border-divider bg-warning-light px-4 py-4 sm:px-5" data-testid="invoice-prices-late">
          <input type="hidden" name="allowLate" value="1" />
          {proposal.rows.filter((r) => r.status === 'late').map((r) => (
            <input key={r.lineId} type="hidden" name="lineId" value={r.lineId} />
          ))}
          <p className="text-sm text-ink">
            {proposal.late === 1 ? 'Con questa scelta sostituisci il prezzo corrente con quello di questa fattura.'
              : `Con questa scelta sostituisci ${proposal.late} prezzi correnti con quelli di questa fattura.`}
          </p>
          <SubmitButton
            pendingLabel="Applico…"
            disabled={pending}
            className="min-h-11 rounded-lg border border-border bg-surface-2 px-4 py-2 text-sm font-semibold text-ink transition-colors hover:bg-surface-offset max-sm:w-full"
          >
            {proposal.late === 1 ? 'Applica comunque il prezzo più vecchio' : `Applica comunque i ${proposal.late} prezzi più vecchi`}
          </SubmitButton>
        </form>
      )}
    </div>
  );
}
