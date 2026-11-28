// =============================================================================
// lib/today-plan.ts — V7 Oggi per persona e momento (principio 6 del benchmark,
// tavole Oggi telefono/desktop). PURO e testato.
//   * `nextThing`: «prossima cosa» per contesto (Laboratorio / Banco / Titolare)
//     e momento (mattino / servizio / sera). Una sola, con oggetto e gesto.
//   * `buildAgenda`: agenda del giorno del titolare (ora · cosa · stato · azione)
//     dai fatti già letti in Oggi. Niente orari inventati: dove il dato non ha
//     un'ora (consegna attesa per data, chiusura della sera) la colonna dice
//     «oggi» / «stasera».
// =============================================================================

import type { DayMoment, WorkContext } from '@/lib/work-context';
import { DISPATCH_COPY, dispatchCountPhrase, dispatchState, type DispatchState } from '@/modules/ordering/status-display';
import type { DispatchOutcome } from '@/modules/ordering/types';
import { FACT_LABELS } from '@/lib/fact-state';

export interface TodayFacts {
  today: string; // YYYY-MM-DD
  awaitingOrders: { id: string; supplierName: string; expectedDate: string | null; lines: number; status: string }[];
  partialOrders: { id: string; supplierName: string; lines: number }[];
  undeliveredOrders: { id: string; supplierName: string; outcome: string | null }[];
  pickups: { id: string; customerName: string; pickupDate: string; pickupTime: string | null; pieces: number; status: string }[];
  todayPlan: { id: string; status: string; items: number } | null;
  /**
   * P8 round 2: false = il riepilogo del giorno non si è letto, quindi `todayPlan: null`
   * NON vuol dire «nessun piano». Mai «Crea il piano» su una lettura fallita.
   */
  todayPlanKnown?: boolean;
  pendingPlans: { id: string; planDate: string }[];
  leftoverProducts: number;
  docsWithAnomalies: number;
  expiredLots: number;
}

export interface NextThing {
  kind: string;
  title: string;
  detail: string;
  cta: string;
  href: string;
}

const dateIt = (iso: string) => {
  const [, m, d] = iso.split('-');
  return `${d}/${m}`;
};

const hhmm = (t: string | null) => (t ? t.slice(0, 5) : null);

function todayPickups(f: TodayFacts) {
  return f.pickups
    .filter((p) => p.pickupDate === f.today && p.status !== 'delivered' && p.status !== 'cancelled')
    .sort((a, b) => (a.pickupTime ?? '99').localeCompare(b.pickupTime ?? '99'));
}

function deliveriesToday(f: TodayFacts) {
  return f.awaitingOrders.filter((o) => o.expectedDate !== null && o.expectedDate <= f.today);
}

