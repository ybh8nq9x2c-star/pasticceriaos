import type { InterpretContext, Outcome } from './interpret';
import { buildFrame, type Frame, type Pending, type RecipeItem, type RecipeRef } from './frames';
import { findClocks, findDates, fold, formatDate, nearWord, negativeAmount, sameWord, tokenize, unitOf } from './language';

type Job = Extract<Frame, { kind: 'booking' | 'check' | 'plan' | 'produced' }>;
type Context = InterpretContext;
const read = (actionId: string, payload: Record<string, unknown>): Outcome => ({ type: 'read', draft: { actionId, payload } });
const preview = (actionId: string, payload: Record<string, unknown>, notes: string[] = []): Outcome =>
  ({ type: 'write', draft: { actionId, payload }, frame: { kind: 'direct' }, notes });
const explain = (said: string): Outcome => ({ type: 'unknown', said, explained: true });
const words = (s: string) => fold(s).split(/[^\p{L}\d]+/u).filter(Boolean);

// Usiamo lo stesso separatore delle migliaia e le stesse unità del parser
// generale, anche quando si risponde a una domanda con un solo numero.
const normalized = (text: string) => fold(text).replace(/[.!]+$/u, '').replace(
  /(\d+(?:\.\d{3})*) (\p{L}+)\b/gu, (phrase, amount, unit) => {
    const info = unitOf(unit);
    if (!info) return phrase;
    const n = tokenize(amount)[0]?.value;
    if (n === undefined || !Number.isSafeInteger(n)) return phrase;
    return n + ' ' + (info.kind === 'batch' ? 'dosi' : unit);
  });

// Una coincidenza parziale suggerisce una scelta. Solo il nome completo
// (anche al plurale) può entrare direttamente in una bozza.
function match(name: string, recipes: RecipeRef[]) {
  const spoken = words(name);
  const exact = recipes.filter(r => {
    const parts = words(r.name);
    return parts.length === spoken.length && parts.every((w, i) => sameWord(w, spoken[i]));
  });
  if (exact.length) return { exact: exact.length === 1 ? exact[0] : null, options: exact };
  const relevant = spoken.length > 1 ? spoken.filter(w => !['torta', 'di', 'alla', 'al'].includes(w)) : spoken;
  const options = recipes.filter(r => relevant.length && relevant.every(w => words(r.name).some(p => sameWord(w, p) || nearWord(w, p))));
  return { exact: null, options };
}

function item(name: string, amount: number, unit: RecipeItem['unit'], ctx: Context): RecipeItem {
  const found = match(name, ctx.catalog.recipes).exact;
  return { amount, unit, recipeId: found?.id ?? '', ...(found ? {} : { unresolvedName: name }) };
}

// Il nome incerto non deve diventare la prima riga del piano. Si tiene
// tutto il quadro, incluse le altre righe, fino all'ultima risposta.
function complete(frame: Job, ctx: Context, coverage = false): Outcome {
  for (const [index, row] of frame.items.entries()) {
    if (!row.unresolvedName) continue;
    const { options } = match(row.unresolvedName, ctx.catalog.recipes);
    const labels = options.slice(0, 3).map((r, i) => ({ label: (i + 1 + ' ' + r.name).slice(0, 20), value: r.name }));
    const date = 'date' in frame && frame.date ? ' per ' + formatDate(frame.date, ctx.today) : '';
    const unit = row.unit === 'batches' ? (row.amount === 1 ? 'dose' : 'dosi')
      : row.unit === 'portions' ? 'porzioni' : row.unit === 'container' ? row.containerLabel : (row.amount === 1 ? 'pezzo' : 'pezzi');
    const what = row.amount + ' ' + unit + ' di «' + row.unresolvedName + '»' + date;
    return {
      type: 'ask', notes: [],
      question: what + '. ' + (labels.length === 1 ? 'Intendi «' + labels[0].value + '»?'
        : labels.length ? 'Quale ricetta intendi? ' + labels.map(l => l.value).join(' · ')
          : 'Non trovo questo prodotto. Qual è il nome della ricetta in BakeryOS?'),
      pending: { field: coverage ? 'workshop_coverage' : 'workshop_recipe', frame, index, options: labels },
    };
  }
  if (coverage) {
    return read('production.coverage', { items: frame.items.map(i => ({ recipeId: i.recipeId, batches: i.amount })) });
  }
  if (frame.kind === 'plan') {
    const index = frame.items.findIndex(i => i.unit === 'container' || (i.unit === 'batches' && (i.amount ?? 0) > 999));
    if (index >= 0) {
      const row = frame.items[index];
      const name = ctx.catalog.recipes.find(r => r.id === row.recipeId)?.name;
      const reason = row.unit === 'container' ? 'Non so convertire ' + row.amount + ' ' + row.containerLabel
        : 'Hai indicato ' + row.amount + ' dosi, una quantità insolita';
      return { type: 'ask', notes: [], question: reason + '. Per ' + name + ' indica il numero di dosi o di pezzi.',
        pending: { field: 'workshop_amount', frame, index } };
    }
  }
  return buildFrame(frame, ctx.catalog);
}

