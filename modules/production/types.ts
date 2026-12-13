// =============================================================================
// modules/production/types.ts
// Tipi dominio: piani di produzione e voci piano.
// =============================================================================

export type PlanStatus = 'draft' | 'in_progress' | 'completed' | 'cancelled';

export interface ProductionPlanItem {
  id: string;
  planId: string;
  recipeId: string;
  recipeName: string;   // join da recipes
  recipeEmoji: string | null;
  batchCount: number;
  /** Infornate già registrate a magazzino (produzione rapida o conferma del piano, 063). */
  postedBatchCount: number;
  basePortions: number; // da recipes
  /** Pezzi per dose, solo se la resa della ricetta è in pezzi: una crostata da 8 porzioni è UNA crostata. */
  piecesPerBatch: number | null;
  totalPortions: number; // computed: batchCount * basePortions
  notes: string | null;
  sortOrder: number;
}

/** Esito dichiarato del completamento (RPC complete_production_plan v5, 060). */
export interface PlanCompletionReport {
  consumed: {
    /** Le produzioni precedenti alla 121 non hanno il costo registrato per riga. */
    lineCost?: number | null;
    isPreparation?: boolean;
    ingredientName: string;
    quantity: number;
    unit: string;
    lots: { selected?: boolean; lotNumber: string | null; expiryDate: string; quantity: number; unit: string }[];
    untrackedQuantity: number;
    /** 066: lotti scaduti con residuo NON usati (vuoto per esiti precedenti). */
    expiredLotsSkipped: { lotNumber: string | null; expiryDate: string; quantityRemaining: number; unit: string }[];
  }[];
  skipped: {
    /** null per esiti senza recipe_id. */
    recipeId: string | null;
    recipeName: string;
    ingredientName: string;
    quantity: number;
    recipeUnit: string;
    stockUnit: string;
    reason: 'unit_incompatible' | 'ingredient_other_org';
  }[];
  output: {
    recipeName: string;
    /** Pezzi caricati a banco: l'ottenuto dichiarato, altrimenti infornate × resa. */
    quantity: number;
    ingredientsComplete: boolean;
    /** 092: infornate × resa della ricetta. null per esiti precedenti alla v8. */
    expectedQuantity: number | null;
    /** 092: da dove viene `quantity`. */
    yieldSource: 'declared' | 'recipe';
    batches: number | null;
  }[];
  /** Basta una riga dichiarata per distinguere il resoconto dalle sole stime. */
  consumptionBasis: 'recipe' | 'declared';
  /** true se la RPC ha restituito un esito già registrato (stessa chiave). */
  replayed: boolean;
  /**
   * 093, solo produzione rapida: come le infornate dette sono state contate rispetto al piano del giorno.
   * `fromPlan` erano previste e non ancora registrate, `extra` hanno allungato il piano, `remaining` restano da fare.
   * null per il completamento del piano e per gli esiti precedenti alla 093.
   */
  planLine?: { plannedBefore: number; postedBefore: number; fromPlan: number; extra: number; remaining: number } | null;
}

export interface ProductionPlan {
  id: string;
  organizationId: string;
  planDate: string;     // YYYY-MM-DD
  status: PlanStatus;
  notes: string | null;
  completedAt: string | null;
  /** null per piani completati prima della 060 o non ancora completati. */
  completionReport: PlanCompletionReport | null;
  createdAt: string;
  updatedAt: string;
  items: ProductionPlanItem[];
}

export interface ProductionPlanListItem {
  id: string;
  planDate: string;
  status: PlanStatus;
  notes: string | null;
  itemsCount: number;
  completedAt: string | null;
  createdAt: string;
}

// ── Settimana tipo (template settimanale) ────────────────────────────────────

export interface WeekTemplateItem {
  weekday: number; // 0=domenica … 6=sabato
  recipeId: string;
  recipeName: string;
  batchCount: number;
  isActive: boolean;
}

/** Un giorno della settimana tipo con le sue ricette (per la UI). */
export interface WeekTemplateDay {
  weekday: number;
  items: { recipeId: string; recipeName: string; batchCount: number }[];
}

/** Esito dell'applicazione del template ai giorni. */
export interface ApplyTemplateResult {
  created: string[]; // date YYYY-MM-DD per cui è stato creato un piano
  skipped: string[]; // date che avevano già un piano (non toccate)
}

type PlanSnapshot = { id: string; items: Record<string, [number, number]> };
export type PlanMoveCommand = {
  from: string;
  to: string;
  recipes: string[];
  source: PlanSnapshot;
  target: PlanSnapshot | null;
};
