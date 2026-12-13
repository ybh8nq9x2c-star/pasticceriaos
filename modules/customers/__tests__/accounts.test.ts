import { describe, expect, it } from 'vitest';
import { orderAccount } from '../accounts';
import { createCustomerOrderSchema } from '../schemas';
import { decision, euros, paymentInput, pricesInput, quoteInput } from '../quote-schemas';
import type { CustomerOrder } from '../types';
import type { PaymentKind } from '../quote-types';

const requestKey = '12345678-4321-4321-8000-0123456789ab';
const line = { recipeId: null, description: 'Millefoglie', quantity: 1, unitPrice: 120 };
const base = { requestKey, customerName: 'Maria', pickupDate: '2027-01-04', items: [line] };
const order: CustomerOrder = {
  id: requestKey, customerName: 'Maria', pickupDate: base.pickupDate, items: [],
  totalAmount: 120, depositPaid: 40, status: 'confirmed', createdAt: '', customerPhone: null,
  customerEmail: null, pickupTime: null, notes: null,
};
const movement = (kind: PaymentKind, amount: number) => ({ kind, amount, id: requestKey, createdAt: '' });

describe('Preventivi e pagamenti', () => {
  it.each(['', '2,5a', '2.525', '2.345,20', '1e3', '-20', -1, 0.001, Infinity, NaN, null, true])('rifiuta %s come prezzo', value => {
    expect(euros.safeParse(value).success).toBe(false);
  });
  it('non tratta un numero italiano come importo intero', () => {
    expect(euros.parse(' 0,07 ')).toBe(0.07);
    expect(euros.parse('123.40')).toBe(123.4);
  });
  it('decide l’ammissibilità dell’acconto al centesimo sulla somma delle righe', () => {
    const quote = { ...base, items: [{ ...line, quantity: 3, unitPrice: 0.1 }, { ...line, unitPrice: 2 }] };
    expect(quoteInput.parse({ ...quote, depositRequested: '2,30' }).depositRequested).toBe(2.30);
    expect(quoteInput.safeParse({ ...quote, depositRequested: 2.31 }).success).toBe(false);
    expect(quoteInput.safeParse({ ...quote, depositPaid: 2 }).success).toBe(false);
  });
  it('per modificare serve la revisione e per accettare serve una decisione esplicita', () => {
    expect(quoteInput.safeParse({ ...base, id: requestKey }).success).toBe(false);
    expect(quoteInput.safeParse({ ...base, revision: 1 }).success).toBe(false);
    expect(decision.safeParse({ requestKey, id: requestKey, revision: 1, accept: 'false' }).success).toBe(false);
    expect(decision.parse({ requestKey, id: requestKey, revision: 1, accept: false }).accept).toBe(false);
  });
  it('per il preventivo servono ritiro valido e importi completi', () => {
    expect(quoteInput.safeParse({ ...base, pickupDate: '2027-02-29' }).success).toBe(false);
    expect(quoteInput.safeParse({ ...base, pickupTime: '24:00' }).success).toBe(false);
    expect(quoteInput.safeParse({ ...base, items: [{ ...line, unitPrice: null }] }).success).toBe(false);
    expect(quoteInput.safeParse({ ...base, items: [{ ...line, quantity: 0.5 }] }).success).toBe(false);
    expect(quoteInput.safeParse({ ...base, items: [{ ...line, unitPrice: 0 }] }).success).toBe(false);
  });
  it('prenotazione diretta senza prezzo ammessa solo senza acconto', () => {
    const booking = { ...base, items: [line, { ...line, unitPrice: '' }] };
    expect(createCustomerOrderSchema.parse(booking).items[1].unitPrice).toBeNull();
    expect(createCustomerOrderSchema.safeParse({ ...booking, depositPaid: '1' }).success).toBe(false);
    expect(createCustomerOrderSchema.safeParse({ ...base, depositPaid: '120,01' }).success).toBe(false);
    expect(createCustomerOrderSchema.parse({ ...base, depositPaid: '40,00' }).depositPaid).toBe(40);
    expect(createCustomerOrderSchema.safeParse({ ...base, depositPaid: '40 euro' }).success).toBe(false);
  });
  it('per completare i prezzi servono le righe identificate con importi espliciti, anche se gratuiti', () => {
    const priced = { id: requestKey, description: 'Scritta', quantity: 1, unitPrice: '0,00' };
    const input = { orderId: requestKey, requestKey, items: [priced] };
    expect(pricesInput.parse(input).items[0].unitPrice).toBe(0);
    for (const invalid of [{ id: '' }, { quantity: 0 }, { unitPrice: '' }, { unitPrice: '1,001' }]) {
      expect(pricesInput.safeParse({ ...input, items: [{ ...priced, ...invalid }] }).success).toBe(false);
    }
  });
  it('il deposito iniziale si conta una volta e la vendita già emessa non chiude da sola il saldo', () => {
    expect(orderAccount(order, [], null, 'vendita')).toMatchObject({ paid: 40, due: 80, refundable: 0 });
    const movements = [movement('deposit', 10.02), movement('refund', 0.03), movement('balance', 70.01)];
    expect(orderAccount(order, movements, null, null)).toMatchObject({ paid: 120, due: 0, refundable: 0 });
  });
  it('non trasforma il prezzo assente in saldo né quello annullato in un credito', () => {
    expect(orderAccount({ ...order, totalAmount: null }, [], null, null).due).toBeNull();
    expect(orderAccount({ ...order, status: 'cancelled' }, [movement('refund', 12.30)], null, null))
      .toMatchObject({ paid: 27.70, due: 0, refundable: 27.70 });
    expect(orderAccount({ ...order, totalAmount: 35 }, [], null, null).refundable).toBe(5);
  });
  it('per ogni pagamento richiede importo positivo, stato visto e chiave', () => {
    const p = { kind: 'deposit', amount: 40, orderId: requestKey, requestKey, expectedPaid: 0 };
    expect(paymentInput.parse(p)).toEqual(p);
    for (const change of [{ kind: 'cash' }, { amount: 0 }, { expectedPaid: undefined }, { requestKey: '' }]) {
      expect(paymentInput.safeParse({ ...p, ...change }).success).toBe(false);
    }
  });
});