export function answerWorkshop(pending: Pending, reply: string, ctx: Context): Outcome | null {
  const frame = structuredClone(pending.frame);
  const answer = normalized(reply);
  const options = pending.options ?? [];
  const selected = options.find((opt, i) => fold(opt.value) === answer || fold(opt.label) === answer
    || (pending.field !== 'workshop_portions' && String(i + 1) === answer))
    ?? (options.length === 1 && /^(?:si|esatto|confermo)$/u.test(answer) ? options[0] : undefined);
  if (pending.field === 'workshop_oven' && frame.kind === 'oven') {
    let pieces: number | null = null;
    if (frame.asking === 'pieces') {
      const count = /^([1-9]\d{0,5})(?: pezzi| pz)?$/u.exec(answer);
      if (!count || Number(count[1]) > 100_000) return null;
      pieces = Number(count[1]);
    }
    const recipeId = frame.asking === 'recipe' ? match(selected?.value ?? answer, ctx.catalog.recipes).exact?.id : frame.recipeId;
    if (!ctx.catalog.recipes.some(r => r.id === recipeId)) return null;
    return read('production.oven_check', { recipeId, date: frame.date, time: frame.time, pieces, batches: null, fromClarification: true });
  }
  if (frame.kind !== 'plan' && frame.kind !== 'produced' && frame.kind !== 'booking' && frame.kind !== 'check') return null;
  const row = frame.items[pending.index ?? 0];
  if (!row) return null;
  if (pending.field === 'workshop_portions' && frame.kind === 'booking' && row.amount && row.unit === 'portions') {
    if ((selected && selected === options[0]) || /^(?:una|uno|1|una torta|un pezzo|1 (?:torta|pezzo|pz))$/u.test(answer)) {
      row.portionsPerPiece = row.amount;
      row.amount = 1;
    } else if (!selected || selected !== options[1]) return null;
    row.unit = 'pieces';
  } else if (pending.field === 'workshop_date' && frame.kind === 'booking') {
    const dates = findDates(tokenize(reply), ctx.today);
    if (dates.length !== 1 || dates[0].past || /[?]|\b(?:prenota|piano|ritiri|non|se|forse)\b/u.test(answer)) return null;
    frame.date = dates[0].iso;
    frame.time = findClocks(tokenize(reply))[0]?.time ?? null;
  } else if (pending.field === 'workshop_amount' && frame.kind === 'plan') {
    const revised = /^([1-9]\d{0,5}) (dos[ei]|pezz[oi]|pz)$/u.exec(answer);
    if (!revised || (revised[2].startsWith('dos') && Number(revised[1]) > 999)) return null;
    row.amount = Number(revised[1]);
    row.unit = revised[2].startsWith('dos') ? 'batches' : 'pieces';
    delete row.containerLabel;
  } else if (pending.field === 'workshop_trays' && frame.kind === 'booking' && row.unit === 'container') {
    const total = /^([1-9]\d{0,5})(?: pezz[oi]| pz)?( per teglia| a teglia| ciascuna| l['’]una)?$/u.exec(answer);
    if (!total || !row.amount) return null;
    const pieces = Number(total[1]) * (total[2] ? row.amount : 1);
    if (!Number.isSafeInteger(pieces) || pieces > 1_000_000) return null;
    row.amount = pieces;
    row.unit = 'pieces';
    delete row.containerLabel;
  } else if (pending.field === 'workshop_recipe' || pending.field === 'workshop_coverage') {
    const found = match(selected?.value ?? answer, ctx.catalog.recipes).exact;
    if (!found || !row.unresolvedName) return null;
    row.recipeId = found.id;
    delete row.unresolvedName;
  } else return null;
  if (frame.items.some(i => i.recipeId && !ctx.catalog.recipes.some(r => r.id === i.recipeId))) return null;
  return complete(frame, ctx, pending.field === 'workshop_coverage');
}

const dateOf = (s: string, ctx: Context) => findDates(tokenize(s), ctx.today)[0]?.iso;
const asName = (s: string) => s.replace(/^\p{L}/u, c => c.toLocaleUpperCase('it-IT'));

function productionRequest(s: string, ctx: Context, question = false): Outcome | null {
  const oven = /^(?:(?:per )?(\w+) )?(?:il )?forno quando (?:e |sara )?libero(?: (\w+))?$/u.exec(s)
    ?? /^(?:(?:per )?(\w+) )?quando (?:e |sara )?libero (?:il )?forno(?: (\w+))?$/u.exec(s);
  if (oven && (!oven[1] && !oven[2] || dateOf(s, ctx))) {
    return read('production.oven_availability', { date: dateOf(s, ctx) ?? ctx.defaultDay ?? ctx.today });
  }
  const deadline = /^(?:per (\w+) )?riesco a consegnare (?:la |le |il |i )?([\p{L} ]+) per le (\d{1,2}[:.]\d\d)$/u.exec(s);
  if (deadline && !/\be\b/u.test(deadline[2]) && !dateOf(deadline[2], ctx) && (!deadline[1] || dateOf(deadline[1], ctx))) {
    const { exact: recipe, options } = match(deadline[2], ctx.catalog.recipes);
    const time = findClocks(tokenize(s))[0]?.time;
    if (!time) return explain('Per che ora vuoi consegnare?');
    const date = dateOf(s, ctx) ?? null;
    if (!recipe) {
      const names = options.slice(0, 3).map((r, i) => ({ label: (i + 1 + ' ' + r.name).slice(0, 20), value: r.name }));
      return { type: 'ask', notes: [],
        question: 'Per la consegna alle ' + time + ', quale ricetta intendi per «' + deadline[2] + '»? '
          + (names.length ? names.map(n => n.value).join(' · ') : 'Scrivi il nome del ricettario.'),
        pending: { field: 'workshop_oven', frame: { kind: 'oven', asking: 'recipe', date, time, name: deadline[2] }, options: names } };
    }
    return read('production.oven_check', { recipeId: recipe.id, date, time, pieces: null, batches: null });
  }
  const missing = /^(?:che |che cosa |cosa )?(?:mi |ci )?manca per (\d+(?:[.,]\d+)?) dosi di ([\p{L} ]+)$/u.exec(s);
  if (missing) {
    const n = Number(missing[1].replace(',', '.'));
    if (!(n > 0 && n <= 999)) return explain('Quante dosi vuoi verificare? Posso calcolare le scorte per un massimo di 999 dosi alla volta.');
    return complete({ kind: 'check', date: ctx.today, simulationOnly: true, items: [item(missing[2], n, 'batches', ctx)] }, ctx, true);
  }
  const more = /^(oggi|domani|dopodomani) (?:anche|aggiungendo) (\d+) ([\p{L} ]+?),? (?:gli ingredienti ci sono|bastano gli ingredienti|abbiamo gli ingredienti)$/u.exec(s);
  if (more) return complete({ kind: 'check', date: dateOf(s, ctx)!, simulationOnly: true, existing: 'add',
    items: [item(more[3], Number(more[2]), 'pieces', ctx)] }, ctx);
  const planStatus = /^(?:il )?piano di (oggi|domani|dopodomani) e a posto$/u.exec(s);
  if (planStatus) return read('production.plan_view', { date: dateOf(s, ctx)! });
  if (question) return null;
  const actual = /^(?:ne )?sono uscit[ei] (\d+) (?:invece|anziche) (?:di )?(\d+)$/u.exec(s);
  if (actual) return preview('production.output_actual', { obtained: Number(actual[1]), expected: Number(actual[2]) });
  const result = /^(?:(?:ho|abbiamo) )?(?:appena )?sfornat[aoie] (\d+) (?:pezzi di )?([\p{L} ]+)$/u.exec(s);
  if (result && !/\b(?:pezzi|pz|kg|g|l|ml|dosi|teglie|su|invece|e|con|alle|oggi|ieri|domani|previst\w*)\b/u.test(result[2])) {
    const row = item(result[2], Number(result[1]), 'pieces', ctx);
    if (row.unresolvedName) return complete({ kind: 'produced', items: [row] }, ctx);
  }
  const copy = /^(?:il )?piano di (domani|dopodomani) come oggi (?:ma )?(?:senza|tranne) (?:le |i |la |il )?([\p{L} ]+)$/u.exec(s);
  if (copy) return preview('production.plan_set', { planDate: dateOf(copy[1], ctx), items: [], copy: { source: ctx.today, exclude: copy[2] } });
  const plan = /^(?:il )?piano di (oggi|domani|dopodomani): (.+)$/u.exec(s);
  if (plan) {
    const parts = plan[2].split(/, +| e (?=\d)/u);
    if (parts.length < 2) return null;
    const items: RecipeItem[] = [];
    for (const part of parts) {
      const row = /^(\d+(?:[.,]\d+)?) ([\p{L} ]+)$/u.exec(part);
      if (!row) return null;
      const word = row[2].split(' ')[0];
      const stated = unitOf(word);
      const name = stated ? row[2].slice(word.length).trim().replace(/^di /u, '') : row[2];
      if (!name) return explain('Quale prodotto intendi per «' + part + '»?');
      const unit = !stated || stated.unit === 'pz' ? 'pieces' : stated.kind === 'batch' ? 'batches'
        : stated.kind === 'portion' ? 'portions' : 'container';
      const entry = item(name, Number(row[1].replace(',', '.')), unit, ctx);
      if (unit === 'container') entry.containerLabel = word;
      items.push(entry);
    }
    return complete({ kind: 'plan', date: dateOf(plan[1], ctx)!, items }, ctx);
  }
  return null;
}

function bookingRequest(s: string, ctx: Context): Outcome | null {
  const stated = /\b(?:\d{1,2} (?:gennaio|febbraio|marzo|aprile|maggio|giugno|luglio|agosto|settembre|ottobre|novembre|dicembre)|\d{1,2}\/\d{1,2}(?:\/\d{2,4})?|\d{4}-\d\d-\d\d)\b/u.exec(s);
  if (stated && /\b(?:prenot\w*|ritir\w*|piano)\b/u.test(s) && !dateOf(stated[0], ctx)) {
    const question = 'La data «' + stated[0] + '» non esiste. Per quale giorno?';
    const request = /^prenota (?:una|un|1) ([\p{L} ]+) per (?:il )?/u.exec(s);
    if (!request || s !== request[0] + stated[0]) return explain(question);
    return { type: 'ask', notes: [], question, pending: { field: 'workshop_date',
      frame: { kind: 'booking', customer: null, date: null, time: null, items: [item(request[1], 1, 'pieces', ctx)] } } };
  }
  if (/^(?:la |il )?[\p{L} ]+ passa da \d+ a \d+ (?:porzioni|pezzi)$/u.test(s)) {
    return explain('Da qui posso spostare il ritiro. Per cambiare la quantità apri Prenotazioni nell’app e controlla la voce con il cliente. La prenotazione resta invariata.');
  }
  if (/^(?:ne prende|ne ritira|ritira) \d+ (?:su|di) \d+(?:,? (?:e )?il resto .+)?$/u.test(s)) {
    return explain('BakeryOS gestisce il ritiro dell’intera prenotazione. Il ritiro parziale non si può registrare. La prenotazione resta aperta.');
  }
  const missed = /^(?:(?:la |il )?cliente )?([\p{L}' -]+) non viene piu$/u.exec(s);
  if (missed) return preview('bookings.set_status', { customerName: asName(missed[1]), status: 'cancelled', missedPickup: true });
  const delivered = /^segna (?:la )?prenotazione (?:di|a nome) ([\p{L}' -]+) (?:come )?(?:consegnata|ritirata)$/u.exec(s);
  if (delivered) return preview('bookings.set_status', { customerName: asName(delivered[1]), status: 'delivered' });
  const pickedUp = /^([\p{L}' -]+) ha ritirato (?:la |il |le |i |gli )([\p{L}' -]+)$/u.exec(s);
  if (pickedUp && !/\b(?:prenotazione|ordine)\b/u.test(pickedUp[2])) {
    return preview('bookings.set_status', { customerName: asName(pickedUp[1]), status: 'delivered', product: pickedUp[2] });
  }
  const assign = /^collega ["“«]([^"»”]+)["”»] alla ricetta ([\p{L}' -]+)$/u.exec(s);
  if (assign) {
    const { exact, options } = match(assign[2], ctx.catalog.recipes);
    const recipe = exact ?? (options.length === 1 ? options[0] : null);
    if (!recipe) return explain('Quale ricetta intendi per «' + assign[2] + '»? ' + options.slice(0, 3).map(r => r.name).join(' · '));
    return preview('bookings.assign_recipe', { description: assign[1], recipeId: recipe.id, until: null });
  }
  const portions = /^prenota (?:(una|un|\d+) )?([\p{L} ]+?) (?:da )?(\d+) porzioni per (\w+)(?: alle (\d{1,2}(?::\d\d)?))?(?: a nome ([\p{L}' -]+))?$/u.exec(s);
  if (portions && dateOf(portions[4], ctx)) {
    const [, count, name, size, day, hour, customer] = portions;
    const time = findClocks(tokenize(s))[0]?.time ?? null;
    if (hour && !time) return explain('A che ora è il ritiro? Indica un orario valido.');
    if (!Number(size) || count === '0') return explain('Quanti pezzi vuoi prenotare e per quante porzioni ciascuno?');
    const row = item(name, Number(size), 'portions', ctx);
    if (count && /\bda \d+ porzioni\b/u.test(s)) {
      row.amount = count.startsWith('un') ? 1 : Number(count);
      row.unit = 'pieces';
      row.portionsPerPiece = Number(size);
    } else if (count && Number(count) > 1) {
      return explain('Le ' + size + ' porzioni sono per ciascun pezzo o in tutto? Scrivi quanti pezzi e da quante porzioni ciascuno.');
    }
    return complete({ kind: 'booking', customer: customer ? asName(customer) : null,
      date: dateOf(day, ctx)!, time, items: [row] }, ctx);
  }
  const correction = /^(?:prenota )?(?:una )?([\p{L} ]+) per \w+,? anzi (?:no )?(\w+),? anzi (\d+) porzioni$/u.exec(s);
  if (correction && dateOf(correction[2], ctx)) return complete({ kind: 'booking', customer: null,
    date: dateOf(correction[2], ctx)!, time: null, items: [item(correction[1], Number(correction[3]), 'portions', ctx)] }, ctx);
  const trays = /^(?:prenota )?(\d+) tegli[ae] di ([\p{L} ]+) per (\w+)(?: mattina| pomeriggio)?$/u.exec(s);
  if (trays && dateOf(trays[3], ctx)) {
    const row = item(trays[2], Number(trays[1]), 'container', ctx);
    row.containerLabel = 'teglie';
    const frame: Job = { kind: 'booking', date: dateOf(trays[3], ctx)!, customer: null, time: null, items: [row] };
    return { type: 'ask', notes: [], question: 'Per ' + trays[1] + ' teglie di ' + trays[2] + ', quanti pezzi in tutto? Indica il totale per la prenotazione.',
      pending: { field: 'workshop_trays', frame, index: 0 } };
  }
  return null;
}

/** Regole sul testo originale: non accettare risposte isolate o frasi riferite come nuovi comandi. */
export function workshopIntent(text: string, ctx: InterpretContext): Outcome[] | null {
  const s = normalized(text);
  if (!s || s.length > 500 || /\b(?:se|forse|vorrei|dice|diceva|annulla|mai|oppure)\b|[\n;]/u.test(s)) return null;
  if (/\bnon\b/u.test(s) && !s.endsWith(' non viene piu')) return null;
  if (/^(?:(?:ho |abbiamo )?(?:sfornat[oaie]|prodott[oaie]|fatt[oaie])|(?:il )?piano di|prenota|pianifica|prepara|fammi|ne sono uscit[ei])\b/u.test(s)
      && !/\banzi\b/u.test(s) && negativeAmount(tokenize(s))) {
    return [explain('Hai indicato una quantità negativa. Quanti pezzi o dosi intendevi?')];
  }
  const excessive = /^(?:fammi|pianifica|prepara|piano (?:di )?\w+:?) (\d{4,}) dosi\b/u.exec(s);
  if (excessive) {
    const question = 'Hai scritto ' + excessive[1] + ' dosi. È una quantità insolita. Intendevi pezzi oppure un altro numero di dosi?';
    const name = s.slice(excessive[0].length).trim().replace(/^di /u, '').replace(/ (?:per )?(?:oggi|domani|dopodomani)$/u, '');
    if (!/^[\p{L} ]+$/u.test(name)) return [explain(question)];
    return [{ type: 'ask', question, notes: [], pending: { field: 'workshop_amount',
      frame: { kind: 'plan', date: dateOf(s, ctx) ?? ctx.defaultDay ?? ctx.today, items: [item(name, Number(excessive[1]), 'batches', ctx)] } } }];
  }
  const result = s.endsWith('?') ? productionRequest(s.slice(0, -1), ctx, true)
    : productionRequest(s, ctx) ?? bookingRequest(s, ctx);
  return result ? [result] : null;
}
