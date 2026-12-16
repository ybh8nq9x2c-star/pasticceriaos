// =============================================================================
// modules/production/pickup-coverage.ts — «Ho coperto tutti i ritiri di domani mattina?» PURO e testato.
//
// UNA ripartizione derivata, la stessa in chat, nell'app e nell'anteprima della simulazione, letta da ciò che
// il gestionale registra già (nessuno schema nuovo):
//   pianificato  dosi del piano del giorno × pezzi per dose (resa della ricetta in pezzi);
//   prodotto     pezzi caricati a banco DAL piano (movimenti production_output del piano: l'ottenuto dichiarato);
//   destinato    pezzi delle prenotazioni del giorno non annullate e non ancora ritirate;
//   pronto       di questi, le prenotazioni segnate «Pronto» al banco;
//   ritirato     prenotazioni consegnate.
// Oggi si parte dal banco al netto di vendite, scarti e consegne dubbie. Negli altri giorni dal prodotto del
// piano. Solo per la previsione si aggiungono le dosi non ancora sfornate. I ritiri prendono i pezzi in ordine
// di fascia (prima i già ritirati, poi l'orario, quelli senza orario per ultimi): una fascia non coperta dice
// quanti pezzi mancano, MAI a quale cliente toglierli. Libero per il banco = disponibile − destinato − ritirato,
// mai negativo: un pezzo destinato a un cliente non è anche libero. Un piano salvato non rende pronta una
// prenotazione: «pronto» viene solo dallo stato segnato al banco. I ritiri parziali non sono registrabili (una
// prenotazione si ritira per intero). Una voce senza ricetta non si conta: si elenca, con la sua quantità.
// Una ricetta senza resa in pezzi lascia la copertura indeterminata, mai zero.
// =============================================================================

import type { CustomerOrderStatus } from '@/lib/database.types';
import { doseSum } from './doses';
import { pieceName, type SimResult, type SimWorld } from './simulation';

export interface CoverageOrder {
  id: string;
  customerName: string;
  /** 'HH:MM' o 'HH:MM:SS'; null = senza orario. */
  pickupTime: string | null;
  status: CustomerOrderStatus;
  items: { id: string | null; recipeId: string | null; description: string; quantity: number }[];
}

export interface CoverageRecipe { id: string; name: string; piecesPerBatch: number | null }
export interface CoveragePlanItem { recipeId: string; batches: number; postedBatches: number }

/** Saldo letto oggi. La sfornata in anteprima aggiunge solo la differenza rispetto a quella già registrata. */
export type CoverageCounter = Record<string, { onHand: number; unverifiedDeliveries: number; produced: number }>;

/** I ritiri aperti impegnano solo i pezzi già entrati a banco. La produzione prevista resta separata.
 * Se ci sono consegne da verificare usiamo il saldo più prudente, come per la vendita rapida. */
export function counterReservation(onHand: number, reserved: number, unverifiedDeliveries: number) {
  const usable = Math.max(0, onHand - unverifiedDeliveries);
  const reservedNow = Math.min(usable, reserved);
  return {
    onHand, reserved, reservedNow, missing: reserved - reservedNow, free: usable - reservedNow,
    maxFree: Math.max(0, onHand - reserved), uncertain: unverifiedDeliveries > 0,
  };
}

export type CounterReservation = ReturnType<typeof counterReservation>;

export interface CoverageInput {
  date: string;
  /** Ultima fascia compresa ('HH:MM'); null = tutto il giorno. */
  until: string | null;
  orders: readonly CoverageOrder[];
  plan: { id: string; status: string; items: readonly CoveragePlanItem[] } | null;
  recipes: readonly CoverageRecipe[];
  /** Pezzi caricati a banco dal piano, per ricetta (movimenti production_output del piano). */
  produced: Readonly<Record<string, number>>;
  /** Assente negli altri giorni, null se non si è potuto leggere il banco di oggi. */
  counter?: CoverageCounter | null;
  /** Solo queste ricette; assente = tutte quelle prenotate. */
  recipeIds?: readonly string[] | null;
}

