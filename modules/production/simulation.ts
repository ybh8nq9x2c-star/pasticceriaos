// =============================================================================
// modules/production/simulation.ts — «Cosa riesco a produrre domani?»
//
// Simulazione PURA di un piano non salvato: nessun database, nessun modello.
// Stessa funzione in chat (Telegram, e WhatsApp con lo stesso motore) e nella
// pagina dell'app, che la ricalcola a ogni tocco senza tornare al server.
//
//   1. Righe: pezzi → dosi intere con la resa della ricetta, oppure con una resa
//      valida SOLO per la simulazione (la ricetta non cambia). Se per quel giorno
//      c'è già una bozza, le quantità chieste si sommano o sostituiscono quelle
//      del piano: lo decide la persona, mai il calcolo.
//   2. Fabbisogno CONGIUNTO: le ricette che condividono un ingrediente si contano
//      insieme (`sumRequirements`, precisione piena), poi il confronto con il
//      saldo REGISTRATO. Un saldo mai registrato resta sconosciuto, non zero.
//   3. Suggerimento: quante dosi di una riga stanno nel saldo tenendo ferme le
//      altre (stessa tolleranza dei float della copertura: 1,4 − 0,9 non perde
//      la seconda crostata).
//   4. Ciò che il calcolo NON prova resta detto accanto alla decisione: merce in
//      arrivo (mai sommata al saldo), altri piani aperti, saldi sconosciuti,
//      rese di sola simulazione, forno e personale.
//
// Le frasi italiane nascono qui, dagli stessi numeri, per chat e app: la stessa
// domanda ha la stessa risposta nei due canali.
// =============================================================================

import type { UnitOfMeasure } from '@/lib/database.types';
import { formatQuantityFull, unitConversionFactor } from '@/lib/units';
import { QUANTITY_EPS as EPS, sumRequirements, type RecipeBomForReq } from './requirements';

export interface SimRecipe extends RecipeBomForReq {
  name: string;
  /** Pezzi per dose dichiarati in ricetta (resa in pezzi). null = resa non dichiarata. */
  piecesPerBatch: number | null;
}

/** Una riga chiesta: in pezzi oppure in dosi. */
export interface SimRequest {
  recipeId: string;
  /** Pezzi chiesti. null = la richiesta è in dosi (`batches`). */
  pieces: number | null;
  /** Dosi chieste quando `pieces` è null. */
  batches: number | null;
  /** Resa usata SOLO per questa simulazione (pezzi per dose): la ricetta resta com'è. */
  yieldOverride?: number | null;
}

export interface SimPlan {
  id: string;
  status: 'draft' | 'in_progress' | 'completed' | 'cancelled';
  updatedAt: string;
  items: { recipeId: string; batchCount: number; notes?: string | null }[];
}

export interface SimIncoming {
  ingredientId: string;
  orderId: string;
  /** Residuo (ordinato − ricevuto) nell'unità di magazzino. */
  quantity: number;
  expectedDate: string | null;
  supplierName: string | null;
}

/** Tutto ciò che la simulazione legge: serializzabile, viaggia anche verso la pagina. */
export interface SimWorld {
  /** Giorno simulato (YYYY-MM-DD). */
  date: string;
  recipes: SimRecipe[];
  /** Saldi REGISTRATI per ingrediente: assente = mai registrato (sconosciuto, non zero). */
  stock: Record<string, number>;
  /** Merce attesa da ordini aperti con invio attestato: mostrata a parte, mai sommata al saldo. */
  incoming: SimIncoming[];
  /** Ordini aperti con invio non attestato: non sono «in arrivo». */
  unconfirmedIncoming: { ingredientId: string; orderId: string }[];
  /** Consumo degli ALTRI piani aperti (bozza o in corso, da oggi in poi), per ingrediente. */
  committed: Record<string, { quantity: number; dates: string[] }>;
  /** Piano già presente per il giorno simulato. */
  plan: SimPlan | null;
}

export type ExistingMode = 'add' | 'replace';

