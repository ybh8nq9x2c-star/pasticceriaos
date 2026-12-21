// Calendario delle consultazioni. Il chiamante passa la data civile di Roma
// dell'evento. Nessun orologio locale e nessun ripiego implicito su oggi.
import { addDays } from '@/lib/business-calendar';
import { fold, numberWord } from './language';

export type Period = { from: string; to: string };
export type QueryPeriod = { explicit: boolean; periods: Period[]; inferred?: boolean; issue?: string };

// Distinguere il rinvio recuperabile da un errore, anche se mancano cifre nel testo.
export const PERIOD_REFERENCE = 'A quale periodo ti riferisci? Indicami il giorno o le date di inizio e fine.';

const months = 'gennaio febbraio marzo aprile maggio giugno luglio agosto settembre ottobre novembre dicembre'.split(' ');
const monthNames = months.map(m => m + '|' + m.slice(0, 3)).join('|');
const dayNumber = '(?:\\d{1,2}|primo|uno|due|tre|quattro|cinque|sei|sette|otto|nove|dieci|undici|dodici|tredici|quattordici|quindici|sedici|diciassette|diciotto|diciannove|vent[a-z]+|trent[a-z]+)';
const namedDate = new RegExp('\\b(?:(' + dayNumber + ') (?:di )?)?(' + monthNames + ')\\b(?:\\.? (?:del )?(\\d{4})\\b(?!\\s*(?:kg|g|l|ml|pz|pezzi|euro)\\b|\\s*[%€]))?', 'gu');
const weekdays = 'lunedi martedi mercoledi giovedi venerdi sabato domenica'.split(' ');
const ordinals = ['primo', 'secondo', 'terzo', 'quarto'];
const dateReference = /\b(?:stesso|stessa|quel|quello|quella|tale) (?:giorno|data|mese|periodo|semestre|settimana|trimestre|anno)\b/u;
const span = { mese: 1, trimestre: 3, semestre: 6, anno: 12 } as const;
const iso = (day: Date) => day.toISOString().slice(0, 10);
const startMonth = (y: number, m: number) => iso(new Date(Date.UTC(y, m - 1, 1)));
const weekday = (day: string) => (new Date(day + 'T12:00Z').getUTCDay() + 6) % 7;
const monday = (day: string) => addDays(day, -weekday(day));
const single = (day: string): Period => ({ from: day, to: day });
const count = (word: string) => numberWord(word) ?? Number(word);
const invalid = (issue = 'Quale periodo intendi? Indicami le date di inizio e fine.'): QueryPeriod =>
  ({ explicit: true, periods: [], issue });

function dayOf(y: number, m: number, d: number): string | null {
  const value = new Date(Date.UTC(y, m - 1, d));
  return y >= 1900 && y <= 2199 && value.getUTCMonth() === m - 1 && value.getUTCDate() === d ? iso(value) : null;
}

type Calendar = { year?: number; month: number; day?: number; width?: number; week?: number };
type Part = Calendar | Period;
type Mention = { start: number; end: number; part: Part };

