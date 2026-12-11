'use client';

// =============================================================================
// <OrderComposer> — carrello dell'ordine condiviso (marketplace).
// V5: bozza su QUESTO dispositivo (quantità + note + riga aperta) con punto di
// ripresa; la chiave d'idempotenza (051) vive nella bozza, quindi un retry
// dopo una risposta persa restituisce lo stesso ordine invece di duplicarlo.
// La bozza si chiude sul dettaglio ordine dopo l'esito positivo (redirect).
// =============================================================================

import { useEffect, useRef, useState, useActionState } from 'react';
import { useRouter } from 'next/navigation';
import { IDLE_STATE, formatCurrency } from '@/lib/utils';
import { formatUnitPrice } from '@/lib/price-format';
import { placeOrderAction } from '@/modules/marketplace/actions';
import type { CatalogItem } from '@/modules/marketplace/types';
import { DraftResumeBanner, DraftSavedNote } from '@/components/shared/DraftResume';
import { useDeviceDraft } from '@/components/shared/useDeviceDraft';
import { draftStorageKey, legacyDraftStorageKey, isCartDraft, isMeaningfulCart, type CartDraftData } from '@/lib/device-draft';

export function OrderComposer({
  orgId,
  userId,
  connectionId,
  catalog,
  initialQty,
  fromDraftId,
}: {
  orgId: string;
  /** P3: la bozza del dispositivo è per utente. */
  userId: string;
  connectionId: string;
  catalog: CatalogItem[];
  /** Prefill quantità (conversione bozza → ordine condiviso). */
  initialQty?: Record<string, string>;
  /** Bozza PO d'origine: annullata dopo l'invio riuscito (vedi placeOrderAction). */
  fromDraftId?: string;
}) {
  const router = useRouter();
  const [state, formAction] = useActionState(placeOrderAction, IDLE_STATE);
  // 102: prezzi visti all'apertura del carrello. Se il fornitore li cambia, l'invio torna
  // indietro (P0307), il catalogo si ricarica e qui resta il confronto «era → ora».
  const firstSeen = useRef<Map<string, number | null>>(new Map(catalog.map((i) => [i.id, i.unitPrice])));
  const pricesChanged = state.status === 'error' && state.code === 'prices_changed';
  useEffect(() => {
    if (pricesChanged) router.refresh();
  }, [state, pricesChanged, router]);
  const changedFrom = (i: CatalogItem): number | null | undefined => {
    const before = firstSeen.current.get(i.id);
    if (before === undefined) return undefined;
    const same = before === null || i.unitPrice === null ? before === i.unitPrice : Math.abs(before - Number(i.unitPrice)) < 1e-9;
    return same ? undefined : before;
  };
  const priceText = (p: number | null, unit: CatalogItem['unit']) => (p === null ? 'prezzo non indicato' : formatUnitPrice(Number(p), unit, { derived: false }));
  const [qty, setQty] = useState<Record<string, string>>(initialQty ?? {});
  const [notes, setNotes] = useState('');
  const [openItem, setOpenItem] = useState<string | null>(null);
  const draft = useDeviceDraft<CartDraftData>({
    kind: 'cart',
    storageKey: draftStorageKey('cart', orgId, userId, connectionId),
    legacyStorageKey: legacyDraftStorageKey('cart', orgId, connectionId),
    isData: isCartDraft,
    isMeaningful: isMeaningfulCart,
  });
  const openLabel = openItem ? catalog.find((i) => i.id === openItem)?.name ?? null : null;
  const qtyKey = JSON.stringify(qty);
  useEffect(() => {
    draft.save({ qty, notes }, openLabel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qtyKey, notes, openLabel]);

  function resumeDraft() {
    const d = draft.resume();
    if (!d) return;
    // solo SKU ancora a catalogo: un prodotto tolto dal fornitore non torna
    const known = new Set(catalog.map((i) => i.id));
    setQty(Object.fromEntries(Object.entries(d.data.qty).filter(([id]) => known.has(id))));
    setNotes(d.data.notes);
    const item = d.openRow ? catalog.find((i) => i.name === d.openRow) : undefined;
    if (item) setTimeout(() => document.getElementById(`qty-m-${item.id}`)?.focus(), 50);
  }

  const num = (v: string | undefined) => parseFloat((v ?? '0').replace(',', '.')) || 0;
  const total = catalog.reduce((s, i) => s + num(qty[i.id]) * Number(i.unitPrice ?? 0), 0);
  // Prezzo assente ≠ zero: quelle righe non entrano nel totale e si dice.
  const unpriced = catalog.filter((i) => num(qty[i.id]) > 0 && i.unitPrice === null).length;

  // inject the JSON lines + connection + idempotency key before the server action runs.
  function handleSubmit(formData: FormData) {
    const lines = catalog
      .filter((i) => num(qty[i.id]) > 0)
      .map((i) => ({ catalogItemId: i.id, quantity: qty[i.id], expectedUnitPrice: i.unitPrice === null ? null : Number(i.unitPrice) }));
    formData.set('lines', JSON.stringify(lines));
    formData.set('connectionId', connectionId);
    formData.set('idempotencyKey', draft.requestKey);
    if (fromDraftId) formData.set('fromDraftId', fromDraftId);
    return formAction(formData);
  }

  if (catalog.length === 0) {
    return <p className="text-ink-muted">Questo fornitore non ha ancora prodotti a catalogo.</p>;
  }

  return (
    <form action={handleSubmit} className="space-y-4">
      {draft.pending && (
        <DraftResumeBanner
          origin={draft.pendingOrigin ?? 'mine'}
          savedAt={draft.pending.savedAt}
          summary={`${Object.values(draft.pending.data.qty).filter((v) => (parseFloat(v.replace(',', '.')) || 0) > 0).length} prodotti con quantità`}
          openRow={draft.pending.openRow}
          onResume={resumeDraft}
          onDiscard={draft.discard}
        />
      )}
      {state.status === 'error' && (
        <p role="alert" data-testid="order-error" className={`text-sm ${pricesChanged ? 'rounded-xl border border-warning-soft bg-warning-light px-3 py-2 text-ink' : 'text-danger'}`}>
          {pricesChanged
            ? state.error
            : <>{state.error} Il carrello resta su questo dispositivo: riprova, l&apos;ordine non verrà inviato due volte.</>}
        </p>
      )}

      {/* Mobile: one tappable card per product with a large quantity field */}
      <ul className="md:hidden space-y-2">
        {catalog.map((i) => (
          <li key={i.id} onFocus={() => setOpenItem(i.id)} className="bg-surface-2 rounded-xl border border-border p-3 flex items-center gap-3">
            <div className="min-w-0 flex-1">
              <p className="font-medium leading-tight truncate">{i.name}{i.sku ? <span className="text-ink-muted"> · {i.sku}</span> : null}</p>
              <p className="text-xs text-ink-muted mt-0.5">{priceText(i.unitPrice, i.unit)}</p>
              {changedFrom(i) !== undefined && (
                <p className="text-xs font-semibold text-warning-strong">Prezzo cambiato: era {priceText(changedFrom(i) ?? null, i.unit)}</p>
              )}
            </div>
            <div className="flex items-center gap-1 shrink-0">
              <label className="sr-only" htmlFor={`qty-m-${i.id}`}>Quantità {i.name}</label>
              <input id={`qty-m-${i.id}`} inputMode="decimal" value={qty[i.id] ?? ''}
                onChange={(e) => setQty((p) => ({ ...p, [i.id]: e.target.value }))}
                placeholder="0" className="w-20 rounded-lg border border-border px-2 text-base text-right min-h-[44px]" />
              <span className="text-xs text-ink-muted w-8">{i.unit}</span>
            </div>
          </li>
        ))}
      </ul>

      {/* Tablet/desktop: table */}
      <div className="hidden md:block bg-surface-2 rounded-xl border border-border overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-bg text-ink-muted text-xs">
            <tr><th className="text-left px-4 py-3">Prodotto</th><th className="text-right px-4 py-3">Prezzo</th><th className="text-right px-4 py-3 w-32">Quantità</th></tr>
          </thead>
          <tbody>
            {catalog.map((i) => (
              <tr key={i.id} onFocus={() => setOpenItem(i.id)} className="border-t border-divider">
                <td className="px-4 py-3 font-medium">{i.name}{i.sku ? <span className="text-ink-muted"> · {i.sku}</span> : null}</td>
                <td className="px-4 py-3 text-right">
                  {priceText(i.unitPrice, i.unit)}
                  {changedFrom(i) !== undefined && (
                    <span className="block text-xs font-semibold text-warning-strong">era {priceText(changedFrom(i) ?? null, i.unit)}</span>
                  )}
                </td>
                <td className="px-4 py-2 text-right">
                  <label className="sr-only" htmlFor={`qty-${i.id}`}>Quantità {i.name}</label>
                  <input id={`qty-${i.id}`} inputMode="decimal" value={qty[i.id] ?? ''} onChange={(e) => setQty((p) => ({ ...p, [i.id]: e.target.value }))}
                    placeholder="0" className="w-24 rounded-lg border border-border px-2 py-1.5 text-sm text-right" />
                  <span className="ml-1 text-xs text-ink-muted">{i.unit}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div>
        <label htmlFor="order-notes" className="block text-xs text-ink-muted mb-1">Note (opz.)</label>
        <textarea id="order-notes" name="notes" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} className="w-full rounded-xl border border-border px-3 py-2.5 text-base sm:text-sm resize-none" />
      </div>

      <DraftSavedNote savedAt={draft.savedAt} available={draft.available} />

      {/* Action bar: sticky just above the mobile tab bar, static on desktop */}
      <div
        className="sticky lg:static z-30 -mx-4 sm:-mx-6 lg:mx-0 px-4 sm:px-6 lg:px-0 py-3 bg-glass backdrop-blur border-t border-border lg:border-0 lg:bg-transparent flex items-center justify-between gap-3"
        style={{ bottom: 'calc(var(--tabbar-h, 56px) + env(safe-area-inset-bottom))' }}
      >
        <span className="text-sm shrink-0" data-testid="cart-total">
          Totale: <strong className="font-mono">{formatCurrency(total)} €</strong>
          {unpriced > 0 && <span className="block text-xs text-ink-muted">{unpriced === 1 ? '1 articolo' : `${unpriced} articoli`} senza prezzo, fuori dal totale</span>}
        </span>
        <button type="submit" className="inline-flex items-center justify-center flex-1 sm:flex-none px-5 py-3 rounded-lg bg-primary text-primary-fg text-sm font-semibold hover:bg-primary-hover min-h-[48px]">
          Invia ordine
        </button>
      </div>
    </form>
  );
}
