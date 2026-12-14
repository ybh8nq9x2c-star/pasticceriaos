'use client';

import { useState } from 'react';
import Link from 'next/link';
import { ArrowRight, ChevronRight } from 'lucide-react';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { DetailDisclosure } from '@/components/ui/DetailDisclosure';
import { Input, Select } from '@/components/ui/Input';
import { formatUnitPrice } from '@/lib/price-format';
import { formatQuantityFull } from '@/lib/units';
import { formatCurrency, formatDate, UNIT_SHORT } from '@/lib/utils';
import type { StockAnalytics } from '@/modules/inventory/analytics';

const money = (cents: number | null) => cents === null ? 'Non disponibile' : formatCurrency(cents / 100) + ' €';
const link = 'link inline-flex min-h-[44px] max-w-full items-center gap-2 text-sm font-bold text-primary';
const row = 'flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-1 py-2';
const amount = 'min-w-0 text-right font-bold tnum';
const note = 'text-xs text-ink-muted';

type Props = { stock: StockAnalytics; detail: boolean; href: string };

function ExpirySummary({ stock, href }: Pick<Props, 'stock' | 'href'>) {
  const { expiring, plannedCents, uncoveredCents } = stock.windows[0];
  const expired = stock.bands.find((band) => band.key === 'expired')?.count ?? 0;
  const noLots = stock.products === 0;
  const count = expiring.count;
  return (
    <div data-testid="stock-summary" className="min-w-0 space-y-3 [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
        <h2 className="text-xl font-bold text-ink">Scadenze di oggi</h2>
        <time className={note} dateTime={stock.today}>{formatDate(stock.today).replace(/ [0-9]{4}$/, '')}</time>
      </div>
      {count > 0 ? (
        <div className="space-y-1">
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
            {uncoveredCents === null ? <Badge variant="warning">Stima incompleta</Badge> : (
              <>
                <strong className="text-3xl text-ink tnum">{money(uncoveredCents)}</strong>
                <Badge variant={uncoveredCents > 0 ? 'warning' : 'neutral'}>Senza impiego previsto</Badge>
              </>
            )}
          </div>
          <p className={note}>
            {expiring.unpriced ? `${expiring.unpriced} ${expiring.unpriced === 1 ? 'lotto senza prezzo' : 'lotti senza prezzo'}.`
              : `Scorte in scadenza per ${money(expiring.valueCents)}.`}
            {plannedCents !== null && ` I piani ne coprono ${money(plannedCents)}.`}
            {!stock.plansAvailable && ' Impieghi da verificare nei piani.'}
          </p>
        </div>
      ) : (
        <p className="text-sm text-ink">{noLots ? 'Nessuna giacenza registrata.' : 'Nessun lotto verificato scade oggi.'}
          {!!stock.expiring.count && ` Entro il ${formatDate(stock.through)} ${stock.expiring.count === 1 ? 'scade un lotto' : 'scadono ' + stock.expiring.count + ' lotti'}.`}
        </p>
      )}
      {(expired > 0 || stock.anomalies.length > 0) && (
        <p className="text-xs text-warning-strong">
          {expired > 0 && `${expired} ${expired === 1 ? 'lotto scaduto' : 'lotti scaduti'}. `}
          {stock.anomalies.length > 0 && `Scorte escluse dalla stima per anomalie su ${stock.anomalies.length} ${stock.anomalies.length === 1 ? 'prodotto' : 'prodotti'}.`}
        </p>
      )}
      <Link href={href} className={link + ' w-full justify-between border-t border-divider pt-2'}>
        {count === 0 ? 'Controlla il magazzino' : count === 1 ? 'Controlla il lotto' : `Controlla i ${count} lotti`}
        <ArrowRight className="size-5 shrink-0" aria-hidden="true" />
      </Link>
    </div>
  );
}

