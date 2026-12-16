'use client';

// =============================================================================
// <OrderReceiveSheet> — conferma ricezione ordine in bottom sheet (mobile-first).
// MVP Sprint 1: ricezione TOTALE (o del residuo su ordini parziali) in 1 tap,
// via goods receipt engine (receiveOrderInFullAction — nessun nuovo write-path).
// Il percorso "quantità diverse / riga per riga" resta il flusso Ricevimenti,
// linkato qui come uscita secondaria (base pronta per la parziale in Sprint 2).
// =============================================================================

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { CheckCircle2, Package } from 'lucide-react';
import { BottomSheet } from '@/components/ui/BottomSheet';
import { Button } from '@/components/ui/Button';
import { receiveOrderInFullAction, openReceiptForOrderAction } from '@/modules/goods-receipts/actions';
import type { PurchaseOrderListItem } from '@/modules/ordering/types';

function fmtCurrency(n: number | null) {
  if (n === null) return '—';
  return new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR' }).format(n);
}

function fmtDate(iso: string) {
  return new Date(iso + 'T00:00:00').toLocaleDateString('it-IT', {
    day: '2-digit', month: 'short', year: 'numeric',
  });
}

export function OrderReceiveSheet({
  order,
  open,
  onClose,
  onReceived,
  contents,
}: {
  order: Pick<PurchaseOrderListItem, 'id' | 'marketplaceOrderId' | 'status' | 'supplierName' | 'orderDate' | 'lineItemsCount' | 'totalAmount'> | null;
  open: boolean;
  onClose: () => void;
  onReceived?: (message: string) => void;
  contents?: string;
}) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [warning, setWarning] = useState<{ orderId: string; review?: string; reviewLines: boolean } | null>(null);
  const [pending, startTransition] = useTransition();

  if (warning && (!open || warning.orderId !== order?.id)) {
    setWarning(null);
    setError(null);
  }
  // Gli ordini condivisi passano dalla loro scheda, anche se hanno già un ordine locale.
  if (!order || order.marketplaceOrderId) return null;
  const isPartial = order.status === 'partial';

  function confirm() {
    if (!order || order.marketplaceOrderId) return;
    setError(null);
    startTransition(async () => {
      const res = await receiveOrderInFullAction(order.id, warning?.review);
      if (res.status !== 'success') {
        const review = res.status === 'error' ? res.fieldErrors?.repeatReview?.[0] : undefined;
        const reviewLines = res.status === 'error' && !!res.fieldErrors?.reviewLines;
        setWarning(review || reviewLines ? { orderId: order.id, review, reviewLines } : null);
        setError(res.status === 'error' ? res.error ?? 'Operazione non riuscita.' : 'Operazione non riuscita.');
        return;
      }
      onClose();
      if (onReceived) onReceived(res.message ?? 'Ordine ricevuto');
      else router.push(`/orders?flash=${encodeURIComponent(res.message ?? 'Ordine ricevuto')}`);
      router.refresh();
    });
  }

  return (
    <BottomSheet open={open} onClose={onClose} title="Conferma ricezione ordine">
      <div className="space-y-4">
        {/* Riepilogo essenziale: cosa sto confermando */}
        <div className="flex items-start gap-3 rounded-xl bg-surface-offset px-4 py-3">
          <Package size={20} aria-hidden="true" className="text-ink-muted shrink-0 mt-0.5" />
          <div className="min-w-0 flex-1">
            <p className="text-md font-semibold text-ink [overflow-wrap:anywhere]">{order.supplierName}</p>
            <p className="tnum text-xs text-ink-muted">Ordine #{order.id.slice(0, 8)}</p>
            <p className="text-sm text-ink-muted mt-0.5">
              {fmtDate(order.orderDate)} · {order.lineItemsCount} prodott{order.lineItemsCount === 1 ? 'o' : 'i'}
              {order.totalAmount !== null && <> · <span className="font-mono">{fmtCurrency(order.totalAmount)}</span></>}
            </p>
          </div>
        </div>

        {contents && <p className="text-sm break-words">{contents}</p>}
        {!warning?.reviewLines && <p className="text-sm text-ink-muted">
          {isPartial
            ? 'Verranno caricate a magazzino le quantità ancora mancanti di questo ordine.'
            : 'Il magazzino verrà aggiornato con tutte le quantità ordinate.'}
        </p>}

        {error && (
          <p role="alert" className="rounded-md bg-danger-light px-3 py-2 text-sm text-danger">
            {error}
          </p>
        )}

        {!warning?.reviewLines && <Button fullWidth size="lg" className="!whitespace-normal" loading={pending} onClick={confirm}>
          <CheckCircle2 size={16} aria-hidden="true" />
          {warning?.review ? 'È un’altra consegna, registra il carico' : isPartial ? 'Conferma arrivo del resto' : 'Conferma ricezione'}
        </Button>}

        {/* Uscita secondaria: quantità diverse → flusso riga-per-riga (engine).
            UN TAP: apre (o riprende) il ricevimento precompilato, senza form. */}
        <form action={openReceiptForOrderAction.bind(null, order.id)}>
          <button
            type="submit"
            className="flex w-full items-center justify-center min-h-[44px] text-sm font-semibold text-primary link"
          >
            {warning?.reviewLines ? 'Apri il ricevimento e controlla le righe →' : 'Quantità diverse? Ricevi riga per riga →'}
          </button>
        </form>
      </div>
    </BottomSheet>
  );
}
