import type { Metadata } from 'next';
import Link from 'next/link';
import { OrdersHeader } from '@/components/customers/OrdersHeader';
import { euro, pickup, quoteLabel, wrap } from '@/components/customers/presentation';
import { Badge } from '@/components/ui/Badge';
import { Card } from '@/components/ui/Card';
import { SourceStamp } from '@/components/ui/SourceStamp';
import { sectionSource, settleSources } from '@/lib/source-status';
import { listQuotes } from '@/modules/customers/quote-service';
import { requireSession } from '@/modules/identity/service';

export const metadata: Metadata = { title: 'Preventivi' };

export default async function QuotesPage() {
  const [session, { values, reads }] = await Promise.all([
    requireSession(), settleSources({ quotes: listQuotes() }, { quotes: 'preventivi' }),
  ]);
  return (
    <div className={wrap}>
      <OrdersHeader active="quotes" canWrite={session.role !== 'viewer'} />
      <SourceStamp source={sectionSource([reads.quotes])} retryHref="/customers/quotes" />
      {values.quotes?.length === 0 && <Card className="p-6 text-center">Nessun preventivo registrato.</Card>}
      {[true, false].map(open => {
        const rows = values.quotes?.filter(q => (q.status === 'draft') === open);
        if (!rows?.length) return null;
        return (
          <section key={String(open)}>
            <h2 className="mb-3 text-lg font-bold">{open ? 'In attesa' : 'Accettati e rifiutati'} · {rows.length}</h2>
            <Card as="ul" className="divide-y divide-divider">
              {rows.map(q => (
                <li key={q.id}>
                  <Link href={`/customers/quotes/${q.id}`}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-xl p-4 hover:bg-surface-offset">
                    <div className="min-w-[min(100%,13rem)] flex-1">
                      <span className="font-bold underline underline-offset-2">N. {q.number} · {q.customerName}</span>
                      <p className="text-sm">{q.items[0]?.description}{q.items.length > 1 && ` + ${q.items.length - 1}`}</p>
                      <p className="text-sm text-ink-muted">Ritiro {pickup(q.pickupDate, q.pickupTime)}</p>
                    </div>
                    <div className="tnum">
                      <p className="font-bold">{euro(q.totalAmount)}</p>
                      {q.depositRequested > 0 && <p className="text-sm text-ink-muted">Acconto richiesto {euro(q.depositRequested)}</p>}
                    </div>
                    <Badge variant={open ? 'warning' : q.status === 'accepted' ? 'success' : 'neutral'}>{quoteLabel[q.status]}</Badge>
                  </Link>
                </li>
              ))}
            </Card>
          </section>
        );
      })}
    </div>
  );
}
