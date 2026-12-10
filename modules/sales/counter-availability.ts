// =============================================================================
// modules/sales/counter-availability.ts — «Quanti pezzi posso vendere adesso tenendo da parte quelli dei
// ritiri di oggi?» PURO e testato.
//
// Il percorso di un pezzo, com'è nel codice:
//   sfornata      la produzione registrata carica il banco (movimento production_output); una dose pianificata
//                 e non ancora registrata NON è a banco;
//   vendita       ogni vendita registrata lo scarica (sale_deduction), senza limite sul saldo;
//   «Pronto»      è solo lo stato della prenotazione: nessun movimento, i pezzi restano nel saldo;
//   «Consegnato»  è solo lo stato della prenotazione: nessun movimento. Il banco scende se e quando si registra
//                 la vendita del ritiro (proposta dopo «Consegnato» nel regime manuale, scontrino della cassa
//                 nel regime POS). La vendita non è legata alla prenotazione;
//   «Annullato»   la prenotazione non chiede più pezzi.
//
// Quindi:  liberi ora = a banco secondo il registro − ritiri di oggi ancora aperti (mai negativo).
// I ritiri consegnati NON si sottraggono: se la loro vendita è registrata il saldo è già sceso, e toglierli
// conterebbe due volte gli stessi pezzi. Se invece la vendita non c'è, il registro conta ancora pezzi che sono
// usciti: non si può sapere per quale ritiro, ma quando i consegnati di oggi superano i venduti di oggi la
// differenza è certa, e si dice (nota di incertezza, mai un numero corretto di nascosto).
//
// È diverso da `free` di production/pickup-coverage.ts, che comprende le dosi ancora da sfornare e serve a
// pianificare. Il raggruppamento dei ritiri (fasce, stati, annullate, voci senza ricetta) è lo stesso.
// =============================================================================

import { allocate, groupPickups, orderedSlots, type CoverageOrder } from '@/modules/production/pickup-coverage';
import type { CustomerOrder } from '@/modules/customers/types';
import type { FinishedGoodTheoretical } from '@/modules/reporting/types';

export interface CounterStock {
  recipeId: string;
  name: string;
  /** Rimanenza del registro del banco (riporto + movimenti): così com'è, anche negativa. */
  onHand: number;
  /** Venduti oggi secondo il registro, al netto degli storni. */
  soldToday: number;
}

export interface CounterInput {
  /** null = registro del banco non letto. */
  stock: readonly CounterStock[] | null;
  /** Prenotazioni con ritiro oggi, tutti gli stati; null = non lette. */
  orders: readonly CoverageOrder[] | null;
  /** Nomi delle ricette prenotate che non hanno una riga nel registro. */
  recipeNames?: Readonly<Record<string, string>>;
}

export interface ShortSlot {
  /** 'HH:MM'; null = senza orario. */
  time: string | null;
  customers: { name: string; quantity: number }[];
  missing: number;
}

export interface ProductAvailability {
  recipeId: string;
  name: string;
  onHand: number;
  /** Pezzi dei ritiri di oggi ancora aperti (non annullati, non consegnati); null = ritiri non letti. */
  reserved: number | null;
  /** Di questi, quelli delle prenotazioni segnate «Pronto». */
  ready: number | null;
  free: number | null;
  missing: number | null;
  /** Le fasce che restano scoperte, in ordine di orario. */
  shortSlots: ShortSlot[];
  /** Le fasce ancora aperte, in ordine di orario: su queste si ricalcola dopo una vendita. */
  openSlots: { time: string | null; customers: { name: string; quantity: number }[]; open: number }[];
  /** Pezzi dei ritiri di oggi consegnati oltre i venduti di oggi: certamente usciti senza una vendita. */
  deliveredUnsold: number;
  deliveredToday: number;
  soldToday: number;
}

export interface UnlinkedPickup { customerName: string; time: string | null; description: string; quantity: number }

export interface CounterAvailability {
  stockKnown: boolean;
  pickupsKnown: boolean;
  products: ProductAvailability[];
  /** Voci di ritiri aperti senza ricetta: non si possono attribuire a un prodotto. */
  unlinked: UnlinkedPickup[];
}

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

