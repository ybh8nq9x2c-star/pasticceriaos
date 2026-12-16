import type { Metadata } from 'next';
import { ReceiptsIndexView } from '@/components/receipts/ReceiptViews';

export const metadata: Metadata = { title: 'Storico consegne' };
export const dynamic = 'force-dynamic';

export default async function BakeryReceiptsPage(
  props: {
    searchParams: Promise<{ tab?: string; q?: string; supplier?: string }>;
  }
) {
  const searchParams = await props.searchParams;
  return <ReceiptsIndexView mode="bakery" searchParams={searchParams} />;
}
