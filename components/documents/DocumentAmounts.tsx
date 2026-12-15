import React from 'react';
import { formatPriceAmount } from '@/lib/price-format';
import { formatQuantityFull } from '@/lib/units';
import { formatCurrency } from '@/lib/utils';
import type { DisplayAmount } from '@/modules/documents/amounts';
import type { ReadingDetail, RecordedLine } from '@/modules/documents/reading-detail';

const origins = {
  declared: 'Totale dichiarato',
  summary: 'Somma del riepilogo IVA',
  estimated: 'Stima con IVA',
};

export function DocumentAmount({ amount }: { amount: DisplayAmount }) {
  return (
    <span className="block text-right" data-testid="doc-amount" data-source={amount.source}>
      <span className="block font-sans text-xs font-medium text-ink-muted">{origins[amount.source]}</span>
      <span className="tnum font-bold text-ink">€{formatCurrency(amount.value)}</span>
    </span>
  );
}

export function printedUnit(line: RecordedLine) {
  if (line.cells?.unit || line.unitSaid) return line.cells?.unit || line.unitSaid;
  if (!line.conversion) return line.unit;
  return line.conversion.count === 1 ? 'confezione' : 'confezioni';
}

function euros(raw: string | undefined, value: string | null) {
  if (raw) return /€|\bEUR\b/iu.test(raw) ? raw : `€${raw}`;
  return value === null ? null : `€${value}`;
}

/** I prezzi della foto si riferiscono alla quantità stampata, anche quando il
 * ricevimento è in pezzi o kg. L'importo del foglio conserva i suoi arrotondamenti. */
export function DocumentAmounts({ detail, amount }: { detail: ReadingDetail; amount: DisplayAmount | null }) {
  if (!detail.lines.some(l => l.printed || l.cells?.amount || l.cells?.price || l.cells?.discount)) return null;
  return (
    <section className="min-w-0 rounded-xl border border-border bg-surface-2" data-testid="doc-reading-amounts">
      <div className="flex flex-wrap items-start justify-between gap-2 border-b border-divider px-4 py-3 sm:px-6">
        <div className="flex-1">
          <h2 className="font-semibold text-ink">Prezzi e importi letti</h2>
          <p className="mt-1 text-xs text-ink-muted">Prezzi per unità del foglio. Il catalogo si aggiorna a parte.</p>
        </div>
        {amount && <DocumentAmount amount={amount} />}
      </div>
      <ol aria-label="Importi per riga del documento" tabIndex={0} className="max-h-96 divide-y divide-divider overflow-y-auto rounded-b-xl">
        {detail.lines.map((line, i) => {
          const cells = line.cells;
          const quantity = line.printed?.quantity ?? line.conversion?.count ?? (line.corrected ? null : line.quantity);
          const readQty = cells?.quantity || (quantity !== null ? formatQuantityFull(quantity) : null);
          const unit = printedUnit(line);
          const price = euros(cells?.price, line.printed ? formatPriceAmount(line.printed.net) : null);
          const total = euros(cells?.amount, line.printed ? formatCurrency(line.printed.amount) : null);
          return (
            <li key={i} className="space-y-1 px-4 py-3 text-sm [overflow-wrap:anywhere] sm:px-6" data-testid="doc-read-price">
              <div className="flex flex-wrap items-start justify-between gap-x-3">
                <p className="min-w-0 flex-1 font-semibold text-ink">
                  <span className="font-normal text-ink-muted">{i + 1}. </span>{line.description}
                </p>
                <span className="max-w-full tnum font-semibold text-ink">
                  {total ? <><span className="sr-only">Importo </span>{total}</> : 'Importo da verificare'}
                </span>
              </div>
              <p className="flex flex-wrap gap-x-3 text-xs text-ink-muted tnum">
                {readQty && <span>{readQty} {unit}
                  {(line.conversion || line.corrected) && <> → {formatQuantityFull(line.quantity)} {line.unit}</>}
                </span>}
                {price && <span>{cells?.price ? 'Prezzo' : 'Netto'} {price}/{unit}</span>}
                {cells?.discount && <span>Sconto {cells.discount}</span>}
                {line.uncertain && <span className="text-warning-strong">Controlla la riga sul foglio</span>}
              </p>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
