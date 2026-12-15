import type { UnitOfMeasure } from '@/lib/database.types';
import { normalizeName } from '@/modules/documents/matching';
import { unitConversionFactor } from '@/lib/units';

type Product = { id: string; name: string; supplier_id: string | null; sku: string | null; unit: UnitOfMeasure };
type Item = { unit: UnitOfMeasure; name_snapshot: string; sku_snapshot: string | null };
export type ProductMatch = 'verified' | 'name' | 'sku' | null;
const code = (v: string) => v.toLowerCase().replace(/\s+/gu, '');

/** Il codice nel catalogo del fornitore e il nome danno suggerimenti.
 * Un collegamento salvato per quell'articolo ha precedenza su entrambi.
 * Se l'ingrediente è inattivo, ambiguo o incompatibile occorre sceglierlo. */
export function suggestProduct(item: Item, supplierId: string | null, products: readonly Product[],
  catalogLink?: string, supplierCodeLink?: string): { productId: string | null; match: ProductMatch } {
  const unknown = { productId: null, match: null };
  const compatible = (p: Product) => unitConversionFactor(item.unit, p.unit) !== null;
  if (catalogLink && supplierCodeLink && catalogLink !== supplierCodeLink) return unknown;
  const verified = catalogLink ?? supplierCodeLink;
  if (verified) return products.some(p => p.id === verified && compatible(p))
    ? { productId: verified, match: 'verified' } : unknown;
  const sku = code(item.sku_snapshot ?? '');
  const bySku = sku && supplierId
    ? products.filter(p => p.supplier_id === supplierId && p.sku && code(p.sku) === sku)
    : [];
  const name = normalizeName(item.name_snapshot);
  const byName = name ? products.filter(p => normalizeName(p.name) === name) : [];
  if (bySku.length > 1 || byName.length > 1 ||
      (bySku[0] && byName[0] && bySku[0].id !== byName[0].id)) return unknown;
  const proposed = bySku[0] ?? byName[0];
  return proposed && compatible(proposed) ? { productId: proposed.id, match: bySku[0] ? 'sku' : 'name' } : unknown;
}

export type Balance = { productId: string | null; quantity: number; received: number; unit: UnitOfMeasure };
export type PostedItem = { product_id: string | null; qty_posted: number; unit: UnitOfMeasure | null };

/** Un carico libero può essere ricondotto all'ordine solo per intero. I lotti
 * distinti dello stesso ingrediente vanno sommati nell'unità dell'ordine. */
export function fitsResidual(lines: readonly Balance[], posted: readonly PostedItem[]) {
  if (!posted.length) return false;
  const used = new Map<string, number>();
  for (const p of posted) {
    if (!p.product_id || !p.unit || !Number.isFinite(p.qty_posted) || p.qty_posted <= 0) return false;
    const matches = lines.filter(l => l.productId === p.product_id);
    if (matches.length !== 1) return false;
    const line = matches[0];
    const factor = unitConversionFactor(p.unit, line.unit);
    if (factor === null) return false;
    const sum = (used.get(p.product_id) ?? 0) + p.qty_posted * factor;
    if (sum > line.quantity - line.received + 1e-9) return false;
    used.set(p.product_id, sum);
  }
  // Il database accetta quattro decimali nell'unità dell'ordine. Controlla
  // la somma finale per prodotto, anche se i lotti usano unità diverse.
  return Array.from(used.values()).every(sum => Math.abs(sum - Math.round(sum * 1e4) / 1e4) < 1e-9);
}
