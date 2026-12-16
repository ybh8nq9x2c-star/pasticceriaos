import type { Metadata } from 'next';
import { Suspense } from 'react';
import Link from 'next/link';
import { AgentEntry } from '@/components/agent/AgentEntry';
import { LinkPending } from '@/components/ui/LinkPending';
import { formatDate } from '@/modules/whatsapp/language';
import { requireSession } from '@/modules/identity/service';
import { getHomePulse } from '@/modules/reporting/pulse-service';
import { HomeLive } from '@/components/today/HomeLive';
import { PendingSales, ShiftAlerts } from '@/components/today/Shift';
import { pendingSales, shiftAlerts } from '@/modules/reporting/shift';
import { getFinishedGoodsTheoretical } from '@/modules/reporting/service';
import { counterDay, getCounterPrices, getQuickSoldToday } from '@/modules/sales/counter-service';
import { listOrderAccounts } from '@/modules/customers/quote-service';
import { availabilityFromReads, availabilityNote, counterReservations, fmtPieces, freeLabel, uncertaintyNotes, unlinkedNote } from '@/modules/sales/counter-availability';
import { getSalesDaily, getSalesRegime } from '@/modules/sales/analytics';
import { COVERAGE_LABEL, coverageDetail, isUnknown } from '@/modules/sales/coverage';
import { romeToday } from '@/modules/sales/period';
import { formatCurrency } from '@/lib/utils';
import { QuantityFact } from '@/components/ui/QuantityFact';
import { SourceStamp } from '@/components/ui/SourceStamp';
import { QuickSale } from '@/components/banco/QuickSale';
import { LotLabels } from '@/components/production/LotLabels';
import { ReservationFacts } from '@/components/production/ReservationFacts';
import { CUSTOMER_ORDER_STATUS_LABELS } from '@/modules/customers/types';
import { sectionSource, settleSources } from '@/lib/source-status';
import { recordedStockFact } from '@/lib/fact-state';

export const metadata: Metadata = { title: 'Banco' };
export const dynamic = 'force-dynamic';

