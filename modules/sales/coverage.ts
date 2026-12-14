import { addDays } from '@/lib/business-calendar';
// =============================================================================
// modules/sales/coverage.ts — lettura economica delle vendite per giorno.
// Modulo PURO e testato, usato da Analytics e dall'agente: stessi aggregati,
// stesse parole, stesse avvertenze.
//
// REGOLE:
//   • un giorno vale zero solo se la cassa lo ha dichiarato (chiusura a zero);
//     senza dati dalla cassa è «senza dati», non zero;
//   • gli importi sono il valore degli scontrini (lordo, annullati, netto): non
//     sono un incasso, perché i pagamenti non sono fra i dati ricevuti;
//   • le quantità sono pezzi/porzioni delle righe, mai sommate agli importi.
// =============================================================================

export type DayCoverage = 'complete' | 'incomplete' | 'unverified' | 'open' | 'no_data' | 'manual';
export type SalesRegime = 'manual' | 'pos';

export interface SalesDay {
  day: string; // YYYY-MM-DD, giorno operativo Europe/Rome
  receipts: number;
  posReceipts: number;
  manualReceipts: number;
  reversedReceipts: number;
  /** Valore di tutti gli scontrini del giorno, annullati compresi. */
  grossAmount: number;
  reversedAmount: number;
  /** Lordo − annullati. */
  netAmount: number;
  /** Scontrini validi senza importo comunicato: il netto NON li comprende. */
  amountMissing: number;
  unitsLinked: number;
  unitsUnlinked: number;
  /** Scontrini arrivati dalla cassa ma non diventati una vendita. */
  pendingEvents: number;
  pendingReturns?: number;
  missingClosures?: number;
  closureReceipts: number | null;
  closureAmount: number | null;
  /** Scontrini che la chiusura dichiara e che non sono arrivati. null = nessuna chiusura. */
  missingReceipts: number | null;
  coverage: DayCoverage;
}

export const COVERAGE_LABEL: Record<DayCoverage, string> = {
  complete: 'Verificato con la chiusura cassa',
  incomplete: 'Incompleto',
  unverified: 'Non verificato',
  open: 'Giornata in corso',
  no_data: 'Senza dati dalla cassa',
  manual: 'Inserite a mano',
};

/** Perché il giorno ha quella copertura, in una frase. */
export function coverageDetail(d: SalesDay): string {
  switch (d.coverage) {
    case 'complete':
      return d.receipts === 0 ? 'La cassa ha chiuso la giornata senza scontrini: zero verificato.' : `La chiusura della cassa dichiara ${d.closureReceipts} scontrini, tutti ricevuti.`;
    case 'incomplete': {
      const why: string[] = [];
      if (d.pendingEvents > 0) why.push(`${d.pendingEvents} ${d.pendingEvents === 1 ? 'scontrino ricevuto ma non registrato' : 'scontrini ricevuti ma non registrati'}`);
      if (d.missingReceipts !== null && d.missingReceipts > 0) why.push(`la cassa ne dichiara ${d.missingReceipts} in più di quelli ricevuti`);
      if (d.pendingReturns) why.push(`${d.pendingReturns} resi o scontrini contestati da verificare`);
      if (d.missingClosures) why.push(`${d.missingClosures} chiusure mancanti o discordanti per punto vendita`);
      if (why.length === 0 && d.closureReceipts !== null) why.push('il totale della chiusura della cassa non coincide con gli scontrini ricevuti');
      return `Dato parziale: ${why.join('; ')}.`;
    }
    case 'unverified': return 'Scontrini ricevuti dalla cassa, senza la chiusura giornaliera con cui confrontarli.';
    case 'open': return 'La giornata non è chiusa: il dato può ancora crescere.';
    case 'no_data': return 'Dalla cassa non è arrivato nulla: non significa che non si sia venduto.';
    case 'manual': return d.receipts === 0 ? 'Nessuna vendita inserita a mano.' : 'Vendite inserite a mano, non confrontabili con la cassa.';
  }
}

/** Un giorno il cui valore può essere letto come definitivo. */
export const isReliable = (d: SalesDay) => d.coverage === 'complete' && d.amountMissing === 0 && !d.pendingReturns && !d.missingClosures;
/** Un giorno che NON va letto come zero anche se non ha scontrini. */
export const isUnknown = (d: SalesDay) => d.coverage === 'no_data' || (d.coverage === 'incomplete' && d.receipts === 0);

