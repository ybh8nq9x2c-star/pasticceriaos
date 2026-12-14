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
import { formatPriceAmount as eur } from '@/lib/price-format';
import { applyPricesLabel, type InvoicePriceProposal, type InvoicePriceStatus } from '@/modules/documents/invoice-prices';


const STATUS_NOTE: Record<Exclude<InvoicePriceStatus, 'apply'>, string> = {
  same: 'già questo prezzo',
  applied: 'applicato',
  superseded: 'vale la riga successiva dello stesso ingrediente',
  unconvertible: 'unità non convertibile: non si applica',
  late: 'fattura più vecchia del prezzo corrente: non lo cambia',
};

const itDate = (iso: string | null | undefined) => (iso ? iso.split('-').reverse().join('/') : '');

export function InvoicePricesPanel({ documentId, proposal, canWrite }: { documentId: string; proposal: InvoicePriceProposal; canWrite: boolean }) {
  const bound = applyInvoicePricesAction.bind(null, documentId) as (
    prev: ActionState,
    formData: FormData,
  ) => Promise<ActionState>;
  const [state, formAction] = useActionState(bound, IDLE_STATE);

  if (proposal.rows.length === 0) {
    return (
      <div className="bg-surface-2 rounded-xl border border-border p-5" data-testid="invoice-prices">
        <h2 className="font-semibold text-sm text-ink">Prezzi della fattura</h2>
        <p className="mt-1 text-sm text-ink-muted">Nessuna riga con prezzo collegata a un ingrediente: non c&apos;è niente da applicare.</p>
      </div>
    );
  }

  return (
    <div className="bg-surface-2 rounded-xl border border-border overflow-hidden" data-testid="invoice-prices" data-to-apply={proposal.toApply}>
      <div className="px-6 py-4 border-b border-divider">
        <h2 className="font-semibold text-sm text-ink">Prezzi della fattura</h2>
        <p className="mt-1 text-xs text-ink-muted">
          La fattura è verificata. I prezzi degli ingredienti <strong>non cambiano da soli</strong>.
          {canWrite && ' Controlla i prezzi e applicali. Ogni ingrediente indicherà la fattura di origine e manterrà lo storico.'}
        </p>
      </div>
      <form action={formAction}>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-bg border-b border-border">
              <tr>
                <th className="text-left px-6 py-3 font-semibold text-ink-muted text-xs">Ingrediente</th>
                <th className="text-right px-6 py-3 font-semibold text-ink-muted text-xs">In fattura</th>
                <th className="text-right px-6 py-3 font-semibold text-ink-muted text-xs">Prima</th>
                <th className="text-right px-6 py-3 font-semibold text-ink-muted text-xs">Dopo</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-divider">
              {proposal.rows.map((r) => (
                <tr key={r.lineId} data-testid="invoice-price-row" data-status={r.status} className={cn(r.status !== 'apply' && 'text-ink-muted')}>
                  <td className="px-6 py-3">
                    {canWrite && r.status === 'apply' && <input type="hidden" name="lineId" value={r.lineId} />}
                    <Link href={`/ingredients/${r.ingredientProductId}#prezzo`} className="font-medium text-ink hover:underline">
                      {r.ingredientName}
                    </Link>
                    {r.status !== 'apply' && (
                      <span className="block text-xs">
                        {STATUS_NOTE[r.status]}
                        {r.status === 'late' && r.currentPriceDate ? ` (prezzo corrente del ${itDate(r.currentPriceDate)})` : ''}
                      </span>
                    )}
                  </td>
                  <td className="px-6 py-3 text-right font-mono">€{eur(r.invoicePrice)}/{UNIT_SHORT[r.invoiceUnit]}</td>
                  <td className="px-6 py-3 text-right font-mono">
                    {r.before === null ? <span className="text-warning-strong">nessuno</span> : `€${eur(r.before)}/${UNIT_SHORT[r.productUnit]}`}
                  </td>
                  <td className="px-6 py-3 text-right font-mono font-semibold">
                    {r.after === null ? '—' : `€${eur(r.after)}/${UNIT_SHORT[r.productUnit]}`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {canWrite && <div className="px-6 py-4 border-t border-divider space-y-2">
          {state.status === 'error' && <p className="text-xs text-danger">{state.error}</p>}
          {state.status === 'success' && <p className="text-xs text-success-strong">{state.message}</p>}
          {proposal.toApply > 0 ? (
            <SubmitButton
              pendingLabel="Applico…"
              className="inline-flex items-center justify-center gap-2 min-h-[44px] w-full sm:w-auto px-5 py-2.5 bg-primary text-primary-fg rounded-lg text-sm font-semibold hover:bg-primary-hover transition-colors"
            >
              {applyPricesLabel(proposal.toApply)}
            </SubmitButton>
          ) : (
            <p className="text-xs text-ink-muted">
              {proposal.late > 0 ? 'Nessun prezzo da applicare in automatico.' : 'Nessun prezzo da applicare: sono già tutti aggiornati.'}
            </p>
          )}
        </div>}
      </form>
      {canWrite && proposal.late > 0 && (
        // Regola temporale (091): una fattura più vecchia del prezzo corrente non lo cambia.
        // Resta possibile applicarla, ma è una scelta a parte, mai inclusa nel pulsante principale.
        <form action={formAction} className="px-6 py-4 border-t border-divider space-y-2" data-testid="invoice-prices-late">
          <input type="hidden" name="allowLate" value="1" />
          {proposal.rows.filter((r) => r.status === 'late').map((r) => (
            <input key={r.lineId} type="hidden" name="lineId" value={r.lineId} />
          ))}
          <p className="text-xs text-ink-muted">
            {proposal.late === 1 ? 'Un prezzo di questa fattura è' : `${proposal.late} prezzi di questa fattura sono`} più
            {' '}vecchi del prezzo corrente dell&apos;ingrediente. Applicandoli, il prezzo corrente torna a quello della fattura.
          </p>
          <SubmitButton
            pendingLabel="Applico…"
            className="inline-flex items-center justify-center gap-2 min-h-[44px] px-4 border border-border text-ink rounded-lg text-sm font-semibold hover:bg-surface-offset transition-colors"
          >
            {proposal.late === 1 ? 'Applica comunque il prezzo più vecchio' : `Applica comunque i ${proposal.late} prezzi più vecchi`}
          </SubmitButton>
        </form>
      )}
    </div>
  );
}