export interface SimLine {
  recipeId: string;
  recipeName: string;
  /** Dosi intere: è ciò che il piano salva. */
  batches: number;
  /** Pezzi chiesti (null = chiesta in dosi, o riga del piano non nominata). */
  pieces: number | null;
  /** Resa usata: di simulazione se c'è, altrimenti quella della ricetta. */
  piecesPerBatch: number | null;
  yieldSource: 'catalog' | 'simulation' | null;
  /** Pezzi che escono dalle dosi (batches × resa). */
  madePieces: number | null;
  /** Dosi della stessa ricetta già nel piano del giorno, prima della richiesta. */
  before: number | null;
  /** Riga del piano non nominata nella richiesta: resta com'è. */
  untouched: boolean;
}

export interface SimNeedPart { recipeId: string; recipeName: string; batches: number; perBatch: number; quantity: number }

export interface SimNeed {
  ingredientId: string;
  name: string;
  unit: UnitOfMeasure;
  /** Fabbisogno congiunto a precisione piena. */
  required: number;
  parts: SimNeedPart[];
  /** Saldo registrato; null = mai registrato. */
  stock: number | null;
  shortage: number;
  status: 'ok' | 'short' | 'unknown' | 'unit_incompatible';
  incoming: SimIncoming[];
  unconfirmedOrders: number;
  committed: { quantity: number; dates: string[] } | null;
}

export interface SimFit {
  recipeId: string;
  recipeName: string;
  /** Dosi massime di questa riga tenendo ferme le altre, con il saldo registrato. */
  maxBatches: number;
  maxPieces: number | null;
  batches: number;
  /** Ingredienti che la limitano (quelli che oggi mancano). */
  limitedBy: string[];
}

export interface SimResult {
  date: string;
  lines: SimLine[];
  needs: SimNeed[];
  verdict: 'covered' | 'short' | 'unknown';
  /** Riga da ridurre perché il piano stia nel saldo, tenendo ferme le altre. */
  fit: SimFit | null;
}

export type Resolution =
  | { kind: 'lines'; lines: SimLine[] }
  /** Manca la resa di una ricetta chiesta in pezzi: si chiede SOLO quella. */
  | { kind: 'missing_yield'; recipeId: string; recipeName: string; index: number }
  /** C'è già una bozza per il giorno: sommare o sostituire lo decide la persona. */
  | { kind: 'needs_mode'; plan: SimPlan }
  /** Il piano del giorno non è più una bozza: la simulazione non lo riscrive. */
  | { kind: 'plan_locked'; plan: SimPlan }
  | { kind: 'unknown_recipe'; recipeId: string };

const ceilDiv = (pieces: number, perBatch: number) => Math.max(1, Math.ceil(pieces / perBatch - EPS));

/**
 * Righe finali del giorno: pezzi → dosi, poi l'incontro con la bozza esistente. Le dosi sono ASSOLUTE:
 * ripetere la stessa conferma non somma due volte (chi salva scrive queste righe, non un incremento).
 */
