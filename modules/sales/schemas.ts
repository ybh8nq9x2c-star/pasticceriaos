// =============================================================================
// modules/sales/schemas.ts
// Validazione input (manuale/mock = seam di ingestione V1) + link prodotto.
// =============================================================================

import { z } from 'zod';

export const manualSaleLineSchema = z.object({
  externalProductRef: z.string().trim().min(1, 'Prodotto obbligatorio'),
  productName: z.string().trim().min(1).optional(),
  quantity: z.coerce.number().positive('La quantità deve essere positiva'),
  unitPrice: z.preprocess(v => typeof v === 'string' && !v.trim() ? null : v, z.coerce.number().finite().min(0).optional().nullable()),
  recipeId: z.string().uuid().optional().nullable(),
  externalLineId: z.string().trim().min(1).optional().nullable(),
});

export const pickupSaleSchema = z.object({
  orderId: z.string().uuid(),
  requestKey: z.string().uuid(),
  previousSales: z.coerce.number().int().nonnegative(),
  expectedPaid: z.coerce.number().finite().nonnegative().multipleOf(0.01),
  collect: z.coerce.number().finite().nonnegative().multipleOf(0.01),
}).strict();
export type PickupSale = z.infer<typeof pickupSaleSchema>;

export const manualSaleSchema = z.object({
  externalSaleId: z.string().trim().min(1, 'ID scontrino obbligatorio'),
  source: z.string().trim().min(1).default('manual'),
  soldAt: z.string().trim().min(1).optional(), // ISO; default = now nel service
  totalAmount: z.coerce.number().min(0).optional().nullable(),
  customerId: z.string().uuid().optional().nullable(),
  notes: z.string().trim().optional().nullable(),
  lines: z.array(manualSaleLineSchema).min(1, 'Almeno una riga'),
});

export type ManualSaleInput = z.infer<typeof manualSaleSchema>;

export const reverseSaleSchema = z.object({
  saleId: z.string().uuid(),
});

/** V5 — «Collega e aggiorna»: righe non collegate di una vendita → ricetta. */
export const linkSaleLinesSchema = z.object({
  saleId: z.string().uuid(),
  links: z
    .array(z.object({ saleLineId: z.string().uuid(), recipeId: z.string().uuid() }))
    .min(1, 'Scegli almeno una ricetta da collegare')
    .max(200),
});

/**
 * Vendita rapida del Banco: pezzi interi per ricetta. `confirmed` è l'impronta della situazione vista
 * nell'avviso («Vendi comunque»): vale solo se sul server è ancora quella.
 */
export const counterSaleSchema = z.object({
  externalSaleId: z.string().trim().min(1, 'ID scontrino obbligatorio').max(120),
  confirmed: z.string().max(200).optional(),
  /** La giornata (Roma) che la pagina mostrava: se sul server è un'altra, la pagina va riletta prima di vendere. */
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  lines: z
    .array(z.object({
      recipeId: z.string().uuid(),
      name: z.string().trim().min(1).max(200),
      quantity: z.coerce.number().int().positive().max(100000),
      // Il server rilegge il listino prima della conferma. Un prezzo digitato vale solo per questa vendita.
      shownPrice: z.number().finite().nonnegative().nullable().optional(),
      enteredPrice: z.number().finite().nonnegative().max(9999999).multipleOf(0.01).optional(),
    }))
    .min(1, 'Almeno una riga')
    .max(100),
});

/** In chat si possono dichiarare anche frazioni di prodotto, come nel form manuale. */
export const chatSaleSchema = counterSaleSchema.extend({
  lines: z.array(counterSaleSchema.shape.lines.element.extend({
    quantity: z.number().positive().max(100000),
    shownPrice: z.number().finite().nonnegative().nullable(),
  })).min(1).max(40),
  day: counterSaleSchema.shape.day.unwrap(),
});
