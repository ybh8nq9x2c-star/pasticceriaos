'use client';

// =============================================================================
// <CatalogManager> — catalogo del fornitore. UX-26: ogni articolo mostra se è
// «Visibile ai clienti» o «Nascosto» (anche quelli disattivati, che prima
// sparivano dalla lista) con il comando opposto: nascondi / rendi visibile.
// =============================================================================

import { useEffect, useActionState } from 'react';
import { useRouter } from 'next/navigation';
import { IDLE_STATE } from '@/lib/utils';
import {
  upsertCatalogItemAction,
  deactivateCatalogItemAction,
  reactivateCatalogItemAction,
} from '@/modules/marketplace/actions';
import type { CatalogItem } from '@/modules/marketplace/types';
import { Badge } from '@/components/ui/Badge';
import { CatalogPriceEditor } from '@/components/marketplace/CatalogPriceEditor';

const UNITS = ['g', 'kg', 'ml', 'l', 'pz', 'bustina', 'foglio'] as const;
const field = 'rounded-xl border border-border px-3 py-2.5 text-base sm:text-sm min-h-[44px]';

export function CatalogManager({ items }: { items: CatalogItem[] }) {
  const router = useRouter();
  const [addState, addAction] = useActionState(upsertCatalogItemAction, IDLE_STATE);
  const [hideState, hideAction] = useActionState(deactivateCatalogItemAction, IDLE_STATE);
  const [showState, showAction] = useActionState(reactivateCatalogItemAction, IDLE_STATE);
  useEffect(() => { if (hideState.status === 'success') router.refresh(); }, [hideState, router]);
  useEffect(() => { if (showState.status === 'success') router.refresh(); }, [showState, router]);

  // Visibili prima, poi nascosti: la lista resta completa e leggibile.
  const sorted = [...items].sort((a, b) => Number(b.isActive) - Number(a.isActive));
  const feedback = [hideState, showState].find((s) => s.status !== 'idle');

  function visibilityBadge(i: CatalogItem) {
    return i.isActive
      ? <Badge variant="success" size="sm">Visibile ai clienti</Badge>
      : <Badge variant="neutral" size="sm">Nascosto</Badge>;
  }

  function visibilityToggle(i: CatalogItem) {
    return (
      <form action={i.isActive ? hideAction : showAction} className="shrink-0">
        <input type="hidden" name="id" value={i.id} />
        <button
          className={`min-h-[44px] px-3 rounded-xl border text-xs font-semibold ${
            i.isActive
              ? 'border-border text-ink-muted hover:text-danger hover:border-danger-soft'
              : 'border-primary-soft text-primary hover:bg-primary-light'
          }`}
        >
          {i.isActive ? 'Nascondi ai clienti' : 'Rendi visibile'}
        </button>
      </form>
    );
  }

  return (
    <div className="space-y-6">
      <form action={addAction} className="bg-surface-2 rounded-xl border border-border p-5 grid grid-cols-1 sm:grid-cols-2 md:grid-cols-6 gap-3 items-end">
        <div className="sm:col-span-2"><label htmlFor="catalog-name" className="block text-xs text-ink-muted mb-1">Nome *</label><input id="catalog-name" name="name" required className={`${field} w-full`} /></div>
        <div><label htmlFor="catalog-sku" className="block text-xs text-ink-muted mb-1">SKU</label><input id="catalog-sku" name="sku" maxLength={50} placeholder="FAR-00-25" className={`${field} w-full`} /></div>
        <div><label htmlFor="catalog-unit" className="block text-xs text-ink-muted mb-1">Unità *</label>
          <select id="catalog-unit" name="unit" required className={`${field} w-full`}>{UNITS.map((u) => <option key={u} value={u}>{u}</option>)}</select></div>
        <div><label htmlFor="catalog-unitPrice" className="block text-xs text-ink-muted mb-1">Prezzo per unità (€)</label><input id="catalog-unitPrice" name="unitPrice" inputMode="decimal" placeholder="1,20" className={`${field} w-full`} /></div>
        <button type="submit" className="inline-flex items-center justify-center px-4 py-2.5 rounded-lg bg-primary text-primary-fg text-sm font-semibold hover:bg-primary-hover min-h-[44px]">Aggiungi</button>
        {addState.status === 'error' && <p className="col-span-full text-sm text-danger">{addState.error}</p>}
      </form>

      {feedback?.status === 'error' && <p role="alert" className="text-sm text-danger">{feedback.error}</p>}
      {feedback?.status === 'success' && <p role="status" className="text-sm text-success-strong">{feedback.message}</p>}

      {/* Mobile: card stack */}
      <ul className="md:hidden space-y-3">
        {sorted.length === 0 && (
          <li className="bg-surface-2 rounded-xl border border-border p-6 text-center text-ink-muted">Nessun prodotto. Aggiungi il primo.</li>
        )}
        {sorted.map((i) => (
          <li key={i.id} data-testid={`catalog-row-m-${i.id}`} className={`bg-surface-2 rounded-xl border border-border p-4 ${i.isActive ? '' : 'opacity-80'}`}>
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="font-medium truncate">{i.name}{i.sku ? <span className="text-ink-muted"> · {i.sku}</span> : null}</p>
                <p className="text-xs text-ink-muted">Unità: {i.unit}</p>
                <div className="mt-1.5">{visibilityBadge(i)}</div>
              </div>
              {visibilityToggle(i)}
            </div>
            <div className="mt-2 border-t border-divider pt-2"><CatalogPriceEditor item={i} /></div>
          </li>
        ))}
      </ul>

      {/* Tablet/desktop: table */}
      <div className="hidden md:block bg-surface-2 rounded-xl border border-border overflow-hidden">
        <table className="w-full text-sm">
          <thead className="bg-bg text-ink-muted text-xs">
            <tr>
              <th className="text-left px-4 py-3">Prodotto</th>
              <th className="text-left px-4 py-3">Unità</th>
              <th className="text-left px-4 py-3">Prezzo</th>
              <th className="text-left px-4 py-3">Clienti</th>
              <th className="px-4 py-3"><span className="sr-only">Azioni</span></th>
            </tr>
          </thead>
          <tbody>
            {sorted.length === 0 && <tr><td colSpan={5} className="px-4 py-6 text-center text-ink-muted">Nessun prodotto. Aggiungi il primo.</td></tr>}
            {sorted.map((i) => (
              <tr key={i.id} data-testid={`catalog-row-${i.id}`} className="border-t border-divider align-top">
                <td className="px-4 py-3 font-medium">{i.name}{i.sku ? <span className="text-ink-muted"> · {i.sku}</span> : null}</td>
                <td className="px-4 py-3">{i.unit}</td>
                <td className="px-4 py-3"><CatalogPriceEditor item={i} /></td>
                <td className="px-4 py-3">{visibilityBadge(i)}</td>
                <td className="px-4 py-3 text-right">{visibilityToggle(i)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