export function resolveLines(world: SimWorld, requests: readonly SimRequest[], mode: ExistingMode | null): Resolution {
  const asked = new Map<string, SimLine>();
  for (const [index, r] of requests.entries()) {
    const recipe = world.recipes.find((x) => x.id === r.recipeId);
    if (!recipe) return { kind: 'unknown_recipe', recipeId: r.recipeId };
    const override = r.yieldOverride && r.yieldOverride > 0 ? r.yieldOverride : null;
    const perBatch = override ?? recipe.piecesPerBatch;
    let batches: number;
    if (r.pieces !== null) {
      if (perBatch === null) return { kind: 'missing_yield', recipeId: recipe.id, recipeName: recipe.name, index };
      batches = ceilDiv(r.pieces, perBatch);
    } else {
      batches = Math.max(1, Math.round(r.batches ?? 1));
    }
    const prev = asked.get(recipe.id);
    // La stessa ricetta nominata due volte: dosi e pezzi si sommano.
    const pieces = r.pieces !== null ? (prev?.pieces ?? 0) + r.pieces : prev?.pieces ?? null;
    const total = (prev?.batches ?? 0) + batches;
    asked.set(recipe.id, {
      recipeId: recipe.id, recipeName: recipe.name, batches: total, pieces,
      piecesPerBatch: perBatch, yieldSource: override ? 'simulation' : perBatch !== null ? 'catalog' : null,
      madePieces: perBatch !== null ? total * perBatch : null, before: null, untouched: false,
    });
  }

  const plan = world.plan && world.plan.items.length > 0 ? world.plan : null;
  if (!plan) return { kind: 'lines', lines: [...asked.values()] };
  if (plan.status !== 'draft') return { kind: 'plan_locked', plan };
  if (!mode) return { kind: 'needs_mode', plan };

  const lines: SimLine[] = [];
  for (const item of plan.items) {
    const recipe = world.recipes.find((x) => x.id === item.recipeId);
    const ask = asked.get(item.recipeId);
    if (ask) {
      const batches = mode === 'add' ? item.batchCount + ask.batches : ask.batches;
      const madePieces = ask.piecesPerBatch !== null ? batches * ask.piecesPerBatch : null;
      // Sommate al piano, le righe si leggono per quello che esce in tutto (pezzi se la resa li dà).
      const pieces = mode === 'add' ? madePieces : ask.pieces;
      lines.push({ ...ask, batches, pieces, before: item.batchCount, madePieces });
      asked.delete(item.recipeId);
    } else {
      const perBatch = recipe?.piecesPerBatch ?? null;
      lines.push({
        recipeId: item.recipeId, recipeName: recipe?.name ?? 'Ricetta', batches: item.batchCount, pieces: null,
        piecesPerBatch: perBatch, yieldSource: perBatch !== null ? 'catalog' : null,
        madePieces: perBatch !== null ? item.batchCount * perBatch : null, before: item.batchCount, untouched: true,
      });
    }
  }
  // Righe nuove dopo quelle del piano, nell'ordine in cui sono state dette.
  for (const ask of asked.values()) lines.push(ask);
  return { kind: 'lines', lines };
}

/** Fabbisogno congiunto, confronto con il saldo, suggerimento. */
export function simulate(world: SimWorld, lines: readonly SimLine[]): SimResult {
  const used = lines.filter((l) => l.batches > 0);
  const recipes = used.map((l) => world.recipes.find((r) => r.id === l.recipeId)).filter((r): r is SimRecipe => !!r);
  const batchByRecipe = new Map(used.map((l) => [l.recipeId, l.batches]));
  const sums = sumRequirements(recipes, batchByRecipe);

  const needs: SimNeed[] = sums.map((s) => {
    const parts: SimNeedPart[] = [];
    for (const l of used) {
      const recipe = recipes.find((r) => r.id === l.recipeId);
      if (!recipe) continue;
      const [one] = sumRequirements([recipe], new Map([[recipe.id, 1]])).filter((x) => x.ingredientProductId === s.ingredientProductId);
      if (!one || one.required <= 0) continue;
      parts.push({ recipeId: l.recipeId, recipeName: l.recipeName, batches: l.batches, perBatch: one.required, quantity: one.required * l.batches });
    }
    const stock = Object.prototype.hasOwnProperty.call(world.stock, s.ingredientProductId) ? world.stock[s.ingredientProductId] : null;
    const gap = stock === null ? 0 : s.required - Math.max(stock, 0);
    const shortage = gap > EPS ? gap : 0;
    const status: SimNeed['status'] = s.excluded.length > 0 ? 'unit_incompatible' : stock === null ? 'unknown' : shortage > 0 ? 'short' : 'ok';
    return {
      ingredientId: s.ingredientProductId, name: s.ingredientName, unit: s.unit, required: s.required, parts, stock, shortage, status,
      incoming: world.incoming.filter((i) => i.ingredientId === s.ingredientProductId),
      unconfirmedOrders: new Set(world.unconfirmedIncoming.filter((u) => u.ingredientId === s.ingredientProductId).map((u) => u.orderId)).size,
      committed: world.committed[s.ingredientProductId] ?? null,
    };
  }).sort((a, b) => rank(a) - rank(b) || b.shortage - a.shortage || a.name.localeCompare(b.name));

  const short = needs.filter((n) => n.status === 'short');
  const verdict: SimResult['verdict'] = short.length > 0 ? 'short' : needs.some((n) => n.status !== 'ok') ? 'unknown' : 'covered';
  return { date: world.date, lines: [...lines], needs, verdict, fit: short.length > 0 ? fitOf(used, needs, short) : null };
}

