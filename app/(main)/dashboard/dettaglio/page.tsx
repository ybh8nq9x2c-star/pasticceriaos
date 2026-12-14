// =============================================================================
// app/(main)/dashboard/page.tsx
// OGGI — V7: «cosa faccio adesso?» per PERSONA e MOMENTO (tavole Oggi
// telefono/desktop, firm-off S3).
//   * contesto Laboratorio / Banco / Titolare = preferenza di vista iniziale
//     ricordata su questo dispositivo (lib/work-context), NON un permesso;
//   * momento mattino / servizio / sera (ora di Roma);
//   * in testa: «Da riprendere» (proprietario, riga aperta, bozze del
//     dispositivo) e «prossima cosa»; poi le sezioni del contesto;
//   * ogni sezione con dati dice fonte e orario, e «Fonte non disponibile» con
//     l'orario del tentativo quando la lettura fallisce (nota vincolante 2):
//     mai un vuoto che sembra vero.
// Le sezioni sono le stesse per tutti; cambia l'ordine e cosa è aperto.
// =============================================================================

import type { Metadata } from 'next';
import Link from 'next/link';
import { producedHref } from '@/lib/production-links';
import type { LucideIcon } from 'lucide-react';
import {
  Package, Ban, AlertTriangle, Hourglass, Mail, ReceiptText, TrendingDown,
  ShoppingCart, Cake, Recycle, Calculator, ChevronDown, ChefHat, CheckCircle2,
} from 'lucide-react';
import { StockSearchForm } from '@/components/inventory/StockSearchForm';
import { getMobilePriorityTasks, type PriorityTaskKind } from '@/lib/priority-tasks';
import { RecordWasteButton } from '@/components/inventory/RecordWasteButton';
import { MobileTaskCard, type TaskTone } from '@/components/mobile/MobileTaskCard';
import { MobileSectionHeader } from '@/components/mobile/MobileSectionHeader';
import { FACT_LABELS } from '@/lib/fact-state';
import { coverageSummary } from '@/modules/reporting/requirement-state';
import {
  getDashboardSummary,
  getOpenOrders,
  getIngredientRequirementsForDate,
  getRecipeCosts,
  getIngredientPurchaseStats,
  getTodayFinishedGoodsTheoreticalSummary,
  getActivationSnapshot,
} from '@/modules/reporting/service';
import { getPosConfig, getPosHealth } from '@/modules/pos/service';
import { listDeliveredNotReceived } from '@/modules/marketplace/service';
import { listActivity, getLastNightlyCheck } from '@/modules/activity/service';
import { buildCloseDaySteps } from '@/lib/close-day';
import { buildResumeItems, buildWorkDraftItems } from '@/lib/resume-queue';
import { listOrgWorkDrafts } from '@/modules/work-drafts/service';
import { buildActivationTracks } from '@/lib/activation';
import { partitionByExpiry, expiryPhrase } from '@/lib/expiry';
import { CloseDayCard } from '@/components/dashboard/CloseDayCard';
import { ActivationChecklist } from '@/components/dashboard/ActivationChecklist';
import { ContextSwitcher } from '@/components/today/ContextSwitcher';
import { ResumeQueue } from '@/components/today/ResumeQueue';
import { getCounterPrices } from '@/modules/sales/counter-service';
import { getSalesRegime } from '@/modules/sales/analytics';
import { QuickSale } from '@/components/banco/QuickSale';
import { SourceStamp } from '@/components/ui/SourceStamp';
import type { DashboardSummary } from '@/modules/reporting/types';
import { getLowStockAlerts, getExpiringBatches } from '@/modules/inventory/service';
import { listReceipts } from '@/modules/goods-receipts/service';
import { listDocuments } from '@/modules/documents/service';
import { listCustomerOrders } from '@/modules/customers/service';
import { listPlans } from '@/modules/production/service';
import { isPendingConfirmation } from '@/modules/production/status';
import { requireSession } from '@/modules/identity/service';
import { getWorkContext } from '@/modules/identity/work-context';
import { formatCurrency, todayISODate, cn } from '@/lib/utils';
import { orderStatusBadge } from '@/modules/ordering/status-display';
import type { DispatchOutcome } from '@/modules/ordering/types';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { sectionSource, settleSources, romeTime, type SourceRead } from '@/lib/source-status';
import { DAY_MOMENT_LABEL, WORK_CONTEXT_COPY, dayMoment, romeHourOf, type WorkContext } from '@/lib/work-context';
import { buildAgenda, dispatchAttention, NEXT_THING_SOURCES, nextThing, tomorrowPickupSuggestion, type AgendaTone, type TodayFacts } from '@/lib/today-plan';
import { savedLabel } from '@/lib/resume-queue';

export const metadata: Metadata = { title: 'Oggi' };

function todayLabel() {
  return new Date().toLocaleDateString('it-IT', {
    weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Europe/Rome',
  });
}

function KpiCard({ label, value, sub, href, accentClass }: {
  label: string; value: string | number; sub?: string; href?: string; accentClass?: string;
}) {
  const inner = (
    <div className="relative rounded-xl border border-border bg-surface-2 px-5 py-4 overflow-hidden transition-all hover:border-[color:var(--color-primary-soft)]">
      {accentClass && <span className={`absolute top-0 left-0 h-full w-1 rounded-l-2xl ${accentClass}`} />}
      <p className="text-xs font-semibold text-ink-muted">{label}</p>
      <p className="text-3xl font-bold text-ink mt-1 leading-none tnum">{value}</p>
      {sub && <p className="text-xs text-ink-muted mt-1.5">{sub}</p>}
    </div>
  );
  return href ? <Link href={href} className="block">{inner}</Link> : inner;
}

interface AttentionItem {
  icon: LucideIcon;
  text: string;
  detail: string;
  href: string;
  severity: 'red' | 'amber';
}

interface SuggestedAction {
  icon: LucideIcon;
  text: string;
  cta: string;
  href: string;
}

const AGENDA_TONE: Record<AgendaTone, string> = {
  expected: 'text-info-strong',
  ok: 'text-success-strong',
  danger: 'text-danger',
  warning: 'text-warning-strong',
  muted: 'text-ink-muted',
};

function SectionTitle({ children, id }: { children: React.ReactNode; id?: string }) {
  return (
    <h2 id={id} className="font-semibold text-sm text-ink-muted mb-3">
      {children}
    </h2>
  );
}

