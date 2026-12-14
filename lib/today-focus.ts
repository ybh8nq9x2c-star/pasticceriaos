// =============================================================================
// lib/today-focus.ts — «Cosa devo fare adesso?»: la coda del giorno.
//
// Puro e testato. Dalle letture della home compone poche attività concrete,
// ordinate per urgenza e per conseguenza sul lavoro. Ogni voce dice QUALE
// elemento chiede attenzione (il fornitore, l'ingrediente, la ricetta), perché, e
// porta al punto in cui si interviene: «Completa il ricevimento di Molino
// Rossi», non «Vai ai documenti».
//
// Regole:
//   • un'attività esiste solo se la sua lettura è riuscita: da una fonte che non
//     risponde non si inferisce né un problema né «tutto a posto»;
//   • un'attività risolta non ha più il dato che la genera: sparisce da sola;
//   • `blocker` è l'unica voce che la home porta SOPRA il piano: oggi è una sola
//     condizione, ingredienti che non bastano per il piano di oggi ancora aperto.
// =============================================================================

import { DISPATCH_COPY, dispatchState } from '@/modules/ordering/status-display';
import type { DispatchOutcome } from '@/modules/ordering/types';
import type { ExpiringBatch } from '@/modules/inventory/types';
import type { OpenOrder } from '@/modules/reporting/types';
import { listIt } from './italian';
import { sectionSource, type SectionSource, type SourceRead } from './source-status';
import { formatQuantityFull } from './units';

type FocusArea = 'orders' | 'lots' | 'counter' | 'receipts' | 'drafts';
type OptionalArea = 'plan' | 'requirements';
export type FocusKind = 'pickup' | 'channel' | 'shortage' | 'delivery' | 'receipt' | 'expiry' | 'dispatch' | 'leftovers' | 'units' | 'resume';

export interface FocusTask {
  kind: FocusKind;
  /** Cosa chiede attenzione, con il suo nome. */
  text: string;
  /** Perché conta per il lavoro di oggi (facoltativo: alcune voci si spiegano da sole). */
  why?: string;
  /** L'azione, detta per esteso. */
  label: string;
  href: string;
  /** Singola consegna da incrociare con gli arrivi idonei al pannello rapido di Oggi. */
  orderId?: string;
  urgency: number;
  verify: boolean;
  /**
   * R5: la stessa cosa è già una voce della coda per cause («Da confermare»). Dove le due stanno
   * sulla stessa pagina la voce si mostra una volta sola, lì dove ha la sua correzione.
   */
  covers?: 'lots_expired';
}

interface FocusReceipt {
  id?: string;
  supplierName?: string | null;
  purchaseOrderId: string | null;
  linesCount: number;
  sourceDocumentId: string | null;
}

interface FocusRequirement {
  ingredientName: string;
  unit: string;
  totalRequired: number;
  currentStock: number;
  estimatedShortage: number;
  unitIncompatible?: boolean;
  excludedRecipeIds?: readonly string[];
}

interface FocusInput {
  today: string;
  closingTime: boolean;
  canWrite: boolean;
  reads: Record<FocusArea, SourceRead> & Partial<Record<OptionalArea, SourceRead>>;
  orders?: readonly OpenOrder[];
  lots?: readonly ExpiringBatch[];
  counter?: readonly { remainingTheoretical: number }[];
  receipts?: readonly FocusReceipt[];
  drafts?: readonly { ownerId: string }[];
  /** Il piano di oggi (null = letto, non c'è). */
  plan?: { id: string; status: string } | null;
  /** Fabbisogno del piano di oggi (v_ingredient_requirements). */
  requirements?: readonly FocusRequirement[];
  userId: string;
}


