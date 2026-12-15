'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useActionState, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { Select } from '@/components/ui/Input';
import { formatQuantityFull, isUnitConvertible } from '@/lib/units';
import { UNIT_SHORT } from '@/lib/utils';
import type { IngredientProduct } from '@/modules/catalog/types';
import { orderLineResidual } from '@/modules/goods-receipts/review';
import { prepareSharedReceiptAction, type SharedReceiptState } from '@/modules/marketplace/actions';
import type { SharedReceiptOrder } from '@/modules/marketplace/receiving';

type Ingredient = Pick<IngredientProduct, 'id' | 'name' | 'unit' | 'sku' | 'supplierName'>;
type Line = SharedReceiptOrder['lines'][number];

function ReceiptLine({ line }: { line: Line }) {
  const { stillToReceive } = orderLineResidual({ ordered: line.quantity, received: line.received, unit: line.unit }, [])!;
  const unit = UNIT_SHORT[line.unit];
  return (
    <>
      <p className="font-semibold break-words">{line.name}{line.sku && <span className="text-ink-muted"> · {line.sku}</span>}</p>
      <p className="flex flex-wrap gap-x-3 text-sm tnum">
        <span>Ordinato {formatQuantityFull(line.quantity)} {unit}</span>
        <span>Ricevuto {formatQuantityFull(line.received)} {unit}</span>
        <strong>Residuo {formatQuantityFull(stillToReceive)} {unit}</strong>
      </p>
    </>
  );
}

function IngredientChoice({ line, ingredients, value, onChange }: {
  line: Line;
  ingredients: Ingredient[];
  value: string;
  onChange: (value: string) => void;
}) {
  const [editing, setEditing] = useState(!line.productId);
  const choice = ingredients.find(i => i.id === value && isUnitConvertible(i.unit, line.unit));
  if (choice && !editing) {
    return (
      <div className="flex flex-wrap items-center gap-x-3 text-sm">
        <input type="hidden" name={`product:${line.id}`} value={choice.id} />
        <span className="break-words">In magazzino · {ingredientLabel(choice)}</span>
        <Button size="sm" variant="ghost" onClick={() => setEditing(true)} aria-label={`Cambia ingrediente per ${line.name}`}>
          Cambia
        </Button>
      </div>
    );
  }
  return (
    <Select label={`Ingrediente per ${line.name}`} required value={choice?.id ?? ''}
      name={`product:${line.id}`} wrapClassName="min-w-0" onChange={event => {
        // Mostra subito il prodotto scelto come per i suggerimenti automatici. Dopo la
        // verifica la form React si azzera, ma la scelta resta nel campo nascosto.
        onChange(event.target.value);
        if (event.target.value) setEditing(false);
      }}>
      <option value="">Scegli un ingrediente</option>
      {ingredients.filter(i => isUnitConvertible(i.unit, line.unit)).map(i =>
        <option key={i.id} value={i.id}>{ingredientLabel(i)}</option>)}
    </Select>
  );
}

function ingredientLabel(ingredient: Ingredient) {
  return [ingredient.name, UNIT_SHORT[ingredient.unit], ingredient.sku, ingredient.supplierName].filter(Boolean).join(' · ');
}

function PriorReceipts({ receipts, pending }: {
  receipts: SharedReceiptOrder['priorReceipts'];
  pending: boolean;
}) {
  const [choice, setChoice] = useState('');
  return (
    <fieldset className="min-w-0 space-y-3 rounded-xl border border-warning-soft bg-warning-light p-3">
      <legend className="font-semibold">Hai già registrato questa merce?</legend>
      <p className="text-sm">Collegando un carico già in magazzino aggiorni il residuo dell’ordine. Le giacenze restano invariate.</p>
      {receipts.map(receipt => (
        <div key={receipt.id} className="border-t border-border pt-2">
          <input type="hidden" name={`version:${receipt.id}`} value={receipt.version} />
          <Link className="link inline-flex min-h-11 items-center font-semibold" href={`/receipts/${receipt.id}`}>
            {receipt.number ? `${receipt.documentType === 'invoice' ? 'Fattura' : 'DDT'} ${receipt.number}` : `Carico #${receipt.id.slice(0, 8)}`} · {receipt.date.slice(0, 10).split('-').reverse().join('/')}
          </Link>
          <p className="break-words text-sm">{receipt.items}</p>
          {receipt.canLink ? (
            <label className="flex min-h-11 cursor-pointer items-center gap-2 font-semibold">
              <input type="radio" name="choice" value={receipt.id} required className="h-5 w-5 shrink-0 accent-primary"
                checked={choice === receipt.id} onChange={() => setChoice(receipt.id)} />
              Collega carico esistente
            </label>
          ) : <p className="mt-1 text-sm text-warning-strong">Controlla il documento, gli ingredienti e le quantità prima di collegare questo carico.</p>}
        </div>
      ))}
      <label className="flex min-h-11 cursor-pointer items-center gap-2 border-t border-border pt-2 font-semibold">
        <input type="radio" name="choice" value="distinct" required className="h-5 w-5 shrink-0 accent-primary"
          checked={choice === 'distinct'} onChange={() => setChoice('distinct')} />
        È un altro acquisto
      </label>
      <Button fullWidth type="submit" disabled={!choice} loading={pending} className="!whitespace-normal !h-auto min-h-11 py-2">
        {choice && choice !== 'distinct' ? 'Conferma collegamento' : 'Apri il ricevimento'}
      </Button>
    </fieldset>
  );
}

