// Copertura delle ricette secondo le giacenze registrate: «con gli ingredienti
// che ho che ricette posso fare?», «mi bastano gli ingredienti per la crostata?»,
// «che cosa mi manca per 3 infornate di brioche?». SOLA LETTURA: non apre
// proposte e non tocca nulla. Il confronto fra dosi e scorte avviene dentro
// BakeryOs (modules/production/coverage.ts via production.getRecipeCoverage),
// con la sessione di chi scrive: un id di un'altra pasticceria non trova nulla.
import { doses as doseCount } from '@/modules/production/doses';
import { amountText } from '@/modules/production/simulation';
import { z } from 'zod';
import { formatQuantityFull } from '@/lib/units';
import { unitConversionFactor } from '@/modules/goods-receipts/units';
import * as production from '@/modules/production/service';
import type { CoverageLine, RecipeCoverage } from '@/modules/production/coverage';
import { formatQty } from '../language';
import { READERS, type ReadAction } from '../contract';

const uuid = z.string().uuid();

/** Che cosa il calcolo NON considera: detto in ogni risposta, non solo nei casi dubbi. */
export const COVERAGE_BASIS =
  'Escludo i lotti già scaduti. Per i semilavorati conto solo i lotti validi oggi. Non sottraggo gli impegni dei piani aperti.';

const MAX_COVERED = 10;
const MAX_OTHERS = 6;

// Le quantità si arrotondano SOLO qui, nel testo: il calcolo (modules/production/coverage.ts) resta a precisione
// piena. `formatQuantityFull` le scrive per intero (fino a 7 decimali): una mancanza positiva non diventa mai
// «0 kg» e fabbisogno, saldo e mancanza tornano (0,0028 − 0,002 = 0,0008).
const qty = (n: number, unit: string) => `${formatQuantityFull(n)} ${unit}`;
const doses = (n: number) => `${formatQuantityFull(n)} ${n === 1 ? 'dose' : 'dosi'}`;
const capped = (names: string[], max: number): string =>
  names.length <= max ? names.join(', ') : `${names.slice(0, max).join(', ')} e altre ${names.length - max}`;

const INCOMPLETE: Record<NonNullable<RecipeCoverage['incompleteReason']>, string> = {
  no_ingredients: 'la ricetta non ha ingredienti registrati',
  unreadable_line: 'la ricetta ha un ingrediente che non riesco a leggere',
  invalid_quantity: 'la ricetta ha una dose che non è un numero positivo',
};

function expiryDetail(l: CoverageLine): string {
  return `${l.ingredientName} · servono ${amountText(l.required!, l.unit)}, disponibili ${amountText(l.stock!, l.unit)} (esclusi ${amountText(l.expired!, l.unit)} già scaduti)`;
}

function missingLine(l: CoverageLine): string {
  if (l.status === 'negative') {
    return `• ${l.ingredientName}: servono ${qty(l.required!, l.unit)}; il saldo è negativo (${qty(l.stock!, l.unit)}, da verificare) e lo conto come zero → mancano ${qty(l.missing!, l.unit)}`;
  }
  if (l.expired) return `• ${expiryDetail(l)} → mancano ${amountText(l.missing!, l.unit)}`;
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
      ? '❌ Non hai gli ingredienti per una dose della tua unica ricetta.'
      : `❌ Non hai gli ingredienti per una dose di nessuna delle ${all} ricette.`;
  }
  if (short === 0) {
    return all === 1
      ? '❓ Non posso dirlo: alla tua unica ricetta mancano dei dati.'
      : `❓ Non posso dirlo: a tutte e ${all} le ricette mancano dei dati.`;
  }
  return `❌ Nessuna ricetta pronta: per ${short} su ${all} mancano ingredienti, `
    + (open === 1 ? 'per l\'altra mancano dei dati.' : `per le altre ${open} mancano dei dati.`);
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
interface CoveragePayload { items?: CoverageItem[]; ingredientProductIds?: string[]; weighing?: 'recipe' | 'g' | 'kg' }

