'use client';

import type { KeyboardEvent } from 'react';
import Link from 'next/link';
import { Badge } from '@/components/ui/Badge';
import { LinkPending } from '@/components/ui/LinkPending';
import { DocumentAmount } from './DocumentAmounts';
import { documentCause } from '@/modules/documents/cause';
import { documentTitle, type ListedDocument } from '@/modules/documents/types';
import { documentDetailHref } from '@/lib/documents-links';
import { documentFact, FACT_BADGE } from '@/lib/fact-state';
import styles from './DocumentList.module.css';

const date = new Intl.DateTimeFormat('it-IT', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const price = new Intl.NumberFormat('it-IT', { currency: 'EUR', style: 'currency' });

function moveFocus(event: KeyboardEvent<HTMLAnchorElement>) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const row = event.currentTarget.closest('tr');
  if (!row || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
  const next = event.key === 'ArrowUp' ? row.previousElementSibling : row.nextElementSibling;
  const target = next?.querySelector<HTMLAnchorElement>('a')
    ?? (event.key === 'ArrowUp' ? document.getElementById('document-search') : null);
  if (!target) return;
  event.preventDefault();
  target.focus({ preventScroll: true });
  (next ?? target).scrollIntoView({ block: 'nearest' });
}

function DocumentRow({ item: d, returnHref }: { item: ListedDocument; returnHref: string }) {
  const fact = documentFact(d.documentStatus, d.openAnomalies);
  const cause = documentCause(d);
  const title = documentTitle(d.documentType, d.documentNumber || '#' + d.id.slice(0, 8));
  const supplier = d.supplierName || d.supplierNameRead || 'Fornitore da indicare';
  const action = d.documentStatus === 'anomaly' ? 'Verifica' : d.documentStatus === 'received'
    ? (d.verificationLimit === 'order_copy' ? 'Controlla' : 'Confronta') : 'Apri';
  return (
    <tr className={styles.row} data-testid="document-row">
      <td className={styles.document}>
        <Link prefetch={false} className={styles.detail} onKeyDown={moveFocus}
          href={documentDetailHref(d.id, returnHref)} data-testid="document-card"
          aria-label={`Apri ${title}, ${supplier} del ${date.format(new Date(d.documentDate))}`}>
          <span className="block text-base">{title}</span>
          <time dateTime={d.documentDate} className="tnum text-xs font-normal text-ink-muted">{date.format(new Date(d.documentDate))}</time>
          <LinkPending />
        </Link>
      </td>
      <td className={styles.supplier}>
        {supplier}
        {!d.supplierName && d.supplierNameRead && <span className="block text-xs text-warning-strong">Da collegare</span>}
      </td>
      <td className={styles.state}>
        <span className={styles.label}>
          <Badge size="sm" variant={!fact ? 'neutral' : d.documentStatus === 'anomaly' ? 'danger' : FACT_BADGE[fact.state]}>
            {fact?.label ?? 'Archiviato'}
          </Badge>
        </span>
        {cause && <p className={styles.cause} data-testid="document-cause">{cause}</p>}
      </td>
      <td className={styles.amount + ' tnum'}>
        {d.readingAmount ? <DocumentAmount amount={d.readingAmount} />
          : d.totalAmount !== null ? price.format(d.totalAmount) : null}
        <span className="block text-xs font-normal text-ink-muted">{d.linesCount} {d.linesCount === 1 ? 'riga' : 'righe'}</span>
      </td>
      <td className={styles.actions}>
        {d.purchaseOrderId && (
          <Link prefetch={false} href={`/orders/${d.purchaseOrderId}`} data-testid="document-order-link" className={styles.order}>
            Ordine #{d.purchaseOrderId.slice(0, 8)}<LinkPending />
          </Link>
        )}
        <span aria-hidden className={styles.open}>{action} →</span>
      </td>
    </tr>
  );
}

export function DocumentList({ items, returnHref }: { items: ListedDocument[]; returnHref: string }) {
  return (
    <div className="overflow-hidden rounded-xl border border-border bg-surface-2">
      <table id="document-list" className="block w-full table-fixed text-left md:table" aria-label="Documenti dei fornitori">
        <thead className="hidden border-b border-divider bg-surface-offset text-xs text-ink-muted md:table-header-group">
          <tr>
            <th scope="col" className="w-[22%] py-3 pl-4">Documento</th>
            <th scope="col" className="w-[20%]">Fornitore</th>
            <th scope="col">Stato e motivo</th>
            <th scope="col" className="w-[16%] pr-3 text-right">Importo</th>
            <th scope="col" className="w-36 pr-4 text-right">Azioni</th>
          </tr>
        </thead>
        <tbody className="block divide-y divide-divider md:table-row-group">
          {items.map(item => <DocumentRow key={item.id} item={item} returnHref={returnHref} />)}
        </tbody>
      </table>
    </div>
  );
}