export default async function BancoPage({ searchParams }: { searchParams: Promise<{ pezzo?: string; ricetta?: string }> }) {
  const { pezzo, ricetta } = await searchParams;
  const session = await requireSession();
  // La giornata del laboratorio è quella di Roma, la stessa per registro, ritiri e controllo della vendita sul server.
  const today = counterDay();
  const pulse = await getHomePulse(today).catch(() => null);
  const { values, reads } = await settleSources(
    { banco: getFinishedGoodsTheoretical(today), righe: listOrderAccounts(today), rapide: getQuickSoldToday(today), regime: getSalesRegime(), cassa: getSalesDaily(romeToday(), romeToday()) },
    { banco: 'registro del banco di oggi', righe: 'ritiri di oggi', rapide: 'vendite rapide di oggi', regime: 'regime delle vendite', cassa: 'scontrini di oggi' },
  );
  // Regime POS (ADR 015): al Banco non c'è una seconda cassa. Se il regime non si legge, il
  // comando di vendita non viene offerto: meglio un gesto in meno che una vendita doppia.
  const manualSales = values.regime?.regime === 'manual';
  const cassa = values.cassa?.[0] ?? null;
  const goods = values.banco ?? [];
  const availableIds = goods.filter(g => g.remainingTheoretical > 0).map(g => g.sellableProductId);
  const prices = manualSales ? await getCounterPrices(availableIds).catch(() => null) : null;
  // Elenco dei ritiri: le prenotazioni di OGGI ancora aperte, dalla stessa lettura che calcola i pezzi liberi.
  // Prima si leggevano tutte le prenotazioni aperte (di ogni giorno, più le loro righe) per tenerne solo quelle
  // di oggi: una lettura che cresce con lo storico e che il Banco rifaceva a ogni vendita.
  const pickups = (values.righe ?? [])
    .filter(({ order }) => order.status !== 'delivered' && order.status !== 'cancelled')
    .map(({ order: o, due, paid, saleId }) => ({
      ...o, saleId, due, paid, highlighted: !!ricetta && o.items.some(i => i.recipeId === ricetta),
      piecesCount: o.items.reduce((sum, item) => sum + item.quantity, 0),
    }))
    .sort((a, b) => (a.pickupTime ?? '99').localeCompare(b.pickupTime ?? '99'));
  const canWrite = session.role !== 'viewer';
  // Pezzi liberi ora (O-01): a banco secondo il registro meno i ritiri di oggi ancora aperti. Le dosi ancora da
  // sfornare non contano finché la sfornata non è registrata; i ritiri non letti restano «non letti», mai zero.
  const availability = availabilityFromReads(values.banco ?? null, values.righe?.map(a => a.order) ?? null, values.rapide ?? null);
  const reservations = counterReservations(availability);
  const heldByRecipe = new Map(reservations?.map(r => [r.recipeId, r.reservedNow]));
  const byRecipe = new Map(availability.products.map((p) => [p.recipeId, p]));
  const products = goods.filter((g) => g.remainingTheoretical > 0)
    .map((g) => {
      const p = byRecipe.get(g.sellableProductId);
      return {
        recipeId: g.sellableProductId, name: g.productName, remaining: g.remainingTheoretical,
        unitPrice: prices?.get(g.sellableProductId) ?? null,
        pickups: p ? {
          reserved: p.reserved, reservedNow: heldByRecipe.get(p.recipeId),
          free: p.doubt ? p.doubt.free : p.free, freeLabel: freeLabel(p), doubtful: p.doubt !== null,
          note: availabilityNote(p), uncertain: uncertaintyNotes(p),
        } : undefined,
      };
    });
  const pickupsNote = unlinkedNote(availability.unlinked);
  // Regime POS: la cassa non conosce le prenotazioni, quindi qui si elencano i prodotti con ritiri aperti oggi.
  const reservedProducts = availability.products.filter((p) => (p.reserved ?? 0) > 0 || p.doubt !== null);
  const remaining = goods.reduce((sum, g) => sum + g.remainingTheoretical, 0);
  const stockFact = recordedStockFact(goods.some((g) => g.remainingTheoretical < 0) ? -1 : remaining);
  const counterSource = sectionSource([reads.banco]);
  const allergens = products.length > 0 && (
    <Suspense fallback={<p role="status">Lettura degli allergeni in corso…</p>}>
      <LotLabels products={products} />
    </Suspense>
  );

  return (
    <div className="f0b-page group/banco mx-auto max-w-4xl space-y-4 p-4 sm:p-6">
      <HomeLive pulse={pulse} />
      <h1 className="text-3xl font-bold">Banco</h1>
      {!canWrite && <p className="text-ink-muted">Sola lettura. Puoi controllare i prodotti e i ritiri. Per registrare un’operazione chiedi al titolare di cambiare il tuo ruolo.</p>}
      <ShiftAlerts compact alerts={shiftAlerts(availability)} />

      {manualSales ? (
      <section aria-labelledby="vendita" className="space-y-3 rounded-xl border border-border bg-surface-2 p-4 sm:p-5">
        <h2 id="vendita" className="text-2xl font-bold">Vendita rapida</h2>
        {/* Senza il registro del banco la vendita non si offre: la sezione è «non disponibile», non «parziale». */}
        <SourceStamp source={reads.banco.ok ? sectionSource([reads.banco, reads.righe]) : counterSource} section="vendita-rapida" retryHref={canWrite && reads.righe.ok ? undefined : '/banco'} />
        {!prices && <p role="alert">Prezzi non disponibili. Ricarica la pagina prima di vendere.</p>}
        {prices && reads.banco.ok && (
          <QuickSale initialPiece={canWrite ? products.find(p => p.recipeId === pezzo)?.recipeId : undefined}
            products={products} canWrite={canWrite} compact pickupsNote={pickupsNote} day={today}>
            {allergens}
          </QuickSale>
        )}
        {canWrite && (!prices || !reads.banco.ok) && (
          <Link href="/sales/new" className="inline-flex min-h-[44px] items-center font-semibold text-primary link">
            Vendita manuale
          </Link>
        )}
        {!prices && allergens}
      </section>
      ) : (
      <section aria-labelledby="vendita" data-testid="banco-pos-sales" className="space-y-3 rounded-xl border border-border bg-surface-2 p-4 sm:p-5">
        <h2 id="vendita" className="text-2xl font-bold">Vendite dalla cassa</h2>
        {!reads.regime.ok ? (
          <p className="text-warning-strong">Non riesco a leggere il regime delle vendite: per non rischiare una vendita doppia, qui non si registra nulla.</p>
        ) : !cassa ? (
          <p className="text-warning-strong">Non riesco a leggere gli scontrini di oggi. Non è uno zero.</p>
        ) : isUnknown(cassa) ? (
          <p>{COVERAGE_LABEL[cassa.coverage]}: {coverageDetail(cassa)}</p>
        ) : (
          <p>
            <span className="font-mono text-3xl font-semibold tnum">{cassa.receipts}</span>{' '}
            {cassa.receipts === 1 ? 'scontrino' : 'scontrini'} oggi · <span className="font-mono font-semibold tnum">€{formatCurrency(cassa.netAmount)}</span> al netto degli annulli
            <span className="block text-sm text-ink-muted">{COVERAGE_LABEL[cassa.coverage]}: {coverageDetail(cassa)}</span>
          </p>
        )}
        <p className="text-sm text-ink-muted">Ogni vendita nasce dallo scontrino battuto in cassa: qui non se ne inserisce una seconda.</p>
        {reads.regime.ok && (
          <div className="space-y-2 border-t border-divider pt-3" data-testid="banco-pos-free">
            <h3 className="text-xl font-bold">Pezzi liberi ora</h3>
            {!reads.banco.ok || !reads.righe.ok ? (
              <p className="text-warning-strong">Non riesco a leggere {!reads.banco.ok ? 'il registro del banco' : 'i ritiri di oggi'}: non so quanti pezzi sono liberi. Non è uno zero.</p>
            ) : reservedProducts.length === 0 ? (
              <p>{pickupsNote ? 'Verifica gli articoli senza ricetta prima di vendere.' : 'Nessun ritiro aperto oggi. I pezzi a banco sono tutti liberi.'}</p>
            ) : (
              <ul className="divide-y divide-divider">
                {reservedProducts.map((p) => (
                  <li key={p.recipeId} className="space-y-1 py-2" data-testid="banco-pos-free-row">
                    <p className="font-semibold">{p.name}</p>
                    <p className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
                      <span><span className="f0b-label text-ink-muted">A banco</span> <span className="font-mono text-xl tnum">{fmtPieces(p.onHand)}</span></span>
                      <span><span className="f0b-label text-ink-muted">Per i ritiri</span> <span className="font-mono text-xl tnum">{fmtPieces(p.reserved ?? 0)}</span></span>
                      {heldByRecipe.has(p.recipeId) && <span className="tnum">Riservati {fmtPieces(heldByRecipe.get(p.recipeId)!)}</span>}
                      <span><span className="f0b-label font-semibold">Liberi ora</span> <span className="font-mono text-3xl font-semibold tnum">{freeLabel(p)}</span>{p.doubt && <span className="f0b-label text-warning-strong"> incerto</span>}</span>
                    </p>
                    {[availabilityNote(p), ...uncertaintyNotes(p)].filter(Boolean).map((note) => (
                      <p key={note} className="text-warning-strong">{note}</p>
                    ))}
                  </li>
                ))}
              </ul>
            )}
            {pickupsNote && <p className="text-warning-strong">{pickupsNote}</p>}
            <p className="text-sm text-ink-muted">La cassa non conosce le prenotazioni: prima di battere lo scontrino guarda qui. I pezzi ancora da sfornare non sono contati.</p>
          </div>
        )}
        <SourceStamp source={sectionSource([reads.regime, reads.cassa, reads.banco, reads.righe])} section="vendite-cassa" retryHref="/banco" />
        <Link href={`/analytics?periodo=7g&giorno=${romeToday()}#giorno`} className="inline-flex min-h-[44px] items-center font-semibold text-primary link">
          Apri gli scontrini di oggi
        </Link>
        {allergens}
      </section>
      )}

      <PendingSales accounts={pendingSales(values.righe ?? [], manualSales)} canWrite={canWrite} />
      <section aria-labelledby="ritiri" className="space-y-3 rounded-xl border border-border bg-surface-2 p-4 sm:p-5">
        <h2 id="ritiri" className="scroll-mt-20 text-2xl font-bold">Ritiri di oggi</h2>
        {pickups.length > 0 && <p className="hidden text-sm group-has-[[data-cart-active=true]]/banco:block">
          Per aprire un ritiro, completa la vendita rapida o togli i pezzi dal carrello.
        </p>}
        {manualSales && reservations && reservations.length > 0 && (
          <div className="rounded-lg bg-surface-offset px-3 py-2">
            <h3 className="font-semibold">Pezzi riservati</h3>
            <ul className="divide-y divide-divider">{reservations.map(r => (
              <li key={r.recipeId} className="break-words py-2">
                <p className="font-semibold">{r.name}</p>
                <ReservationFacts balance={r} />
              </li>
            ))}</ul>
            <SourceStamp source={sectionSource([reads.banco, reads.righe, reads.rapide])} retryHref="/banco" section="riserve" />
          </div>
        )}
        {!reads.righe.ok ? null : pickups.length === 0 ? (
          <p className="text-ink-muted">Nessun ritiro prenotato per oggi.</p>
        ) : (
          <ul className="divide-y divide-divider">
            {pickups.map((o) => (
              <li key={o.id} className={`flex flex-wrap items-center gap-x-4 gap-y-1 py-2 ${o.highlighted ? 'rounded-lg bg-primary-light px-2' : ''}`}>
                {o.highlighted && <strong className="f0b-label w-full">Contiene {byRecipe.get(ricetta!)?.name ?? 'la ricetta selezionata'}</strong>}
                <span className="shrink-0 font-mono tnum">{o.pickupTime ? o.pickupTime.slice(0, 5) : 'Orario da definire'}</span>
                {/* Mentre si compone una vendita libera, i ritiri restano consultabili senza confondere le due operazioni. */}
                <Link className="link inline-flex min-h-11 min-w-0 flex-1 items-center break-words font-semibold group-has-[[data-cart-active=true]]/banco:hidden" href={`/customers/${o.id}`}>{o.customerName}</Link>
                <span className="hidden min-w-0 flex-1 break-words font-semibold group-has-[[data-cart-active=true]]/banco:block">{o.customerName}</span>
                <span className="text-sm">{CUSTOMER_ORDER_STATUS_LABELS[o.status]}</span>
                {o.totalAmount != null && o.paid > 0 && <span className="text-sm tnum">Totale €{formatCurrency(o.totalAmount)} · ricevuti €{formatCurrency(o.paid)}</span>}
                {o.due != null && <span className="text-sm font-semibold tnum">{o.due > 0 ? 'Saldo €' + formatCurrency(o.due) : 'Saldato'}</span>}
                <QuantityFact quantity={o.piecesCount} unit="pz" size="display" />
                <ul className="w-full break-words text-sm">
                  {o.items.map(i => <li key={i.id}>
                    {fmtPieces(i.quantity)} × {i.description}
                    {!i.recipeId && <span className="text-warning-strong"> · Senza ricetta, escluso dalle riserve</span>}
                  </li>)}
                </ul>
                {canWrite && manualSales && o.status === 'ready' && !o.saleId && (
                  <Link href={`/sales/new?ordine=${o.id}`} aria-label={`Consegna e registra la vendita per ${o.customerName}`}
                    className="link inline-flex min-h-11 items-center font-semibold group-has-[[data-cart-active=true]]/banco:hidden">
                    Consegna e registra la vendita
                  </Link>
                )}
              </li>
            ))}
          </ul>
        )}
        <SourceStamp source={sectionSource([reads.righe])} retryHref="/banco" section="ritiri" />
        {/* «Prossimi ritiri»: la stessa risposta della chat (coperti, mancanti, pronti) subito all'apertura. Il Banco
            ha un tetto di sei gesti (F0b): l'ingresso prende il posto del collegamento, che resta nel pannello. */}
        {reads.righe.ok && (
          <AgentEntry label="Prossimi ritiri" refreshToken={pulse} autoAsk day={formatDate(romeToday(), romeToday())} subject="Banco · ritiri dei clienti"
            questions={[
              { label: 'Prossimi ritiri', ask: { question: 'ritiri.oggi' } },
              { label: 'Saldi di oggi', say: 'Quanto devo incassare oggi dai ritiri?' },
              { label: 'Allergeni e lotti di oggi', say: 'Allergeni e lotti di oggi' },
            ]}
            links={[
              { label: 'Apri i ritiri', href: '/customers' },
              ...(pickups.length ? [{ label: 'Produzione di oggi', href: '/production#production-pickups' }] : []),
              ...(canWrite ? [{ label: 'Nuova prenotazione', href: '/customers/new' }] : []),
              { label: 'Stato del turno', href: '/dashboard#turno' },
              { label: 'Preventivi', href: '/customers/quotes' },
              ...(!pickups.length ? [{ label: 'Vedi altri giorni', href: '/inventory/ritiri' }] : []),
            ]} />
        )}
      </section>

      <section aria-labelledby="chiusura" data-testid="banco-close-card" className="space-y-3 rounded-xl border border-border bg-surface-2 p-4 sm:p-5">
        <h2 id="chiusura" className="text-2xl font-bold">Chiusura</h2>
        {reads.banco.ok && (
          <>
            <QuantityFact quantity={remaining} unit="pz" fact={stockFact} showDetail={false} caption="Rimasti dal registro del banco" align="start" size="display" />
            <p className="text-ink-muted">Conta i pezzi rimasti per registrare l’invenduto.</p>
          </>
        )}
        <SourceStamp source={counterSource} section="chiusura" retryHref={!canWrite ? '/banco' : undefined} />
        <Link href="/banco/chiusura" className="relative inline-flex min-h-[44px] items-center rounded-lg bg-primary px-4 py-2 font-semibold text-primary-fg hover:bg-primary-hover">
          {canWrite ? 'Chiudi il banco' : 'Apri il conteggio'}
          <LinkPending />
        </Link>
      </section>
    </div>
  );
}
