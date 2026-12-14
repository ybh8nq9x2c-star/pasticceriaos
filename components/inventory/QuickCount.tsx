'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useState } from 'react';
import { Modal } from '@/components/ui/Modal';
import { Button } from '@/components/ui/Button';
import { newRequestKey } from '@/lib/device-draft';
import { stockAdjustPreview } from '@/lib/stock-adjust';
import { formatQuantityFull as fmt } from '@/lib/units';
import { IDLE_STATE, UNIT_SHORT } from '@/lib/utils';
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

  const close = useCallback(() => { if (!pending) onClose(); }, [pending, onClose]);
  const { valid, delta, newStock, willChange } = stockAdjustPreview({ mode: 'absolute', sign: 1, current, value });
  const symbol = UNIT_SHORT[unit];

  async function save(advance: boolean) {
    if (!valid || pending || seen !== current || newStock === null) return;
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
    } finally { setPending(false); }
  }

  return <Modal open side title={item.ingredientName} onClose={close}>
    <div className="space-y-4">
      <div>
        {item.supplierName && <p className="text-sm text-ink-muted break-words">{item.supplierName}</p>}
        <p>Saldo attuale <strong className="tnum">{fmt(current)} {symbol}</strong></p>
      </div>
      <label className="block font-semibold">Totale contato ({symbol})
        <input data-dialog-focus inputMode="decimal" autoComplete="off" disabled={pending} value={value}
          placeholder="Anche zero" onChange={e => setValue(e.target.value)}
          className="mt-2 w-full rounded-xl border border-border bg-bg p-3 text-2xl tnum" />
      </label>
      <p className="rounded-xl bg-surface-offset p-3 text-sm" aria-live="polite">
        {!valid || newStock === null ? (value ? 'Inserisci un numero positivo o zero.' : 'Inserisci tutta la quantità presente, senza sommarla al saldo.')
          : !willChange ? 'Saldo invariato. Nessun movimento da registrare.'
          : <><strong>{fmt(current)} → {fmt(newStock)} {symbol}</strong> · Rettifica {delta > 0 ? '+' : ''}{fmt(delta)} {symbol}</>}
      </p>
      {error && <p role="alert" className="text-danger">{error}</p>}
      {seen !== current ? <div role="alert">Il saldo è cambiato da {fmt(seen)} a {fmt(current)} {symbol}.
        <Button fullWidth onClick={() => setSeen(current)}>Ho verificato il nuovo saldo</Button></div>
        : <>
          <Button size="lg" fullWidth disabled={!valid} loading={pending} onClick={() => save(!!next)}>
            {willChange ? next ? 'Salva e passa al prossimo' : 'Conferma conteggio' : next ? 'Passa al prossimo' : 'Fine'}
          </Button>
          {next && <p className="text-sm text-ink-muted break-words">Prossimo · {next.ingredientName}</p>}
          {next && willChange && <Button fullWidth variant="secondary" disabled={pending} onClick={() => save(false)}>Salva e chiudi</Button>}
        </>}
      {!pending && <div className="flex flex-wrap gap-x-4">
        <Link className="link inline-flex min-h-[44px] items-center" href={`/inventory/movements?ingredient=${id}`}>Movimenti</Link>
        <Link className="link inline-flex min-h-[44px] items-center" href={`/inventory/movement?tipo=waste&ingrediente=${id}`}>Registra scarto</Link>
      </div>}
    </div>
  </Modal>;
}

export function QuickCount({ item }: { item: CountItem }) {
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState('');
  const close = useCallback(() => setOpen(false), []);
  return <>
    <Button size="lg" onClick={() => setOpen(true)}>Conta adesso</Button>
    {open && <CountSheet item={item} onClose={close} onDone={text => { setMessage(text); close(); }} />}
    {message && <p role="status">{message}</p>}
  </>;
}
