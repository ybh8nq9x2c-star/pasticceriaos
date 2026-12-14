import 'server-only';
import { requireSession } from '@/modules/identity/service';
import { getPlanForDate, getDailyRuns } from '@/modules/production/service';
import { listOrderAccounts } from '@/modules/customers/quote-service';
import { getSalesRegime } from '@/modules/sales/analytics';
import { getQuickSoldToday } from '@/modules/sales/counter-service';
import { availabilityFromReads } from '@/modules/sales/counter-availability';
import { listOrgWorkDrafts } from '@/modules/work-drafts/service';
import { listReceipts } from '@/modules/goods-receipts/service';
import { myOpenWork } from '@/modules/whatsapp/work-service';
import { getFinishedGoodsTheoretical } from './service';
import { pendingSales, shiftLines } from './shift';

export async function readShift(day: string, home?: {
  plan: Awaited<ReturnType<typeof getPlanForDate>> | undefined;
  counter: Awaited<ReturnType<typeof getFinishedGoodsTheoretical>> | undefined;
  drafts: Awaited<ReturnType<typeof listOrgWorkDrafts>> | undefined;
  receiptCount: number | undefined;
}) {
  const session = await requireSession();
  const [plan, stock, accounts, sales, regime, drafts, receiving, work, runs] = await Promise.all([
    home ? home.plan : getPlanForDate(day).catch(() => undefined),
    home ? home.counter ?? null : getFinishedGoodsTheoretical(day).catch(() => null),
    listOrderAccounts(day).catch(() => null), getQuickSoldToday(day).catch(() => null),
    getSalesRegime().catch(() => null),
    home ? home.drafts : listOrgWorkDrafts().catch(() => undefined),
    home ? home.receiptCount : listReceipts({ status: ['draft', 'expected', 'partial'] }).then(r => r.length).catch(() => undefined),
    myOpenWork().catch(() => null), getDailyRuns(day).catch(() => []),
  ]);
  const availability = availabilityFromReads(stock, accounts?.map(a => a.order) ?? null, sales);
  const own = drafts?.filter(d => d.ownerId === session.userId).length;
  const pending = pendingSales(accounts ?? [], regime?.regime === 'manual');
  const tasks = [
    receiving === undefined ? 'Ricevimenti da verificare' : receiving ? `Ricevimenti aperti · ${receiving}` : '',
    drafts === undefined ? 'Bozze non disponibili' : drafts.length ? `Bozze · ${own} tue, ${drafts.length - (own ?? 0)} dei colleghi` : '',
    !work ? 'Proposte non disponibili' : work.active ? `In sospeso nelle tue chat · ${work.active}` : '',
    !regime ? 'Modalità di vendita da verificare' : pending.length ? `Vendite dei ritiri da verificare · ${pending.map(a => a.order.customerName).join(', ')}` : '',
  ].filter(Boolean);
  const confirmedZeros = runs.filter(r => r.declared === 0).map(r => r.recipeId);
  return { ...shiftLines(plan, stock, availability, accounts, confirmedZeros), confirmedZeros,
    active: work?.active ?? null, ready: work?.ready ?? null, checking: work?.checking ?? 0, original: work?.original ?? 0,
    questions: work?.questions.length ?? 0, salesKnown: !!regime && (regime.regime !== 'manual' || accounts !== null),
    tasks, pending, canWrite: session.role !== 'viewer' };
}