export interface SlotCustomer { orderId: string; name: string; quantity: number; status: CustomerOrderStatus }

export interface CoverageSlot {
  /** 'HH:MM'; null = senza orario. */
  time: string | null;
  customers: SlotCustomer[];
  /** Pezzi prenotati nella fascia (annullate escluse, ritirate comprese). */
  booked: number;
  /** null = resa sconosciuta: non si sa. */
  covered: number | null;
  missing: number | null;
  inWindow: boolean;
}

export interface ProductCoverage {
  recipeId: string;
  recipeName: string;
  piecesPerBatch: number | null;
  planBatches: number;
  planned: number | null;
  produced: number;
  available: number | null;
  counter?: CounterReservation & { toProduce: number | null };
  counterUnavailable?: boolean;
  destined: number;
  /** Pezzi di prenotazioni ancora «da confermare» (dentro `destined`). */
  pending: number;
  ready: number;
  delivered: number;
  slots: CoverageSlot[];
  window: { booked: number; missing: number | null };
  later: { booked: number; missing: number | null };
  noTime: { booked: number; missing: number | null };
  missing: number | null;
  free: number | null;
  /** Dosi da aggiungere per coprire la finestra chiesta; null se non si sa quanti pezzi escono da una dose. */
  extraBatches: number | null;
  /** Con le dosi in più: pezzi liberi per il banco e pezzi ancora mancanti nel giorno. */
  afterExtra: { free: number; missing: number } | null;
}

export interface PickupCoverage {
  date: string;
  until: string | null;
  planStatus: string | null;
  products: ProductCoverage[];
  unlinked: { orderId: string; itemId: string | null; customerName: string; time: string | null; description: string; quantity: number }[];
  cancelled: { customerName: string; time: string | null; pieces: number }[];
  verdict: 'covered' | 'short' | 'unknown' | 'none';
}

const hhmm = (t: string | null): string | null => (t ? t.slice(0, 5) : null);
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

interface Allocation { covered: number[]; missing: number[]; free: number }

/** Prima i ritirati (hanno già preso i loro pezzi), poi le fasce in ordine: chi viene prima è servito prima. */
export function allocate(available: number, slots: readonly { open: number; delivered: number }[]): Allocation {
  let remaining = Math.max(0, available - sum(slots.map((s) => s.delivered)));
  const covered: number[] = [];
  const missing: number[] = [];
  for (const s of slots) {
    const take = Math.min(remaining, s.open);
    remaining -= take;
    covered.push(s.delivered + take);
    missing.push(s.open - take);
  }
  return { covered, missing, free: remaining };
}

export interface PickupGroups {
  /** Per ricetta, le fasce ('HH:MM', '~' = senza orario) con i clienti non annullati. */
  slotsBy: Map<string, Map<string, SlotCustomer[]>>;
  unlinked: PickupCoverage['unlinked'];
  cancelled: PickupCoverage['cancelled'];
}

/**
 * Il raggruppamento dei ritiri, uno solo per la copertura dal piano e per i pezzi liberi al banco
 * (modules/sales/counter-availability.ts): annullate fuori, voci senza ricetta elencate e mai contate, lo stesso
 * cliente nella stessa fascia sommato.
 */
