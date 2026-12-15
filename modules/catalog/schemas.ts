// =============================================================================
// modules/catalog/schemas.ts
// Zod schemas per catalog: suppliers, ingredient_products, recipes.
// =============================================================================

import { z } from 'zod';
import { IN_CHUNK } from '@/lib/supabase/paging';
import { vatRateField } from '@/modules/fiscal/vat';

const UNITS = ['g', 'kg', 'ml', 'l', 'pz', 'bustina', 'foglio'] as const;

// ---------------------------------------------------------------------------
// Supplier
// ---------------------------------------------------------------------------

export const createSupplierSchema = z.object({
  name: z.string().trim().min(1, 'Il nome è obbligatorio').max(200),
  email: z
    .string()
    .trim()
    .email('Email non valida')
    .toLowerCase(),
  phone: z.string().trim().max(50).optional().or(z.literal('')),
  notes: z.string().trim().max(1000).optional().or(z.literal('')),
});

export const updateSupplierSchema = createSupplierSchema.partial().extend({
  isActive: z.boolean().optional(),
});

// ---------------------------------------------------------------------------
// IngredientProduct
// ---------------------------------------------------------------------------

// In scheda e in creazione accettiamo l'intero importo, senza separatori delle migliaia.
// La colonna del registro prezzi è numeric(18,8).
export const ingredientPriceField = z.string().trim()
  .regex(/^(?:\d+(?:[.,]\d{1,8})?|[.,]\d{1,8})?$/, 'Scrivi il prezzo senza separatori delle migliaia e con al massimo 8 decimali, per esempio 1,25.')
  .transform((value) => value === '' ? null : Number(value.replace(',', '.')))
  .pipe(z.number().finite().lt(10_000_000_000, 'Il prezzo può avere al massimo 10 cifre intere.').nullable());

export const createIngredientSchema = z.object({
  name: z.string().trim().min(1, 'Il nome è obbligatorio').max(200),
  sku: z.string().trim().max(50).optional().or(z.literal('')),
  unit: z.enum(UNITS, { errorMap: () => ({ message: 'Unità di misura non valida' }) }),
  supplierId: z.string().uuid().nullish().or(z.literal('')),
  unitPrice: ingredientPriceField.optional(),
  /** 105 — aliquota IVA d'acquisto (il prezzo resta IVA esclusa). */
  vatRate: vatRateField,
  notes: z.string().trim().max(1000).optional().or(z.literal('')),
});

export const updateIngredientSchema = createIngredientSchema.partial().extend({
  // «Completa il costo» passa String(numero), anche in notazione scientifica per i prezzi minimi.
  unitPrice: z.string().trim().transform(v => v ? Number(v.replace(',', '.')) : null)
    .pipe(z.number().finite().min(0, 'Il prezzo non può essere negativo').nullable()).optional(),
  isActive: z.boolean().optional(),
});

// La modifica della scheda non abilita la disattivazione e richiede la versione letta.
export const editIngredientSchema = createIngredientSchema.partial().extend({
  updatedAt: z.string().datetime({ offset: true }),
  unitPrice: ingredientPriceField.refine((value): value is number => value !== null,
    'Un prezzo registrato non si può cancellare. Ripristina il prezzo o inseriscine uno nuovo.').optional(),
}).strict();
export type EditIngredientInput = z.infer<typeof editIngredientSchema>;

// Assegnazione massiva di un fornitore a più ingredienti (colma i "buchi").
export const assignSupplierBulkSchema = z.object({
  ingredientIds: z.array(z.string().uuid()).min(1, 'Seleziona almeno un ingrediente')
    .max(IN_CHUNK, 'Seleziona una pagina alla volta.'),
  supplierId: z.string().uuid('Fornitore non valido'),
});

// ---------------------------------------------------------------------------
// Recipe
// ---------------------------------------------------------------------------

const recipeIngredientLineSchema = z.object({
  ingredientProductId: z.string().uuid('ID ingrediente non valido'),
  quantity: z
    .string().trim()
    .regex(/^(?:\d+(?:[.,]\d*)?|[.,]\d+)$/, 'Inserisci solo la quantità, senza unità di misura.')
    .transform((v) => Number(v.replace(',', '.')))
    .pipe(z.number().positive('La quantità deve essere maggiore di 0')
      .max(999999.9999, 'La quantità supera il limite di 999999,9999.')
      .refine((value) => Number(value.toFixed(4)) === value, 'Usa al massimo quattro decimali.')),
  unit: z.enum(UNITS),
  sortOrder: z.coerce.number().int().min(0).optional().default(0),
});

const recipeLinesSchema = z.array(recipeIngredientLineSchema)
  .min(1, 'Aggiungi almeno un ingrediente')
  .refine((lines) => new Set(lines.map((line) => line.ingredientProductId.toLowerCase())).size === lines.length,
    'Lo stesso ingrediente compare più volte. Somma le quantità in una sola riga.');

export const piecesPerBatchSchema = z.number().int().positive().max(100_000);

