// =============================================================================
// app/(main)/inventory/movements/page.tsx
// Storico movimenti di magazzino — Server Component.
// =============================================================================

import { WarehouseTabs } from '@/components/warehouse/WarehouseTabs';
import { filtersQuery } from '@/lib/warehouse-views';
import type { Metadata } from 'next';
import Link from 'next/link';
import { listMovementsWithSources } from '@/modules/inventory/service';
import { ClipboardList } from 'lucide-react';
import { UNIT_LABELS } from '@/lib/utils';
import type { MovementType } from '@/modules/inventory/types';
import { lenientMovementsFilter, LEDGER_MOVEMENT_TYPES, MOVEMENTS_EXPORT_LIMIT, type MovementsFilter } from '@/modules/inventory/schemas';
import { MovementSourceLink } from '@/components/inventory/MovementSourceLink';
import { movementTypeLabel } from '@/modules/inventory/answer';

export const metadata: Metadata = { title: 'Storico movimenti' };

// V3: etichette da `movementTypeLabel` (stesse parole della scheda risposta;
// copre anche i tipi storici pre-050 sale_deduction/sale_reversal, che qui
// comparivano senza etichetta).
const MOVEMENT_BADGE: Partial<Record<MovementType, string>> & Record<string, string> = {
  purchase_receipt:   'bg-success-light text-success-strong',
  production_usage:   'bg-neutral-light text-ink',
  waste:              'bg-danger-light text-danger',
  manual_adjustment:  'bg-warning-light text-warning-strong',
  initial_stock:      'bg-primary-light text-primary',
  return_to_supplier: 'bg-info-light text-info-strong',
};

function formatDate(iso: string) {
  return new Date(iso).toLocaleString('it-IT', {
    timeZone: 'Europe/Rome', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
  });
}

const TYPE_OPTIONS = LEDGER_MOVEMENT_TYPES.map((t) => ({ value: t, label: movementTypeLabel(t) }));

function exportHref(f: MovementsFilter): string {
  const p = new URLSearchParams();
  if (f.ingredient) p.set('ingredient', f.ingredient);
  if (f.tipo) p.set('tipo', f.tipo);
  if (f.dal) p.set('dal', f.dal);
  if (f.al) p.set('al', f.al);
  const q = p.toString();
  return `/api/inventory/movements/export${q ? `?${q}` : ''}`;
}

const PAGE_LIMIT = 100;