export function ReceiveIntoInventory({ order, ingredients, canWrite, hasOriginal }: {
  order: SharedReceiptOrder;
  ingredients: Ingredient[];
  canWrite: boolean;
  hasOriginal: boolean;
}) {
  const [state, action, pending] = useActionState<SharedReceiptState, FormData>(prepareSharedReceiptAction, { status: 'idle' });
  const router = useRouter();
  const [changes, setChanges] = useState<Record<string, string>>({});
  // La verifica dopo una scelta manuale è in sola lettura. Non riutilizzare i carichi suggeriti
  // per un altro abbinamento se l'operatore cambia ancora un ingrediente.
  const current = state.status === 'review' && !order.purchaseOrderId ? state.order : order;
  const done = current.purchaseStatus === 'received';
  const canReceive = canWrite && !!current.supplierId && !done && current.purchaseStatus !== 'cancelled'
    && current.status !== 'cancelled' && current.status !== 'draft';
  const canMap = canReceive && !current.purchaseOrderId;
  const review = canMap && current.lines.some(l =>
    (changes[l.id] ?? l.productId) !== (state.status === 'review' ? state.links[l.id] : l.productId));
  const hasPrior = current.priorReceipts.length > 0;
  return (
    <div className="space-y-3">
      {state.status === 'linked' && (
        <p role="status" className="rounded-lg bg-success-light p-3 text-success-strong">
          <Link className="link font-semibold" href={`/receipts/${state.receiptId}`}>Carico collegato</Link>. Le giacenze sono rimaste invariate.
        </p>
      )}
      {!current.supplierId && !done && <p role="alert" className="text-sm text-warning-strong">
        Verifica la <Link href="/suppliers" className="link">scheda del fornitore</Link> prima di ricevere la merce.
      </p>}
      {done ? <p className="font-semibold text-success-strong">Carico registrato a magazzino</p> : canReceive && (
        <p className="text-sm">
          {current.status !== 'delivered' && 'Puoi ricevere la merce anche se il fornitore non ha segnato la consegna. '}
          {hasOriginal && 'Confronta le quantità con il documento originale. '}
          Nel ricevimento indica quanto è arrivato, anche solo una parte. Il magazzino cambia alla conferma.
        </p>
      )}
      <form action={action} aria-busy={pending} className="space-y-3">
        <input type="hidden" name="orderId" value={order.id} />
        <input type="hidden" name="intent" value={review ? 'review' : hasPrior ? 'choose' : 'open'} />
        <fieldset disabled={pending} className="min-w-0 space-y-3">
          <ul className="divide-y divide-divider">
            {current.lines.map(line => (
              <li key={line.id} className="space-y-1 py-3">
                <ReceiptLine line={line} />
                {canReceive && current.purchaseOrderId && line.productId && (
                  <input type="hidden" name={`product:${line.id}`} value={line.productId} />
                )}
                {canMap && <IngredientChoice line={line} ingredients={ingredients}
                  value={changes[line.id] ?? line.productId ?? ''}
                  onChange={value => setChanges(previous => ({ ...previous, [line.id]: value }))} />}
              </li>
            ))}
          </ul>
          {canMap && (
            <p className="text-sm">
              Manca un ingrediente? <Link href="/ingredients/new" className="link font-semibold" target="_blank" rel="noopener noreferrer">Crea ingrediente in una nuova scheda</Link>
              {' e '}<button type="button" className="link min-h-11" onClick={() => router.refresh()}>aggiorna gli ingredienti</button>.
            </p>
          )}
          {state.status === 'error' && (
            <p role="alert" className="rounded-lg bg-danger-light p-3 text-sm text-danger">
              {state.error}{' '}<button type="button" className="link min-h-11" onClick={() => router.refresh()}>Aggiorna l’ordine</button>
            </p>
          )}
          {canReceive && (review || !hasPrior ? (
            <Button fullWidth type="submit" loading={pending} className="!whitespace-normal !h-auto min-h-11 py-2">
              {review ? 'Verifica abbinamenti e carichi' : current.purchaseStatus === 'partial' ? 'Ricevi residuo' : 'Apri il ricevimento'}
            </Button>
          ) : <PriorReceipts receipts={current.priorReceipts} pending={pending}
            key={current.priorReceipts.map(r => `${r.id}:${r.version}:${r.canLink}`).join(',')} />)}
        </fieldset>
      </form>
      {current.purchaseOrderId && (
        <Link className="link inline-flex min-h-11 items-center text-sm font-semibold" href={`/orders/${current.purchaseOrderId}`}>
          Vedi ordine e ricevimenti
        </Link>
      )}
    </div>
  );
}
