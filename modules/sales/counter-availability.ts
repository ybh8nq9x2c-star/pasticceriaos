// =============================================================================
// modules/sales/counter-availability.ts — «Quanti pezzi posso vendere adesso tenendo da parte quelli dei
// ritiri di oggi?» PURO e testato.
//
// Il percorso di un pezzo, com'è nel codice:
//   sfornata      la produzione registrata carica il banco (movimento production_output); una dose pianificata
//                 e non ancora registrata NON è a banco;
//   vendita       ogni vendita registrata lo scarica (sale_deduction), senza limite sul saldo;
//   «Pronto»      è solo lo stato della prenotazione: nessun movimento, i pezzi restano nel saldo;
//   «Consegnato»  libera la riserva. Solo la vendita scarica il banco (in manuale insieme alla consegna,
//                 in regime POS con lo scontrino della cassa). Restano possibili consegne storiche senza vendita;
//   «Annullato»   la prenotazione non chiede più pezzi.
//
// Due dati sono certi: il saldo del registro e i pezzi dei ritiri di oggi ancora aperti.
//   liberi secondo il registro = saldo − ritiri aperti (mai negativo).
// I ritiri consegnati NON si sottraggono: se la loro vendita è registrata il saldo è già sceso, e toglierli
// conterebbe due volte gli stessi pezzi.
//
// Che cosa si può dedurre dai totali e dal legame vendita–ritiro:
//   D  = pezzi dei ritiri di oggi consegnati;
//   V  = pezzi venduti oggi che POSSONO essere quelli dei ritiri: venduto di oggi del registro meno le vendite
//        manuali al passaggio, anche se arrivano dalla chat o dalla vendita manuale libera.
//   D > V   è certo che almeno D − V pezzi consegnati sono usciti senza una vendita: il saldo ne conta di troppo.
//           Se L pezzi sono già associati a una vendita del ritiro, al massimo D − L pezzi sono ancora nel
//           saldo: i liberi stanno fra (saldo − D + L − aperti) e (saldo − aperti). Si mostra
//           l'intervallo e una vendita oltre il valore basso chiede una scelta esplicita. Il saldo non si corregge.
//   V ≥ D   i totali tornano. Per gli scontrini POS resta il limite del confronto fra totali.
// Altri due limiti dello stesso tipo, dichiarati: (a) una conta del banco (chiusura, 092) rettifica il saldo ma
// non i totali di consegnati e vendite, quindi dopo la conta il dubbio resta fino a fine giornata anche se il
// saldo è ormai giusto (prudente: chiede una conferma in più, non lascia passare); (b) se il ritiro è stato
// battuto dalla vendita rapida anziché da «Consegnato», quella vendita non vale per il ritiro. Per questo la
// tessera dice di registrare la vendita del ritiro solo «se non è stata registrata», e non promette che la conta
// tolga l'incertezza.
//
// È diverso da `free` di production/pickup-coverage.ts, che comprende le dosi ancora da sfornare e serve a
// pianificare. Il raggruppamento dei ritiri (fasce, stati, annullate, voci senza ricetta) è lo stesso.
// =============================================================================

import { allocate, counterReservation, groupPickups, orderedSlots, type CoverageOrder } from '@/modules/production/pickup-coverage';
import type { CustomerOrder } from '@/modules/customers/types';
import type { FinishedGoodTheoretical } from '@/modules/reporting/types';

export interface ManualCounterSales {
  passage: Record<string, number>;
  linked: Record<string, number>;
}

export interface CounterStock {
  recipeId: string;
  name: string;
  /** Rimanenza del registro del banco (riporto + movimenti): così com'è, anche negativa. */
  onHand: number;
  /** Venduti oggi secondo il registro, al netto degli storni. */
  soldToday: number;
  /** Vendite manuali al passaggio, compresa la chat. Con null non si attribuiscono vendite ai ritiri. */
  quickSoldToday: number | null;
  linkedToday?: number;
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
  /** Pezzi dei ritiri di oggi consegnati (D). */
  deliveredToday: number;
  soldToday: number;
  /** Venduti oggi che possono essere quelli dei ritiri (V), escluso il passaggio. */
  pickupSalesToday: number;
  /** D − V quando è positivo: pezzi consegnati certamente usciti senza una vendita. */
  deliveredUnsold: number;
  /** Consegnati senza vendita associata, esclusi i ritiri già scaricati con la 124. */
  unverifiedDeliveries: number;
  /**
   * Solo con `deliveredUnsold > 0`: liberi e mancanti se i pezzi senza vendita associata sono usciti dal banco
   * senza vendita (il valore basso dell'intervallo). null = i totali tornano, valgono i liberi del registro.
   */
  doubt: { free: number; missing: number; shortSlots: ShortSlot[] } | null;
}

