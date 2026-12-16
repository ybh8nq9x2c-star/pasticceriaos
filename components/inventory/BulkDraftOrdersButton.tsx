'use client';

import { CheckCircle2, ChevronDown, ChevronRight, Clock3, FileText, Truck } from 'lucide-react';
import Link from 'next/link';
import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { QuantityFact } from '@/components/ui/QuantityFact';
import { addDays } from '@/lib/business-calendar';
import { formatQuantityFull as fmt } from '@/lib/units';
import { IDLE_STATE, UNIT_SHORT, type ActionState } from '@/lib/utils';
import { previewKey, previewRows, type SupplyLine } from '@/modules/ordering/replenishment';
import { createDraftsFromLowStockAction } from '@/modules/ordering/actions';
import type { InventoryStockFull } from '@/modules/reporting/types';

type PreviewRows = ReturnType<typeof previewRows>;

function groupRows(rows: PreviewRows) {
  const suppliers = new Map<string, PreviewRows>();
  const excluded: PreviewRows = [];
  for (const row of rows) {
    if (row.plan.reason || !row.stock.supplierId) {
      excluded.push(row);
      continue;
    }
    const group = suppliers.get(row.stock.supplierId);
    if (group) group.push(row);
    else suppliers.set(row.stock.supplierId, [row]);
  }
  return { suppliers, excluded, ready: rows.length - excluded.length };
}

const orderLink = 'link flex min-h-11 items-center gap-1 text-sm';

function OrderRow({ row }: { row: PreviewRows[number] }) {
  const { stock, plan, supply } = row;
  const unit = UNIT_SHORT[stock.unit];
  return <li className="space-y-1 px-3 py-3 [overflow-wrap:anywhere]">
    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
      <strong className="min-w-0">{stock.ingredientName}</strong>
      {!plan.reason && <QuantityFact quantity={plan.quantity} unit={unit} size="lg" />}
    </div>
    {plan.reason && <>
      <p className="text-sm text-ink-muted">{stock.supplierName ?? 'Senza fornitore'}</p>
      <p className="font-bold">Escluso · {plan.reason}</p>
    </>}
    <p className="text-sm text-ink-muted tnum">Saldo {fmt(stock.currentQuantity)}&nbsp;{unit} · Soglia {fmt(stock.minThreshold)}&nbsp;{unit}</p>
    {(!plan.reason || plan.reason === 'Coperto dagli arrivi') &&
      <p className="text-sm tnum">Obiettivo {fmt(plan.target)}&nbsp;{unit} · Arrivi entro la data {fmt(plan.due)}&nbsp;{unit}</p>}
    {plan.later > 0 && <p className="flex items-start gap-2 rounded-lg bg-warning-light p-2 text-sm text-warning-strong">
      <Clock3 size={17} className="mt-1 shrink-0" aria-hidden />
      <span>{fmt(plan.later)}&nbsp;{unit} in arrivo dopo la data. Valuta di anticipare la consegna.</span>
    </p>}
    {supply.map((line, i) => {
      const remaining = line.quantityOrdered - (line.quantityReceived ?? 0);
      if (line.orderStatus !== 'draft' && remaining <= 0) return null;
      return <Link key={line.orderId + '-' + i} prefetch={false} className={orderLink} href={`/orders/${line.orderId}`}>
        <span>{line.orderStatus === 'draft' ? 'Apri bozza' : line.expectedDate?.split('-').reverse().join('/') ?? 'Apri ordine'} · {fmt(remaining)}&nbsp;{UNIT_SHORT[line.unit]}</span>
        <ChevronRight className="shrink-0" size={16} aria-hidden />
      </Link>;
    })}
    {stock.currentQuantity < 0 && <Link prefetch={false} className={orderLink} href={`/inventory/scheda/materia/${stock.ingredientProductId}`}>
      Verifica la giacenza <ChevronRight size={16} aria-hidden />
    </Link>}
    {!stock.supplierId && stock.isActive && <Link prefetch={false} className={orderLink} href={`/ingredients/${stock.ingredientProductId}`}>
      Apri anagrafica <ChevronRight size={16} aria-hidden />
    </Link>}
  </li>;
}

