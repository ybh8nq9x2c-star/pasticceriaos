// Copertura delle ricette secondo le giacenze registrate: «con gli ingredienti
// che ho che ricette posso fare?», «mi bastano gli ingredienti per la crostata?»,
// «che cosa mi manca per 3 infornate di brioche?». SOLA LETTURA: non apre
// proposte e non tocca nulla. Il confronto fra dosi e scorte avviene dentro
// BakeryOs (modules/production/coverage.ts via production.getRecipeCoverage),
// con la sessione di chi scrive: un id di un'altra pasticceria non trova nulla.
import { z } from 'zod';
import { formatQuantityFull } from '@/lib/units';
import * as production from '@/modules/production/service';
import type { CoverageLine, RecipeCoverage } from '@/modules/production/coverage';
import { formatQty } from '../language';
import { READERS, type ReadAction } from '../contract';

const uuid = z.string().uuid();

/** Che cosa il calcolo NON considera: detto in ogni risposta, non solo nei casi dubbi. */
export const COVERAGE_BASIS =
  'Guardo solo i saldi registrati in magazzino: non tolgo i lotti scaduti né gli ingredienti già impegnati dai piani di produzione aperti.';

const MAX_COVERED = 30;
const MAX_OTHERS = 10;

// Le quantità si arrotondano SOLO qui, nel testo: il calcolo (modules/production/coverage.ts) resta a precisione
// piena. `formatQuantityFull` le scrive per intero (fino a 7 decimali): una mancanza positiva non diventa mai
// «0 kg» e fabbisogno, saldo e mancanza tornano (0,0028 − 0,002 = 0,0008).
const qty = (n: number, unit: string) => `${formatQuantityFull(n)} ${unit}`;
const doses = (n: number) => `${formatQty(n)} ${n === 1 ? 'dose' : 'dosi'}`;
const capped = (names: string[], max: number): string =>
  names.length <= max ? names.join(', ') : `${names.slice(0, max).join(', ')} e altre ${names.length - max}`;

const INCOMPLETE: Record<NonNullable<RecipeCoverage['incompleteReason']>, string> = {
  no_ingredients: 'la ricetta non ha ingredienti registrati',
  unreadable_line: 'la ricetta ha un ingrediente che non riesco a leggere',
  invalid_quantity: 'la ricetta ha una dose che non è un numero positivo',
};

function missingLine(l: CoverageLine): string {
  if (l.status === 'negative') {
    return `• ${l.ingredientName}: servono ${qty(l.required!, l.unit)}; il saldo è negativo (${qty(l.stock!, l.unit)}, da verificare) e lo conto come zero → mancano ${qty(l.missing!, l.unit)}`;
  }
  return `• ${l.ingredientName}: servono ${qty(l.required!, l.unit)}, in magazzino ${qty(l.stock!, l.unit)} → mancano ${qty(l.missing!, l.unit)}`;
}

function unknownLine(l: CoverageLine): string {
  if (l.status === 'unit_incompatible') {
    return `• ${l.ingredientName}: la ricetta lo indica in ${l.recipeUnit ?? 'un\'altra unità'}, il magazzino in ${l.unit}: unità non convertibile, va corretta nella ricetta`;
  }
  return `• ${l.ingredientName}: servono ${qty(l.required!, l.unit)}, ma non c'è un saldo registrato (nessun movimento di magazzino)`;
}

/** Il motivo, in poche parole, per l'elenco di tutte le ricette. */
function brief(c: RecipeCoverage): string {
  if (c.status === 'incomplete') return `${c.recipeName} (${INCOMPLETE[c.incompleteReason!]})`;
  if (c.status === 'short') {
    const names = c.lines.filter((l) => l.status === 'short' || l.status === 'negative').map((l) => l.ingredientName);
    return `${c.recipeName} (${names.length === 1 ? 'manca' : 'mancano'} ${capped(names, 3)})`;
  }
  // Un dato che manca, non un ingrediente che manca: il saldo mai registrato (nessun movimento) non è uno zero.
  const unknown = c.lines.filter((l) => l.status === 'unknown_balance').map((l) => l.ingredientName);
  const odd = c.lines.filter((l) => l.status === 'unit_incompatible').map((l) => l.ingredientName);
  return `${c.recipeName} (${[
    unknown.length === 1 ? `manca il saldo di ${unknown[0]}` : unknown.length > 1 ? `mancano i saldi di ${capped(unknown, 3)}` : '',
    odd.length > 0 ? `unità non convertibile: ${capped(odd, 3)}` : '',
  ].filter(Boolean).join('; ')})`;
}