export function todayFocus(input: FocusInput) {
  const { reads, today, canWrite } = input;
  const source = sectionSource(Object.values(reads).filter((r): r is SourceRead => Boolean(r)));
  const tasks: FocusTask[] = [];
  // Anche una bozza senza righe è il ricevimento da riprendere se è già legata all'ordine.
  // Una bozza vuota e senza riferimenti, invece, non richiede ancora lavoro.
  const receipts = reads.receipts.ok ? (input.receipts ?? []).filter((r) => r.purchaseOrderId || r.linesCount > 0 || r.sourceDocumentId) : [];
  const linkedOrders = new Set(receipts.map((r) => r.purchaseOrderId));
  const orders = reads.orders.ok ? input.orders ?? [] : [];

  // ── il piano di oggi non è coperto dal magazzino: l'unica voce che blocca ──
  const planOpen = reads.plan?.ok && input.plan && (input.plan.status === 'draft' || input.plan.status === 'in_progress') ? input.plan : null;
  const requirements = planOpen && reads.requirements?.ok ? input.requirements ?? [] : [];
  const short = requirements.filter((r) => r.estimatedShortage > 0);
  let blocker: FocusTask | undefined;
  if (planOpen && short[0]) {
    const first = short[0];
    blocker = {
      kind: 'shortage', urgency: 5, verify: false,
      text: short.length === 1
        ? `${first.ingredientName} non basta per il piano di oggi: servono ${formatQuantityFull(first.totalRequired)} ${first.unit}, in magazzino ${formatQuantityFull(first.currentStock)} ${first.unit}.`
        : `Per il piano di oggi non bastano ${short.length} ingredienti: ${listIt(short.slice(0, 3).map((r) => r.ingredientName))}${short.length > 3 ? '…' : ''}.`,
      why: 'Finché mancano, quelle dosi non si possono fare.',
      label: canWrite ? 'Verifica cosa manca' : 'Apri il piano',
      href: `/production/${planOpen.id}${canWrite ? '#mancanti' : ''}`,
    };
    tasks.push(blocker);
  }

  // Ordine già in lavorazione in un ricevimento aperto: un solo problema, anche se appare in due letture.
  const deliveries = orders.filter((o) =>
    o.expectedDate && o.expectedDate <= today && !linkedOrders.has(o.orderId) &&
    (o.status === 'confirmed' || o.status === 'partial' || (o.status === 'sent' && o.dispatchOutcome === 'delivered')),
  ).sort((a, b) => a.expectedDate!.localeCompare(b.expectedDate!) || a.orderId.localeCompare(b.orderId));
  if (deliveries[0]) {
    const first = deliveries[0];
    const single = canWrite && deliveries.length === 1;
    tasks.push({
      kind: 'delivery', urgency: 20, verify: !reads.receipts.ok,
      text: deliveries.length === 1 ? `La consegna di ${first.supplierName} è arrivata?` : `${deliveries.length} consegne attese sono da controllare.`,
      // Solo un ordine senza ricezione aperta e con la fonte disponibile può offrire il pannello.
      ...(single && reads.receipts.ok ? { orderId: first.orderId } : {}),
      label: single ? `Apri l’ordine di ${first.supplierName}` : 'Vedi le consegne',
      href: single ? `/orders/${first.orderId}` : '/orders',
    });
  }

  // ── ricevimenti aperti: merce arrivata che il magazzino non conta ancora ──
  if (receipts[0]) {
    const first = receipts[0];
    const who = first.supplierName ? ` di ${first.supplierName}` : '';
    const single = receipts.length === 1 && Boolean(first.id);
    tasks.push({
      kind: 'receipt', urgency: 15, verify: false,
      text: receipts.length === 1 ? `Il ricevimento${who} è da completare.` : `${receipts.length} ricevimenti sono da completare${who ? `, il primo${who}` : ''}.`,
      why: 'Solo le quantità già confermate sono conteggiate in magazzino.',
      label: single ? (canWrite ? `Completa il ricevimento${who}` : `Vedi il ricevimento${who}`) : 'Vedi i ricevimenti',
      href: single ? `/receipts/${first.id}` : '/receipts',
    });
  }

  const lots = reads.lots.ok
    ? [...(input.lots ?? [])].filter((lot) => lot.quantityRemaining > 0).sort((a, b) => a.daysToExpiry - b.daysToExpiry || a.batchId.localeCompare(b.batchId))
    : [];
  if (lots[0]) {
    const lot = lots[0];
    const when = lot.daysToExpiry < 0 ? 'è scaduto' : lot.daysToExpiry === 0 ? 'scade oggi' : lot.daysToExpiry === 1 ? 'scade domani' : `scade tra ${lot.daysToExpiry} giorni`;
    tasks.push({
      kind: 'expiry', urgency: lot.daysToExpiry <= 0 ? 10 : 40, verify: true,
      // Solo lotti già scaduti: è esattamente il gruppo «lotti scaduti» della coda per cause.
      ...(lots.every((l) => l.daysToExpiry < 0) ? { covers: 'lots_expired' as const } : {}),
      text: lots.length === 1 ? `Un lotto di ${lot.ingredientName} ${when}.` : `${lots.length} lotti sono da verificare, il primo di ${lot.ingredientName} ${when}.`,
      label: lots.length === 1 ? `Vedi il lotto di ${lot.ingredientName}` : 'Vedi i lotti', href: '/inventory/batches',
    });
  }

  const unsent = orders.filter((o) => o.status === 'draft' || (o.status === 'sent' && o.dispatchOutcome !== 'delivered'));
  if (unsent[0]) {
    const order = unsent[0];
    const outcomeLabel = order.status === 'sent' ? DISPATCH_COPY[dispatchState(order.dispatchOutcome as DispatchOutcome | null)].label : 'da inviare';
    tasks.push({
      kind: 'dispatch', urgency: 30, verify: order.status === 'sent',
      text: unsent.length === 1 ? `Ordine per ${order.supplierName}: ${outcomeLabel}.` : `${unsent.length} ordini hanno un invio da gestire.`,
      label: unsent.length === 1 ? `Apri l’ordine per ${order.supplierName}` : 'Vedi gli ordini',
      href: unsent.length === 1 ? `/orders/${order.orderId}` : '/orders',
    });
  }

  const leftovers = reads.counter.ok && input.closingTime
    ? (input.counter ?? []).reduce((sum, p) => sum + Math.max(0, p.remainingTheoretical), 0) : 0;
  if (leftovers > 0) {
    tasks.push({
      kind: 'leftovers', urgency: 25, verify: true,
      text: `Dal registro risultano ${leftovers.toLocaleString('it-IT')} pz di rimanenza teorica: verifica il conteggio di fine giornata.`,
      label: canWrite ? 'Chiudi il banco' : 'Vedi il banco',
      href: canWrite ? '/banco/chiusura' : '/banco',
    });
  }

  // ── una riga di ricetta fuori dal fabbisogno: il calcolo di oggi è parziale ──
  const odd = requirements.filter((r) => r.unitIncompatible);
  if (odd[0]) {
    const recipeId = odd[0].excludedRecipeIds?.[0];
    tasks.push({
      kind: 'units', urgency: 35, verify: true,
      text: odd.length === 1
        ? `${odd[0].ingredientName}: una riga di ricetta ha un’unità non convertibile ed è fuori dal fabbisogno di oggi.`
        : `${odd.length} ingredienti hanno righe di ricetta con unità non convertibili, fuori dal fabbisogno di oggi.`,
      label: recipeId && canWrite ? 'Correggi la ricetta' : 'Apri il piano',
      href: recipeId && canWrite ? `/recipes/${recipeId}/edit` : `/production/${planOpen!.id}`,
    });
  }

  const drafts = reads.drafts.ok ? (input.drafts ?? []).filter((d) => d.ownerId === input.userId).length : 0;
  if (drafts > 0) tasks.push(resumeTask(drafts));
  return rankedFocus(source, tasks, drafts, blocker);
}

