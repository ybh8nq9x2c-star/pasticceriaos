import type { Metadata } from 'next';
import { CustomerComposer } from '@/components/customers/CustomerComposer';

export const metadata: Metadata = { title: 'Nuovo ordine cliente' };

export default function NewCustomerOrderPage() {
  return <CustomerComposer />;
}
