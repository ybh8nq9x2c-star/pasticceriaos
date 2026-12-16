import type { Metadata } from 'next';
import { Eye } from 'lucide-react';
import { Card } from '@/components/ui/Card';
import { PageHeader } from '@/components/ui/PageHeader';
import { documentsReturnHref } from '@/lib/documents-links';
import { MAX_EINVOICE_BYTES } from '@/modules/documents/einvoice';
import { requireSession } from '@/modules/identity/service';
import { EInvoiceImport } from './EInvoiceImport';

export const metadata: Metadata = { title: 'Importa fattura elettronica' };

export default async function ImportEInvoicePage({ searchParams }: {
  searchParams: Promise<{ ritorno?: string | string[] }>;
}) {
  const [session, query] = await Promise.all([requireSession(), searchParams]);
  const backHref = documentsReturnHref(query.ritorno);
  return (
    <div className="f0b-page mx-auto w-full max-w-5xl p-3 sm:p-5 lg:px-7 lg:py-5">
      <PageHeader title="Importa fattura elettronica" backHref={backHref} backLabel="Documenti" className="!mb-2" />
      {session.role === 'viewer' ? (
        <Card className="flex items-start gap-3 p-4 sm:p-5">
          <Eye size={20} aria-hidden="true" className="mt-1 shrink-0 text-ink-muted" />
          <div>
            <h2 className="font-bold">Sola lettura</h2>
            <p className="text-sm text-ink-muted">Puoi consultare i documenti. Per importare una fattura serve un collega con accesso in scrittura.</p>
          </div>
        </Card>
      ) : (
        <EInvoiceImport backHref={backHref} maxBytes={MAX_EINVOICE_BYTES} />
      )}
    </div>
  );
}