function resumeTask(count: number): FocusTask {
  return {
    kind: 'resume', urgency: 50, verify: false,
    text: count === 1 ? 'C’è una bozza da riprendere.' : `Ci sono ${count} bozze da riprendere.`,
    label: count === 1 ? 'Riprendi la bozza' : 'Vedi le bozze', href: '/dashboard/dettaglio#da-riprendere',
  };
}

function rankedFocus(source: SectionSource, tasks: FocusTask[], resumeCount: number, blocker?: FocusTask) {
  const [urgent, ...others] = [...tasks].sort((a, b) => a.urgency - b.urgency);
  return { source, urgent, others, resumeCount, blocker, allClear: !urgent && source.state === 'ok' };
}

export type TodayFocus = ReturnType<typeof todayFocus>;

export function includeDeviceDrafts(focus: TodayFocus, count: number | null, at: string): TodayFocus {
  if (count === 0) return focus;
  if (count === null) {
    const source = focus.source;
    const missing = source.state === 'ok' ? [] : source.missing;
    return {
      ...focus, allClear: false,
      source: { state: source.state === 'unavailable' ? 'unavailable' : 'partial', at, missing: [...missing, 'bozze del dispositivo'] },
    };
  }
  const total = focus.resumeCount + count;
  const tasks = [focus.urgent, ...focus.others].filter((task): task is FocusTask => !!task && task.kind !== 'resume');
  return rankedFocus(focus.source, [...tasks, resumeTask(total)], total, focus.blocker);
}
