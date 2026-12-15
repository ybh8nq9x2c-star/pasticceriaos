'use client';

// =============================================================================
// <OrdersMobileList> — lista ordini mobile-first: card verticali (mai tabella),
// default = ordini DA GESTIRE (bozze/inviati/parziali), storico collassato.
// UNA primary action per card: bozza → "Apri e invia"; inviato/confermato/
// parziale → "Ricevuto" (bottom sheet, ricezione via engine).
// La tabella desktop resta invariata nella pagina server (hidden md:block).
// =============================================================================

import { useState } from 'react';
import Link from 'next/link';
import { ChevronDown } from 'lucide-react';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { SupplierChannelBadge } from '@/components/suppliers/SupplierChannelBadge';
import { Button, ButtonLink } from '@/components/ui/Button';
import { orderChannel } from '@/lib/supplier-channel';
import { orderStatusBadge } from '@/modules/ordering/status-display';
import { useRowSelection } from '@/lib/hooks/useRowSelection';
import { OrderReceiveSheet } from './OrderReceiveSheet';
import { OrdersBulkSend } from './OrdersBulkSend';
import type { PurchaseOrderListItem, OrderStatus } from '@/modules/ordering/types';

const OPEN_STATUSES: OrderStatus[] = ['draft', 'sent', 'confirmed', 'partial'];
const RECEIVABLE: OrderStatus[] = ['sent', 'confirmed', 'partial'];

function fmtCurrency(n: number | null) {
  if (n === null) return '—';
  return new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR' }).format(n);
}

function fmtDate(iso: string) {
  return new Date(iso + 'T00:00:00').toLocaleDateString('it-IT', {
    day: '2-digit', month: 'short',
  });
}

