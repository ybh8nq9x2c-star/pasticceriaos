// =============================================================================
// modules/sales/period.ts — il periodo scelto in Analytics, dai parametri
// dell'indirizzo. Modulo PURO e testato. Giorni di calendario Europe/Rome.
//   ?periodo=7g | 30g | mese | mese-scorso      (predefinito: 30g)
//   ?dal=YYYY-MM-DD&al=YYYY-MM-DD               (periodo scelto a mano)
//   ?giorno=YYYY-MM-DD                          (dettaglio di un giorno)
// Un parametro non valido non rompe la pagina: si torna al predefinito.
// =============================================================================
import { addDays, daysBetween } from './coverage';

export type PeriodKey = '7g' | '30g' | 'mese' | 'mese-scorso' | 'personalizzato';
export interface AnalyticsPeriod { key: PeriodKey; from: string; to: string; label: string }

export const PERIOD_CHOICES: { key: Exclude<PeriodKey, 'personalizzato'>; label: string }[] = [
  { key: '7g', label: '7 giorni' },
  { key: '30g', label: '30 giorni' },
  { key: 'mese', label: 'Questo mese' },
  { key: 'mese-scorso', label: 'Mese scorso' },
];

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const isDay = (v: unknown): v is string => typeof v === 'string' && ISO_DAY.test(v) && !Number.isNaN(Date.parse(`${v}T12:00:00Z`))
  && new Date(`${v}T12:00:00Z`).toISOString().slice(0, 10) === v;

export function romeToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

export function resolvePeriod(params: { periodo?: string; dal?: string; al?: string }, today: string): AnalyticsPeriod {
  if (isDay(params.dal) && isDay(params.al) && params.dal <= params.al && params.al <= today && daysBetween(params.dal, params.al) <= 366) {
    return { key: 'personalizzato', from: params.dal, to: params.al, label: 'Periodo scelto' };
  }
  const monthStart = `${today.slice(0, 7)}-01`;
  switch (params.periodo) {
    case '7g': return { key: '7g', from: addDays(today, -6), to: today, label: 'Ultimi 7 giorni' };
    case 'mese': return { key: 'mese', from: monthStart, to: today, label: 'Questo mese' };
    case 'mese-scorso': {
      const last = addDays(monthStart, -1);
      return { key: 'mese-scorso', from: `${last.slice(0, 7)}-01`, to: last, label: 'Mese scorso' };
    }
    default: return { key: '30g', from: addDays(today, -29), to: today, label: 'Ultimi 30 giorni' };
  }
}

/** Il giorno aperto nel dettaglio: valido solo se sta dentro il periodo mostrato. */
export function resolveDay(giorno: string | undefined, period: AnalyticsPeriod): string | null {
  return isDay(giorno) && giorno >= period.from && giorno <= period.to ? giorno : null;
}

/** Parametri dell'indirizzo per un periodo (e, se serve, un giorno e una pagina di scontrini). */
export function periodQuery(period: AnalyticsPeriod, extra: { giorno?: string; pagina?: number } = {}): string {
  const q = new URLSearchParams();
  if (period.key === 'personalizzato') { q.set('dal', period.from); q.set('al', period.to); }
  else if (period.key !== '30g') q.set('periodo', period.key);
  if (extra.giorno) q.set('giorno', extra.giorno);
  if (extra.pagina && extra.pagina > 1) q.set('pagina', String(extra.pagina));
  const s = q.toString();
  return s ? `?${s}` : '';
}

/**
 * Dove porta un vecchio indirizzo di /sales: la stessa lettura in Analytics, con
 * giorno e periodo conservati quando c'erano. Mai un indirizzo esterno.
 */
export function legacySalesHref(params: Record<string, string | string[] | undefined>, today: string): string {
  const one = (k: string) => { const v = params[k]; return typeof v === 'string' ? v : undefined; };
  const period = resolvePeriod({ periodo: one('periodo'), dal: one('dal'), al: one('al') }, today);
  const day = one('giorno') ?? one('data') ?? one('day');
  if (isDay(day) && day <= today) {
    const around = day >= period.from && day <= period.to ? period : { key: 'personalizzato' as const, from: day, to: day, label: 'Periodo scelto' };
    return `/analytics${periodQuery(around, { giorno: day })}#giorno`;
  }
  return `/analytics${periodQuery(period)}#vendite`;
}
