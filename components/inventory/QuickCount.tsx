'use client';

import { productHistoryHref, productMovementHref } from '@/lib/inventory-links';
import { ArrowRight, Check, ChevronRight, CornerDownLeft, History, TriangleAlert } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useId, useRef, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { QuantityFact } from '@/components/ui/QuantityFact';
import { newRequestKey } from '@/lib/device-draft';
import { stockAdjustPreview } from '@/lib/stock-adjust';
import { formatQuantityFull as fmt } from '@/lib/units';
import { cn, IDLE_STATE, UNIT_SHORT } from '@/lib/utils';
import { adjustStockAction } from '@/modules/inventory/actions';
import type { UnitOfMeasure } from '@/lib/database.types';

export type CountItem = { ingredientProductId: string; ingredientName: string; supplierName?: string | null;
  unit: UnitOfMeasure; currentQuantity: number };

export function CountSheet({ item, next, onClose, onDone }: {
  item: CountItem; next?: CountItem; onClose: () => void; onDone: (message: string, advance: boolean) => void;
}) {
  const { ingredientProductId: id, currentQuantity: current, unit } = item;
  const [value, setValue] = useState('');
  const [key] = useState(newRequestKey);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [seen, setSeen] = useState(current);
  const router = useRouter();
  const formId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const saving = useRef(false);
  const close = useCallback(() => { if (!saving.current) onClose(); }, [onClose]);
  const { valid, delta, newStock, willChange } = stockAdjustPreview({ mode: 'absolute', sign: 1, current, value });
  const symbol = UNIT_SHORT[unit];
  const changed = seen !== current;
  const invalid = !!value && !valid;
  const rounded = valid && newStock !== Number(value.replace(',', '.'));

  // Le scorciatoie compilano solo il campo. Invio o il pulsante confermano il totale.
  function fill(total: number) {
    setValue(String(total).replace('.', ','));
    inputRef.current?.focus();
  }

  async function save(advance: boolean) {
    if (!valid || saving.current || changed || newStock === null) return;
    if (!willChange) {
      onDone(item.ingredientName + ' · Saldo invariato, nessun movimento.', advance);
      return;
    }
    const form = new FormData();
    form.set('ingredientProductId', id);
    form.set('unit', unit);
    form.set('expectedQuantity', String(current));
    form.set('countedQuantity', String(newStock));
    form.set('requestKey', key);
    saving.current = true;
    setPending(true);
    setError('');
    try {
      const result = await adjustStockAction(IDLE_STATE, form);
      if (result.status === 'success') onDone(item.ingredientName + ' · ' + (result.message ?? 'Conteggio registrato'), advance);
      else {
        setError(result.status === 'error' ? result.error : 'Ricontrolla il saldo.');
        router.refresh();
      }
    } catch {
      setError('Esito non disponibile. Riprova con gli stessi dati o controlla i movimenti.');
    } finally {
      saving.current = false;
      setPending(false);
    }
  }

  return <Modal open side title={item.ingredientName} onClose={close} footer={
    <div className="w-full min-w-0 space-y-2">
      {changed ? <>
        <p role="alert" className="flex items-start gap-2 text-warning-strong">
          <TriangleAlert className="mt-1 shrink-0" size={18} aria-hidden />
          <span>Il saldo è cambiato da {fmt(seen)} a {fmt(current)} {symbol}. Verifica il totale contato.</span>
        </p>
        <Button size="lg" fullWidth disabled={pending} className="!h-auto min-h-12 !whitespace-normal py-2"
          onClick={() => { setSeen(current); setError(''); inputRef.current?.focus(); }}>
          Ho verificato il nuovo saldo
        </Button>
      </> : <>
        {next && <p className="text-sm text-ink-muted [overflow-wrap:anywhere]">Prossimo · <strong className="text-ink">{next.ingredientName}</strong></p>}
        <Button type="submit" form={formId} size="lg" fullWidth disabled={!valid} loading={pending}
          className="!h-auto min-h-12 !whitespace-normal py-2">
          {willChange ? next ? 'Salva e passa al prossimo' : 'Conferma conteggio' : next ? 'Passa al prossimo' : 'Fine'}
          {next ? <ArrowRight size={18} aria-hidden /> : <Check size={18} aria-hidden />}
        </Button>
        {next && <Button fullWidth variant="secondary" className="min-h-11" disabled={pending || !valid} onClick={() => save(false)}>
          {valid && !willChange ? 'Fine' : 'Salva e chiudi'}
        </Button>}
      </>}
    </div>
  }>
    <form id={formId} className="space-y-4" onSubmit={event => { event.preventDefault(); void save(!!next); }}>
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        <div className="min-w-0">
          <p>Saldo attuale</p>
          {item.supplierName && <p className="text-sm text-ink-muted [overflow-wrap:anywhere]">{item.supplierName}</p>}
        </div>
        <QuantityFact quantity={current} unit={symbol} danger={current < 0} size="display" />
      </div>
      <div className="space-y-2">
        <label htmlFor={formId + '-total'} className="block font-bold">Totale contato ({symbol})</label>
        <div className="relative">
          <input ref={inputRef} id={formId + '-total'} data-dialog-focus inputMode="decimal" autoComplete="off"
            enterKeyHint={next ? 'next' : 'done'} readOnly={pending} value={value}
            aria-invalid={invalid} aria-describedby={formId + '-preview'}
            placeholder="Anche zero" onChange={event => setValue(event.target.value)}
            className={cn('block w-full rounded-lg border bg-bg py-3 pl-3 pr-16 !text-2xl font-bold tnum',
              invalid ? 'border-danger' : 'border-border')} />
          <span className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-lg text-ink-muted" aria-hidden>{symbol}</span>
        </div>
        <div className="flex flex-wrap gap-2">
          {current > 0 && <Button variant="secondary" className="min-h-11" disabled={pending} onClick={() => fill(current)}>Usa il saldo</Button>}
          <Button variant="secondary" className="min-h-11" disabled={pending} onClick={() => fill(0)}>Inserisci 0</Button>
        </div>
      </div>
      <div id={formId + '-preview'} aria-live="polite" aria-atomic="true"
        className={cn('rounded-xl p-3 text-sm [overflow-wrap:anywhere]',
          invalid ? 'bg-danger-light text-danger-hover' : 'bg-surface-offset')}>
        {!valid || newStock === null ? (invalid ? 'Inserisci un numero positivo o zero.' : 'Inserisci la quantità totale presente, senza sommarla al saldo.')
          : !willChange ? 'Saldo invariato. Nessun movimento da registrare.'
          : <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 tnum">
            <strong className="text-lg">{fmt(current)} → {fmt(newStock)} {symbol}</strong>
            <span>Rettifica {delta > 0 ? '+' : ''}{fmt(delta)} {symbol}</span>
          </div>}
        {rounded && newStock !== null && <p className="mt-1 text-warning-strong">Totale arrotondato a {fmt(newStock)}&nbsp;{symbol}.</p>}
      </div>
      {error && !changed && <p role="alert" className="rounded-lg bg-danger-light p-3 text-danger-hover">{error}</p>}
      {!changed && <p className="hidden items-center gap-2 text-sm text-ink-muted fine:flex">
        <CornerDownLeft size={16} aria-hidden /> Invio per confermare{next ? ' e continuare' : ''}
      </p>}
    </form>
    {!pending && <div className="mt-4 flex flex-wrap justify-between gap-x-3 border-t border-divider pt-2">
      <Link prefetch={false} className="link inline-flex min-h-11 items-center gap-1.5" href={productHistoryHref(id)}>
        <History size={17} aria-hidden /> Movimenti
      </Link>
      <Link prefetch={false} className="link inline-flex min-h-11 items-center gap-1" href={productMovementHref(id, 'waste')}>
        Registra scarto <ChevronRight size={17} aria-hidden />
      </Link>
    </div>}
  </Modal>;
}

export function QuickCount({ item }: { item: CountItem }) {
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState('');
  const close = useCallback(() => setOpen(false), []);
  return <>
    <Button size="lg" onClick={() => { setMessage(''); setOpen(true); }}>Conta adesso</Button>
    {open && <CountSheet item={item} onClose={close} onDone={text => { setMessage(text); close(); }} />}
    {message && <p role="status" className="mt-2 rounded-lg bg-success-light p-2 text-sm text-success-strong [overflow-wrap:anywhere]">{message}</p>}
  </>;
}
