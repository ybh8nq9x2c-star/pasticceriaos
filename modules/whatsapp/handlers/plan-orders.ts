// «Mancano ingredienti per il piano» → un tocco su «Ordina e invia». Dopo il salvataggio di un piano (o della
// settimana tipo) con mancanti la chat mostra SUBITO questa anteprima, un fornitore per riga; anche «ordina quello che
// manca per la settimana» la apre. Il secondo tocco crea le bozze dal fabbisogno dei piani ancora da fare fra due date
// (ordering.createDraftOrdersFromPlans, una per fornitore, Σ fabbisogno − giacenza) e le invia con il canale del
// fornitore (ordering.changeOrderStatus → sent). Gli ingredienti senza fornitore non si ordinano: si dicono.
import { z } from 'zod';
import { BusinessRuleError } from '@/lib/errors';
import * as ordering from '@/modules/ordering/service';
import type { Incoming, PlanShortage } from '@/modules/ordering/plan-shortage';
import { DISPATCH_COPY, type DispatchState } from '@/modules/ordering/status-display';
import { amountText, formatDate } from '../language';
import { WRITERS, blocked, type WriteAction } from '../contract';

export const PLAN_ORDER = 'orders.from_plan';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/u);
type Range = { from: string; to: string };

/** Il payload dell'ordine dei mancanti di un giorno (dopo «Crea piano» / «Salva in bozza»). */
export const planOrderFor = (planDate: string): Range => ({ from: planDate, to: planDate });

/** I mancanti dei piani ancora da fare nell'intervallo, tolto ciò che è già in arrivo: decide anche se proporre l'ordine. */
export async function rangeShortage({ from, to }: Range): Promise<PlanShortage[]> {
  return (await ordering.planShortage(from, to)).short;
}

const comingLine = (coming: readonly Incoming[]) => (coming.length > 0
  ? [`Già in arrivo, non lo riordino: ${coming.map((c) => `${c.name.toLowerCase()} ${amountText(c.amount, c.unit)}`).join(', ')}.`] : []);

/** «Bianchi: burro 2 kg, panna 1 l» — un fornitore per riga, i senza fornitore a parte. */
export function shortageLines(rows: readonly PlanShortage[]): { bySupplier: string[]; orphans: string[] } {
  const groups = new Map<string, PlanShortage[]>();
  const orphans: string[] = [];
  for (const r of rows) {
    if (!r.supplierId) { orphans.push(r.ingredientName.toLowerCase()); continue; }
    const key = r.supplierName ?? 'Fornitore';
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  return {
    bySupplier: [...groups.entries()].map(([name, list]) => `• ${name}: ${list.map((r) => `${r.ingredientName.toLowerCase()} ${amountText(r.shortage, r.unit)}`).join(', ')}`),
    orphans,
  };
}

const short = (iso: string, today: string) => formatDate(iso, today).replace(/,.*$/u, '');
const span = ({ from, to }: Range, today: string) => (from === to ? short(from, today) : `i piani dal ${from.slice(8, 10)}/${from.slice(5, 7)} al ${to.slice(8, 10)}/${to.slice(5, 7)}`);

export const orderFromPlan: WriteAction<Range, Range & { suppliers: number }> = {
  id: PLAN_ORDER, kind: 'write', domain: 'ordini', roles: WRITERS,
  // Crea e invia ordini: una ripetizione dopo un'interruzione non deve rifarli. Il recupero verifica, non ripete.
  idempotent: false,
  effects: 'Ordina ciò che manca per i piani ancora da fare fra due date (un giorno o la settimana): una bozza per fornitore con le quantità mancanti (fabbisogno sommato meno giacenza), inviata subito con il canale del fornitore. Gli ingredienti senza fornitore non si ordinano. Nessun effetto sul magazzino.',
  service: 'ordering.createDraftOrdersFromPlans + ordering.changeOrderStatus(sent)',
  schema: z.object({ from: isoDate, to: isoDate }).strict().refine((r) => r.from <= r.to, 'Intervallo non valido'),
  async preview(range, ctx) {
    const { short: rows, coming } = await ordering.planShortage(range.from, range.to);
    if (rows.length === 0) {
      return { kind: 'done', message: [`Per ${span(range, ctx.today)} non c'è niente da ordinare.`, ...comingLine(coming)].join(' ') };
    }
    const { bySupplier, orphans } = shortageLines(rows);
    if (bySupplier.length === 0) {
      return blocked(`⚠️ Non posso ordinarli: ${orphans.join(', ')} non hanno un fornitore. Aggiungilo nella scheda dell'ingrediente sul sito, poi scrivimi «ordina i mancanti di ${span(range, ctx.today)}».`);
    }
    return {
      kind: 'ready',
      title: `${rows.length === 1 ? 'Manca 1 ingrediente' : `Mancano ${rows.length} ingredienti`} per ${span(range, ctx.today)}`,
      confirmLabel: bySupplier.length === 1 ? 'Ordina e invia' : `Invia ${bySupplier.length} ordini`,
      lines: [
        ...bySupplier,
        ...(orphans.length > 0 ? [`Senza fornitore, non li ordino: ${orphans.join(', ')}.`] : []),
        ...comingLine(coming),
      ],
      resolved: { ...range, suppliers: bySupplier.length },
      state: { rows: rows.map((r) => [r.ingredientProductId, r.shortage, r.supplierId]) },
    };
  },
  async apply({ from, to }) {
    const created = await ordering.createDraftOrdersFromPlans(from, to);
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
