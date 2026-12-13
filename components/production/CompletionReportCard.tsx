// =============================================================================
// components/production/CompletionReportCard.tsx
// Esito DICHIARATO del completamento produzione (RPC 060 → 066).
// V5: in testa la RICEVUTA DI PASSAGGIO (chi ha confermato, cosa è stato
// scalato e messo a banco, residuo, prossima azione) e righe saltate.
// Il dettaglio dei lotti usa lo stesso resoconto nel pannello chiuso della pagina.
// Quantità degli ingredienti per intero (formatQuantityFull), come le riporta la
// RPC: 0,0004 kg senza lotto non si leggono «0 kg».
// =============================================================================

import Link from 'next/link';
import { preparationCostText } from '@/modules/production/completion-report';
import type { PlanCompletionReport } from '@/modules/production/types';
import { planOutcomePassage } from '@/lib/passage-receipt';
import { PassageReceipt } from '@/components/shared/PassageReceipt';
import { DetailDisclosure } from '@/components/ui/DetailDisclosure';
import { SourceStamp } from '@/components/ui/SourceStamp';
import { formatQuantityFull } from '@/lib/units';
import { sectionSource } from '@/lib/source-status';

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
  const cost = preparationCostText(report);
  const incomplete = report.output.filter((o) => !o.ingredientsComplete);

  const passage = planOutcomePassage(
    {
      planId: planId ?? '',
      completedAt,
      actor,
      consumedCount: report.consumed.length,
      selectedLot: report.consumed.some(c => c.lots.some(l => l.selected)),
      lotsUsed: report.consumed.reduce((s, c) => s + c.lots.length, 0),
      untrackedCount: report.consumed.filter((row) => row.untrackedQuantity > 0).length,
      expiredSkipped: report.consumed.reduce((s, c) => s + c.expiredLotsSkipped.length, 0),
      skipped: report.skipped.map((s) => ({ recipeName: s.recipeName, ingredientName: s.ingredientName })),
      output: report.output,
    },
    new Date(),
  );

  return (
    <div className="space-y-3">
      <PassageReceipt model={passage} />
      {planId && <Link className="link inline-flex min-h-11 items-center font-semibold" href={`/inventory/consumi?plan_id=${planId}`}>
        Ricette usate e consumi del piano
      </Link>}
      {cost && <p className="text-sm font-semibold">{cost}</p>}

      {report.skipped.length > 0 && (
        <div id="righe-saltate" className="scroll-mt-24 rounded-xl border border-warning-soft bg-warning-light p-4" role="alert">
          <p className="text-sm font-semibold text-warning-strong">
            Scarico ingredienti incompleto: {report.skipped.length}{' '}
            {report.skipped.length === 1 ? 'riga saltata' : 'righe saltate'}
          </p>
          <ul className="mt-2 space-y-1 break-words text-xs text-ink">
            {report.skipped.map((s, i) => (
              <li key={i}>
                <span className="font-medium">{s.recipeName}</span> · {s.ingredientName}{' '}
                {formatQuantityFull(s.quantity)} {s.recipeUnit} — {REASON_LABEL[s.reason]}
                {s.reason === 'unit_incompatible' ? ` (magazzino in ${s.stockUnit})` : ''}
                {s.recipeId && (
                  <>
                    {' '}
                    <Link href={`/recipes/${s.recipeId}/edit`} className="inline-flex min-h-[44px] items-center font-semibold text-primary link">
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
    </div>
  );
}

export function CompletionReportLots({ report, readAt }: { report: PlanCompletionReport; readAt: string }) {
  const withLots = report.consumed.filter((row) => row.lots.length > 0);
  const untracked = report.consumed.filter((row) => row.untrackedQuantity > 0);
  const expired = report.consumed.filter((row) => row.expiredLotsSkipped.length > 0);
  if (withLots.length === 0 && untracked.length === 0 && expired.length === 0) return null;

  return (
    <DetailDisclosure label="Lotti usati e scaduti">
      <p className="text-xs text-ink-muted">Lotti indicati in produzione e lotti assegnati in ordine di scadenza</p>
      <SourceStamp section="lotti-piano" source={sectionSource([{ label: 'resoconto del piano', ok: true, at: readAt }])} />
      <ul className="mt-2 space-y-1 break-words text-xs text-ink">
        {withLots.map((c, i) => (
          <li key={i}>
            <span className="font-medium">{c.ingredientName}</span>:{' '}
            {c.lots
              .map((l) => `${l.lotNumber ?? 'senza n.'}${l.selected ? ' · indicato' : ''} (scad. ${dateIt(l.expiryDate)}) ${formatQuantityFull(l.quantity)} ${l.unit}`)
              .join(' · ')}
          </li>
        ))}
        {untracked.map((c, i) => (
          <li key={`u${i}`} className="text-ink-muted">
            {c.ingredientName}: {formatQuantityFull(c.untrackedQuantity)} {c.unit} da stock senza lotto
          </li>
        ))}
        {expired.map((c, i) => (
          <li key={`e${i}`} className="text-warning-strong" data-testid="report-expired-lot">
            {c.ingredientName}: lotto scaduto non usato ·{' '}
            {c.expiredLotsSkipped
              .map((l) => `${l.lotNumber ?? 'senza n.'} (scad. ${dateIt(l.expiryDate)}, residuo ${formatQuantityFull(l.quantityRemaining)} ${l.unit})`)
              .join(' · ')}
          </li>
        ))}
      </ul>
    </DetailDisclosure>
  );
}
