import type { Metadata } from 'next';
import { CustomerComposer } from '@/components/customers/CustomerComposer';

export const metadata: Metadata = { title: 'Nuovo ordine cliente' };

export default async function NewCustomerOrderPage({ searchParams }: { searchParams: Promise<{ ripeti?: string }> }) {
  const { ripeti } = await searchParams;
  return <CustomerComposer repeatId={ripeti} />;
}
