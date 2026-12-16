'use client';

import { useCallback, useRef, useState } from 'react';
import { ClipboardCheck, PackagePlus, Plus, Trash2, Undo2 } from 'lucide-react';
import { MovementForm } from '@/app/(main)/inventory/movement/MovementForm';
import { CountSheet } from '@/components/inventory/QuickCount';
import { Button } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import type { UnitOfMeasure } from '@/lib/database.types';
import { cn } from '@/lib/utils';

type Movement = '' | 'waste' | 'return_to_supplier' | 'initial_stock';
const shortcut = 'min-w-0 !h-auto min-h-12 flex-wrap tabwrap:flex-col !gap-1.5 !whitespace-normal !px-1.5 py-2 text-center [overflow-wrap:anywhere]';

// Lo stato del pannello è locale alla scheda. Aprirlo non richiede una nuova lettura
// della pagina. Il modulo verifica comunque i lotti e invia le stesse azioni di prima.
export function ProductActions({ ingredient, quantity, cardHref, compact = false, initial = false }: {
  ingredient: { id: string; name: string; unit: UnitOfMeasure };
  quantity: number | null;
  cardHref: string;
  compact?: boolean;
  initial?: boolean;
}) {
  const [action, setAction] = useState<Movement | 'count' | null>(null);
  const [message, setMessage] = useState('');
  const [confirm, setConfirm] = useState(false);
  const saving = useRef(false);
  const dirty = useRef(false);
  const setSaving = useCallback((value: boolean) => { saving.current = value; }, []);
  const setDirty = useCallback((value: boolean) => { dirty.current = value; }, []);
  const close = useCallback(() => {
    if (saving.current) return;
    dirty.current = false;
    setConfirm(false);
    setAction(null);
  }, []);
  const tryClose = useCallback(() => {
    if (saving.current) return;
    if (dirty.current) setConfirm(previous => !previous);
    else close();
  }, [close]);
  function start(next: NonNullable<typeof action>) {
    setMessage('');
    setAction(next);
  }
  const countFirst = !compact && quantity !== null && quantity <= 0;
  const quick = !compact && quantity !== null && quantity > 0;

  return <>
    <div className={cn('min-w-0', !compact && 'space-y-2')} data-testid="product-actions">
      {countFirst && <Button size="lg" fullWidth className="!h-auto min-h-11 !whitespace-normal py-2"
        aria-haspopup="dialog" onClick={() => start('count')}>
        <ClipboardCheck size={19} aria-hidden /> Conta adesso
      </Button>}
      <Button size={compact ? 'sm' : 'lg'} variant={countFirst ? 'secondary' : 'primary'} fullWidth={!compact} aria-haspopup="dialog"
        className="!h-auto min-h-11 !whitespace-normal py-2" onClick={() => start(initial ? 'initial_stock' : '')}>
        {initial ? <PackagePlus size={19} aria-hidden /> : <Plus size={19} aria-hidden />}
        {initial ? 'Carico iniziale' : 'Registra movimento'}
      </Button>
      {quick && <div className="grid grid-cols-3 gap-2">
        <Button size="sm" className={shortcut} variant="secondary" aria-label="Conta adesso" aria-haspopup="dialog"
          onClick={() => start('count')}><ClipboardCheck size={18} aria-hidden /> Conta</Button>
        <Button size="sm" className={shortcut} variant="secondary" aria-label="Scarto rapido" aria-haspopup="dialog"
          onClick={() => start('waste')}><Trash2 size={18} aria-hidden /> Scarto</Button>
        <Button size="sm" className={shortcut} variant="secondary" aria-label="Reso rapido" aria-haspopup="dialog"
          onClick={() => start('return_to_supplier')}><Undo2 size={18} aria-hidden /> Reso</Button>
      </div>}
      {message && <p role="status" className="rounded-lg bg-success-light p-2 text-sm text-success-strong [overflow-wrap:anywhere]">{message}</p>}
    </div>

    {action === 'count' && quantity !== null && <CountSheet
      item={{ ingredientProductId: ingredient.id, ingredientName: ingredient.name, unit: ingredient.unit, currentQuantity: quantity }}
      onClose={close} onDone={text => { setMessage(text); close(); }} />}
    {action !== null && action !== 'count' && (
      <Modal open onClose={tryClose} title={`Nuovo movimento · ${ingredient.name}`} size="lg">
        {confirm && <div className="space-y-4">
          <p role="alert" className="font-semibold">Vuoi uscire senza salvare il movimento?</p>
          <div className="flex flex-wrap gap-2">
            <Button autoFocus className="min-h-11" onClick={() => setConfirm(false)}>Continua a compilare</Button>
            <Button variant="secondary" className="min-h-11" onClick={close}>Esci senza salvare</Button>
          </div>
        </div>}
        <div hidden={confirm}>
          <MovementForm ingredient={ingredient} initialType={action} currentQuantity={quantity}
            onCancel={tryClose} onSavingChange={setSaving} onDirtyChange={setDirty} backHref={cardHref + '#movimenti'} />
        </div>
      </Modal>
    )}
  </>;
}
