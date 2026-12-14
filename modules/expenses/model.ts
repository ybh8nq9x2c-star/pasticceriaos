import { addDays } from '@/lib/business-calendar';
import { z } from 'zod';

export const labels = {
  staff: 'Personale e contributi',
  energy: 'Elettricità',
  utilities: 'Gas, acqua e altre utenze',
  rent: 'Affitto e spese del locale',
  packaging: 'Imballaggi',
  fees: 'Commissioni e consegne',
  maintenance: 'Manutenzione e servizi',
  other: 'Altre spese operative',
  food: 'Materie prime del venduto',
  waste: 'Scarti e invenduto',
} as const;
export type Expense = keyof typeof labels;
export const categories = Object.keys(labels) as Expense[];
export const overheads = categories.filter((k) => k !== 'food' && k !== 'waste');
export const monthKey = z.string().regex(/^(19|20|21)\d{2}-(0[1-9]|1[0-2])$/);
const cents = z.number().int().min(0).max(99_999_999_999).nullable();
export const amountsSchema = z
  .object({
    staff: cents,
    energy: cents,
    utilities: cents,
    rent: cents,
    packaging: cents,
    fees: cents,
    maintenance: cents,
    other: cents,
    food: cents,
    waste: cents,
  })
  .strict();
export type Amounts = z.infer<typeof amountsSchema>;

export const monthSchema = z.object({
  month: monthKey,
  revision: z.number().int().nonnegative(),
  regime: z.enum(['ordinario', 'forfettario', '']),
  estimated: z.boolean(),
  amounts: amountsSchema,
});
export type ExpenseMonth = z.infer<typeof monthSchema>;

export function parseAmount(raw: string): number | null {
  const value = raw.trim();
  if (!value) return null;
  if (!/^\d{1,9}([,.]\d{1,2})?$/.test(value)) throw new Error('Importo non valido. Usa al massimo due decimali.');
  const [whole, fraction = ''] = value.split(/[,.]/);
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
}

export function quota(amount: number, days: number, first: number, last: number) {
  // La differenza fra progressivi evita di perdere centesimi su periodi contigui.
  return Math.round((amount * last) / days) - Math.round((amount * (first - 1)) / days);
}

// La bolletta copre anche il giorno finale. Le quote sommate restituiscono l’importo originale.
export function splitBill(amount: number, from: string, to: string) {
  const valid = z.string().date();
  if (
    !Number.isSafeInteger(amount) ||
    amount < 0 ||
    !valid.safeParse(from).success ||
    !valid.safeParse(to).success ||
    from > to ||
    to > addDays(from, 365)
  )
    throw new Error('Scegli un intervallo di massimo 366 giorni.');
  const days = Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;
  const portions: { month: string; cents: number; days: number }[] = [];
  for (let i = 1; i <= days; i++) {
    const month = addDays(from, i - 1).slice(0, 7);
    if (portions.at(-1)?.month !== month) portions.push({ month, cents: 0, days: 0 });
    const line = portions[portions.length - 1];
    line.cents += quota(amount, days, i, i);
    line.days++;
  }
  return portions;
}