export interface SalesPeriodSummary {
  from: string;
  to: string;
  days: number;
  receipts: number;
  reversedReceipts: number;
  grossAmount: number;
  reversedAmount: number;
  netAmount: number;
  amountMissing: number;
  units: number;
  byCoverage: Record<DayCoverage, number>;
  /** Giorni il cui dato non è definitivo o manca: da dire SEMPRE insieme al totale. */
  caveats: string[];
}

const round2 = (n: number) => Math.round(n * 100) / 100;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function summarizePeriod(days: readonly SalesDay[]): SalesPeriodSummary {
  const byCoverage: Record<DayCoverage, number> = { complete: 0, incomplete: 0, unverified: 0, open: 0, no_data: 0, manual: 0 };
  let receipts = 0, reversedReceipts = 0, gross = 0, reversed = 0, missing = 0, units = 0;
  for (const d of days) {
    byCoverage[d.coverage]++;
    receipts += d.receipts; reversedReceipts += d.reversedReceipts;
    gross += d.grossAmount; reversed += d.reversedAmount; missing += d.amountMissing;
    units += d.unitsLinked + d.unitsUnlinked;
  }
  const caveats: string[] = [];
  const returns = days.reduce((sum, d) => sum + (d.pendingReturns ?? 0), 0);
  const closures = days.reduce((sum, d) => sum + (d.missingClosures ?? 0), 0);
  if (returns) caveats.push(`Resi o scontrini contestati da verificare (${returns})`);
  if (closures) caveats.push(`Chiusure mancanti o discordanti per punto vendita (${closures})`);
  if (byCoverage.manual) caveats.push(`${plural(byCoverage.manual, 'giorno con registrazione manuale', 'giorni con registrazione manuale')}, senza riscontro della cassa`);
  if (byCoverage.no_data > 0) caveats.push(`${plural(byCoverage.no_data, 'giorno', 'giorni')} senza dati dalla cassa: non ${byCoverage.no_data === 1 ? 'è contato' : 'sono contati'} come zero`);
  if (byCoverage.incomplete > 0) {
    const count = plural(byCoverage.incomplete, 'giorno incompleto', 'giorni incompleti');
    caveats.push(returns || closures ? count : `${count} (scontrini mancanti o non registrati)`);
  }
  if (byCoverage.unverified > 0) caveats.push(`${plural(byCoverage.unverified, 'giorno non verificato', 'giorni non verificati')} con la chiusura della cassa`);
  if (byCoverage.open > 0) caveats.push('la giornata di oggi è ancora in corso');
  if (missing > 0) caveats.push(`${plural(missing, 'scontrino', 'scontrini')} senza importo: non ${missing === 1 ? 'è compreso' : 'sono compresi'} nel totale`);
  return {
    from: days[0]?.day ?? '', to: days[days.length - 1]?.day ?? '', days: days.length,
    receipts, reversedReceipts, grossAmount: round2(gross), reversedAmount: round2(reversed), netAmount: round2(gross - reversed),
    amountMissing: missing, units, byCoverage, caveats,
  };
}

// ── Periodi ──────────────────────────────────────────────────────────────────
export { addDays };
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000) + 1;

/** Il periodo immediatamente precedente, della stessa lunghezza (confronto fra periodi omogenei). */
export function previousPeriod(from: string, to: string): { from: string; to: string } {
  const length = daysBetween(from, to);
  return { from: addDays(from, -length), to: addDays(from, -1) };
}

export interface PeriodComparison {
  /** null = confronto non affidabile (uno dei due periodi ha giorni senza dati o incompleti). */
  deltaAmount: number | null;
  deltaPercent: number | null;
  note: string;
}

export function comparePeriods(current: SalesPeriodSummary, previous: SalesPeriodSummary): PeriodComparison {
  const weak = (s: SalesPeriodSummary) => !s.days || s.byCoverage.complete !== s.days || s.amountMissing > 0;
  if (current.days !== previous.days || weak(current) || weak(previous)) {
    return { deltaAmount: null, deltaPercent: null, note: 'Confronto non calcolato. Servono periodi di pari durata con chiusure verificate e importi completi.' };
  }
  const delta = round2(current.netAmount - previous.netAmount);
  return {
    deltaAmount: delta,
    deltaPercent: previous.netAmount > 0 ? Math.round((delta / previous.netAmount) * 1000) / 10 : null,
    note: `Rispetto ai ${previous.days} giorni precedenti (${previous.from} → ${previous.to}).`,
  };
}
