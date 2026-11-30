import type { PickupSlot } from './contract';

const WEEKDAYS = ['domenica', 'lunedi', 'martedi', 'mercoledi', 'giovedi', 'venerdi', 'sabato'];
const MONTHS = [
  'gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno',
  'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre',
];
const weekday = WEEKDAYS.join('|');
const month = MONTHS.join('|');
const datePattern = new RegExp(
  `\\b(?:\\d{4}-\\d{2}-\\d{2}|\\d{1,2}/\\d{1,2}(?:/\\d{4})?|(?:(?:${weekday})\\s+)?\\d{1,2}\\s+(?:${month})(?:\\s+\\d{4})?|dopodomani|domani|oggi|(?:${weekday})(?:\\s+prossim[oa])?)\\b`,
  'gu',
);

export function fold(value: string) {
  return value.normalize('NFKD').replace(/\p{M}/gu, '').toLocaleLowerCase('it-IT').replace(/\s+/gu, ' ').trim();
}

function localDay(iso: string) {
  // Arithmetic on calendar days, with UTC as a neutral representation.
  return new Date(`${iso}T12:00:00Z`);
}

function isoDay(day: Date) {
  return day.toISOString().slice(0, 10);
}

function absoluteParts(year: number, month: number, day: number) {
  const iso = [year.toString().padStart(4, '0'), month.toString().padStart(2, '0'), day.toString().padStart(2, '0')].join('-');
  const value = localDay(iso);
  return Number.isFinite(value.getTime()) && isoDay(value) === iso ? value : null;
}

function resolveDate(phrase: string, today: string): string | null {
  const reference = localDay(today);
  const iso = phrase.match(/^(\d{4})-(\d{2})-(\d{2})$/u);
  const numeric = phrase.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?$/u);
  const written = phrase.match(new RegExp(`^(?:(${weekday}) )?(\\d{1,2}) (${month})(?: (\\d{4}))?$`, 'u'));
  if (iso || numeric || written) {
    const day = Number(iso?.[3] ?? numeric?.[1] ?? written?.[2]);
    const monthIndex = written ? MONTHS.indexOf(written[3]) + 1 : Number((iso ?? numeric)?.[2]);
    const givenYear = iso?.[1] ?? numeric?.[3] ?? written?.[4];
    const year = givenYear ? Number(givenYear) : reference.getUTCFullYear();
    let value = absoluteParts(year, monthIndex, day);
    if (!givenYear && value && value < reference) value = absoluteParts(year + 1, monthIndex, day);
    if (!value || value < reference) return null;
    if (written?.[1] && WEEKDAYS[value.getUTCDay()] !== written[1]) return null;
    return isoDay(value);
  }

  const relative = ['oggi', 'domani', 'dopodomani'].indexOf(phrase);
  const namedDay = WEEKDAYS.indexOf(phrase.split(' ')[0]);
  if (relative < 0 && namedDay < 0) return null;
  const delta = relative >= 0 ? relative : ((namedDay - reference.getUTCDay() + 7) % 7 || 7);
  reference.setUTCDate(reference.getUTCDate() + delta);
  return isoDay(reference);
}

export function corroboratedDate(text: string, evidence: string, today: string) {
  const source = fold(text);
  const mentions = Array.from(source.matchAll(datePattern), (match) => match[0]);
  if (mentions.length !== 1 || mentions[0] !== fold(evidence)) return null;
  // A bare alternative day can be present without a second full date.
  const rest = source.replace(mentions[0], 'DATA');
  if (/\b\d{1,2}\s*(?:\s(?:o|oppure|al)\s+|[-–])(?:il\s+)?DATA\b|\bDATA\s+(?:o|oppure|al)\s+(?:il\s+)?\d{1,2}\b/u.test(rest)) return null;
  return resolveDate(mentions[0], today);
}

export function findSlots(text: string): { evidence: string; value: PickupSlot | null }[] {
  const source = fold(text);
  return Array.from(source.matchAll(/\b(?:(?:alle|dalle|ore|all['’])\s*(\d{1,2})(?:(?:[:.]|\s+e\s+)(\d{2}|mezza))?|(\d{1,2}):(\d{2})|(mattina|pomeriggio|sera))\b/gu), (match) => {
    if (match[5]) return { evidence: match[0], value: { time: null, preference: match[5] as PickupSlot['preference'] } };
    const hour = Number(match[1] ?? match[3]);
    const minute = match[2] === 'mezza' ? 30 : Number(match[2] ?? match[4] ?? 0);
    const time = hour < 24 && minute < 60 ? `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}` : null;
    const tail = source.slice(match.index + match[0].length);
    const alternative = /^\s*(?:o|oppure|fino alle)\s+\d/u.test(tail) || /^\s*[-–]\s*\d/u.test(tail);
    return { evidence: match[0], value: time && !alternative ? { time, preference: null } : null };
  });
}
