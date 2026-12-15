import type { RecordedLine } from '@/modules/documents/reading-detail';
import type { UnitOfMeasure } from '@/lib/database.types';
import { formatQuantityFull } from '@/lib/units';
import { fold, numberWord, unitOf } from './language';
import { inferPackage, parsePackageAnswer } from './package-quantity';

export type Line = {
  code?: string | null; description: string; quantity: number | null; unit: UnitOfMeasure | null;
  unitSaid?: string | null; conversion?: RecordedLine['conversion']; corrected?: boolean;
  doubt?: string | null; check?: unknown; uncertain?: boolean; cells?: RecordedLine['cells'];
};
export const rowLabel = (l: Pick<Line, 'description' | 'code'>) =>
  l.code && l.code !== l.description ? l.description + ' · ' + l.code : l.description;
export const isPackage = (l: Line) => !l.unit && !!l.quantity && !!l.unitSaid &&
  /^(?:brt|crt|cfz|ct|conf|barattol[oi]|carton[ei]|confezion[ei]|scatol[ae])$/iu.test(l.unitSaid.replaceAll('.', ''));
const short = (s: string, n: number) => s.length <= n ? s : s.slice(0, n - 1) + '…';
export function displayRow(line: Line, index: number, full = false) {
  const conversion = line.conversion;
  const count = conversion ? formatQuantityFull(conversion.count) + ' ' + line.unitSaid + ' → ' : '';
  const label = full ? rowLabel(line) : short(line.description, 45) + (line.code ? ' · ' + short(line.code, 15) : '');
  return (index + 1) + '. ' + label + ' · ' + count + (line.quantity ? formatQuantityFull(line.quantity) : '?') + ' ' + (line.unit ?? line.unitSaid ?? '');
}
function converted<T extends Line>(l: T, q: NonNullable<ReturnType<typeof inferPackage>>, via: 'operator' | 'description' | 'history', remember: boolean): T {
  const next = { ...l, unit: q.unit, quantity: q.quantity, corrected: true,
    conversion: { count: l.conversion?.count ?? l.quantity!, perPack: q.perPack, via, remember: !!l.code && !l.uncertain && remember } };
  delete next.doubt;
  delete next.check;
  return next;
}

export function proposePackages<T extends Line>(lines: T[], history: RecordedLine[]) {
  const suggested: { index: number; line: T }[] = [];
  for (const [index, l] of lines.entries()) {
    if (!isPackage(l) || l.uncertain || l.check || (l.doubt && l.doubt !== 'unit')) continue;
    const previous = l.code ? history.filter(h => h.code === l.code) : [];
    const old = previous.length === 1 ? previous[0] : null;
    const read = inferPackage(l);
    const size = old?.conversion?.perPack;
    // Un cambio di formato invalida la memoria anche se il codice è lo stesso.
    if (old && old.conversion?.remember && size && l.quantity && Number.isSafeInteger(l.quantity)
      && !old.uncertain && fold(old.description) === fold(l.description)
      && fold(old.unitSaid ?? '') === fold(l.unitSaid ?? '') && /^(kg|g|l|ml|pz)$/u.test(old.unit)
      && (!read || (read.unit === old.unit && read.perPack === size))
      && Math.abs(old.conversion.count * size - old.quantity) < 1e-8 && size * l.quantity < 1_000_000) {
      suggested.push({ index, line: converted(l, { quantity: Math.round(size * l.quantity * 10000) / 10000,
        unit: old.unit as NonNullable<typeof read>['unit'], perPack: size }, 'history', false) });
    } else if (read) suggested.push({ index, line: converted(l, read, 'description', false) });
    if (suggested.length === 6) break;
  }
  return suggested;
}

export function packageAnswer<T extends Line>(l: T, index: number, answer: string, remember: boolean): T | null {
  const original = l.conversion ? { ...l, unit: null, quantity: l.conversion.count } : l;
  const q = parsePackageAnswer(answer, original, index);
  return q ? converted(l, q, 'operator', remember) : null;
}

// Non prendere mai il primo numero arbitrario dal messaggio: può essere il
// codice prodotto, un'altra riga, un'alternativa o una quantità negata.
export function documentAnswer<T extends Line>(line: T, index: number, reply: string, remember: boolean): T | null {
  if (line.conversion || isPackage(line)) return packageAnswer(line, index, reply, remember);
  const match = /^(?:(?:per )?(?:la )?riga\s*(\d{1,3})(?:\s*[:,]\s*|\s+))?(?:sono |in totale |totale )?(\d+(?:[.,]\d{1,4})?|[a-z]+)\s*([a-z]+)?[.!]?$/u.exec(fold(reply.trim()));
  if (!match || (match[1] && Number(match[1]) !== index + 1) || /^[1-9]\d{0,2}\.\d{3}$/u.test(match[2])) return null;
  const amount = numberWord(match[2]) ?? Number(match[2].replace(',', '.'));
  const unit = match[3] ? unitOf(match[3])?.unit : line.unit;
  if (!unit || !(amount > 0) || amount >= 1_000_000) return null;
  const result = { ...line, quantity: amount, unit, corrected: true };
  delete result.doubt;
  delete result.check;
  return result;
}

// Quando il campo è aperto un riferimento alla riga non è una nuova richiesta di magazzino.
export function clarificationOnly(text: string, line: Line) {
  const s = fold(text);
  return /^(?:non\b|forse\b|(?:\d+[\d.,]*\s*[a-z]+ )?(?:o|oppure)\b)/u.test(s)
    || /^(?:(?:per )?(?:la )?riga\s*\d+|parlo (?:di|de)|mi riferisco|intendevo|quell[oa] che|[0-9.,]+\s*(?:brt|crt|cfz|scatol|confezion|barattol|carton)|(?:ogni|ciascun[oa]) |in totale|non (?:salvare|registrare|caricare|archiviare))/u.test(s)
    || (line.code && s === fold(line.code)) || /^[\d.,+\-− ]+\s*(?:kg|g|l|ml|pz)?$/u.test(s);
}

export function documentPage(lines: Line[], page: number) {
  const start = page * 6;
  return lines.slice(start, start + 6).map((l, i) => {
    const cells = l.cells;
    const extra = [cells?.packages && 'Colli ' + cells.packages, cells?.expiry && 'Scad. ' + cells.expiry,
      cells?.price && 'Prezzo ' + cells.price, cells?.discount && 'Sconto ' + cells.discount,
      cells?.amount && 'Importo ' + cells.amount, cells?.vat && 'IVA/codice ' + cells.vat]
      .filter(Boolean).map(x => short(x!, 22));
    return displayRow(l, start + i, true) + (extra.length ? '\n' + extra.join(' · ') : '');
  });
}
