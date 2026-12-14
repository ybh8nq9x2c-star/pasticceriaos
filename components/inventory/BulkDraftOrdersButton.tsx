'use client';

import Link from 'next/link';
import { useCallback, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { addDays } from '@/lib/business-calendar';
import { formatQuantityFull as fmt } from '@/lib/units';
import { IDLE_STATE, UNIT_SHORT, type ActionState } from '@/lib/utils';
import { previewKey, previewRows, type SupplyLine } from '@/modules/ordering/replenishment';
import { createDraftsFromLowStockAction } from '@/modules/ordering/actions';
import type { InventoryStockFull } from '@/modules/reporting/types';

export function ReorderSheet({ stocks, lines, today, ingredient, onClose }: {
  stocks: InventoryStockFull[]; lines: SupplyLine[]; today: string; ingredient: string | null; onClose: () => void;
}) {
  const [need, setNeed] = useState(addDays(today, 1));
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<ActionState>(IDLE_STATE);
  const router = useRouter();
  const close = useCallback(() => { if (!pending) onClose(); }, [pending, onClose]);
  const rows = previewRows(stocks.filter(s => !ingredient || s.ingredientProductId === ingredient), lines, today, need);
  const ready = rows.filter(r => !r.plan.reason);
  const suppliers = new Set(ready.map(r => r.stock.supplierId)).size;
  const valid = need >= today && need <= addDays(today, 365);
  async function submit() {
    if (!valid || !ready.length || pending) return;
    setPending(true);
    try {
      setResult(await createDraftsFromLowStockAction({ today, need, ingredient, preview: previewKey(rows) }));
    } catch {
      setResult({ status: 'error', error: 'Esito non disponibile. Controlla le bozze prima di riprovare.' });
      router.refresh();
    } finally { setPending(false); }
  }
  return <Modal open side title={ingredient ? 'Verifica riordino' : 'Bozze per fornitore'} onClose={close}
    footer={result.status !== 'success' && valid && ready.length > 0 ?
      <Button fullWidth size="lg" loading={pending} onClick={submit}>
        {suppliers === 1 ? 'Crea una bozza' : `Crea ${suppliers} bozze`} · {ready.length} {ready.length === 1 ? 'voce' : 'voci'}
      </Button> : undefined}>
    {result.status !== 'idle' && <div role="status" className="mb-3 rounded-lg bg-surface-offset p-3">
      <p>{result.status === 'success' ? result.message : result.error}</p>
      <Link href="/orders" className="link inline-flex min-h-[44px] items-center">Controlla gli ordini →</Link>
    </div>}
    {result.status !== 'success' && <>
      <label className="block font-semibold">Quando serve la merce?
        <input type="date" disabled={pending} value={need} min={today} max={addDays(today, 365)}
          className="mt-1 block w-full min-w-0 rounded-lg border border-border bg-bg p-2"
          onChange={event => setNeed(event.target.value)} />
      </label>
      <div className="my-2 flex gap-2">{['Oggi', 'Domani'].map((day, i) =>
        <Button key={day} variant="secondary" disabled={pending} aria-pressed={need === addDays(today, i)}
          className="min-h-[44px] aria-pressed:bg-primary-light aria-pressed:font-bold" onClick={() => setNeed(addDays(today, i))}>{day}</Button>)}</div>
      <p className="text-sm text-ink-muted">Obiettivo pari al doppio della soglia. Sottraiamo solo i residui confermati o parziali entro la data. Nessun invio automatico.</p>
      {!valid ? <p role="alert">Scegli una data da oggi ai prossimi 365 giorni.</p> :
        <div aria-live="polite">
          {!rows.length && <p className="mt-3">Nessuna scorta da riordinare.</p>}
          {rows.map(({ stock: s, plan: p, supply }, i) => {
            const u = UNIT_SHORT[s.unit];
            return <div key={s.ingredientProductId} className="break-words">
              {(!i || rows[i - 1].stock.supplierId !== s.supplierId) &&
                <h3 className="mt-4 rounded-lg bg-surface-offset px-3 py-2 font-semibold">{s.supplierName ?? 'Senza fornitore'}</h3>}
              <div className="border-b border-divider py-3">
                <div className="flex flex-wrap justify-between gap-1 font-semibold">
                  <span>{s.ingredientName}</span>
                  {!p.reason && <strong className="tnum">{fmt(p.quantity)} {u}</strong>}
                </div>
                <p className="text-sm text-ink-muted">Saldo {fmt(s.currentQuantity)} {u} · Soglia {fmt(s.minThreshold)} {u}</p>
                {(!p.reason || p.reason === 'Coperto dagli arrivi') &&
                  <p className="text-sm">Obiettivo {fmt(p.target)} − saldo {fmt(s.currentQuantity)} − arrivi {fmt(p.due)} {u}</p>}
                {p.later > 0 && <p className="text-sm text-warning-strong">{fmt(p.later)} {u} in arrivo dopo la data. Valuta di anticipare la consegna.</p>}
                {p.reason && <p className="text-sm font-semibold">Escluso · {p.reason}</p>}
                {supply.filter(l => l.orderStatus === 'draft' || l.quantityOrdered > (l.quantityReceived ?? 0)).map((l, j) =>
                  <Link key={j} className="link flex min-h-[44px] items-center text-sm" href={`/orders/${l.orderId}`}>
                    {l.orderStatus === 'draft' ? 'Apri bozza' : l.expectedDate?.split('-').reverse().join('/') ?? 'Apri ordine'} · {fmt(l.quantityOrdered - (l.quantityReceived ?? 0))} {UNIT_SHORT[l.unit]} →
                  </Link>)}
                {!s.supplierId && s.isActive && <Link className="link inline-flex min-h-[44px] items-center" href={`/ingredients/${s.ingredientProductId}`}>Apri anagrafica</Link>}
              </div>
            </div>;
          })}
        </div>}
    </>}
  </Modal>;
}
