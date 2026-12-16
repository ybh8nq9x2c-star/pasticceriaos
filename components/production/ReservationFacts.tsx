import { formatQuantity } from '@/components/ui/QuantityFact';
import type { CounterReservation, ProductCoverage } from '@/modules/production/pickup-coverage';

/** Pezzi presenti secondo il registro, prima di aggiungere le sfornate ancora in programma. */
export function ReservationFacts({ balance: b }: { balance: CounterReservation }) {
  const free = b.free < b.maxFree ? `da ${formatQuantity(b.free)} a ${formatQuantity(b.maxFree)}` : formatQuantity(b.free);
  return (
    <p className="flex flex-wrap items-baseline gap-x-4 gap-y-1 text-sm tnum" data-testid="reservation-facts">
      <span>A banco {formatQuantity(b.onHand)}</span>
      <strong>Riservati {formatQuantity(b.reservedNow)} su {formatQuantity(b.reserved)}</strong>
      <span>Liberi ora {free}</span>
      {b.missing > 0 && <strong className="text-warning-strong">{b.missing === 1 ? 'Manca' : 'Mancano'} {formatQuantity(b.missing)} pz</strong>}
      {b.uncertain && <span className="text-warning-strong">Stima prudente. Verifica le consegne senza vendita.</span>}
      {b.onHand < 0 && <span className="text-warning-strong">Saldo negativo. Conta i pezzi a banco.</span>}
    </p>
  );
}

export function ProductionReservation({ product: p }: { product: ProductCoverage }) {
  const planned = p.counter ? p.counter.toProduce : p.planned;
  return (
    <li className="space-y-1 break-words py-2">
      <p className="font-semibold">{p.recipeName}</p>
      {p.counter ? <ReservationFacts balance={p.counter} /> : <p className="text-sm tnum">Da consegnare {formatQuantity(p.destined)} pz</p>}
      {p.counterUnavailable ? <p className="text-warning-strong">Banco non disponibile. Copertura da verificare.</p>
        : p.missing === null || p.free === null || planned === null
          ? <p className="text-warning-strong">Per la previsione serve la resa in pezzi della ricetta.</p>
        : (!p.counter || planned > 0) && (
          <p className="text-sm tnum">
            {p.counter ? `Da sfornare ${formatQuantity(planned)} pz` : `Il piano prevede ${formatQuantity(planned)} pz`}
            {' · '}
            {p.missing > 0
              ? <strong className="text-warning-strong">a fine piano {p.missing === 1 ? 'manca' : 'mancano'} {formatQuantity(p.missing)} pz</strong>
              : <>a fine piano {formatQuantity(p.free)} pz liberi</>}
          </p>
        )}
    </li>
  );
}
