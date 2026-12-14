// =============================================================================
// modules/production/oven-schedule.ts — «Riesco a consegnare per le 7:30?» (punto 5 del turno).
//
// Calcolo PURO, a ritroso dal ritiro, per UNA famiglia di prodotti (una ricetta) e UNA risorsa condivisa (il
// forno). Nessun database, nessun modello, `now` iniettato. Si lavora in istanti; il fuso Europe/Rome serve
// solo a leggere «domani alle 7:30» e a scrivere gli orari (ora legale compresa).
//
//   1. Dati espliciti del laboratorio: pezzi per infornata, infornate che il forno cuoce insieme, minuti di
//      preparazione, di riposo o lievitazione e di cottura, occupazioni del forno già pianificate.
//      Un dato mai dichiarato (null) non vale zero: si chiede. Zero è «dichiarato nessuno» (niente riposo).
//   2. Infornate = pezzi ÷ pezzi per infornata, per eccesso; giri di forno = infornate ÷ capacità, per eccesso.
//   3. A ritroso: l'ultimo giro finisce all'ora del ritiro, ogni giro prima del successivo. Un giro che cadrebbe
//      su un'occupazione va prima di essa: è la sovrapposizione, detta con il suo nome.
//   4. Prima della prima cottura: riposo, e prima ancora preparazione, per tutte le infornate insieme (nessuno
//      sfalsamento: le infornate dopo la prima aspettano). L'inizio della preparazione è l'orario limite.
//   5. Orario limite già passato: la prima alternativa calcolabile è l'ora in cui, partendo adesso, le
//      infornate sono pronte (stesse occupazioni). Nient'altro si inventa.
//   6. Il risultato non prenota il forno e non promette nulla al cliente: lo dice chi lo mostra.
// La copertura degli ingredienti NON è qui: resta di `simulation.ts`, su una riga a parte.
// =============================================================================

export interface OvenProcess {
  /** Pezzi in un'infornata di questa ricetta (non la resa della dose). null = non dichiarato. */
  piecesPerLoad: number | null;
  /** Minuti di preparazione (impasto, formatura) di tutte le infornate. null = non dichiarato, 0 = nessuna. */
  prepMinutes: number | null;
  /** Minuti di riposo o lievitazione prima della cottura. null = non dichiarato, 0 = nessuno. */
  restMinutes: number | null;
  /** Minuti di cottura di un giro di forno. null = non dichiarato. */
  bakeMinutes: number | null;
}

export interface OvenResource {
  name: string;
  /** Infornate che il forno cuoce insieme. null = non dichiarato. */
  capacityLoads: number | null;
}

/** Un'occupazione del forno già pianificata, in istanti. */
export interface OvenOccupation { start: Date; end: Date; label: string }

export type OvenField = 'capacityLoads' | 'piecesPerLoad' | 'prepMinutes' | 'restMinutes' | 'bakeMinutes';
/** Ordine in cui si chiede ciò che manca: il forno, poi il carico, poi i tempi nell'ordine del lavoro. */
export const OVEN_FIELDS: readonly OvenField[] = ['capacityLoads', 'piecesPerLoad', 'prepMinutes', 'restMinutes', 'bakeMinutes'];
export const OVEN_DURATIONS: readonly OvenField[] = ['prepMinutes', 'restMinutes', 'bakeMinutes'];

export interface OvenQuestion {
  /** Ora del ritiro (istante). */
  target: Date;
  pieces: number;
  process: OvenProcess;
  /** null = nessun forno registrato (la capacità manca). */
  oven: OvenResource | null;
  occupations: readonly OvenOccupation[];
  now: Date;
  startNow?: boolean;
}

export interface OvenRound { start: Date; end: Date; loads: number }

