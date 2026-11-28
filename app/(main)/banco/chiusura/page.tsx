// =============================================================================
// app/(main)/banco/chiusura/page.tsx — V7 «Chiudi il banco · sera»
// (tavola Invenduto-telefono). Un'unica conferma per tutti i prodotti, esito
// per riga con riprova (072). T6: da Oggi/Banco 2 tocchi se i conteggi
// coincidono con il registrato, +1 per ogni conteggio corretto.
// =============================================================================

import type { Metadata } from 'next';
import Link from 'next/link';
import { requireSession } from '@/modules/identity/service';
import { getTodayFinishedGoodsTheoreticalSummary } from '@/modules/reporting/service';
import { getCounterBalances } from '@/modules/inventory/service';
import { CounterCloseForm } from '@/components/banco/CounterCloseForm';
import { SourceStamp } from '@/components/ui/SourceStamp';
import { sectionSource, settleSources } from '@/lib/source-status';
import { romeToday } from '@/modules/inventory/answer';

export const metadata: Metadata = { title: 'Chiudi il banco' };
export const dynamic = 'force-dynamic';

export default async function CounterClosePage() {
  const session = await requireSession();
  const { values, reads } = await settleSources(
    { banco: getTodayFinishedGoodsTheoreticalSummary() },
    { banco: 'banco di oggi' },
  );
  const goods = values.banco ?? [];
  // A banco = rimanenza registrata > 0. Uno zero o un negativo non si «chiude»
  // (il negativo è un'eccezione da spiegare in Oggi, non un avanzo).
  const onCounter = goods.filter((g) => g.remainingTheoretical > 0);
  // P5 (077): saldo della proiezione, rimandato come «saldo visto». Senza di lui la
  // chiusura non si propone (due dispositivi scaricherebbero due volte).
  const bal = await settleSources(
    { saldo: getCounterBalances(onCounter.map((g) => g.sellableProductId)) },
    { saldo: 'saldo del banco' },
  );
  const balances = bal.values.saldo ?? null;
  const products = onCounter.map((g) => ({
    recipeId: g.sellableProductId, name: g.productName, registered: g.remainingTheoretical, openingQty: g.openingQty,
    balance: balances?.[g.sellableProductId] ?? 0,
  }));
  const readable = reads.banco.ok && bal.reads.saldo.ok;

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-2xl mx-auto space-y-4 pb-32">
      <div>
        <Link href="/banco" className="text-sm text-ink-muted hover:text-ink" aria-label="Torna al Banco">← Banco</Link>
        <h1 className="mt-1 text-2xl font-bold text-ink">Chiudi il banco · sera</h1>
        <p className="text-sm text-ink-muted">Conta quello che resta. Un&apos;unica conferma per tutti i prodotti.</p>
        <SourceStamp source={sectionSource([reads.banco, bal.reads.saldo])} retryHref="/banco/chiusura" className="mt-1" />
      </div>
      {readable ? (
        <CounterCloseForm orgId={session.organizationId} userId={session.userId} day={romeToday(new Date())} products={products} canWrite={session.role !== 'viewer'} />
      ) : (
        <p className="rounded-2xl border border-warning-soft bg-warning-light/50 p-4 text-sm text-ink-muted">
          Non riesco a leggere il banco di oggi: senza il registrato non propongo conteggi. Riprova tra poco.
        </p>
      )}
    </div>
  );
}
