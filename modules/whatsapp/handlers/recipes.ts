// Importazione di una ricetta (testo o foto già trascritta).
//   • nessuna funzione AI del modulo recipe-import: qui si usa solo `importRecipes`
//     (commit), mai `analyzeRecipeImport` (che può chiamare un modello);
//   • una dose illeggibile resta aperta, la resa mancante non si deduce,
//     una ricetta omonima non viene sovrascritta.
import { z } from 'zod';
import { BusinessRuleError } from '@/lib/errors';
import { formatQuantityFull } from '@/lib/units';
import { formatCurrency } from '@/lib/utils';
import { completeRecipeYield, getRecipeYield, listIngredients, listRecipes } from '@/modules/catalog/service';
import { piecesPerBatchSchema, type CompleteRecipeYieldInput } from '@/modules/catalog/schemas';
import { importRecipes } from '@/modules/recipe-import/service';
import { fold, formatQty } from '../language';
import { resolveRecipeLines } from '../recipe-links';
import type { Catalog } from '../frames';
import { channelLabel, WRITERS, blocked, type WriteAction } from '../contract';

const unit = z.enum(['g', 'kg', 'ml', 'l', 'pz', 'bustina', 'foglio']);
const line = z.object({
  name: z.string().trim().min(1).max(200),
  quantity: z.number().positive().max(999999.9999).refine(n => Number(n.toFixed(4)) === n),
  unit,
  productId: z.string().uuid().nullable(),
  linkChoice: z.union([z.literal('new'), z.string().uuid()]).optional(),
}).strict().refine(i => i.productId ? i.linkChoice === undefined || i.linkChoice === i.productId : i.linkChoice === 'new');
const schema = z.object({
  piecesPerBatch: piecesPerBatchSchema.optional(),
  name: z.string().trim().min(1).max(200), basePortions: z.number().int().positive().max(10_000), notes: z.string().max(2000).nullable(),
  ingredients: z.array(line).min(1).max(60),
}).strict();
type Payload = z.infer<typeof schema>;

function invalidLinks(payload: Payload, catalog: Catalog): string | null {
  const links = resolveRecipeLines({
    ...payload, ingredients: payload.ingredients.map(i => ({ ...i, rawText: i.name })),
  }, catalog);
  if (links.type === 'blocked') return links.reason;
  if (links.type === 'ask') {
    const row = payload.ingredients[links.index];
    return row.linkChoice === 'new'
      ? `«${row.name}» esiste già nel catalogo. Controlla il collegamento prima di importare la ricetta.`
      : `Controlla il collegamento di «${row.name}» nel catalogo prima di importare la ricetta.`;
  }
  const changed = payload.ingredients.find((row, i) => row.productId !== links.recipe.ingredients[i].productId);
  return changed ? `Il prodotto per «${changed.name}» è cambiato. Controlla il collegamento.` : null;
}

