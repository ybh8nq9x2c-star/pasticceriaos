import { z } from 'zod';
import type { PracticeState } from './practice-state';

const remainingLine = z.object({
  position: z.number().int().positive(),
  quantity: z.number().min(0).max(1_000_000).refine(n => Math.abs(n * 10_000 - Math.round(n * 10_000)) < 0.00001),
}).strict();

/** Un residuo non indicato resta una domanda aperta. Solo lo zero esplicito vale zero. */
export const intakeSchema = z.object({
  mode: z.enum(['arrival', 'initial']),
  remaining: z.array(remainingLine).max(200).optional(),
}).strict().refine(({ mode, remaining = [] }) =>
  (mode === 'initial' || remaining.length === 0) && new Set(remaining.map(x => x.position)).size === remaining.length,
  'Indica una sola quantità per ogni riga delle giacenze iniziali.');
export type DdtIntake = z.infer<typeof intakeSchema>;

export const packChoiceSchema = z.object({
  position: z.number().int().positive(),
  size: z.number().int().min(1).max(100_000),
  remember: z.boolean(),
}).strict();
export type PackChoice = z.infer<typeof packChoiceSchema>;

export function intakeDate(p: PracticeState): string | null {
  return p.document?.deliveryDate ?? p.document?.date ?? p.date;
}

export function isExpired(expiry: string | null | undefined, today: string): boolean {
  return !!expiry && expiry < today;
}

/** Il contenuto nominale è solo un indizio. Escludi pesi, codici e quantità già espresse in singoli. */
export function suggestedPack(description: string, unit: string | null, quantity: number | null): number | null {
  if (!unit || !/^(?:pz|n|nr|numero|pezzi|pcs)\.?$/i.test(unit.trim()) || !quantity || quantity < 0 || !Number.isInteger(quantity)) return null;
  const text = description.normalize('NFKC').toLowerCase();
  const matches = text.matchAll(/(?:\b(?:pz|pezzi|pcs)\.?\s*(\d{1,3}(?:\.\d{3})+|\d{1,6})\b(?![.,]\d)|(?:^|[^\d.,x/\p{L}])(\d{1,3}(?:\.\d{3})+|\d{1,6})\s*(?:pz|pezzi|pcs)\b)/gu);
  const sizes = new Set<number>();
  for (const m of matches) sizes.add(Number((m[1] ?? m[2]).replaceAll('.', '')));
  const [size] = sizes;
  return sizes.size === 1 && size > quantity && size <= 100_000 && size * quantity <= 1_000_000 ? size : null;
}