// Si usa il fabbisogno già calcolato dalla produzione. Anche senza il saldo
// di un ingrediente si può leggerne la quantità prevista dalla distinta.
function weights(c: RecipeCoverage, unit: NonNullable<CoveragePayload['weighing']>): string[] {
  if (c.status === 'incomplete') return detail(c, undefined, []);
  return [
    `${c.recipeName} · pesata per ${doses(c.batches)}`,
    ...c.lines.map(line => {
      if (line.required === null) return `• ${line.ingredientName} · controlla l’unità nella ricetta.`;
      const factor = unit === 'recipe' ? null : unitConversionFactor(line.unit, unit);
      const amount = factor === null ? qty(line.required, line.unit) : qty(line.required * factor, unit);
      return `• ${line.ingredientName} · ${amount}`;
    }),
  ];
}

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
    if (l.expired) return [`${expiryDetail(l)}.`];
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
      batches: doseCount.max(999),
      // Solo per dirlo nella risposta: «40 pezzi = 2 dosi da 24». Il calcolo usa `batches`.
      pieces: z.number().int().positive().max(1_000_000).nullable().optional(),
      piecesPerBatch: z.number().positive().max(1_000_000).nullable().optional(),
    }).strict()).min(1).max(5).optional(),
    // «Ho abbastanza burro per le brioche?»: l'ingrediente nominato viene citato anche se basta.
    ingredientProductIds: z.array(uuid).min(1).max(5).optional(),
    weighing: z.enum(['recipe', 'g', 'kg']).optional(),
  }).strict(),
  async answer({ items, ingredientProductIds, weighing }) {
    if (items) {
      const report = await production.getRecipeCoverage({ items: items.map((i) => ({ recipeId: i.recipeId, batches: i.batches })) });
      const lines = report.recipes.flatMap((c) => weighing ? weights(c, weighing)
        : detail(c, items.find((i) => i.recipeId === c.recipeId), ingredientProductIds ?? []));
      if (report.notFound.length > 0) {
        lines.push(report.recipes.length === 0
          ? 'Non trovo questa ricetta fra quelle attive della tua pasticceria.'
          : `${report.notFound.length === 1 ? 'Una ricetta' : `${report.notFound.length} ricette`} non ${report.notFound.length === 1 ? 'è' : 'sono'} fra quelle attive della tua pasticceria: non l${report.notFound.length === 1 ? 'a' : 'e'} ho valutat${report.notFound.length === 1 ? 'a' : 'e'}.`);
      }
      if (report.recipes.length === 0 || weighing) return lines;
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
      out.push(`✅ Puoi fare ${covered.length} ${covered.length === 1 ? 'ricetta' : 'ricette'} su ${all.length}:`);
      out.push(...covered.slice(0, MAX_COVERED).map((c) => `• ${c.recipeName}${c.maxBatches !== null && c.maxBatches > 1 ? ` (fino a ${doses(c.maxBatches)})` : ''}`));
      if (covered.length > MAX_COVERED) out.push(`• …e altre ${covered.length - MAX_COVERED}`);
    }
    if (short.length > 3) {
      // Molte ricette: non l'elenco ricetta per ricetta, ma gli ingredienti che ne bloccano di più (un acquisto ne
      // sblocca molte). Il dettaglio di una ricetta resta a una domanda.
      const blocking = new Map<string, number>();
      for (const c of short) for (const l of c.lines) if (l.status === 'short' || l.status === 'negative') blocking.set(l.ingredientName, (blocking.get(l.ingredientName) ?? 0) + 1);
      const top = [...blocking.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([name, n]) => `${name.toLowerCase()} (${n})`);
      out.push(`❌ Non bastano per ${short.length} ricette. Mancano soprattutto: ${top.join(', ')}.`);
    } else if (short.length > 0) out.push(`${covered.length > 0 ? '❌ ' : ''}Non bastano per: ${capped(short.map(brief), MAX_OTHERS)}.`);
    if (open.length > 0) out.push(`${covered.length > 0 ? '❓ ' : ''}Non riesco a valutare: ${capped(open.map(brief), MAX_OTHERS)}.`);
    out.push(...sharedNote(report.shared), COVERAGE_BASIS);
    if (short.length + open.length > 0) {
      const example = (short[0] ?? open[0]).recipeName.toLowerCase();
      out.push(`Dettaglio: «che cosa mi manca per ${example}?»`);
    }
    return out;
  },
};
