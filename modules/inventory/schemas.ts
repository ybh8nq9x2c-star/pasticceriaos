// =============================================================================
// modules/inventory/schemas.ts
// Zod schemas per inventory movements e threshold update.
// =============================================================================

import { z } from 'zod';

const MOVEMENT_TYPES = [
  'purchase_receipt',
  'production_usage',
  'waste',
  'manual_adjustment',
  'initial_stock',
  'return_to_supplier',
] as const;

const UNITS = ['g', 'kg', 'ml', 'l', 'pz', 'bustina', 'foglio'] as const;

// ---------------------------------------------------------------------------
// Registra un movimento di magazzino manuale
// ---------------------------------------------------------------------------

export const createMovementSchema = z
  .object({
    ingredientProductId: z.string().uuid('ID ingrediente non valido'),
    requestKey: z.string().uuid().optional(),
    movementType: z.enum(MOVEMENT_TYPES, {
      errorMap: () => ({ message: 'Tipo movimento non valido' }),
    }),
    quantityDelta: z
      .string()
      .transform((v) => parseFloat(v.replace(',', '.')))
      .pipe(z.number().refine((n) => n !== 0, { message: 'La quantità non può essere 0' })),
    unit: z.enum(UNITS),
    notes: z.string().trim().max(500).optional().or(z.literal('')),
    referenceType: z.string().trim().max(50).nullish().or(z.literal('')),
    referenceId:   z.string().uuid().nullish().or(z.literal('')),
  })
  .refine(
    (data) =>
      data.movementType !== 'manual_adjustment' ||
      (data.notes && data.notes.trim().length > 0),
    {
      message: 'Le note sono obbligatorie per gli aggiustamenti manuali',
      path: ['notes'],
    },
  );

// ---------------------------------------------------------------------------
// Aggiorna soglia minima per un ingrediente
// ---------------------------------------------------------------------------

export const updateThresholdSchema = z.object({
  ingredientProductId: z.string().uuid(),
  minThreshold: z
    .string()
    .transform((v) => parseFloat(v.replace(',', '.')))
    .pipe(z.number().min(0, 'La soglia non può essere negativa')),
});

// ---------------------------------------------------------------------------
// Rettifica al conteggio reale: porta lo stock ESATTAMENTE al valore contato.
// Il delta firmato viene calcolato server-side (manual_adjustment).
// ---------------------------------------------------------------------------

export const adjustStockSchema = z.object({
  ingredientProductId: z.string().uuid('ID ingrediente non valido'),
  countedQuantity: z
    .string()
    .transform((v) => parseFloat(v.replace(',', '.')))
    .pipe(z.number().min(0, 'Il conteggio non può essere negativo')),
  unit: z.enum(UNITS),
  /**
   * Saldo che l'operatore aveva davanti quando ha contato, nella stessa unità del conteggio.
   * Se nel frattempo è cambiato, il database respinge il conteggio (P0271) invece di applicarlo alla cieca.
   */
  expectedQuantity: z
    .string()
    .transform((v) => parseFloat(v.replace(',', '.')))
    .pipe(z.number().min(-1_000_000_000).max(1_000_000_000))
    .optional(),
  /** Identità del gesto: lo stesso conteggio ripetuto (risposta persa) non scrive un secondo movimento. */
  requestKey: z.string().uuid().optional(),
});

// ---------------------------------------------------------------------------
// Carico iniziale: shortcut per initial_stock movement
// ---------------------------------------------------------------------------

export const initialStockSchema = z.object({
  ingredientProductId: z.string().uuid('ID ingrediente non valido'),
  quantity: z
    .string()
    .transform((v) => parseFloat(v.replace(',', '.')))
    .pipe(z.number().positive('La quantità deve essere maggiore di 0')),
  unit: z.enum(UNITS),
  notes: z.string().trim().max(500).optional().or(z.literal('')),
});

// ---------------------------------------------------------------------------
// Registrazione lotto ingrediente (alla ricezione ordine)
// ---------------------------------------------------------------------------