export function nextThing(ctx: WorkContext, moment: DayMoment, f: TodayFacts): NextThing | null {
  const closeBanco: NextThing | null =
    f.leftoverProducts > 0
      ? {
          kind: 'close_counter',
          title: 'Chiudi il banco',
          detail: `${f.leftoverProducts} prodott${f.leftoverProducts === 1 ? 'o' : 'i'} con rimanenza registrata · una conferma per tutti`,
          cta: 'Conta e chiudi',
          href: '/banco/chiusura',
        }
      : null;

  if (ctx === 'banco') {
    if (moment === 'sera' && closeBanco) return closeBanco;
    const p = todayPickups(f)[0];
    if (p) {
      return {
        kind: 'pickup',
        title: `Ritiro${hhmm(p.pickupTime) ? ` alle ${hhmm(p.pickupTime)}` : ' di oggi'} · ${p.customerName}`,
        detail: `${p.pieces} pz · consegna e registra la vendita`,
        cta: 'Consegna e vendi',
        href: '/customers',
      };
    }
    return { kind: 'sell', title: 'Vendita al banco', detail: 'Tocca i prodotti venduti e registra con una conferma', cta: 'Apri il banco', href: '/banco' };
  }

  if (ctx === 'laboratorio') {
    const d = deliveriesToday(f)[0];
    if (d && moment !== 'sera') {
      return {
        kind: 'receive',
        title: `Ricevi ${d.supplierName}`,
        detail: `Consegna attesa ${d.expectedDate === f.today ? 'oggi' : `dal ${dateIt(d.expectedDate!)}`} · ${d.lines} righe · ${d.status === 'confirmed' ? 'ordine confermato dal fornitore' : 'ordine inviato'}`,
        cta: 'Inizia il ricevimento',
        href: `/receipts/new?order=${d.id}`,
      };
    }
    if (f.pendingPlans.length > 0) {
      const p = f.pendingPlans[0];
      return {
        kind: 'confirm_plan',
        title: `Conferma la produzione del ${dateIt(p.planDate)}`,
        detail: 'Finché non la confermi il magazzino non scala gli ingredienti',
        cta: 'Apri il piano',
        href: `/production/${p.id}`,
      };
    }
    if (f.todayPlan && f.todayPlan.status !== 'completed') {
      return {
        kind: 'complete_plan',
        title: 'Produzione di oggi',
        detail: `${f.todayPlan.items} ricette · conferma quando hai prodotto`,
        cta: 'Apri il piano',
        href: `/production/${f.todayPlan.id}`,
      };
    }
    if (!f.todayPlan && f.todayPlanKnown !== false && moment === 'mattino') {
      return { kind: 'create_plan', title: 'Nessun piano per oggi', detail: 'Crea il piano o registra una produzione rapida', cta: 'Crea il piano', href: '/production/new' };
    }
    if (moment === 'sera' && closeBanco) return closeBanco;
    if (f.partialOrders[0]) {
      const o = f.partialOrders[0];
      return { kind: 'receive_rest', title: `Resto della consegna ${o.supplierName}`, detail: 'Arrivata in parte: ricevi il resto quando arriva', cta: 'Apri l’ordine', href: `/orders/${o.id}` };
    }
    return null;
  }

  // titolare: prima le eccezioni, poi il rito serale
  const failed = f.undeliveredOrders.find((o) => o.outcome === 'failed');
  if (failed) {
    return { kind: 'retry_dispatch', title: `${DISPATCH_COPY.failed.label} · ${failed.supplierName}`, detail: 'L’ordine è salvato ma il fornitore non l’ha ricevuto', cta: 'Riprova invio', href: `/orders/${failed.id}` };
  }
  if (f.docsWithAnomalies > 0) {
    return { kind: 'documents', title: `${f.docsWithAnomalies} document${f.docsWithAnomalies === 1 ? 'o' : 'i'} con differenze dall’ordine`, detail: 'Controlla quantità e prezzi prima di pagare', cta: 'Apri i documenti', href: '/documents?stato=anomaly' };
  }
  if (f.pendingPlans.length > 0) {
    return { kind: 'confirm_plan', title: `${f.pendingPlans.length} produzion${f.pendingPlans.length === 1 ? 'e' : 'i'} da confermare`, detail: 'Il magazzino non scala finché non sono confermate', cta: 'Apri', href: f.pendingPlans.length === 1 ? `/production/${f.pendingPlans[0].id}` : '/production' };
  }
  if (moment === 'sera' && closeBanco) return closeBanco;
  return null;
}

// ── Agenda (titolare) ────────────────────────────────────────────────────────

export type AgendaTone = 'expected' | 'ok' | 'danger' | 'muted' | 'warning';

export interface AgendaRow {
  key: string;
  /** «08:30», «oggi», «stasera». */
  when: string;
  sortKey: string;
  what: string;
  state: string;
  tone: AgendaTone;
  action: string;
  href: string;
}

const STATUS_PICKUP: Record<string, { label: string; tone: AgendaTone }> = {
  pending: { label: 'Da confermare', tone: 'warning' },
  confirmed: { label: 'Confermato', tone: 'expected' },
  in_production: { label: 'In produzione', tone: 'expected' },
  ready: { label: 'Pronto', tone: 'ok' },
};

