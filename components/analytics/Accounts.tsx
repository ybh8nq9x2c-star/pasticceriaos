import Link from 'next/link';
import { formatCurrency } from '@/lib/utils';
import { settleSources } from '@/lib/source-status';
import { getPeriodResult } from '@/modules/reporting/period-result';
import type { PeriodResult } from '@/modules/reporting/economics';
import { getSalesDaily } from '@/modules/sales/analytics';
import { summarizePeriod } from '@/modules/sales/coverage';
import type { AnalyticsPeriod } from '@/modules/sales/period';
import { Panel, Jump, heading, note } from './Panel';

const euro = (n: number | null) => (n === null ? '—' : formatCurrency(n / 100) + ' €');
const percent = (n: number | null) => (n === null ? '' : ' · ' + n.toLocaleString('it-IT') + '%');
const big = 'text-3xl font-bold tracking-tight tnum';
const link = 'inline-flex min-h-11 items-center text-sm font-semibold text-primary link';

function Breakdown({ data: r, detail }: { data: PeriodResult; detail: boolean }) {
  const lines = [
    { label: 'Food cost', value: r.foodCents, color: 'bg-ink', ratio: r.foodPct },
    { label: 'Personale', value: r.staffCents, color: 'bg-ink-muted' },
    { label: 'Elettricità', value: r.energyCents, color: 'bg-ink-muted opacity-70' },
    { label: 'Altre spese', value: r.otherCostsCents, color: 'bg-ink-muted opacity-50' },
    { label: 'Scarti', value: r.wasteCents, color: 'bg-ink-muted opacity-30' },
    { label: 'Risultato gestionale', value: r.resultCents, color: 'bg-success-strong', ratio: r.resultPct },
  ];
  const pending = r.months.filter((m) => m.missing.length);
  const known = r.revenueCents;
  const showBar = known !== null && known > 0 && r.resultCents !== null && r.resultCents >= 0;
  return (
    <>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className={heading}>{detail ? 'Conto del periodo' : 'Conti'}</h2>
        <p className="text-xs text-ink-muted">
          Giorni verificati · {r.verifiedDays}/{r.days}
        </p>
      </div>
      <div>
        <p className={note}>Ricavi netti da scontrini{r.estimated && known !== null ? ' · stima' : ''}</p>
        {known !== null ? (
          <p className={big}>{euro(known)}</p>
        ) : (
          <p className="mt-1 text-xl font-bold">Dati da completare</p>
        )}
        {(detail || known === null) && r.recordedCents !== null && (
          <p className={note}>Scontrini registrati al netto degli annulli · {euro(r.recordedCents)}</p>
        )}
        {known === null && (
          <p className="mt-1 text-sm text-warning-strong">
            {r.recordedCents === null
              ? 'Scontrini insufficienti per il periodo scelto.'
              : (r.warnings[0] ?? 'Controlla la copertura della cassa.')}
          </p>
        )}
      </div>
      {showBar && (
        <div aria-hidden className={(detail ? 'flex' : 'hidden sm:flex') + ' h-3 overflow-hidden rounded-md'}>
          {lines.map((row) => (
            <span
              key={row.label}
              className={row.color}
              style={{ width: (100 * (row.value ?? 0)) / known + '%' }}
            />
          ))}
        </div>
      )}
      {(detail || lines.some((l) => l.value !== null && l.value !== 0) || known !== null) && (
        <dl className="divide-y divide-divider text-sm">
          {lines.map(({ label, value, color, ratio }, i) => (
            <div
              key={label}
              className={
                (!detail && i !== 0 && i !== 5 ? 'hidden sm:flex' : 'flex') +
                ' flex-wrap items-baseline justify-between gap-1 py-2'
              }
            >
              <dt className={i === 5 ? 'font-bold' : ''}>
                {showBar && (
                  <span
                    className={
                      'mr-2 size-2.5 rounded-sm ' + (detail ? 'inline-block ' : 'hidden sm:inline-block ') + color
                    }
                  />
                )}
                {label}
              </dt>
              <dd
                className={
                  'font-semibold tnum ' +
                  (i === 5
                    ? 'text-xl ' + (value === null ? '' : value < 0 ? 'text-danger-hover' : 'text-success-strong')
                    : '')
                }
              >
                {euro(value)}
                {percent(ratio ?? null)}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {r.resultCents !== null && (
        <p className="text-xs text-ink-muted">
          {r.estimated ? 'Stima prima' : 'Prima'} di ammortamenti, interessi e imposte.
        </p>
      )}
      {!detail && pending.length > 0 && <p className={note}>Spese mensili da completare.</p>}
      {detail && (
        <div className="space-y-3 border-t border-divider pt-3">
          <h3 className="font-semibold">Come si arriva al risultato</h3>
          <p className={note}>
            Dai ricavi senza IVA si sottraggono le materie prime del venduto, gli scarti, il personale e le spese
            operative. Il food cost indica il peso delle materie prime sui ricavi. Il calcolo copre solo i ricavi
            documentati dagli scontrini presenti.
          </p>
          <details>
            <summary className={link}>Dettaglio delle altre spese</summary>
            <dl className="divide-y divide-divider text-sm">
              {r.expenseDetails.map(({ label, cents }) => (
                <div key={label} className="flex flex-wrap justify-between gap-2 py-2">
                  <dt>{label}</dt>
                  <dd className="tnum">{euro(cents)}</dd>
                </div>
              ))}
            </dl>
          </details>
          {r.warnings.length > 0 && (
            <ul className="list-disc space-y-1 pl-5 text-sm text-ink-muted">
              {r.warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          )}
          <ul className="divide-y divide-divider">
            {r.months.map((m) => (
              <li key={m.month} className="flex flex-wrap items-center justify-between gap-x-3 py-2">
                <div className="min-w-0 flex-1 basis-52 text-sm">
                  <h4 className="font-semibold capitalize">
                    {new Date(m.month + '-01T12:00Z').toLocaleDateString('it-IT', {
                      month: 'long',
                      year: 'numeric',
                    })}
                  </h4>
                  <p className={note}>
                    {m.priced} righe di vendita valorizzate su {m.lines} · {m.discards} scarti registrati
                  </p>
                  {m.missing.length > 0 && (
                    <p className="text-warning-strong">Da completare · {m.missing.join(', ')}</p>
                  )}
                </div>
                <Link className={link} href={'/settings/costi?mese=' + m.month}>
                  Costi del mese
                </Link>
              </li>
            ))}
          </ul>
          <Jump href="#vendite">Controlla gli scontrini</Jump>
        </div>
      )}
    </>
  );
}

type Props = { period: AnalyticsPeriod; href: string; detail: boolean; owner: boolean };
export async function Accounts({ period, href, detail, owner }: Props) {
  const { from, to } = period;
  if (!owner) {
    const { values, reads } = await settleSources({ sales: getSalesDaily(from, to) }, { sales: 'Vendite' });
    const s = values.sales && summarizePeriod(values.sales);
    return (
      <Panel section="scontrini" read={reads.sales} href={href}>
        <h2 className={heading}>Scontrini registrati</h2>
        {s && (
          <>
            <p className={big}>
              {s.receipts > s.amountMissing + s.reversedReceipts || (s.byCoverage.complete && !s.amountMissing)
                ? euro(Math.round(s.netAmount * 100))
                : '—'}
            </p>
            <p className={note}>
              {s.receipts} scontrini · {s.byCoverage.complete} giorni verificati su {s.days}
            </p>
            {s.caveats.map((c) => (
              <p key={c} className={note}>
                {c}
              </p>
            ))}
          </>
        )}
        <Jump href={href + '#vendite'}>Vedi le vendite</Jump>
      </Panel>
    );
  }
  const { values, reads } = await settleSources(
    { result: getPeriodResult(from, to) },
    { result: 'Cassa, ricette e costi' },
  );
  return (
    <Panel section="conti" read={reads.result} href={href}>
      {values.result ? <Breakdown data={values.result} detail={detail} /> : <h2 className={heading}>Conti</h2>}
      {!detail && <Jump href={href}>Vedi il calcolo e le vendite</Jump>}
    </Panel>
  );
}
