'use client';

import { useActionState, useState } from 'react';
import { Button, ButtonLink } from '@/components/ui/Button';
import { Modal } from '@/components/ui/Modal';
import { newRequestKey } from '@/lib/device-draft';
import { IDLE_STATE } from '@/lib/utils';
import { changeCustomerOrderStatusAction } from '@/modules/customers/actions';
import { CUSTOMER_ORDER_STATUS_LABELS, CUSTOMER_ORDER_TRANSITIONS } from '@/modules/customers/types';
import type { CustomerOrder } from '@/modules/customers/types';
import { completePricesAction, decideQuoteAction, recordPaymentAction, linkOrderRecipeAction, planOrderAction } from '@/modules/customers/quote-actions';
import type { CustomerQuote, PaymentKind, QuoteState } from '@/modules/customers/quote-types';
import type { CustomerOrderStatus } from '@/lib/database.types';
import { button, euro, field, label, paymentLabel, pickup } from './presentation';

function Decision({ title, children, confirm, onClose, action }: {
  title: string;
  children: React.ReactNode;
  confirm: string;
  onClose: () => void;
  action: (state: QuoteState, form: FormData) => Promise<QuoteState>;
}) {
  const [state, submit, pending] = useActionState(action, {});
  return (
    <Modal open onClose={pending ? () => {} : onClose} title={title}>
      <form action={submit} className="space-y-4 [overflow-wrap:anywhere]">
        {children}
        {state.error && <p role="alert" className="rounded-lg bg-danger-light p-3 text-danger">{state.error}</p>}
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="ghost" className={button} disabled={pending} onClick={onClose}>Indietro</Button>
          <Button type="submit" className={button} loading={pending}>{confirm}</Button>
        </div>
      </form>
    </Modal>
  );
}

export function QuoteActions({ quote, past }: {
  quote: Pick<CustomerQuote, 'id' | 'number' | 'customerName' | 'revision' | 'pickupDate' | 'pickupTime' | 'totalAmount' | 'depositRequested'>;
  past: boolean;
}) {
  const [choice, setChoice] = useState<'accept' | 'decline' | null>(null);
  const [keys] = useState(() => ({ accept: newRequestKey(), decline: newRequestKey() }));
  const accept = choice === 'accept';
  return (
    <div className="space-y-3">
      {past && <p role="status" className="text-warning-strong">Il giorno del ritiro è passato. Aggiorna la data prima di accettare.</p>}
      <div className="flex flex-wrap gap-2">
        <Button className={button} disabled={past} onClick={() => setChoice('accept')}>Accetta preventivo</Button>
        <ButtonLink className={button} href={`/customers/quotes/${quote.id}?edit=1`}>Modifica</ButtonLink>
        <Button className={button} variant="ghost" onClick={() => setChoice('decline')}>Rifiuta</Button>
      </div>
      {choice && <Decision title={accept ? 'Il cliente ha accettato?' : 'Il cliente ha rifiutato?'}
        confirm={accept ? 'Conferma e prenota' : 'Conferma rifiuto'}
        onClose={() => setChoice(null)} action={decideQuoteAction}>
        <input type="hidden" name="id" value={quote.id} />
        <input type="hidden" name="revision" value={quote.revision} />
        <input type="hidden" name="accept" value={String(accept)} />
        <input type="hidden" name="requestKey" value={keys[choice]} />
        <p className="font-bold">Preventivo n. {quote.number} · {quote.customerName} · {euro(quote.totalAmount)}</p>
        {accept ? <>
          <p>Confermi il ritiro del {pickup(quote.pickupDate, quote.pickupTime)}. Per gli articoli con ricetta verificheremo quante dosi aggiungere al piano di produzione.</p>
          <p>{quote.depositRequested > 0
            ? `L’acconto richiesto di ${euro(quote.depositRequested)} resta da incassare.`
            : 'Puoi registrare gli incassi nella prenotazione.'}</p>
        </> : <p>Il preventivo verrà chiuso. La pasticceria non riceverà una prenotazione.</p>}
      </Decision>}
    </div>
  );
}

export function AdvanceButton({ orderId, status, pos }: {
  orderId: string; status: CustomerOrderStatus; pos: boolean | null;
}) {
  const next = CUSTOMER_ORDER_TRANSITIONS[status].find(s => s !== 'cancelled');
  const deliver = next === 'delivered';
  const [state, submit, pending] = useActionState(changeCustomerOrderStatusAction.bind(null, orderId), IDLE_STATE);
  if (!next || (deliver && pos === null)) return null;
  if (deliver && !pos) return (
    <ButtonLink className={button} href={`/sales/new?ordine=${orderId}`}>Consegna e vendita</ButtonLink>
  );
  return (
    <form action={submit} className="max-w-full">
      <input type="hidden" name="status" value={next} />
      <Button type="submit" variant="secondary" className={button} loading={pending}>
        → {CUSTOMER_ORDER_STATUS_LABELS[next]}
      </Button>
      {state.status === 'error' && <p role="alert" className="mt-1 text-sm text-danger">{state.error}</p>}
    </form>
  );
}