/**
 * La prima frase quando nessuna ricetta è coperta: dagli stati già calcolati (`short` = un ingrediente manca di
 * sicuro; `undetermined` e `incomplete` = mancano dei dati) separa subito «non bastano» da «non posso dirlo».
 */
function noneCovered(all: number, short: number, open: number): string {
  if (open === 0) {
    return all === 1
      ? 'Secondo le giacenze registrate, per l\'unica ricetta attiva non risultano gli ingredienti di una dose intera.'
      : `Secondo le giacenze registrate, per nessuna delle ${all} ricette attive ci sono gli ingredienti di una dose intera.`;
  }
  if (short === 0) {
    return all === 1
      ? 'Non posso dirti se puoi fare l\'unica ricetta attiva: mancano dei dati per valutarla.'
      : `Non posso dirti quali ricette puoi fare: per tutte e ${all} le ricette attive mancano dei dati per valutarle.`;
  }
  return `Secondo le giacenze registrate gli ingredienti non bastano per una dose intera di ${short} ${short === 1 ? 'ricetta' : 'ricette'} su ${all} attive; `
    + (open === 1 ? 'per l\'altra non posso dirlo, mancano dei dati.' : `per le altre ${open} non posso dirlo, mancano dei dati.`);
}

function sharedNote(shared: Awaited<ReturnType<typeof production.getRecipeCoverage>>['shared']): string[] {
  if (shared.length === 0) return [];
  const recipes = [...new Set(shared.flatMap((s) => s.recipeNames))];
  const tight = shared.filter((s) => s.exceeds).map((s) => s.ingredientName);
  return [
    `Le valuto una per volta: ${capped(recipes, 6)} usano le stesse scorte (${capped(shared.map((s) => s.ingredientName), 5)}). ` +
    (tight.length > 0
      ? `Tutte insieme non ci stanno: ${capped(tight, 5)} non ${tight.length === 1 ? 'basta' : 'bastano'} per farle tutte.`
      : 'Per una dose di ciascuna le scorte in comune bastano.'),
  ];
}

interface CoverageItem { recipeId: string; batches: number; pieces?: number | null; piecesPerBatch?: number | null }
interface CoveragePayload { items?: CoverageItem[]; ingredientProductIds?: string[] }

function detail(c: RecipeCoverage, item: CoverageItem | undefined, focus: readonly string[]): string[] {
  if (c.status === 'incomplete') {
    return [`${c.recipeName}: ${INCOMPLETE[c.incompleteReason!]}, quindi non posso calcolare che cosa serve. Si completa dal sito, in Ricette.`];
  }
  const amount = item?.pieces && item.piecesPerBatch
    ? `${formatQty(item.pieces)} pezzi = ${doses(c.batches)} da ${formatQty(item.piecesPerBatch)}`
    : doses(c.batches);
  const upTo = c.maxBatches !== null && c.maxBatches > c.batches ? ` Bastano fino a ${doses(c.maxBatches)}.` : '';
  const partly = c.maxBatches !== null && c.maxBatches > 0 && c.maxBatches < c.batches ? ` Bastano per ${doses(c.maxBatches)}.` : '';
  const head =
    c.status === 'covered' ? `${c.recipeName}, ${amount}: sì, secondo le giacenze registrate gli ingredienti bastano.${upTo}`
      : c.status === 'short' ? `${c.recipeName}, ${amount}: no, secondo le giacenze registrate gli ingredienti non bastano.${partly}`
        : `${c.recipeName}, ${amount}: non posso dirlo con certezza. Non risulta nessuna mancanza, ma una parte non si può valutare.`;
  const missing = c.lines.filter((l) => l.status === 'short' || l.status === 'negative');
  const unknown = c.lines.filter((l) => l.status === 'unknown_balance' || l.status === 'unit_incompatible');
  const covered = c.lines.filter((l) => l.status === 'covered');
  const asked = focus.flatMap((id) => {
    const l = c.lines.find((x) => x.ingredientProductId === id);
    if (!l || l.status !== 'covered') return [];
    return [`${l.ingredientName}: servono ${qty(l.required!, l.unit)}, in magazzino ${qty(l.stock!, l.unit)}: basta.`];
  });
  return [
    head,
    ...asked,
    ...(missing.length > 0 ? ['Manca:', ...missing.map(missingLine)] : []),
    ...(unknown.length > 0 ? ['Non riesco a valutare:', ...unknown.map(unknownLine)] : []),
    ...(covered.length > 0 && (missing.length > 0 || unknown.length > 0)
      ? [`Il resto è coperto (${covered.length} ingredient${covered.length === 1 ? 'e' : 'i'}).`] : []),
  ];
}

