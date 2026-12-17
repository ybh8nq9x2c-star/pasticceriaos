'use client';

import { memo, useMemo, useState } from 'react';
import Link from 'next/link';
import { Search } from 'lucide-react';
import { supplierLabel } from '@/lib/entity-label';
import { formatUnitPrice } from '@/lib/price-format';
import { UNIT_SHORT, IDLE_STATE, cn } from '@/lib/utils';
import { useRowSelection } from '@/lib/hooks/useRowSelection';
import { assignSupplierBulkAction } from '@/modules/catalog/actions';
import { ingredientPage, initialFilters, type IngredientFilters } from '@/modules/catalog/ingredient-list';
import type { IngredientListItem, Supplier } from '@/modules/catalog/types';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { BulkActionBar } from '@/components/ui/BulkActionBar';
import { useToast } from '@/components/ui/Toast';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import { ReactivateIngredient } from './ReactivateIngredient';

type SupplierOption = Pick<Supplier, 'id' | 'name' | 'email' | 'isActive'>;
const field = 'w-full min-w-0 min-h-11 rounded-lg border border-border bg-surface-2 px-3 text-sm focus:ring-2 focus:ring-focus-ring';
const chip = (active: boolean) => cn(
  'min-h-11 rounded-full border px-3 text-sm',
  active ? 'bg-primary-light border-[color:var(--color-primary-soft)] font-bold' : 'bg-surface-2 border-border text-ink-muted',
);

function Check({ label, checked, toggle, caption }: {
  label: string; checked: boolean; toggle: () => void; caption?: string;
}) {
  return (
    <label className="inline-flex min-h-11 min-w-11 cursor-pointer items-center justify-center gap-2 text-sm">
      <input type="checkbox" className="h-5 w-5 accent-primary" aria-label={label} checked={checked} onChange={toggle} />
      {caption}
    </label>
  );
}

const IngredientRow = memo(function IngredientRow({ item, canEdit, selectable, checked, toggle }: {
  item: IngredientListItem; canEdit: boolean; selectable: boolean; checked: boolean; toggle: (id: string) => void;
}) {
  const href = `/ingredients/${item.id}`;
  return (
    <tr className={cn('grid grid-cols-[44px_minmax(0,1fr)] items-center gap-y-1 py-3 pr-3 [overflow-wrap:anywhere] md:table-row',
      checked ? 'bg-primary-light' : 'hover:bg-surface-offset')}>
      <td className="self-start md:w-14 md:pl-2">
        {selectable && <Check label={`Seleziona ${item.name}`} checked={checked} toggle={() => toggle(item.id)} />}
      </td>
      <td className="col-start-2 md:px-3 md:py-3">
        <Link href={href} className="link inline-flex min-h-11 items-center font-semibold">{item.name}</Link>
        <div className="text-xs text-ink-muted">
          {item.sku && <span>{item.sku} · </span>}{UNIT_SHORT[item.unit]}
        </div>
      </td>
      <td className="col-start-2 tnum md:px-3 md:py-3">
        {item.unitPrice === null
          ? <span className="text-ink-muted">{item.isPreparation ? 'Costo non disponibile' : 'Prezzo mancante'}</span>
          : formatUnitPrice(item.unitPrice, item.unit)}
        {item.provisional && <div className="text-xs font-semibold text-warning-strong">Provvisorio da DDT</div>}
      </td>
      <td className="col-start-2 text-ink-muted md:px-3 md:py-3">
        {item.isPreparation ? <span>Prodotto in laboratorio</span> : item.supplierId
          ? item.supplierName ?? 'Fornitore non disponibile'
          : <Badge variant="warning" size="sm">Senza fornitore</Badge>}
      </td>
      <td className="col-start-2 md:px-3 md:py-3 md:text-right">
        {canEdit && !item.isActive
          ? <ReactivateIngredient name={item.name} ingredientId={item.id} />
          : <Link className="link hidden min-h-11 items-center font-semibold md:inline-flex" href={href}>
              {canEdit && !item.isPreparation ? 'Modifica' : 'Apri'}
            </Link>}
      </td>
    </tr>
  );
});

