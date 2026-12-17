'use client';

import { useActionState } from 'react';
import { Button } from '@/components/ui/Button';
import { formatUnitPrice } from '@/lib/price-format';
import { IDLE_STATE } from '@/lib/utils';
import { applyDdtPricesAction } from '@/modules/documents/actions';
import type { DdtPriceProposal } from '@/modules/documents/ddt-prices';

const reasons = {
  existing: 'Prezzo già in catalogo',
  applied: 'Prezzo già registrato da questo DDT',
  check: 'Controlla il documento, il prezzo e l’unità di misura',
  conflict: 'Prezzi diversi per lo stesso ingrediente',
  duplicate: 'Prezzo già proposto su un’altra riga',
  unlinked: 'Manca un carico collegato a questa riga o l’ingrediente non è disponibile',
};

export function DdtPricesPanel({ documentId, proposal, requestKey, canWrite }: {
  documentId: string; proposal: DdtPriceProposal; requestKey: string; canWrite: boolean;
}) {
  const [state, action, pending] = useActionState(
    applyDdtPricesAction.bind(null, documentId, proposal.fingerprint, requestKey), IDLE_STATE,
  );
  const excluded = proposal.rows.filter(row => row.status !== 'apply');
  return (
    <div className="space-y-3 text-sm" data-testid="ddt-prices">
      {proposal.toApply.length > 0 ? <>
        <p>Puoi usare il netto del DDT per calcolare il costo delle ricette in attesa della fattura.
          {' '}Si aggiungono solo i prezzi mancanti. Le giacenze restano invariate.</p>
        <ul className="divide-y divide-divider">
          {proposal.toApply.map(row => (
            <li key={row.lineId} className="flex flex-wrap justify-between gap-2 py-2">
              <span>{row.name}</span>
              <span className="tnum font-semibold">{formatUnitPrice(row.price, row.unit)}</span>
            </li>
          ))}
        </ul>
        {canWrite && (
          <form action={action}>
            <Button type="submit" disabled={pending} className="min-h-11 !h-auto !whitespace-normal py-2">
              {pending ? 'Salvo i prezzi…' : proposal.toApply.length === 1
                ? 'Usa il prezzo provvisorio' : `Usa ${proposal.toApply.length} prezzi provvisori`}
            </Button>
          </form>
        )}
      </> : <p>Nessun prezzo da aggiungere al catalogo.</p>}
      {state.status === 'success' && <p role="status" className="font-semibold">{state.message}</p>}
      {state.status === 'error' && <p role="alert" className="text-danger">{state.error}</p>}
      {excluded.length > 0 && (
        <details open={excluded.some(row => row.status === 'check' && row.checkPack) || undefined}>
          <summary className="min-h-11 cursor-pointer py-3 font-semibold">Righe escluse ({excluded.length})</summary>
          <ul className="divide-y divide-divider">
            {excluded.map(row => (
              <li key={row.lineId} className="py-2">
                <span className="font-semibold">{row.name}</span> · {row.status === 'check' && row.checkPack
                  ? 'Verifica il formato e il numero di pezzi per confezione sul DDT.' : reasons[row.status]}
                {row.before !== null && row.unit && <> · {formatUnitPrice(row.before, row.unit)}</>}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