export interface UnlinkedPickup { customerName: string; time: string | null; description: string; quantity: number }

export interface CounterAvailability {
  stockKnown: boolean;
  pickupsKnown: boolean;
  products: ProductAvailability[];
  /** Voci di ritiri aperti senza ricetta: non si possono attribuire a un prodotto. */
  unlinked: UnlinkedPickup[];
}

/** Include i prodotti prenotati anche quando il banco è vuoto e la vendita rapida non ha una tessera. */
export function counterReservations(availability: CounterAvailability) {
  if (!availability.stockKnown || !availability.pickupsKnown) return null;
  return availability.products.flatMap(p => p.reserved ? [{
    recipeId: p.recipeId, name: p.name,
    ...counterReservation(p.onHand, p.reserved, p.unverifiedDeliveries),
  }] : []);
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
      return { recipeId, name, onHand, reserved: null, ready: null, free: null, missing: null, shortSlots: [], openSlots: [], deliveredUnsold: 0, unverifiedDeliveries: 0, deliveredToday: 0, soldToday, pickupSalesToday: 0, doubt: null };
    }
    const slots = orderedSlots(groups.slotsBy.get(recipeId) ?? new Map());
    const open = slots.flatMap((s) => s.customers).filter((c) => c.status !== 'delivered');
    const openSlots: OpenSlot[] = slots.filter((s) => s.open > 0).map((s) => ({
      time: s.time, open: s.open,
      customers: s.customers.filter((c) => c.status !== 'delivered').map((c) => ({ name: c.name, quantity: c.quantity })),
    }));
    const deliveredToday = sum(slots.map((s) => s.delivered));
    // Per ogni vendita manuale si verifica il legame con la prenotazione. Per la cassa restano i totali.
    const pickupSalesToday = row?.quickSoldToday == null ? 0 : Math.max(0, soldToday - row.quickSoldToday);
    const deliveredUnsold = Math.max(0, deliveredToday - pickupSalesToday);
    const unverifiedDeliveries = deliveredUnsold > 0 ? Math.max(deliveredUnsold, deliveredToday - (row?.linkedToday ?? 0)) : 0;
    return {
      recipeId, name, onHand,
      reserved: sum(open.map((c) => c.quantity)),
      ready: sum(open.filter((c) => c.status === 'ready').map((c) => c.quantity)),
      ...share(onHand, openSlots),
      openSlots,
      deliveredToday, soldToday, pickupSalesToday, deliveredUnsold, unverifiedDeliveries,
      doubt: unverifiedDeliveries > 0 ? share(onHand - unverifiedDeliveries, openSlots) : null,
    };
  });
  products.sort((a, b) => a.name.localeCompare(b.name, 'it'));

  const unlinked = groups.unlinked
    .map((u) => ({ customerName: u.customerName, time: u.time, description: u.description, quantity: u.quantity }));
  return { stockKnown, pickupsKnown, products, unlinked };
}

/**
 * Dalle due letture della pagina e del controllo sul server: il registro del banco di oggi (vista 063) e le
 * prenotazioni con ritiro oggi, tutti gli stati. Una lettura fallita è `null`, mai un elenco vuoto.
 */