export const createBatchSchema = z.object({
  ingredientProductId: z.string().uuid('ID ingrediente non valido'),
  purchaseOrderId: z.string().uuid().nullish().or(z.literal('')),
  // nullish: difesa in profondità — il form non espone questi campi e
  // formData.get() può produrre null a monte (root cause BUG-02).
  lotNumber: z.string().trim().max(100).nullish().or(z.literal('')),
  expiryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Data scadenza non valida'),
  quantity: z
    .string()
    .transform((v) => parseFloat(v.replace(',', '.')))
    .pipe(z.number().positive('La quantità deve essere maggiore di 0')),
  unit: z.enum(UNITS),
  notes: z.string().trim().max(500).nullish().or(z.literal('')),
});

// ---------------------------------------------------------------------------
// Invenduto / scarto PRODOTTI FINITI (P0-3) — dominio finished goods, MAI
// materie prime. Motivi preset: finiscono nella nota del movimento (audit).
// ---------------------------------------------------------------------------

export const WASTE_REASONS = ['Invenduto', 'Danneggiato', 'Scaduto', 'Altro'] as const;

export const recordFinishedGoodsWasteSchema = z.object({
  recipeId: z.string().uuid('Prodotto non valido'),
  quantity: z
    .union([z.string(), z.number()])
    .transform((v) => (typeof v === 'number' ? v : parseFloat(v.replace(',', '.'))))
    .pipe(z.number().positive('La quantità deve essere maggiore di 0').max(100_000, 'Quantità fuori range')),
  reason: z.enum(WASTE_REASONS),
  note: z.string().trim().max(300).optional().or(z.literal('')),
  /** 092: chiave del comando. Lo stesso scarto ripetuto non si registra due volte. */
  requestKey: z.preprocess((v) => (v === '' || v === null ? undefined : v), z.string().uuid('Richiesta non valida').optional()),
});

/**
 * 092 — uscita di una materia prima (scarto o reso al fornitore): registro e lotti
 * nella stessa transazione. `batchId` = il lotto che esce; senza, la RPC attribuisce
 * per scadenza (scarto) o chiede il lotto se ce n'è più d'uno aperto (reso).
 */
export const stockExitSchema = z.object({
  ingredientProductId: z.string().uuid('ID ingrediente non valido'),
  kind: z.enum(['waste', 'return_to_supplier']),
  quantity: z
    .union([z.string(), z.number()])
    .transform((v) => (typeof v === 'number' ? v : parseFloat(v.replace(',', '.'))))
    .pipe(z.number().positive('La quantità deve essere maggiore di 0').max(1_000_000, 'Quantità fuori range')),
  unit: z.enum(UNITS),
  batchId: z.preprocess((v) => (v === '' || v === null ? undefined : v), z.string().uuid('Lotto non valido').optional()),
  notes: z.string().trim().max(500).optional().or(z.literal('')),
  requestKey: z.preprocess((v) => (v === '' || v === null ? undefined : v), z.string().uuid('Richiesta non valida').optional()),
});
export type StockExitInput = z.infer<typeof stockExitSchema>;

/**
 * V7 — chiusura banco multi-prodotto (072). Una riga per prodotto incluso:
 * chiave stabile (riprova senza doppioni), ricetta, pezzi avanzati ≥ 0
 * (0 = «nessuno scarto», nessun movimento). Massimo 200 righe.
 */
export const closeCounterSchema = z.object({
  lines: z
    .array(
      z.object({
        key: z.string().uuid('Riga non valida'),
        recipeId: z.string().uuid('Prodotto non valido'),
        // 092: pezzi CONTATI a banco (rilevazione) e pezzi da SCARTARE fra quelli contati.
        // Conservati = contati − scartati. La differenza fra contati e registrati è una
        // rettifica di conteggio che la RPC registra a parte: né vendita né scarto.
        counted: z
          .union([z.string(), z.number()])
          .transform((v) => (typeof v === 'number' ? v : parseFloat(v.replace(',', '.'))))
          .pipe(z.number().min(0, 'I contati non possono essere negativi').max(100_000, 'Quantità fuori range')),
        waste: z
          .union([z.string(), z.number()])
          .transform((v) => (typeof v === 'number' ? v : parseFloat(v.replace(',', '.'))))
          .pipe(z.number().min(0, 'Gli scartati non possono essere negativi').max(100_000, 'Quantità fuori range')),
        // P5 (077): saldo del banco che chi ha contato aveva davanti; la RPC lo confronta sotto lock.
        expectedBalance: z.number().finite('Saldo non valido'),
      }).refine((l) => l.waste <= l.counted, { message: 'Non puoi scartare più pezzi di quelli contati', path: ['waste'] }),
    )
    .min(1, 'Seleziona almeno un prodotto')
    .max(200, 'Troppi prodotti in una chiusura'),
});
export type CloseCounterInput = z.infer<typeof closeCounterSchema>;