export function groupPickups(orders: readonly CoverageOrder[], only: ReadonlySet<string> | null = null): PickupGroups {
  const slotsBy = new Map<string, Map<string, SlotCustomer[]>>();
  const unlinked: PickupCoverage['unlinked'] = [];
  const cancelled: PickupCoverage['cancelled'] = [];

  for (const o of orders) {
    const time = hhmm(o.pickupTime);
    const items = o.items.filter((i) => Number(i.quantity) > 0 && (!only || !i.recipeId || only.has(i.recipeId)));
    if (o.status === 'cancelled') {
      const pieces = sum(items.map((i) => Number(i.quantity)));
      if (pieces > 0) cancelled.push({ customerName: o.customerName, time, pieces });
      continue;
    }
    for (const it of items) {
      if (!it.recipeId) {
        // Una voce già ritirata resta nello storico, ma non richiede più una riserva o una ricetta per il piano.
        if (o.status !== 'delivered') unlinked.push({ orderId: o.id, itemId: it.id, customerName: o.customerName, time, description: it.description, quantity: Number(it.quantity) });
        continue;
      }
      const byTime = slotsBy.get(it.recipeId) ?? new Map<string, SlotCustomer[]>();
      const key = time ?? '~';
      const list = byTime.get(key) ?? [];
      const same = list.find((c) => c.orderId === o.id);
      if (same) same.quantity += Number(it.quantity);
      else list.push({ orderId: o.id, name: o.customerName, quantity: Number(it.quantity), status: o.status });
      byTime.set(key, list);
      slotsBy.set(it.recipeId, byTime);
    }
  }
  return { slotsBy, unlinked, cancelled };
}

/** Le fasce di una ricetta in ordine di orario (senza orario per ultime), con prenotato, ritirato e ancora aperto. */
export function orderedSlots(byTime: ReadonlyMap<string, SlotCustomer[]>) {
  return [...byTime.entries()]
    // Ordine dei codici HH:MM. localeCompare può anteporre «~» agli orari.
    .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([key, customers]) => {
      const time = key === '~' ? null : key;
      const delivered = sum(customers.filter((c) => c.status === 'delivered').map((c) => c.quantity));
      const booked = sum(customers.map((c) => c.quantity));
      return { time, customers, booked, delivered, open: booked - delivered };
    });
}