export function OrdersMobileList({
  orders,
  connectedSupplierIds = [],
  openTotal,
  closedTotal,
}: {
  orders: PurchaseOrderListItem[];
  /** Fornitori collegati a BakeryOS: le loro bozze si CONVERTONO, non si inviano via email. */
  connectedSupplierIds?: string[];
  /**
   * Totali dell'elenco filtrato (non della pagina): con la paginazione una pagina può contenere
   * solo storico mentre gli ordini da gestire stanno nelle pagine prima. Assenti = la pagina è tutto.
   */
  openTotal?: number;
  closedTotal?: number;
}) {
  const [receiveOrder, setReceiveOrder] = useState<PurchaseOrderListItem | null>(null);
  const sel = useRowSelection();
  const connected = new Set(connectedSupplierIds);

  const open = orders.filter((o) => OPEN_STATUSES.includes(o.status));
  const closed = orders.filter((o) => !OPEN_STATUSES.includes(o.status));
  const openAll = openTotal ?? open.length;
  const closedAll = closedTotal ?? closed.length;
  // Pagina di solo storico (ordini da gestire nelle pagine prima, o filtro su ricevuti/annullati): lo storico si mostra aperto.
  const historyOnlyPage = open.length === 0 && openAll > 0;

  // Selezionabili per invio email massivo: SOLO bozze di fornitori non collegati.
  const sendableDraft = (o: PurchaseOrderListItem) => o.status === 'draft' && !connected.has(o.supplierId);
  const draftIds = open.filter(sendableDraft).map((o) => o.id);
  const selectedDrafts = open.filter((o) => sendableDraft(o) && sel.has(o.id));

  return (
    <div className="space-y-4">
      {/* ── Da gestire (default: solo ciò che richiede azione) ─────────────── */}
      {historyOnlyPage ? null : open.length === 0 ? (
        <p className="rounded-xl border border-border bg-surface-2 px-5 py-6 text-sm text-ink-muted text-center">
          Nessun ordine da gestire. ✓
        </p>
      ) : (
        <div className="space-y-3">
          {/* Più bozze → offri l'invio in blocco (grammatica bulk unica). */}
          {draftIds.length >= 2 && (
            <button
              type="button"
              onClick={() => sel.toggleMany(draftIds)}
              className="inline-flex min-h-[44px] items-center text-sm font-semibold text-primary link"
            >
              {sel.allSelected(draftIds) ? 'Deseleziona bozze' : `Seleziona le ${draftIds.length} bozze`}
            </button>
          )}

          {open.map((o) => {
            const badge = orderStatusBadge(o.status, o.dispatchOutcome);
            const receivable = RECEIVABLE.includes(o.status);
            const isDraft = sendableDraft(o);
            const isConvertibleDraft = o.status === 'draft' && connected.has(o.supplierId);
            const checked = sel.has(o.id);
            return (
              <div
                key={o.id}
                className={`rounded-xl border overflow-hidden ${checked ? 'border-primary bg-primary-light/30' : 'border-border bg-surface-2'}`}
              >
                <div className="flex items-stretch">
                  {/* Checkbox selezione: SOLO bozze (le uniche inviabili). Fuori dal
                      Link per non collidere col tap sulla testata. */}
                  {isDraft && (
                    <label className="flex shrink-0 items-center pl-4 pr-3 active:bg-surface-offset">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => sel.toggle(o.id)}
                        aria-label={`Seleziona bozza ${o.supplierName}`}
                        className="h-5 w-5 rounded border-border accent-primary"
                      />
                    </label>
                  )}
                  <div className="min-w-0 flex-1">
                    {/* Testata cliccabile → dettaglio (zona ampia, nessun bottone annidato) */}
                    <Link href={`/orders/${o.id}`} className="block px-4 pt-3.5 pb-2 active:bg-surface-offset transition-colors">
                      <div className="flex items-center justify-between gap-3 bigtext:flex-wrap">
                        <p className="min-w-0 text-md font-semibold text-ink [overflow-wrap:anywhere]">{o.supplierName}</p>
                        <StatusBadge label={badge.label} variant={badge.variant} className="shrink-0" />
                      </div>
                      <p className="text-sm text-ink-muted mt-1">
                        {fmtDate(o.orderDate)} · {o.lineItemsCount} prodott{o.lineItemsCount === 1 ? 'o' : 'i'}
                        {o.totalAmount !== null && (
                          <> · <span className="font-mono font-medium text-ink">{fmtCurrency(o.totalAmount)}</span></>
                        )}
                      </p>
                      {badge.detail && badge.detail !== badge.label && (
                        <p className="text-sm font-medium text-ink mt-1">{badge.detail}</p>
                      )}
                      <div className="mt-1.5">
                        <SupplierChannelBadge channel={orderChannel(o.marketplaceOrderId)} />
                      </div>
                    </Link>
                    {/* UNA azione per card, a contorno: in un elenco di card ripetute il pieno resta all'azione
                        della pagina («Nuovo ordine»), altrimenti sei blocchi pieni uguali non dicono più cosa conta. */}
                    <div className="px-4 pb-3.5 pt-1">
                      {receivable && o.marketplaceOrderId ? (
                        <ButtonLink fullWidth size="lg" href={`/marketplace/orders/${o.marketplaceOrderId}#ricevimento`}>
                          Controlla ricevimento
                        </ButtonLink>
                      ) : receivable ? (
                        <Button fullWidth size="lg" variant="secondary" onClick={() => setReceiveOrder(o)}>
                          {o.status === 'partial' ? 'Ricevi il resto' : 'Ricevuto'}
                        </Button>
                      ) : (
                        <Link
                          href={`/orders/${o.id}`}
                          className="flex items-center justify-center h-11 w-full rounded-md border border-border text-sm font-semibold text-ink hover:bg-surface-offset transition-colors"
                        >
                          {isConvertibleDraft ? 'Apri e converti →' : 'Apri e invia →'}
                        </Link>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* ── Storico (secondario, collassato di default) ───────────────────── */}
      {closed.length > 0 && (
        <details open={open.length === 0} className="group rounded-xl border border-border bg-surface-2 overflow-hidden">
          <summary className="flex items-center justify-between min-h-[48px] px-4 cursor-pointer list-none select-none [&::-webkit-details-marker]:hidden">
            <span className="text-sm font-semibold text-ink-muted">
              Storico ({closed.length === closedAll ? closedAll : `${closed.length} di ${closedAll}`})
            </span>
            <ChevronDown size={16} aria-hidden="true" className="text-ink-faint transition-transform group-open:rotate-180" />
          </summary>
          <div className="divide-y divide-divider border-t border-divider">
            {closed.map((o) => {
              const badge = orderStatusBadge(o.status, o.dispatchOutcome);
              return (
                <Link
                  key={o.id}
                  href={`/orders/${o.id}`}
                  className="flex items-center gap-3 px-4 min-h-[52px] active:bg-surface-offset transition-colors bigtext:flex-wrap bigtext:gap-y-1 bigtext:py-2"
                >
                  {/* col testo molto grande data e stato vanno sotto: accanto schiacciavano il nome a poche lettere per riga */}
                  <span className="flex-1 min-w-0 text-sm text-ink [overflow-wrap:anywhere] bigtext:basis-full">{o.supplierName}</span>
                  <span className="text-xs font-mono text-ink-muted shrink-0">{fmtDate(o.orderDate)}</span>
                  <StatusBadge label={badge.label} variant={badge.variant} />
                </Link>
              );
            })}
          </div>
        </details>
      )}

      <OrderReceiveSheet
        order={receiveOrder}
        open={receiveOrder !== null}
        onClose={() => setReceiveOrder(null)}
      />

      <OrdersBulkSend
        selected={selectedDrafts.map((o) => ({ id: o.id, supplierName: o.supplierName }))}
        onClear={sel.clear}
      />
    </div>
  );
}
