// =============================================================================
// modules/production/schemas.ts
// Zod schemas per production plans.
// =============================================================================

import { doses, doseInput } from './doses';
import { z } from 'zod';
import { usageSchema, parseUsage } from './actual-usage';

// ---------------------------------------------------------------------------
// Plan Item
// ---------------------------------------------------------------------------

const planItemSchema = z.object({
  recipeId:   z.string().uuid('ID ricetta non valido'),
  batchCount: doseInput,
  notes:     z.string().trim().max(500).nullish().or(z.literal('')),
  sortOrder: z.coerce.number().int().min(0).optional().default(0),
});

// ---------------------------------------------------------------------------
// Create Production Plan
// ---------------------------------------------------------------------------

export const createPlanSchema = z.object({
  planDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Data non valida (YYYY-MM-DD)'),
  notes: z.string().trim().max(1000).optional().or(z.literal('')),
  items: z
    .array(planItemSchema)
    .min(1, 'Aggiungi almeno una ricetta al piano'),
  /** V5 / ADR 008: chiave della bozza; un ritentativo non crea un secondo piano. */
  requestKey: z.string().uuid().optional().or(z.literal('')),
});

// ---------------------------------------------------------------------------
// Update Production Plan (header only; items replaced separately)
// ---------------------------------------------------------------------------

export const updatePlanSchema = z.object({
  planDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Data non valida')
    .optional(),
  notes:  z.string().trim().max(1000).optional().or(z.literal('')),
  status: z.enum(['draft', 'in_progress', 'completed', 'cancelled']).optional(),
  items:  z.array(planItemSchema).min(1).optional(),
});

// ---------------------------------------------------------------------------
// Add Single Item to Draft Plan
// ---------------------------------------------------------------------------

export const addPlanItemSchema = planItemSchema;

// ---------------------------------------------------------------------------
// Scarico produzione rapido (una ricetta × n batch, senza piano formale)
// ---------------------------------------------------------------------------

export const quickProduceSchema = z.object({
  usage: z.preprocess(parseUsage, usageSchema.optional()),
  recipeId: z.string().uuid('Ricetta non valida'),
  batchCount: doseInput,
  /**
   * 092: pezzi OTTENUTI davvero. Vuoto = la resa della ricetta. Non cambia il consumo
   * degli ingredienti. Per le righe con una pesata si usa il totale dichiarato.
   */
  actualOutput: z.preprocess(
    (v) => (v === '' || v === null || v === undefined ? undefined : typeof v === 'string' ? Number(v.replace(',', '.')) : v),
    z.number({ invalid_type_error: 'Ottenuto non valido' }).min(0, 'L\'ottenuto non può essere negativo').max(1_000_000, 'Ottenuto fuori range').optional(),
  ),
  /** 092: chiave del comando. Lo stesso invio ripetuto non consuma due volte. */
  requestKey: z.preprocess((v) => (v === '' || v === null ? undefined : v), z.string().uuid('Richiesta non valida').optional()),
  /** 092: impronta di dosi e resa vista alla proposta; se la ricetta è cambiata la conferma si ferma. */
  expectedFingerprint: z.preprocess((v) => (v === '' || v === null ? undefined : v), z.string().max(64).optional()),
});

/** 092: completamento del piano con chiave e ottenuti per ricetta. */
export const completePlanOptionsSchema = z.object({
  usage: z.array(usageSchema).max(1000).optional(),
  requestKey: z.string().uuid('Richiesta non valida').optional(),
  actuals: z.array(z.object({
    recipeId: z.string().uuid('Ricetta non valida'),
    actualOutput: z.number().min(0, 'L\'ottenuto non può essere negativo').max(1_000_000, 'Ottenuto fuori range'),
  })).max(100).optional(),
});
export type CompletePlanOptions = z.infer<typeof completePlanOptionsSchema>;

// ---------------------------------------------------------------------------
// Settimana tipo (template settimanale di produzione)
// ---------------------------------------------------------------------------

const templateItemSchema = z.object({
  weekday:    z.coerce.number().int().min(0).max(6), // 0=domenica … 6=sabato
  recipeId:   z.string().uuid('Ricetta non valida'),
  batchCount: doseInput,
});

export const saveWeekTemplateSchema = z.object({
  items: z.array(templateItemSchema).max(300),
});

export type CreatePlanInput      = z.infer<typeof createPlanSchema>;
export type UpdatePlanInput      = z.infer<typeof updatePlanSchema>;
export type AddPlanItemInput     = z.infer<typeof addPlanItemSchema>;
export type PlanItemInput        = z.infer<typeof planItemSchema>;
export type QuickProduceInput    = z.infer<typeof quickProduceSchema>;
export type SaveWeekTemplateInput = z.infer<typeof saveWeekTemplateSchema>;

// Copertura delle ricette secondo le giacenze (sola lettura). Senza `items`:
// tutte le ricette attive, una dose ciascuna.
export const recipeCoverageSchema = z.object({
  items: z.array(z.object({
    recipeId: z.string().uuid(),
    batches: doses.max(999),
  }).strict()).min(1).max(20).optional(),
}).strict();
export type RecipeCoverageInput = z.infer<typeof recipeCoverageSchema>;

export const suggestStockPlanSchema = z.object({
  planDate: z.string().date(),
  count: z.number().int().min(1).max(40),
  avoidRecipeIds: z.array(z.string().uuid()).max(40).optional(),
}).strict();
export const checkStockPlanSchema = z.object({
  planDate: z.string().date(),
  items: z.array(z.object({ recipeId: z.string().uuid(), batchCount: doses }).strict()).min(1).max(40),
}).strict();
export type StockPlanInput = z.infer<typeof suggestStockPlanSchema> | z.infer<typeof checkStockPlanSchema>;

/** Simulazione del piano di un giorno: il giorno e le ricette chieste (le righe della bozza si aggiungono da sole). */
/** «Ho coperto i ritiri di domani mattina?»: giorno, ultima fascia compresa (null = tutto il giorno), ricette. */
export const pickupCoverageSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  until: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable(),
  recipeIds: z.array(z.string().uuid()).max(10).optional(),
}).strict();

export const simulationWorldSchema = z.object({
  planDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  recipeIds: z.array(z.string().uuid()).min(1).max(20),
}).strict();

// ── Forno per le 7:30 (punto 5, migration 099) ───────────────────────────────
export const ovenWorldSchema = z.object({
  recipeId: z.string().uuid(),
  /** Occupazioni del forno da leggere: [from, until), istanti. */
  from: z.string().datetime({ offset: true }),
  until: z.string().datetime({ offset: true }),
}).strict();

/** Dati del forno di una ricetta da salvare per i lavori futuri: solo quelli presenti cambiano. */
export const ovenValuesSchema = z.object({
  piecesPerLoad: z.number().int().min(1).max(100_000),
  prepMinutes: z.number().int().min(0).max(2880),
  restMinutes: z.number().int().min(0).max(4320),
  bakeMinutes: z.number().int().min(1).max(1440),
  capacityLoads: z.number().int().min(1).max(50),
}).partial().strict();
export const saveOvenProfileSchema = z.object({
  recipeId: z.string().uuid(),
  values: ovenValuesSchema.refine((v) => Object.keys(v).length > 0, 'Nessun dato del forno da salvare.'),
}).strict();
export type OvenValues = z.infer<typeof ovenValuesSchema>;