export function CancelOrder({ id, name, paid }: { id: string; name: string; paid: number }) {
  const [show, setShow] = useState(false);
  const [state, submit, pending] = useActionState(changeCustomerOrderStatusAction.bind(null, id), IDLE_STATE);
  return <>
    <Button className={button} variant="ghost" onClick={() => setShow(true)}>Annulla prenotazione</Button>
    <Modal open={show && state.status !== 'success'} onClose={() => !pending && setShow(false)} title="Annullare il ritiro?">
      <form action={submit} className="space-y-4 [overflow-wrap:anywhere]">
        <input type="hidden" name="status" value="cancelled" />
        <p>Il ritiro di {name} uscirà dai ritiri in corso. Controlla se occorre ridurre le dosi del piano.</p>
        {paid > 0 && <p className="font-bold">Hai già incassato {euro(paid)}. Registra il rimborso separatamente dopo la restituzione.</p>}
        {state.status === 'error' && <p role="alert" className="text-danger">{state.error}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button className={button} variant="ghost" onClick={() => setShow(false)} disabled={pending}>Indietro</Button>
          <Button className={button} variant="danger" type="submit" loading={pending}>Conferma annullamento</Button>
        </div>
      </form>
    </Modal>
  </>;
}

export function LinkRecipe({ orderId, itemId, description, recipes }: {
  orderId: string; itemId: string; description: string; recipes: Array<{ id: string; name: string }>;
}) {
  const [state, submit, pending] = useActionState<QuoteState, FormData>(linkOrderRecipeAction, {});
  return (
    <form action={submit} className="space-y-2 border-t border-divider py-3">
      <input type="hidden" name="orderId" value={orderId} />
      <input type="hidden" name="itemId" value={itemId} />
      <label className={label} htmlFor={'recipe-' + itemId}>{description}</label>
      <div className="flex flex-wrap gap-2">
        <select id={'recipe-' + itemId} className={field + ' min-w-[min(100%,14rem)] flex-1'}
          defaultValue="" required name="recipeId">
          <option value="">Scegli una ricetta</option>
          {recipes.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
        </select>
        <Button className={button} variant="secondary" type="submit" loading={pending}>Collega ricetta</Button>
      </div>
      {state.error && <p role="alert" className="text-danger">{state.error}</p>}
    </form>
  );
}

export function PlanOrder({ id }: { id: string }) {
  const [requestKey] = useState(newRequestKey);
  const [state, submit, pending] = useActionState<QuoteState, FormData>(async (prev, form) => {
    form.set('requestKey', requestKey);
    return planOrderAction(prev, form);
  }, {});
  return (
    <form action={submit}>
      <input type="hidden" name="orderId" value={id} />
      <Button className={button} variant="secondary" type="submit" loading={pending}>
        Aggiorna piano
      </Button>
      {state.error && <p role="alert" className="text-danger">{state.error}</p>}
    </form>
  );
}

export function CompletePrices({ order }: { order: Pick<CustomerOrder, 'id' | 'customerName' | 'items'> }) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [confirm, setConfirm] = useState(false);
  const [key, setKey] = useState(newRequestKey);
  const items = order.items.map(({ id, quantity, description, unitPrice }) => ({
    id, quantity, description, unitPrice: unitPrice ?? values[id] ?? '',
  }));
  const cents = items.map(({ quantity, unitPrice }) => unitPrice === '' ? null : Math.round(Number(unitPrice) * 100) * quantity);
  const total = cents.includes(null) ? null : cents.reduce<number>((sum, value) => sum + (value ?? 0), 0);
  const excessive = total !== null && total > 9999999999;
  return <>
    <form data-testid="complete-prices" className="space-y-3 border-t border-divider pt-4"
      onSubmit={event => {
        event.preventDefault();
        if (total !== null && !excessive) setConfirm(true);
      }}>
      <h3 className="font-bold">Completa i prezzi per registrare gli incassi</h3>
      <ul className="divide-y divide-divider">
        {items.map((item, index) => <li key={item.id} className="grid items-center gap-2 py-3 sm:grid-cols-3">
          <p className="font-semibold">{item.quantity} × {item.description}</p>
          {order.items[index].unitPrice !== null
            ? <p>{euro(Number(item.unitPrice))} al pezzo</p>
            : <label className={label}>Prezzo al pezzo (€)<span className="sr-only"> per {item.description}</span>
              <input type="number" step="0.01" min="0" max="99999999.99" inputMode="decimal" required
                className={field} value={item.unitPrice} onChange={event => {
                  setValues({ ...values, [item.id]: event.target.value });
                  setKey(newRequestKey());
                }} />
            </label>}
          <p className="tnum sm:text-right">Subtotale {cents[index] === null ? '—' : euro(cents[index] / 100)}</p>
        </li>)}
      </ul>
      <p role="status" className="font-bold tnum">Totale {total === null ? 'da definire' : euro(total / 100)}</p>
      {excessive && <p role="alert" className="text-danger">Il totale supera {euro(99999999.99)}.</p>}
      <Button className={button} type="submit" disabled={total === null || excessive}>Salva prezzi</Button>
    </form>
    {confirm && total !== null && <Decision title="Confermi i prezzi concordati?" confirm="Conferma prezzi"
      onClose={() => setConfirm(false)} action={completePricesAction}>
      <input type="hidden" name="orderId" value={order.id} />
      <input type="hidden" name="requestKey" value={key} />
      <input type="hidden" name="items" value={JSON.stringify(items)} />
      <p className="font-bold">{order.customerName} · Totale {euro(total / 100)}</p>
      <p>Dopo la conferma i prezzi restano fissi. Registra gli incassi a parte.</p>
    </Decision>}
  </>;
}

const payLabel: Record<PaymentKind, string> = {
  deposit: 'Registra acconto', balance: 'Registra saldo', refund: 'Registra rimborso',
};

export function PaymentForm({ orderId, customerName, paid, due, requested, refundable }: {
  orderId: string; customerName: string; paid: number; due: number | null; requested: number; refundable: number;
}) {
  const open = due !== null && due > 0;
  const advance = Math.round((requested - paid) * 100) / 100;
  const [kind, setKind] = useState<PaymentKind>(!open ? 'refund' : advance > 0 && advance < due ? 'deposit' : 'balance');
  const [amount, setAmount] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [key, setKey] = useState(newRequestKey);
  if (!open && paid <= 0) return null;
  const refund = kind === 'refund';
  const max = refund ? paid : due ?? 0;
  const initial = refund ? (refundable > 0 ? refundable : paid)
    : kind === 'balance' ? due : advance > 0 && advance < max ? advance : null;
  const input = amount ?? (initial === null ? '' : String(initial));
  return (
    <>
    <form className="space-y-3 border-t border-divider pt-4" onSubmit={event => {
      event.preventDefault();
      setConfirm(true);
    }}>
      <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor="pay-kind" className={label}>Movimento</label>
          <select name="kind" id="pay-kind" className={field} value={kind}
            onChange={event => { setKind(event.target.value as PaymentKind); setAmount(null); setKey(newRequestKey()); }}>
            {open && <option value="deposit">Acconto</option>}
            {open && <option value="balance">Saldo</option>}
            {paid > 0 && <option value="refund">Rimborso</option>}
          </select>
        </div>
        <div>
          <label htmlFor="pay-amount" className={label}>Importo (€)</label>
          <input required name="amount" className={field} id="pay-amount" type="number" step="0.01"
            inputMode="decimal" min="0.01" max={max} readOnly={kind === 'balance'} value={input}
            onChange={event => { setAmount(event.target.value); setKey(newRequestKey()); }} />
        </div>
      </div>
      <p className="text-sm text-ink-muted">
        {refund ? 'Registra solo quanto hai già restituito.' : 'Registra solo quanto hai già ricevuto.'}
        {' '}La vendita e lo scarico del banco si registrano a parte.
      </p>
      <Button type="submit" className={button} variant={refund ? 'secondary' : 'primary'}>{payLabel[kind]}</Button>
    </form>
    {confirm && <Decision action={recordPaymentAction} title={refund ? 'Hai restituito la somma?' : 'Hai ricevuto il pagamento?'}
        confirm={refund ? 'Conferma rimborso' : 'Conferma incasso'} onClose={() => setConfirm(false)}>
        <input type="hidden" name="orderId" value={orderId} />
        <input type="hidden" name="amount" value={input} />
        <input type="hidden" name="kind" value={kind} />
        <input type="hidden" name="expectedPaid" value={paid} />
        <input type="hidden" name="requestKey" value={key} />
        <p className="text-lg font-bold">{customerName} · {paymentLabel[kind]} di {euro(Number(input))}</p>
        {!refund && due !== null && <p>Dopo la conferma restano da incassare {euro((Math.round(due * 100) - Math.round(Number(input) * 100)) / 100)}.</p>}
    </Decision>}
    </>
  );
}
