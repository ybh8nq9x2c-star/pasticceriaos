// =============================================================================
// modules/catalog/price-origin.ts — «Da dove viene questo prezzo?» (V4 → ADR 007).
// Modulo PURO e testato (`__tests__/price-origin.test.ts`).
//
// Dalla migration 069 (ADR 007, opzione B) il prezzo dell'ingrediente ha un
// REGISTRO append-only (`ingredient_price_events`): `ingredient_products.unit_price`
// è la proiezione dell'ULTIMO evento (per `seq`), convertito nell'unità del
// prodotto. Quindi l'origine non si indovina più confrontando numeri: si legge.
//   invoice        → «Da fattura n. … del …» (link al documento)
//   manual         → «Inserito a mano da … il …»
//   order_receipt  → «Da ricezione ordine del …» (link all'ordine)
//   import         → «Da import … il …»
//   unknown        → «Di origine non registrata (prima del registro)»
// Lo storico mostrato è SOLO quello degli eventi: niente ricostruzioni dagli
// snapshot d'ordine (il backfill è un solo evento `unknown` per ingrediente).
// =============================================================================

import { unitConversionFactor } from '@/lib/units';
import type { OrgRole, UnitOfMeasure } from '@/lib/database.types';
import { formatPriceAmount } from '@/lib/price-format';

export type PriceSource = 'ddt_provisional' | 'production' | 'manual' | 'invoice' | 'order_receipt' | 'price_list' | 'import' | 'unknown';

/** Chi ha registrato il prezzo, detto senza inventare nomi (l'app non ha profili). */
export type PriceRecorder = 'you' | OrgRole | 'former' | null;

/** Un evento del registro prezzi, arricchito con la sua fonte quando esiste. */
export interface PriceEventFact {
  id: string;
  source: PriceSource;
  sourceId: string | null;
  /** Prezzo per unità DELL'EVENTO (es. quella della riga di fattura). */
  unitPrice: number;
  unit: UnitOfMeasure;
  recordedAt: string;          // ISO
  /** null = processo di sistema (backfill, seed). */
  recordedBy: PriceRecorder;
  notes: string | null;
  /** DDT di origine. Un prezzo provvisorio resta distinto anche a parità di importo. */
  ddt?: { documentId: string; number: string | null; date: string } | null;
  /** Fattura di origine (source = invoice); null = non più leggibile. */
  invoice?: { documentId: string; number: string | null; date: string } | null;
  /** Ordine di origine (source = order_receipt); null = non più leggibile. */
  order?: { orderId: string; orderDate: string; supplierName: string | null } | null;
}

export interface PriceOriginInput {
  /** Prezzo corrente in anagrafica (proiezione, per unità del prodotto). */
  unitPrice: number | null;
  productUnit: UnitOfMeasure;
  /** null = nessun evento registrato; undefined = lettura fallita. */
  lastEvent: PriceEventFact | null | undefined;
}

export type PriceOriginKind = PriceSource | 'missing' | 'unavailable';

export interface PriceOrigin {
  kind: PriceOriginKind;
  /** Frase completa, in lingua di bottega. */
  label: string;
  /** Link alla fonte, solo se la fonte è un documento registrato. */
  href: string | null;
  /** Dettaglio: chi/quando, conversione di unità, avvertenze. */
  note: string | null;
}

export const ORDER_RECEIPT_CAVEAT =
  'È il prezzo della riga d\'ordine ricevuta: non è confermato da una fattura.';

export const UNKNOWN_LABEL = 'Di origine non registrata (prima del registro)';

export function dateIt(d: string): string {
  const [y, m, dd] = d.slice(0, 10).split('-');
  return `${dd}/${m}/${y}`;
}

/** Data (giorno) di un timestamp, nel fuso della bottega. */
export function dayIt(ts: string): string {
  return new Date(ts).toLocaleDateString('it-IT', { timeZone: 'Europe/Rome', day: '2-digit', month: '2-digit', year: 'numeric' });
}

/** Importo di un prezzo unitario: 2–4 decimali, fino a 8 sotto 0,01 (070: €0,00045/g). */
export const eur = formatPriceAmount;

/** Prezzo per unità del prodotto; null se le unità non sono convertibili. */
export function toProductUnitPrice(price: number, from: UnitOfMeasure, to: UnitOfMeasure): number | null {
  const f = unitConversionFactor(from, to);
  if (f === null || f === 0) return null;
  return price / f;
}

const RECORDER: Record<Exclude<PriceRecorder, null>, string> = {
  you: 'da te',
  owner: 'dal titolare',
  baker: 'dal responsabile laboratorio',
  viewer: 'da un operatore',
  former: 'da un utente non più nell\'organizzazione',
};

export function recorderLabel(r: PriceRecorder): string | null {
  return r === null ? null : RECORDER[r];
}

