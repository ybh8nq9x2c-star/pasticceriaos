import { doseSum, doses } from './doses';
import { z } from 'zod';
import { isUnitConvertible, unitConversionFactor } from '@/lib/units';
import type { UnitOfMeasure } from '@/lib/database.types';

const unit = z.enum(['g','kg','l','ml','pz','bustina','foglio']);
const fingerprint = z.string().regex(/^[a-f0-9]{32}$/);
const version = z.object({
  recipeId: z.string().uuid(), name: z.string(), output: z.number(), fingerprint,
  lines: z.array(z.object({
    id: z.string().uuid(), name: z.string().nullable(), unit,
    quantity: z.number().positive(), stockUnit: unit.nullable(),
  })),
});
export const versionsSchema = z.array(z.object({
  current: version, planned: version.nullable(), total: z.number().nonnegative(), posted: z.number().nonnegative(),
}));
export type Version = z.infer<typeof version>;
export type RecipeVersions = z.infer<typeof versionsSchema>[number];
export type AvailableLot = { id: string; number: string | null; expiry: string; remaining: number; unit: UnitOfMeasure };
export type Alternative = {
  id: string; name: string; unit: UnitOfMeasure; base: boolean; lots?: AvailableLot[]; stock?: number;
};
export const usageSchema = z.object({
  recipeId: z.string().uuid(), seen: fingerprint, selected: fingerprint, batches: doses,
  lines: z.array(z.object({
    originalId: z.string().uuid(), productId: z.string().uuid(), unit, lotId: z.string().uuid().optional(),
    quantity: z.number().finite().positive().lt(100000000),
  }).strict()).max(1000),
}, { invalid_type_error: 'Controlla i consumi e indica la resa per le dosi parziali.' }).strict().refine(value => new Set(value.lines.map(line => line.originalId)).size === value.lines.length,
  'Hai indicato due volte lo stesso ingrediente.');
export type Usage = z.infer<typeof usageSchema>;

export function parseUsage(value: unknown) {
  if (value == null || value === '') return undefined;
  if (typeof value !== 'string') return value;
  try { return JSON.parse(value); } catch { return null; }
}

export type UsageDraft = {
  selected?: string;
  entries?: Record<string, { productId?: string; amount?: string; lotId?: string }>;
};

export function substituteOptions(items: Alternative[], line: Version['lines'][number]) {
  if (items.some(x => x.id === line.id && x.base)) return [];
  return items.filter(x => !x.base && x.id !== line.id && isUnitConvertible(x.unit, line.unit));
}

export function usageFor(row: RecipeVersions, draft: UsageDraft = {}, products: Alternative[] = []) {
  const { current, planned } = row;
  const changed = !!planned && current.fingerprint !== planned.fingerprint;
  const choice = changed && planned.fingerprint === draft.selected ? planned : current;
  const batches = doseSum(row.total - row.posted);
  const lines: Usage['lines'] = [];
  let error = changed && draft.selected !== choice.fingerprint ? 'Scegli la versione usata per ' + current.name + '.' : '';
  if (!choice.lines.length && !error) error = 'La versione scelta è senza ingredienti.';
  let reduced = choice.lines.length > 0;
  for (const line of choice.lines) {
    const entry = draft.entries?.[line.id];
    const raw = entry?.amount?.trim().replace(',', '.') ?? '';
    const productId = entry?.productId || line.id;
    const product = products.find(p => p.id === productId);
    const stockUnit = productId === line.id ? line.stockUnit : product?.unit;
    const factor = stockUnit && unitConversionFactor(line.unit, stockUnit);
    const amount = raw ? Number(raw) : line.quantity * batches;
    if (!raw || amount + 1e-10 >= line.quantity * batches) reduced = false;
    if (!factor) {
      error = 'Controlla le unità di misura di ' + line.name + '.';
    } else {
      const stock = amount * factor;
      if (Math.abs(stock - Number(stock.toFixed(4))) > 1e-10 || stock >= 1000000) {
        error = 'Il magazzino registra ' + (product?.name ?? line.name) + ' in ' + stockUnit + ' con quattro decimali. Controlla la quantità.';
      }
      if (product?.base && stockUnit === 'pz' && !Number.isInteger(stock)) {
        error = 'Indica un numero intero di pezzi per ' + line.name + '.';
      }
    }
    if (entry?.lotId) {
      const lot = product?.lots?.find(l => l.id === entry.lotId);
      const conversion = lot && unitConversionFactor(line.unit, lot.unit);
      if (!lot || !conversion || amount * conversion > lot.remaining + 1e-10) {
        error = 'Il lotto scelto non copre la quantità indicata per ' + (product?.name ?? line.name) + '.';
      }
    }
    if (!raw && productId === line.id && !entry?.lotId) continue;
    if (!/^\d{1,8}(?:\.\d{1,7})?$/.test(raw) || Number(raw) <= 0) {
      error = 'Indica la quantità usata per ' + line.name + ' in ' + line.unit + '.';
      continue;
    }
    lines.push({
      originalId: line.id, productId, unit: line.unit, quantity: Number(raw),
      ...(entry?.lotId ? { lotId: entry.lotId } : {}),
    });
  }
  const usage: Usage = { recipeId: current.recipeId, seen: current.fingerprint, selected: choice.fingerprint, batches, lines };
  return { changed, choice, usage, error, reduced };
}