export interface OvenSchedule {
  kind: 'schedule';
  loads: number;
  piecesPerLoad: number;
  capacityLoads: number;
  rounds: OvenRound[];
  /** Orario limite di avvio: inizio della preparazione. */
  startBy: Date;
  restStart: Date;
  firstBake: Date;
  /** Fine dell'ultimo giro: l'ora del ritiro, o prima se il forno è occupato proprio allora. */
  readyAt: Date;
  /** Lo stesso calcolo senza occupazioni: quanto le occupazioni anticipano l'avvio. */
  startByIgnoringOven: Date;
  /** Occupazioni su cui sarebbero cadute le infornate «all'ultimo momento». */
  overlaps: OvenOccupation[];
  feasible: boolean;
  /** Solo se l'orario limite è passato: partendo adesso, l'ora in cui le infornate sono pronte. */
  readyIfStartingNow: Date | null;
}

export type OvenResult = { kind: 'missing'; missing: OvenField[] } | OvenSchedule;

const MIN = 60_000;
const at = (ms: number) => new Date(ms);

/** I dati che mancano per rispondere, nell'ordine in cui si chiedono. */
export function missingOvenFields(process: OvenProcess, oven: OvenResource | null): OvenField[] {
  const missing = new Set<OvenField>();
  if (!oven || !oven.capacityLoads || oven.capacityLoads < 1) missing.add('capacityLoads');
  if (!process.piecesPerLoad || process.piecesPerLoad < 1) missing.add('piecesPerLoad');
  if (process.prepMinutes === null || process.prepMinutes < 0) missing.add('prepMinutes');
  if (process.restMinutes === null || process.restMinutes < 0) missing.add('restMinutes');
  if (!process.bakeMinutes || process.bakeMinutes < 1) missing.add('bakeMinutes');
  return OVEN_FIELDS.filter((f) => missing.has(f));
}

const clashes = (start: number, end: number, occupations: readonly OvenOccupation[]) =>
  occupations.filter((o) => o.start.getTime() < end && o.end.getTime() > start);

/** Giri a ritroso da `end`, ognuno prima del successivo, saltando le occupazioni. */
function placeBackward(end: number, rounds: number, bakeMs: number, occupations: readonly OvenOccupation[]) {
  const placed: { start: number; end: number }[] = [];
  const hit = new Set<OvenOccupation>();
  let cursor = end;
  for (let i = 0; i < rounds; i++) {
    let finish = cursor;
    // Ogni spostamento porta la fine all'inizio di un'occupazione: al più una volta per occupazione.
    for (let guard = 0; guard <= occupations.length; guard++) {
      const clash = clashes(finish - bakeMs, finish, occupations);
      if (clash.length === 0) break;
      for (const o of clash) hit.add(o);
      finish = Math.min(...clash.map((o) => o.start.getTime()));
    }
    placed.unshift({ start: finish - bakeMs, end: finish });
    cursor = finish - bakeMs;
  }
  return { placed, hit: [...hit].sort((a, b) => a.start.getTime() - b.start.getTime()) };
}

/** Giri in avanti da `from`, saltando le occupazioni: l'ora in cui l'ultimo è pronto. */
function placeForward(from: number, rounds: number, bakeMs: number, occupations: readonly OvenOccupation[]): number {
  let cursor = from;
  for (let i = 0; i < rounds; i++) {
    let start = cursor;
    for (let guard = 0; guard <= occupations.length; guard++) {
      const clash = clashes(start, start + bakeMs, occupations);
      if (clash.length === 0) break;
      start = Math.max(...clash.map((o) => o.end.getTime()));
    }
    cursor = start + bakeMs;
  }
  return cursor;
}

