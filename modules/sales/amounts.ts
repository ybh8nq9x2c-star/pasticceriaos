// Anche i mezzi centesimi (1,005 €) seguono l'arrotondamento decimale del database.
const asMoney = new Intl.NumberFormat('en-US', { useGrouping: false, maximumFractionDigits: 2 });

/** Il totale segue le righe arrotondate al centesimo. Un prezzo assente non è uno zero. */
export function lineCents(quantity: number, price: number): number {
  const cents = Math.round(Number(asMoney.format(price)) * 100);
  const milli = Math.round(quantity * 1000);
  return Math.round((milli * cents) / 1000);
}

export function saleAmount(lines: readonly { quantity: number; unitPrice?: number | null }[]): number | null {
  if (!lines.length) return null;
  let cents = 0;
  for (const line of lines) {
    if (line.unitPrice == null) return null;
    cents += lineCents(line.quantity, line.unitPrice);
  }
  return cents / 100;
}

export function piecePrice(price: number | null, portions: number, output: number | null, unit = 'pz'): number | null {
  // Il prezzo è per porzione. Con una resa diversa serve un prezzo esplicito al pezzo.
  if (unit !== 'pz' || price == null || price < 0 || (output != null && output !== portions)) return null;
  return Number(asMoney.format(price));
}

export function parsePieces(value: string): number | null {
  if (!value) return 0;
  return /^\d{1,6}$/.test(value) && Number(value) <= 100000 ? Number(value) : null;
}
