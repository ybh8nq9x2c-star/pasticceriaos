import Link from 'next/link';
import Form from 'next/form';
import { FormPending } from '@/components/ui/FormPending';
import { addDays } from '@/lib/business-calendar';
import { settleSources } from '@/lib/source-status';
import { formatDate } from '@/lib/utils';
import { formatQuantity } from '@/components/ui/QuantityFact';
import { periodQuery, type AnalyticsPeriod } from '@/modules/sales/period';
import { getDemandAnalytics, type DemandRow } from '@/modules/sales/demand';
import { Panel, Jump, heading, note } from './Panel';

const qty = (n: number | null) => (n === null ? '—' : formatQuantity(n));
const link = 'inline-flex min-h-11 items-center text-sm font-semibold text-primary link';
const input = 'mt-1 block min-h-11 max-w-full rounded-lg border border-border bg-bg px-2 text-base';
type Props = {
  period: AnalyticsPeriod;
  href: string;
  target: string;
  today: string;
  detail: boolean;
  canWrite: boolean;
  search: string;
  page: number;
  order?: string;
};

function Product({ row: r, weighted }: { row: DemandRow; weighted: boolean }) {
  const values = [
    ['Vendite spontanee previste', qty(r.forecast)],
    ['Prenotati', qty(r.booked)],
    ['Disponibili', qty(r.available)],
    ['Piano residuo', qty(r.planned)],
    ['Fabbisogno extra', qty(r.extraPieces)],
    ['Dosi da aggiungere', qty(r.extraBatches)],
    ['Avanzo teorico', qty(r.surplus)],
    ['Media semplice', qty(r.mean)],
    ['Media ponderata', qty(r.weighted)],
  ];
  return (
    <details className="group border-t border-divider py-1">
      <summary className="grid min-h-11 cursor-pointer grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-3 gap-y-1 py-3 text-sm hover:bg-surface-offset md:grid-cols-[minmax(0,1.3fr)_1fr_1fr_1fr]">
        <span className="font-semibold">
          <span aria-hidden className="mr-2 inline-block group-open:rotate-90">
            ›
          </span>
          {r.name}
        </span>
        <span className="text-right tnum">
          {weighted
            ? r.weighted === null
              ? '—'
              : qty(r.weighted) + ' pz'
            : r.sold === null
              ? '—'
              : qty(r.sold) + ' ' + r.unit}
        </span>
        <span className="text-xs text-ink-muted md:text-right">
          {r.booked > 0 ? r.booked + ' prenotati' : 'Nessun ritiro'} {r.firstPickup && ' · ' + r.firstPickup}
        </span>
        <span className="text-right font-semibold">
          {r.pickupShortage
            ? 'Scoperti ' + qty(r.pickupShortage)
            : r.extraPieces === null
              ? 'Stima sospesa'
              : r.extraPieces
                ? '+' + qty(r.extraPieces) + ' pz'
                : 'Piano sufficiente'}
        </span>
      </summary>
      <div className="space-y-3 pb-3 text-sm">
        <dl className="grid grid-cols-2 gap-3 rounded-xl bg-surface-offset p-3 sm:grid-cols-3">
          {values.map(([k, v]) => (
            <div key={k}>
              <dt className="text-xs text-ink-muted">{k}</dt>
              <dd className="text-lg font-semibold tnum">{v}</dd>
            </div>
          ))}
        </dl>
        {r.warnings.length > 0 && (
          <ul className="list-disc space-y-1 pl-5">
            {r.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        )}
        <p className={note}>
          {r.receipts} scontrini nel periodo · {r.validDays} giorni confrontabili · {r.excludedDays} esclusi.
        </p>
        {r.method && (
          <p>
            Metodo · {r.method}. Errore medio assoluto {qty(r.mae)} pezzi, scarto medio {qty(r.bias)} nelle ultime
            quattro prove.
          </p>
        )}
        <p className={note}>
          Le medie considerano fino a {r.width} giornate dello stesso giorno della settimana. Nella ponderata il
          peso si dimezza ogni {r.half} settimane. Servono almeno 8 osservazioni valide per mostrarla.
        </p>
        {r.history.length > 0 && (
          <details>
            <summary className={link}>Verifica lo storico e le esclusioni</summary>
            <dl className="divide-y divide-divider">
              {r.history.map((h) => (
                <div key={h.day} className="flex flex-wrap justify-between gap-2 py-2">
                  <dt>{formatDate(h.day)}</dt>
                  <dd>{h.reason ?? qty(h.quantity) + ' pz'}</dd>
                </div>
              ))}
            </dl>
          </details>
        )}
        <Link href={'/recipes/' + r.recipeId} className={link}>
          Apri la ricetta
        </Link>
      </div>
    </details>
  );
}

export async function Demand({ period, href, target, today, detail, canWrite, search, page, order }: Props) {
  const { values, reads } = await settleSources(
    { demand: getDemandAnalytics(period.from, period.to, target) },
    { demand: 'Banco, vendite e piani' },
  );
  const data = values.demand;
  const rows = data?.rows ?? [];
  const first = rows.find((r) => r.pickupShortage || r.extraPieces) ?? rows.find((r) => r.booked > 0);
  const filtered = rows.filter((r) => r.name.toLowerCase().includes(search.toLowerCase()));
  const sort = order === 'ponderata' || order === 'venduto' ? order : 'ritiri';
  if (sort === 'ponderata') filtered.sort((a, b) => (b.weighted ?? -1) - (a.weighted ?? -1));
  if (sort === 'venduto')
    filtered.sort((a, b) => a.unit.localeCompare(b.unit, 'it') || (b.sold ?? -1) - (a.sold ?? -1));
  const max = Math.max(1, Math.ceil(filtered.length / 12));
  const current = Math.min(page, max);
  const more = (n: number) =>
    href + '&ordine=' + sort + '&cerca=' + encodeURIComponent(search) + '&riga=' + n + '#prodotti';
  return (
    <Panel section="domanda" read={reads.demand} href={href}>
      <div className="flex flex-wrap items-baseline justify-between gap-1">
        <h2 className={heading}>
          {detail ? 'Produzione' : target === addDays(today, 1) ? 'Domani in laboratorio' : 'In laboratorio'}
        </h2>
        <time dateTime={target} className="text-xs text-ink-muted">
          {formatDate(target)}
        </time>
      </div>
      {!detail ? (
        <>
          {data && !rows.length && (
            <p className={note}>Aggiungi le ricette e registra le disponibilità al banco per iniziare.</p>
          )}
          {data &&
            rows.length > 0 &&
            (first ? (
              <div>
                <p className="text-xl font-bold">{first.name}</p>
                <p className={note}>
                  {first.pickupShortage
                    ? qty(first.pickupShortage) + ' pezzi da coprire per i ritiri'
                    : first.extraPieces
                      ? qty(first.extraPieces) + ' pezzi da aggiungere · ' + qty(first.extraBatches) + ' dosi'
                      : qty(first.booked) + ' pezzi prenotati'}
                  {first.firstPickup && ' · primo ritiro alle ' + first.firstPickup}
                </p>
              </div>
            ) : (
              <p className={note}>
                {data.eligible
                  ? 'Nessuna aggiunta suggerita per i prodotti con una stima.'
                  : 'Per stimare le dosi servono vendite e disponibilità confermate al banco.'}
              </p>
            ))}
          {data && rows.length > 0 && (
            <p className="text-xs text-ink-muted">
              Stima disponibile per {data.eligible} prodotti su {rows.length}.
            </p>
          )}
          <Jump href={href}>Verifica le quantità</Jump>
        </>
      ) : (
        <>
          <Form action="/analytics" className="flex flex-wrap items-end gap-3">
            <input type="hidden" name="vista" value="produzione" />
            {[...new URLSearchParams(periodQuery(period))].map(([key, v]) => (
              <input type="hidden" key={key} name={key} value={v} />
            ))}
            <label className="min-w-0 text-sm font-medium">
              Giorno da preparare
              <input
                required
                type="date"
                name="produci"
                min={today}
                max={addDays(today, 31)}
                defaultValue={target}
                className={input}
              />
            </label>
            <label className="min-w-0 text-sm font-medium">
              Cerca ricetta
              <input type="search" name="cerca" maxLength={100} defaultValue={search} className={input} />
            </label>
            <label className="min-w-0 text-sm font-medium">
              Ordina per
              <select name="ordine" className={input} defaultValue={sort}>
                <option value="ritiri">Priorità dei ritiri</option>
                <option value="venduto">Venduto per unità</option>
                <option value="ponderata">Media ponderata</option>
              </select>
            </label>
            <button className="relative min-h-11 rounded-lg bg-primary px-4 font-semibold text-primary-fg">
            Mostra <FormPending />
          </button>
          </Form>
          {data && (
            <>
              <p className={note}>
                Previsioni disponibili per {data.eligible} ricette su {rows.length}. Apri un prodotto per
                confrontare le vendite del periodo con lo storico.
              </p>
              {data.warnings.map((w) => (
                <p className="text-sm text-warning-strong" key={w}>
                  {w}
                </p>
              ))}
              <div className="flex flex-wrap gap-x-5">
                {canWrite && (
                  <Link className={link} href="/banco/chiusura">
                    Conferma la disponibilità al banco
                  </Link>
                )}
                <Link className={link} href="/production/simula">
                  Simula la produzione
                </Link>
              </div>
              <div id="prodotti" className="scroll-mt-24">
                <div className="hidden grid-cols-[minmax(0,1.3fr)_1fr_1fr_1fr] gap-x-3 py-2 text-right text-xs text-ink-muted md:grid">
                  <span className="text-left">Ricetta</span>
                  <span>{sort === 'ponderata' ? 'Media ponderata' : 'Venduto nel periodo'}</span>
                  <span>Ritiri</span>
                  <span>Pezzi aggiuntivi</span>
                </div>
                {!filtered.length && <p className={note}>Nessuna ricetta trovata.</p>}
                {filtered.slice((current - 1) * 12, current * 12).map((row) => (
                  <Product key={row.recipeId} row={row} weighted={sort === 'ponderata'} />
                ))}
              </div>
              {max > 1 && (
                <nav aria-label="Pagine prodotti" className="flex flex-wrap items-center gap-3">
                  {current > 1 && (
                    <Link className={link} href={more(current - 1)}>
                      Precedenti
                    </Link>
                  )}
                  <span>
                    {current} / {max}
                  </span>
                  {current < max && (
                    <Link className={link} href={more(current + 1)}>
                      Successivi
                    </Link>
                  )}
                </nav>
              )}
            </>
          )}
        </>
      )}
    </Panel>
  );
}
