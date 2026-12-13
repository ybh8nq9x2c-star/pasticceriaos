import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AgentEntry } from '@/components/agent/AgentEntry';
import { ButtonLink } from '@/components/ui/Button';
import { PageHeader } from '@/components/ui/PageHeader';
import { SalesTabs } from '@/components/sales/SalesTabs';
import { businessToday } from '@/lib/business-calendar';
import { NotFoundError } from '@/lib/errors';
import { sectionSource, settleSources } from '@/lib/source-status';
import { SourceStamp } from '@/components/ui/SourceStamp';
import { cn, formatDate } from '@/lib/utils';
import { uuid } from '@/modules/customers/quote-schemas';
import { getQuotePhoto } from '@/modules/customers/quote-service';
import { button } from './presentation';

export async function customerRecord<T>(id: string, read: (id: string) => Promise<T>) {
  if (!uuid.safeParse(id).success) notFound();
  try {
    return await read(id);
  } catch (error) {
    if (error instanceof NotFoundError) notFound();
    throw error;
  }
}

export function OrdersHeader({ active, canWrite }: { active: 'quotes' | 'open' | 'history' | 'due'; canWrite: boolean }) {
  const quotes = active === 'quotes';
  const tabs = [
    { key: 'open', label: 'In corso', href: '/customers' },
    { key: 'quotes', label: 'Preventivi', href: '/customers/quotes' },
    { key: 'due', label: 'Da incassare', href: '/customers?saldi=1' },
    { key: 'history', label: 'Storico', href: '/customers?storico=1' },
  ];
  return <>
    <div><SalesTabs active="customers" /></div>
    <PageHeader title={quotes ? 'Preventivi' : 'Ordini cliente'}
      subtitle={quotes ? 'Conferma i preventivi accettati per organizzare i ritiri.' : 'Prenotazioni, ritiri e pagamenti.'}
      action={canWrite && <ButtonLink className={button} variant="primary" href={quotes ? '/customers/quotes/new' : '/customers/new'}>
        {quotes ? 'Nuovo preventivo' : '+ Nuovo ordine cliente'}
      </ButtonLink>} />
    <div className="flex flex-wrap items-center justify-between gap-3">
      <nav className="flex flex-wrap gap-2" aria-label="Ordini cliente">
        {tabs.map(t => <Link key={t.key} href={t.href} aria-current={active === t.key ? 'page' : undefined}
          className={cn('inline-flex min-h-11 items-center rounded-full border px-3 text-sm font-semibold',
            active === t.key ? 'bg-primary-light text-ink border-primary-soft' : 'bg-surface-2 text-ink-muted border-border')}>
          {t.label}
        </Link>)}
      </nav>
      <CustomerAgent canWrite={canWrite} />
    </div>
  </>;
}

export function CustomerAgent({ canWrite, day, orderId, quoteId }: {
  canWrite: boolean; day?: string; orderId?: string; quoteId?: string;
}) {
  const today = businessToday();
  return <AgentEntry day={day && day !== today ? 'Ritiro del ' + formatDate(day) : 'Oggi'}
    subject={quoteId ? 'Preventivo' : orderId ? 'Prenotazione' : 'Ordini cliente'}
    questions={[
      ...(quoteId ? [{ label: 'Riepiloga il preventivo', say: 'Preventivo ' + quoteId }] : []),
      ...(orderId ? [{ label: 'Saldo della prenotazione', say: 'Saldo prenotazione ' + orderId }] : []),
      { label: 'Preventivi aperti', say: 'Preventivi aperti' },
      { label: 'Da incassare oggi', say: 'Quanto resta da incassare oggi per i ritiri?' },
      ...(canWrite ? [{ label: 'Crea preventivo', say: 'Crea preventivo' }] : []),
    ]}
    chat={{ placeholder: 'Es. Quanto resta da incassare oggi?' }} />;
}

export async function QuotePhoto({ id, retryHref }: { id: string; retryHref: string }) {
  const { values, reads } = await settleSources({ photo: getQuotePhoto(id) }, { photo: 'foto del laboratorio' });
  return (
    <div>
      {values.photo &&
        <a className="link inline-flex min-h-11 items-center" target="_blank" rel="noopener noreferrer" href={values.photo}>
          Apri foto del laboratorio
        </a>}
      {!reads.photo.ok && <SourceStamp source={sectionSource([reads.photo])} retryHref={retryHref} />}
    </div>
  );
}
