// =============================================================================
// app/(main)/sales/[id]/page.tsx
// Dettaglio vendita: ogni riga mostra il PRODOTTO della cassa e la RICETTA da cui è
// stato scalato il banco. Rende OVVIO un mapping sbagliato (audit R4): se
// "Cornetto" risulta dedotto da "Tiramisù", l'operatore lo vede subito.
// =============================================================================

import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ArrowRight } from 'lucide-react';
import { getSale, getSaleLines, listLinkableRecipes } from '@/modules/sales/service';
import { formatCurrency } from '@/lib/utils';
import { salePassage } from '@/lib/passage-receipt';
import { PassageReceipt } from '@/components/shared/PassageReceipt';
import { LinkSaleLinesForm } from './LinkSaleLinesForm';
import type { SaleLineStatus } from '@/modules/sales/types';
import { Badge, type BadgeVariant } from '@/components/ui/Badge';

export const metadata: Metadata = { title: 'Dettaglio vendita' };

const LINE_CFG: Record<SaleLineStatus, { variant: BadgeVariant; label: string }> = {
  deducted: { variant: 'success', label: 'Prodotto scalato dal banco' },
  unlinked: { variant: 'danger', label: 'Da collegare' },
  no_bom: { variant: 'warning', label: 'Senza ricetta' },
  unit_mismatch: { variant: 'warning', label: 'Unità incompatibile' },
};

const dateFmt = new Intl.DateTimeFormat('it-IT', {
  day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
});