export type CreateMovementInput  = z.infer<typeof createMovementSchema>;
export type UpdateThresholdInput = z.infer<typeof updateThresholdSchema>;
export type AdjustStockInput     = z.infer<typeof adjustStockSchema>;
export type InitialStockInput    = z.infer<typeof initialStockSchema>;
export type CreateBatchInput     = z.infer<typeof createBatchSchema>;
export type RecordFinishedGoodsWasteInput = z.infer<typeof recordFinishedGoodsWasteSchema>;

// ---------------------------------------------------------------------------
// V3 — ricerca «Quanto ho adesso?» e schede risposta (solo lettura)
// ---------------------------------------------------------------------------

/**
 * Testo di ricerca per prodotto, ricetta o lotto. Caratteri ammessi: lettere,
 * cifre, spazi e la punteggiatura dei nomi e dei codici lotto. Niente `%`, `,`,
 * `(`: il valore va in un filtro `ilike` e non deve poterne cambiare la forma.
 */
export const stockSearchSchema = z.object({
  q: z
    .string()
    .trim()
    .min(2, 'Scrivi almeno 2 caratteri')
    .max(60, 'Massimo 60 caratteri')
    .regex(/^[\p{L}\p{N} .'’\-/_]+$/u, 'Usa solo lettere, numeri, spazi e - . / _ \''),
});
export type StockSearchInput = z.infer<typeof stockSearchSchema>;

export const answerKindSchema = z.enum(['materia', 'finito']);
export type AnswerKind = z.infer<typeof answerKindSchema>;

export const answerTargetSchema = z.object({
  kind: answerKindSchema,
  id: z.string().uuid('Identificativo non valido'),
});

export const isoDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Data non valida')
  .refine((s) => !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s), 'Data non valida');

// V4: stessi filtri per la lista movimenti e per l'export CSV.
export const LEDGER_MOVEMENT_TYPES = [
  'purchase_receipt', 'production_usage', 'preparation_output', 'waste', 'manual_adjustment',
  'initial_stock', 'return_to_supplier', 'sale_deduction', 'sale_reversal',
] as const;

/** Massimo di righe dell'export CSV (la pagina ne mostra 100). */
export const MOVEMENTS_EXPORT_LIMIT = 5000;

export const movementsFilterSchema = z
  .object({
    ingredient: z.string().uuid().optional(),
    tipo: z.enum(LEDGER_MOVEMENT_TYPES).optional(),
    dal: isoDateSchema.optional(),
    al: isoDateSchema.optional(),
  })
  .strict()
  .refine((f) => !f.dal || !f.al || f.dal <= f.al, { message: 'Il periodo non è valido: «dal» è dopo «al»', path: ['al'] });
export type MovementsFilter = z.infer<typeof movementsFilterSchema>;

/**
 * Lettura indulgente per la PAGINA: un parametro non valido viene ignorato
 * (lista più ampia, mai un errore) e segnalato. L'export usa lo schema stretto.
 */
export function lenientMovementsFilter(raw: Record<string, unknown>): { filter: MovementsFilter; ignored: string[] } {
  const filter: MovementsFilter = {};
  const ignored: string[] = [];
  const shape = { ingredient: z.string().uuid(), tipo: z.enum(LEDGER_MOVEMENT_TYPES), dal: isoDateSchema, al: isoDateSchema };
  for (const key of Object.keys(shape) as Array<keyof typeof shape>) {
    const v = raw[key];
    if (v === undefined || v === '') continue;
    const r = shape[key].safeParse(v);
    if (r.success) (filter as Record<string, string>)[key] = r.data;
    else ignored.push(key);
  }
  if (filter.dal && filter.al && filter.dal > filter.al) {
    delete filter.al;
    ignored.push('al');
  }
  return { filter, ignored };
}