export function StockPanel({ stock, detail, href }: Props) {
  if (!detail) return <ExpirySummary stock={stock} href={href} />;
  return (
    <div data-testid="stock-detail" className="min-w-0 space-y-5 text-ink [overflow-wrap:anywhere]">
      <div className="grid min-w-0 grid-cols-1 gap-6 md:grid-cols-2 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <div className="min-w-0 space-y-3">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
            <h2 className="text-xl font-bold">Scorte registrate</h2>
            <time className={note} dateTime={stock.today}>{formatDate(stock.today)}</time>
          </div>
          <div className="space-y-1">
            <p className="text-3xl font-bold tnum">{stock.products ? money(stock.balanceCents) : 'Nessuna giacenza'}</p>
            <p className={note}>Ingredienti e basi ai prezzi correnti. Banco escluso.</p>
            {stock.unpricedProducts > 0 && (
              <p className="text-xs text-warning-strong">
                {stock.balanceCents !== null && 'Valore parziale. '}
                {stock.unpricedProducts} {stock.unpricedProducts === 1 ? 'prodotto senza prezzo.' : 'prodotti senza prezzo.'}
              </p>
            )}
          </div>
          {stock.products > 0 && (
            <>
              <dl className="divide-y divide-divider text-sm">
                {stock.bands.map((band) => (
                  <div key={band.key} className={row}>
                    <dt className={band.key === 'expired' && band.count ? 'font-bold text-danger-hover' : ''}>
                      {band.label}
                      {band.unpriced > 0 && <span className="block text-xs text-warning-strong">{band.unpriced} senza prezzo</span>}
                    </dt>
                    <dd className={amount}>{money(band.valueCents)}</dd>
                  </div>
                ))}
              </dl>
              <p className={note}>Le fasce includono le giacenze positive che coincidono con il registro. Per le basi conta il costo di ciascun lotto, che può differire dal prezzo corrente.</p>
            </>
          )}
          {stock.anomalies.length > 0 && (
            <div className="space-y-2 border-t border-divider pt-3">
              <h3 className="font-bold text-warning-strong">Esclusi dalle fasce ({stock.anomalies.length})</h3>
              <ul className="divide-y divide-divider">
                {stock.anomalies.map((a) => (
                  <li key={a.productId}>
                    <Link href={`/inventory/lotti?ingrediente=${a.productId}`} className={link + ' justify-between'}>
                      {a.name} · {formatQuantityFull(a.quantity)} {UNIT_SHORT[a.unit]}
                      <ArrowRight aria-hidden="true" className="size-4 shrink-0" />
                    </Link>
                    <p className={note + ' pb-2'}>{a.reason}</p>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <Link className={link} href="/inventory/lotti">Verifica giacenze e lotti <ArrowRight className="size-4" aria-hidden="true" /></Link>
        </div>
        <div className="min-w-0 border-t border-divider pt-4 md:border-l md:border-t-0 md:pl-6 md:pt-0">
          <StockLotList windows={stock.windows} lots={stock.lots} bands={stock.bands} plansAvailable={stock.plansAvailable} />
        </div>
      </div>
      <DetailDisclosure label="Prodotti a banco" testId="stock-counter">
        <p className={note}>Il saldo per ricetta comprende produzioni, vendite, storni, conteggi e scarti. Le uscite non identificano sempre il lotto, quindi le scadenze a banco restano fuori dalla stima.</p>
        {stock.counter === null ? <p className="text-sm text-warning-strong">Saldi a banco non disponibili.</p>
          : stock.counter.length === 0 ? <p className="text-sm">Nessun saldo diverso da zero a banco.</p>
            : <dl className="divide-y divide-divider text-sm">{stock.counter.map((item) => (
              <div key={item.recipeId} className={row}>
                <dt>{item.name}</dt>
                <dd className={amount + (item.quantity < 0 ? ' text-warning-strong' : '')}>
                  {formatQuantityFull(item.quantity)} {item.quantity === 1 ? 'porzione' : 'porzioni'}
                  {item.quantity < 0 && ' · Saldo negativo'}
                </dd>
              </div>
            ))}</dl>}
        <Link className={link} href="/inventory?sezione=banco">Vai al banco <ArrowRight className="size-4" aria-hidden="true" /></Link>
      </DetailDisclosure>
    </div>
  );
}

const PAGE = 6;
type LotProps = Pick<StockAnalytics, 'windows' | 'lots' | 'bands' | 'plansAvailable'>;

function StockLotList({ windows, lots, bands, plansAvailable }: LotProps) {
  const [filter, setFilter] = useState(windows.find(w => w.expiring.count)?.days.toString() ?? '0');
  const [page, setPage] = useState(0);
  const [query, setQuery] = useState('');
  const selected = windows.find(w => String(w.days) === filter);
  const band = selected?.expiring ?? bands.find(b => b.key === filter);
  const valid = lots.filter(lot => selected
    ? lot.expiry && lot.band !== 'expired' && lot.expiry <= selected.through
    : lot.band === filter);
  const needle = query.trim().toLocaleLowerCase('it-IT');
  const matches = needle ? valid.filter(l => (l.name + ' ' + (l.lot ?? '')).toLocaleLowerCase('it-IT').includes(needle)) : valid;
  const pages = Math.ceil(matches.length / PAGE);
  const currentPage = Math.max(0, Math.min(page, pages - 1));
  const rows = matches.slice(currentPage * PAGE, (currentPage + 1) * PAGE);
  return (
    <div className="min-w-0 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-xl font-bold text-ink">Scadenze</h2>
        <Select aria-label="Orizzonte delle scadenze" value={filter}
          wrapClassName="!w-auto min-w-0 max-w-full" className="min-h-[44px] max-w-full"
          onChange={event => { setFilter(event.target.value); setPage(0); setQuery(''); }}>
          <option value="0">Oggi</option>
          <option value="3">Entro 3 giorni</option>
          <option value="7">Entro 7 giorni</option>
          <option value="expired">Scaduti</option>
          <option value="later">Oltre 7 giorni</option>
          <option value="undated">Senza data</option>
        </Select>
      </div>
      <div className="space-y-1" aria-live="polite" aria-atomic="true">
        {band && band.count > 0 ? (
          <>
            {selected && selected.uncoveredCents !== null && (
              <div className="flex flex-wrap items-baseline gap-2">
                <strong className="text-3xl tnum">{money(selected.uncoveredCents)}</strong>
                <Badge variant={selected.uncoveredCents > 0 ? 'warning' : 'neutral'}>Senza impiego previsto</Badge>
              </div>
            )}
            <p className={note}>
              {selected ? `In scadenza entro il ${formatDate(selected.through)}` : band.label}
              {' · '}{money(band.valueCents)}
              {selected && selected.plannedCents !== null && `. I piani ne coprono ${money(selected.plannedCents)}.`}
            </p>
            {band.unpriced > 0 && <p className="text-xs text-warning-strong">Manca il costo per {band.unpriced} {band.unpriced === 1 ? 'riga' : 'righe'}.</p>}
            {selected && !plansAvailable && <p className="text-xs text-warning-strong">I piani sono incompleti o non disponibili. Impieghi da verificare.</p>}
          </>
        ) : <p className="text-sm text-ink-muted">Nessuna scorta riconciliata in questa fascia.</p>}
      </div>
      {(valid.length > PAGE || query) && (
        <Input type="search" aria-label="Filtra lotti per nome o numero" placeholder="Cerca per nome o lotto"
          value={query} className="min-h-[44px]" onChange={event => { setQuery(event.target.value); setPage(0); }} />
      )}
      {needle && <p role="status" className={note}>{matches.length} {matches.length === 1 ? 'risultato' : 'risultati'}. I totali si riferiscono all’intera fascia.</p>}
      {rows.length > 0 && (
        <ul className="divide-y divide-divider border-y border-divider">
          {rows.map(lot => (
            <li key={lot.id ?? lot.productId} className="py-2">
              <Link className="flex min-h-[44px] min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-primary"
                href={`/inventory/lotti?ingrediente=${lot.productId}`}>
                <span className="min-w-0">
                  <span className="font-bold">{lot.name}</span>
                  <span className="block text-xs text-ink-muted">{lot.expiry ? formatDate(lot.expiry) : 'Data da verificare'}
                    {lot.expiry && (lot.lot ? ' · Lotto ' + lot.lot : ' · Senza numero')}</span>
                </span>
                <span className="inline-flex min-w-0 items-center gap-1 font-bold tnum">
                  {lot.valueCents === null ? 'Senza costo' : money(lot.valueCents)}
                  <ChevronRight className="size-4 shrink-0" aria-hidden="true" />
                </span>
              </Link>
              <p className="mt-1 text-xs text-ink-muted tnum">
                {formatQuantityFull(lot.quantity)} {UNIT_SHORT[lot.unit]}
                {lot.isPreparation ? ' · Base' : ''}
                {lot.unitCost !== null && ` · ${formatUnitPrice(lot.unitCost, lot.costUnit)}`}
              </p>
              {lot.plannedQuantity !== null && lot.uncoveredQuantity !== null && (
                <p className="mt-1 text-xs tnum">
                  In piano {formatQuantityFull(lot.plannedQuantity)} {UNIT_SHORT[lot.unit]} · Senza impiego{' '}
                  <strong className={lot.uncoveredQuantity > 0 ? 'text-warning-strong' : ''}>
                    {formatQuantityFull(lot.uncoveredQuantity)} {UNIT_SHORT[lot.unit]}
                    {lot.uncoveredCents !== null && ` (${money(lot.uncoveredCents)})`}
                  </strong>
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
      {pages > 1 && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button size="sm" variant="secondary" className="min-h-[44px]" disabled={!currentPage}
            onClick={() => setPage(currentPage - 1)}>Indietro</Button>
          <span className={note} aria-live="polite">Pagina {currentPage + 1} di {pages}</span>
          <Button size="sm" variant="secondary" className="min-h-[44px]" disabled={currentPage + 1 >= pages}
            onClick={() => setPage(currentPage + 1)}>Avanti</Button>
        </div>
      )}
      <DetailDisclosure label="Come leggere il residuo">
        <p className={note}>Dai piani aperti contano solo le dosi che restano da produrre entro la scadenza. La stima assegna prima i lotti che scadono prima. Le quantità restano nel saldo fino a quando si registra l’uscita.</p>
        <Link className={link} href="/inventory/batches">Scadenze e ricette <ArrowRight className="size-4" aria-hidden="true" /></Link>
      </DetailDisclosure>
    </div>
  );
}
