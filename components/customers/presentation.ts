import { formatCurrency, formatDate } from '@/lib/utils';
import type { CustomerQuote, PaymentKind, PlanOutcome } from '@/modules/customers/quote-types';

export const euro = (value: number) => `${formatCurrency(value)} €`;
export const pickup = (date: string, time: string | null) =>
  `${formatDate(date)}${time ? ' alle ' + time.slice(0, 5) : ''}`;

export const quoteLabel: Record<CustomerQuote['status'], string> = {
  draft: 'Da confermare',
  accepted: 'Accettato',
  declined: 'Rifiutato',
};

export const paymentLabel: Record<PaymentKind, string> = {
  deposit: 'Acconto',
  balance: 'Saldo',
  refund: 'Rimborso',
};

export const planLabel: Record<PlanOutcome, string> = {
  updated: 'Piano aggiornato alla conferma.',
  covered: 'Alla conferma il piano copriva già il ritiro.',
  partial: 'Alla conferma il piano copriva solo una parte del ritiro. Controlla gli articoli.',
  manual: 'Il piano richiede una verifica in laboratorio.',
};

export const field = 'block min-h-11 w-full min-w-0 max-w-full rounded-lg border border-border bg-surface-2 px-3 py-2 text-base text-ink focus:outline-none focus:ring-2 focus:ring-focus-ring focus:border-focus';
export const label = 'block text-sm font-semibold text-ink mb-1';
export const button = 'min-h-11 !h-auto max-w-full !whitespace-normal py-2 text-center';
export const wrap = 'mx-auto w-full max-w-4xl space-y-5 p-4 sm:p-6 lg:p-8 [overflow-wrap:anywhere]';
