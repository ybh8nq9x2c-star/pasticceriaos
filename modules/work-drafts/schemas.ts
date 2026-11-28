// =============================================================================
// modules/work-drafts/schemas.ts — ADR 011 (073). Il payload è input non fidato:
// forma del form validata qui, limite di dimensione PRIMA della RPC (che lo
// ricontrolla). Solo i due tipi sul server (D2 = C): piano e revisione import.
// =============================================================================

import { z } from 'zod';

export const WORK_DRAFT_KINDS = ['plan', 'recipe-import'] as const;
export type WorkDraftKind = (typeof WORK_DRAFT_KINDS)[number];

/** Limiti in byte del JSON: il piano è piccolo, la revisione import può essere ricca. */
export const WORK_DRAFT_MAX_BYTES: Record<WorkDraftKind, number> = {
  plan: 32 * 1024,
  'recipe-import': 256 * 1024,
};

const str = (max: number) => z.string().max(max);

export const planDraftPayloadSchema = z
  .object({
    planDate: str(10),
    notes: str(2000),
    rows: z.array(z.object({ recipeId: str(64), batchCount: str(16), notes: str(500) }).strict()).max(200),
  })
  .strict();

/** Revisione import: albero del wizard; si valida la forma esterna e la dimensione. */
export const importDraftPayloadSchema = z
  .object({
    recipes: z.array(z.object({ name: str(200), ingredients: z.array(z.unknown()).max(300) }).passthrough()).max(200),
    partial: z.unknown().optional(),
    warnings: z.array(str(500)).max(100).optional(),
  })
  .passthrough();

export const saveWorkDraftSchema = z.object({
  kind: z.enum(WORK_DRAFT_KINDS),
  payload: z.unknown(),
  openRow: z.string().max(200).nullable().optional(),
  requestKey: z.string().uuid().nullable().optional(),
  /** P3 round 2 (081): scrittore (istanza del form) e sequenza crescente, confrontati in save_work_draft. */
  writerId: z.string().uuid(),
  seq: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
});

/** Scarto della propria bozza con la sequenza dello scrittore (lapide, 081). */
export const discardWorkDraftSchema = z.object({
  kind: z.enum(WORK_DRAFT_KINDS),
  writerId: z.string().uuid(),
  seq: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
});

export function parseDraftPayload(kind: WorkDraftKind, payload: unknown): Record<string, unknown> {
  const parsed = kind === 'plan' ? planDraftPayloadSchema.parse(payload) : importDraftPayloadSchema.parse(payload);
  const bytes = new TextEncoder().encode(JSON.stringify(parsed)).length;
  if (bytes > WORK_DRAFT_MAX_BYTES[kind]) {
    throw new z.ZodError([
      { code: 'custom', path: ['payload'], message: `Bozza troppo grande (${Math.round(bytes / 1024)} KB, massimo ${WORK_DRAFT_MAX_BYTES[kind] / 1024} KB).` },
    ]);
  }
  return parsed as Record<string, unknown>;
}