export function pickupCoverage(input: CoverageInput): PickupCoverage {
  const until = hhmm(input.until);
  const recipes = new Map(input.recipes.map((r) => [r.id, r]));
  const { slotsBy, unlinked, cancelled } = groupPickups(input.orders, input.recipeIds ? new Set(input.recipeIds) : null);

  const inWindow = (time: string | null) => until === null || (time !== null && time <= until);
  const products: ProductCoverage[] = [];
  for (const [recipeId, byTime] of slotsBy) {
    const recipe = recipes.get(recipeId);
    const perBatch = recipe?.piecesPerBatch && recipe.piecesPerBatch > 0 ? recipe.piecesPerBatch : null;
    const planItem = input.plan?.items.find((i) => i.recipeId === recipeId) ?? null;
    const planBatches = planItem?.batches ?? 0;
    const posted = Math.min(planItem?.postedBatches ?? 0, planBatches);
    // Una sfornata con resa dichiarata zero consuma la dose e non genera alcun movimento di carico.
    const produced = input.produced[recipeId] ?? 0;
    const planned = perBatch !== null ? planBatches * perBatch : null;
    const raw = orderedSlots(byTime);
    const reserved = sum(raw.map((s) => s.open));
    const delivered = sum(raw.map((s) => s.delivered));
    const stock = input.counter?.[recipeId];
    const onHand = stock ? stock.onHand + produced - stock.produced : 0;
    const remainingBatches = doseSum(planBatches - posted);
    const toProduce = perBatch !== null ? Number((remainingBatches * perBatch).toFixed(8)) : null;
    const counter = stock ? { ...counterReservation(onHand, reserved, stock.unverifiedDeliveries), toProduce } : undefined;
    const counterUnavailable = input.counter !== undefined && !stock;
    // allocate considera già serviti i consegnati. Li includiamo una volta nel totale da ripartire
    // perché il saldo disponibile è già al netto della loro vendita o della riserva prudenziale.
    const base = counter ? counter.reservedNow + counter.free + delivered : produced;
    const available = toProduce !== null && !counterUnavailable ? base + toProduce : null;
    const now = available !== null ? allocate(available, raw) : null;
    const slots: CoverageSlot[] = raw.map((s, i) => ({
      time: s.time, customers: s.customers, booked: s.booked,
      covered: now ? now.covered[i] : null, missing: now ? now.missing[i] : null, inWindow: inWindow(s.time),
    }));
    const part = (pick: (s: CoverageSlot) => boolean) => {
      const chosen = slots.filter(pick);
      return { booked: sum(chosen.map((s) => s.booked)), missing: now ? sum(chosen.map((s) => s.missing ?? 0)) : null };
    };
    const window = part((s) => s.inWindow);
    const all = raw.flatMap((s) => s.customers);
    const of = (status: CustomerOrderStatus) => sum(all.filter((c) => c.status === status).map((c) => c.quantity));
    // Come cover_customer_order (131), una frazione sufficiente resta tale.
    // Se mancano pezzi, prima si completa la dose parziale ancora da sfornare.
    const extraBatches = perBatch !== null && window.missing !== null
      ? window.missing > 0 ? doseSum(Math.ceil(remainingBatches + window.missing / perBatch - 1e-10) - remainingBatches) : 0
      : null;
    const after = perBatch !== null && available !== null && extraBatches !== null ? allocate(available + extraBatches * perBatch, raw) : null;
    products.push({
      recipeId, recipeName: recipe?.name ?? 'Ricetta senza nome', piecesPerBatch: perBatch, planBatches, planned, produced, available,
      ...(counter ? { counter } : counterUnavailable ? { counterUnavailable } : {}),
      destined: reserved,
      pending: of('pending'), ready: of('ready'), delivered: of('delivered'),
      slots, window,
      later: part((s) => until !== null && s.time !== null && s.time > until),
      noTime: part((s) => s.time === null),
      missing: now ? sum(now.missing) : null,
      free: now ? now.free : null,
      extraBatches,
      afterExtra: after ? { free: after.free, missing: sum(after.missing) } : null,
    });
  }
  products.sort((a, b) => b.window.booked - a.window.booked || a.recipeName.localeCompare(b.recipeName, 'it'));

  const inScope = products.filter((p) => p.window.booked > 0);
  const unlinkedInScope = unlinked.filter((u) => inWindow(u.time));
  const verdict: PickupCoverage['verdict'] = inScope.length === 0 && unlinkedInScope.length === 0 ? 'none'
    : inScope.some((p) => (p.window.missing ?? 0) > 0) ? 'short'
      : inScope.some((p) => p.window.missing === null) || unlinkedInScope.length > 0 ? 'unknown'
        : 'covered';
  return { date: input.date, until, planStatus: input.plan?.status ?? null, products, unlinked, cancelled, verdict };
}

// ── Frasi (le stesse in chat e nell'app) ─────────────────────────────────────

/** Mattina = ritiri fino a mezzogiorno compreso: lo dice ogni risposta che la usa. */
export const MORNING_UNTIL = '12:00';

const fmt = (n: number) => n.toLocaleString('it-IT', { maximumFractionDigits: 4 });
/** '09:00' → «9», '09:30' → «9:30». */
export const hourLabel = (t: string) => { const [h, m] = t.split(':'); return m === '00' ? String(Number(h)) : `${Number(h)}:${m}`; };
/** Concordanza del nome del prodotto: «brioche prenotate», «cornetti prenotati». */
const ending = (name: string) => (/i$/u.test(pieceName(name, 2).split(' ')[0]) ? 'i' : 'e');
const dosesText = (n: number) => `${fmt(n)} ${n === 1 ? 'dose' : 'dosi'}`;

const STATUS_NOTE: Partial<Record<CustomerOrderStatus, string>> = {
  pending: 'da confermare', in_production: 'in produzione', ready: 'pronta', delivered: 'ritirata',
};

