// Consultazioni trasversali emerse dall'inventario chat ↔ sito (6 dicembre 2026): domande che il sito
// soddisfa con una pagina e che in chat cadevano nell'aiuto generico o su un'azione che rispondeva altro.
// SOLO letture, per i tre ruoli, sugli stessi servizi di dominio delle pagine del sito:
//   • recipes.view            — «che cosa c'è nella crostata?», «che ricette abbiamo?»        → Ricette
//   • catalog.ingredient_info — «chi mi fornisce il burro?», «quanto pago il burro?»          → Ingredienti
//   • inventory.movements     — «quanta farina ho usato questa settimana?», «cosa ho buttato?» → Magazzino › Movimenti
//   • costs.recipe_margin     — «che margine ho sulla brioche?», «quali ricette costano di più?» → Ricette › (ricetta) › Costo
// Nessuna scrive, nessuna esporta: gli elenchi sono limitati e dichiarano quando sono parziali.
import { marginBasisNote } from '@/modules/reporting/cost-status';
import { z } from 'zod';
import { formatUnitPrice } from '@/lib/price-format';
import { formatCurrency } from '@/lib/utils';
import { actorLabel } from '@/lib/passage-receipt';
import { romeTime } from '@/lib/source-status';
import type { UnitOfMeasure } from '@/lib/database.types';
import { NotFoundError } from '@/lib/errors';
import * as catalog from '@/modules/catalog/service';
import * as inventory from '@/modules/inventory/service';
import { movementSourceName } from '@/modules/inventory/answer';
import * as reporting from '@/modules/reporting/service';
import { formatQty } from '../language';
import { siteLink } from '../site-link';
import { getFiscalPolicy } from '@/modules/identity/service';
import { fiscalPolicy, marginVatNote } from '@/modules/identity/fiscal-regime';
import { READERS, type ReadAction } from '../contract';