// Se ci sono bozze da preparare, monta le righe escluse solo quando sono visibili.
function ExcludedRows({ rows, collapsible }: { rows: PreviewRows; collapsible: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const excludedId = useId();
  const visible = !collapsible || expanded;
  return <section className="rounded-xl border border-border">
    {collapsible ? <Button variant="ghost" fullWidth className="min-h-11 !justify-between" aria-expanded={expanded}
      aria-controls={excludedId} onClick={() => setExpanded(open => !open)}>
      Voci escluse ({rows.length}) <ChevronDown size={18} aria-hidden className={expanded ? 'rotate-180' : ''} />
    </Button> : <h3 className="px-3 py-2 font-bold">Voci escluse ({rows.length})</h3>}
    <ul id={excludedId} hidden={!visible} className="divide-y divide-divider border-t border-divider">
      {visible && rows.map(row => <OrderRow key={row.stock.ingredientProductId} row={row} />)}
    </ul>
  </section>;
}

const OrderGroups = memo(function OrderGroups({ preview }: { preview: ReturnType<typeof groupRows> }) {
  const { suppliers, excluded, ready } = preview;
  return <>
    {excluded.length > 0 && <ExcludedRows rows={excluded} collapsible={ready > 0} />}
    {Array.from(suppliers, ([id, group]) => <section key={id} className="rounded-xl border border-border">
      <h3 className="flex items-center gap-2 rounded-t-xl bg-surface-offset px-3 py-2 font-bold">
        <Truck size={18} className="shrink-0 text-ink-muted" aria-hidden />
        <span className="min-w-0 [overflow-wrap:anywhere]">{group[0].stock.supplierName ?? 'Fornitore'}</span>
        <span className="ml-auto shrink-0 text-xs text-ink-muted tnum">{group.length} {group.length === 1 ? 'voce' : 'voci'}</span>
      </h3>
      <ul className="divide-y divide-divider">{group.map(row => <OrderRow key={row.stock.ingredientProductId} row={row} />)}</ul>
    </section>)}
  </>;
});

export function ReorderSheet({ stocks, lines, today, ingredient, onClose }: {
  stocks: InventoryStockFull[]; lines: SupplyLine[]; today: string; ingredient: string | null; onClose: () => void;
}) {
  const tomorrow = addDays(today, 1);
  const lastDay = addDays(today, 365);
  const [need, setNeed] = useState(tomorrow);
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<ActionState>(IDLE_STATE);
  const router = useRouter();
  const saving = useRef(false);
  const outcome = useRef<HTMLDivElement>(null);
  const dateId = useId();
  const close = useCallback(() => { if (!saving.current) onClose(); }, [onClose]);
  const valid = need >= today && need <= lastDay;
  const done = result.status === 'success';
  useEffect(() => { outcome.current?.focus(); }, [result]);
  const rows = useMemo(() => {
    if (!valid || done) return [];
    return previewRows(ingredient ? stocks.filter(s => s.ingredientProductId === ingredient) : stocks,
      ingredient ? lines.filter(line => line.ingredientProductId === ingredient) : lines, today, need);
  }, [ingredient, lines, need, stocks, today, valid, done]);
  const preview = useMemo(() => groupRows(rows), [rows]);
  const suppliers = preview.suppliers.size;
  const { ready, excluded } = preview;

  async function submit() {
    if (!valid || !ready || saving.current) return;
    saving.current = true;
    setPending(true);
    try {
      setResult(await createDraftsFromLowStockAction({ today, need, ingredient, preview: previewKey(rows) }));
    } catch {
      setResult({ status: 'error', error: 'Esito non disponibile. Controlla le bozze prima di riprovare.' });
      router.refresh();
    } finally {
      saving.current = false;
      setPending(false);
    }
  }

  return <Modal open side title={ingredient ? 'Verifica riordino' : 'Bozze per fornitore'} onClose={close}
    footer={result.status !== 'success' && valid && ready > 0 ?
      <Button fullWidth size="lg" className="!h-auto min-h-12 !whitespace-normal py-2" loading={pending} onClick={submit}>
        {suppliers === 1 ? 'Crea una bozza' : `Crea ${suppliers} bozze`} · {ready} {ready === 1 ? 'voce' : 'voci'}
      </Button> : undefined}>
    {result.status !== 'idle' && <div ref={outcome} tabIndex={-1} role={result.status === 'success' ? 'status' : 'alert'}
      className={result.status === 'success' ? 'rounded-xl bg-success-light p-4 text-success-strong' : 'mb-4 rounded-xl bg-warning-light p-3 text-warning-strong'}>
      {result.status === 'success' && <CheckCircle2 size={26} className="mb-2" aria-hidden />}
      <p className="font-bold [overflow-wrap:anywhere]">{result.status === 'success' ? result.message : result.error}</p>
      <Link href="/orders" className="link inline-flex min-h-11 items-center gap-1">Controlla gli ordini <ChevronRight size={17} aria-hidden /></Link>
    </div>}
    {result.status !== 'success' && <div className="space-y-4">
      <div>
        <label htmlFor={dateId} className="block font-bold">Quando serve la merce?</label>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <input type="date" id={dateId} disabled={pending} value={need} min={today} max={lastDay} aria-invalid={!valid}
            className="min-h-11 min-w-0 max-w-full flex-1 basis-40 rounded-lg border border-border bg-bg px-2"
            onChange={event => setNeed(event.target.value)} />
          <div className="flex grow gap-2">
            {([['Oggi', today], ['Domani', tomorrow]] as const).map(([label, day]) =>
              <Button key={day} variant="secondary" disabled={pending} aria-pressed={need === day}
                className="min-h-11 flex-1 !px-3 aria-pressed:border-primary-soft aria-pressed:bg-primary-light aria-pressed:font-bold"
                onClick={() => setNeed(day)}>{label}</Button>)}
          </div>
        </div>
      </div>
      {!valid ? <p role="alert" className="text-danger">Scegli una data da oggi ai prossimi 365 giorni.</p> : <>
        <div role="status" className="rounded-xl bg-surface-offset p-3">
          {!rows.length ? <p>Nessuna scorta da riordinare.</p> : <>
            <p className="flex items-center gap-2 font-bold">
              <FileText size={18} className="shrink-0" aria-hidden />
              {ready ? `${suppliers} ${suppliers === 1 ? 'bozza' : 'bozze'} per ${ready} ${ready === 1 ? 'ingrediente' : 'ingredienti'}` : 'Nessuna nuova bozza'}
            </p>
            {excluded.length > 0 && <p className="sr-only">{excluded.length} {excluded.length === 1 ? 'voce esclusa' : 'voci escluse'}</p>}
            {ready > 0 && <p className="text-sm text-ink-muted">Puoi modificare le bozze prima di inviarle. Nessun invio automatico.</p>}
          </>}
        </div>
        {!!rows.length && <details className="group">
          <summary className="flex min-h-11 cursor-pointer items-center justify-between gap-2 font-bold">
            Come calcoliamo le quantità?
            <ChevronDown size={18} aria-hidden className="shrink-0 group-open:rotate-180" />
          </summary>
          <p className="text-sm text-ink-muted">L’obiettivo è il doppio della soglia. Sottraiamo il saldo e gli arrivi confermati entro la data scelta. Per le consegne parziali conta solo il residuo.</p>
        </details>}
        <OrderGroups preview={preview} />
      </>}
    </div>}
  </Modal>;
}