const rank = (n: SimNeed) => (n.status === 'short' ? 0 : n.status === 'unit_incompatible' ? 1 : n.status === 'unknown' ? 2 : 3);

/**
 * La riga da ridurre: l'ultima nominata che usa TUTTI gli ingredienti che mancano (ridurla li risolve tutti),
 * con le dosi massime che stanno nel saldo tenendo ferme le altre righe.
 */
function fitOf(lines: readonly SimLine[], needs: readonly SimNeed[], short: readonly SimNeed[]): SimFit | null {
  for (const line of [...lines].reverse()) {
    if (line.untouched) continue;
    const mine = needs.filter((n) => n.parts.some((p) => p.recipeId === line.recipeId));
    if (!short.every((s) => mine.includes(s))) continue;
    let max = Number.POSITIVE_INFINITY;
    for (const n of mine) {
      if (n.stock === null || n.status === 'unit_incompatible') continue;
      const part = n.parts.find((p) => p.recipeId === line.recipeId)!;
      const others = n.required - part.quantity;
      const fits = Math.floor((Math.max(n.stock, 0) - others + EPS) / part.perBatch);
      max = Math.min(max, Math.max(fits, 0));
    }
    if (!Number.isFinite(max) || max >= line.batches) continue;
    return {
      recipeId: line.recipeId, recipeName: line.recipeName, maxBatches: max,
      maxPieces: line.piecesPerBatch !== null ? max * line.piecesPerBatch : null, batches: line.batches,
      limitedBy: short.map((s) => s.name),
    };
  }
  return null;
}

// ── Parole: le stesse in chat e nell'app ─────────────────────────────────────

/** Una massa o un volume per intero, in g/ml sotto il chilo o il litro: 0,25 kg → «250 g». */
export function amountText(quantity: number, unit: UnitOfMeasure): string {
  if (unit === 'kg' && Math.abs(quantity) < 1 - EPS) return `${formatQuantityFull(quantity * 1000)} g`;
  if (unit === 'l' && Math.abs(quantity) < 1 - EPS) return `${formatQuantityFull(quantity * 1000)} ml`;
  return `${formatQuantityFull(quantity)} ${unit}`;
}

const lower = (name: string) => (name.length > 1 && name[1] === name[1].toUpperCase() ? name : name.charAt(0).toLowerCase() + name.slice(1));

/** Plurale del nome di un prodotto («crostata» → «crostate», «cornetto» → «cornetti»; «brioche» resta). */
export function pieceName(recipeName: string, count: number): string {
  const name = lower(recipeName);
  if (count === 1) return name;
  const [first, ...rest] = name.split(' ');
  let plural = first;
  if (/[cg]a$/u.test(first)) plural = `${first.slice(0, -1)}he`;
  else if (/[^aeiou][cg]ia$/u.test(first)) plural = `${first.slice(0, -2)}e`;
  else if (/a$/u.test(first)) plural = `${first.slice(0, -1)}e`;
  else if (/o$/u.test(first)) plural = `${first.slice(0, -1)}i`;
  return [plural, ...rest].join(' ');
}

/** «Quante brioche ottieni da una dose?»: la sola domanda che manca, nel genere del nome. */
export function yieldQuestion(recipeName: string): string {
  const name = lower(recipeName).split(' ')[0];
  return `${/o$/u.test(name) ? 'Quanti' : 'Quante'} ${pieceName(recipeName, 2)} ottieni da una dose?`;
}