function slotLine(s: CoverageSlot): string {
  const who = s.customers.map((c) => `${c.name} ${fmt(c.quantity)}${STATUS_NOTE[c.status] ? `, ${STATUS_NOTE[c.status]}` : ''}`).join(' + ');
  const allDelivered = s.customers.every((c) => c.status === 'delivered');
  const tail = s.missing === null ? ''
    : s.missing > 0 ? ` · ne mancano ${fmt(s.missing)}${s.customers.length > 1 ? ` su ${fmt(s.booked)}` : ''}`
      : allDelivered ? '' : ' · coperto';
  return `• ${s.time ?? 'senza orario'} ${who}${tail}`;
}

export interface CoverageOffer {
  /** ≤ 20 caratteri: il limite dei pulsanti di WhatsApp. */
  label: string;
  planDate: string;
  existing: 'replace' | null;
  items: { recipeId: string; recipeName: string; batchCount: number; piecesPerBatch: number; line: string }[];
}

export interface CoverageAnswer { headline: string; lines: string[]; offer: CoverageOffer | null }

function balanceLine(p: ProductCoverage): string {
  const b = p.counter;
  if (!b) return '';
  const free = b.free < b.maxFree ? `da ${fmt(b.free)} a ${fmt(b.maxFree)}` : fmt(b.free);
  const note = b.uncertain ? ' Verifica le consegne senza vendita. Per i ritiri considero solo i pezzi certi.' : '';
  const short = b.missing > 0 && b.missing !== p.window.missing
    ? ` Al momento ${b.missing === 1 ? 'manca' : 'mancano'} ${fmt(b.missing)} ${b.missing === 1 ? 'pezzo' : 'pezzi'} per i ritiri di oggi.`
    : '';
  const held = b.reserved > 0 ? ` Riservati ${fmt(b.reservedNow)} su ${fmt(b.reserved)}.` : '';
  return ` A banco ${fmt(b.onHand)} · per i ritiri ${fmt(b.reserved)} · liberi ora ${free}.${held}${short}${note}`;
}

