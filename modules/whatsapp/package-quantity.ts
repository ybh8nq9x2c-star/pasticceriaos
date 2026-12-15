// Una proposta di conversione riguarda la quantità nella colonna del DDT.
// La descrizione può suggerire il formato di un collo, mai il numero di colli.
import { fold, numberWord, unitOf } from './language';

type PackageLine = { description: string; quantity: number | null; unit: string | null; unitSaid?: string | null };
type Unit = 'kg' | 'g' | 'l' | 'ml' | 'pz';
type PackageQuantity = { quantity: number; unit: Unit; perPack: number };
type Measure = { value: number; unit: Unit };
type Pack = 'brt' | 'crt' | 'cfz';

function packOf(label: string): Pack | null {
  if (/^(?:brt|barattol[oi])$/u.test(label)) return 'brt';
  if (/^(?:crt|ct|carton[ei])$/u.test(label)) return 'crt';
  if (/^(?:cfz|conf|confezion[ei]|scatol[ae])$/u.test(label)) return 'cfz';
  return null;
}

function packageOf(line: PackageLine) {
  const count = line.quantity;
  if (line.unit !== null || !count || !Number.isSafeInteger(count) || count < 1 || count > 1_000_000) return null;
  const pack = packOf(fold(line.unitSaid ?? '').replaceAll('.', ''));
  return pack ? { count, pack } : null;
}

function measure(amount: string, label: string): Measure | null {
  const unit = unitOf(label)?.unit;
  if (unit !== 'kg' && unit !== 'g' && unit !== 'l' && unit !== 'ml' && unit !== 'pz') return null;
  // «1.500» può significare un migliaio e mezzo oppure uno e mezzo su un documento estero.
  if (/^[1-9]\d{0,2}\.\d{3}$/u.test(amount)) return null;
  const value = /^mezz[oa]$/u.test(amount) ? 0.5 : numberWord(amount) ?? Number(amount.replace(',', '.'));
  return value > 0 && value <= 1_000_000 ? { value, unit } : null;
}

function quantityFor({ value, unit }: Measure, count: number, each: boolean): PackageQuantity | null {
  // Il registro conserva quattro decimali. Non si arrotonda un formato non ripetibile.
  const scaled = Math.round(value * 10_000);
  if (!each && scaled % count !== 0) return null;
  const perPack = (each ? scaled : scaled / count) / 10_000;
  const quantity = (each ? scaled * count : scaled) / 10_000;
  if (perPack <= 0 || perPack > 100_000 || quantity >= 1_000_000 || (unit === 'pz' && !Number.isInteger(perPack))) return null;
  return { quantity, unit, perPack };
}

// L'ordine delle due alternative conserva «G 25 KG 6» come due misure distinte.
const SIZE = /(?<![\p{L}\d.,])(?:(kg|gr?|ml|lt?|pz)\.?\s*(\d+(?:[.,]\d{1,4})?)|(\d+(?:[.,]\d{1,4})?)\s*(kg|gr?|ml|lt?|pz))(?![\p{L}\d]|[.,]\d|\s*%)/gu;

