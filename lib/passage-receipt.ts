// =============================================================================
// lib/passage-receipt.ts — V5 «ricevuta di passaggio» (PB-01, principi 1 e 7)
//
// Dopo ogni passaggio chiave (ricevimento, prenotazione → piano, prenotazione →
// consegna, piano → esito, vendita) la stessa ricevuta dice:
//   * CHI ha confermato COSA e quando;
//   * l'EFFETTO (cosa è entrato / uscito / cambiato);
//   * il RESIDUO (cosa resta aperto, o «niente in sospeso»);
//   * la PROSSIMA AZIONE, con il link.
// Modello puro e testato; il rendering è components/shared/PassageReceipt.tsx.
// Niente cifra inventata: un dato che non si conosce si dichiara come tale.
// =============================================================================

import type { UnitOfMeasure } from './database.types';
import { FACT_LABELS } from './fact-state';
import { formatQuantityFull } from './units';

export type PassageKind = 'receipt' | 'booking_to_plan' | 'booking_delivery' | 'plan_outcome' | 'sale' | 'booking_created';
export type PassageTone = 'success' | 'warning' | 'info';

export interface PassageFact {
  label: string;
  value: string;
  tone?: 'ok' | 'warn' | 'muted';
}

export interface PassageAction {
  label: string;
  href: string;
}

export interface PassageReceiptModel {
  kind: PassageKind;
  tone: PassageTone;
  title: string;
  /** «Confermato da te · oggi alle 07:43»; null se non registrato. */
  confirmedBy: string | null;
  facts: PassageFact[];
  /** null = niente in sospeso (lo si dice esplicitamente nel rendering). */
  residual: string | null;
  next: PassageAction | null;
  secondary: PassageAction[];
}

