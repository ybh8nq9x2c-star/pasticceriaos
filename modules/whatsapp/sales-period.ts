// =============================================================================
// modules/whatsapp/sales-period.ts — dal modo in cui si dice un periodo
// («ieri», «questa settimana», «gli ultimi 7 giorni») alle sue due date.
// Modulo PURO e testato. Lavora sul testo già normalizzato (`fold`).
// Nessun periodo detto = oggi, e l'etichetta lo dichiara.
// =============================================================================
import { addDays } from '@/modules/sales/coverage';

export interface SalesPeriod { from: string; to: string; label: string }

const weekday = (day: string) => (new Date(`${day}T12:00:00Z`).getUTCDay() + 6) % 7; // lunedì = 0
const MONTHS = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'];
const lastOfMonth = (year: number, month: number) => new Date(Date.UTC(year, month + 1, 0, 12)).toISOString().slice(0, 10);
const pad = (n: number) => String(n).padStart(2, '0');

export function salesPeriod(t: string, today: string): SalesPeriod {
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7)) - 1;

  const lastN = /\bultim[ie] (\d{1,3}) giorn[io]\b/u.exec(t);
  if (lastN) {
    const n = Math.min(Math.max(Number(lastN[1]), 1), 366);
    return { from: addDays(today, -(n - 1)), to: today, label: `ultimi ${n} giorni` };
  }
  if (/\b(?:l )?altro ?ieri\b|\bieri l altro\b/u.test(t)) return { from: addDays(today, -2), to: addDays(today, -2), label: 'l\'altro ieri' };
  if (/\bieri\b/u.test(t)) return { from: addDays(today, -1), to: addDays(today, -1), label: 'ieri' };
  if (/\b(?:settimana scorsa|scorsa settimana|settimana passata)\b/u.test(t)) {
    const monday = addDays(today, -weekday(today) - 7);
    return { from: monday, to: addDays(monday, 6), label: 'la settimana scorsa' };
  }
  if (/\b(?:questa settimana|in settimana|della settimana|settimana)\b/u.test(t)) {
    return { from: addDays(today, -weekday(today)), to: today, label: 'questa settimana (da lunedì a oggi)' };
  }
  if (/\b(?:mese scorso|scorso mese|mese passato)\b/u.test(t)) {
    const m = month === 0 ? 11 : month - 1;
    const y = month === 0 ? year - 1 : year;
    return { from: `${y}-${pad(m + 1)}-01`, to: lastOfMonth(y, m), label: `${MONTHS[m]} ${y}` };
  }
  if (/\b(?:questo mese|del mese|nel mese|mese)\b/u.test(t)) return { from: `${year}-${pad(month + 1)}-01`, to: today, label: 'questo mese (fino a oggi)' };
  const named = MONTHS.findIndex((m) => new RegExp(`\\b(?:a|di|in|nel mese di) ${m}\\b`, 'u').test(t));
  if (named >= 0) {
    // Il mese nominato più recente che non sia nel futuro.
    const y = named > month ? year - 1 : year;
    const to = y === year && named === month ? today : lastOfMonth(y, named);
    return { from: `${y}-${pad(named + 1)}-01`, to, label: `${MONTHS[named]} ${y}` };
  }
  return { from: today, to: today, label: 'oggi' };
}

/**
 * 108 — Il mese di cui si chiede l'IVA, come primo giorno (YYYY-MM-01): «di novembre», «novembre 2025»,
 * «il mese scorso», «questo mese»; senza periodo, il mese in corso.
 */
export function vatMonth(t: string, today: string): string {
  const withYear = new RegExp(`\\b(${MONTHS.join('|')}) (?:del )?(20\\d{2})\\b`, 'u').exec(t);
  if (withYear) return `${withYear[2]}-${pad(MONTHS.indexOf(withYear[1]) + 1)}-01`;
  const bare = MONTHS.findIndex((m) => new RegExp(`\\b${m}\\b`, 'u').test(t));
  if (bare >= 0) {
    const year = Number(today.slice(0, 4));
    return `${bare > Number(today.slice(5, 7)) - 1 ? year - 1 : year}-${pad(bare + 1)}-01`;
  }
  return `${salesPeriod(t, today).to.slice(0, 7)}-01`;
}