export function scheduleOven(q: OvenQuestion): OvenResult {
  const missing = missingOvenFields(q.process, q.oven);
  if (missing.length > 0) return { kind: 'missing', missing };
  const piecesPerLoad = q.process.piecesPerLoad!;
  const capacity = q.oven!.capacityLoads!;
  const bakeMs = q.process.bakeMinutes! * MIN;
  const restMs = q.process.restMinutes! * MIN;
  const prepMs = q.process.prepMinutes! * MIN;
  const loads = Math.max(1, Math.ceil(q.pieces / piecesPerLoad - 1e-9));
  const roundCount = Math.ceil(loads / capacity);
  const target = q.target.getTime();
  const occupations = q.occupations.filter((o) => o.end.getTime() > o.start.getTime());

  const { placed, hit } = placeBackward(target, roundCount, bakeMs, occupations.filter((o) => o.start.getTime() < target));
  const firstBake = placed[0].start;
  const restStart = firstBake - restMs;
  const startBy = restStart - prepMs;
  const feasible = startBy >= q.now.getTime();
  // Giri pieni prima, il resto nell'ultimo.
  const rounds: OvenRound[] = placed.map((r, i) => ({
    start: at(r.start), end: at(r.end), loads: i < placed.length - 1 ? capacity : loads - capacity * (placed.length - 1),
  }));
  return {
    kind: 'schedule', loads, piecesPerLoad, capacityLoads: capacity, rounds,
    startBy: at(startBy), restStart: at(restStart), firstBake: at(firstBake), readyAt: at(placed[placed.length - 1].end),
    startByIgnoringOven: at(target - roundCount * bakeMs - restMs - prepMs),
    overlaps: hit, feasible,
    readyIfStartingNow: feasible && !q.startNow ? null : at(placeForward(q.now.getTime() + prepMs + restMs, roundCount, bakeMs, occupations)),
  };
}

// ── Fuso Europe/Rome ─────────────────────────────────────────────────────────

const ROME = 'Europe/Rome';
const DAY = 24 * 60 * MIN;
const PARTS = new Intl.DateTimeFormat('en-US', {
  timeZone: ROME, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
});

function romeParts(d: Date) {
  const parts = PARTS.formatToParts(d);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? '0');
  return { year: get('year'), month: get('month'), day: get('day'), hour: get('hour'), minute: get('minute') };
}
/** L'ora di Roma di un istante, letta come se fosse UTC: serve a confrontare orologi. */
const wallOf = (ms: number) => { const p = romeParts(at(ms)); return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute); };
const offsetAt = (ms: number) => wallOf(ms) - Math.floor(ms / MIN) * MIN;

/**
 * Istante dell'ora di Roma `time` (HH:MM) del giorno `date` (AAAA-MM-GG), ora legale compresa. Un'ora che esiste
 * due volte (fine ottobre) è la prima; una che non esiste (fine marzo) cade un'ora dopo.
 */
export function romeInstant(date: string, time: string): Date {
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm] = time.split(':').map(Number);
  const wall = Date.UTC(y, m - 1, d, hh, mm);
  const candidates = [...new Set([offsetAt(wall - DAY), offsetAt(wall + DAY)])].map((o) => wall - o).sort((a, b) => a - b);
  const exact = candidates.find((c) => wallOf(c) === wall);
  return at(exact ?? wall - offsetAt(wall - DAY));
}