type OpenSlot = ProductAvailability['openSlots'][number];

/** I ritiri aperti prendono i pezzi dal saldo in ordine di orario: i consegnati non si tolgono una seconda volta. */
function share(onHand: number, slots: readonly OpenSlot[]) {
  const now = allocate(Math.max(0, onHand), slots.map((s) => ({ open: s.open, delivered: 0 })));
  const shortSlots: ShortSlot[] = slots.map((s, i) => ({ time: s.time, customers: s.customers, missing: now.missing[i] })).filter((s) => s.missing > 0);
  return { free: now.free, missing: sum(now.missing), shortSlots };
}

export function counterAvailability(input: CounterInput): CounterAvailability {
  const stockKnown = input.stock !== null;
  const pickupsKnown = input.orders !== null;
  const groups = groupPickups(input.orders ?? []);
  const stock = new Map((input.stock ?? []).map((s) => [s.recipeId, s]));
  const ids = [...new Set([...stock.keys(), ...groups.slotsBy.keys()])];

  const products = ids.map((recipeId): ProductAvailability => {
    const row = stock.get(recipeId);
    const onHand = row?.onHand ?? 0;
    const soldToday = row?.soldToday ?? 0;
    const name = row?.name ?? input.recipeNames?.[recipeId] ?? 'Ricetta senza nome';
    if (!pickupsKnown) {
      return { recipeId, name, onHand, reserved: null, ready: null, free: null, missing: null, shortSlots: [], openSlots: [], deliveredUnsold: 0, deliveredToday: 0, soldToday };
    }
    const slots = orderedSlots(groups.slotsBy.get(recipeId) ?? new Map());
    const open = slots.flatMap((s) => s.customers).filter((c) => c.status !== 'delivered');
    const openSlots: OpenSlot[] = slots.filter((s) => s.open > 0).map((s) => ({
      time: s.time, open: s.open,
      customers: s.customers.filter((c) => c.status !== 'delivered').map((c) => ({ name: c.name, quantity: c.quantity })),
    }));
    const deliveredToday = sum(slots.map((s) => s.delivered));
    return {
      recipeId, name, onHand,
      reserved: sum(open.map((c) => c.quantity)),
      ready: sum(open.filter((c) => c.status === 'ready').map((c) => c.quantity)),
      ...share(onHand, openSlots),
      openSlots,
      deliveredUnsold: Math.max(0, deliveredToday - Math.max(0, soldToday)),
      deliveredToday, soldToday,
    };
  });
  products.sort((a, b) => a.name.localeCompare(b.name, 'it'));

  const delivered = new Set((input.orders ?? []).filter((o) => o.status === 'delivered').map((o) => o.id));
  const unlinked = groups.unlinked
    .filter((u) => !delivered.has(u.orderId))
    .map((u) => ({ customerName: u.customerName, time: u.time, description: u.description, quantity: u.quantity }));
  return { stockKnown, pickupsKnown, products, unlinked };
}

/**
 * Dalle due letture della pagina e del controllo sul server: il registro del banco di oggi (vista 063) e le
 * prenotazioni con ritiro oggi, tutti gli stati. Una lettura fallita è `null`, mai un elenco vuoto.
 */
export function availabilityFromReads(goods: readonly FinishedGoodTheoretical[] | null, orders: readonly CustomerOrder[] | null): CounterAvailability {
  const recipeNames: Record<string, string> = {};
  for (const o of orders ?? []) for (const i of o.items) if (i.recipeId && i.recipeName) recipeNames[i.recipeId] = i.recipeName;
  return counterAvailability({
    stock: goods ? goods.map((g) => ({ recipeId: g.sellableProductId, name: g.productName, onHand: g.remainingTheoretical, soldToday: g.soldQty })) : null,
    orders, recipeNames,
  });
}

// ── La vendita che sta per essere registrata ─────────────────────────────────

export interface CartLine { recipeId: string; name: string; quantity: number }

