import type { Candidate, Quantity } from './contract';
import { fold } from './dates';

function words(value: string) {
  return fold(value).replace(/[^\p{L}\d]+/gu, ' ').trim();
}

function nameKey(value: string) {
  return words(value).split(' ').sort().join(' ');
}

export function containsWords(source: string, fragment: string) {
  return (' ' + words(source) + ' ').includes(' ' + words(fragment) + ' ');
}

function nearToken(a: string, b: string) {
  if (a === b) return true;
  if (Math.min(a.length, b.length) < 6 || Math.abs(a.length - b.length) > 1 || a[0] !== b[0]) return false;
  const longer = a.length >= b.length ? a : b;
  const shorter = a.length >= b.length ? b : a;
  const at = Array.from(longer).findIndex((letter, index) => letter !== shorter[index]);
  if (longer.length !== shorter.length) return longer.slice(0, at) + longer.slice(at + 1) === shorter;
  const tail = longer.slice(at + 1) === shorter.slice(at + 1);
  return tail || (longer[at] === shorter[at + 1] && longer[at + 1] === shorter[at] &&
    longer.slice(at + 2) === shorter.slice(at + 2));
}

export function resolveProduct(fragment: string, catalog: Candidate[]): Candidate | null {
  const key = nameKey(fragment);
  const exact = catalog.filter((candidate) => nameKey(candidate.name) === key);
  if (exact.length) return exact.length === 1 ? exact[0] : null;
  const tokens = key.split(' ');
  const near = catalog.filter((candidate) => {
    const target = nameKey(candidate.name).split(' ');
    return tokens.length === target.length && tokens.every((token, index) => nearToken(token, target[index]));
  });
  return near.length === 1 ? near[0] : null;
}

export function catalogHints(text: string, catalog: Candidate[]) {
  const tokens = words(text).split(' ');
  return catalog.filter(({ name }) => containsWords(text, name) ||
    words(name).split(' ').some((part) => part.length >= 5 && tokens.some((token) => nearToken(token, part))))
    .slice(0, 40).map(({ name }) => name);
}

const NUMBERS: Record<string, number> = {
  un: 1, uno: 1, una: 1, due: 2, tre: 3, quattro: 4, cinque: 5, sei: 6, sette: 7,
  otto: 8, nove: 9, dieci: 10, undici: 11, dodici: 12, tredici: 13, quattordici: 14,
  quindici: 15, sedici: 16, diciassette: 17, diciotto: 18, diciannove: 19, venti: 20,
};
const number = '(?:\\d{1,6}(?:[.,]\\d{1,6})?|' + Object.keys(NUMBERS).join('|') + ')';
const unit = '(kg|chilogramm[oi]|kilogramm[oi]|chil[oi]|kil[oi]|g|gramm[oi]|pezz[oi])';
const measure = new RegExp('(?<![\\p{L}\\d.,+−-])' + '(' + number + ')\\s*' + unit + '(?:\\s+e\\s+mezz[oa])?\\b', 'gu');
const serves = new RegExp('\\bper\\s+(' + number + ')\\s+(?:person[ae]|porzion[ei])\\b', 'gu');
const alternativeAmount = new RegExp('\\b' + number + '(?:\\s+(?:o|oppure)|\\s*[-–])\\s*$', 'u');

function numeric(value: string) {
  return NUMBERS[value] ?? Number(value.replace(',', '.'));
}

export function hasAlternativeItems(source: string, catalog: Candidate[]) {
  const known = catalog.filter((candidate) => containsWords(source, candidate.name));
  const distinct = known.filter((candidate) => !known.some((other) =>
    words(other.name) !== words(candidate.name) && containsWords(other.name, candidate.name)));
  if (new Set(distinct.map((candidate) => words(candidate.name))).size > 1) return true;

  // Also catch a second quantified product absent from the catalog.
  return new RegExp('(?:\\b(?:e|piu|oppure|anche)|[+])\\s+' + number +
    '\\s*[\\p{L}]', 'u').test(fold(source).replace(serves, ' '));
}

export function corroboratedQuantity(source: string, fragment: string, product: string): Quantity | null {
  const input = fold(source);
  const evidence = fold(fragment);
  const measures = [...input.matchAll(measure)];
  if (measures.length) {
    const [measurement] = measures;
    if (measures.length !== 1 || measurement[0] !== evidence) return null;
    const productWords = words(product);
    const prefix = input.slice(0, measurement.index);
    if (alternativeAmount.test(prefix) || /\b(?:circa|almeno|massimo|minimo|tra|fra|meno)\s*$/u.test(prefix)) return null;
    const before = words(prefix);
    const after = words(input.slice(measurement.index + measurement[0].length)).replace(/^(?:di|del|della|delle|dei) /u, '');
    if (!((' ' + before).endsWith(' ' + productWords) || (after + ' ').startsWith(productWords + ' '))) return null;
    const rawUnit = measurement[2];
    const unit = rawUnit.startsWith('pezz') ? 'pezzi' : rawUnit.startsWith('g') ? 'g' : 'kg';
    const amount = numeric(measurement[1]) + (/\bmezz[oa]$/u.test(evidence) ? 0.5 : 0);
    return amount > 0 && (unit !== 'pezzi' || Number.isInteger(amount)) ? { amount, unit } : null;
  }

  // An article attached to a named product explicitly requests one item.
  if (!/^(?:un|una|uno)$/u.test(evidence)) return null;
  const normalized = ' ' + words(input) + ' ';
  const mention = ' ' + evidence + ' ' + words(product) + ' ';
  const position = normalized.indexOf(mention);
  if (position < 0 || alternativeAmount.test(normalized.slice(0, position))) return null;
  return { amount: 1, unit: 'pezzi' };
}

export function readServings(text: string) {
  const matches = [...fold(text).matchAll(serves)];
  if (matches.length !== 1) return null;
  const amount = numeric(matches[0][1]);
  return Number.isInteger(amount) && amount > 0 ? amount : null;
}
