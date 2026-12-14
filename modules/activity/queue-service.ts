// =============================================================================
// modules/activity/queue-service.ts — lettura della coda «Da confermare» per
// causa (R5). Solo letture, dai servizi di dominio che già alimentano le pagine:
// nessuna query nuova, nessuna scrittura. Ogni fonte è indipendente: una che non
// risponde non ferma le altre e viene DICHIARATA (mai «nessuna eccezione» per
// una fonte non letta). La usano la pagina del sito e la lettura dell'agente
// (`queue.causes`): stessi gruppi, stesse parole.
// =============================================================================

import 'server-only';
import { sectionSource, settleSources, type SectionSource } from '@/lib/source-status';
import { listIngredients } from '@/modules/catalog/service';
import { listDocuments } from '@/modules/documents/service';
import { getLotCoverage } from '@/modules/inventory/service';
import { listPosEvents } from '@/modules/pos/service';
import { getCounterCloseSnapshot } from '@/modules/reporting/service';
import { listUnlinkedProducts } from '@/modules/sales/service';
import { decisionQueue, POS_EVENT_LIMIT, type CauseGroup } from './decision-queue';

export interface DecisionQueueRead {
  groups: CauseGroup[];
  /** Stato delle fonti: `partial`/`unavailable` elencano ciò che non si è letto. */
  source: SectionSource;
}

export async function readDecisionQueue(options: { site?: boolean } = {}): Promise<DecisionQueueRead> {
  const { values, reads } = await settleSources({
    unmapped: listUnlinkedProducts(),
    failedEvents: listPosEvents('failed', POS_EVENT_LIMIT),
    documents: listDocuments(),
    counter: getCounterCloseSnapshot(),
    coverage: getLotCoverage(),
    ingredients: listIngredients(),
  }, {
    unmapped: 'prodotti della cassa da collegare',
    failedEvents: 'scontrini non elaborati',
    documents: 'documenti',
    counter: 'registro del banco',
    coverage: 'lotti',
    ingredients: 'anagrafica ingredienti',
  });

  const names = new Map((values.ingredients ?? []).map((i) => [i.id, i.name]));
  const groups = decisionQueue({
    unmapped: (values.unmapped ?? []).filter((u) => u.source.startsWith('pos:')),
    failedEvents: values.failedEvents,
    documents: values.documents,
    // Sotto zero come nella pagina di chiusura: il saldo della proiezione o la rimanenza del giorno.
    counter: (values.counter ?? []).map((p) => ({ recipeId: p.sellableProductId, recipeName: p.productName, balance: Math.min(p.balance, p.remainingTheoretical) })),
    // Senza il nome dell'ingrediente la riga non si può dire: la fonte «anagrafica» risulta mancante.
    coverage: values.ingredients
      ? (values.coverage ?? []).flatMap((c) => {
          const name = names.get(c.ingredientProductId);
          return name ? [{ ingredientProductId: c.ingredientProductId, ingredientName: name, unit: c.unit, expiredQuantity: c.expiredQuantity, lotsExcessQuantity: c.lotsExcessQuantity }] : [];
        })
      : [],
  }, options);
  return { groups, source: sectionSource(Object.values(reads)) };
}
