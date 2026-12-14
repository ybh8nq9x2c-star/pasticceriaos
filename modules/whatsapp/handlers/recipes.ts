// Importazione di una ricetta (testo o foto già trascritta).
//   • nessuna funzione AI del modulo recipe-import: qui si usa solo `importRecipes`
//     (commit), mai `analyzeRecipeImport` (che può chiamare un modello);
//   • una dose illeggibile resta aperta, la resa mancante non si deduce,
//     una ricetta omonima non viene sovrascritta.
import { z } from 'zod';
import { BusinessRuleError } from '@/lib/errors';
import { listRecipes } from '@/modules/catalog/service';
import { importRecipes } from '@/modules/recipe-import/service';
import { fold, formatQty } from '../language';
import { channelLabel, WRITERS, blocked, type WriteAction } from '../contract';

const unit = z.enum(['g', 'kg', 'ml', 'l', 'pz', 'bustina', 'foglio']);
const line = z.object({ name: z.string().trim().min(1).max(200), quantity: z.number().positive().max(1_000_000), unit, productId: z.string().uuid().nullable() }).strict();
const schema = z.object({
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
        `Resa: ${formatQty(payload.basePortions)} porzioni per dose`,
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
        ingredients: resolved.ingredients.map((i) => (i.productId ? { quantity: i.quantity, unit: i.unit, productId: i.productId } : { quantity: i.quantity, unit: i.unit, createName: i.name })),
      }],
    });
    if (summary.createdRecipes !== 1) {
      throw new BusinessRuleError(`Ricetta non importata: ${summary.skipped[0]?.reason ?? 'motivo non indicato'}`);
    }
    const saved = (await listRecipes(false)).find((r) => fold(r.name) === fold(resolved.name));
    if (!saved) throw new BusinessRuleError('La ricetta non risulta nel catalogo: controlla dal sito.');
    return {
      lines: [
        `Ricetta «${saved.name}» importata: ${saved.ingredientsCount} ingredienti, ${formatQty(saved.basePortions)} porzioni.`,
        ...(summary.createdIngredients > 0 ? [`${summary.createdIngredients} ingredient${summary.createdIngredients === 1 ? 'e nuovo creato' : 'i nuovi creati'} senza fornitore: prezzo e fornitore si completano dal sito.`] : []),
      ],
    };
  },
};
