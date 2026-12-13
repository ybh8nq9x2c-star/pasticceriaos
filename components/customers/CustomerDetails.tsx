import type { CustomerOrder } from '@/modules/customers/types';
import type { CustomerQuote } from '@/modules/customers/quote-types';
import { formatDate } from '@/lib/utils';
import { euro, pickup, quoteLabel } from './presentation';
import { PrintSheet, ShareQuote } from './PrintSheet';

export function Contact({ phone, email }: { phone: string | null; email: string | null }) {
  if (!phone && !email) return null;
  return <div className="flex flex-wrap gap-x-4 text-sm">
    {phone && <a className="link inline-flex min-h-11 items-center" href={`tel:${phone.replace(/[^\d+]/g, '')}`}>{phone}</a>}
    {email && <a className="link inline-flex min-h-11 min-w-0 items-center" href={`mailto:${encodeURIComponent(email)}`}>{email}</a>}
  </div>;
}

export function Items({ data }: { data: CustomerQuote | CustomerOrder }) {
  return (
    <div className="space-y-3">
      <ul className="divide-y divide-divider">
        {data.items.map((row, i) => <li className="flex flex-wrap justify-between gap-2 py-3" key={i}>
          <div className="min-w-[min(100%,10rem)] flex-1">
            <p className="font-bold">{row.quantity} × {row.description}</p>
            {row.notes && <p className="whitespace-pre-line text-sm">{row.notes}</p>}
            {'recipeName' in row && row.recipeName && row.recipeName !== row.description &&
              <p className="text-sm text-ink-muted">Ricetta · {row.recipeName}</p>}
            {row.quantity > 1 && row.unitPrice !== null && <p className="text-sm text-ink-muted">{euro(row.unitPrice)} al pezzo</p>}
          </div>
          <span className="tnum text-sm">{row.unitPrice === null ? 'Prezzo da definire' : euro(row.unitPrice * row.quantity)}</span>
        </li>)}
      </ul>
      {data.notes && <p className="whitespace-pre-line border-t border-divider pt-3">{data.notes}</p>}
    </div>
  );
}

export function QuoteDocument({ quote, bakery, contact }: {
  quote: CustomerQuote; bakery: string; contact: string | null;
}) {
  const heading = `Preventivo n. ${quote.number} · ${formatDate(quote.updatedAt)}`;
  const appointment = `Ritiro ${pickup(quote.pickupDate, quote.pickupTime)}`;
  const rows = quote.items.map(item => ({
    description: `${item.quantity} × ${item.description}${item.quantity > 1 ? ' · ' + euro(item.unitPrice) + ' al pezzo' : ''}`,
    notes: item.notes, amount: euro(item.unitPrice * item.quantity),
  }));
  const terms = `Totale ${euro(quote.totalAmount)}`;
  const advance = quote.depositRequested ? `Acconto richiesto ${euro(quote.depositRequested)}` : null;
  const status = quote.status === 'draft' ? 'Ritiro da confermare con la pasticceria.' : `Preventivo ${quoteLabel[quote.status].toLowerCase()}.`;
  const text = [
    bakery, contact, heading, `Per ${quote.customerName}`, appointment,
    ...rows.map(row => [`${row.description} · ${row.amount}`, row.notes].filter(Boolean).join('\n')),
    quote.notes, terms, advance, status,
  ].filter(Boolean).join('\n');
  return <>
    <PrintSheet label="Stampa o salva PDF">
      <header className="border-b pb-4">
        <p className="text-xl font-bold">{bakery}</p>{contact && <p>{contact}</p>}
      </header>
      <div>
        <h1 className="text-2xl font-bold">{heading}</h1>
        <p className="mt-3">Per {quote.customerName}</p>
        <p>{appointment}</p>
      </div>
      <ul className="divide-y border-y">{rows.map((row, i) =>
        <li key={i} className="flex break-inside-avoid justify-between gap-4 py-3">
          <div className="min-w-0"><p>{row.description}</p>{row.notes && <p className="whitespace-pre-line">{row.notes}</p>}</div>
          <strong className="shrink-0 whitespace-nowrap">{row.amount}</strong>
        </li>)}
      </ul>
      {quote.notes && <p className="whitespace-pre-line">{quote.notes}</p>}
      <footer className="break-inside-avoid">
        <div className="text-right">
          <p className="text-lg font-bold">{terms}</p>{advance && <p>{advance}</p>}
        </div>
        <p className="mt-4">{status}</p>
      </footer>
    </PrintSheet>
    {quote.status !== 'declined' && <ShareQuote text={text} />}
  </>;
}

export function WorkSheet({ order, bakery }: { order: CustomerOrder; bakery: string }) {
  return <PrintSheet label="Stampa scheda di lavorazione">
    <p>{bakery} · Laboratorio</p>
    <header>
      <h1 className="text-2xl font-bold">{order.customerName}</h1>
      <p className="text-xl">Ritiro {pickup(order.pickupDate, order.pickupTime)}</p>
    </header>
    <ul className="divide-y border-y">
      {order.items.map(item => <li key={item.id} className="break-inside-avoid space-y-1 py-3">
        <p className="text-lg font-bold"><span aria-hidden="true">□ </span>{item.quantity} × {item.description}</p>
        <p>{item.recipeName ? `Ricetta · ${item.recipeName}` : 'Articolo senza ricetta collegata'}</p>
        {item.notes && <p className="whitespace-pre-line">{item.notes}</p>}
      </li>)}
    </ul>
    {order.notes && <p className="whitespace-pre-line">{order.notes}</p>}
    <p className="break-inside-avoid">Preparato da ____________________ &nbsp; Verificato da ____________________</p>
  </PrintSheet>;
}
