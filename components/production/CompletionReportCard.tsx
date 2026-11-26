// =============================================================================
// components/production/CompletionReportCard.tsx
// Esito DICHIARATO del completamento produzione (RPC 060 → 066).
// V5: in testa la RICEVUTA DI PASSAGGIO (chi ha confermato, cosa è stato
// scalato e messo a banco, residuo, prossima azione); poi righe saltate con
// «Correggi ricetta», lotti FEFO usati, quota senza lotto e lotti SCADUTI non
// usati (066). Server Component, solo lettura.
// =============================================================================

import Link from 'next/link';
import type { PlanCompletionReport } from '@/modules/production/types';
import { planOutcomePassage } from '@/lib/passage-receipt';
import { PassageReceipt } from '@/components/shared/PassageReceipt';

function fmt(n: number) {
  return n % 1 === 0 ? String(n) : n.toFixed(2);
}

const dateIt = (iso: string) => new Date(iso + 'T00:00:00').toLocaleDateString('it-IT');

const REASON_LABEL: Record<PlanCompletionReport['skipped'][number]['reason'], string> = {
  unit_incompatible: 'unità non convertibile',
  ingredient_other_org: 'ingrediente non di questa organizzazione',
};

export function CompletionReportCard({
  report,
  planId,
  completedAt = null,
  actor = null,
}: {
  report: PlanCompletionReport;
  planId?: string;
  completedAt?: string | null;
  /** «da te» / «da un altro utente…» dal registro; null = non registrato. */
  actor?: string | null;
}) {
  const incomplete = report.output.filter((o) => !o.ingredientsComplete);
  const withLots = report.consumed.filter((c) => c.lots.length > 0);
  const untracked = report.consumed.filter((c) => c.untrackedQuantity > 0);
  const expired = report.consumed.filter((c) => c.expiredLotsSkipped.length > 0);

  const passage = planOutcomePassage(
    {
      planId: planId ?? '',
      completedAt,
      actor,
      consumedCount: report.consumed.length,
      lotsUsed: withLots.reduce((s, c) => s + c.lots.length, 0),
      untrackedCount: untracked.length,
      expiredSkipped: expired.reduce((s, c) => s + c.expiredLotsSkipped.length, 0),
      skipped: report.skipped.map((s) => ({ recipeName: s.recipeName, ingredientName: s.ingredientName })),
      output: report.output,
    },
    new Date(),
  );

  return (
    <div className="space-y-3">
      <PassageReceipt model={passage} />

      {report.skipped.length > 0 && (
        <div id="righe-saltate" className="scroll-mt-24 rounded-2xl border border-warning-soft bg-warning-light p-4" role="alert">
          <p className="text-sm font-semibold text-warning-strong">
            Scarico ingredienti incompleto: {report.skipped.length}{' '}
            {report.skipped.length === 1 ? 'riga saltata' : 'righe saltate'}
          </p>
          <ul className="mt-2 space-y-1 text-xs text-ink">
            {report.skipped.map((s, i) => (
              <li key={i}>
                <span className="font-medium">{s.recipeName}</span> · {s.ingredientName}{' '}
                {fmt(s.quantity)} {s.recipeUnit} — {REASON_LABEL[s.reason]}
                {s.reason === 'unit_incompatible' ? ` (magazzino in ${s.stockUnit})` : ''}
                {s.recipeId && (
                  <>
                    {' '}
                    <Link href={`/recipes/${s.recipeId}/edit`} className="font-semibold text-primary hover:underline">
                      Correggi ricetta →
                    </Link>
                  </>
                )}
              </li>
            ))}
          </ul>
          {incomplete.length > 0 && (
            <p className="mt-2 text-xs text-ink-muted">
              Prodotti accreditati con consumo incompleto:{' '}
              {incomplete.map((o) => o.recipeName).join(', ')}. Correggi l&apos;unità nella ricetta e
              registra una rettifica di magazzino per l&apos;ingrediente non scaricato.
            </p>
          )}
        </div>
      )}

      {(withLots.length > 0 || untracked.length > 0 || expired.length > 0) && (
        <div className="rounded-2xl border border-border bg-surface p-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-ink-muted">Lotti usati, a partire da quelli che scadono prima</p>
          <ul className="mt-2 space-y-1 text-xs text-ink">
            {withLots.map((c, i) => (
              <li key={i}>
                <span className="font-medium">{c.ingredientName}</span>:{' '}
                {c.lots
                  .map((l) => `${l.lotNumber ?? 'senza n.'} (scad. ${dateIt(l.expiryDate)}) ${fmt(l.quantity)} ${l.unit}`)
                  .join(' · ')}
              </li>
            ))}
            {untracked.map((c, i) => (
              <li key={`u${i}`} className="text-ink-muted">
                {c.ingredientName}: {fmt(c.untrackedQuantity)} {c.unit} da stock senza lotto
              </li>
            ))}
            {expired.map((c, i) => (
              <li key={`e${i}`} className="text-warning-strong" data-testid="report-expired-lot">
                {c.ingredientName}: lotto scaduto non usato ·{' '}
                {c.expiredLotsSkipped
                  .map((l) => `${l.lotNumber ?? 'senza n.'} (scad. ${dateIt(l.expiryDate)}, residuo ${fmt(l.quantityRemaining)} ${l.unit})`)
                  .join(' · ')}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
