import type { CustomerOrder } from './types';

export type PlanOutcome = 'covered' | 'updated' | 'partial' | 'manual';
export type PaymentKind = 'deposit' | 'balance' | 'refund';
export type QuoteState = { error?: string; message?: string };

export interface QuoteItem {
  recipeId: string | null;
  description: string;
  quantity: number;
  unitPrice: number;
  notes: string | null;
}

export interface CustomerQuote {
  id: string;
  number: number;
  revision: number;
  status: 'draft' | 'accepted' | 'declined';
  customerName: string;
  customerPhone: string | null;
  customerEmail: string | null;
  pickupDate: string;
  pickupTime: string | null;
  notes: string | null;
  items: QuoteItem[];
  totalAmount: number;
  depositRequested: number;
  hasPhoto: boolean;
  orderId: string | null;
  planId: string | null;
  planStatus: PlanOutcome | null;
  createdAt: string;
  updatedAt: string;
}

export interface CustomerPayment {
  id: string;
  kind: PaymentKind;
  amount: number;
  createdAt: string;
}

export interface OrderAccount {
  order: CustomerOrder;
  quote: CustomerQuote | null;
  payments: CustomerPayment[];
  /** Comprende l’eventuale acconto iniziale della prenotazione. */
  paid: number;
  /** Null se manca un prezzo. Zero per gli ordini annullati. */
  due: number | null;
  /** Totale ancora versato su un ordine annullato, o eccedenza storica. */
  refundable: number;
  saleId: string | null;
  reversedSaleIds: string[];
}
