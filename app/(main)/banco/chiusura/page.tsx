// =============================================================================
// app/(main)/banco/chiusura/page.tsx — V7 «Chiudi il banco · sera»
// (tavola Invenduto-telefono). Un'unica conferma per tutti i prodotti, esito
// per riga con riprova (072). T6: da Oggi/Banco 2 tocchi se i conteggi
// coincidono con il registrato, +1 per ogni conteggio corretto.
// =============================================================================

import type { Metadata } from 'next';
import Link from 'next/link';
import { requireSession } from '@/modules/identity/service';
import { getCounterCloseSnapshot } from '@/modules/reporting/service';
import { DemandAvailability } from '@/components/banco/DemandAvailability';
import { CounterCloseForm } from '@/components/banco/CounterCloseForm';
import { SourceStamp } from '@/components/ui/SourceStamp';
import { sectionSource, settleSources } from '@/lib/source-status';
import { romeToday } from '@/modules/inventory/answer';

export const metadata: Metadata = { title: 'Chiudi il banco' };
export const dynamic = 'force-dynamic';

export default async function CounterClosePage() {
  const session = await requireSession();
  // P5 round 2 (083): UNA lettura. Rimanenza proposta al conteggio e saldo atteso (077)
  // vengono dalla stessa riga, quindi dallo stesso istante: prima erano due query e un
  // movimento nel mezzo lasciava il conteggio sul dato vecchio e il saldo su quello nuovo.
  const { values, reads } = await settleSources(
    { banco: getCounterCloseSnapshot() },
    { banco: 'banco di oggi' },
  );
  const goods = values.banco ?? [];
  // A banco = rimanenza registrata > 0. Uno zero non si «chiude».
  // R4 (092): un saldo NEGATIVO si vede anche qui (sono usciti più pezzi di quelli registrati
  // come prodotti). Non è un avanzo e non viene incluso da solo: chi chiude può dichiarare
  // quanti ne ha contati, e il banco torna a quel numero con una rettifica di conteggio.
  const onCounter = [
    ...goods.filter((g) => g.remainingTheoretical > 0),
    ...goods.filter((g) => g.remainingTheoretical < 0 || (g.remainingTheoretical === 0 && g.balance < 0)),
  ];
  const products = onCounter.map((g) => ({
    recipeId: g.sellableProductId, name: g.productName, registered: g.remainingTheoretical, openingQty: g.openingQty,
    balance: g.balance,
  }));
  const readable = reads.banco.ok;

  return (
    <div className="f0b-page mx-auto max-w-2xl space-y-4 p-4 pb-32 sm:p-6 sm:pb-32 lg:px-8">
      <header>
        <Link href="/banco" className="inline-flex min-h-[44px] items-center font-semibold hover:underline" aria-label="Torna al Banco">← Banco</Link>
        <h1 className="text-3xl font-bold">Chiudi il banco · sera</h1>
        <p>Conta quello che resta e di&apos; quanti pezzi conservi per domani: gli altri escono come invenduto. Un&apos;unica conferma per tutti i prodotti.</p>
      </header>
      <SourceStamp source={sectionSource([reads.banco])} retryHref="/banco/chiusura" section="chiusura" />
      {readable ? (
        <CounterCloseForm orgId={session.organizationId} userId={session.userId} day={romeToday(new Date())} products={products} canWrite={session.role !== 'viewer'} />
      ) : null}
      {session.role !== 'viewer' && <DemandAvailability />}
    </div>
  );
}