/** Unità da proporre alla persona prima di salvare la conversione. */
export function inferPackage(line: PackageLine): PackageQuantity | null {
  const pack = packageOf(line);
  if (!pack) return null;
  const description = fold(line.description).replace(/\bpz\.?\s*(\d+)dl\b/gu, 'pz $1');
  if (/[?+×=]|\b(?:oppure|circa|netto e lordo|lordo)\b|(?:^|\s)[−-]\s*\d/u.test(description)) return null;
  const sizes: Measure[] = [];
  const rest = description.replace(SIZE, (_, a, b, c, d) => {
    const size = measure(b ?? c, a ?? d);
    if (!size) return '?';
    sizes.push(size);
    return ' ';
  });
  // Un'altra cifra senza un ruolo certo può indicare un lotto, un secondo formato o un moltiplicatore.
  if (/[?\d]/u.test(rest.replace(/\b\d+(?:[.,]\d+)?\s*%/gu, '')) || sizes.length < 1 || sizes.length > 2) return null;
  const [first, second] = sizes;
  if (second) {
    // Grammatica dei prodotti a pezzi: GR.70 PZ100 oppure G 25 KG 6.
    // I grammi descrivono il singolo pezzo e non vanno moltiplicati per i cartoni.
    if (first.unit !== 'g' || !['kg', 'pz'].includes(second.unit) || /\b(?:o|a)\b|[/−-]/u.test(rest)) return null;
    if (second.unit === 'kg' && second.value * 1000 <= first.value) return null;
    return quantityFor(second, pack.count, true);
  }
  // Nei prodotti da forno i soli grammi possono indicare la pezzatura interna.
  if (first.unit === 'g' && !/\b(?:barattol[oi]|confezion[ei]|scatol[ae]|sacc[oi]|bust[ae]|vasett[oi]|peso netto)\b/u.test(description)) return null;
  return quantityFor(first, pack.count, true);
}

function samePack(label: string, pack: Pack): boolean {
  return /^(?:scatol[ae]|confezion[ei])$/u.test(label) || packOf(label) === pack;
}

/** Una misura sola è il totale. «Da», «ogni» e l'equivalenza con un solo collo indicano il formato. */
export function parsePackageAnswer(text: string, line: PackageLine, index: number): PackageQuantity | null {
  const pack = packageOf(line);
  if (!pack || !Number.isSafeInteger(index) || index < 0 || text.length > 300) return null;
  let answer = fold(text).replace(/[.!]$/u, '').trim();
  const row = /^(?:(?:per )?(?:la )?riga\s*(?:n\.?\s*)?|r\.?\s*|#)(\d{1,3})(?:\s*[:,]\s*|\s+)/u.exec(answer);
  if (row) {
    if (Number(row[1]) !== index + 1) return null;
    answer = answer.slice(row[0].length);
  }
  const ending = / (in totale|totali?|complessivi|ciascun[oa]|l['’]un[ao]|per ([a-z]+))$/u.exec(answer);
  if (ending?.[2] && !samePack(ending[2], pack.pack)) return null;
  if (ending) answer = answer.slice(0, ending.index);
  const eachEnd = ending ? !/^(?:in totale|totali?|complessivi)$/u.test(ending[1]) : null;
  const result = /(?:^|(?<=[\s=:]))(?:(\d+(?:[.,]\d{1,4})?)\s*|([a-z]+)\s+)([a-z]+)( e mezz[oa])?$/u.exec(answer);
  if (!result) return null;
  const amount = measure(result[1] ?? result[2], result[3]);
  if (!amount) return null;
  if (result[4]) {
    if (!Number.isInteger(amount.value)) return null;
    amount.value += 0.5;
  }
  const prefix = answer.slice(0, result.index).trim();
  const resolve = (each: boolean) => eachEnd !== null && each !== eachEnd ? null : quantityFor(amount, pack.count, each);
  if (!prefix) return resolve(eachEnd ?? false);
  if (/^(?:(?:il )?(?:peso )?(?:in )?totale(?: e| sono)?|sono|e|sono arrivat[ei]|ho ricevuto)\s*[:=]?$/u.test(prefix)) return resolve(false);
  if (/^(?:da|e da|sono da|quell[oa] che non riuscivi a leggere,? e da)$/u.test(prefix)) return resolve(true);

  const relation = /^(?:(\d+)\s*|([a-z]+) )?([a-z]+)\.?\s*(=|:|da|e da|sono da|pesa|pesano|contiene|contengono|equivale a|equivalgono a|e|sono)$/u.exec(prefix);
  if (!relation || !samePack(relation[3], pack.pack)) return null;
  const [, digits, word, , verb] = relation;
  const count = digits ? Number(digits) : !word || /^(?:ogni|ciascun[oa]?|il|la)$/u.test(word) ? 1 : numberWord(word);
  if (count !== 1 && count !== pack.count) return null;
  return resolve(count === 1 || verb.endsWith('da'));
}
