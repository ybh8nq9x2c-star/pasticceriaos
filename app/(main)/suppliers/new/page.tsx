// =============================================================================
// app/(main)/suppliers/new/page.tsx
// Form creazione fornitore. Con `?pratica=<ricevimento>` (100) i dati del fornitore letti sul DDT della
// pratica arrivano già compilati dal server: nessun dato del fornitore passa dall'indirizzo.
// =============================================================================

import { NewSupplierForm, type PracticeContext } from '@/components/suppliers/NewSupplierForm';
import { loadPractice } from '@/modules/goods-receipts/practice-state';
import { usableSupplierName } from '@/modules/goods-receipts/supplier-names';

export const dynamic = 'force-dynamic';

async function practiceContext(receiptId: string | undefined): Promise<PracticeContext | null> {
  if (!receiptId || !/^[0-9a-f-]{36}$/u.test(receiptId)) return null;
  const practice = await loadPractice(receiptId).catch(() => null);
  if (!practice) return null;
  const read = practice.document?.supplierRead ?? null;
  return {
    receiptId,
    ddt: `DDT${practice.number ? ` ${practice.number}` : ''}`,
    defaults: {
      // Solo un nome vero: mai il contatore di pagina («1 di 1») di una pratica letta prima della correzione.
      name: usableSupplierName(read?.name) ?? '', email: read?.email ?? '', phone: read?.phone ?? '',
      notes: [read?.vat ? `P. IVA ${read.vat}` : null, `Aggiunto dalla pratica del DDT${practice.number ? ` ${practice.number}` : ''}.`].filter(Boolean).join(' · '),
    },
    missing: [!read?.email ? 'email' : null, !read?.phone ? 'telefono' : null].filter((x): x is string => x !== null),
  };
}

export default async function NewSupplierPage(props: { searchParams: Promise<{ pratica?: string }> }) {
  const { pratica } = await props.searchParams;
  return <NewSupplierForm practice={await practiceContext(pratica)} />;
}