export function availabilityFromReads(
  goods: readonly FinishedGoodTheoretical[] | null,
  orders: readonly CustomerOrder[] | null,
  manualSales: ManualCounterSales | null,
): CounterAvailability {
  const recipeNames: Record<string, string> = {};
  for (const o of orders ?? []) for (const i of o.items) if (i.recipeId && i.recipeName) recipeNames[i.recipeId] = i.recipeName;
  return counterAvailability({
    stock: goods ? goods.map((g) => ({
      recipeId: g.sellableProductId, name: g.productName, onHand: g.remainingTheoretical, soldToday: g.soldQty,
      quickSoldToday: manualSales ? manualSales.passage[g.sellableProductId] ?? 0 : null,
      linkedToday: manualSales?.linked[g.sellableProductId] ?? 0,
    })) : null,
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
  /** Liberi secondo il registro. */
  free: number | null;
  /** Liberi di cui si è certi: come `free`, oppure il valore basso se ci sono consegnati senza vendita. */
  sureFree: number | null;
  /** Pezzi oltre i liberi certi; 0 = ci stanno; null = non si può dire. */
  over: number | null;
  /** Pezzi oltre i liberi del registro (≤ over). */
  overByRegister: number | null;
  /** true = la vendita supera i liberi certi solo per i consegnati senza vendita. */
  uncertain: boolean;
  deliveredToday: number;
  unverifiedDeliveries: number;
  pickupSalesToday: number;
  missingBefore: number | null;
  /** Pezzi che mancherebbero ai ritiri dopo questa vendita (nel caso peggiore, se c'è incertezza). */
  missingAfter: number | null;
  shortAfter: ShortSlot[];
}

export interface CounterSaleCheck {
  needsConfirm: boolean;
  stockKnown: boolean;
  pickupsKnown: boolean;
  lines: SaleLineCheck[];
  unlinked: UnlinkedPickup[];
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
    const base = { recipeId: l.recipeId, name: l.name, quantity: l.quantity, deliveredToday: p?.deliveredToday ?? 0, unverifiedDeliveries: p?.unverifiedDeliveries ?? 0, pickupSalesToday: p?.pickupSalesToday ?? 0 };
    if (onHand === null || !av.pickupsKnown) {
      return { ...base, onHand, reserved: null, free: null, sureFree: null, over: null, overByRegister: null, uncertain: false, missingBefore: null, missingAfter: null, shortAfter: [] };
    }
    const free = p?.free ?? 0;
    const sureFree = p?.doubt ? p.doubt.free : free;
    // Dopo la vendita: gli stessi ritiri aperti, sul saldo sceso (e, nel dubbio, senza i pezzi consegnati).
    const after = share(onHand - (p?.unverifiedDeliveries ?? 0) - l.quantity, p?.openSlots ?? []);
    return {
      ...base, onHand, reserved: p?.reserved ?? 0, free, sureFree,
      over: Math.max(0, l.quantity - sureFree), overByRegister: Math.max(0, l.quantity - free), uncertain: !!p?.doubt,
      missingBefore: p?.doubt ? p.doubt.missing : p?.missing ?? 0,
      missingAfter: after.missing, shortAfter: after.shortSlots,
    };
  });
  const needsConfirm = lines.some((l) => l.over === null || l.over > 0);
  return { needsConfirm, stockKnown: av.stockKnown, pickupsKnown: av.pickupsKnown, lines, unlinked: av.unlinked };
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

/** Il valore accanto a «Liberi ora»: un numero, un intervallo se ci sono consegnati senza vendita, «?» se non si sa. */
export function freeLabel(p: ProductAvailability): string {
  if (p.free === null) return '?';
  if (p.doubt && p.doubt.free !== p.free) return `da ${fmtPieces(p.doubt.free)} a ${fmtPieces(p.free)}`;
  return fmtPieces(p.free);
}

/** Sotto i tre numeri della tessera: ciò che manca ai ritiri secondo il registro, oppure perché il numero non c'è. */
export function availabilityNote(p: ProductAvailability): string | null {
  if (p.reserved === null) return 'Ritiri di oggi non letti: non so quanti pezzi sono liberi.';
  if ((p.missing ?? 0) > 0) return `${p.missing === 1 ? 'Manca' : 'Mancano'} ${pz(p.missing!)}${whereShort(p.shortSlots)}.`;
  return null;
}

/** Ciò che il registro non può sapere, da dire accanto ai numeri. */
export function uncertaintyNotes(p: ProductAvailability): string[] {
  const notes: string[] = [];
  if (p.onHand < 0) notes.push('Il registro del banco è sotto zero: va contato.');
  if (p.doubt) {
    const missing = p.doubt.missing > (p.missing ?? 0)
      ? ` e ai ritiri ${p.doubt.missing === 1 ? 'manca' : 'mancano'} ${pz(p.doubt.missing)}${whereShort(p.doubt.shortSlots)}`
      : '';
    notes.push(p.unverifiedDeliveries < p.deliveredToday
      ? `Dei ${pz(p.deliveredToday)} consegnati, restano da verificare ${pz(p.unverifiedDeliveries)}. Se sono già usciti dal banco, i liberi sono ${fmtPieces(p.doubt.free)}${missing}.`
      : `Liberi incerti: oggi risultano consegnati ${pz(p.deliveredToday)} e vendite che possono essere dei ritiri per ${pz(p.pickupSalesToday)}. Se i pezzi consegnati sono usciti dal banco senza una vendita, i liberi sono ${fmtPieces(p.doubt.free)}${missing}. Se la vendita del ritiro non è stata registrata, registrala.`);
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
    const missing = (n: number) => `ai ritiri ${n === 1 ? 'mancherà' : 'mancheranno'} ${pz(n)}${whereShort(l.shortAfter)}`;
    if (l.uncertain) {
      const consequence = (l.missingAfter ?? 0) > 0 ? `, e vendendo ${pz(l.quantity)} ${missing(l.missingAfter!)}` : '';
      if (l.unverifiedDeliveries < l.deliveredToday) {
        lines.push(`${l.name} · a banco ${fmtPieces(l.onHand!)} · per i ritiri ${fmtPieces(l.reserved!)} · liberi ${fmtPieces(l.free!)}. Dei ${pz(l.deliveredToday)} consegnati, restano da verificare ${pz(l.unverifiedDeliveries)}. Se sono già usciti dal banco, i liberi sono ${fmtPieces(l.sureFree!)}${consequence}.`);
        continue;
      }
      lines.push(`${l.name}: non è certo che ${pz(l.quantity)} siano liberi. Secondo il registro: a banco ${fmtPieces(l.onHand!)} · per i ritiri ${fmtPieces(l.reserved!)} · liberi ${fmtPieces(l.free!)}. Ma oggi risultano consegnati ${pz(l.deliveredToday)} e vendite che possono essere dei ritiri per ${pz(l.pickupSalesToday)}: se i pezzi consegnati sono usciti dal banco senza una vendita, i liberi sono ${fmtPieces(l.sureFree!)}${consequence}.`);
      continue;
    }
    const facts = `A banco ${fmtPieces(l.onHand!)} · per i ritiri ${fmtPieces(l.reserved!)} · liberi ora ${fmtPieces(l.free!)}.`;
    const after = (l.missingAfter ?? 0) > 0 ? ` Vendendo ${pz(l.quantity)}, ${missing(l.missingAfter!)}.` : '';
    lines.push(`${l.name}: ${pz(l.over)} oltre i liberi. ${facts}${after}`);
  }
  const unlinked = unlinkedNote(check.unlinked);
  if (unlinked) lines.push(unlinked);
  const known = check.stockKnown && check.pickupsKnown;
  const certain = check.lines.some((l) => (l.over ?? 0) > 0 && !l.uncertain);
  const reserved = check.lines.some(l => (l.over ?? 0) > 0 && (l.reserved ?? 0) > 0);
  return {
    title: !known ? 'Non so se questi pezzi sono liberi'
      : !certain ? 'Non è certo che questi pezzi siano liberi'
        : reserved ? 'Questi pezzi sono per i ritiri di oggi' : 'La vendita supera i pezzi a banco',
    lines,
  };
}

/**
 * Ciò su cui si decide: la giornata, il carrello e l'avviso così com'è mostrato (numeri, fascia, cliente).
 * «Vendi comunque» vale solo per questo testo: se cambia anche solo il ritiro indicato, l'avviso torna.
 */
export function decisionBasis(check: CounterSaleCheck, day: string): string {
  return JSON.stringify({ day, cart: check.lines.map((l) => [l.recipeId, l.quantity]), warning: saleWarning(check) });
}

/** Nella nota della vendita confermata con «Vendi comunque»: che cosa si vedeva al momento della scelta. */
export function overrideNote(check: CounterSaleCheck): string {
  if (!check.stockKnown) return 'Vendi comunque: registro del banco non letto.';
  if (!check.pickupsKnown) return 'Vendi comunque: ritiri di oggi non letti.';
  const parts = check.lines.filter((l) => (l.over ?? 0) > 0).map((l) => (l.uncertain
    ? `${l.name} ${fmtPieces(l.quantity)} con liberi incerti (a banco ${fmtPieces(l.onHand!)}, per i ritiri ${fmtPieces(l.reserved!)}, consegnati oggi ${fmtPieces(l.deliveredToday)}, vendite possibili dei ritiri ${fmtPieces(l.pickupSalesToday)}, liberi da ${fmtPieces(l.sureFree!)} a ${fmtPieces(l.free!)}, mancanti dopo fino a ${fmtPieces(l.missingAfter ?? 0)})`
    : `${l.name} ${fmtPieces(l.over!)} oltre i liberi (a banco ${fmtPieces(l.onHand!)}, per i ritiri ${fmtPieces(l.reserved!)}, mancanti dopo ${fmtPieces(l.missingAfter ?? 0)})`));
  return `Vendi comunque: ${parts.join('; ')}.`;
}
