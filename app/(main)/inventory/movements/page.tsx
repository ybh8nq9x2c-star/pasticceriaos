import { redirect } from 'next/navigation';
import { movementParams, productHistoryHref, type StockCardQuery } from '@/lib/inventory-links';
import { lenientMovementsFilter } from '@/modules/inventory/schemas';

// I vecchi collegamenti aprono la scheda del prodotto. Se manca un ingrediente valido si sceglie prima il prodotto.
export default async function MovementsPage({ searchParams }: {
  searchParams: Promise<StockCardQuery>;
}) {
  const raw = await searchParams;
  const first = (value: string | string[] | undefined) => Array.isArray(value) ? value[0] : value;
  const { filter } = lenientMovementsFilter({
    ingredient: first(raw.ingredient), tipo: first(raw.tipo), dal: first(raw.dal), al: first(raw.al),
  });
  const filters: Record<string, string> = {};
  if (filter.tipo) filters.tipo = filter.tipo;
  if (filter.dal) filters.dal = filter.dal;
  if (filter.al) filters.al = filter.al;
  if (first(raw.righe) === '100') filters.righe = '100';

  if (filter.ingredient) redirect(productHistoryHref(filter.ingredient, filters));
  redirect('/inventory/cerca?' + movementParams('movimenti', filters));
}