/** La risposta completa: per prodotto, le fasce in ordine, gli stati distinti, ciò che non è contato e l'offerta. */
export function coverageAnswer(c: PickupCoverage, dayLabel: (iso: string) => string): CoverageAnswer {
  const day = dayLabel(c.date);
  const scope = c.until ? `, fino alle ${hourLabel(c.until)}` : '';
  if (c.verdict === 'none') {
    return { headline: `Nessun ritiro prenotato per ${day}${scope}`, lines: c.cancelled.length > 0 ? [cancelledLine(c)] : [], offer: null };
  }
  const projection = !c.products.some(p => p.counter) ? 'dal piano'
    : c.products.some(p => (p.counter?.toProduce ?? 0) > 0) ? 'a fine piano' : 'con i pezzi a banco';
  const headline = `Ritiri di ${day}${scope}: ${c.verdict === 'covered' ? 'tutti coperti ' + projection : c.verdict === 'short' ? 'non tutti coperti ' + projection : 'non posso dire se sono tutti coperti'}`;
  const lines: string[] = [];
  for (const p of c.products.filter((x) => x.window.booked > 0 || x.later.booked > 0 || x.noTime.booked > 0)) {
    const e = ending(p.recipeName);
    const many = (n: number) => pieceName(p.recipeName, n);
    if (p.counterUnavailable) {
      lines.push(`${p.recipeName}: non riesco a leggere il banco. Non so quanti pezzi sono liberi o se bastano per i ritiri.`);
      continue;
    }
    const b = p.counter;
    const balance = balanceLine(p);
    if (p.piecesPerBatch === null) {
      lines.push(`${p.recipeName}: ${fmt(p.window.booked)} prenotat${e}, ma non so quant${e} ${many(2)} escono da una dose: completa la resa in pezzi della ricetta.${balance}`);
      continue;
    }
    const inPlan = c.planStatus === null ? 'nessun piano per quel giorno'
      : `${fmt(p.planned ?? 0)} nel piano (${dosesText(p.planBatches)} da ${fmt(p.piecesPerBatch)})${p.produced > 0 ? `, ${fmt(p.produced)} già sfornat${e}` : ''}`;
    // In bozza (o senza piano) i pezzi che mancano si pianificano; da piano confermato, in corso o sfornato mancano e basta.
    const verdict = (p.window.missing ?? 0) > 0
      ? (c.planStatus === null || c.planStatus === 'draft'
        ? `Restano da pianificare ${fmt(p.window.missing!)} ${many(p.window.missing!)}.`
        : `Ne mancano ${fmt(p.window.missing!)}.`)
      : b ? `Copert${e}${(b.toProduce ?? 0) > 0 ? ' a fine piano' + (p.free ? `, con ${fmt(p.free)} in più` : '') : ''}.`
        : `Copert${e}${(p.free ?? 0) > 0 ? `: ${fmt(p.free!)} in più che puoi destinare al banco` : ''}.`;
    lines.push(`${p.recipeName}: ${fmt(p.window.booked)} prenotat${e}, ${inPlan}. ${verdict}${balance}`);
    for (const s of p.slots.filter((x) => x.inWindow && x.time !== null).slice(0, 12)) lines.push(slotLine(s));
    if (p.later.booked > 0) {
      const later = p.slots.filter((s) => c.until !== null && s.time !== null && s.time > c.until);
      const who = later.length === 1 && later[0].customers.length === 1 ? ` (${later[0].customers[0].name} alle ${later[0].time})` : ` (${later.length} fasce)`;
      lines.push(`Dopo le ${hourLabel(c.until!)}: altr${e} ${fmt(p.later.booked)} prenotat${e}${who}${(p.later.missing ?? 0) > 0 ? `: ne mancano ${fmt(p.later.missing!)}` : `: copert${e}`}.`);
    }
    if (p.noTime.booked > 0) {
      lines.push(`Senza orario: ${fmt(p.noTime.booked)} prenotat${e}${(p.noTime.missing ?? 0) > 0 ? `: ne mancano ${fmt(p.noTime.missing!)}` : `: copert${e}`}.`);
    }
    lines.push(`Pianificat${e} ${fmt(p.planned ?? 0)} · prodott${e} ${fmt(p.produced)} · destinat${e} ai ritiri ${fmt(p.destined)}${p.pending > 0 ? ` (${fmt(p.pending)} da confermare)` : ''} · pront${e} ${fmt(p.ready)} · ritirat${e} ${fmt(p.delivered)}.`);
  }
  if (c.cancelled.length > 0) lines.push(cancelledLine(c));
  for (const u of c.unlinked.slice(0, 5)) {
    lines.push(`Non contata: «${u.description}» di ${u.customerName} (${fmt(u.quantity)}${u.time ? `, alle ${u.time}` : ''}): non è collegata a una ricetta.`);
  }
  lines.push('Un piano salvato non rende pronte le prenotazioni: si segnano pronte al banco. I ritiri parziali non si registrano.');
  return { headline, lines, offer: offerOf(c) };
}

function cancelledLine(c: PickupCoverage): string {
  const n = c.cancelled.length;
  return `Non contat${n === 1 ? 'a' : 'e'}: ${n} prenotazion${n === 1 ? 'e annullata' : 'i annullate'} (${c.cancelled.slice(0, 3).map((x) => `${x.customerName}, ${fmt(x.pieces)}`).join('; ')}).`;
}