export default async function MovementsPage(props: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  // V3: filtro per prodotto. V4: tipo e periodo, tutti in URL. Un parametro non
  // valido viene ignorato (lista più ampia, mai un errore) e lo diciamo.
  const raw = await props.searchParams;
  const flat = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, Array.isArray(v) ? v[0] : v]));
  const { filter, ignored } = lenientMovementsFilter(flat);
  const ingredientId = filter.ingredient;
  const { rows: movements, partial } = await listMovementsWithSources(filter, PAGE_LIMIT);
  const ingredientName = ingredientId ? movements[0]?.ingredientName ?? null : null;
  const filtered = !!(filter.tipo || filter.dal || filter.al);

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-5xl mx-auto">
      <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3 mb-6">
        <div>
          <Link href="/inventory" className="text-sm text-ink-muted hover:text-ink transition-colors">
            ← Magazzino
          </Link>
          <h1 className="text-3xl font-bold text-ink mt-3 leading-tight">
            {ingredientId ? `Movimenti${ingredientName ? ` di ${ingredientName}` : ''}` : 'Storico movimenti'}
          </h1>
          <p className="text-sm text-ink-muted mt-1.5" data-testid="movements-count">
            {movements.length === PAGE_LIMIT
              ? `Ultimi ${PAGE_LIMIT} movimenti${filtered ? ' del filtro' : ''}: ce ne possono essere altri, restringi il periodo o scarica il CSV`
              : `${movements.length} moviment${movements.length === 1 ? 'o' : 'i'}${filtered ? ' nel filtro' : ' registrati'}`}
            {ingredientId && (
              <>
                {' · '}
                <Link href={`/inventory/scheda/materia/${ingredientId}`} className="font-semibold text-primary link">
                  quanto ne ho
                </Link>
                {' · '}
                <Link href="/inventory/movements" className="font-semibold text-primary link">
                  tutti i prodotti
                </Link>
              </>
            )}
          </p>
        </div>
        <div className="flex flex-col sm:flex-row gap-2 shrink-0">
          <a
            href={exportHref(filter)}
            className="inline-flex items-center justify-center gap-2 min-h-[44px] px-4 py-2.5 bg-surface-2 text-ink border border-border rounded-lg text-sm font-semibold hover:bg-surface-offset transition-colors text-center"
            data-testid="movements-export"
          >
            Scarica CSV
          </a>
          <Link
            href="/inventory/movement"
            className="inline-flex items-center justify-center gap-2 min-h-[44px] px-4 py-2.5 bg-primary text-primary-fg rounded-lg text-sm font-semibold hover:bg-primary-hover transition-colors text-center"
          >
            + Registra movimento
          </Link>
        </div>
      </div>

      <WarehouseTabs active="movimenti" query={filtersQuery('movimenti', { tipo: filter.tipo ?? undefined, dal: filter.dal ?? undefined, al: filter.al ?? undefined })} />

      {/* Filtri in URL (GET): funzionano senza JavaScript, l'export usa gli stessi. */}
      <form method="get" className="mb-4 grid grid-cols-2 gap-3 sm:grid-cols-4 items-end" data-testid="movements-filter">
        {ingredientId && <input type="hidden" name="ingredient" value={ingredientId} />}
        <label className="col-span-2 sm:col-span-1 text-xs font-semibold text-ink-muted">
          Tipo
          <select name="tipo" defaultValue={filter.tipo ?? ''} className="mt-1 block h-11 w-full rounded-xl border border-border bg-surface-2 px-3 text-sm text-ink">
            <option value="">Tutti i tipi</option>
            {TYPE_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </label>
        <label className="text-xs font-semibold text-ink-muted">
          Dal
          <input type="date" name="dal" defaultValue={filter.dal ?? ''} className="mt-1 block h-11 w-full rounded-xl border border-border bg-surface-2 px-3 text-sm text-ink" />
        </label>
        <label className="text-xs font-semibold text-ink-muted">
          Al
          <input type="date" name="al" defaultValue={filter.al ?? ''} className="mt-1 block h-11 w-full rounded-xl border border-border bg-surface-2 px-3 text-sm text-ink" />
        </label>
        <div className="col-span-2 sm:col-span-1 flex gap-2">
          <button type="submit" className="inline-flex items-center justify-center h-11 flex-1 rounded-lg bg-primary px-4 text-sm font-semibold text-primary-fg hover:bg-primary-hover">
            Filtra
          </button>
          {filtered && (
            <Link
              href={ingredientId ? `/inventory/movements?ingredient=${ingredientId}` : '/inventory/movements'}
              className="h-11 inline-flex items-center rounded-lg border border-border px-3 text-sm font-semibold text-ink hover:bg-surface-offset"
            >
              Azzera
            </Link>
          )}
        </div>
      </form>
      <p className="mb-4 text-xs text-ink-muted">
        Date e ore sono di Roma. Il CSV contiene le stesse righe del filtro, fino a {MOVEMENTS_EXPORT_LIMIT.toLocaleString('it-IT')}, con identificativi, date ISO, quantità, unità, riferimento e note.
      </p>
      {ignored.length > 0 && (
        <p className="mb-4 rounded-xl border border-warning-soft bg-warning-light px-3 py-2 text-xs text-warning-strong" role="status">
          Filtro non valido ignorato: {ignored.map((k) => ({ ingredient: 'prodotto', tipo: 'tipo', dal: 'dal', al: 'al' }[k] ?? k)).join(', ')}.
        </p>
      )}
      {partial && (
        <p className="mb-4 rounded-xl border border-warning-soft bg-warning-light px-3 py-2 text-xs text-warning-strong" role="status">
          Dato non disponibile per alcune fonti: i movimenti sono completi, ma alcuni riferimenti si leggono solo come etichetta.
        </p>
      )}

      {movements.length === 0 ? (
        <div className="text-center py-20 bg-surface-2 rounded-xl border border-border">
          <ClipboardList size={40} className="mx-auto mb-3 text-ink-faint" aria-hidden="true" />
          <p className="text-lg font-bold text-ink">Nessun movimento</p>
          <p className="text-sm text-ink-muted mt-1">I movimenti vengono registrati automaticamente dagli ordini e dalla produzione.</p>
        </div>
      ) : (
        <>
        {/* Mobile (P0-4): card-stack — il ledger leggibile da telefono.
            Gerarchia: Δ quantità (il fatto) → ingrediente → tipo → data → nota. */}
        <div className="md:hidden bg-surface-2 rounded-xl border border-border divide-y divide-divider overflow-hidden">
          {movements.map((mv) => (
            <div key={mv.id} className="p-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-ink truncate">{mv.ingredientName}</p>
                  <p className="mt-1">
                    <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold ${MOVEMENT_BADGE[mv.movementType] ?? 'bg-neutral-light text-ink'}`}>
                      {movementTypeLabel(mv.movementType)}
                    </span>
                  </p>
                </div>
                <div className="text-right shrink-0">
                  <p className={`font-mono text-base font-bold ${mv.quantityDelta >= 0 ? 'text-success-strong' : 'text-danger'}`}>
                    {mv.quantityDelta >= 0 ? '+' : ''}{mv.quantityDelta}
                    <span className="text-xs font-normal text-ink-muted ml-1">{UNIT_LABELS[mv.unit]}</span>
                  </p>
                  <p className="text-xs font-mono text-ink-muted mt-0.5">{formatDate(mv.createdAt)}</p>
                </div>
              </div>
              <MovementSourceLink source={mv.source} className="mt-1.5" />
            </div>
          ))}
        </div>

        {/* Desktop: tabella completa; V4 «Fonte e note» al posto delle note troncate. */}
        <div className="hidden md:block bg-surface-2 rounded-xl border border-border overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-bg border-b border-border">
              <tr>
                <th className="text-left px-6 py-3.5 font-semibold text-ink-muted text-xs">Data</th>
                <th className="text-left px-6 py-3.5 font-semibold text-ink-muted text-xs">Tipo</th>
                <th className="text-left px-6 py-3.5 font-semibold text-ink-muted text-xs">Ingrediente</th>
                <th className="text-right px-6 py-3.5 font-semibold text-ink-muted text-xs">Δ Quantità</th>
                <th className="text-left px-6 py-3.5 font-semibold text-ink-muted text-xs">Fonte e note</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-divider">
              {movements.map((mv) => (
                <tr key={mv.id} className="hover:bg-surface-offset transition-colors">
                  <td className="px-6 py-3.5 text-ink-muted text-xs font-mono whitespace-nowrap">
                    {formatDate(mv.createdAt)}
                  </td>
                  <td className="px-6 py-3.5 whitespace-nowrap">
                    <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold ${MOVEMENT_BADGE[mv.movementType] ?? 'bg-neutral-light text-ink'}`}>
                      {movementTypeLabel(mv.movementType)}
                    </span>
                  </td>
                  <td className="px-6 py-3.5 font-medium text-ink">
                    {mv.ingredientName}
                  </td>
                  <td className="px-6 py-3.5 text-right font-mono font-medium">
                    <span className={mv.quantityDelta >= 0 ? 'text-success-strong' : 'text-danger'}>
                      {mv.quantityDelta >= 0 ? '+' : ''}{mv.quantityDelta}
                    </span>
                    <span className="text-xs text-ink-muted ml-1">{UNIT_LABELS[mv.unit]}</span>
                  </td>
                  <td className="px-6 py-3.5 max-w-sm">
                    <MovementSourceLink source={mv.source} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        </>
      )}
    </div>
  );
}