export interface SaleLineCheck {
  recipeId: string;
  name: string;
  quantity: number;
  onHand: number | null;
  reserved: number | null;
  free: number | null;
  /** Pezzi oltre i liberi; 0 = ci stanno; null = non si può dire. */
  over: number | null;
  missingBefore: number | null;
  /** Pezzi che mancherebbero ai ritiri dopo questa vendita. */
  missingAfter: number | null;
  shortAfter: ShortSlot[];
}

export interface CounterSaleCheck {
  needsConfirm: boolean;
  stockKnown: boolean;
  pickupsKnown: boolean;
  lines: SaleLineCheck[];
  unlinked: UnlinkedPickup[];
  /**
   * La situazione su cui si decide (carrello, saldo e ritiri dei prodotti del carrello). «Vendi comunque» vale
   * solo per questa: se nel frattempo cambia, l'avviso torna con i numeri nuovi.
   */
  fingerprint: string;
}

export function checkCounterSale(av: CounterAvailability, cart: readonly CartLine[]): CounterSaleCheck {
  const merged = new Map<string, CartLine>();
  for (const l of cart) {
    const prev = merged.get(l.recipeId);
    merged.set(l.recipeId, prev ? { ...prev, quantity: prev.quantity + l.quantity } : { ...l });
  }
  const lines = [...merged.values()].sort((a, b) => a.recipeId.localeCompare(b.recipeId)).map((l): SaleLineCheck => {
    const p = av.products.find((x) => x.recipeId === l.recipeId);
    const onHand = av.stockKnown ? p?.onHand ?? 0 : null;
    if (onHand === null || !av.pickupsKnown) {
      return { recipeId: l.recipeId, name: l.name, quantity: l.quantity, onHand, reserved: null, free: null, over: null, missingBefore: null, missingAfter: null, shortAfter: [] };
    }
    const reserved = p?.reserved ?? 0;
    const free = p?.free ?? 0;
    const missingBefore = p?.missing ?? 0;
    const over = Math.max(0, l.quantity - free);
    // Dopo la vendita: gli stessi ritiri aperti, sul saldo sceso.
    const after = share(onHand - l.quantity, p?.openSlots ?? []);
    return {
      recipeId: l.recipeId, name: l.name, quantity: l.quantity, onHand, reserved, free, over, missingBefore,
      missingAfter: after.missing, shortAfter: after.shortSlots,
    };
  });
  const needsConfirm = lines.some((l) => l.over === null || l.over > 0);
  const fingerprint = [
    av.stockKnown ? 'r1' : 'r0', av.pickupsKnown ? 'p1' : 'p0',
    ...lines.map((l) => `${l.recipeId}:${l.quantity}:${l.onHand ?? '?'}:${l.reserved ?? '?'}`),
  ].join('|');
  return { needsConfirm, stockKnown: av.stockKnown, pickupsKnown: av.pickupsKnown, lines, unlinked: av.unlinked, fingerprint };
}

// ── Frasi (le stesse sulla tessera, nell'avviso e nella nota della vendita) ───

export const fmtPieces = (n: number) => n.toLocaleString('it-IT', { maximumFractionDigits: 3 });
const pz = (n: number) => `${fmtPieces(n)} pz`;

function whereShort(slots: readonly ShortSlot[]): string {
  if (slots.length === 0) return '';
  const first = slots[0];
  if (slots.length > 1) return ` ${first.time ? `dai ritiri delle ${first.time} in poi` : 'per i ritiri senza orario'}`;
  const who = first.customers.length === 1 ? `, ${first.customers[0].name}` : `, ${first.customers.length} clienti`;
  return ` per ${first.customers.length === 1 ? 'il ritiro' : 'i ritiri'} ${first.time ? `delle ${first.time}` : 'senza orario'}${who}`;
}

/** Sotto i tre numeri della tessera: ciò che manca ai ritiri, oppure perché il numero non c'è. */
export function availabilityNote(p: ProductAvailability): string | null {
  if (p.reserved === null) return 'Ritiri di oggi non letti: non so quanti pezzi sono liberi.';
  if ((p.missing ?? 0) > 0) return `${p.missing === 1 ? 'Manca' : 'Mancano'} ${pz(p.missing!)}${whereShort(p.shortSlots)}.`;
  return null;
}