export default async function SaleDetailPage(props: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ registrata?: string }>;
}) {
  const params = await props.params;
  const { registrata } = await props.searchParams;
  const [sale, lines] = await Promise.all([getSale(params.id), getSaleLines(params.id)]);
  if (!sale) notFound();

  // V5 — ricevuta di passaggio: prodotti scalati, righe da collegare, chi ha
  // registrato. Sempre visibile se resta qualcosa da collegare; dopo la
  // registrazione (?registrata=1) anche quando è tutto scalato.
  const unlinked = lines.filter((l) => l.status !== 'deducted');
  const showPassage = registrata === '1' || unlinked.length > 0;
  const passage = showPassage
    ? salePassage(
        {
          saleId: sale.id,
          externalSaleId: sale.externalSaleId,
          createdAt: sale.createdAt ?? null,
          actor: sale.actor,
          counted: lines.filter((l) => l.absorbedByCount).map((l) => ({ productName: l.productName, quantity: l.quantity })),
          deducted: lines.filter((l) => l.status === 'deducted' && !l.absorbedByCount).map((l) => ({ productName: l.productName, quantity: l.quantity, recipeName: l.recipeName })),
          unlinked: unlinked.map((l) => ({ productName: l.productName, quantity: l.quantity })),
        },
        new Date(),
      )
    : null;
  const canLink = unlinked.length > 0 && sale.status !== 'reversed' && sale.status !== 'void';
  const recipes = canLink ? await listLinkableRecipes().catch(() => []) : [];

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-3xl mx-auto">
      <div className="mb-6">
        <Link href="/analytics?vista=conti#vendite" className="text-sm text-ink-muted hover:text-ink transition-colors">
          ← Vendite
        </Link>
        <h1 className="text-2xl font-bold text-ink mt-3">
          Scontrino <span className="font-mono">{sale.externalSaleId}</span>
        </h1>
        <p className="text-sm text-ink-muted mt-1">
          {dateFmt.format(new Date(sale.soldAt))} · {sale.source} · {sale.lineCount} {sale.lineCount === 1 ? 'riga' : 'righe'}
        </p>
        <p className="mt-2 font-semibold" data-testid="sale-detail-total">
          {sale.totalAmount == null ? 'Totale non disponibile' : `Totale scontrino ${formatCurrency(sale.totalAmount)} €`}
        </p>
      </div>

      {sale.pickup && (
        <div className="mb-4 space-y-1 rounded-xl border border-border p-4 [overflow-wrap:anywhere]" data-testid="sale-pickup">
          <h2 className="font-bold">Ritiro di {sale.pickup.customerName}</h2>
          <p>{sale.pickup.collected == null
            ? 'Nessun nuovo incasso con questa vendita.'
            : `Saldo registrato con la vendita · ${formatCurrency(sale.pickup.collected)} €`}</p>
          <div className="flex flex-wrap gap-x-5">
            <Link href={`/customers/${sale.pickup.orderId}`} className="link inline-flex min-h-11 items-center">Prenotazione e pagamenti</Link>
            <Link href="/banco#ritiri" className="link inline-flex min-h-11 items-center">Torna ai ritiri</Link>
          </div>
        </div>
      )}
      {passage && <PassageReceipt model={passage} className="mb-4" />}
      {canLink && (
        <div className="mb-4">
          <LinkSaleLinesForm
            saleId={sale.id}
            lines={unlinked.map((l) => ({ id: l.id, productName: l.productName, quantity: l.quantity }))}
            recipes={recipes}
          />
        </div>
      )}

      <p className="text-sm text-ink-muted mb-3">
        Ogni riga indica la <strong>ricetta</strong> collegata alla vendita. Se non è quella giusta,
        correggi il collegamento in <Link href="/sales/pos#mappatura" className="text-primary underline">Cassa → Collega i prodotti</Link>.
      </p>

      <div className="overflow-hidden rounded-xl border border-border">
        {/* Mobile: card per riga — prodotto, qtà, ricetta, stato */}
        <div className="md:hidden divide-y divide-divider bg-surface-2">
          {lines.map((l) => {
            const cfg = LINE_CFG[l.status] ?? LINE_CFG.unlinked;
            return (
              <div key={l.id} className="p-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-ink truncate">{l.productName}</p>
                    {l.productName !== l.externalProductRef && (
                      <p className="text-xs text-ink-muted font-mono truncate">{l.externalProductRef}</p>
                    )}
                  </div>
                  <span className="shrink-0 font-mono text-sm text-ink-muted">×{l.quantity}</span>
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <Badge variant={cfg.variant} size="sm">{l.absorbedByCount ? 'Già incluso nella conta' : cfg.label}</Badge>
                  {l.recipeName ? (
                    <Link href={`/recipes/${l.recipeId}`} className="inline-flex min-h-[44px] items-center text-sm font-semibold text-primary link">
                      da «{l.recipeName}» →
                    </Link>
                  ) : (
                    <Link
                      href={`/sales/pos?highlight=${encodeURIComponent(l.externalProductRef)}`}
                      className="inline-flex min-h-[44px] items-center text-sm font-semibold text-primary link"
                    >
                      Collega «{l.externalProductRef}» →
                    </Link>
                  )}
                </div>
                {l.exception && <p className="text-xs text-ink-muted mt-1.5">{l.exception}</p>}
              </div>
            );
          })}
        </div>

        {/* Desktop: tabella completa */}
        <div className="hidden md:block">
        <table className="w-full text-sm">
          <thead className="bg-surface-offset text-ink-muted">
            <tr>
              <th className="text-left font-medium px-4 py-2.5">Prodotto venduto</th>
              <th className="text-center font-medium px-4 py-2.5">Qtà</th>
              <th className="text-left font-medium px-4 py-2.5">Ricetta</th>
              <th className="text-left font-medium px-4 py-2.5">Stato</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-divider">
            {lines.map((l) => {
              const cfg = LINE_CFG[l.status] ?? LINE_CFG.unlinked;
              return (
                <tr key={l.id} className="bg-surface-2 align-top">
                  <td className="px-4 py-3">
                    <span className="text-ink">{l.productName}</span>
                    {l.productName !== l.externalProductRef && (
                      <span className="block text-xs text-ink-muted font-mono">{l.externalProductRef}</span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-center font-mono text-ink-muted">{l.quantity}</td>
                  <td className="px-4 py-3">
                    {l.recipeName ? (
                      <span className="inline-flex items-center gap-1.5 text-ink">
                        <ArrowRight className="size-3.5 text-ink-faint" aria-hidden="true" />
                        <Link href={`/recipes/${l.recipeId}`} className="font-medium text-primary link">
                          {l.recipeName}
                        </Link>
                      </span>
                    ) : (
                      <span className="inline-flex flex-wrap items-center gap-2">
                        <Badge variant="warning" size="sm">Prodotto non collegato</Badge>
                        <Link
                          href={`/sales/pos?highlight=${encodeURIComponent(l.externalProductRef)}`}
                          className="inline-flex min-h-[44px] items-center text-sm font-semibold text-primary link"
                        >
                          Collega «{l.externalProductRef}» →
                        </Link>
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    <Badge variant={cfg.variant} size="sm">{l.absorbedByCount ? 'Già incluso nella conta' : cfg.label}</Badge>
                    {l.exception && <p className="text-xs text-ink-muted mt-1">{l.exception}</p>}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        </div>
      </div>
    </div>
  );
}
