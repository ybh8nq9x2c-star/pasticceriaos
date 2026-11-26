import { listOwnCatalog } from '@/modules/marketplace/service';
import { CatalogManager } from '@/components/marketplace/CatalogManager';

export default async function SupplierCatalogPage() {
  const items = await listOwnCatalog();
  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-3xl mx-auto">
      <h1 className="text-2xl sm:text-3xl font-bold mb-1">Catalogo</h1>
      <p className="text-sm text-ink-muted mb-5 sm:mb-6">I tuoi articoli: quelli «Visibili ai clienti» sono ordinabili dai clienti collegati, quelli «Nascosti» no (lo storico resta).</p>
      <CatalogManager items={items} />
    </div>
  );
}
