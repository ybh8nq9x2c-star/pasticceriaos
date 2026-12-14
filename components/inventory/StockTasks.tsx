import Link from 'next/link';
import { ButtonLink } from '@/components/ui/Button';
import { SourceStamp } from '@/components/ui/SourceStamp';
import { sectionSource, settleSources } from '@/lib/source-status';
import { FACT_LABELS } from '@/lib/fact-state';
import { expiryPhrase } from '@/lib/expiry';
import { formatQuantityFull } from '@/lib/units';
import { UNIT_SHORT } from '@/lib/utils';
import { getExpiringBatches } from '@/modules/inventory/service';
import { listReceipts } from '@/modules/goods-receipts/service';
import type { SupplyLine } from '@/modules/ordering/replenishment';

const list = 'divide-y divide-divider rounded-xl border border-border bg-surface-2';
const row = 'flex flex-wrap items-center justify-between gap-2 p-3';
const text = 'min-w-0 grow basis-48 break-words';
const link = 'link inline-flex min-h-[44px] items-center';

export async function Arrivals({ lines, canWrite }: { lines: SupplyLine[] | null; canWrite: boolean }) {
  const { values, reads } = await settleSources({
    open: listReceipts({ status: ['draft', 'expected', 'partial'] }),
  }, { open: 'ricevimenti in corso' });
  const receipts = values.open;
  const linked = new Set(receipts?.map(r => r.purchaseOrderId));
  const orders = new Map((lines ?? []).filter(l => l.orderStatus !== 'draft' &&
    l.quantityOrdered > (l.quantityReceived ?? 0) && !linked.has(l.orderId)).map(l => [l.orderId, l]));
  const complete = receipts && receipts.length < 200;
  return <>
    <div className="flex flex-wrap justify-between gap-2">
      <Link href="/receipts?tab=all" className={link}>Tutti i ricevimenti</Link>
      {canWrite && <ButtonLink variant="primary" href="/receipts/new">Nuova consegna</ButtonLink>}
    </div>
    <SourceStamp source={sectionSource([reads.open])} section="ricevimenti" retryHref="/inventory?vista=ricevi" />
    {receipts && !complete && <p>Ultime 200 pratiche. Verifica gli altri arrivi dalla scheda ordine.</p>}
    {receipts && !receipts.length && lines && !orders.size && <p>Nessun ricevimento aperto o ordine in attesa.</p>}
    {!!receipts?.length && <ul className={list}>{receipts.map(r => <li className={row} key={r.id}>
      <div className={text}>
        <strong>{r.supplierName ?? 'Fornitore da indicare'}</strong>
        <p className="text-sm text-ink-muted">{r.status === 'partial' ? 'Parziale' : r.status === 'expected' ? FACT_LABELS.expected : 'In corso'}
          {r.ddtNumber && ' · DDT ' + r.ddtNumber} · {r.receivedCount} di {r.linesCount} righe · {r.createdAt.slice(0, 10).split('-').reverse().join('/')}</p>
      </div>
      <ButtonLink href={`/receipts/${r.id}`}>{canWrite ? 'Riprendi' : 'Apri'}</ButtonLink>
    </li>)}</ul>}
    {!!orders.size && <><h3 className="font-semibold">Ordini con merce ancora da ricevere</h3>
      <ul className={list}>{Array.from(orders.values()).sort((a,b) => (a.expectedDate ?? 'z').localeCompare(b.expectedDate ?? 'z')).map(l => {
        const check = !complete || !canWrite || l.orderStatus === 'sent' && ['pending','failed'].includes(l.dispatchOutcome ?? '');
        return <li key={l.orderId} className={row}>
          <div className={text}><Link className="link" href={`/orders/${l.orderId}`}>{l.supplierName ?? 'Ordine'} · {l.orderId.slice(0, 8)}</Link>
            <p className="text-sm text-ink-muted">{l.orderStatus === 'partial' ? 'Parziale' : l.orderStatus === 'confirmed' ? 'Confermato' : 'Da confermare'} · {l.expectedDate?.split('-').reverse().join('/') ?? 'Data da definire'}</p>
          </div>
          <ButtonLink href={check ? `/orders/${l.orderId}` : `/receipts/new?order=${l.orderId}`}>{check ? 'Controlla' : 'Ricevi'}</ButtonLink>
        </li>;
      })}</ul></>}
  </>;
}

export async function LotTasks() {
  const { values, reads } = await settleSources({ lots: getExpiringBatches(7) }, { lots: 'scadenze' });
  return <>
    <div className="flex flex-wrap gap-x-5">
      <Link className={link} href="/inventory/lotti">Confronta lotti e giacenze</Link>
      <Link className={link} href="/inventory/batches">Scadenze e ricette</Link>
    </div>
    <SourceStamp section="scadenze" source={sectionSource([reads.lots])} retryHref="/inventory?vista=lotti" />
    {values.lots && (values.lots.length ? <ul className={list}>{values.lots.map(l =>
      <li key={l.batchId} className={row}>
        <div className={text}>
          <strong>{l.ingredientName}</strong> · {formatQuantityFull(l.quantityRemaining)} {UNIT_SHORT[l.unit]}
          <p className="text-sm text-ink-muted">{l.supplierName} · Lotto {l.lotNumber ?? 'senza numero'}</p>
          <p className={l.daysToExpiry <= 0 ? 'font-semibold text-warning-strong' : 'text-ink'}>{expiryPhrase(l.daysToExpiry)} · {l.expiryDate.split('-').reverse().join('/')}</p>
        </div>
        <ButtonLink href={`/inventory/scheda/materia/${l.ingredientProductId}/dettaglio?lotto=${l.batchId}`}>Apri lotto</ButtonLink>
      </li>)}</ul> : <p>Nessun lotto scaduto o in scadenza entro 7 giorni.</p>)}
  </>;
}