export const completeRecipeYieldSchema = z.object({
  recipeId: z.string().uuid(),
  name: z.string().min(1).max(200),
  updatedAt: z.string().datetime({ offset: true }),
  piecesPerBatch: piecesPerBatchSchema,
}).strict();
export type CompleteRecipeYieldInput = z.infer<typeof completeRecipeYieldSchema>;

export const createRecipeSchema = z.object({
  piecesPerBatch: piecesPerBatchSchema.optional(),
  name: z.string().trim().min(1, 'Il nome è obbligatorio').max(200),
  category: z.string().trim().max(100).optional().or(z.literal('')),
  emoji: z.string().trim().max(10).optional().or(z.literal('')),
  basePortions: z.coerce
    .number()
    .int('Le porzioni devono essere un numero intero')
    .positive('Le porzioni devono essere maggiori di 0'),
  sellPricePerPortion: z
    .union([z.string(), z.number(), z.null()])
    .optional()
    .transform((v) => {
      if (v === null || v === undefined) return null;
      const s = String(v).trim();
      if (s === '') return null;
      return parseFloat(s.replace(',', '.'));
    })
    .pipe(z.number().min(0, 'Il prezzo di vendita non può essere negativo').nullable()),
  /** 105 — aliquota IVA di vendita: serve a scorporare il prezzo in vetrina. */
  vatRate: vatRateField,
  notes: z.string().trim().max(2000).optional().or(z.literal('')),
  ingredients: recipeLinesSchema,
});

export const updateRecipeSchema = createRecipeSchema.omit({ ingredients: true, piecesPerBatch: true }).partial().extend({
  ingredients: recipeLinesSchema.optional(),
  isActive: z.boolean().optional(),
});

// ---------------------------------------------------------------------------
// V6 — «Completa il costo» di una ricetta: solo prezzi mancanti, resa e
// prezzo di vendita. Nessun write-path nuovo: il service riusa updateIngredient
// e updateRecipe, quindi gli stessi schemi qui sopra rivalidano ogni campo.
// ---------------------------------------------------------------------------

const positiveDecimal = (msg: string) =>
  z
    .union([z.string(), z.number()])
    .transform((v) => (typeof v === 'number' ? v : parseFloat(v.trim().replace(',', '.'))))
    .pipe(z.number({ invalid_type_error: msg }).finite(msg).positive(msg));

export const completeRecipeCostSchema = z
  .object({
    prices: z
      .array(
        z.object({
          ingredientProductId: z.string().uuid('ID ingrediente non valido'),
          unitPrice: positiveDecimal('Il prezzo deve essere un numero maggiore di 0'),
        }),
      )
      .max(100)
      .default([]),
    basePortions: z.coerce
      .number()
      .int('Le porzioni devono essere un numero intero')
      .positive('Le porzioni devono essere maggiori di 0')
      .optional(),
    sellPricePerPortion: positiveDecimal('Il prezzo di vendita deve essere maggiore di 0').optional(),
    /** 105 — aliquota IVA di vendita della ricetta. */
    vatRate: vatRateField,
    /** 105 — aliquote d'acquisto degli ingredienti che non ce l'hanno. */
    vatRates: z.array(z.object({ ingredientProductId: z.string().uuid('ID ingrediente non valido'), vatRate: vatRateField })).max(100).default([]),
  })
  .refine((v) => v.prices.length > 0 || v.basePortions !== undefined || v.sellPricePerPortion !== undefined
    || (v.vatRate !== undefined && v.vatRate !== null) || v.vatRates.length > 0, {
    message: 'Niente da salvare',
  });

// ---------------------------------------------------------------------------
// ADR 007 (069) — registrazione di un prezzo (RPC record_ingredient_price).
// Fonti ammesse dal client: manual, invoice (riga di fattura verificata), import.
// ---------------------------------------------------------------------------

export const recordPriceSchema = z
  .object({
    ingredientProductId: z.string().uuid('ID ingrediente non valido'),
    unitPrice: z.number().finite().min(0, 'Il prezzo non può essere negativo'),
    unit: z.enum(UNITS),
    source: z.enum(['manual', 'invoice', 'import']),
    sourceId: z.string().uuid().nullish(),
    notes: z.string().trim().max(500).nullish(),
    /** 091: applica anche se la fattura è più vecchia del prezzo corrente (richiesta esplicita). */
    allowLate: z.boolean().optional(),
  })
  .refine((v) => (v.source === 'invoice') === !!v.sourceId, {
    message: 'Solo un prezzo da fattura ha (e richiede) la riga del documento',
  });

export type RecordPriceInput = z.infer<typeof recordPriceSchema>;

export type CreateSupplierInput    = z.infer<typeof createSupplierSchema>;
export type UpdateSupplierInput    = z.infer<typeof updateSupplierSchema>;
export type CreateIngredientInput  = z.infer<typeof createIngredientSchema>;
export type UpdateIngredientInput  = z.infer<typeof updateIngredientSchema>;
export type AssignSupplierBulkInput = z.infer<typeof assignSupplierBulkSchema>;
export type CreateRecipeInput      = z.infer<typeof createRecipeSchema>;
export type UpdateRecipeInput      = z.infer<typeof updateRecipeSchema>;
export type CompleteRecipeCostInput = z.infer<typeof completeRecipeCostSchema>;
