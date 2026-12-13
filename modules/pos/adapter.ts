// =============================================================================
// modules/pos/adapter.ts
// SEAM provider POS. Ogni provider (MiPOS, …) normalizza il suo webhook in una
// `IncomingSale` provider-agnostica; il servizio di ingest lavora SOLO su questa.
// La firma si verifica sul CORPO GREZZO (il body si legge una sola volta nel
// route handler), prima di qualunque scrittura DB.
// =============================================================================

import { romeLocalInstant } from '@/lib/business-calendar';

export function posSaleInstant(stamp: string | null): string | null {
  if (!stamp) return null;
  const m = /^(\d{4}-\d\d-\d\d)[T ]([01]\d|2[0-3]):([0-5]\d)(:[0-5]\d(?:\.\d{1,6})?)?([Zz]|[+-](?:0\d|1[0-4]):?[0-5]\d)?$/.exec(stamp);
  if (!m || m[1].startsWith('0000-')) return null;
  const wall = stamp.replace(' ', 'T').replace(/(\.\d{3})\d+/, '$1');
  const date = new Date(m[1] + 'T00:00:00Z');
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== m[1]) return null;
  if (!m[5]) return romeLocalInstant(wall);
  const instant = Date.parse(wall);
  return Number.isFinite(instant) ? new Date(instant).toISOString() : null;
}

export interface SaleLine {
  pos_item_id: string; // SKU/PLU dal POS
  pos_item_name: string;
  /** Unità vendute (le porzioni si derivano da portions_per_unit). null = la cassa non l'ha comunicata: MAI zero presunto. */
  quantity: number | null;
  /** null = prezzo di riga non comunicato. */
  unit_price_cents: number | null;
  /** 107 — aliquota IVA della riga in percento, se la cassa la comunica; assente/null = non comunicata (mai presunta). */
  vat_rate?: number | null;
}

export interface IncomingSale {
  external_receipt_id: string;
  provider: string;
  store_id?: string | null;
  merchant_code?: string | null;
  /** Momento della vendita dichiarato dalla cassa (ISO). null = assente: MAI «adesso». */
  sold_at: string | null;
  lines: SaleLine[];
  /** null = totale non comunicato: la vendita resta con importo mancante, non a zero. */
  total_cents: number | null;
  /** Evento di annullo/reso → storno della vendita corrispondente. */
  is_reversal: boolean;
  /** Solo un annullamento integrale esplicito può stornare l’intera vendita. */
  reversal_scope?: 'full' | 'review';
}

/** Chiusura giornaliera dichiarata dalla cassa: il riferimento esterno per trovare gli scontrini mai ricevuti. */
export interface PosDayClosure {
  provider: string;
  store_id: string | null;
  /** Giorno operativo della cassa (YYYY-MM-DD). */
  business_day: string;
  receipts_count: number;
  total_cents: number | null;
  first_receipt: string | null;
  last_receipt: string | null;
}

/**
 * Cosa manca a uno scontrino per diventare una vendita. Vuoto = registrabile.
 * Un campo mancante ferma la registrazione (evento visibile, recuperabile dalla cassa):
 * non viene sostituito con zero o con la data di ricezione.
 */
export function incomingSaleGaps(incoming: IncomingSale): string[] {
  const gaps: string[] = [];
  if (incoming.is_reversal) return gaps; // lo storno si aggancia alla vendita per identità, non per contenuto
  if (!posSaleInstant(incoming.sold_at)) gaps.push('data e ora di vendita');
  if (incoming.lines.length === 0) gaps.push('righe degli articoli');
  if (incoming.lines.some((l) => !l.pos_item_id)) gaps.push('codice di un articolo');
  if (incoming.lines.some((l) => l.quantity === null || !(l.quantity > 0))) gaps.push('quantità di una riga');
  return gaps;
}

export interface PosAdapter {
  readonly provider: string;
  /**
   * HMAC sul corpo grezzo + header firma, con la chiave della CONFIG risolta
   * (062: segreto per config, vedi modules/pos/secret.ts). Niente firma valida →
   * niente scrittura.
   */
  verifySignature(rawBody: string, signatureHeader: string | null, secret: string): boolean;
  /**
   * Legge SOLO i campi di instradamento (store/merchant) da un payload non ancora
   * verificato, per scegliere la chiave. Nessun effetto: i dati veri si leggono
   * con parsePayload DOPO la verifica della firma.
   */
  peekRouting(body: unknown): { storeId: string | null; merchantCode: string | null };
  /** Mappa il payload (JSON già parsato) in IncomingSale. Lancia su payload non valido. */
  parsePayload(body: unknown): IncomingSale;
  /** Se il payload è una chiusura giornaliera la restituisce, altrimenti null. Lancia se è una chiusura malformata. */
  parseDayClosure(body: unknown): PosDayClosure | null;
}

import { miposAdapter } from './adapters/mipos';

const ADAPTERS: Record<string, PosAdapter> = {
  [miposAdapter.provider]: miposAdapter,
};

/** Adapter per il provider di rotta (`/api/webhooks/[provider]`), o null se ignoto. */
export function getPosAdapter(provider: string): PosAdapter | null {
  return ADAPTERS[provider.toLowerCase()] ?? null;
}

/** `source` su sales/product_mappings per un provider POS (es. 'pos:mipos'). */
export function posSource(provider: string): string {
  return `pos:${provider.toLowerCase()}`;
}
