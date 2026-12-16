// =============================================================================
// app/(main)/sales/new/page.tsx
// Registrazione manuale di una vendita (seam di ingestione V1 = adapter 'manual').
// ?ordine=<id> apre il riepilogo senza cambiare la prenotazione.
// Alla conferma si registrano consegna, vendita ed eventuale saldo.
// =============================================================================

import type { Metadata } from 'next';
import Link from 'next/link';
import { getSalesRegime } from '@/modules/sales/analytics';
import { listLinkableRecipes } from '@/modules/sales/service';
import { randomUUID } from 'node:crypto';
import { getOrderAccount } from '@/modules/customers/quote-service';
import { requireSession } from '@/modules/identity/service';
import { bookingDeliveryPassage, type PassageReceiptModel } from '@/lib/passage-receipt';
import { pickup as pickupLabel } from '@/components/customers/presentation';
import { RecordSaleForm, type InitialSaleLine, type PickupCheckout } from './RecordSaleForm';

export const metadata: Metadata = { title: 'Registra vendita' };

export default async function NewSalePage(
  props: {
    searchParams: Promise<{ ordine?: string }>;
  }
) {
  const session = await requireSession();
  if (session.role === 'viewer') return (
    <p className="p-6">Hai accesso in sola lettura. <Link className="link" href="/sales">Vai alle vendite</Link></p>
  );
  const searchParams = await props.searchParams;
  // Regime POS (ADR 015): nessuna vendita a mano. Il vecchio indirizzo resta valido ma non
  // offre il comando; il database lo rifiuterebbe comunque (P0272).
  if ((await getSalesRegime()).regime === 'pos') {
    return (
      <div className="mx-auto max-w-2xl space-y-4 p-4 sm:p-6 lg:p-8" data-testid="sales-manual-blocked">
        <h1 className="text-2xl font-bold text-ink">Le vendite arrivano dalla cassa</h1>
        <p className="text-sm text-ink">
          Questa attività è nel regime POS: ogni vendita nasce dallo scontrino battuto in cassa. Inserirne una a mano
          creerebbe un doppione e scalerebbe il banco due volte, quindi qui non si può fare.
        </p>
        <p className="text-sm text-ink-muted">
          Se uno scontrino non compare, non va riscritto: si recupera dalla cassa. Gli scontrini arrivati ma non
          registrati sono negli «Scontrini della cassa».
        </p>
        <div className="flex flex-wrap gap-x-5">
          <Link href="/analytics?vista=conti#vendite" className="inline-flex min-h-[44px] items-center text-sm font-semibold text-primary link">Vendite in Analytics</Link>
          <Link href="/sales/inbox" className="inline-flex min-h-[44px] items-center text-sm font-semibold text-primary link">Scontrini della cassa</Link>
          <Link href="/customers" className="inline-flex min-h-[44px] items-center text-sm font-semibold text-primary link">Prenotazioni e ritiri</Link>
        </div>
      </div>
    );
  }
  const orgId = session.organizationId;

  // Un ritiro non leggibile non deve trasformarsi in una seconda vendita manuale.
  let pickup: PickupCheckout | undefined;
  let initialLines: InitialSaleLine[] | undefined;
  let originPassage: PassageReceiptModel | null = null;
  let initialNotes = '';
  if (searchParams.ordine) {
    try {
      const { order, paid, saleId, reversedSaleIds } = await getOrderAccount(searchParams.ordine);
      if (order.status !== 'delivered' && order.status !== 'ready') return <p className="p-6">
        {order.status === 'cancelled' ? 'Ritiro annullato.' : 'Prima della consegna, porta la prenotazione allo stato «Pronto».'}
        {' '}<Link href={'/customers/' + order.id} className="link">Apri la prenotazione</Link></p>;
      pickup = {
        saleId, previousSales: reversedSaleIds.length, orderId: order.id, paid, requestKey: randomUUID(),
        ready: order.status === 'ready', customer: order.customerName, when: pickupLabel(order.pickupDate, order.pickupTime),
      };
      initialLines = order.items.map((i) => ({
        externalProductRef: i.description,
        recipeName: i.recipeName,
        recipeId: i.recipeId ?? '',
        quantity: String(i.quantity),
        unitPrice: i.unitPrice == null ? '' : String(i.unitPrice),
      }));
      if (!pickup.ready) originPassage = bookingDeliveryPassage(
        {
          customerName: order.customerName,
          deliveredAt: null,
          itemsCount: order.items.length,
          unlinkedItems: order.items.filter((i) => !i.recipeId).length,
          actor: null,
        },
        new Date(),
      );
      initialNotes = `Ritiro prenotazione di ${order.customerName}`;
    } catch {
      return <p className="p-6">Non posso verificare il ritiro. <Link className="link" href="/customers">Torna alle prenotazioni</Link></p>;
    }
  }

  return (
    <RecordSaleForm
      key={pickup?.orderId ?? 'manual'}
      orgId={orgId}
      userId={session.userId}
      originPassage={originPassage}
      draftScope={searchParams.ordine}
      pickup={pickup}
      initialNotes={initialNotes}
      recipes={pickup?.ready && initialLines?.every(l => l.recipeId) ? [] : await listLinkableRecipes()}
      initialLines={initialLines}
    />
  );
}