/** Una data singola (saldo al giorno), un intervallo o più termini di confronto, in ordine di menzione. */
export function queryPeriod(body: string, today: string): QueryPeriod {
  const [year, month, day] = today.split('-').map(Number);
  if (dayOf(year, month, day) !== today) return invalid('La data di riferimento non è valida.');
  // Espandiamo soltanto gli elementi comuni a due riferimenti coordinati,
  // mantenendo ogni numero così come è stato scritto.
  const text = fold(body.replace(/[°º]/gu, '')).replace(/[–—−]/gu, '-').replace(/[’']/gu, ' ')
    .replace(/\b(primo|secondo|terzo|quarto|[1-4]) e (primo|secondo|terzo|quarto|[1-4]) (trimestre|semestre)\b/gu, '$1 $3 e $2 $3')
    .replace(new RegExp('\\b(' + monthNames + '|trimestre|semestre) (?:dell anno scorso|dello scorso anno|dell anno passato)\\b', 'gu'), '$1 ' + (year - 1))
    .replace(new RegExp('\\b(' + monthNames + '|trimestre|semestre) (?:di quest anno|dell anno corrente)\\b', 'gu'), '$1 ' + year);
  const hits: Mention[] = [];
  let issue = '';
  let free = text;
  const badDate = 'Controlla la data. Puoi scriverla come giorno/mese/anno.';

  // Si consumano prima le forme più specifiche. I numeri di una data, una
  // volta riconosciuti, non possono diventare anni o periodi indipendenti.
  function scan(pattern: RegExp, parse: (m: RegExpExecArray) => Part | null) {
    for (const match of free.matchAll(pattern)) {
      const start = match.index;
      const end = start + match[0].length;
      const part = parse(match);
      if (part) hits.push({ start, end, part });
      else issue = badDate;
      free = free.slice(0, start) + '#'.repeat(end - start) + free.slice(end);
    }
  }

  // Codici di documenti, lotti e quantità possono contenere un anno.
  free = free.replace(/\b(?:ddt|ft|fattura|bolla|lotto|codice|articolo|documento|preventivo|ordine)\s+(?:n\.? ?)?(?:[a-z]+-)?\d+(?:[/-]\d+)*\b|\b[a-z]{1,6}-\d+(?:[/-]\d+)+\b|\b\d{3}\/\d{4}\b/gu, v => '#'.repeat(v.length));
  scan(/\b(\d{4})[/-](\d{1,2})[/-](\d{1,2})\b/gu, m => ({ year: +m[1], month: +m[2], day: +m[3] }));
  scan(/\b(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})\b/gu, m => ({
    year: m[3].length === 2 ? 2000 + Number(m[3]) : +m[3], month: +m[2], day: +m[1],
  }));
  scan(/\b(\d{1,2})[/-](\d{1,2})\b/gu, m => ({ month: +m[2], day: +m[1] }));
  scan(/\b(\d{1,2})\/(19\d{2}|20\d{2}|21\d{2})\b/gu, m => ({ year: +m[2], month: +m[1] }));
  scan(/\b(19\d{2}|20\d{2}|21\d{2})[/-](\d{2})\b/gu, m => ({ year: +m[1], month: +m[2] }));

  // Forme ordinali italiane, sigle Q1/T1/S1 e settimana ISO.
  scan(/\b(?:(primo|secondo|terzo|quarto|[1-4]o?|i{1,3}|iv) (trimestre|semestre)|([qts])([1-4]))(?: (?:del )?(\d{4}))?\b/gu, m => {
    const n = m[4] ? +m[4] : parseInt(m[1], 10) || ordinals.indexOf(m[1]) + 1 || ['i', 'ii', 'iii', 'iv'].indexOf(m[1]) + 1;
    const width = m[2] === 'semestre' || m[3] === 's' ? 6 : 3;
    return n * width > 12 ? null : { month: (n - 1) * width + 1, width, year: m[5] ? +m[5] : undefined };
  });
  scan(/\bsettimana (?:n\.? )?(\d{1,2})(?: (?:del )?(\d{4}))?\b/gu, m =>
    ({ year: m[2] ? +m[2] : year, week: +m[1], month: 1 }));

  // Un nome di mese non consuma l'eventuale preposizione o congiunzione.
  scan(namedDate, m => {
    const d = m[1] === 'primo' ? 1 : m[1] ? count(m[1]) : undefined;
    if (d !== undefined && (!Number.isInteger(d) || d < 1 || d > 31)) return null;
    return { day: d, month: months.findIndex(x => x.startsWith(m[2])) + 1, year: m[3] ? +m[3] : undefined };
  });

  // «Fra tre giorni» è una data. «Nei prossimi tre giorni» è una finestra.
  scan(/\b(tra|fra|entro|prossim[ie]) (\d+|[a-z]+) (giorn[io]|settiman[ea])\b/gu, m => {
    const n = count(m[2]);
    if (!Number.isInteger(n) || n < 1 || n > 3660) return null;
    const days = m[3].startsWith('settiman') ? 7 * n : n;
    if (m[1] === 'entro') return { from: today, to: addDays(today, days) };
    if (m[1].startsWith('prossim')) return { from: addDays(today, 1), to: addDays(today, days) };
    return single(addDays(today, days));
  });
  // Finestre mobili di giorni e settimane. Per i mesi contano i mesi
  // civili, incluso quello in corso salvo richiesta esplicita di mesi completi.
  scan(/\b(?:ultim[ieao]|scors[ie]) (\d+|[a-z]+) (giorn[io]|settiman[ea]|mes[ie]|trimestri|semestri|anni)( complet[ie]| inter[ie])?\b(?! (?:di|del) #)/gu, m => {
    const n = count(m[1]);
    if (!Number.isInteger(n) || n < 1 || n > 3660) return null;
    const unit = m[2];
    if (/^(?:giorn|settiman)/u.test(unit)) {
      const days = unit.startsWith('giorn') ? n : n * 7;
      const to = m[3] ? addDays(unit.startsWith('giorn') ? today : monday(today), -1) : today;
      return { from: addDays(to, 1 - days), to };
    }
    const size = unit === 'anni' ? 12 : unit === 'semestri' ? 6 : unit === 'trimestri' ? 3 : 1;
    if (n * size > 1200) return null;
    const current = Math.floor((month - 1) / size) * size + 1;
    return { from: startMonth(year, current - (n - (m[3] ? 0 : 1)) * size), to: m[3] ? addDays(startMonth(year, current), -1) : today };
  });
  scan(/\b(\d+|[a-z]+) (giorn[io]|settiman[ea]|mes[ie]|anni|anno) fa\b/gu, m => {
    const n = count(m[1]);
    if (!Number.isInteger(n) || n < 1 || n > 3660) return null;
    if (m[2].startsWith('giorn')) return single(addDays(today, -n));
    if (m[2].startsWith('settiman')) return single(addDays(today, -7 * n));
    const delta = m[2].startsWith('ann') ? n * 12 : n;
    if (delta > 1200) return null;
    const shifted = addDays(startMonth(year, month - delta), day - 1);
    const last = addDays(startMonth(year, month - delta + 1), -1);
    return single(shifted > last ? last : shifted);
  });
  scan(/\b(?:(quest[ao]?|scors[ao]|ultim[ao]|prossim[ao]) (?:fine settimana|weekend)|(?:fine settimana|weekend) (scors[oa]|passat[oa]|precedente|prossim[oa]))\b/gu, m => {
    const rel = m[1] || m[2];
    const offset = rel.startsWith('quest') ? 0 : rel.startsWith('prossim') ? 1 : -1;
    const from = addDays(monday(today), 7 * offset + 5);
    return { from, to: addDays(from, 1) };
  });
  scan(/\b(?:(quest[ao]?|scors[ao]|ultim[ao]|passat[ao]|prossim[ao]) ?(settimana|mese|anno|trimestre|semestre)|(settimana|mese|anno|trimestre|semestre) (scors[ao]|passat[ao]|precedente|prossim[ao]|corrente|in corso))\b/gu, m => {
    const grain = m[2] || m[3];
    const rel = m[1] || m[4];
    const offset = /^(?:scors|passat|ultim|precedente)/u.test(rel) ? -1 : rel.startsWith('prossim') ? 1 : 0;
    if (grain === 'settimana') {
      const from = addDays(monday(today), 7 * offset);
      return { from, to: offset ? addDays(from, 6) : today };
    }
    const width = span[grain as keyof typeof span];
    const start = (Math.floor((month - 1) / width) + offset) * width + 1;
    return { from: startMonth(year, start), to: offset ? addDays(startMonth(year, start + width), -1) : today };
  });
  scan(/\b(?:l )?altro ?ieri\b|\bieri l altro\b|\b(?:oggi|stamani|stamattina|stasera|stanotte|ieri|domani|domattina|dopodomani)\b/gu, m =>
    single(addDays(today, /altro/u.test(m[0]) ? -2 : m[0] === 'ieri' ? -1 : m[0] === 'dopodomani' ? 2 : m[0].startsWith('dom') ? 1 : 0)));
  scan(/\b(lunedi|martedi|mercoledi|giovedi|venerdi|sabato|domenica) (scors[oa]|passat[oa]|prossim[oa])\b/gu, m => {
    const delta = weekdays.indexOf(m[1]) - weekday(today);
    return single(addDays(today, m[2].startsWith('prossim') ? (delta + 7) % 7 || 7 : (delta - 7) % 7 || -7));
  });
  scan(/\b(19\d{2}|20\d{2}|21\d{2})\b(?!\s*(?:kg|g|l|ml|pz|pezzi|euro|grammi|litri|chili|scontrini|dosi|unita)\b|\s*[%€])/gu,
    m => ({ year: +m[1], month: 1, width: 12 }));
  if (issue) return invalid(issue);
  if (/\b\d{1,2}\/\d{1,4}\b|\b(?:[5-9]|\d\d|quinto) (?:semestre|trimestre)\b/u.test(free)) return invalid(badDate);
  // Un mese scritto male richiede conferma. Non correggiamo date per somiglianza.
  for (const word of free.match(/\b[a-z]{5,12}\b/gu) ?? []) {
    if (months.some(m => word !== m && m.replace(/(.)\1/gu, '$1') === word.replace(/(.)\1/gu, '$1'))) {
      return invalid('Non riconosco con certezza il mese. Puoi indicarmi mese e anno?');
    }
  }
  if (dateReference.test(free) && /\b(?:stess[oa]|quel) (?:mese|giorno|trimestre|semestre) (?:del |dell |dello |\d{4})/u.test(text)) return invalid();
  if (!hits.length) {
    const missing = /\b(?:semestre|trimestre|bimestre|nel periodo|dei mesi|(?:nei|in) (?:\d+|[a-z]+) mesi|fine mese|in quell anno|mese prima|periodo precedente|anno precedente|ultimi mesi|ultime settimane|ultimi giorni)\b/u;
    if (dateReference.test(text)) return invalid(PERIOD_REFERENCE);
    // Per un resoconto senza estremi espliciti dichiarare i mesi civili conclusi.
    // Una semplice risposta "nel semestre" non basta a identificare il periodo.
    if (/\b(?:nel|del|al|il|tutto il|durante il) semestre\b|\b(?:nei|dei|in|sui) (?:sei|6) mesi\b/u.test(text)
        && /\b(?:quant\w*|vendut\w*|ricav\w*|produ\w*|ddt|scontrin\w*|margine|preventiv\w*|scart\w*|incass\w*)\b/u.test(text)
        && !/\b(?:prossim\w*|primo|secondo|precedente|fino|a partire|futur\w*)\b/u.test(text))
      return {explicit:true,inferred:true,periods:[{from:startMonth(year,month-6),to:addDays(startMonth(year,month),-1)}]};
    if (missing.test(text)) return invalid();
    const namedWeekdays = [...text.matchAll(/\b(lunedi|martedi|mercoledi|giovedi|venerdi|sabato|domenica)\b/gu)];
    if (namedWeekdays.length) {
      // Un giorno senza data non identifica univocamente una settimana.
      if (namedWeekdays.length === 2 && namedWeekdays[0][1] === 'sabato' && namedWeekdays[1][1] === 'domenica' && !/\bda[l]? sabato/u.test(text)) return { explicit: false, periods: [] };
      return invalid('Di quale settimana parli? Puoi indicarmi una data?');
    }
    if (/\b(?:la|della|in|nella) settimana\b(?! tipo)/u.test(text)) return { explicit: true, periods: [{ from: monday(today), to: today }] };
    return { explicit: false, periods: [] };
  }
  hits.sort((a, b) => a.start - b.start);
  const periods: Period[] = [];
  // Solo gli estremi uniti da una congiunzione di intervallo si fondono.
  // «Aprile e maggio» mantiene due termini. «Da aprile a maggio» uno.
  const difference = /\b(?:differenz\w*|variazione|rincar\w*|aument\w*|calo|cresciut\w*|passat[oi] da|cambiato|si e ridott\w*|diminuit\w*|confronto tra|confronto fra)\b/u.test(text);
  function range(i: number) {
    if (!hits[i + 1]) return false;
    const before = text.slice(0, hits[i].start).replace(/\b(?:fine|inizio) (?:di )?$/u, '');
    const between = text.slice(hits[i].end, hits[i + 1].start).trim().replace(/ (?:fine|inizio)(?: di)?$/u, '');
    if (between === '-') return true;
    if (difference && hits.length === 2) return false;
    return (/\bda(?:l|lla|ll)?\s*$/u.test(before) && /^(?:fino )?a(?:d|l|lla|ll)?$/u.test(between))
      || (/\b(?:tra|fra) (?:il |l )?$/u.test(before) && /^e(?:d)?(?: il| l)?$/u.test(between));
  }
  const years = hits.map(({ part }) => 'year' in part ? part.year : undefined);
  const known = years.filter((y): y is number => y !== undefined);
  for (let i = 0; i < hits.length; i++) {
    const { part } = hits[i];
    if ('from' in part || years[i]) continue;
    const next = hits[i + 1]?.part;
    const prev = hits[i - 1]?.part;
    // Un dicembre seguito da gennaio attraversa il capodanno.
    if (next && 'month' in next && range(i)) {
      const endYear = years[i + 1] ?? (known.length === 1 ? known[0] : year - Number(next.month > month));
      years[i] = endYear - Number(part.month > next.month);
    } else if (prev && 'month' in prev && range(i - 1)) {
      years[i] = (years[i - 1] ?? year) + Number(part.month < prev.month);
    } else {
      years[i] = known.length && known.every(y => y === known[0]) ? known[0] : year - Number(part.month > month);
    }
  }

  for (let i = 0; i < hits.length; i++) {
    const { start, part } = hits[i];
    const before = text.slice(0, start);
    const y = years[i] ?? year;
    let period: Period;
    if (y < 1900 || y > 2199) return invalid(badDate);
    if ('from' in part) period = part;
    else if (part.week !== undefined) {
      const from = addDays(monday(y + '-01-04'), 7 * (part.week - 1));
      if (+addDays(from, 3).slice(0, 4) !== y) return invalid('Controlla il numero della settimana e l’anno.');
      period = { from, to: addDays(from, 6) };
    } else if (part.day !== undefined) {
      const date = dayOf(y, part.month, part.day);
      if (!date) return invalid(badDate);
      period = single(date);
    } else {
      const from = dayOf(y, part.month, 1);
      if (!from) return invalid(badDate);
      const last = addDays(startMonth(y, part.month + (part.width ?? 1)), -1);
      period = { from, to: from <= today && last > today ? today : last };
      if (/\b(?:fine|ultimo giorno) (?:di |del )?$/u.test(before)) period = single(last);
      else if (/\b(?:inizio|primo giorno) (?:di |del )?$/u.test(before)) period = single(from);
      const sub = /\b(prim[i]|ultimi) (\d+|[a-z]+) giorni (?:di |del )?$/u.exec(before);
      if (sub) {
        const n = count(sub[2]);
        if (!Number.isInteger(n) || n < 1 || n > 366 || addDays(from, n - 1) > last) return invalid();
        period = sub[1] === 'primi' ? { from, to: addDays(from, n - 1) } : { from: addDays(last, 1 - n), to: last };
      }
    }
    if ('from' in part && /\b(?:fine|ultimo giorno) (?:di |del |dello |della )?$/u.test(before)) period = single(period.to);
    if ('from' in part && /\b(?:inizio|primo giorno) (?:di |del |dello |della )?$/u.test(before)) period = single(period.from);
    const short = new RegExp('\\b(?:dal|da|tra il|fra il) (' + dayNumber + ') (?:al|a|e il) $', 'u').exec(before);
    if (short && 'day' in part) {
      const date = dayOf(y, part.month, short[1] === 'primo' ? 1 : count(short[1]));
      if (!date || date > period.to) return invalid(badDate);
      if (difference) periods.push(single(date));
      else period.from = date;
    }
    // «Nei sei mesi fino a novembre» comprende sei mesi civili, non il solo novembre.
    const ending = /\b(?:(\d+|[a-z]+) mesi|(semestre|trimestre)) (?:fino a(?:l|lla)?|conclus[oi] (?:il|a)) $/u.exec(before);
    if (ending) {
      const n = ending[1] ? count(ending[1]) : ending[2] === 'trimestre' ? 3 : 6;
      if (!Number.isInteger(n) || n < 1 || n > 120) return invalid();
      period.from = startMonth(+period.to.slice(0, 4), +period.to.slice(5, 7) - n + 1);
    }
    if (hits.length===1 && !ending && /\bfino (?:a|al|alla|all) $/u.test(before)
        && !/\b(?:saldo|giacenz\w*|prezz\w*|rincar\w*|aument\w*|magazzino|scort\w*|residu\w*)\b/u.test(text))
      return invalid('Da quale data devo iniziare il conteggio?');
    if (hits.length === 1 && /\b(?:dal|da|dall) $/u.test(before) && period.from <= today) period.to = today;
    if (/\bda (?:inizio|principio) (?:di |del |dell )?$/u.test(before) && hits.length === 1 && period.from <= today) period.to = today;
    if (i && range(i - 1)) {
      const prior = periods[periods.length - 1];
      if (prior.from > period.to) return invalid('La data finale viene prima di quella iniziale. Quali date vuoi usare?');
      prior.to = period.to;
    } else periods.push(period);
  }
  const unique = new Map(periods.map(p => [p.from + '/' + p.to, p]));
  return { explicit: true, periods: [...unique.values()] };
}
