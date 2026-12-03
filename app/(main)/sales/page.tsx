// =============================================================================
// app/(main)/sales/page.tsx — vecchio hub «Vendite».
// Reduction System (ADR 015): lo storico e la lettura economica vivono in
// Analytics. Questo indirizzo resta valido e porta lì, conservando giorno e
// periodo quando c'erano. Il dettaglio di uno scontrino (/sales/<id>), gli
// scontrini della cassa (/sales/inbox) e la cassa (/sales/pos) non cambiano.
// =============================================================================
import { redirect } from 'next/navigation';
import { legacySalesHref, romeToday } from '@/modules/sales/period';

export default async function LegacySalesHub(props: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  redirect(legacySalesHref(await props.searchParams, romeToday()));
}