/** Ciò che il registro non può sapere, da dire accanto ai numeri. */
export function uncertaintyNotes(p: ProductAvailability): string[] {
  const notes: string[] = [];
  if (p.onHand < 0) notes.push('Il registro del banco è sotto zero: va contato.');
  if (p.deliveredUnsold > 0) {
    notes.push(`Ritiri consegnati oggi ${pz(p.deliveredToday)}, vendite registrate oggi ${pz(Math.max(0, p.soldToday))}: almeno ${pz(p.deliveredUnsold)} ${p.deliveredUnsold === 1 ? 'è uscito' : 'sono usciti'} senza una vendita, quindi a banco potrebbero essercene meno.`);
  }
  return notes;
}

/** Voci senza ricetta dei ritiri aperti: non stanno su nessuna tessera, si dicono una volta per la sezione. */
export function unlinkedNote(unlinked: readonly UnlinkedPickup[]): string | null {
  if (unlinked.length === 0) return null;
  const shown = unlinked.slice(0, 3).map((u) => `«${u.description}» di ${u.customerName} (${pz(u.quantity)}${u.time ? `, alle ${u.time}` : ''})`).join('; ');
  const more = unlinked.length > 3 ? ` e altre ${unlinked.length - 3}` : '';
  return `${unlinked.length === 1 ? 'Una voce dei ritiri di oggi non è collegata' : `${unlinked.length} voci dei ritiri di oggi non sono collegate`} a una ricetta: ${shown}${more}. Non ${unlinked.length === 1 ? 'è contata' : 'sono contate'} in nessun prodotto: i pezzi liberi potrebbero essere meno.`;
}

export interface SaleWarning { title: string; lines: string[] }

/** L'avviso al tocco su «Registra vendita»: che cosa si sta per vendere e a chi mancherebbe. */
export function saleWarning(check: CounterSaleCheck): SaleWarning {
  const lines: string[] = [];
  if (!check.stockKnown) lines.push('Non riesco a leggere il registro del banco: non so quanti pezzi ci sono.');
  else if (!check.pickupsKnown) lines.push('Non riesco a leggere i ritiri di oggi: non so se questi pezzi sono liberi o prenotati.');
  for (const l of check.lines) {
    if (l.over === null || l.over === 0) continue;
    const facts = `A banco ${fmtPieces(l.onHand!)} · per i ritiri ${fmtPieces(l.reserved!)} · liberi ora ${fmtPieces(l.free!)}.`;
    const after = (l.missingAfter ?? 0) > 0
      ? ` Vendendo ${pz(l.quantity)}, ai ritiri ${l.missingAfter === 1 ? 'mancherà' : 'mancheranno'} ${pz(l.missingAfter!)}${whereShort(l.shortAfter)}.`
      : '';
    lines.push(`${l.name}: ${pz(l.over)} oltre i liberi. ${facts}${after}`);
  }
  const unlinked = unlinkedNote(check.unlinked);
  if (unlinked) lines.push(unlinked);
  const known = check.stockKnown && check.pickupsKnown;
  return { title: known ? 'Questi pezzi sono per i ritiri di oggi' : 'Non so se questi pezzi sono liberi', lines };
}

/** Nella nota della vendita confermata con «Vendi comunque»: che cosa si vedeva al momento della scelta. */
export function overrideNote(check: CounterSaleCheck): string {
  if (!check.stockKnown) return 'Vendi comunque: registro del banco non letto.';
  if (!check.pickupsKnown) return 'Vendi comunque: ritiri di oggi non letti.';
  const parts = check.lines.filter((l) => (l.over ?? 0) > 0)
    .map((l) => `${l.name} ${fmtPieces(l.over!)} oltre i liberi (a banco ${fmtPieces(l.onHand!)}, per i ritiri ${fmtPieces(l.reserved!)}, mancanti dopo ${fmtPieces(l.missingAfter ?? 0)})`);
  return `Vendi comunque: ${parts.join('; ')}.`;
}