/** Etichetta, link e nota di UN evento (origine corrente e righe dello storico). */
export function describePriceEvent(e: PriceEventFact, productUnit: UnitOfMeasure): PriceOrigin {
  const who = recorderLabel(e.recordedBy);
  const when = dayIt(e.recordedAt);
  const converted = e.unit !== productUnit
    ? (() => {
        const p = toProductUnitPrice(e.unitPrice, e.unit, productUnit);
        return p === null
          ? `Registrato a €${eur(e.unitPrice)}/${e.unit}, non convertibile in ${productUnit}`
          : `Registrato a €${eur(e.unitPrice)}/${e.unit} = €${eur(p)}/${productUnit}`;
      })()
    : null;
  const join = (...parts: (string | null)[]) => parts.filter(Boolean).join(' · ') || null;

  switch (e.source) {
    case 'ddt_provisional': {
      const d = e.ddt;
      return {
        kind: 'ddt_provisional',
        label: d ? `Prezzo provvisorio da DDT${d.number ? ` n. ${d.number}` : ''} del ${dateIt(d.date)}` : 'Prezzo provvisorio da DDT',
        href: d ? `/documents/${d.documentId}#prezzi-ddt` : null,
        note: join(`Applicato ${who ? `${who} ` : ''}il ${when}. In attesa della fattura.`, converted),
      };
    }
    case 'production':
      return { kind: 'production', label: `Costo del lotto prodotto il ${when}`, href: '/production#semilavorati', note: join(e.notes, converted) };
    case 'invoice': {
      const inv = e.invoice;
      const applied = `Applicato ${who ? `${who} ` : ''}il ${when}`;
      if (!inv) {
        return { kind: 'invoice', label: 'Da fattura (documento non più leggibile)', href: null, note: join(applied, converted) };
      }
      return {
        kind: 'invoice',
        label: `Da fattura${inv.number ? ` n. ${inv.number}` : ''} del ${dateIt(inv.date)}`,
        href: `/documents/${inv.documentId}`,
        note: join(applied, converted),
      };
    }
    case 'order_receipt': {
      const o = e.order;
      if (!o) {
        return { kind: 'order_receipt', label: `Da ricezione ordine del ${when}`, href: null, note: join(ORDER_RECEIPT_CAVEAT, converted) };
      }
      return {
        kind: 'order_receipt',
        label: `Da ricezione ordine del ${dateIt(o.orderDate)}${o.supplierName ? ` (${o.supplierName})` : ''}`,
        href: `/orders/${o.orderId}`,
        note: join(`Registrato il ${when}`, ORDER_RECEIPT_CAVEAT, converted),
      };
    }
    case 'manual':
      return { kind: 'manual', label: `Inserito a mano ${who ? `${who} ` : ''}il ${when}`, href: null, note: converted };
    case 'import':
      return { kind: 'import', label: `Da import ${who ? `${who} ` : ''}il ${when}`, href: null, note: converted };
    case 'price_list':
      // Il listino oggi NON scrive il prezzo (ADR 007, decisione 3): resta per completezza.
      return { kind: 'price_list', label: `Dal listino del fornitore il ${when}`, href: null, note: converted };
    case 'unknown':
    default:
      return {
        kind: 'unknown',
        label: UNKNOWN_LABEL,
        href: null,
        note: `Il prezzo c'era già quando l'app ha iniziato a registrarne l'origine (${when}).`,
      };
  }
}

export function priceOrigin(i: PriceOriginInput): PriceOrigin {
  if (i.lastEvent === undefined) {
    if (i.unitPrice === null) return { kind: 'missing', label: 'Prezzo da inserire', href: null, note: null };
    return {
      kind: 'unavailable',
      label: 'Origine del prezzo non disponibile · il registro prezzi non si legge in questo momento',
      href: null, note: null,
    };
  }
  if (i.unitPrice === null) {
    // Prezzo assente. Se esiste un evento, è in un'unità che il prodotto non ha più.
    const e = i.lastEvent;
    return {
      kind: 'missing',
      label: 'Prezzo da inserire',
      href: null,
      note: e
        ? `L'ultimo prezzo registrato (€${eur(e.unitPrice)}/${e.unit}, ${dayIt(e.recordedAt)}) non è convertibile in ${i.productUnit}`
        : null,
    };
  }
  if (i.lastEvent === null) {
    // Invariante DB (069): ogni prezzo ha un evento. Se manca, lo diciamo.
    return { kind: 'unknown', label: UNKNOWN_LABEL, href: null, note: null };
  }
  return describePriceEvent(i.lastEvent, i.productUnit);
}

/** Riga dello storico prezzi: prezzo nell'unità del prodotto + origine dell'evento. */
export interface PriceHistoryRow {
  id: string;
  recordedAt: string;
  unitPrice: number;
  unit: UnitOfMeasure;
  /** Prezzo nell'unità del prodotto; null se non convertibile. */
  productUnitPrice: number | null;
  origin: PriceOrigin;
  notes: string | null;
}

/** Storico dagli eventi, dal più recente. Nessuna riga inventata. */
export function priceHistory(events: ReadonlyArray<PriceEventFact>, productUnit: UnitOfMeasure): PriceHistoryRow[] {
  return events.map((e) => ({
    id: e.id,
    recordedAt: e.recordedAt,
    unitPrice: e.unitPrice,
    unit: e.unit,
    productUnitPrice: toProductUnitPrice(e.unitPrice, e.unit, productUnit),
    origin: describePriceEvent(e, productUnit),
    notes: e.notes,
  }));
}
