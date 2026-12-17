// =============================================================================
// modules/goods-receipts/ddt-practice.ts — pratica di un DDT fotografato (100). PURO.
//
// Dal foglio letto UNA volta: che cosa richiede attenzione prima del carico, riga per riga
// (confezione da convertire, più lotti, scadenza illeggibile, quantità dubbia), e i prezzi
// della riga con la loro provenienza (ADR 007: sul DDT il prezzo è SOLO documentale).
//
// Regole che non si piegano:
//   • il DDT resta ciò che riporta: 1 CFZ è 1 CFZ; la quantità ricevuta è un altro dato;
//   • il prezzo normalizzato è netto di riga ÷ (quantità del DOCUMENTO × confezione), mai
//     diviso per la quantità ricevuta (170 uova arrivate su 180 non cambiano 0,225 €/uovo);
//   • i colli non moltiplicano la quantità («4 colli · KG · 40,0» = 40 kg).
// =============================================================================
import type { UnitOfMeasure } from '@/lib/database.types';
import { convertQty } from './units';
import { suggestedPack } from './ddt-checks';

export type Basis = 'read' | 'confirmed' | 'corrected';

/** Una riga del foglio letto, come la porta la proposta della chat. */
export interface SheetLine {
  position: number;
  code: string | null;
  description: string;
  quantity: number | null;
  unit: UnitOfMeasure | null;
  unitSaid: string | null;
  doubt: string | null;
  lot: string | null;
  lotUnreadable: boolean;
  /** ISO yyyy-mm-dd. */
  expiry: string | null;
  expiryUnreadable: boolean;
  lots: { lot: string | null; expiry: string | null }[] | null;
  listed: { price: number | null; discount: string | null; factor: number | null; amount: number | null } | null;
}

export type ExceptionKind = 'pack' | 'lots' | 'expiry' | 'quantity' | 'price';
export interface LineException { position: number; kind: ExceptionKind; description: string }

/** «12/01/2027» → «2027-01-12»; null se non è una data. */
export function isoOf(printed: string | null | undefined): string | null {
  const m = /^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{2,4})$/u.exec((printed ?? '').trim());
  if (!m) return null;
  const d = Number(m[1]); const mo = Number(m[2]); let y = Number(m[3]);
  if (y < 100) y += 2000;
  if (d < 1 || d > 31 || mo < 1 || mo > 12) return null;
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

export const dmy = (iso: string | null) => (iso ? iso.split('-').reverse().join('/') : '');

/** Un nome leggibile della riga per le frasi: «Uova fresche cat. a». */
export function shortName(description: string): string {
  const clean = description.replace(/\s+/gu, ' ').trim().toLowerCase();
  return clean.charAt(0).toUpperCase() + clean.slice(1);
}

const tolerance = (amount: number) => Math.max(0.02, Math.abs(amount) * 0.005);

/** I conti della riga (quantità × prezzo × sconto = importo) non tornano: il prezzo resta da verificare. */
export function priceMismatch(line: Pick<SheetLine, 'quantity' | 'listed'>): boolean {
  const l = line.listed;
  if (!l || l.price === null || l.amount === null || l.factor === null || line.quantity === null) return false;
  return Math.abs(line.quantity * l.price * l.factor - l.amount) > tolerance(l.amount);
}

/** Che cosa della riga richiede attenzione, nell'ordine in cui lo si chiede. */
export function lineExceptions(line: SheetLine): LineException[] {
  const out: LineException[] = [];
  const at = (kind: ExceptionKind) => out.push({ position: line.position, kind, description: line.description });
  if (line.quantity === null || (line.doubt !== null && line.doubt !== 'unit')) at('quantity');
  else if ((line.unit === null && line.unitSaid) || suggestedPack(line.description, line.unit ?? line.unitSaid, line.quantity)) at('pack');
  if (line.lots && line.lots.length > 1) at('lots');
  if (line.expiryUnreadable) at('expiry');
  if (priceMismatch(line)) at('price');
  return out;
}

const KIND_WORDS: Record<ExceptionKind, (name: string, line: SheetLine) => string> = {
  pack: (name, l) => `confezione di ${name} (${l.quantity ?? ''} ${l.unitSaid ?? l.unit ?? ''}`.trimEnd() + ')',
  lots: (name, l) => `${l.lots?.length ?? 2} lotti di ${name}`,
  expiry: (name) => `scadenza di ${name}`,
  quantity: (name) => `quantità di ${name}`,
  price: (name) => `prezzo di ${name}`,
};

/**
 * Il messaggio subito dopo la lettura: «DDT 3304 · 15 righe lette. Da verificare: nuovo fornitore,
 * confezione di Uova fresche (1 CFZ) e scadenza di Panna fresca». Il dettaglio resta nella pratica.
 */
export function attentionLine(input: { number: string | null; lines: readonly SheetLine[]; supplierKnown: boolean; skip?: readonly ExceptionKind[] }): { head: string; items: string[] } {
  const items: string[] = [];
  if (!input.supplierKnown) items.push('nuovo fornitore');
  for (const line of input.lines) {
    for (const e of lineExceptions(line)) if (!input.skip?.includes(e.kind)) items.push(KIND_WORDS[e.kind](shortName(line.description), line));
  }
  const head = `DDT${input.number ? ` ${input.number}` : ''} · ${input.lines.length} ${input.lines.length === 1 ? 'riga letta' : 'righe lette'}.`;
  return { head, items };
}