/** «AAAA-MM-GG» del giorno di Roma di un istante. */
export function romeDay(d: Date): string {
  const p = romeParts(d);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

/** «7:30», ora di Roma. */
export function romeClock(d: Date): string {
  const p = romeParts(d);
  return `${p.hour}:${String(p.minute).padStart(2, '0')}`;
}

/** «40 min», «2 h», «2 h 30». */
export function minutesText(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m === 0 ? `${h} h` : `${h} h ${String(m).padStart(2, '0')}`;
}

// ── Testi della risposta (chat e sito leggono gli stessi) ────────────────────

const FIELD_NAME: Record<OvenField, string> = {
  capacityLoads: 'infornate che il forno cuoce insieme',
  piecesPerLoad: 'pezzi per infornata',
  prepMinutes: 'preparazione',
  restMinutes: 'riposo o lievitazione',
  bakeMinutes: 'cottura',
};

/** «lievitazione 90 min», «20 pezzi per infornata», «il forno cuoce 2 infornate insieme». */
export function givenText(field: OvenField, value: number): string {
  switch (field) {
    case 'capacityLoads': return `il forno cuoce ${value} ${value === 1 ? 'infornata' : 'infornate'} insieme`;
    case 'piecesPerLoad': return `${value} pezzi per infornata`;
    case 'prepMinutes': return `preparazione ${minutesText(value)}`;
    case 'restMinutes': return value === 0 ? 'nessun riposo' : `riposo o lievitazione ${minutesText(value)}`;
    case 'bakeMinutes': return `cottura ${minutesText(value)}`;
  }
}

/**
 * La domanda per il primo dato che manca. Dice subito che la risposta vale solo per questa simulazione e che il
 * salvataggio per i lavori futuri è un passo a parte.
 */
export function ovenQuestionText(field: OvenField, recipeName: string): string {
  const what = recipeName.toLowerCase();
  const asked: Record<OvenField, string> = {
    capacityLoads: 'Quante infornate cuoce insieme il forno?',
    piecesPerLoad: `Quanti pezzi di ${what} entrano in un'infornata?`,
    prepMinutes: `Quanto dura la preparazione (impasto e formatura) di ${what}? Scrivimi i minuti.`,
    restMinutes: `Quanto dura il riposo o la lievitazione di ${what} prima di infornare? Scrivimi i minuti (0 se non c'è).`,
    bakeMinutes: `Quanti minuti di cottura per un'infornata di ${what}?`,
  };
  return `Per rispondere mi manca un dato: ${FIELD_NAME[field]}. ${asked[field]} Vale solo per questa simulazione: dopo ti chiedo se salvarlo per i prossimi lavori.`;
}

export { FIELD_NAME as OVEN_FIELD_NAME };

// ── La risposta: ingredienti e orario su due righe, poi il conto a ritroso ───

export interface OvenAnswerInput {
  recipeName: string;
  pieces: number;
  /** Da dove vengono i pezzi: detti nella domanda, o il piano del giorno (con le sue dosi). */
  source: { kind: 'asked' } | { kind: 'plan'; batches: number };
  target: Date;
  schedule: OvenSchedule;
  process: { prepMinutes: number; restMinutes: number; bakeMinutes: number };
  /** Riga degli ingredienti, già scritta da chi ha fatto il conto (simulation.ts): il forno non la tocca. */
  ingredients: string;
  /** Dati detti in chat per questa sola simulazione. */
  given: Partial<Record<OvenField, number>>;
  /** «di oggi, lunedì 7 dicembre», «di domani, martedì 8 dicembre». */
  ofDay: (iso: string) => string;
}

const span = (a: Date, b: Date) => `${romeClock(a)}–${romeClock(b)}`;

export function ovenAnswerLines(x: OvenAnswerInput): string[] {
  const s = x.schedule;
  const targetDay = romeDay(x.target);
  const when = (d: Date) => (romeDay(d) === targetDay ? romeClock(d) : `${romeClock(d)} ${x.ofDay(romeDay(d))}`);
  const name = x.recipeName;
  const source = x.source.kind === 'plan'
    ? `${x.pieces} pezzi, dal piano ${x.ofDay(targetDay)} (${String(x.source.batches).replace('.', ',')} ${x.source.batches === 1 ? 'dose' : 'dosi'})`
    : `${x.pieces} pezzi, come mi hai scritto`;
  const lines = [`${name} per le ${romeClock(x.target)} ${x.ofDay(targetDay)}: ${source}.`, `Ingredienti: ${x.ingredients}`];

  const startDay = romeDay(s.startBy);
  // Giorni di calendario fra l'avvio e il ritiro: il riposo arriva a 3 giorni e la preparazione a 2.
  const daysBefore = Math.round((Date.parse(`${targetDay}T12:00:00Z`) - Date.parse(`${startDay}T12:00:00Z`)) / DAY);
  const before = daysBefore === 1 ? ': il giorno prima del ritiro' : daysBefore > 1 ? `: ${daysBefore} giorni prima del ritiro` : '';
  if (s.feasible) {
    lines.push(`Orario: sì, se inizi la preparazione entro le ${romeClock(s.startBy)} ${x.ofDay(startDay)}${before}.`);
    if (s.readyIfStartingNow) {
      const ready = s.readyIfStartingNow;
      lines.push('Se inizi adesso, l’ultima infornata esce alle ' + romeClock(ready) + ' ' + x.ofDay(romeDay(ready)) + '.');
    }
  } else {
    lines.push(`Orario: no. Per le ${romeClock(x.target)} la preparazione doveva iniziare entro le ${romeClock(s.startBy)} ${x.ofDay(startDay)}${before}.`);
    if (s.readyIfStartingNow) {
      const ready = s.readyIfStartingNow;
      lines.push(`Prima alternativa calcolabile: iniziando adesso, l'ultima infornata esce alle ${romeClock(ready)} ${x.ofDay(romeDay(ready))}.`);
    }
  }

  const last = x.pieces - (s.loads - 1) * s.piecesPerLoad;
  const loadsText = `${s.loads} ${s.loads === 1 ? 'infornata' : 'infornate'} da ${s.piecesPerLoad} pezzi${s.loads > 1 && last < s.piecesPerLoad ? `, l'ultima da ${last}` : ''}`;
  const capacityText = s.capacityLoads === 1 ? 'il forno ne cuoce una alla volta' : `il forno ne cuoce ${s.capacityLoads} insieme`;
  const roundsText = s.rounds.length <= 3
    ? s.rounds.map((r) => span(r.start, r.end)).join(', ').replace(/, ([^,]*)$/u, ' e $1')
    : `dalle ${romeClock(s.rounds[0].start)} alle ${romeClock(s.rounds[s.rounds.length - 1].end)}`;
  lines.push(`• ${loadsText}; ${capacityText}: ${s.rounds.length} ${s.rounds.length === 1 ? 'giro' : 'giri'} di forno da ${minutesText(x.process.bakeMinutes)}, ${roundsText}.`);
  const back = [`cottura dalle ${when(s.firstBake)}`];
  if (x.process.restMinutes > 0) back.push(`riposo o lievitazione ${minutesText(x.process.restMinutes)} dalle ${when(s.restStart)}`);
  if (x.process.prepMinutes > 0) back.push(`preparazione ${minutesText(x.process.prepMinutes)} dalle ${when(s.startBy)}`);
  lines.push(`• A ritroso: ${back.join(', ')}.`);

  const shift = Math.round((s.startByIgnoringOven.getTime() - s.startBy.getTime()) / MIN);
  for (const o of s.overlaps) lines.push(`• Forno già occupato dalle ${when(o.start)} alle ${when(o.end)} (${o.label}).`);
  if (s.overlaps.length > 0) {
    lines.push(s.readyAt.getTime() < x.target.getTime()
      ? `• Le infornate finiscono alle ${romeClock(s.readyAt)}, prima dell'occupazione: l'avvio anticipa di ${minutesText(shift)}.`
      : `• Le infornate vanno prima dell'occupazione: l'avvio anticipa di ${minutesText(shift)}.`);
  }
  const said = OVEN_FIELDS.filter((f) => x.given[f] !== undefined).map((f) => givenText(f, x.given[f]!));
  if (said.length > 0) lines.push(`• Detto ora, solo per questa simulazione: ${said.join(', ')}.`);
  lines.push('Per il forno conto tutto il tempo di preparazione, anche se hai già dei semilavorati pronti.');
  lines.push('È una simulazione: non prenoto il forno e non prometto la consegna al cliente.');
  return lines;
}
