// =============================================================================
// app/(main)/production/quick/page.tsx
// Reduction System R4 (ADR 015): «Scarica per ricetta» non è più un ingresso a sé.
// Il vecchio indirizzo porta al flusso Produzione, dove si registra la produzione
// fatta, conservando il contesto (la ricetta scelta). Le funzioni che registrano
// consumo e finiti restano le stesse (quick_produce → post_production_items).
// =============================================================================

import { redirect } from 'next/navigation';
import { producedHref } from '@/lib/production-links';

export const dynamic = 'force-dynamic';

export default async function QuickProduceRedirect(props: { searchParams: Promise<{ recipe?: string }> }) {
  const { recipe } = await props.searchParams;
  redirect(producedHref(recipe));
}
