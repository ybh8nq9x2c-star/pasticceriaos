import { listReceipts } from '@/modules/goods-receipts/service';
import { requireSession } from '@/modules/identity/service';
import { getExpiringBatches } from '@/modules/inventory/service';
import { romeToday } from '@/modules/inventory/answer';
import { getPlanForDate } from '@/modules/production/service';
import { getOpenOrders, getFinishedGoodsTheoretical, getIngredientRequirementsForDate } from '@/modules/reporting/service';
import { listOrgWorkDrafts } from '@/modules/work-drafts/service';
import { settleSources } from '@/lib/source-status';
import { todayFocus } from '@/lib/today-focus';
import { dayMoment, romeHourOf } from '@/lib/work-context';
import type { ChannelAccess } from '@/modules/whatsapp/access';
import { readChannel } from './read-channel';

/**
 * Le letture della home, tutte insieme e indipendenti (una fonte che non
 * risponde non ferma le altre). Il giorno di lavoro è quello di Roma: il fuso
 * del server non decide quale piano è «di oggi».
 */
export async function readTodayFocus(options: { channel?: boolean } = {}) {
  const session = await requireSession();
  const now = new Date();
  const today = romeToday(now);
  // Lo stato del canale parte insieme alle altre letture (solo sulla home) e non può farle fallire.
  const none: ChannelAccess = { kind: 'none' };
  const channelRead = options.channel ? readChannel(session.organizationId, session.role).catch(() => none) : Promise.resolve(none);
  const { reads, values } = await settleSources({
    orders: getOpenOrders(),
    lots: getExpiringBatches(3),
    counter: getFinishedGoodsTheoretical(today),
    receipts: listReceipts({ status: ['draft', 'expected', 'partial'] }),
    drafts: listOrgWorkDrafts(),
    plan: getPlanForDate(today),
    requirements: getIngredientRequirementsForDate(today),
  }, {
    orders: 'ordini fornitore',
    lots: 'lotti',
    counter: 'registro del banco',
    receipts: 'ricevimenti',
    drafts: 'bozze',
    plan: 'piano di oggi',
    requirements: 'fabbisogno del piano',
  });
  const canWrite = session.role !== 'viewer';
  const plan = values.plan;
  const focus = todayFocus({
    ...values,
    // Il fabbisogno si legge per giorno: conta solo quello del piano mostrato.
    requirements: plan ? values.requirements?.filter((r) => r.planId === plan.id) : [],
    reads,
    today,
    closingTime: dayMoment(romeHourOf(now)) === 'sera',
    userId: session.userId,
    canWrite,
  });
  return {
    focus, today, canWrite, drafts: values.drafts, receiptCount: values.receipts?.length,
    channel: await channelRead,
    orgName: session.organizationName, orgId: session.organizationId, userId: session.userId,
    // Il repository restituisce al massimo 200 ricevimenti. Al limite non si può
    // escludere una pratica aperta per lo stesso ordine: niente carico rapido.
    openReceipts: values.receipts && values.receipts.length < 200 ? Object.fromEntries(values.receipts.flatMap(r =>
      r.purchaseOrderId ? [[r.purchaseOrderId, r.id]] : [])) : null,
    counter: values.counter, counterRead: reads.counter,
    plan, planRead: reads.plan,
  };
}