export function joinItaliano(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} e ${items[items.length - 1]}`;
}

// ── Prezzi della riga, con la loro provenienza ───────────────────────────────
export interface PriceFacts {
  /** Prezzo stampato, per `priceUnit` (l'unità del documento), prima dello sconto. */
  listPrice: number | null;
  priceUnit: string | null;
  discount: string | null;
  /** Netto di riga = importo stampato. */
  lineNet: number | null;
  /** Netto per unità di magazzino: lineNet ÷ (quantità del documento × confezione). */
  normalized: number | null;
  normalizedUnit: UnitOfMeasure | null;
  status: 'document_only' | 'to_verify' | 'unknown';
}

/** Il formato scelto per la riga prevale su «pz». Un indizio nel nome non basta per convertire. */
export function documentQuantity(line: Pick<SheetLine, 'quantity' | 'unit' | 'unitSaid'> & { description?: string }, stockUnit: UnitOfMeasure, packSize: number | null): number | null {
  if (line.quantity === null) return null;
  if (packSize) return convertQty(line.quantity * packSize, 'pz', stockUnit);
  if (!line.unit || suggestedPack(line.description ?? '', line.unit, line.quantity)) return null;
  return convertQty(line.quantity, line.unit, stockUnit);
}

export function priceFacts(line: Pick<SheetLine, 'quantity' | 'unit' | 'unitSaid' | 'listed'> & { description?: string }, stockUnit: UnitOfMeasure | null, packSize: number | null): PriceFacts {
  const l = line.listed;
  const priceUnit = line.unitSaid ?? line.unit ?? null;
  if (!l || (l.price === null && l.amount === null)) {
    return { listPrice: null, priceUnit, discount: null, lineNet: null, normalized: null, normalizedUnit: null, status: 'unknown' };
  }
  const status = priceMismatch(line) ? 'to_verify' : l.amount === null ? 'unknown' : 'document_only';
  let normalized: number | null = null;
  if (status === 'document_only' && l.amount !== null && line.quantity !== null && stockUnit) {
    const inStock = documentQuantity(line, stockUnit, packSize);
    if (inStock !== null && inStock > 0) normalized = Math.round((l.amount / inStock) * 1e8) / 1e8;
  }
  return {
    listPrice: l.price, priceUnit, discount: l.discount, lineNet: l.amount,
    normalized, normalizedUnit: normalized !== null ? stockUnit : null, status,
  };
}

const euro = (n: number, digits = 2) => n.toLocaleString('it-IT', { minimumFractionDigits: digits, maximumFractionDigits: Math.max(digits, 4) });

/** «45,00 €/CFZ · sconto 10% · netto 40,50 € · 0,225 €/pz» */
export function priceText(facts: PriceFacts): string | null {
  if (facts.status === 'unknown' && facts.lineNet === null) return null;
  return [
    facts.listPrice !== null ? `${euro(facts.listPrice)} €/${facts.priceUnit ?? 'unità'}` : null,
    facts.discount ? `sconto ${facts.discount.replace(/^-/u, '')}${/%/u.test(facts.discount) ? '' : '%'}` : null,
    facts.lineNet !== null ? `netto ${euro(facts.lineNet)} €` : null,
    facts.normalized !== null ? `${euro(facts.normalized, facts.normalized < 1 ? 3 : 2)} €/${facts.normalizedUnit}` : null,
  ].filter(Boolean).join(' · ');
}

export const PRICE_STATUS_TEXT: Record<PriceFacts['status'], string> = {
  document_only: 'Prezzo del DDT. Per usarlo come prezzo provvisorio nelle ricette serve una conferma separata.',
  to_verify: 'da verificare: quantità, prezzo e sconto non danno l\'importo della riga',
  unknown: 'prezzo sconosciuto',
};

/** Totale merce: la somma dei netti di riga contro il totale merce stampato. null = non verificabile. */
export function goodsCheck(lines: readonly Pick<SheetLine, 'listed'>[], printedGoods: number | null): { sum: number; printed: number; ok: boolean } | null {
  const amounts = lines.map((l) => l.listed?.amount ?? null);
  if (printedGoods === null || amounts.some((a) => a === null)) return null;
  const sum = Math.round((amounts as number[]).reduce((a, b) => a + b, 0) * 100) / 100;
  return { sum, printed: printedGoods, ok: Math.abs(sum - printedGoods) <= 0.02 };
}

/**
 * 100 — Una riga del DDT con più lotti oltre il residuo dell'ordine: la quantità sull'ordine riempie i lotti
 * NELL'ORDINE DEL DDT, il resto di ogni lotto resta dello stesso lotto ma fuori ordine. È la stessa regola della RPC
 * `receive_delivery_note` (piano delle parti): anteprima, ricevuta e movimenti coincidono. Regola fissa: chi opera
 * non sceglie quale lotto va sull'ordine. Le parti tornano nell'ordine della RPC (lotto 1 sull'ordine, lotto 1 fuori,
 * lotto 2 sull'ordine, …), senza quelle a zero tranne la prima (la riga principale, che c'è sempre).
 */
export function splitLotsOnOrder<T extends { quantity: number }>(lots: readonly T[], onOrder: number): (T & { off: boolean })[] {
  const r4 = (n: number) => Math.round(n * 10_000) / 10_000;
  let left = r4(onOrder);
  const out: (T & { off: boolean })[] = [];
  lots.forEach((lot, i) => {
    const q = r4(lot.quantity);
    const on = r4(Math.min(q, Math.max(left, 0)));
    const off = r4(q - on);
    left = r4(left - on);
    if (i === 0 || on > 0) out.push({ ...lot, quantity: on, off: false });
    if (off > 0) out.push({ ...lot, quantity: off, off: true });
  });
  return out;
}
