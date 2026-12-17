import { dmy, joinItaliano, type goodsCheck } from '@/modules/goods-receipts/ddt-practice';
import type { PracticeDocumentView } from '@/modules/documents/practice';
import type { DdtCard } from '../contract';

type Preview = {
  number: string | null;
  supplier: string;
  date: string | null;
  delivery: string | null;
  orderDate: string | null;
  amounts?: PracticeDocumentView['amounts'];
  goods: ReturnType<typeof goodsCheck>;
  initial: boolean;
  loading: number;
  zero: number;
  creating: number;
  moves: number;
  open: number;
  partial: boolean;
  stays: boolean;
  foreign: number;
  repeat?: string;
  expired: string[];
  differences: string[];
  checkPrices: number[];
  items: string[];
  prices: string[];
};

const euro = (amount: number) => `${amount.toFixed(2).replace('.', ',')} €`;
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function highlights(lines: string[]) {
  if (lines.length <= 3) return lines;
  return [...lines.slice(0, 3), lines.length === 4 ? 'Un’altra voce in «Vedi prodotti».' : `Altre ${lines.length - 3} voci in «Vedi prodotti».`];
}

/** Riepilogo del carico proposto. I conteggi distinguono le righe del DDT dai movimenti dei singoli lotti. */
export function ddtPreview(p: Preview): DdtCard {
  const a = p.amounts;
  const amounts = a ? [
    a.goods != null && `Merce ${euro(a.goods)}`,
    a.transport != null && `Trasporto ${euro(a.transport)}`,
    a.vat != null && `IVA ${euro(a.vat)}`,
    a.other != null && `Altro ${euro(a.other)}`,
    a.total != null && `Totale ${euro(a.total)}`,
  ].filter(Boolean).join(' · ') : '';
  const dates = [
    p.date && `Documento del ${dmy(p.date)}`,
    p.delivery && `Consegna ${dmy(p.delivery)}`,
    p.orderDate && `Ordine del ${dmy(p.orderDate)}`,
  ].filter(Boolean).join(' · ');
  const total = [a?.total != null && `Totale DDT ${euro(a.total)}`, !p.orderDate && 'Senza ordine'].filter(Boolean).join(' · ');
  const warnings: string[] = [];
  if (p.repeat) warnings.push(p.repeat);
  if (p.expired.length) {
    warnings.push(...highlights(p.expired), p.expired.length === 1
      ? 'Il lotto entra in magazzino, ma la produzione lo esclude.'
      : 'I lotti scaduti entrano in magazzino, ma la produzione li esclude.');
  }
  if (p.partial) warnings.push('La foto è tagliata. Potrebbero mancare righe.');
  if (p.open) warnings.push(`Escludo dal carico ${count(p.open, 'riga da completare', 'righe da completare')}.`);
  if (p.foreign) warnings.push(p.foreign === 1 ? 'Resta in bozza 1 riga di un altro DDT.' : `Restano in bozza ${p.foreign} righe di altri DDT.`);
  warnings.push(...highlights(p.differences));
  if (p.goods && !p.goods.ok) warnings.push(`La somma delle righe è ${euro(p.goods.sum)}. Il DDT indica ${euro(p.goods.printed)} per la merce.`);
  if (p.checkPrices.length > 0) warnings.push(p.checkPrices.length > 5
    ? `Controlla i prezzi di ${p.checkPrices.length} righe in «Vedi prezzi».`
    : `Controlla ${p.checkPrices.length === 1 ? 'il prezzo della riga' : 'i prezzi delle righe'} ${joinItaliano(p.checkPrices.map(String))}.`);

  const effects = [
    p.loading ? `Carico ${count(p.loading, 'riga', 'righe')}${p.moves !== p.loading ? ` (${p.moves} movimenti)` : ''}` : 'Non registro movimenti',
    p.creating && `creo ${count(p.creating, 'prodotto nuovo', 'prodotti nuovi')} senza prezzo`,
  ].filter(Boolean).join(' e ');
  const overview = [
    `*DDT${p.number ? ' ' + p.number : ''} · ${p.supplier}*`,
    ...(dates ? [dates] : []),
    ...(total ? [total] : []),
    ...(warnings.length ? ['', '*⚠️ Da controllare*', ...warnings] : []),
    '',
    p.initial ? '*Se confermi le giacenze iniziali*' : '*Se confermi*',
    ...(p.initial ? ['Registro solo le quantità rimaste oggi.'] : []),
    effects + '.',
    ...(p.zero ? [`${count(p.zero, 'riga a zero si chiude', 'righe a zero si chiudono')} senza movimenti.`] : []),
    p.prices.length ? 'Salvo i prezzi solo sul DDT.' : 'Nessun prezzo indicato per queste righe.',
    p.stays ? 'La pratica resta aperta.' : 'La pratica si chiude.',
  ];
  return { overview, items: p.items, prices: [...p.prices, ...(amounts ? [amounts] : [])] };
}
