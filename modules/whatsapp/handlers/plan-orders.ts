// «Mancano ingredienti per il piano» → un tocco su «Ordina e invia». Dopo il salvataggio di un piano con mancanti la
// chat mostra SUBITO questa anteprima (un fornitore per riga): il secondo tocco crea le bozze dal fabbisogno del
// piano (ordering.createDraftOrdersFromShortage, una per fornitore) e le invia con il canale del fornitore
// (ordering.changeOrderStatus → sent). Gli ingredienti senza fornitore non si ordinano: si dicono.
import { z } from 'zod';
import { BusinessRuleError } from '@/lib/errors';
import { requireOrgId } from '@/modules/identity/service';
import * as ordering from '@/modules/ordering/service';
import { DISPATCH_COPY, type DispatchState } from '@/modules/ordering/status-display';
import * as reportingRepo from '@/modules/reporting/repository';
import { formatDate, formatQty } from '../language';
import { WRITERS, blocked, type WriteAction } from '../contract';

export const PLAN_ORDER = 'orders.from_plan';

interface Short { name: string; amount: number; unit: string; supplierId: string | null; supplierName: string | null }

async function shortages(planId: string): Promise<{ planDate: string | null; rows: Short[] }> {
  const orgId = await requireOrgId();
  const rows = await reportingRepo.listIngredientRequirements(orgId, planId);
  const short = rows.filter((r) => Math.round(r.estimatedShortage * 1000) / 1000 > 0)
    .map((r) => ({ name: r.ingredientName, amount: Math.round(r.estimatedShortage * 1000) / 1000, unit: r.unit, supplierId: r.supplierId, supplierName: r.supplierName }));
  return { planDate: rows[0]?.planDate ?? null, rows: short };
}

/** «Bianchi: burro 2 kg, panna 1 l» — un fornitore per riga, i senza fornitore in fondo. */
export function shortageLines(rows: Short[]): { bySupplier: string[]; orphans: string[] } {
  const groups = new Map<string, Short[]>();
  const orphans: string[] = [];
  for (const r of rows) {
    if (!r.supplierId) { orphans.push(r.name.toLowerCase()); continue; }
    groups.set(r.supplierName ?? 'Fornitore', [...(groups.get(r.supplierName ?? 'Fornitore') ?? []), r]);
  }
  return {
    bySupplier: [...groups.entries()].map(([name, list]) => `• ${name}: ${list.map((r) => `${r.name.toLowerCase()} ${formatQty(r.amount)} ${r.unit}`).join(', ')}`),
    orphans,
  };
}

export const orderFromPlan: WriteAction<{ planId: string }, { planId: string; suppliers: number }> = {
  id: PLAN_ORDER, kind: 'write', domain: 'ordini', roles: WRITERS,
  // Crea e invia ordini: una ripetizione dopo un'interruzione non deve rifarli. Il recupero verifica, non ripete.
  idempotent: false,
  effects: 'Ordina ciò che manca per un piano salvato: una bozza per fornitore con le quantità mancanti, inviata subito con il canale del fornitore. Gli ingredienti senza fornitore non si ordinano. Nessun effetto sul magazzino.',
  service: 'ordering.createDraftOrdersFromShortage + ordering.changeOrderStatus(sent)',
  schema: z.object({ planId: z.string().uuid() }).strict(),
  async preview({ planId }, ctx) {
    const { planDate, rows } = await shortages(planId);
    if (rows.length === 0) return { kind: 'done', message: 'Per questo piano non manca niente: nessun ordine da fare.' };
    const { bySupplier, orphans } = shortageLines(rows);
    const day = planDate ? formatDate(planDate, ctx.today).replace(/,.*$/u, '') : null;
    if (bySupplier.length === 0) {
      return blocked(`Mancano ${orphans.join(', ')}, ma nessuno ha un fornitore: aggiungilo all'ingrediente dal sito e riprova.`);
    }
    return {
      kind: 'ready',
      title: `Mancano ${rows.length} ingredient${rows.length === 1 ? 'e' : 'i'}${day ? ` per ${day}` : ''}`,
      confirmLabel: bySupplier.length === 1 ? 'Ordina e invia' : `Invia ${bySupplier.length} ordini`,
      lines: [
        ...bySupplier,
        ...(orphans.length > 0 ? [`Senza fornitore, non li ordino: ${orphans.join(', ')}.`] : []),
      ],
      resolved: { planId, suppliers: bySupplier.length },
      state: { rows: rows.map((r) => [r.name, r.amount, r.supplierId]) },
    };
  },
  async apply({ planId }) {
    const created = await ordering.createDraftOrdersFromShortage(planId);
    if (created.createdOrderIds.length === 0) throw new BusinessRuleError('Non ho creato nessun ordine: controlla il piano dal sito.');
    const lines: string[] = [];
    let byEmail = 0;
    for (const id of created.createdOrderIds) {
      const order = await ordering.changeOrderStatus(id, { status: 'sent' });
      const outcome = (order.dispatchOutcome ?? 'pending') as DispatchState;
      if (outcome === 'delivered') byEmail++;
      // L'esito registrato, mai una consegna presunta: senza email in anagrafica l'ordine lo manda la persona.
      lines.push(`• ${order.supplierName}: ${outcome === 'manual' ? 'senza email, mandalo tu (è in Ordini)' : DISPATCH_COPY[outcome].detail.toLowerCase()}`);
    }
    const n = created.createdOrderIds.length;
    return {
      lines: [
        `✅ ${n === 1 ? 'Ordine fatto' : `${n} ordini fatti`}${byEmail > 0 ? ` · ${byEmail} via email` : ''}:`,
        ...lines,
        ...(created.skippedIngredients.length > 0 ? [`Non ordinati (senza fornitore): ${created.skippedIngredients.join(', ').toLowerCase()}.`] : []),
      ],
    };
  },
};
