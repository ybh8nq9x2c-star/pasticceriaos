// =============================================================================
// app/(main)/documents/importa/page.tsx — importa una fattura elettronica (XML o .p7m).
// =============================================================================

import type { Metadata } from 'next';
import Link from 'next/link';
import { listSuppliers } from '@/modules/catalog/service';
import { EInvoiceImport } from './EInvoiceImport';

export const metadata: Metadata = { title: 'Importa fattura elettronica' };

export default async function ImportEInvoicePage() {
  const suppliers = await listSuppliers();
  return (
    <div className="mx-auto max-w-3xl space-y-6 p-4 sm:p-6 lg:p-8">
      <header className="space-y-2">
        <Link href="/documents" className="inline-flex min-h-[44px] items-center text-sm text-ink-muted hover:text-ink">← Documenti</Link>
        <h1 className="text-2xl font-bold text-ink sm:text-3xl">Importa fattura elettronica</h1>
        <p className="text-sm text-ink-muted">
          Carica il file XML della fattura (anche firmato, <span className="font-mono">.xml.p7m</span>) scaricato dal cassetto fiscale o dal tuo
          intermediario. Righe, prezzi, aliquote e riepilogo IVA entrano come sono scritti nel file.
        </p>
      </header>
      <EInvoiceImport suppliers={suppliers.map((s) => ({ id: s.id, name: s.name }))} />
    </div>
  );
}
