import { listReceipts } from '@/modules/goods-receipts/service';
import { requireSession } from '@/modules/identity/service';
import { getExpiringBatches } from '@/modules/inventory/service';
import { romeToday } from '@/modules/inventory/answer';
import { getOpenOrders, getFinishedGoodsTheoretical } from '@/modules/reporting/service';
import { listOrgWorkDrafts } from '@/modules/work-drafts/service';
import { settleSources } from '@/lib/source-status';
import { todayFocus } from '@/lib/today-focus';
import { dayMoment, romeHourOf } from '@/lib/work-context';

export async function readTodayFocus() {
  const session = await requireSession();
  const now = new Date();
  const today = romeToday(now);
  const { reads, values } = await settleSources({
    orders: getOpenOrders(),
    lots: getExpiringBatches(3),
    counter: getFinishedGoodsTheoretical(today),
    receipts: listReceipts({ status: ['draft', 'expected', 'partial'] }),
    drafts: listOrgWorkDrafts(),
  }, {
    orders: 'ordini fornitore',
    lots: 'lotti',
    counter: 'registro del banco',
    receipts: 'ricevimenti',
    drafts: 'bozze',
  });
  const focus = todayFocus({
    ...values,
    reads,
    today,
    closingTime: dayMoment(romeHourOf(now)) === 'sera',
    userId: session.userId,
    canWrite: session.role !== 'viewer',
  });
  return { focus, orgName: session.organizationName, orgId: session.organizationId, userId: session.userId, counter: values.counter, counterRead: reads.counter };
}
