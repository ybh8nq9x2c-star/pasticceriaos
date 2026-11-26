// =============================================================================
// modules/catalog/price-origin.ts — «Da dove viene questo prezzo?» (V4).
// Modulo PURO e testato (`__tests__/price-origin.test.ts`).
//
// `ingredient_products.unit_price` è una CACHE senza origine (003: «ultimo prezzo
// pagato»): il DB non registra chi o che cosa l'ha scritta. Le sole fonti che
// esistono come dato sono:
//   - lo snapshot sulla riga d'ordine (`order_line_items.unit_price_snapshot`, 007);
//   - il listino del fornitore (`supplier_price_list`, con `valid_from`).
// Quindi questo modulo può dire soltanto se il prezzo corrente COINCIDE con uno
// di questi fatti. Se non coincide, dice «inserito a mano o di origine non
// registrata» — mai «da fattura», mai uno storico che non c'è. Distinguere
// «da fattura verificata» da «inserito a mano» richiede un dato nuovo:
// docs/adr/007-price-origin.md (proposto, schema NON implementato).
// =============================================================================

import { unitConversionFactor } from '@/lib/units';
import type { UnitOfMeasure } from '@/lib/database.types';

/** Ultima riga d'ordine con prezzo per l'ingrediente (ordini non bozza/annullati). */
export interface OrderPriceFact {
  orderId: string;
  orderDate: string;          // YYYY-MM-DD
  supplierName: string | null;
  unitPriceSnapshot: number;  // prezzo per unità DELLA RIGA
  lineUnit: UnitOfMeasure;
}

/** Voce attiva del listino di un fornitore per l'ingrediente. */
export interface PriceListFact {
  supplierId: string;
  supplierName: string | null;
  unitPrice: number;          // prezzo per unità del listino
  unit: UnitOfMeasure;
  validFrom: string;          // YYYY-MM-DD
}

export interface PriceOriginInput {
  /** Prezzo corrente in anagrafica (per unità del prodotto). */
  unitPrice: number | null;
  productUnit: UnitOfMeasure;
  /** null = nessuna riga d'ordine con prezzo; undefined = lettura fallita. */
  lastOrder: OrderPriceFact | null | undefined;
  /** Voci attive di listino (tutti i fornitori); undefined = lettura fallita. */
  priceList?: ReadonlyArray<PriceListFact> | undefined;
}

export type PriceOriginKind = 'order' | 'price_list' | 'unrecorded' | 'missing' | 'unavailable';

export interface PriceOrigin {
  kind: PriceOriginKind;
  /** Frase completa, in lingua di bottega. */
  label: string;
  /** Link alla fonte, solo se la fonte è un fatto registrato. */
  href: string | null;
  /** Un fatto vicino che NON coincide (es. l'ultimo ordine riportava un altro prezzo). */
  note: string | null;
}

export const ORDER_CAVEAT =
  'È il prezzo scritto sull\'ordine (spesso copiato dall\'anagrafica quando l\'ordine è stato creato): non è un prezzo confermato da DDT o fattura.';

// numeric(10,4) in DB: la tolleranza assorbe solo l'arrotondamento della divisione.
const EPS = 0.00005;

function dateIt(d: string): string {
  const [y, m, dd] = d.slice(0, 10).split('-');
  return `${dd}/${m}/${y}`;
}

const eur = (n: number) =>
  new Intl.NumberFormat('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 4 }).format(n);

/** Prezzo per unità del prodotto; null se le unità non sono convertibili. */
export function toProductUnitPrice(price: number, from: UnitOfMeasure, to: UnitOfMeasure): number | null {
  const f = unitConversionFactor(from, to);
  if (f === null || f === 0) return null;
  return price / f;
}

function sameNumber(a: number, b: number): boolean {
  return Math.abs(a - b) <= EPS;
}

export function priceOrigin(i: PriceOriginInput): PriceOrigin {
  if (i.unitPrice === null) {
    return { kind: 'missing', label: 'Prezzo da inserire', href: null, note: null };
  }
  if (i.lastOrder === undefined) {
    return {
      kind: 'unavailable',
      label: 'Origine del prezzo non disponibile · gli ordini non si leggono in questo momento',
      href: null, note: null,
    };
  }

  let note: string | null = null;
  if (i.lastOrder) {
    const o = i.lastOrder;
    const asProduct = toProductUnitPrice(o.unitPriceSnapshot, o.lineUnit, i.productUnit);
    const supplier = o.supplierName ? ` (${o.supplierName})` : '';
    if (asProduct !== null && sameNumber(asProduct, i.unitPrice)) {
      return {
        kind: 'order',
        label: `Ultimo prezzo registrato da ordine del ${dateIt(o.orderDate)}${supplier}`,
        href: `/orders/${o.orderId}`,
        // Le bozze d'ordine COPIANO il prezzo dell'anagrafica nello snapshot
        // (ordering/service.ts: unitPriceSnapshot = product.unitPrice): la
        // coincidenza dice dove il prezzo è registrato, non chi l'ha deciso.
        note: ORDER_CAVEAT,
      };
    }
    note = asProduct === null
      ? `L'ultimo ordine del ${dateIt(o.orderDate)}${supplier} è in un'unità non confrontabile (${o.lineUnit})`
      : `L'ultimo ordine del ${dateIt(o.orderDate)}${supplier} riportava €${eur(asProduct)}/${i.productUnit}`;
  }

  for (const p of i.priceList ?? []) {
    const asProduct = toProductUnitPrice(p.unitPrice, p.unit, i.productUnit);
    if (asProduct !== null && sameNumber(asProduct, i.unitPrice)) {
      return {
        kind: 'price_list',
        label: `Coincide con il listino ${p.supplierName ?? 'del fornitore'} valido dal ${dateIt(p.validFrom)}`,
        href: `/suppliers/${p.supplierId}/price-list`,
        note,
      };
    }
  }

  return {
    kind: 'unrecorded',
    label: 'Prezzo inserito a mano o di origine non registrata',
    href: null,
    note,
  };
}