export const importRecipe: WriteAction<Payload, Payload> = {
  id: 'recipes.import', kind: 'write', domain: 'ricette', roles: WRITERS,
  effects: 'Crea una ricetta nuova con i suoi ingredienti. Gli ingredienti non a catalogo nascono senza fornitore. Una ricetta con lo stesso nome non viene toccata.',
  service: 'recipeImport.importRecipes',
  schema,
  async preview(payload, ctx) {
    const problem = invalidLinks(payload, ctx.catalog);
    if (problem) return blocked(problem);
    // Anche i nomi disattivati sono riservati. Il catalogo della chat contiene
    // solo i dati attivi e non distingue le basi con ricetta disattivata.
    const [recipes, products] = await Promise.all([listRecipes(false), listIngredients(false)]);
    const existing = recipes.find(r => fold(r.name) === fold(payload.name));
    if (existing) return blocked(`Esiste già una ricetta «${existing.name}». Scegli un altro nome o modifica la ricetta dal sito.`);
    const details: string[] = [];
    const state = [];
    let fresh = 0;
    for (const row of payload.ingredients) {
      const dose = `• ${formatQuantityFull(row.quantity)} ${row.unit}`;
      if (!row.productId) {
        const key = fold(row.name);
        if (row.linkChoice !== 'new' || products.some(i => fold(i.name) === key) || recipes.some(r => fold(r.name) === key)) {
          return blocked(`«${row.name}» esiste già nel catalogo. Controlla anche le voci disattivate.`);
        }
        details.push(`${dose} ${row.name} (nuovo ingrediente)`);
        fresh++;
        continue;
      }
      const item = products.find(i => i.id === row.productId);
      const active = ctx.catalog.ingredients.find(i => i.id === row.productId);
      const base = ctx.catalog.recipes.find(r => r.preparation?.productId === row.productId);
      if (!item?.isActive || !active || active.name !== item.name || active.unit !== item.unit || item.isPreparation !== Boolean(base)) {
        return blocked(`Controlla «${row.name}» nel catalogo. Il prodotto o la sua preparazione sono cambiati.`);
      }
      const alias = fold(item.name) !== fold(row.name) ? `«${row.name}» → ` : '';
      const missingPrice = !base && item.unitPrice === null;
      const info = base ? `semilavorato «${base.name}»` : missingPrice ? 'senza prezzo' : null;
      details.push(`${dose} ${alias}${item.name} (magazzino in ${item.unit}${info ? ', ' + info : ''})`);
      state.push({ productId: item.id, name: item.name, unit: item.unit, missingPrice,
        preparation: base ? { id: base.id, name: base.name, unit: base.preparation!.unit } : null });
    }
    return {
      kind: 'ready', title: `Nuova ricetta «${payload.name}»`, confirmLabel: 'Importa ricetta',
      lines: [
        `${formatQty(payload.basePortions)} ${payload.basePortions === 1 ? 'porzione' : 'porzioni'} per dose`,
        payload.piecesPerBatch
          ? `${pieces(payload.piecesPerBatch)} per dose`
          : 'Pezzi per dose da definire. Potrai indicarmeli anche dopo l’importazione.',
        ...details,
        ...(fresh ? [`Creo ${fresh} ${fresh === 1 ? 'ingrediente' : 'ingredienti'} senza fornitore e senza prezzo.`] : []),
        ...(payload.notes?.trim() ? ['Note\n' + payload.notes.trim()] : []),
      ],
      resolved: payload, state,
    };
  },
  async apply(resolved, ctx) {
    if (!schema.safeParse(resolved).success) throw new BusinessRuleError('Controlla i collegamenti e le quantità degli ingredienti.');
    const problem = invalidLinks(resolved, ctx.catalog);
    if (problem) throw new BusinessRuleError(problem);
    const summary = await importRecipes({
      recipes: [{
        name: resolved.name, basePortions: resolved.basePortions, notes: resolved.notes ?? `Importata da ${channelLabel(ctx)}`,
        ...(resolved.piecesPerBatch !== undefined ? { piecesPerBatch: resolved.piecesPerBatch } : {}),
        ingredients: resolved.ingredients.map((i) => (i.productId ? { quantity: i.quantity, unit: i.unit, productId: i.productId } : { quantity: i.quantity, unit: i.unit, createName: i.name })),
      }],
    });
    if (summary.createdRecipes !== 1) {
      throw new BusinessRuleError(summary.createdIngredients
        ? 'Ricetta non importata. Ho già creato nuovi ingredienti. Controlla il catalogo prima di riprovare.'
        : 'Ricetta non importata. Controlla il nome e gli ingredienti nel catalogo.');
    }
    const created = summary.created?.[0];
    const saved = (await listRecipes(false)).find(r => created ? r.id === created.id : fold(r.name) === fold(resolved.name));
    if (!saved || saved.name !== resolved.name || saved.ingredientsCount !== resolved.ingredients.length || saved.basePortions !== resolved.basePortions) {
      throw new BusinessRuleError('Verifica la ricetta dal sito prima di riprovare. Non ho potuto controllare tutti i dati salvati.');
    }
    const cost = created?.costPerPortion;
    const mismatch = resolved.piecesPerBatch !== undefined && saved.piecesPerBatch !== resolved.piecesPerBatch;
    return {
      lines: [
        `Ricetta «${saved.name}» importata con ${saved.ingredientsCount} ${saved.ingredientsCount === 1 ? 'ingrediente' : 'ingredienti'} per ${formatQty(saved.basePortions)} ${saved.basePortions === 1 ? 'porzione' : 'porzioni'}.`,
        mismatch ? 'La resa in catalogo è diversa da quella confermata. Controllala prima di pianificare.' : saved.piecesPerBatch
          ? `${pieces(saved.piecesPerBatch)} per dose.`
          : `Per aggiungere la resa scrivimi, per esempio, «Resa di ${saved.name} 12 pezzi per dose».`,
        ...(summary.createdIngredients ? ['Completa prezzo e fornitore dei nuovi ingredienti dal sito.'] : []),
        cost == null ? created?.costLabel ?? 'Costo per porzione non disponibile.'
          : `Costo per porzione ${cost > 0 && cost < 0.005 ? 'inferiore a €0,01' : '€' + formatCurrency(cost)}.`,
      ],
    };
  },
};

function pieces(n: number) {
  return `${formatQty(n)} ${n === 1 ? 'pezzo' : 'pezzi'}`;
}

const yieldSchema = z.object({ recipeId: z.string().uuid(), piecesPerBatch: piecesPerBatchSchema }).strict();
export const setYield: WriteAction<z.infer<typeof yieldSchema>, CompleteRecipeYieldInput> = {
  id: 'recipes.set_yield', kind: 'write', domain: 'ricette', roles: WRITERS,
  effects: 'Completa i pezzi per dose di una ricetta senza resa. Porzioni, piano e magazzino restano invariati.',
  service: 'catalog.completeRecipeYield',
  schema: yieldSchema,
  async preview(payload, ctx) {
    const ref = ctx.catalog.recipes.find(r => r.id === payload.recipeId);
    if (!ref) return blocked('Non trovo la ricetta nel catalogo attivo.');
    const recipe = await getRecipeYield(ref.id);
    if (recipe.name !== ref.name) return blocked('Il nome della ricetta è cambiato. Controlla il catalogo.');
    if (recipe.preparation || recipe.unit !== 'pz') {
      return blocked(`Per «${recipe.name}» controlla l’unità di resa nell’app.`);
    }
    if (recipe.quantity !== null) {
      return blocked(`Per «${recipe.name}» risultano già ${pieces(recipe.quantity)} per dose. Ho lasciato la resa invariata.`);
    }
    return {
      kind: 'ready', title: `Resa di «${recipe.name}»`, confirmLabel: 'Salva resa',
      lines: [
        `Salvo ${pieces(payload.piecesPerBatch)} per dose nella ricetta?`,
        `Le porzioni restano ${formatQty(recipe.basePortions)}. Il piano e il magazzino restano invariati.`,
      ],
      resolved: { ...payload, name: recipe.name, updatedAt: recipe.updatedAt },
      state: { name: recipe.name, updatedAt: recipe.updatedAt },
    };
  },
  async apply(resolved) {
    await completeRecipeYield(resolved);
    return { lines: [`Resa salvata per «${resolved.name}» · ${pieces(resolved.piecesPerBatch)} per dose.`] };
  },
};
