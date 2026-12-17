// =============================================================================
// modules/catalog/types.ts
// Tipi dominio: prodotti, fornitori, ricette.
// =============================================================================

import type { UnitOfMeasure } from '@/lib/database.types';

export interface Supplier {
  id: string;
  organizationId: string;
  /** Org marketplace collegata (Livello 2+). NULL = fornitore solo-email (Livello 1). */
  supplierOrgId: string | null;
  name: string;
  email: string;
  phone: string | null;
  notes: string | null;
  isActive: boolean;
  createdAt: string;
}

export interface IngredientProduct {
  id: string;
  organizationId: string;
  supplierId: string | null;
  supplierName: string | null; // join da suppliers
  name: string;
  sku: string | null;
  unit: UnitOfMeasure;
  unitPrice: number | null;
  /** 105 — aliquota IVA d'acquisto; null = non indicata. */
  vatRate: number | null;
  notes: string | null;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export type IngredientListItem = IngredientProduct & { isPreparation: boolean; provisional?: boolean };

export interface RecipeIngredient {
  id: string;
  recipeId: string;
  ingredientProductId: string;
  ingredientName: string; // join da ingredient_products
  quantity: number;
  unit: UnitOfMeasure;
  sortOrder: number;
}

export interface Recipe {
  id: string;
  organizationId: string;
  name: string;
  category: string | null;
  emoji: string | null;
  basePortions: number;
  sellPricePerPortion: number | null;
  /** 105 — aliquota IVA di vendita; null = non indicata. */
  vatRate: number | null;
  notes: string | null;
  isActive: boolean;
  ingredients: RecipeIngredient[];
  createdAt: string;
  updatedAt: string;
}

export interface RecipeListItem {
  id: string;
  name: string;
  category: string | null;
  emoji: string | null;
  basePortions: number;
  /** Pezzi per dose, solo se la resa è dichiarata in pezzi (le porzioni non sono pezzi). */
  piecesPerBatch: number | null;
  isActive: boolean;
  ingredientsCount: number;
  createdAt: string;
}