const doses = (n: number) => `${formatQuantityFull(n)} ${n === 1 ? 'dose' : 'dosi'}`;
const joinAnd = (items: string[]) => (items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} e ${items[items.length - 1]}`);

/** Come la persona chiama la riga: in pezzi se li ha detti (o se la resa li dà), altrimenti in dosi. */
export function lineText(line: SimLine): string {
  const pieces = line.pieces ?? (line.untouched ? line.madePieces : null);
  if (pieces !== null) return `${formatQuantityFull(pieces)} ${pieceName(line.recipeName, pieces)}`;
  return `${doses(line.batches)} di ${line.recipeName}`;
}

/** «60 brioche e 3 crostate»: le righe del piano simulato. */
export function subjectText(result: Pick<SimResult, 'lines'>): string {
  return joinAnd(result.lines.filter((l) => l.batches > 0).map(lineText));
}

/** La frase che decide: quanto manca, oppure che basta e che cosa resta. */
export function headlineText(result: SimResult): string {
  const subject = subjectText(result);
  const short = result.needs.filter((n) => n.status === 'short');
  if (short.length > 0) {
    const parts = short.map((n) => `${amountText(n.shortage, n.unit)} di ${lower(n.name)}`);
    const verb = short.length === 1 && /^1 /u.test(parts[0]) ? 'manca' : 'mancano';
    return short.length <= 2
      ? `Per ${subject} ${verb} ${joinAnd(parts)}`
      : `Per ${subject} mancano ${short.length} ingredienti: ${joinAnd(short.map((n) => lower(n.name)))}`;
  }
  const unknown = result.needs.filter((n) => n.status === 'unknown' || n.status === 'unit_incompatible');
  if (unknown.length > 0) {
    return `Per ${subject} non posso dirlo per intero: manca un saldo utilizzabile di ${joinAnd(unknown.map((n) => lower(n.name)))}`;
  }
  if (result.needs.length === 0) return `Per ${subject} la ricetta non ha ingredienti registrati: non posso fare il conto`;
  // Il più stretto: quello che resta di meno rispetto a quanto serve.
  const tight = [...result.needs].sort((a, b) => (a.stock! - a.required) / a.required - (b.stock! - b.required) / b.required)[0];
  const left = tight.stock! - tight.required;
  if (left <= EPS) return `Per ${subject} gli ingredienti bastano, ma di ${lower(tight.name)} non resta nulla: servono ${amountText(tight.required, tight.unit)} e ne hai ${amountText(tight.stock!, tight.unit)}`;
  return `Per ${subject} gli ingredienti bastano; di ${lower(tight.name)} restano ${amountText(left, tight.unit)}`;
}

/** «Tenendo 60 brioche, con il burro che hai oggi ci stanno 2 crostate.» */
export function fitText(result: SimResult): string | null {
  const fit = result.fit;
  if (!fit) return null;
  const others = result.lines.filter((l) => l.recipeId !== fit.recipeId && l.batches > 0).map(lineText);
  const what = `il saldo attuale di ${joinAnd(fit.limitedBy.map(lower))}`;
  const keep = others.length > 0 ? `Tenendo ${joinAnd(others)}, ` : '';
  const amount = fit.maxPieces !== null
    ? `${formatQuantityFull(fit.maxPieces)} ${pieceName(fit.recipeName, fit.maxPieces)}`
    : `${doses(fit.maxBatches)} di ${fit.recipeName}`;
  const one = fit.maxPieces !== null ? fit.maxPieces === 1 : fit.maxBatches === 1;
  const sentence = fit.maxBatches === 0
    ? `con ${what} ${pieceName(fit.recipeName, 2)} non ci stanno`
    : `con ${what} ${one ? 'ci sta' : 'ci stanno'} ${amount}`;
  const text = `${keep}${sentence}.`;
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Merce in arrivo per gli ingredienti che mancano: detta a parte, mai sommata. */
export function incomingText(result: SimResult, dayLabel: (iso: string) => string): string[] {
  const out: string[] = [];
  for (const n of result.needs) {
    if (n.incoming.length === 0 || (n.status !== 'short' && result.verdict === 'short')) continue;
    const total = n.incoming.reduce((s, i) => s + i.quantity, 0);
    const dates = [...new Set(n.incoming.map((i) => i.expectedDate))];
    const when = dates.length === 1 && dates[0] ? `consegna attesa ${dayLabel(dates[0])}` : 'consegna senza data';
    const who = [...new Set(n.incoming.map((i) => i.supplierName).filter(Boolean))];
    out.push(`In arrivo: ${amountText(total, n.unit)} di ${lower(n.name)}, ${when}${who.length === 1 ? ` da ${who[0]}` : ''} (ordine inviato, non ancora ricevuto): non lo conto finché non lo ricevi.`);
  }
  return out;
}

/** Che cosa il calcolo non prova, accanto alla decisione. */
export function limitsText(result: SimResult, dayLabel: (iso: string) => string): string[] {
  const out: string[] = [];
  for (const n of result.needs) {
    if (n.status === 'unknown') out.push(`Non so quanto ${lower(n.name)} hai: il saldo non è mai stato registrato.`);
    if (n.status === 'unit_incompatible') out.push(`${n.name}: una ricetta lo indica in un'unità che non si converte, quindi resta fuori dal conto.`);
    if (n.unconfirmedOrders > 0) out.push(`${n.name}: ${n.unconfirmedOrders === 1 ? 'un ordine ha' : `${n.unconfirmedOrders} ordini hanno`} l'invio da verificare, non lo conto come in arrivo.`);
    if (n.committed && n.committed.quantity > EPS) {
      const days = joinAnd(n.committed.dates.map(dayLabel));
      const after = n.stock === null ? null : n.stock - n.committed.quantity - n.required;
      out.push(`Altri piani aperti (${days}) useranno ${amountText(n.committed.quantity, n.unit)} di ${lower(n.name)}: non li ho tolti dal saldo${after !== null && after < -EPS ? `; se li togli, ne mancano ${amountText(-after, n.unit)}` : ''}.`);
    }
  }
  for (const l of result.lines) {
    if (l.yieldSource === 'simulation' && l.piecesPerBatch !== null) {
      out.push(`Resa di ${l.recipeName} solo per questa simulazione: ${formatQuantityFull(l.piecesPerBatch)} per dose. La ricetta non cambia.`);
    }
  }
  out.push('Conto gli ingredienti: forno, personale e orari non li verifico.');
  return out;
}

