import { redirect } from 'next/navigation';
import { productMovementHref, type StockCardQuery } from '@/lib/inventory-links';
import { answerTargetSchema } from '@/modules/inventory/schemas';

// Compatibilità con i vecchi link della coda, delle notifiche e dei lotti.
export default async function MovementPage({ searchParams }: { searchParams: Promise<StockCardQuery> }) {
  const { tipo, ingrediente } = await searchParams;
  const target = answerTargetSchema.safeParse({ kind: 'materia', id: ingrediente });
  const initialType = tipo === 'waste' || tipo === 'return_to_supplier' ? tipo : undefined;
  redirect(productMovementHref(target.success ? target.data.id : undefined, initialType));
}