export const coverage: ReadAction<CoveragePayload> = {
  id: 'production.coverage', kind: 'read', domain: 'produzione', roles: READERS,
  effects: 'Nessuno: confronta le dosi delle ricette attive con i saldi registrati di magazzino e dice quali si possono fare e che cosa manca.',
  service: 'production.getRecipeCoverage',
  schema: z.object({
    items: z.array(z.object({
      recipeId: uuid,
      batches: z.number().int().min(1).max(999),
      // Solo per dirlo nella risposta: «40 pezzi = 2 dosi da 24». Il calcolo usa `batches`.
      pieces: z.number().int().positive().max(1_000_000).nullable().optional(),
      piecesPerBatch: z.number().positive().max(1_000_000).nullable().optional(),
    }).strict()).min(1).max(5).optional(),
    // «Ho abbastanza burro per le brioche?»: l'ingrediente nominato viene citato anche se basta.
    ingredientProductIds: z.array(uuid).min(1).max(5).optional(),
  }).strict(),
  async answer({ items, ingredientProductIds }) {
    if (items) {
      const report = await production.getRecipeCoverage({ items: items.map((i) => ({ recipeId: i.recipeId, batches: i.batches })) });
      const lines = report.recipes.flatMap((c) => detail(c, items.find((i) => i.recipeId === c.recipeId), ingredientProductIds ?? []));
      if (report.notFound.length > 0) {
        lines.push(report.recipes.length === 0
          ? 'Non trovo questa ricetta fra quelle attive della tua pasticceria.'
          : `${report.notFound.length === 1 ? 'Una ricetta' : `${report.notFound.length} ricette`} non ${report.notFound.length === 1 ? 'è' : 'sono'} fra quelle attive della tua pasticceria: non l${report.notFound.length === 1 ? 'a' : 'e'} ho valutat${report.notFound.length === 1 ? 'a' : 'e'}.`);
      }
      if (report.recipes.length === 0) return lines;
      return [...lines, ...sharedNote(report.shared), COVERAGE_BASIS];
    }

    const report = await production.getRecipeCoverage({});
    const all = report.recipes;
    if (all.length === 0) return ['Non ci sono ricette attive nel gestionale: non ho nulla da confrontare con il magazzino. Le ricette si creano dal sito, in Ricette, oppure mandandomele qui.'];
    const covered = all.filter((c) => c.status === 'covered');
    const short = all.filter((c) => c.status === 'short');
    const open = all.filter((c) => c.status === 'undetermined' || c.status === 'incomplete');
    const out: string[] = [];
    if (covered.length === 0) {
      out.push(noneCovered(all.length, short.length, open.length));
    } else {
      out.push(`Secondo le giacenze registrate hai gli ingredienti per almeno una dose intera di ${covered.length} ${covered.length === 1 ? 'ricetta' : 'ricette'} su ${all.length} attiv${all.length === 1 ? 'a' : 'e'}:`);
      out.push(...covered.slice(0, MAX_COVERED).map((c) => `• ${c.recipeName}${c.maxBatches !== null && c.maxBatches > 1 ? ` (fino a ${doses(c.maxBatches)})` : ''}`));
      if (covered.length > MAX_COVERED) out.push(`• …e altre ${covered.length - MAX_COVERED}`);
    }
    if (short.length > 0) out.push(`Non bastano per: ${capped(short.map(brief), MAX_OTHERS)}.`);
    if (open.length > 0) out.push(`Non riesco a valutare: ${capped(open.map(brief), MAX_OTHERS)}.`);
    out.push(...sharedNote(report.shared), COVERAGE_BASIS);
    if (short.length + open.length > 0) {
      const example = (short[0] ?? open[0]).recipeName.toLowerCase();
      out.push(`Per il dettaglio di una ricetta scrivimi, ad esempio, «che cosa mi manca per ${example}?».`);
    }
    return out;
  },
};