/** «Vedi il calcolo»: dosi, fabbisogno congiunto per ingrediente, saldo, poi arrivi e limiti. */
export function calcText(result: SimResult, dayLabel: (iso: string) => string): string[] {
  const lines = result.lines.filter((l) => l.batches > 0).map((l) => {
    const yieldNote = l.piecesPerBatch !== null ? ` da ${formatQuantityFull(l.piecesPerBatch)}${l.yieldSource === 'simulation' ? ' (resa di simulazione)' : ''}` : '';
    const said = l.pieces !== null ? `${formatQuantityFull(l.pieces)} pezzi = ` : '';
    const made = l.madePieces !== null && l.pieces !== null && l.madePieces !== l.pieces ? ` → ne escono ${formatQuantityFull(l.madePieces)}` : '';
    const before = l.before !== null && !l.untouched ? ` (nel piano: ${doses(l.before)})` : l.untouched ? ' (già nel piano, non nominata)' : '';
    return `• ${l.recipeName}: ${said}${doses(l.batches)}${yieldNote}${made}${before}`;
  });
  const needs = result.needs.map((n) => {
    const sum = n.parts.map((p) => `${doses(p.batches)} × ${amountText(p.perBatch, n.unit)}`).join(' + ');
    const total = `${n.parts.length > 1 ? `${sum} = ` : n.parts.length === 1 ? `${sum} = ` : ''}${amountText(n.required, n.unit)}`;
    if (n.status === 'unknown') return `${n.name}: ${total}; saldo mai registrato → non so se basta`;
    if (n.status === 'unit_incompatible') return `${n.name}: ${total} (righe in un'unità non convertibile escluse)`;
    const verdict = n.status === 'short' ? `→ mancano ${amountText(n.shortage, n.unit)}` : ': basta';
    return `${n.name}: ${total}; in magazzino ${amountText(n.stock!, n.unit)} ${verdict}`.replace(' :', ':');
  });
  return [
    `Calcolo per ${dayLabel(result.date)}:`,
    ...lines,
    ...needs,
    ...incomingText({ ...result, verdict: 'covered' }, dayLabel),
    ...limitsText(result, dayLabel),
  ];
}