/** «Simula 1 dose in più»: il piano intero con le dosi assolute (un piano cambiato nel frattempo non si somma due volte). */
function offerOf(c: PickupCoverage): CoverageOffer | null {
  if (c.planStatus !== null && c.planStatus !== 'draft') return null;
  const short = c.products.filter((p) => p.piecesPerBatch !== null && (p.extraBatches ?? 0) > 0).slice(0, 5);
  if (short.length === 0) return null;
  const items = short.map((p) => ({
    recipeId: p.recipeId, recipeName: p.recipeName, batchCount: doseSum(p.planBatches + p.extraBatches!), piecesPerBatch: p.piecesPerBatch!,
    line: `${dosesText(p.extraBatches!)} in più per i ritiri`,
  }));
  const one = short.length === 1 ? short[0].extraBatches! : null;
  const label = one === null ? 'Simula dosi in più' : Number.isInteger(one) && one < 10 ? `Simula ${dosesText(one)} in più` : `Simula +${fmt(one)} dosi`;
  return { label, planDate: c.date, existing: c.planStatus === null ? null : 'replace', items };
}

/** Nell'anteprima della simulazione: i ritiri di quel giorno con le dosi simulate, una riga per prodotto. */
export function simulationPickupLines(c: PickupCoverage, dayLabel: (iso: string) => string): string[] {
  const day = dayLabel(c.date);
  const products = c.products.filter((p) => p.window.booked > 0);
  const lines = products.map((p) => {
    const lead = products.length === 1 ? `Ritiri di ${day}: ` : `Ritiri di ${day} · ${p.recipeName}: `;
    const e = ending(p.recipeName);
    const booked = `${fmt(p.window.booked)} ${pieceName(p.recipeName, p.window.booked)} prenotat${e}`;
    if (p.counterUnavailable) return `${lead}${booked}. Non riesco a leggere il banco per verificarne la copertura.`;
    if (p.available === null || p.missing === null) return `${lead}${booked}, ma non so quant${e} ${pieceName(p.recipeName, 2)} escono da una dose.`;
    if (p.missing === 0) {
      return `${lead}${booked}, copert${e}; ${(p.free ?? 0) > 0 ? `con ${fmt(p.available)} ne restano ${fmt(p.free!)} che puoi destinare al banco` : 'nessun pezzo in più per il banco'}.`;
    }
    const shortSlots = p.slots.filter((s) => (s.missing ?? 0) > 0);
    const first = shortSlots[0];
    const where = shortSlots.length === 1
      ? first.customers.length === 1
        ? `per il ritiro ${first.time ? `delle ${first.time} ` : 'senza orario '}(${first.customers[0].name})`
        : `per i ritiri ${first.time ? `delle ${first.time}` : 'senza orario'} (${first.customers.length} clienti)`
      : `dai ritiri ${first.time ? `delle ${first.time}` : 'senza orario'} in poi`;
    return `${lead}${booked}; con ${fmt(p.available)} ne mancano ${fmt(p.missing)} ${where}.`;
  });
  if (c.unlinked.length > 0) {
    lines.push(`Ritiri di ${day}: ${c.unlinked.length === 1 ? '1 voce senza ricetta non contata' : `${c.unlinked.length} voci senza ricetta non contate`} (${c.unlinked.slice(0, 2).map((u) => `«${u.description}», ${fmt(u.quantity)}`).join('; ')}).`);
  }
  return lines;
}

/**
 * I ritiri del giorno simulato con le dosi della simulazione: tutto il giorno, solo le ricette simulate. Le dosi
 * già postate e i pezzi già caricati restano quelli del piano registrato.
 */
export function simulationPickups(world: SimWorld, result: SimResult): PickupCoverage | null {
  if (!world.pickups || world.pickups.orders.length === 0) return null;
  const { orders, produced, posted } = world.pickups;
  return pickupCoverage({
    date: world.date, until: null, orders, produced, counter: world.pickups.counter,
    plan: { id: world.plan?.id ?? 'simulazione', status: 'draft', items: result.lines.map((l) => ({ recipeId: l.recipeId, batches: l.batches, postedBatches: posted[l.recipeId] ?? 0 })) },
    recipes: result.lines.map((l) => ({ id: l.recipeId, name: l.recipeName, piecesPerBatch: l.piecesPerBatch })),
    recipeIds: result.lines.map((l) => l.recipeId),
  });
}
