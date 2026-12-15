import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { ReceiptDetailView } from '@/components/receipts/ReceiptViews';

export const metadata: Metadata = { title: 'Ricevimento' };
export const dynamic = 'force-dynamic';

export default async function BakeryReceiptDetailPage(
  props: {
    params: Promise<{ id: string }>;
    searchParams: Promise<{ acquired?: string; read?: string; gia?: string; righe?: string; ddt?: string; da?: string }>;
  }
) {
  const searchParams = await props.searchParams;
  const params = await props.params;
  try {
    return (
      <ReceiptDetailView
        mode="bakery"
        id={params.id}
        fromDocument={searchParams.ddt}
        fromDocumentPage={searchParams.da === 'documenti'}
        acquired={searchParams.acquired === 'photo' || searchParams.acquired === 'pdf' ? searchParams.acquired : undefined}
        linesRead={searchParams.read ? Number(searchParams.read) || 0 : undefined}
        alreadyAcquired={searchParams.gia === 'same_file' || searchParams.gia === 'same_document' ? { reason: searchParams.gia, linesAdded: searchParams.righe === '1' } : undefined}
      />
    );
  } catch {
    notFound();
  }
}