const uuid = z.string().uuid();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const euro = (n: number) => `€${formatCurrency(n)}`;
const qty = (n: number, unit: string) => `${formatQty(n)} ${unit}`;
const dayShort = (iso: string) => new Intl.DateTimeFormat('it-IT', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Europe/Rome' }).format(new Date(iso));
/** «Ricette › Crostata › Costo: <link>» quando il sito ha un indirizzo pubblico, altrimenti il solo percorso. */
const where = (path: string, label: string) => { const link = siteLink(path); return link ? `${label}: ${link}` : label; };
/** Una ricetta o un ingrediente che la sessione non può leggere (altra pasticceria, eliminato): «non trovato», non un guasto. */
const orNull = async <T,>(read: Promise<T>): Promise<T | null> => read.catch((error) => { if (error instanceof NotFoundError) return null; throw error; });

const MAX_RECIPES = 40;

export const recipeView: ReadAction<{ recipeId?: string }> = {
  id: 'recipes.view', kind: 'read', domain: 'ricette', roles: READERS,
  effects: 'Nessuno: legge una ricetta (porzioni e ingredienti per una dose) oppure l\'elenco delle ricette attive.',
  service: 'catalog.getRecipe / catalog.listRecipes',
  schema: z.object({ recipeId: uuid.optional() }).strict(),
  async answer({ recipeId }, ctx) {
    if (!recipeId) {
      const all = await catalog.listRecipes(true);
      if (all.length === 0) return ['Non ci sono ricette attive nel gestionale. Si creano dal sito, in Ricette, oppure mandandomele qui.'];
      return [
        `Ricette attive (${all.length}):`,
        ...all.slice(0, MAX_RECIPES).map((r) => `• ${r.name} · ${formatQty(r.basePortions)} porzioni per dose${r.piecesPerBatch ? ` · ${r.piecesPerBatch} ${r.piecesPerBatch === 1 ? 'pezzo' : 'pezzi'}` : ''}`),
        ...(all.length > MAX_RECIPES ? [`…e altre ${all.length - MAX_RECIPES}: l'elenco completo è sul sito, in Ricette.`] : []),
      ];
    }
    const recipe = await orNull(catalog.getRecipe(recipeId));
    if (!recipe) return ['Non trovo questa ricetta nella tua pasticceria.'];
    const ref = ctx.catalog.recipes.find(r => r.id === recipeId);
    const output = ref?.piecesPerBatch
      ? ` ${ref.piecesPerBatch} ${ref.piecesPerBatch === 1 ? 'pezzo' : 'pezzi'} per dose.`
      : ref && !ref.preparation ? ' Pezzi per dose da definire.' : '';
    const head = `${recipe.name}${recipe.isActive ? '' : ' (non attiva)'}: ${formatQty(recipe.basePortions)} porzioni per dose.${output}`;
    if (recipe.ingredients.length === 0) return [head, `Non ha ingredienti registrati: si completa dal sito, in ${where(`/recipes/${recipe.id}/edit`, `Ricette › ${recipe.name} › Modifica`)}.`];
    return [
      head,
      'Ingredienti per una dose:',
      ...[...recipe.ingredients].sort((a, b) => a.sortOrder - b.sortOrder).map((i) => `• ${i.ingredientName}: ${qty(Number(i.quantity), i.unit)}`),
      `Il procedimento non è un dato di BakeryOS. Le dosi si modificano dal sito, in ${where(`/recipes/${recipe.id}/edit`, `Ricette › ${recipe.name} › Modifica`)}.`,
    ];
  },
};

export const ingredientInfo: ReadAction<{ ingredientProductIds: string[] }> = {
  id: 'catalog.ingredient_info', kind: 'read', domain: 'magazzino', roles: READERS,
  effects: 'Nessuno: legge fornitore assegnato e prezzo registrato di un ingrediente.',
  service: 'catalog.getIngredient + catalog.getPriceOrigins',
  schema: z.object({ ingredientProductIds: z.array(uuid).min(1).max(5) }).strict(),
  async answer({ ingredientProductIds }) {
    const ids = [...new Set(ingredientProductIds)];
    // L'origine del prezzo è un di più: se non si legge, il prezzo resta, senza la fonte.
    const origins = await catalog.getPriceOrigins(ids).catch(() => null);
    const lines: string[] = [];
    for (const id of ids) {
      const item = await orNull(catalog.getIngredient(id));
      if (!item) { lines.push('Non trovo questo ingrediente nella tua pasticceria.'); continue; }
      const origin = origins?.get(id);
      lines.push([
        `${item.name}${item.isActive ? '' : ' (non attivo)'}`,
        item.supplierName ? `fornitore ${item.supplierName}` : 'nessun fornitore assegnato (si assegna dal sito, in Ingredienti)',
        item.unitPrice === null ? 'nessun prezzo registrato'
          : `prezzo registrato ${formatUnitPrice(Number(item.unitPrice), item.unit as UnitOfMeasure, { derived: false })}${origin ? ` · ${origin.label}` : ''}`,
      ].join(' · ') + '.');
    }
    return lines;
  },
};

const MOVEMENTS_LIMIT = 500;
const KIND: Record<'usage' | 'waste' | 'all', { type: string | undefined; title: string }> = {
  usage: { type: 'production_usage', title: 'Consumi di produzione' },
  waste: { type: 'waste', title: 'Scarti di materie prime' },
  all: { type: undefined, title: 'Movimenti di magazzino' },
};

export const movements: ReadAction<{ from?: string; to: string; label: string; kind: 'usage' | 'waste' | 'all'; ingredientProductIds?: string[] }> = {
  id: 'inventory.movements', kind: 'read', domain: 'magazzino', roles: READERS,
  effects: 'Nessuno: somma per ingrediente i movimenti di magazzino di un periodo (consumi di produzione, scarti o tutti).',
  service: 'inventory.listMovements',
  schema: z.object({
    from: isoDate.optional(), to: isoDate, label: z.string().min(1).max(60),
    kind: z.enum(['usage', 'waste', 'all']),
    ingredientProductIds: z.array(uuid).min(1).max(5).optional(),
  }).strict().refine((p) => p.from ? p.from <= p.to : p.kind === 'all' && p.ingredientProductIds?.length === 1, 'periodo non valido'),
  async answer({ from, to, label, kind, ingredientProductIds }, ctx) {
    const { type, title } = KIND[kind];
    const targets = ingredientProductIds ? [...new Set(ingredientProductIds)] : [undefined];
    const rows = [];
    let partial = false;
    for (const ingredientProductId of targets) {
      // Senza periodo interessa solo chi ha mosso il saldo per ultimo.
      const page = await inventory.listMovements({ ingredientProductId, movementType: type, from, to }, from ? MOVEMENTS_LIMIT + 1 : 5);
      if (page.length > MOVEMENTS_LIMIT) partial = true;
      rows.push(...page.slice(0, MOVEMENTS_LIMIT));
    }
    const source = 'Fonte: movimenti registrati in magazzino. Ciò che non è stato registrato non compare.';
    if (rows.length === 0) {
      return [
        `${title}, ${label}: nessun movimento registrato.`,
        ...(kind === 'waste' ? ['Gli scarti dei prodotti finiti al banco sono un altro registro: li vedi con «cosa è rimasto al banco?».'] : []),
        source,
      ];
    }

    const last = kind === 'all' && targets.length === 1 && targets[0]
      ? ['Ultimi movimenti:', ...rows.slice(0, 5).map((m) => {
        const actor = actorLabel(m.createdBy, ctx.userId);
        const who = actor ? 'movimento registrato ' + actor : 'autore non registrato';
        return `• ${dayShort(m.createdAt)} alle ${romeTime(m.createdAt)} · ${movementSourceName(m.movementType)} · ${Number(m.quantityDelta) > 0 ? '+' : ''}${qty(Number(m.quantityDelta), m.unit)} · ${who}`;
      })]
      : [];
    if (!from) return [rows[0].ingredientName, ...last, source];

    // Somma per ingrediente e tipo, nell'unità del movimento (è quella di magazzino dell'ingrediente).
    const totals = new Map<string, { name: string; unit: string; type: string; sum: number; count: number }>();
    for (const m of rows) {
      const key = `${m.ingredientProductId}|${m.movementType}|${m.unit}`;
      const cur = totals.get(key) ?? { name: m.ingredientName, unit: m.unit, type: m.movementType, sum: 0, count: 0 };
      cur.sum += Number(m.quantityDelta);
      cur.count += 1;
      totals.set(key, cur);
    }
    const list = [...totals.values()].sort((a, b) => a.name.localeCompare(b.name) || a.type.localeCompare(b.type));
    const shown = list.slice(0, 25);
    const lines = shown.map((t) => kind === 'all'
      ? `• ${t.name} · ${movementSourceName(t.type)}: ${t.sum > 0 ? '+' : ''}${qty(Math.round(t.sum * 1000) / 1000, t.unit)} (${t.count} moviment${t.count === 1 ? 'o' : 'i'})`
      : `• ${t.name}: ${qty(Math.round(Math.abs(t.sum) * 1000) / 1000, t.unit)} (${t.count} moviment${t.count === 1 ? 'o' : 'i'})`);
    return [
      `${title}, ${label}:`,
      ...lines,
      ...(list.length > shown.length ? [`…e altre ${list.length - shown.length} voci: il dettaglio è sul sito, in Magazzino › Movimenti.`] : []),
      ...last,
      ...(kind === 'waste' ? ['Gli scarti dei prodotti finiti al banco sono un altro registro: li vedi con «cosa è rimasto al banco?».'] : []),
      ...(partial ? [`Attenzione: nel periodo ci sono più di ${MOVEMENTS_LIMIT} movimenti, quindi questi totali sono PARZIALI (i più recenti). Restringi il periodo, oppure guarda Magazzino › Movimenti sul sito.`] : []),
      source,
    ];
  },
};

const MAX_RANKED = 10;
const MARGIN_NOTE = 'Il calcolo considera i prezzi registrati degli ingredienti e non conta lavoro, energia e confezioni. Il margine si riferisce alla porzione in ricetta e non tiene conto dei pezzi prodotti o degli scontrini.';
/** Base IVA del margine (104): la stessa nota della scheda ricetta nel sito. */
const marginVat = () => getFiscalPolicy().catch(() => fiscalPolicy(null, null)).then(marginVatNote);

export const recipeMargin: ReadAction<{ recipeId?: string }> = {
  id: 'costs.recipe_margin', kind: 'read', domain: 'riepiloghi', roles: READERS,
  effects: 'Nessuno: costo ingredienti per porzione, prezzo di vendita e margine di una ricetta, oppure le ricette dal costo per porzione più alto.',
  service: 'reporting.getRecipeCost / reporting.getRecipeCosts',
  schema: z.object({ recipeId: uuid.optional() }).strict(),
  async answer({ recipeId }) {
    if (recipeId) {
      const cost = await reporting.getRecipeCost(recipeId);
      if (!cost) return ['Non trovo questa ricetta nella tua pasticceria.'];
      const source = cost.hasProvisionalPrices ? ['Il costo include prezzi provvisori da DDT, in attesa della fattura.'] : [];
      if (cost.costPerPortion === null) {
        return [
          `${cost.name}: il costo non è completo (${cost.pricedIngredientCount} ingredienti con prezzo su ${cost.ingredientCount}), quindi non c'è un margine da calcolare.`,
          ...source,
          MARGIN_NOTE,
          `Si completa dal sito, in ${where(`/recipes/${cost.recipeId}/costo`, `Ricette › ${cost.name} › Costo`)}.`,
        ];
      }
      const basis = marginBasisNote(cost);
      if (cost.marginBasis === 'sell_vat_rate_missing' || cost.marginBasis === 'purchase_vat_missing') {
        return [
          `${cost.name}: costo ingredienti ${euro(cost.costPerPortion)} a porzione, prezzo di vendita ${euro(cost.sellPricePerPortion as number)}.`,
          `${basis} Si indica dal sito, in ${cost.marginBasis === 'sell_vat_rate_missing'
            ? where(`/recipes/${cost.recipeId}/edit`, `Ricette › ${cost.name} › Modifica`) : where('/ingredients', 'Ingredienti')}.`,
          ...source,
          MARGIN_NOTE,
        ];
      }
      if (cost.sellPricePerPortion === null || cost.marginPct === null) {
        return [
          `${cost.name}: costo ingredienti ${euro(cost.costPerPortion)} a porzione.`,
          `Il prezzo di vendita a porzione non è impostato, quindi non posso calcolare il margine. Si imposta dal sito, in ${where(`/recipes/${cost.recipeId}/edit`, `Ricette › ${cost.name} › Modifica`)}.`,
          ...source,
          MARGIN_NOTE,
          await marginVat(),
        ];
      }
      return [
        `${cost.name}: costo ingredienti ${euro(cost.costPerPortion)} a porzione, prezzo di vendita ${euro(cost.sellPricePerPortion)} → margine ${formatQty(Math.round(cost.marginPct * 10) / 10)}%.`,
        ...(cost.revenuePerPortion != null && cost.marginCostPerPortion != null
          ? ['Margine per porzione ' + euro(cost.revenuePerPortion - cost.marginCostPerPortion) + '.'] : []),
        MARGIN_NOTE,
        ...source,
        basis ?? await marginVat(),
      ];
    }
    const all = (await reporting.getRecipeCosts()).filter((c) => c.isActive);
    if (all.length === 0) return ['Non ci sono ricette attive di cui calcolare il costo.'];
    const complete = all.filter((c) => c.costPerPortion !== null).sort((a, b) => (b.costPerPortion as number) - (a.costPerPortion as number));
    const open = all.length - complete.length;
    if (complete.length === 0) return [`Nessuna delle ${all.length} ricette attive ha un costo completo: manca almeno un prezzo. Si completa dal sito, in Ricette › (ricetta) › Costo.`];
    return [
      `Costo ingredienti per porzione, dal più alto (${Math.min(complete.length, MAX_RANKED)} di ${complete.length}):`,
      ...complete.slice(0, MAX_RANKED).map((c) => `• ${c.name}: ${euro(c.costPerPortion as number)}${c.hasProvisionalPrices ? ' · prezzi provvisori da DDT' : ''}${c.marginPct !== null ? ` · margine ${formatQty(Math.round(c.marginPct * 10) / 10)}%` : ''}`),
      ...(open > 0 ? [`${open} ${open === 1 ? 'ricetta ha' : 'ricette hanno'} il costo incompleto e non ${open === 1 ? 'è' : 'sono'} in classifica.`] : []),
      MARGIN_NOTE,
      ...(complete.some((c) => c.marginPct !== null) ? [await marginVat()] : []),
    ];
  },
};