export default async function TodayPage() {
  const session = await requireSession();
  const { context } = await getWorkContext(session);
  const today = todayISODate();
  const nowDate = new Date();
  const now = nowDate.getTime();
  const romeHour = romeHourOf(nowDate);
  const moment = dayMoment(romeHour);

  // Ogni lettura con il suo nome umano: la sezione che la usa dice se è
  // disponibile e a che ora è stata letta (nota vincolante 2).
  const { values: v, reads } = await settleSources(
    {
      summary: getDashboardSummary(),
      openOrders: getOpenOrders(),
      stockAlerts: getLowStockAlerts(),
      recipeCosts: getRecipeCosts(),
      expiring: getExpiringBatches(3),
      documents: listDocuments(),
      customerOrders: listCustomerOrders(),
      topSpend: getIngredientPurchaseStats(3),
      receipts: listReceipts({ status: ['draft', 'expected', 'partial'] }),
      plans: listPlans(),
      finishedGoods: getTodayFinishedGoodsTheoreticalSummary(),
      posHealth: getPosHealth('mipos'),
      activation: getActivationSnapshot(),
      posConfig: getPosConfig('mipos'),
      delivered: listDeliveredNotReceived(),
      activity: listActivity(6),
      nightly: getLastNightlyCheck(),
      drafts: listOrgWorkDrafts(),
    },
    {
      summary: 'riepilogo del giorno',
      openOrders: 'ordini fornitore',
      stockAlerts: 'scorte',
      recipeCosts: 'costi delle ricette',
      expiring: 'lotti',
      documents: 'documenti',
      customerOrders: 'ritiri prenotati',
      topSpend: 'spesa per ingrediente',
      receipts: 'ricevimenti',
      plans: 'piani di produzione',
      finishedGoods: 'banco di oggi',
      posHealth: 'cassa',
      activation: 'attivazione',
      posConfig: 'cassa',
      delivered: 'consegne dei fornitori collegati',
      activity: 'attività',
      nightly: 'controllo notturno',
      drafts: 'bozze di piano e import',
    },
  );
  const src = (...keys: (keyof typeof reads)[]) => sectionSource(keys.map((k) => reads[k] as SourceRead));
  const emptySummary: DashboardSummary = {
    lowStockCount: 0, outOfStockCount: 0, openOrdersCount: 0, openOrdersTotalValue: null,
    activePlansCount: 0, todayPlan: null, monthSpend: 0, monthOrdersReceived: 0,
  };
  const summary = v.summary ?? emptySummary;
  const openOrders = v.openOrders ?? [];
  const stockAlerts = v.stockAlerts ?? [];
  const recipeCosts = v.recipeCosts ?? [];
  const expiring = v.expiring ?? [];
  const documents = v.documents ?? [];
  const customerOrders = v.customerOrders ?? [];
  const topSpend = v.topSpend ?? [];
  const openReceiptsRaw = v.receipts ?? [];
  const allPlans = v.plans ?? [];
  const finishedGoods = v.finishedGoods ?? [];
  const posHealth = v.posHealth ?? null;
  const activation = v.activation ?? null;
  const posConfig = v.posConfig ?? null;
  const deliveredNotReceived = v.delivered ?? [];
  const activity = v.activity ?? [];
  const nightly = v.nightly ?? null;

  const pendingPlans = allPlans.filter((p) => isPendingConfirmation(p.planDate, p.status));

  // ── CHIUDI LA GIORNATA (P0-A): il rito serale in un posto solo ─────────────
  const openPlansForClose = allPlans
    .filter((p) => p.status !== 'completed' && p.status !== 'cancelled' && p.planDate <= today)
    .map((p) => ({ id: p.id, planDate: p.planDate }));
  const leftovers = finishedGoods.filter((g) => g.remainingTheoretical > 0);
  const salesRegime = context === 'banco' ? await getSalesRegime().catch(() => null) : null;
  const prices = salesRegime?.regime === 'manual' && reads.finishedGoods.ok
    ? await getCounterPrices(leftovers.map(g => g.sellableProductId)).catch(() => null) : null;
  const closeDaySteps = buildCloseDaySteps({
    pendingPlans: openPlansForClose,
    leftoverProducts: leftovers.map((g) => ({ name: g.productName, remaining: g.remainingTheoretical })),
    openReceipts: openReceiptsRaw.filter((r) => r.linesCount > 0).map((r) => ({ id: r.id, supplierName: r.supplierName })),
    deliveredMarketplaceOrders: deliveredNotReceived.map((o) => ({ id: o.orderId, supplierName: o.supplierName })),
    posFailed: posHealth?.failedCount ?? 0,
    posUnmapped: posHealth?.unmappedCount ?? 0,
    hour: romeHour,
    today,
  });

  const activationView = activation
    ? buildActivationTracks({
        ...activation,
        posReady: posHealth?.readyForLive ?? false,
        posConfigured: posConfig !== null,
        // P8 round 2: con la cassa o la sua configurazione non lette il passo è «non verificabile»
        posKnown: reads.posHealth.ok && reads.posConfig.ok,
      })
    : null;

  let todayRequirements: Awaited<ReturnType<typeof getIngredientRequirementsForDate>> = [];
  let requirementsOk = true;
  if (summary.todayPlan) {
    try {
      todayRequirements = await getIngredientRequirementsForDate(today);
    } catch {
      requirementsOk = false;
    }
  }
  // P8 (Chiusura P0): il fabbisogno è una fonte come le altre, con il suo orario di lettura.
  const requirementsRead: SourceRead = { label: 'fabbisogno del piano', ok: requirementsOk, at: new Date().toISOString() };
  const todayShortages = todayRequirements.filter((r) => r.estimatedShortage > 0);
  // 087 (D7): righe ricetta con unità non convertibile, escluse dal calcolo → non si può dire «coperto».
  const todayUnitToFix = coverageSummary(todayRequirements).unitToFix;

  const draftOrders = openOrders.filter((o) => o.status === 'draft');
  const undeliveredOrders = openOrders.filter((o) => o.status === 'sent' && o.dispatchOutcome !== 'delivered');
  const awaitingOrders = openOrders.filter(
    (o) => (o.status === 'sent' && o.dispatchOutcome === 'delivered') || o.status === 'confirmed',
  );
  const partialOrders = openOrders.filter((o) => o.status === 'partial');
  const deliveryPending = [...awaitingOrders, ...partialOrders];
  const deliveryValue =
    deliveryPending.length > 0 && deliveryPending.every((o) => o.totalAmount !== null)
      ? deliveryPending.reduce((s, o) => s + (o.totalAmount ?? 0), 0)
      : null;

  const priorityTasks = getMobilePriorityTasks({
    alerts: stockAlerts.map((a) => ({
      ingredientProductId: a.ingredientProductId,
      suggestedQty: Math.max(0, Math.round((a.minThreshold * 2 - a.currentQuantity) * 1000) / 1000),
    })),
    awaitingOrders: deliveryPending.map((o) => ({ id: o.orderId, supplierName: o.supplierName })),
    todayPlan: summary.todayPlan,
    todayPlanKnown: reads.summary.ok,
  });
  const TASK_UI: Record<PriorityTaskKind, { icon: LucideIcon; tone: TaskTone }> = {
    order_missing: { icon: ShoppingCart, tone: 'danger' },
    receive_order: { icon: Package,      tone: 'primary' },
    complete_plan: { icon: Calculator,   tone: 'warning' },
    create_plan:   { icon: ChefHat,      tone: 'primary' },
  };

  // ── Richiede attenzione (segnali) ──────────────────────────────────────────
  const staleOrders = awaitingOrders.filter(
    (o) => o.status === 'sent' && o.sentAt && now - new Date(o.sentAt).getTime() > 24 * 3600_000,
  );
  const docsToVerify = documents.filter((d) => d.documentStatus === 'received');
  const docsWithAnomalies = documents.filter((d) => d.documentStatus === 'anomaly');
  const lowMarginRecipes = recipeCosts.filter((r) => r.isActive && r.marginPct !== null && r.marginPct < 30);
  const negativeMarginRecipes = lowMarginRecipes.filter((r) => (r.marginPct ?? 0) < 0);

  // V7 — «Da riprendere» con proprietario (le mie prima).
  // ADR 011: ricevimenti e bozze server di piano/import di tutta l'org, le mie prima.
  const resumeItems = [
    ...buildResumeItems(openReceiptsRaw, nowDate, '/receipts', session.userId),
    ...buildWorkDraftItems(v.drafts ?? [], nowDate, session.userId),
  ].sort((a, b) => (a.owner === 'me' ? 0 : 1) - (b.owner === 'me' ? 0 : 1) || b.savedAt.localeCompare(a.savedAt));

  const attention: AttentionItem[] = [];
  const OPEN_RECEIPT_HOURS = 2;
  const openReceipts = openReceiptsRaw.filter(
    (r) => r.linesCount > 0 && now - new Date(r.createdAt).getTime() > OPEN_RECEIPT_HOURS * 3600_000,
  );
  if (openReceipts.length > 0) {
    attention.push({
      icon: Package, severity: 'red',
      text: `${openReceipts.length} riceviment${openReceipts.length === 1 ? 'o' : 'i'} non contabilizzat${openReceipts.length === 1 ? 'o' : 'i'}: il magazzino non è ancora aggiornato`,
      detail: openReceipts.map((r) => r.supplierName).filter(Boolean).slice(0, 3).join(', ') || 'conferma per aggiornare le giacenze',
      href: '/receipts?tab=open',
    });
  }
  if (deliveredNotReceived.length > 0) {
    const n = deliveredNotReceived.length;
    attention.push({
      icon: Package, severity: 'red',
      text: `${n} consegn${n === 1 ? 'a' : 'e'} da fornitore connesso non registrat${n === 1 ? 'a' : 'e'} a magazzino`,
      detail: deliveredNotReceived.map((o) => o.supplierName).slice(0, 3).join(', '),
      href: n === 1 ? `/marketplace/orders/${deliveredNotReceived[0].orderId}` : '/marketplace/orders',
    });
  }
  if (pendingPlans.length > 0) {
    attention.push({
      icon: Calculator, severity: 'amber',
      text: `${pendingPlans.length} pian${pendingPlans.length === 1 ? 'o' : 'i'} di produzione da confermare`,
      detail: 'produzione di giorni passati non ancora chiusa: confermala per aggiornare il magazzino',
      href: pendingPlans.length === 1 ? `/production/${pendingPlans[0].id}` : '/production',
    });
  }
  if (negativeMarginRecipes.length > 0) {
    attention.push({
      icon: Ban, severity: 'red',
      text: `Stai producendo in perdita: ${negativeMarginRecipes.map((r) => r.name).join(', ')}`,
      detail: 'food cost sopra il prezzo di vendita',
      href: '/analytics',
    });
  }
  if (docsWithAnomalies.length > 0) {
    attention.push({
      icon: AlertTriangle, severity: 'red',
      text: `${docsWithAnomalies.length} ${docsWithAnomalies.length === 1 ? 'documento con anomalie' : 'documenti con anomalie'} di prezzo/quantità`,
      detail: docsWithAnomalies.map((d) => d.supplierName).filter(Boolean).slice(0, 3).join(', '),
      href: '/documents?stato=anomaly',
    });
  }
  const { expired: expiredBatches, upcoming: upcomingBatches } = partitionByExpiry(expiring);
  if (expiredBatches.length > 0) {
    attention.push({
      icon: Ban, severity: 'red',
      text: `Scaduto · verifica: ${expiredBatches.length} ${expiredBatches.length === 1 ? 'lotto' : 'lotti'} ancora in magazzino`,
      detail: expiredBatches.slice(0, 3).map((b) => b.ingredientName).join(', '),
      href: '/inventory/batches#scaduti',
    });
  }
  if (upcomingBatches.length > 0) {
    attention.push({
      icon: Hourglass, severity: 'red',
      text: `${upcomingBatches.length} ${upcomingBatches.length === 1 ? 'lotto scade' : 'lotti scadono'} entro 3 giorni`,
      detail: upcomingBatches.slice(0, 3).map((b) => b.ingredientName).join(', '),
      href: '/inventory/batches',
    });
  }
  // P2 round 2: un avviso per esito d'invio, con le parole di DISPATCH_COPY.
  for (const d of dispatchAttention(undeliveredOrders)) {
    attention.push({ icon: Mail, severity: d.severity, text: d.text, detail: d.detail, href: d.href });
  }
  if (staleOrders.length > 0) {
    attention.push({
      icon: Mail, severity: 'amber',
      text: `${staleOrders.length} ${staleOrders.length === 1 ? 'ordine inviato' : 'ordini inviati'} senza conferma da oltre 24h`,
      detail: staleOrders.map((o) => o.supplierName).slice(0, 3).join(', '),
      href: '/orders',
    });
  }
  if (docsToVerify.length > 0) {
    attention.push({
      icon: ReceiptText, severity: 'amber',
      text: `${docsToVerify.length} ${docsToVerify.length === 1 ? 'documento da verificare' : 'documenti da verificare'}`,
      detail: 'controlla quantità e prezzi rispetto all’ordine',
      href: '/documents?stato=received',
    });
  }
  if (lowMarginRecipes.length > negativeMarginRecipes.length) {
    const risky = lowMarginRecipes.filter((r) => (r.marginPct ?? 0) >= 0);
    attention.push({
      icon: TrendingDown, severity: 'amber',
      text: `${risky.length} ${risky.length === 1 ? 'ricetta' : 'ricette'} con margine stimato sugli ingredienti sotto il 30%`,
      detail: risky.slice(0, 3).map((r) => `${r.name} (${r.marginPct}%)`).join(', '),
      href: '/analytics',
    });
  }
  const attentionSource = src('receipts', 'delivered', 'plans', 'recipeCosts', 'documents', 'expiring', 'openOrders');

  // ── Azioni suggerite ───────────────────────────────────────────────────────
  const suggested: SuggestedAction[] = [];
  if (summary.todayPlan && todayShortages.length > 0) {
    suggested.push({
      icon: ShoppingCart,
      text: `Mancano ${todayShortages.length} ingredienti per il piano di oggi (${todayShortages.slice(0, 3).map((s) => s.ingredientName).join(', ')})`,
      cta: 'Genera bozze ordine',
      href: `/production/${summary.todayPlan.id}`,
    });
  }
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  const tomorrowIso = `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, '0')}-${String(tomorrow.getDate()).padStart(2, '0')}`;
  const ordersTomorrow = customerOrders.filter((o) => o.pickupDate === tomorrowIso);
  // P8 round 3: «Pianifica» solo se l'assenza del piano è un fatto letto, non un ripiego.
  const pickupHint = tomorrowPickupSuggestion({ ordersTomorrow: ordersTomorrow.length, todayPlan: summary.todayPlan, todayPlanKnown: reads.summary.ok });
  if (pickupHint === 'plan') {
    suggested.push({
      icon: Cake,
      text: `Hai ${ordersTomorrow.reduce((s, o) => s + o.piecesCount, 0)} pezzi da consegnare domani (${ordersTomorrow.length} ordini clienti)`,
      cta: 'Pianifica la produzione',
      href: '/production/new',
    });
  } else if (pickupHint === 'check') {
    suggested.push({
      icon: Cake,
      text: `${ordersTomorrow.length} ordini clienti con ritiro domani: verifica che il piano li copra`,
      cta: 'Vedi ordini',
      href: '/customers',
    });
  }
  for (const b of upcomingBatches.slice(0, 2)) {
    if (b.suggestedRecipes.length > 0) {
      suggested.push({
        icon: Recycle,
        text: `${b.quantityRemaining} ${b.unit} di ${b.ingredientName} — ${expiryPhrase(b.daysToExpiry)}: usali in ${b.suggestedRecipes.slice(0, 2).join(', ')}`,
        cta: 'Vedi lotti',
        href: '/inventory/batches',
      });
    }
  }
  if (!summary.todayPlan && reads.summary.ok) {
    suggested.push({ icon: Calculator, text: 'Nessun piano di produzione per oggi', cta: 'Crea il piano', href: '/production/new' });
  }

  const totalAlerts = summary.lowStockCount + summary.outOfStockCount;
  const ordersToday = customerOrders.filter((o) => o.pickupDate === today);
  const pricedRecipes = recipeCosts.filter((r) => r.isActive && r.costPerPortion !== null);
  const avgFoodCostPct = (() => {
    // 105: stesso ricavo e stesso costo del margine (prezzo senza IVA in ordinario, IVA pagata in forfettario).
    const withMargin = pricedRecipes.filter((r) => r.marginPct !== null && r.revenuePerPortion !== null && r.revenuePerPortion > 0);
    if (withMargin.length === 0) return null;
    const avg = withMargin.reduce((s, r) => s + ((r.marginCostPerPortion ?? 0) / (r.revenuePerPortion ?? 1)) * 100, 0) / withMargin.length;
    return Math.round(avg);
  })();

  // ── V7: prossima cosa e agenda dal medesimo insieme di fatti ───────────────
  const facts: TodayFacts = {
    today,
    awaitingOrders: awaitingOrders.map((o) => ({ id: o.orderId, supplierName: o.supplierName, expectedDate: o.expectedDate, lines: o.lineItemsCount, status: o.status })),
    partialOrders: partialOrders.map((o) => ({ id: o.orderId, supplierName: o.supplierName, lines: o.lineItemsCount })),
    undeliveredOrders: undeliveredOrders.map((o) => ({ id: o.orderId, supplierName: o.supplierName, outcome: o.dispatchOutcome ?? null })),
    pickups: customerOrders.map((o) => ({ id: o.id, customerName: o.customerName, pickupDate: o.pickupDate, pickupTime: o.pickupTime, pieces: o.piecesCount, status: o.status })),
    todayPlan: summary.todayPlan ? { id: summary.todayPlan.id, status: summary.todayPlan.status, items: summary.todayPlan.itemsCount } : null,
    todayPlanKnown: reads.summary.ok,
    pendingPlans: pendingPlans.map((p) => ({ id: p.id, planDate: p.planDate })),
    leftoverProducts: leftovers.length,
    docsWithAnomalies: docsWithAnomalies.length,
    expiredLots: expiredBatches.length,
  };
  const next = nextThing(context, moment, facts);
  const agenda = buildAgenda(facts, moment);
  const completedToday = allPlans.filter((p) => p.status === 'completed' && p.planDate === today);

  // ── Blocchi riutilizzati nei tre contesti ──────────────────────────────────
  const kpiGrid = (
    <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
      <KpiCard
        label="Spesa mese corrente"
        value={summary.monthSpend > 0 ? `€${formatCurrency(summary.monthSpend)}` : '—'}
        sub={!reads.summary.ok ? 'dato non disponibile' : summary.monthOrdersReceived > 0 ? `${summary.monthOrdersReceived} ordini ricevuti` : 'in attesa di dati'}
        href="/analytics"
        accentClass={summary.monthSpend > 0 ? 'bg-primary' : undefined}
      />
      <KpiCard
        label="Food cost medio"
        value={avgFoodCostPct !== null ? `${avgFoodCostPct}%` : '—'}
        sub={!reads.recipeCosts.ok ? 'dato non disponibile' : avgFoodCostPct !== null ? `margine stimato sugli ingredienti · ${pricedRecipes.length} ricette` : 'imposta prezzi di vendita'}
        href="/analytics"
        accentClass={avgFoodCostPct !== null ? (avgFoodCostPct <= 40 ? 'bg-success' : 'bg-warning') : undefined}
      />
      <KpiCard
        label="In attesa consegna"
        value={reads.openOrders.ok ? deliveryPending.length : '—'}
        sub={
          !reads.openOrders.ok ? 'dato non disponibile'
            : partialOrders.length > 0 ? `${partialOrders.length} parzial${partialOrders.length === 1 ? 'e' : 'i'} da completare`
            : deliveryValue !== null && deliveryPending.length > 0 ? `valore €${formatCurrency(deliveryValue)}`
            : deliveryPending.length > 0 ? 'valore parziale'
            : draftOrders.length > 0 ? `${draftOrders.length} bozz${draftOrders.length === 1 ? 'a' : 'e'} da inviare`
            : 'nessun ordine in attesa'
        }
        href="/orders"
        accentClass={partialOrders.length > 0 ? 'bg-warning' : deliveryPending.length > 0 ? 'bg-primary' : undefined}
      />
      <KpiCard
        label="Sotto soglia"
        value={reads.summary.ok ? totalAlerts : '—'}
        sub={!reads.summary.ok ? 'dato non disponibile' : summary.outOfStockCount > 0 ? `${summary.outOfStockCount} esauriti` : totalAlerts > 0 ? 'scorte in alert' : 'scorte OK'}
        href="/inventory"
        accentClass={summary.outOfStockCount > 0 ? 'bg-danger' : totalAlerts > 0 ? 'bg-warning' : 'bg-success'}
      />
    </div>
  );

  const kpiBlock = (
    <div>
      <details className="group lg:hidden">
        <summary className="flex items-center justify-between min-h-[44px] cursor-pointer list-none select-none [&::-webkit-details-marker]:hidden">
          <span className="font-semibold text-sm text-ink-muted">KPI operativi</span>
          <ChevronDown size={16} aria-hidden="true" className="text-ink-faint transition-transform group-open:rotate-180" />
        </summary>
        <div className="mt-2 space-y-2">{kpiGrid}</div>
      </details>
      <div className="hidden lg:block">
        <SectionTitle>KPI operativi</SectionTitle>
        {kpiGrid}
      </div>
      <SourceStamp source={src('summary', 'recipeCosts', 'openOrders')} retryHref="/dashboard/dettaglio" section="kpi" className="mt-2" />
    </div>
  );

  // P8 round 2: la prossima cosa nasce anche dal piano di oggi (riepilogo): la sua fonte è nell'indicatore.
  const nextSource = src(...NEXT_THING_SOURCES);
  const nextCard = next ? (
    <section aria-label="Adesso" data-testid="next-thing" data-kind={next.kind} className="rounded-xl border border-border bg-surface-2 p-4 space-y-2.5">
      <p className="text-xs font-semibold text-ink-muted">{DAY_MOMENT_LABEL[moment]} · prossima cosa</p>
      <p className="text-md font-semibold text-ink">{next.title}</p>
      <p className="text-sm text-ink-muted">{next.detail}</p>
      <Link href={next.href} className="flex min-h-[48px] items-center justify-center rounded-xl bg-primary px-4 text-md font-semibold text-primary-fg hover:bg-primary-hover">
        {next.cta}
      </Link>
      <SourceStamp source={nextSource} retryHref="/dashboard/dettaglio" section="prossima-cosa" />
    </section>
  ) : nextSource.state !== 'ok' ? (
    <section aria-label="Adesso" data-testid="next-thing" data-kind="unknown" className="rounded-xl border border-warning-soft bg-warning-light/40 p-4 space-y-1.5">
      <p className="text-xs font-semibold text-ink-muted">{DAY_MOMENT_LABEL[moment]} · prossima cosa</p>
      <p className="text-sm text-ink">Non so dirti la prossima cosa: una fonte non ha risposto.</p>
      <SourceStamp source={nextSource} retryHref="/dashboard/dettaglio" section="prossima-cosa" />
    </section>
  ) : null;

  const attentionBlock = (
    <section aria-labelledby="attenzione">
      <SectionTitle id="attenzione">Richiede attenzione</SectionTitle>
      {attention.length === 0 && attentionSource.state === 'ok' ? (
        <div className="bg-surface-2 rounded-xl border border-border px-6 py-5 flex items-center gap-3">
          <div className="w-8 h-8 rounded-full bg-success-light flex items-center justify-center">
            <span className="text-success-strong font-bold">✓</span>
          </div>
          <p className="text-sm text-ink-muted">Tutto sotto controllo: nessuna anomalia, scadenza o ordine fermo.</p>
        </div>
      ) : attention.length > 0 ? (
        <div className="bg-surface-2 rounded-xl border border-border divide-y divide-divider overflow-hidden">
          {attention.map((item, i) => (
            <Link key={i} href={item.href} className="flex items-center gap-4 px-5 py-3.5 hover:bg-surface-offset transition-colors group">
              <item.icon size={20} aria-hidden="true" className={`shrink-0 ${item.severity === 'red' ? 'text-danger' : 'text-warning-strong'}`} />
              <div className="flex-1 min-w-0">
                <p className={`text-sm font-medium ${item.severity === 'red' ? 'text-danger' : 'text-ink'}`}>{item.text}</p>
                {item.detail && <p className="text-xs text-ink-muted mt-0.5 truncate">{item.detail}</p>}
              </div>
              <span className="text-xs font-semibold text-primary group-hover:underline shrink-0">Apri →</span>
            </Link>
          ))}
        </div>
      ) : null}
      <SourceStamp source={attentionSource} retryHref="/dashboard/dettaglio" section="attenzione" className="mt-2" />
    </section>
  );

  const activityBlock = (
    <section aria-labelledby="attivita">
      <SectionTitle id="attivita">Attività</SectionTitle>
      <div className="bg-surface-2 rounded-xl border border-border overflow-hidden text-sm divide-y divide-divider">
        {activity.slice(0, 4).map((a) => (
          <div key={a.id} className="px-4 py-3">
            <p className="font-semibold text-ink">{a.title}</p>
            <p className="text-xs text-ink-muted mt-0.5">
              {savedLabel(a.createdAt, nowDate)}
              {a.href && (
                <>
                  {' · '}
                  <Link href={a.href} className="font-semibold text-primary link">Apri</Link>
                </>
              )}
            </p>
          </div>
        ))}
        {reads.activity.ok && activity.length === 0 && <p className="px-4 py-3 text-ink-muted">Nessun avviso recente.</p>}
        {reads.nightly.ok && (
          <p className={cn('px-4 py-3 font-semibold', nightly && nightly.orgAnomalies > 0 ? 'text-danger' : nightly ? 'text-success-strong' : 'text-ink-muted')}>
            {nightly
              ? `Controllo notturno ${romeTime(nightly.ranAt)} · ${nightly.orgAnomalies > 0 ? `${nightly.orgAnomalies} anomalie` : 'nessuna anomalia'}`
              : 'Controllo notturno: non ancora eseguito'}
          </p>
        )}
        <SourceStamp source={src('activity', 'nightly')} retryHref="/dashboard/dettaglio" section="attivita" className="px-4 py-2" />
      </div>
      <Link href="/activity" className="mt-2 inline-block text-xs font-semibold text-primary link">Tutta l&apos;attività →</Link>
    </section>
  );

  const situation = (
    <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
      <Link
        href={summary.todayPlan ? `/production/${summary.todayPlan.id}` : '/production/new'}
        className="block bg-surface-2 rounded-xl border border-border p-5 hover:border-[color:var(--color-primary-soft)] transition-all"
      >
        <p className="text-xs font-semibold text-ink-muted">Piano produzione di oggi</p>
        {!reads.summary.ok ? (
          <p className="text-sm font-semibold text-warning-strong mt-1.5">Dato non disponibile</p>
        ) : summary.todayPlan ? (
          <>
            <p className="text-2xl font-bold text-ink mt-1.5">
              {summary.todayPlan.status === 'completed' ? '✅ Completato' : `${summary.todayPlan.totalPortions} porzioni`}
            </p>
            <p className="text-xs text-ink-muted mt-1">
              {summary.todayPlan.itemsCount} ricette · stato {summary.todayPlan.status === 'in_progress' ? 'in corso' : summary.todayPlan.status === 'completed' ? 'completato' : 'bozza'}
            </p>
          </>
        ) : (
          <>
            <p className="text-2xl font-bold text-ink-muted mt-1.5">—</p>
            <p className="text-xs text-primary font-semibold mt-1">Crea il piano →</p>
          </>
        )}
      </Link>
      <div className="bg-surface-2 rounded-xl border border-border p-5">
        <p className="text-xs font-semibold text-ink-muted">Stock per il piano</p>
        {!summary.todayPlan ? (
          <p className="text-2xl font-bold text-ink-muted mt-1.5">—</p>
        ) : summary.todayPlan.status === 'completed' ? (
          <p className="text-2xl font-bold text-success-strong mt-1.5">Consumato ✓</p>
        ) : !requirementsOk ? (
          <SourceStamp source={sectionSource([requirementsRead])} retryHref="/dashboard/dettaglio" section="fabbisogno" className="mt-1.5 text-sm" />
        ) : todayShortages.length === 0 && todayUnitToFix > 0 ? (
          <>
            <p className="text-2xl font-bold text-warning-strong mt-1.5">{FACT_LABELS.to_verify}</p>
            <p className="text-xs text-ink-muted mt-1">
              {todayUnitToFix} {todayUnitToFix === 1 ? 'ingrediente ha' : 'ingredienti hanno'} un&apos;unità da correggere: fuori dal calcolo
            </p>
            <Link href={`/production/${summary.todayPlan.id}`} className="inline-block mt-2 text-xs font-semibold text-primary link">
              Apri il piano →
            </Link>
          </>
        ) : todayShortages.length === 0 ? (
          <>
            <p className="text-2xl font-bold text-success-strong mt-1.5">Coperto ✓</p>
            <p className="text-xs text-ink-muted mt-1">{todayRequirements.length} ingredienti verificati</p>
          </>
        ) : (
          <>
            <p className="text-2xl font-bold text-danger mt-1.5">Mancano {todayShortages.length}</p>
            <p className="text-xs text-ink-muted mt-1 truncate">{todayShortages.map((s) => s.ingredientName).join(', ')}</p>
            <Link href={`/production/${summary.todayPlan.id}`} className="inline-block mt-2 text-xs font-semibold text-primary link">
              Ordina i mancanti →
            </Link>
          </>
        )}
      </div>
      <Link
        href="/customers"
        className="block bg-surface-2 rounded-xl border border-border p-5 hover:border-[color:var(--color-primary-soft)] transition-all"
      >
        <p className="text-xs font-semibold text-ink-muted">Ritiri clienti oggi</p>
        {!reads.customerOrders.ok ? (
          <p className="text-sm font-semibold text-warning-strong mt-1.5">Dato non disponibile</p>
        ) : ordersToday.length === 0 ? (
          <>
            <p className="text-2xl font-bold text-ink-muted mt-1.5">Nessuno</p>
            <p className="text-xs text-ink-muted mt-1">nessun ritiro previsto per oggi</p>
          </>
        ) : (
          <>
            <p className="text-2xl font-bold text-ink mt-1.5">{ordersToday.reduce((s, o) => s + o.piecesCount, 0)} pezzi</p>
            <p className="text-xs text-ink-muted mt-1 truncate">
              {ordersToday.map((o) => `${o.customerName}${o.pickupTime ? ` (${o.pickupTime.slice(0, 5)})` : ''}`).join(', ')}
            </p>
          </>
        )}
      </Link>
      <SourceStamp source={sectionSource([reads.summary as SourceRead, reads.customerOrders as SourceRead, ...(summary.todayPlan ? [requirementsRead] : [])])} retryHref="/dashboard/dettaglio" section="situazione" className="md:col-span-3" />
    </div>
  );

  const agendaSource = src('openOrders', 'customerOrders', 'summary', 'finishedGoods');
  const agendaBlock = (
    <section aria-labelledby="agenda" data-testid="today-agenda" className="bg-surface-2 rounded-xl border border-border overflow-hidden">
      <h2 id="agenda" className="px-5 py-3.5 text-md font-bold text-ink border-b border-divider">Agenda</h2>
      {agenda.length === 0 && agendaSource.state === 'ok' ? (
        <p className="px-5 py-5 text-sm text-ink-muted">Niente in agenda per oggi: nessuna consegna attesa, ritiro o invio da completare.</p>
      ) : agenda.length === 0 ? (
        // P8 round 2: lettura fallita ≠ agenda vuota
        <p className="px-5 py-5 text-sm text-warning-strong" data-testid="today-agenda-unknown">
          Non posso dire che l&apos;agenda è vuota: una fonte non ha risposto.
        </p>
      ) : (
        <table className="w-full text-sm">
          <thead className="sr-only md:not-sr-only">
            <tr className="text-left text-xs text-ink-muted">
              <th className="px-5 py-2 font-semibold w-20">Ora</th>
              <th className="py-2 font-semibold">Cosa</th>
              <th className="py-2 font-semibold hidden md:table-cell">Stato</th>
              <th className="px-5 py-2 font-semibold text-right">Azione</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-divider">
            {agenda.map((r) => (
              <tr key={r.key} className="align-top">
                <td className="px-5 py-3 font-mono text-ink tnum whitespace-nowrap">{r.when}</td>
                <td className="py-3 pr-3 text-ink">
                  {r.what}
                  <span className={cn('block text-xs font-semibold md:hidden', AGENDA_TONE[r.tone])}>{r.state}</span>
                </td>
                <td className={cn('py-3 pr-3 font-semibold hidden md:table-cell', AGENDA_TONE[r.tone])}>{r.state}</td>
                <td className="px-5 py-3 text-right whitespace-nowrap">
                  <Link href={r.href} className="font-semibold text-primary link">{r.action} →</Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <SourceStamp source={agendaSource} retryHref="/dashboard/dettaglio" section="agenda" className="px-5 py-2 border-t border-divider" />
    </section>
  );

  const completedBlock = completedToday.length > 0 ? (
    <section aria-labelledby="completato">
      <SectionTitle id="completato">Appena completato</SectionTitle>
      <ul className="space-y-2">
        {completedToday.map((p) => (
          <li key={p.id} className="flex items-center gap-3 rounded-xl border border-border bg-surface-2 px-4 py-3">
            <CheckCircle2 size={18} aria-hidden="true" className="shrink-0 text-success-strong" />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-ink">Produzione di oggi confermata</p>
              <p className="text-xs text-ink-muted">Ingredienti scalati e pezzi a banco: il resoconto è nel piano</p>
            </div>
            <Link href={`/production/${p.id}`} className="inline-flex min-h-[44px] items-center text-sm font-semibold text-primary link">Resoconto →</Link>
          </li>
        ))}
      </ul>
      <SourceStamp source={src('plans')} retryHref="/dashboard/dettaglio" section="completato" className="mt-2" />
    </section>
  ) : null;

  const finishedBlock = (
    <section id="rimanenze" aria-labelledby="rimanenze-h" className="bg-surface-2 rounded-xl border border-border overflow-hidden scroll-mt-4">
      <div className="flex items-center justify-between px-5 py-4 border-b border-divider">
        <div className="min-w-0">
          <h2 id="rimanenze-h" className="font-semibold text-sm text-ink">Rimanenze teoriche di oggi</h2>
          <p className="text-xs text-ink-muted mt-0.5">Dai movimenti registrati: riporto di ieri + prodotto − venduto − buttato.</p>
        </div>
        {leftovers.length > 0 ? (
          <Link href="/banco/chiusura" className="text-xs font-semibold text-primary link shrink-0 ml-3">Chiudi il banco →</Link>
        ) : (
          <Link href={summary.todayPlan ? `/production/${summary.todayPlan.id}` : '/production'} className="text-xs font-semibold text-primary link shrink-0 ml-3">
            Apri dettaglio →
          </Link>
        )}
      </div>
      {reads.finishedGoods.ok && finishedGoods.length === 0 ? (
        <p className="px-5 py-8 text-sm text-ink-muted text-center">
          Nessun prodotto da mostrare: registra la produzione di oggi (piano o produzione rapida).
        </p>
      ) : (
        <div className="divide-y divide-divider">
          {finishedGoods.map((g) => (
            <div key={g.sellableProductId} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-5 py-3">
              <span className="flex-1 min-w-0 text-sm text-ink truncate">{g.productName}</span>
              <span className="text-xs font-mono text-ink-muted whitespace-nowrap">
                {g.openingQty !== 0 && <>{g.openingQty} riporto · </>}
                {g.producedQty} prod · {g.soldQty} vend
                {g.wastedQty > 0 && <span className="text-danger"> · {g.wastedQty} buttati</span>}
              </span>
              <span className={`text-sm font-mono font-semibold w-12 text-right ${g.remainingTheoretical < 0 ? 'text-danger' : 'text-ink'}`}>
                {g.remainingTheoretical}
              </span>
              {g.remainingTheoretical > 0 && (
                <RecordWasteButton recipeId={g.sellableProductId} productName={g.productName} suggestedQty={g.remainingTheoretical} />
              )}
              {g.remainingTheoretical < 0 && (
                <p className="basis-full text-xs text-ink-muted">
                  Venduto più di quanto risulta prodotto: o manca una{' '}
                  <Link href={producedHref()} className="text-primary font-semibold link">produzione da registrare</Link>{' '}
                  o un prodotto della cassa è{' '}
                  <Link href="/sales/pos#mappatura" className="text-primary font-semibold link">collegato alla ricetta sbagliata</Link>.
                </p>
              )}
            </div>
          ))}
        </div>
      )}
      <SourceStamp source={src('finishedGoods')} retryHref="/dashboard/dettaglio" section="rimanenze" className="px-5 py-2 border-t border-divider" />
    </section>
  );

  const quickSaleBlock = (
    <section aria-labelledby="vendita-rapida" className="space-y-2">
      <div className="flex items-baseline justify-between gap-3">
        <h2 id="vendita-rapida" className="font-semibold text-sm text-ink-muted">Vendita rapida</h2>
        <Link href="/banco" className="inline-flex min-h-[44px] items-center text-sm font-semibold text-primary link">Banco →</Link>
      </div>
      {reads.finishedGoods.ok && (prices ? (
        <QuickSale
          day={today}
          canWrite={session.role !== 'viewer'}
          products={leftovers.map(g => ({
            recipeId: g.sellableProductId, name: g.productName, remaining: g.remainingTheoretical,
            unitPrice: prices.get(g.sellableProductId) ?? null,
          }))}
        />
      ) : <p>{salesRegime?.regime === 'pos' ? 'Registra la vendita alla cassa.' : 'Vendita rapida non disponibile.'}</p>)}
      <SourceStamp source={src('finishedGoods')} retryHref="/dashboard/dettaglio" section="vendita-rapida" />
    </section>
  );

  const ordersBlock = (
    <div className="bg-surface-2 rounded-xl border border-border overflow-hidden">
      <div className="flex items-center justify-between px-5 py-4 border-b border-divider">
        <h2 className="font-semibold text-sm text-ink">Ordini fornitore</h2>
        <Link href="/orders" className="inline-flex min-h-[44px] items-center text-sm font-semibold text-primary link">Tutti →</Link>
      </div>
      {!reads.openOrders.ok ? null : draftOrders.length === 0 && undeliveredOrders.length === 0 && awaitingOrders.length === 0 && partialOrders.length === 0 ? (
        <p className="px-5 py-8 text-sm text-ink-muted text-center">Nessun ordine aperto. Le bozze si generano dal piano produzione.</p>
      ) : (
        <div>
          <div className="px-5 pt-3 pb-1 flex items-center justify-between">
            <span className="text-xs font-semibold text-ink-muted">Bozze da inviare</span>
            <span className="text-xs font-mono text-ink-muted">{draftOrders.length}</span>
          </div>
          {draftOrders.length === 0 ? (
            <p className="px-5 pb-3 text-xs text-ink-muted">Nessuna bozza in attesa di invio.</p>
          ) : (
            <div className="divide-y divide-divider">
              {draftOrders.slice(0, 5).map((o) => (
                <Link key={o.orderId} href={`/orders/${o.orderId}`} className="flex items-center gap-3 px-5 py-3 hover:bg-surface-offset transition-colors group">
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-semibold text-ink truncate">{o.supplierName}</p>
                    <p className="text-xs text-ink-muted font-mono mt-0.5">{o.orderDate} · {o.lineItemsCount} righe</p>
                  </div>
                  {o.totalAmount !== null && <span className="text-xs font-mono font-semibold text-ink">€{formatCurrency(o.totalAmount)}</span>}
                  <span className="text-xs font-semibold text-primary group-hover:underline shrink-0">Apri →</span>
                </Link>
              ))}
            </div>
          )}
          {undeliveredOrders.length > 0 && (
            <>
              <div className="px-5 pt-3 pb-1 flex items-center justify-between border-t border-divider">
                <span className="text-xs font-semibold text-warning-strong">Invio da completare</span>
                <span className="text-xs font-mono text-ink-muted">{undeliveredOrders.length}</span>
              </div>
              <div className="divide-y divide-divider">
                {undeliveredOrders.slice(0, 5).map((o) => {
                  const b = orderStatusBadge('sent', (o.dispatchOutcome ?? null) as DispatchOutcome | null);
                  return (
                    <Link key={o.orderId} href={`/orders/${o.orderId}`} className="flex items-center gap-3 px-5 py-3 hover:bg-surface-offset transition-colors group">
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-semibold text-ink truncate">{o.supplierName}</p>
                        <p className="text-xs text-ink-muted font-mono mt-0.5">{o.orderDate} · {o.lineItemsCount} righe</p>
                        <p className="text-xs text-ink mt-0.5">{b.detail ?? b.label}</p>
                      </div>
                      <StatusBadge label={b.label} variant={b.variant} />
                      <span className="text-xs font-semibold text-primary group-hover:underline shrink-0">Apri →</span>
                    </Link>
                  );
                })}
              </div>
            </>
          )}
          <div className="px-5 pt-3 pb-1 flex items-center justify-between border-t border-divider">
            <span className="text-xs font-semibold text-ink-muted">In attesa di consegna</span>
            <span className="text-xs font-mono text-ink-muted">{awaitingOrders.length}</span>
          </div>
          {awaitingOrders.length === 0 ? (
            <p className="px-5 pb-3 text-xs text-ink-muted">Nessun ordine in attesa di consegna.</p>
          ) : (
            <div className="divide-y divide-divider">
              {awaitingOrders.slice(0, 5).map((o) => (
                <Link key={o.orderId} href={`/orders/${o.orderId}`} className="flex items-center gap-3 px-5 py-3 hover:bg-surface-offset transition-colors group">
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-semibold text-ink truncate">{o.supplierName}</p>
                    <p className="text-xs text-ink-muted font-mono mt-0.5">{o.orderDate} · {o.lineItemsCount} righe</p>
                  </div>
                  {o.totalAmount !== null && <span className="text-xs font-mono font-semibold text-ink">€{formatCurrency(o.totalAmount)}</span>}
                  <span className="text-xs font-semibold text-primary group-hover:underline shrink-0">Ricevi →</span>
                </Link>
              ))}
            </div>
          )}
          {partialOrders.length > 0 && (
            <>
              <div className="px-5 pt-3 pb-1 flex items-center justify-between border-t border-divider">
                <span className="text-xs font-semibold text-warning-strong">Parzialmente ricevuti</span>
                <span className="text-xs font-mono text-ink-muted">{partialOrders.length}</span>
              </div>
              <div className="divide-y divide-divider">
                {partialOrders.slice(0, 5).map((o) => (
                  <Link key={o.orderId} href={`/orders/${o.orderId}`} className="flex items-center gap-3 px-5 py-3 hover:bg-surface-offset transition-colors group">
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-semibold text-ink truncate">{o.supplierName}</p>
                      <p className="text-xs text-ink-muted font-mono mt-0.5">{o.orderDate} · {o.lineItemsCount} righe</p>
                    </div>
                    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-semibold bg-warning-light text-warning-strong shrink-0">Parziale</span>
                    <span className="text-xs font-semibold text-primary group-hover:underline shrink-0">Ricevi il resto →</span>
                  </Link>
                ))}
              </div>
            </>
          )}
        </div>
      )}
      <SourceStamp source={src('openOrders')} retryHref="/dashboard/dettaglio" section="ordini" className="px-5 py-2 border-t border-divider" />
    </div>
  );

  const stockBlock = (
    <div className="bg-surface-2 rounded-xl border border-border overflow-hidden">
      <div className="flex items-center justify-between px-5 py-4 border-b border-divider">
        <h2 className="font-semibold text-sm text-ink">Scorte critiche</h2>
        <Link href="/inventory" className="inline-flex min-h-[44px] items-center text-sm font-semibold text-primary link">Magazzino →</Link>
      </div>
      {!reads.stockAlerts.ok ? null : stockAlerts.length === 0 ? (
        <p className="px-5 py-8 text-sm text-ink-muted text-center">Tutte le scorte sono sopra soglia. ✓</p>
      ) : (
        <div className="divide-y divide-divider">
          {stockAlerts.slice(0, 5).map((a) => {
            const reorder = Math.round((a.minThreshold * 2 - a.currentQuantity) * 1000) / 1000;
            const orderHref = `/orders/new?ingredient=${a.ingredientProductId}` + (reorder > 0 ? `&qty=${reorder}` : '');
            return (
              <div key={a.ingredientProductId} className="flex items-center gap-3 px-5 py-3">
                <span className={`w-2 h-2 rounded-full shrink-0 ${a.alertLevel === 'out_of_stock' ? 'bg-danger' : a.alertLevel === 'critical' ? 'bg-warning' : 'bg-primary'}`} />
                <span className="flex-1 text-sm text-ink truncate">{a.ingredientName}</span>
                <span className="text-xs font-mono text-ink-muted">{a.currentQuantity}/{a.minThreshold} {a.unit}</span>
                <Link href={orderHref} className="shrink-0 text-xs font-semibold text-primary link whitespace-nowrap">Ordina subito →</Link>
              </div>
            );
          })}
        </div>
      )}
      <SourceStamp source={src('stockAlerts')} retryHref="/dashboard/dettaglio" section="scorte" className="px-5 py-2 border-t border-divider" />
    </div>
  );

  // P8 round 2: le azioni nascono da piano, fabbisogno, ritiri e lotti: indicatore con tutte le fonti.
  const suggestedSource = sectionSource([
    reads.summary as SourceRead, reads.customerOrders as SourceRead, reads.expiring as SourceRead,
    ...(summary.todayPlan ? [requirementsRead] : []),
  ]);
  const suggestedBlock = suggested.length > 0 ? (
    <section aria-labelledby="suggerite">
      <SectionTitle id="suggerite">Azioni suggerite</SectionTitle>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {suggested.slice(0, 4).map((a, i) => (
          <div key={i} className="bg-surface-2 rounded-xl border border-border p-5 text-ink flex items-start gap-3 shadow-sm">
            <a.icon size={20} aria-hidden="true" className="shrink-0 mt-0.5 text-primary" />
            <div className="flex-1 min-w-0">
              <p className="text-sm leading-snug">{a.text}</p>
              <Link href={a.href} className="inline-block mt-2 text-xs font-semibold text-primary link">{a.cta} →</Link>
            </div>
          </div>
        ))}
      </div>
      <SourceStamp source={suggestedSource} retryHref="/dashboard/dettaglio" section="suggerite" className="mt-2" />
    </section>
  ) : null;

  const topSpendBlock = topSpend.length > 0 ? (() => {
    const card = (
      <div className="bg-surface-2 rounded-xl border border-border px-6 py-5">
        <div className="flex items-center justify-between">
          <p className="text-xs font-semibold text-ink-muted">Top ingredienti per spesa</p>
          <Link href="/analytics" className="inline-flex min-h-[44px] items-center text-sm font-semibold text-primary link">Analisi →</Link>
        </div>
        <div className="mt-3 space-y-2">
          {topSpend.map((item, idx) => {
            const max = topSpend[0]?.totalSpend || 1;
            return (
              <div key={item.ingredientProductId} className="flex items-center gap-3">
                <span className="text-xs font-mono text-ink-muted w-4">{idx + 1}</span>
                <span className="text-sm text-ink w-40 truncate">{item.ingredientName}</span>
                <div className="flex-1 h-2 bg-surface-offset rounded-full overflow-hidden">
                  <div className="h-full bg-primary rounded-full" style={{ width: `${Math.max(4, Math.round((item.totalSpend / max) * 100))}%` }} />
                </div>
                <span className="text-xs font-mono font-semibold text-ink w-20 text-right">€{formatCurrency(item.totalSpend)}</span>
              </div>
            );
          })}
        </div>
        <SourceStamp source={src('topSpend')} retryHref="/dashboard/dettaglio" section="spesa" className="mt-3" />
      </div>
    );
    return (
      <div>
        <details className="group lg:hidden">
          <summary className="flex items-center justify-between min-h-[44px] cursor-pointer list-none select-none [&::-webkit-details-marker]:hidden">
            <span className="font-semibold text-sm text-ink-muted">Top ingredienti per spesa</span>
            <ChevronDown size={16} aria-hidden="true" className="text-ink-faint transition-transform group-open:rotate-180" />
          </summary>
          <div className="mt-2">{card}</div>
        </details>
        <div className="hidden lg:block">{card}</div>
      </div>
    );
  })() : null;

  // P8 round 2: «Da fare adesso» dice le sue fonti; con una lettura fallita resta visibile e lo dice.
  const prioritySource = src('stockAlerts', 'openOrders', 'summary');
  const priorityBlock = (priorityTasks.length > 0 || prioritySource.state !== 'ok') && context === 'laboratorio' ? (
    <div className="lg:hidden" data-testid="priority-tasks">
      <MobileSectionHeader>Da fare adesso</MobileSectionHeader>
      <div className="space-y-2">
        {priorityTasks.map((t) => {
          const ui = TASK_UI[t.kind];
          return <MobileTaskCard key={t.kind} href={t.href} icon={ui.icon} tone={ui.tone} title={t.title} cta={t.cta} />;
        })}
      </div>
      <SourceStamp source={prioritySource} retryHref="/dashboard/dettaglio" section="da-fare" className="mt-2" />
    </div>
  ) : null;

  const resume = (layout: 'stack' | 'column') => (
    <div id="da-riprendere" className="scroll-mt-16">
      <ResumeQueue orgId={session.organizationId} userId={session.userId} items={resumeItems} layout={layout} />
    </div>
  );
  const resumeStamp = <SourceStamp source={src('receipts', 'drafts')} retryHref="/dashboard/dettaglio" section="da-riprendere" />;

  // ── Composizione per contesto ──────────────────────────────────────────────
  const BODY: Record<WorkContext, React.ReactNode> = {
    laboratorio: (
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="space-y-6 min-w-0">
          {resume('stack')}
          {resumeStamp}
          {nextCard}
          {priorityBlock}
          {situation}
          {attentionBlock}
          {ordersBlock}
        </div>
        <aside className="space-y-6 min-w-0" aria-label="Segnali e attività">
          {stockBlock}
          {activityBlock}
          {suggestedBlock}
        </aside>
        <div className="space-y-6 lg:col-span-2">
          {finishedBlock}
          {kpiBlock}
        </div>
      </div>
    ),
    banco: (
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="space-y-6 min-w-0">
          {resume('stack')}
          {resumeStamp}
          {nextCard}
          {quickSaleBlock}
          {finishedBlock}
        </div>
        <aside className="space-y-6 min-w-0" aria-label="Ritiri e segnali">
          {agendaBlock}
          {activityBlock}
        </aside>
        <div className="space-y-6 lg:col-span-2">
          {attentionBlock}
          {kpiBlock}
        </div>
      </div>
    ),
    titolare: (
      <div className="space-y-6">
        <div className="grid grid-cols-1 gap-6 md:grid-cols-2 xl:grid-cols-[300px_minmax(0,1fr)_320px]">
          <div className="space-y-4 min-w-0" aria-label="Coda di lavoro">
            {resume('column')}
            {resumeStamp}
            {completedBlock}
            {nextCard}
          </div>
          <div className="space-y-4 min-w-0 md:col-span-2 md:order-first xl:col-span-1 xl:order-none">
            {agendaBlock}
            {kpiBlock}
          </div>
          <aside className="space-y-6 min-w-0" aria-label="Segnali e attività">
            {attentionBlock}
            {activityBlock}
          </aside>
        </div>
        {situation}
        {suggestedBlock}
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          {ordersBlock}
          {stockBlock}
        </div>
        {finishedBlock}
        {topSpendBlock}
      </div>
    ),
  };

  return (
    <div className={cn('p-4 sm:p-6 lg:p-8 mx-auto space-y-6', context === 'titolare' ? 'max-w-[1400px]' : 'max-w-6xl')}>
      <header className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <h1 className="text-2xl sm:text-3xl font-bold text-ink leading-tight">
            Buongiorno — <span className="text-primary">{session.organizationName}</span>
          </h1>
          <p className="text-sm text-ink-muted mt-1">
            <span className="capitalize">{todayLabel()}</span> · {DAY_MOMENT_LABEL[moment]} ·{' '}
            <span data-testid="today-view">Vista {WORK_CONTEXT_COPY[context].label}</span>
          </p>
        </div>
        <ContextSwitcher current={context} />
      </header>

      <StockSearchForm />

      {activationView ? (
        <ActivationChecklist orgId={session.organizationId} tracks={activationView} source={src('activation', 'posHealth', 'posConfig')} />
      ) : !reads.activation.ok ? (
        // P8: la checklist non sparisce in silenzio se la sua fonte non risponde.
        <section aria-label="Primi passi" data-testid="activation-unavailable" className="rounded-xl border border-warning-soft bg-warning-light/40 px-5 py-3">
          <h2 className="text-sm font-bold text-ink">Primi passi</h2>
          <SourceStamp source={src('activation', 'posHealth', 'posConfig')} retryHref="/dashboard/dettaglio" section="attivazione" />
        </section>
      ) : null}

      <CloseDayCard steps={closeDaySteps} source={src('plans', 'finishedGoods', 'receipts', 'delivered', 'posHealth')} />

      {BODY[context]}
    </div>
  );
}
