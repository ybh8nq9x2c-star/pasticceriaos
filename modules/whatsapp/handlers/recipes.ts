// Importazione di una ricetta (testo o foto già trascritta).
//   • nessuna funzione AI del modulo recipe-import: qui si usa solo `importRecipes`
//     (commit), mai `analyzeRecipeImport` (che può chiamare un modello);
//   • una dose illeggibile resta aperta, la resa mancante non si deduce,
//     una ricetta omonima non viene sovrascritta.
import { z } from 'zod';
import { BusinessRuleError } from '@/lib/errors';
import { completeRecipeYield, getRecipeYield, listRecipes } from '@/modules/catalog/service';
import { piecesPerBatchSchema, type CompleteRecipeYieldInput } from '@/modules/catalog/schemas';
import { importRecipes } from '@/modules/recipe-import/service';
import { fold, formatQty } from '../language';
import { channelLabel, WRITERS, blocked, type WriteAction } from '../contract';

const unit = z.enum(['g', 'kg', 'ml', 'l', 'pz', 'bustina', 'foglio']);
const line = z.object({ name: z.string().trim().min(1).max(200), quantity: z.number().positive().max(1_000_000), unit, productId: z.string().uuid().nullable() }).strict();
const schema = z.object({
  piecesPerBatch: piecesPerBatchSchema.optional(),
  name: z.string().trim().min(1).max(200), basePortions: z.number().int().positive().max(10_000), notes: z.string().max(2000).nullable(),
  ingredients: z.array(line).min(1).max(60),
}).strict();
type Payload = z.infer<typeof schema>;

export const importRecipe: WriteAction<Payload, Payload> = {
  id: 'recipes.import', kind: 'write', domain: 'ricette', roles: WRITERS,
  effects: 'Crea una ricetta nuova con i suoi ingredienti. Gli ingredienti non a catalogo nascono senza fornitore. Una ricetta con lo stesso nome non viene toccata.',
  service: 'recipeImport.importRecipes',
  schema,
  async preview(payload, ctx) {
    const existing = (await listRecipes(false)).find((r) => fold(r.name) === fold(payload.name));
    if (existing) return blocked(`Esiste già una ricetta «${existing.name}»: non la sovrascrivo. Se è una ricetta diversa rimandamela con un altro nome; per modificarla usa il sito.`);
    for (const ingredient of payload.ingredients) {
      if (ingredient.productId && !ctx.catalog.ingredients.some((i) => i.id === ingredient.productId)) return blocked(`«${ingredient.name}» non è nel tuo catalogo ingredienti.`);
    }
    const fresh = payload.ingredients.filter((i) => !i.productId);
    return {
      kind: 'ready', title: `Nuova ricetta «${payload.name}»`, confirmLabel: 'Importa ricetta',
      lines: [
        `${formatQty(payload.basePortions)} porzioni per dose`,
        payload.piecesPerBatch
          ? `${pieces(payload.piecesPerBatch)} per dose`
          : 'Pezzi per dose da definire. Potrai indicarmeli anche dopo l’importazione.',
        ...payload.ingredients.map((i) => `• ${formatQty(i.quantity)} ${i.unit} ${i.productId ? ctx.catalog.ingredients.find((c) => c.id === i.productId)!.name : `${i.name} (nuovo ingrediente)`}`),
        ...(fresh.length > 0 ? [`${fresh.length} ingredient${fresh.length === 1 ? 'e non è' : 'i non sono'} a catalogo: ${fresh.length === 1 ? 'verrà creato' : 'verranno creati'} senza fornitore e senza prezzo.`] : []),
      ],
      resolved: payload, state: { fresh: fresh.map((i) => fold(i.name)) },
    };
  },
  async apply(resolved, ctx) {
    const summary = await importRecipes({
      recipes: [{
        name: resolved.name, basePortions: resolved.basePortions, notes: resolved.notes ?? `Importata da ${channelLabel(ctx)}`,
        ...(resolved.piecesPerBatch !== undefined ? { piecesPerBatch: resolved.piecesPerBatch } : {}),
        ingredients: resolved.ingredients.map((i) => (i.productId ? { quantity: i.quantity, unit: i.unit, productId: i.productId } : { quantity: i.quantity, unit: i.unit, createName: i.name })),
      }],
    });
    if (summary.createdRecipes !== 1) {
      throw new BusinessRuleError(`Ricetta non importata: ${summary.skipped[0]?.reason ?? 'motivo non indicato'}`);
    }
    const saved = (await listRecipes(false)).find((r) => fold(r.name) === fold(resolved.name));
    if (!saved) throw new BusinessRuleError('La ricetta non risulta nel catalogo: controlla dal sito.');
    const mismatch = resolved.piecesPerBatch !== undefined && saved.piecesPerBatch !== resolved.piecesPerBatch;
    return {
      lines: [
        `Ricetta «${saved.name}» importata: ${saved.ingredientsCount} ingredienti, ${formatQty(saved.basePortions)} porzioni.`,
        mismatch ? 'La resa in catalogo è diversa da quella confermata. Controllala prima di pianificare.' : saved.piecesPerBatch
          ? `${pieces(saved.piecesPerBatch)} per dose.`
          : `Per aggiungere la resa scrivimi, per esempio, «Resa di ${saved.name} 12 pezzi per dose».`,
        ...(summary.createdIngredients > 0 ? [`${summary.createdIngredients} ingredient${summary.createdIngredients === 1 ? 'e nuovo creato' : 'i nuovi creati'} senza fornitore: prezzo e fornitore si completano dal sito.`] : []),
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