export function buildAgenda(f: TodayFacts, moment: DayMoment): AgendaRow[] {
  const rows: AgendaRow[] = [];
  for (const o of deliveriesToday(f)) {
    rows.push({
      key: `d-${o.id}`, when: o.expectedDate === f.today ? 'oggi' : `dal ${dateIt(o.expectedDate!)}`, sortKey: '00',
      what: `Consegna ${o.supplierName} · ${o.lines} righe`, state: FACT_LABELS.expected, tone: 'expected', action: 'Ricevi', href: `/receipts/new?order=${o.id}`,
    });
  }
  for (const o of f.partialOrders) {
    rows.push({ key: `pa-${o.id}`, when: 'oggi', sortKey: '00', what: `Resto della consegna ${o.supplierName}`, state: 'Parziale', tone: 'warning', action: 'Apri l’ordine', href: `/orders/${o.id}` });
  }
  for (const p of todayPickups(f)) {
    const st = STATUS_PICKUP[p.status] ?? { label: p.status, tone: 'muted' as AgendaTone };
    rows.push({
      key: `p-${p.id}`, when: hhmm(p.pickupTime) ?? 'oggi', sortKey: hhmm(p.pickupTime) ?? '00',
      what: `Ritiro · ${p.customerName} · ${p.pieces} pz`, state: st.label, tone: st.tone, action: 'Consegna e vendi', href: '/customers',
    });
  }
  for (const o of f.undeliveredOrders) {
    const failed = o.outcome === 'failed';
    // P2: l'esito «manuale» compariva come «Invio da verificare»: ora la stessa etichetta del dettaglio ordine.
    const copy = DISPATCH_COPY[dispatchState(o.outcome as DispatchOutcome | null)];
    rows.push({
      key: `u-${o.id}`, when: 'oggi', sortKey: '00', what: `Ordine ${o.supplierName} · invio`,
      state: copy.label, tone: failed ? 'danger' : 'warning',
      action: failed ? 'Riprova invio' : 'Apri l’ordine', href: `/orders/${o.id}`,
    });
  }
  if (f.todayPlan && f.todayPlan.status !== 'completed') {
    rows.push({ key: 'plan', when: 'oggi', sortKey: '00', what: `Produzione di oggi · ${f.todayPlan.items} ricette`, state: f.todayPlan.status === 'in_progress' ? 'In corso' : 'Bozza', tone: 'muted', action: 'Apri il piano', href: `/production/${f.todayPlan.id}` });
  }
  if (f.leftoverProducts > 0) {
    rows.push({
      key: 'close', when: 'stasera', sortKey: '99', what: `Chiusura banco · ${f.leftoverProducts} prodott${f.leftoverProducts === 1 ? 'o' : 'i'}`,
      state: moment === 'sera' ? 'Da fare adesso' : 'Da fare stasera', tone: moment === 'sera' ? 'warning' : 'muted', action: 'Apri', href: '/banco/chiusura',
    });
  }
  return rows.sort((a, b) => a.sortKey.localeCompare(b.sortKey));
}

export interface DispatchAttention {
  state: Exclude<DispatchState, 'delivered'>;
  severity: 'red' | 'amber';
  /** «2 invii non riusciti», «1 da inviare a mano»: parole solo da `DISPATCH_COPY`. */
  text: string;
  detail: string;
  href: string;
}

/**
 * P2 round 2: l'avviso «Richiede attenzione» di Oggi per gli ordini inviati senza
 * recapito attestato. Un avviso PER ESITO (non riuscito → da verificare → a mano),
 * ognuno con le parole di `DISPATCH_COPY`: mai «a mano o da verificare» quando c'è
 * un solo esito, mai una frase d'invio costruita qui.
 */
export function dispatchAttention(
  orders: ReadonlyArray<{ orderId: string; supplierName: string; dispatchOutcome: string | null }>,
): DispatchAttention[] {
  const order: DispatchAttention['state'][] = ['failed', 'pending', 'manual'];
  const out: DispatchAttention[] = [];
  for (const state of order) {
    const group = orders.filter((o) => dispatchState(o.dispatchOutcome as DispatchOutcome | null) === state);
    if (group.length === 0) continue;
    out.push({
      state,
      severity: state === 'failed' ? 'red' : 'amber',
      text: dispatchCountPhrase(state, group.length),
      detail: group.map((o) => o.supplierName).slice(0, 3).join(', '),
      href: group.length === 1 ? `/orders/${group[0].orderId}` : '/orders',
    });
  }
  return out;
}

// ── P8 round 3 ───────────────────────────────────────────────────────────────

/**
 * Fonti da cui `nextThing` può trarre la proposta (con le chiavi delle letture di Oggi).
 * L'indicatore di «Prossima cosa» le dichiara TUTTE: i documenti concorrono alla priorità
 * del titolare, quindi una proposta con i documenti non letti non si mostra «ok».
 */
export const NEXT_THING_SOURCES = ['summary', 'openOrders', 'plans', 'customerOrders', 'finishedGoods', 'documents'] as const;

/**
 * Azione suggerita per i ritiri di domani. `plan` («Pianifica la produzione») solo se è
 * VERO che oggi non c'è un piano: con il riepilogo non letto si propone di verificare gli
 * ordini, mai un'azione derivata da un'assenza presunta.
 */
export function tomorrowPickupSuggestion(o: {
  ordersTomorrow: number;
  todayPlan: unknown | null;
  todayPlanKnown: boolean;
}): 'plan' | 'check' | null {
  if (o.ordersTomorrow === 0) return null;
  if (!o.todayPlan && o.todayPlanKnown) return 'plan';
  return 'check';
}