export function IngredientsManager({ ingredients, suppliers, canEdit }: {
  ingredients: IngredientListItem[];
  suppliers: SupplierOption[] | undefined;
  canEdit: boolean;
}) {
  const { toast } = useToast();
  const [filters, setFilters] = useState(initialFilters);
  const [page, setPage] = useState(0);
  const [supplierId, setSupplierId] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const sel = useRowSelection();
  const view = useMemo(() => ingredientPage(ingredients, filters, page), [ingredients, filters, page]);
  const activeCount = ingredients.filter(i => i.isActive).length;
  const activeSuppliers = suppliers?.filter(s => s.isActive) ?? [];
  const canAssign = canEdit && activeSuppliers.length > 0;
  const eligible = canAssign ? view.selectable : [];
  const ids = eligible.map(i => i.id);
  // Anche dopo un aggiornamento dal server si inviano solo le righe visibili.
  const selected = eligible.filter(i => sel.has(i.id));
  const changes = selected.filter(i => i.supplierId !== supplierId);
  const moving = changes.filter(i => i.supplierId);
  const supplier = activeSuppliers.find(s => s.id === supplierId);

  function clear() {
    sel.clear();
    setSupplierId('');
    setError('');
    setConfirming(false);
  }

  function changeFilters(patch: Partial<IngredientFilters>, nextPage = 0) {
    clear();
    setFilters(prev => ({ ...prev, ...patch }));
    setPage(nextPage);
  }

  async function assign() {
    if (!supplier || !changes.length || pending) return false;
    setPending(true);
    setError('');
    const fd = new FormData();
    fd.set('ingredientIds', JSON.stringify(changes.map(i => i.id)));
    fd.set('supplierId', supplier.id);
    try {
      const result = await assignSupplierBulkAction(IDLE_STATE, fd);
      if (result.status === 'success') {
        clear();
        toast(result.message ?? 'Fornitore assegnato.', 'success');
        return true;
      }
      if (result.status === 'error') setError(result.error);
    } catch {
      setError('Non ho potuto verificare il salvataggio. Ricarica l’elenco prima di riprovare.');
    } finally {
      setPending(false);
    }
    return false;
  }

  return (
    <div className="space-y-4 pb-20 lg:pb-4">
      <div className="flex flex-wrap gap-5 border-b border-border">
        {[false, true].map(inactive => (
          <button key={String(inactive)} type="button" aria-pressed={filters.inactive === inactive}
            onClick={() => changeFilters({ ...initialFilters, inactive, query: filters.query })}
            className={cn('min-h-11 border-b-2 text-sm', filters.inactive === inactive
              ? 'border-primary font-bold' : 'border-transparent text-ink-muted')}>
            {inactive ? `Disattivati (${ingredients.length - activeCount})` : `Attivi (${activeCount})`}
          </button>
        ))}
      </div>
      <div className="grid gap-3 sm:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <label className="relative min-w-0">
          <Search size={18} aria-hidden="true" className="absolute left-3 top-3 text-ink-muted" />
          <input type="search" aria-label="Cerca per nome o codice" placeholder="Cerca per nome o codice"
            className={cn(field, 'pl-10')} value={filters.query} onChange={e => changeFilters({ query: e.target.value })} />
        </label>
        <select className={field} aria-label="Filtra per fornitore" value={filters.supplier}
          onChange={e => changeFilters({ supplier: e.target.value })}>
          <option value="">Tutti i fornitori</option>
          <option value="missing">Senza fornitore</option>
          {!filters.inactive && <option value="internal">Semilavorati</option>}
          {suppliers?.map(s => <option key={s.id} value={s.id}>{supplierLabel(s)}{!s.isActive && ' (disattivato)'}</option>)}
        </select>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={chip(filters.supplier === 'missing')} aria-pressed={filters.supplier === 'missing'}
          onClick={() => changeFilters({ supplier: filters.supplier === 'missing' ? '' : 'missing' })}>
          Senza fornitore ({view.missingSupplier})
        </button>
        <button type="button" className={chip(filters.noPrice)} aria-pressed={filters.noPrice}
          onClick={() => changeFilters({ noPrice: !filters.noPrice })}>
          Senza prezzo ({view.missingPrice})
        </button>
        {(filters.query || filters.supplier || filters.noPrice) &&
          <Button variant="ghost" size="sm" onClick={() => changeFilters({ ...initialFilters, inactive: filters.inactive })}>Azzera filtri</Button>}
      </div>
      {filters.supplier === 'missing' && !filters.inactive && view.total > 0 &&
        <p className="text-sm text-ink-muted">Gli ingredienti senza fornitore restano fuori dal riordino automatico.</p>}
      {canEdit && suppliers && !activeSuppliers.length && !filters.inactive &&
        <p className="text-sm">Per assegnare gli ingredienti <Link className="link" href="/suppliers/new">aggiungi un fornitore</Link>.</p>}
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-ink-muted">
        <span role="status">{view.total} {view.total === 1 ? 'risultato' : 'risultati'}</span>
        {ids.length > 0 && <Check label="Seleziona tutti i visibili" caption={view.pages > 1 ? 'Seleziona questa pagina' : 'Seleziona tutti i visibili'}
          checked={sel.allSelected(ids)} toggle={() => sel.toggleMany(ids)} />}
      </div>
      {view.rows.length ? (
        <div className="rounded-xl border border-border bg-surface-2">
          <table className="block w-full text-left text-sm md:table md:table-fixed">
            <thead className="hidden border-b border-border text-xs text-ink-muted md:table-header-group">
              <tr><th className="w-14"><span className="sr-only">Selezione</span></th>
                <th className="px-3 py-3">Ingrediente</th><th className="px-3 py-3">Prezzo per unità</th>
                <th className="px-3 py-3">Fornitore</th><th className="w-28"><span className="sr-only">Azioni</span></th></tr>
            </thead>
            <tbody className="block divide-y divide-divider md:table-row-group">
              {view.rows.map(item => <IngredientRow key={item.id} item={item} canEdit={canEdit}
                selectable={canAssign && item.isActive && !item.isPreparation} checked={sel.has(item.id)} toggle={sel.toggle} />)}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="rounded-xl border border-border p-6 text-center text-ink-muted">
          {filters.inactive && activeCount === ingredients.length ? 'Nessun ingrediente disattivato.' : 'Nessun ingrediente corrisponde ai filtri.'}
        </p>
      )}
      {view.pages > 1 && <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <Button variant="secondary" disabled={!view.index} onClick={() => changeFilters({}, view.index - 1)}>Indietro</Button>
        Pagina {view.index + 1} di {view.pages}
        <Button variant="secondary" disabled={view.index + 1 === view.pages} onClick={() => changeFilters({}, view.index + 1)}>Avanti</Button>
      </div>}
      <BulkActionBar count={selected.length} onClear={clear}>
        <div className="grid w-full min-w-0 gap-2 sm:grid-cols-[minmax(0,1fr)_auto]">
          <select className={field} aria-label="Fornitore da assegnare" disabled={pending}
            value={supplierId} onChange={e => { setError(''); setSupplierId(e.target.value); }}>
            <option value="">Scegli un fornitore</option>
            {activeSuppliers.map(s => <option key={s.id} value={s.id}>{supplierLabel(s)}</option>)}
          </select>
          <Button loading={pending} disabled={!supplier || !changes.length}
            onClick={() => moving.length ? setConfirming(true) : void assign()}>
            {moving.length ? 'Sposta' : 'Assegna'} ({changes.length})
          </Button>
          {supplier && changes.length === 0 && <p className="text-sm text-ink-muted sm:col-span-2">Fornitore già assegnato.</p>}
          {error && !confirming && <p role="alert" className="text-sm text-danger sm:col-span-2">{error}</p>}
        </div>
      </BulkActionBar>
      <ConfirmDialog open={confirming} onClose={() => setConfirming(false)} title="Cambiare fornitore?"
        confirmLabel="Conferma spostamento" confirmVariant="primary" onConfirm={assign}>
        <p>Assegni a {supplier && supplierLabel(supplier)} questi ingredienti.</p>
        <ul className="mt-3 list-disc pl-5 text-sm [overflow-wrap:anywhere]">
          {changes.map(i => <li key={i.id}>{i.name}{i.supplierName && ` (ora da ${i.supplierName})`}</li>)}
        </ul>
        {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
      </ConfirmDialog>
    </div>
  );
}
