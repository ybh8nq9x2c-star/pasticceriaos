// =============================================================================
// modules/goods-receipts/receipt-errors.ts — logica PURA (UX-19/UX-20, U1.4).
// La RPC complete_purchase_receipt (061) alza P0212 con un messaggio tecnico
// prefissato dal nome della funzione SQL. Qui lo traduciamo nella frase da
// mestiere della tabella gergo dell'audit e ricaviamo QUALE riga correggere,
// così la UI può portare l'operatore sulla riga invece di un avviso generico.
// =============================================================================

const UNIT_SPOKEN: Record<string, string> = {
  g: 'grammi',
  kg: 'kg',
  ml: 'millilitri',
  l: 'litri',
  pz: 'pezzi',
  bustina: 'bustine',
  foglio: 'fogli',
};

function spoken(unit: string): string {
  return UNIT_SPOKEN[unit] ?? unit;
}

export interface UnitMismatch {
  /** Nome della riga così come arriva dal DDT (raw_product_name). */
  rawName: string;
  lineUnit: string;
  /** Unità del prodotto a magazzino (o della riga d'ordine). */
  targetUnit: string;
  /** 'product' = prodotto a magazzino; 'order' = riga dell'ordine. */
  against: 'product' | 'order';
}

const PRODUCT_RE = /unità (\S+) della riga "(.*)" incompatibile con il prodotto ".*" \(unità (\S+)\)/;
const ORDER_RE = /unità (\S+) della riga "(.*)" incompatibile con la riga d'ordine \(unità (\S+)\)/;

export function parseUnitMismatch(message: string): UnitMismatch | null {
  const p = PRODUCT_RE.exec(message);
  if (p) return { lineUnit: p[1], rawName: p[2], targetUnit: p[3], against: 'product' };
  const o = ORDER_RE.exec(message);
  if (o) return { lineUnit: o[1], rawName: o[2], targetUnit: o[3], against: 'order' };
  return null;
}

/** Frase utente per P0212, senza codici né prefissi di funzione. */
export function unitMismatchText(m: UnitMismatch): string {
  const where = m.against === 'product' ? 'il magazzino è in' : "l'ordine è in";
  return `${m.rawName}: il DDT è in ${spoken(m.lineUnit)} e ${where} ${spoken(m.targetUnit)}. ` +
    'Correggi l\'unità o scegli il prodotto.';
}

/** Toglie l'eventuale prefisso "nome_funzione: " da un messaggio della RPC. */
export function stripRpcPrefix(message: string): string {
  return message.replace(/^[a-z_]+:\s+/, '');
}
