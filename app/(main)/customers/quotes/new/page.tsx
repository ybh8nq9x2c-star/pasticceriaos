import type { Metadata } from 'next';
import { CustomerComposer } from '@/components/customers/CustomerComposer';

export const metadata: Metadata = { title: 'Nuovo preventivo' };

export default function NewQuotePage() {
  return <CustomerComposer quote={null} />;
}