const TZ = 'Europe/Rome';
// Pezzi e quantità vendute; le misure del ricevimento vanno per intero (formatQuantityFull).
const fmtQ = (n: number) => n.toLocaleString('it-IT', { maximumFractionDigits: 3 });
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function dayKey(d: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

/** «oggi alle 07:43» · «ieri alle 18:10» · «24/11 alle 09:00» (ora di Roma). */
export function whenLabel(iso: string, now: Date): string {
  const d = new Date(iso);
  const time = new Intl.DateTimeFormat('it-IT', { timeZone: TZ, hour: '2-digit', minute: '2-digit' }).format(d);
  const k = dayKey(d);
  if (k === dayKey(now)) return `oggi alle ${time}`;
  if (k === dayKey(new Date(now.getTime() - 24 * 3600_000))) return `ieri alle ${time}`;
  const date = new Intl.DateTimeFormat('it-IT', { timeZone: TZ, day: '2-digit', month: '2-digit' }).format(d);
  return `${date} alle ${time}`;
}

/**
 * Chi ha confermato. Il sistema registra l'id utente (performed_by, created_by)
 * ma non i nomi dei colleghi: «da te» se coincide con la sessione, altrimenti
 * «da un altro utente dell'organizzazione». null = non registrato.
 */
export function actorLabel(actorId: string | null | undefined, sessionUserId: string): string | null {
  if (!actorId) return null;
  return actorId === sessionUserId ? 'da te' : "da un altro utente dell'organizzazione";
}

export function confirmedLine(verb: string, actor: string | null, atIso: string | null, now: Date): string | null {
  if (!atIso) return actor ? `${verb} ${actor}` : null;
  return actor ? `${verb} ${actor} · ${whenLabel(atIso, now)}` : `${verb} · ${whenLabel(atIso, now)} · autore non registrato`;
}

// ── 1) Ricevimento ───────────────────────────────────────────────────────────

export interface ReceiptPassageLine {
  name: string;
  openReason?: string | null;
  qtyExpected: number | null;
  qtyReceived: number;
  qtyPosted: number;
  unit: UnitOfMeasure;
  orderLineItemId: string | null;
}

export interface ReceiptPassageInput {
  receiptId: string;
  status: string;
  completedAt: string | null;
  purchaseOrderId: string | null;
  lines: ReceiptPassageLine[];
  /**
   * Residuo per riga d'ordine già calcolato con goods-receipts/review
   * `orderLineResidual` (tutte le sessioni); null = unità non convertibile.
   */
  orderResiduals: { name: string; stillToReceive: number | null; unit: UnitOfMeasure }[];
  actor: string | null;
  postedAt: string | null;
  ordersHref?: (orderId: string) => string;
  /** Da dove riparte la giornata (la home «Oggi»): a ricevimento chiuso si torna lì con un tocco. */
  homeHref?: string;
  /** Registro movimenti del workspace; assente = nessun link (es. fornitore). */
  movementsHref?: string;
  receiptHref: string;
}

/** null se nulla è ancora entrato a magazzino (la ricevuta nasce col carico). */
export function receiptPassage(input: ReceiptPassageInput, now: Date): PassageReceiptModel | null {
  const posted = input.lines.filter((l) => l.qtyPosted > 0);
  if (posted.length === 0) return null;
  const needsReview = (l: ReceiptPassageLine) => !!l.openReason && input.status !== 'cancelled' && input.status !== 'completed';
  const openLines = input.lines.filter(needsReview);
  const draftPending = input.lines.filter((l) => l.qtyReceived > l.qtyPosted && !needsReview(l));

  // residuo: per riga d'ordine se collegato, altrimenti atteso − registrato
  const openFromOrder = input.orderResiduals.filter((r) => r.stillToReceive === null || r.stillToReceive > 0);
  const openFree = input.lines.filter(
    (l) => !l.orderLineItemId && l.qtyExpected !== null && l.qtyPosted < l.qtyExpected && !needsReview(l),
  );
  const openCount = openFromOrder.length + openFree.length;
  const unknown = openFromOrder.filter((r) => r.stillToReceive === null).length;

  const enteredValue = posted
    .slice(0, 3)
    .map((l) => `${l.name} ${formatQuantityFull(l.qtyPosted)} ${l.unit}`)
    .join(' · ') + (posted.length > 3 ? ` · +${posted.length - 3}` : '');

  const residualParts: string[] = [];
  if (openLines.length > 0) {
    const label = FACT_LABELS.to_verify.toLocaleLowerCase('it');
    const names = openLines.slice(0, 2).map(l => l.name).join(', ');
    residualParts.push(`${plural(openLines.length, 'riga del DDT', 'righe del DDT')} ${label} · ${names}${openLines.length > 2 ? '…' : ''}`);
  }
  if (openCount > 0) {
    const sample = [
      ...openFromOrder.slice(0, 2).map((r) => (r.stillToReceive === null ? `${r.name} (unità da verificare)` : `${r.name} ${formatQuantityFull(r.stillToReceive)} ${r.unit}`)),
      ...openFree.slice(0, 2).map((l) => `${l.name} ${formatQuantityFull((l.qtyExpected ?? 0) - l.qtyPosted)} ${l.unit}`),
    ].slice(0, 2);
    residualParts.push(`${plural(openCount, 'riga resta', 'righe restano')} da ricevere: ${sample.join(', ')}${openCount > 2 ? '…' : ''}`);
  }
  if (draftPending.length > 0) {
    residualParts.push(`${plural(draftPending.length, 'riga in bozza non ancora', 'righe in bozza non ancora')} a magazzino`);
  }

  const facts: PassageFact[] = [
    { label: 'Entrato a magazzino', value: `${plural(posted.length, 'riga', 'righe')} · ${enteredValue}`, tone: 'ok' },
  ];
  if (input.purchaseOrderId) {
    facts.push({
      label: 'Ordine',
      value:
        unknown > 0
          ? 'avanzato · residuo da verificare (unità diversa dall’ordine)'
          : openCount > 0
            ? 'avanzato · parziale: il resto resta atteso'
            : 'evaso · tutte le righe ricevute',
      tone: openCount > 0 ? 'warn' : 'ok',
    });
  }

  const next: PassageAction | null = openLines.length > 0
    ? { label: 'Controlla le righe aperte', href: '#receipt-lines' }
    : draftPending.length > 0
      ? { label: 'Conferma le righe in bozza', href: `${input.receiptHref}#conferma` }
      : openCount > 0
        ? { label: 'Riprendi quando arriva il resto', href: input.receiptHref }
        : input.movementsHref
          ? { label: 'Vedi i movimenti del ricevimento', href: input.movementsHref }
          : null;

  const secondary: PassageAction[] = [];
  if (input.purchaseOrderId && input.ordersHref) secondary.push({ label: 'Apri l’ordine', href: input.ordersHref(input.purchaseOrderId) });
  if (input.homeHref && draftPending.length === 0) secondary.push({ label: 'Torna a Oggi', href: input.homeHref });

  return {
    kind: 'receipt',
    tone: residualParts.length > 0 ? 'warning' : 'success',
    title: openCount > 0 || openLines.length > 0 ? 'Ricevimento registrato · carico parziale' : 'Ricevimento registrato',
    confirmedBy: confirmedLine('Confermato', input.actor, input.postedAt ?? input.completedAt, now),
    facts,
    residual: residualParts.length > 0 ? residualParts.join(' · ') : null,
    next,
    secondary,
  };
}

// ── 2) Prenotazione → piano (nel form del piano, prima del salvataggio) ──────

export interface BookingForPlan {
  id: string;
  customerName: string;
  items: { recipeId: string | null; recipeName: string | null; description: string; quantity: number }[];
}
export interface PlanRowLite {
  key: number;
  recipeId: string;
  batchCount: string;
  notes: string;
}
export interface RecipeLite {
  id: string;
  name: string;
  basePortions: number;
  /** Pezzi per dose dalla resa in pezzi della ricetta (una crostata da 8 porzioni è UNA crostata). */
  piecesPerBatch?: number | null;
}

export interface BookingPlanOutcome {
  rows: PlanRowLite[];
  /** per ricetta: pezzi proposti dalle prenotazioni e cosa è successo nel piano */
  lines: { recipeId: string; recipeName: string; pieces: number; reservedNow: number; batches: number; outcome: 'inserted' | 'raised' | 'covered' }[];
  withoutYield: { name: string; missing: number }[];
  /** articoli senza ricetta: da pianificare a mano */
  manual: { customerName: string; description: string; quantity: number }[];
}

/**
 * «Aggiungi al piano» dalle prenotazioni: per ogni ricetta calcola le dosi
 * che coprono i pezzi prenotati ancora da produrre e dice se la riga è stata INSERITA, ALZATA o
 * era GIÀ COPERTA. Le personalizzate (senza ricetta) restano a mano, dichiarate.
 * Come nella copertura dei ritiri, le porzioni non sostituiscono la resa in pezzi.
 */
export function applyBookingsToPlan(
  bookings: BookingForPlan[],
  recipes: RecipeLite[],
  rows: PlanRowLite[],
  nextKey: () => number,
  reservations: readonly { recipeId: string; reservedNow: number }[] = [],
): BookingPlanOutcome {
  const held = new Map(reservations.map(r => [r.recipeId, r.reservedNow]));
  const pieces = new Map<string, number>();
  const manual: BookingPlanOutcome['manual'] = [];
  for (const b of bookings) {
    for (const it of b.items) {
      if (it.recipeId) pieces.set(it.recipeId, (pieces.get(it.recipeId) ?? 0) + it.quantity);
      else manual.push({ customerName: b.customerName, description: it.description, quantity: it.quantity });
    }
  }
  const next = rows.filter((r) => r.recipeId !== '').map((r) => ({ ...r }));
  const lines: BookingPlanOutcome['lines'] = [];
  const withoutYield: BookingPlanOutcome['withoutYield'] = [];
  for (const [recipeId, booked] of pieces) {
    // Una sola riserva per ricetta anche quando più clienti hanno ordinato lo stesso prodotto.
    const reservedNow = Math.min(booked, held.get(recipeId) ?? 0);
    const pz = booked - reservedNow;
    const recipe = recipes.find((r) => r.id === recipeId);
    if (pz === 0) {
      lines.push({ recipeId, recipeName: recipe?.name ?? 'Ricetta', pieces: booked, reservedNow, batches: 0, outcome: 'covered' });
      continue;
    }
    const perBatch = recipe?.piecesPerBatch;
    if (!perBatch || perBatch <= 0) {
      withoutYield.push({ name: recipe?.name ?? 'Ricetta non disponibile', missing: pz });
      continue;
    }
    const batches = Math.ceil(pz / perBatch);
    const existing = next.find((r) => r.recipeId === recipeId);
    let outcome: 'inserted' | 'raised' | 'covered';
    if (!existing) {
      next.push({ key: nextKey(), recipeId, batchCount: String(batches), notes: 'include ordini clienti' });
      outcome = 'inserted';
    } else if (perBatch > 0 && Number(existing.batchCount) * perBatch + 1e-9 >= pz) {
      outcome = 'covered';
    } else {
      existing.batchCount = String(batches);
      existing.notes = existing.notes || 'include ordini clienti';
      outcome = 'raised';
    }
    lines.push({ recipeId, recipeName: recipe?.name ?? 'Ricetta', pieces: booked, reservedNow, batches, outcome });
  }
  const finalRows = lines.some(l => l.outcome !== 'covered') ? next : rows;
  return { rows: finalRows, lines, manual, withoutYield };
}

export function bookingToPlanPassage(outcome: BookingPlanOutcome, bookingCount: number, now: Date): PassageReceiptModel {
  const inserted = outcome.lines.filter((l) => l.outcome === 'inserted');
  const raised = outcome.lines.filter((l) => l.outcome === 'raised');
  const covered = outcome.lines.filter((l) => l.outcome === 'covered');
  const describe = (ls: typeof outcome.lines) =>
    ls.map((l) => `${l.recipeName} ${l.pieces} pz${l.reservedNow ? ` (${fmtQ(l.reservedNow)} già a banco)` : ''} → ${plural(l.batches, 'dose', 'dosi')}`).join(' · ');
  const needsReview = !!(outcome.manual.length || outcome.withoutYield.length);
  const allReserved = covered.length > 0 && outcome.lines.every(l => l.batches === 0) && !needsReview;
  const facts: PassageFact[] = [
    { label: 'Proposto', value: `${plural(bookingCount, 'prenotazione', 'prenotazioni')} · ${describe(outcome.lines) || 'nessuna dose calcolata'}` },
  ];
  if (outcome.withoutYield.length) facts.push({
    label: 'Resa da verificare',
    value: outcome.withoutYield.map(l => `${l.name} · ${fmtQ(l.missing)} pz da produrre. Nessuna dose aggiunta.`).join(' '),
  });
  if (inserted.length > 0) facts.push({ label: 'Inserito', value: describe(inserted), tone: 'ok' });
  if (raised.length > 0) facts.push({ label: 'Alzato', value: describe(raised), tone: 'ok' });
  if (covered.length > 0) facts.push({ label: 'Già coperto', value: describe(covered), tone: 'muted' });
  return {
    kind: 'booking_to_plan',
    tone: needsReview ? 'warning' : 'info',
    title: allReserved ? 'Tutti i pezzi sono già riservati a banco'
      : needsReview ? 'Controlla i ritiri da pianificare a mano' : 'Prenotazioni portate nel piano · in bozza',
    confirmedBy: !inserted.length && !raised.length ? 'Nessuna dose aggiunta. Le righe della bozza restano invariate.'
      : `Aggiunto da te · ${whenLabel(now.toISOString(), now)} · il piano non è ancora salvato`,
    facts,
    residual:
      outcome.manual.length > 0
        ? `${plural(outcome.manual.length, 'articolo personalizzato', 'articoli personalizzati')} da pianificare a mano: ${outcome.manual
            .slice(0, 3)
            .map((m) => `${m.quantity}× ${m.description} (${m.customerName})`)
            .join(', ')}`
        : null,
    next: allReserved ? { label: 'Apri i ritiri al banco', href: '/banco#ritiri' }
      : { label: 'Controlla le dosi e crea il piano', href: '#piano-ricette' },
    secondary: [],
  };
}

// ── 3) Prenotazione → consegna ───────────────────────────────────────────────

export function bookingDeliveryPassage(
  input: { customerName: string; deliveredAt: string | null; itemsCount: number; unlinkedItems: number; actor: string | null },
  now: Date,
): PassageReceiptModel {
  return {
    kind: 'booking_delivery',
    tone: 'warning',
    title: `Ritiro di ${input.customerName} consegnato`,
    // customer_orders non registra chi/quando ha segnato la consegna: lo si dice.
    confirmedBy:
      confirmedLine('Segnato consegnato', input.actor, input.deliveredAt, now) ??
      'Consegna registrata sulla prenotazione · ora e autore non registrati',
    facts: [
      { label: 'Prenotazione', value: `chiusa · ${plural(input.itemsCount, 'riga', 'righe')}`, tone: 'ok' },
      { label: 'Banco', value: 'non ancora scalato: serve la vendita', tone: 'warn' },
    ],
    residual:
      input.unlinkedItems > 0
        ? `Vendita da registrare · ${plural(input.unlinkedItems, 'riga personalizzata', 'righe personalizzate')} senza ricetta: resteranno da collegare`
        : 'Vendita da registrare',
    next: { label: 'Registra la vendita qui sotto', href: '#registra-vendita' },
    secondary: [{ label: 'Non serve: torna alle prenotazioni (il consegnato resta)', href: '/customers' }],
  };
}

export function bookingCreatedPassage(
  input: { id: string; customerName: string; pickupDate: string; pickupTime: string | null; itemsCount: number; withRecipe: number; replayed: boolean; createdAt: string; actor: string | null },
  now: Date,
): PassageReceiptModel {
  const custom = input.itemsCount - input.withRecipe;
  const pickup = `${new Date(`${input.pickupDate}T00:00:00`).toLocaleDateString('it-IT', { weekday: 'short', day: '2-digit', month: '2-digit' })}${input.pickupTime ? ` ${input.pickupTime.slice(0, 5)}` : ''}`;
  return {
    kind: 'booking_created',
    tone: input.replayed ? 'info' : 'success',
    title: input.replayed ? `Prenotazione di ${input.customerName} già registrata` : `Prenotazione di ${input.customerName} registrata`,
    confirmedBy: confirmedLine('Registrata', input.actor, input.createdAt, now),
    facts: [
      { label: 'Ritiro', value: pickup },
      {
        label: 'Piano del giorno',
        value:
          input.withRecipe > 0
            ? `${plural(input.withRecipe, 'riga con ricetta proposta', 'righe con ricetta proposte')} al piano di quel giorno`
            : 'nessuna dose calcolata: niente da proporre al piano',
      },
      ...(input.replayed ? [{ label: 'Ritentativo', value: 'la richiesta era già arrivata: nessuna seconda prenotazione', tone: 'muted' as const }] : []),
    ],
    residual: custom > 0 ? `${plural(custom, 'articolo personalizzato', 'articoli personalizzati')} da pianificare a mano` : null,
    next: { label: 'Pianifica il giorno del ritiro', href: `/production/new?data=${input.pickupDate}` },
    secondary: [],
  };
}

// ── 4) Piano → esito (CompletionReportCard) ──────────────────────────────────

export interface PlanOutcomeInput {
  planId: string;
  completedAt: string | null;
  actor: string | null;
  consumedCount: number;
  selectedLot?: boolean;
  lotsUsed: number;
  untrackedCount: number;
  expiredSkipped: number;
  skipped: { recipeName: string; ingredientName: string }[];
  output: { recipeName: string; quantity: number; ingredientsComplete: boolean }[];
}

export function planOutcomePassage(input: PlanOutcomeInput, now: Date): PassageReceiptModel {
  const pieces = input.output.reduce((s, o) => s + o.quantity, 0);
  const facts: PassageFact[] = [
    {
      label: 'Scalato',
      value: `${plural(input.consumedCount, 'ingrediente', 'ingredienti')}${input.lotsUsed > 0 ? ` · ${plural(input.lotsUsed, 'lotto', 'lotti')}${input.selectedLot ? '' : ' FEFO'}` : ''}${
        input.untrackedCount > 0 ? ` · ${input.untrackedCount} con quota senza lotto` : ''
      }`,
      tone: 'ok',
    },
    { label: 'A banco', value: `${fmtQ(pieces)} pz · ${input.output.map((o) => `${o.recipeName} ${fmtQ(o.quantity)}`).join(' · ')}`, tone: 'ok' },
  ];
  if (input.expiredSkipped > 0) {
    facts.push({ label: 'Lotti scaduti', value: `${plural(input.expiredSkipped, 'lotto scaduto non usato', 'lotti scaduti non usati')}: restano in magazzino`, tone: 'warn' });
  }
  const residualParts: string[] = [];
  if (input.skipped.length > 0) {
    residualParts.push(
      `${plural(input.skipped.length, 'riga non scaricata', 'righe non scaricate')}: ${input.skipped
        .slice(0, 2)
        .map((s) => `${s.recipeName} · ${s.ingredientName}`)
        .join(', ')}${input.skipped.length > 2 ? '…' : ''}`,
    );
  }
  if (input.expiredSkipped > 0) residualParts.push('lotti scaduti da scartare o verificare');
  return {
    kind: 'plan_outcome',
    tone: input.skipped.length > 0 || input.expiredSkipped > 0 ? 'warning' : 'success',
    title: input.skipped.length > 0 ? 'Produzione registrata · scarico incompleto' : 'Produzione registrata',
    confirmedBy: confirmedLine('Confermata', input.actor, input.completedAt, now),
    facts,
    residual: residualParts.length > 0 ? residualParts.join(' · ') : null,
    next:
      input.skipped.length > 0
        ? { label: 'Correggi la ricetta e rettifica l’ingrediente', href: '#righe-saltate' }
        : input.expiredSkipped > 0
          ? { label: 'Rivedi i lotti scaduti', href: '/inventory/batches' }
          : { label: 'Vedi i movimenti del piano', href: '#movimenti-piano' },
    secondary: [],
  };
}

// ── 5) Vendita ───────────────────────────────────────────────────────────────

export interface SalePassageInput {
  saleId: string;
  externalSaleId: string;
  createdAt: string | null;
  actor: string | null;
  counted?: { productName: string; quantity: number }[];
  deducted: { productName: string; quantity: number; recipeName: string | null }[];
  unlinked: { productName: string; quantity: number }[];
  origin?: string | null;
}

export function salePassage(input: SalePassageInput, now: Date): PassageReceiptModel {
  const n = input.unlinked.length;
  const facts: PassageFact[] = [];
  if (input.origin) facts.push({ label: 'Origine', value: input.origin });
  if (input.counted?.length) facts.push({
    label: 'Già inclusi nella conta',
    value: input.counted.map(d => `${d.productName} ×${fmtQ(d.quantity)}`).join(' · '),
    tone: 'ok',
  });
  if (!input.counted?.length || input.deducted.length) facts.push({
    label: 'Banco scalato',
    value:
      input.deducted.length > 0
        ? input.deducted.map((d) => `${d.productName} ×${fmtQ(d.quantity)}${d.recipeName && d.recipeName !== d.productName ? ` (da «${d.recipeName}»)` : ''}`).join(' · ')
        : 'nessun prodotto',
    tone: input.deducted.length > 0 ? 'ok' : 'warn',
  });
  return {
    kind: 'sale',
    tone: n > 0 ? 'warning' : 'success',
    title: n > 0 ? `Vendita registrata, banco non scalato per ${plural(n, 'riga', 'righe')}` : input.counted?.length && !input.deducted.length ? 'Vendita registrata · saldo invariato' : 'Vendita registrata · banco aggiornato',
    confirmedBy: confirmedLine('Registrata', input.actor, input.createdAt, now),
    facts,
    residual: n > 0 ? `Da collegare: ${input.unlinked.map((u) => `${u.productName} ×${fmtQ(u.quantity)}`).join(', ')}` : null,
    next: n > 0 ? { label: 'Collega e aggiorna', href: `/sales/${input.saleId}#collega` } : { label: 'Apri la vendita', href: `/sales/${input.saleId}` },
    secondary: [],
  };
}
