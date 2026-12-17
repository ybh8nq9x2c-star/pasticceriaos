// =============================================================================
// modules/whatsapp/frames.ts — dal «quadro» capito nel messaggio alla bozza di
// azione del registro. PURO (nessun I/O).
//
// Un quadro (Frame) raccoglie ciò che il messaggio dice di UNA operazione:
// oggetto, valori, riferimenti, con i punti ancora aperti. `buildFrame` lo
// trasforma in una di tre cose:
//   • una bozza completa (actionId + payload) pronta per il riepilogo;
//   • una domanda sul SOLO campo aperto (unità, infornate, cliente, lotto…);
//   • una scelta fra due letture plausibili.
// Le conversioni sono solo quelle dimostrabili dai dati della ricetta o
// dell'ingrediente: pezzi → infornate solo con i pezzi per infornata a
// catalogo; porzioni ≠ pezzi; contenitori (teglie, cartoni…) mai convertiti.
// =============================================================================
import type { UnitOfMeasure } from '@/lib/database.types';
import { formatQuantityFull } from '@/lib/units';
import { convertQty } from '@/modules/goods-receipts/units';
import { yieldQuestion } from '@/modules/production/simulation';
import { ovenQuestionText, type OvenField } from '@/modules/production/oven-schedule';
import { formatQty } from './language';
import { buildCommercial, type CommercialFrame } from './commercial';
import type { Ref } from './resolve';

export interface RecipeRef extends Ref {
  /** Porzioni per dose (recipes.base_portions). */
  basePortions: number;
  /** Pezzi per dose: solo se la resa è dichiarata in pezzi (yield_unit = 'pz'). */
  piecesPerBatch: number | null;
  preparation?: { productId: string; unit: UnitOfMeasure | null };
}
export interface IngredientRef extends Ref {
  unit: UnitOfMeasure;
  supplierId: string | null;
  unitPrice: number | null;
}
export interface SupplierRef extends Ref {
  /** Collegato a BakeryOs: l'ordine si fa dal SUO catalogo condiviso (`orders.shared_place`), non con una bozza. */
  connected: boolean;
  /** Collegamento attivo e organizzazione del fornitore: valorizzati solo se `connected`. */
  connectionId: string | null;
  supplierOrgId: string | null;
  /** 100 — per distinguere due omonimi e ordinare i più recenti nella domanda sul fornitore di una pratica. */
  email?: string | null;
  phone?: string | null;
  createdAt?: string | null;
}
export interface Catalog {
  recipes: RecipeRef[];
  ingredients: IngredientRef[];
  suppliers: SupplierRef[];
}

export type SaidUnit = 'pieces' | 'batches' | 'portions' | 'container' | 'hole' | null;

export interface RecipeItem {
  recipeId: string;
  /** Conserva il prodotto pronunciato finché si sceglie una ricetta dal catalogo. */
  unresolvedName?: string;
  /** Pezzi prenotati e porzioni per pezzo sono dati distinti. */
  portionsPerPiece?: number;
  amount: number | null;
  unit: SaidUnit;
  /** Nel piano distingue una quantità aggiuntiva da un nuovo totale con partenza dichiarata. */
  planChange?: 'add' | { from: number };
  /** Valore sostituito da un'autocorrezione («15, anzi 12»). */
  correctedFrom?: number;
  containerLabel?: string;
  /** R4 — produzione fatta: pezzi DAVVERO ottenuti («92 su 100»): `amount` resta il previsto. */
  obtained?: number | null;
  /** R4 — banco: pezzi da scartare fra quelli contati (`amount` = contati). Assente = decide `destination`. */
  waste?: number | null;
}
export interface IngredientItem {
  ingredientId: string;
  amount: number | null;
  unit: UnitOfMeasure | null;
  unitHole?: boolean;
  containerLabel?: string;
  correctedFrom?: number;
}

export type Frame =
  | CommercialFrame
  | { kind: 'plan'; date: string; items: RecipeItem[]; stockCount?: number }
  | { kind: 'produced'; items: RecipeItem[] }
  | { kind: 'preparation'; recipeId: string | null; doses: number | null; actual: number | null; unit: UnitOfMeasure | null }
  | { kind: 'order'; supplierId: string | null; lines: IngredientItem[]; expectedDate: string | null }
  | { kind: 'order_ref'; op: 'send' | 'cancel' | 'receive_all' | 'open_receipt'; supplierId: string | null; orderId: string | null }
  | { kind: 'arrival'; ingredientId: string | null; supplierId: string | null; orderId: string | null;
      received: { amount: number; unit: UnitOfMeasure | null; containerLabel?: string; unitHole?: boolean } | null; expected: number | null;
      expectedUnit?: UnitOfMeasure; split?: true;
      lotNumber: string | null; expiryDate: string | null; restNote: string | null; withoutOrder?: boolean }
  | { kind: 'count'; item: IngredientItem }
  | { kind: 'waste'; target: 'ingredient'; item: IngredientItem; reason: string }
  | { kind: 'counter_waste'; item: RecipeItem; reason: 'Invenduto' | 'Danneggiato' | 'Scaduto' | 'Altro' }
  /**
   * Banco (R4): `closing` false = sola rilevazione («sono rimaste 7 brioche»), nessuno scarto.
   * `destination`: che cosa si fa dei pezzi contati quando la riga non lo dice ('waste' = si buttano,
   * 'keep' = restano a banco, null = alla chiusura si chiede).
   */
  | { kind: 'counter_close'; date: string; lines: RecipeItem[]; nothingLeft: boolean; closing?: boolean; destination?: 'waste' | 'keep' | null; wasteOnly?: boolean }
  | { kind: 'sale'; lines: RecipeItem[] }
  | { kind: 'booking'; customer: string | null; date: string | null; time: string | null; items: RecipeItem[] }
  | { kind: 'booking_ref'; customer: string; status: 'delivered' | 'cancelled' | 'ready' | 'confirmed' }
  /** Azione diretta senza campi da correggere (applica settimana tipo, completa piano, documento in archivio). */
  | { kind: 'direct' }
  | { kind: 'recipe'; recipes: RecipeDraft[] }
  /**
   * «Per domani riesco a fare 60 brioche e 3 crostate?»: simulazione del piano di quel giorno, da salvare solo
   * con un gesto distinto. `yields` = rese dette in chat SOLO per la simulazione (la ricetta non cambia);
   * `existing` = se le quantità si sommano o sostituiscono quelle di una bozza già presente.
   */
  | { kind: 'check'; simulationOnly?: true; date: string; items: RecipeItem[]; yields?: Record<string, number>; existing?: 'add' | 'replace' | null }
  /**
   * «Riesco a consegnare le brioche per le 7:30?» (punto 5): la consultazione del forno in attesa di un dato.
   * `given` = dati detti in chat SOLO per questa simulazione (il profilo della ricetta non cambia); `asking` =
   * il dato che la domanda aperta aspetta. Non è mai una proposta di scrittura.
   */
  | { kind: 'oven'; asking: 'recipe'; name: string; date: string | null; time: string }
  | { kind: 'oven'; asking: 'pieces'; recipeId: string; date: string; time: string }
  | { kind: 'oven'; recipeId: string; date: string; time: string; pieces: number | null; batches: number | null;
      given: Partial<Record<OvenField, number>>; asking: OvenField };

export interface RecipeDraft {
  name: string;
  piecesPerBatch?: number | null;
  basePortions: number | null;
  notes: string | null;
  ingredients: { name: string; quantity: number | null; unit: UnitOfMeasure | null; productId: string | null; rawText: string; linkChoice?: string }[];
}

export interface Draft {
  actionId: string;
  payload: Record<string, unknown>;
}
export interface Option {
  label: string;
  value: string;
}
export interface Pending {
  field: string;
  frame: Frame;
  index?: number;
  options?: Option[];
}
export type Built =
  | { type: 'write'; draft: Draft; frame: Frame; notes: string[] }
  | { type: 'ask'; question: string; pending: Pending; notes: string[] };

const name = (catalog: Catalog, kind: 'recipes' | 'ingredients' | 'suppliers', id: string) =>
  (catalog[kind] as Ref[]).find((r) => r.id === id)?.name ?? '';

interface Batches {
  batchCount: number;
  line: string;
  requestedPieces: number | null;
  piecesPerBatch: number | null;
}

/**
 * Dosi dichiarate, anche frazionarie. Dai pezzi richiesti si pianifica per dosi intere. null = serve una domanda. «Dose» è la dose di ricetta (`batch_count`):
 * chi scrive può dire «infornate» o «dosi», le risposte dicono «dosi» (l'infornata è il carico del forno).
 */
export function toBatches(item: RecipeItem, recipe: RecipeRef): Batches | { ask: 'unit' | 'batches' | 'amount' } {
  if (item.amount === null || !(item.amount > 0)) return { ask: 'amount' };
  if (item.unit === 'hole') return { ask: 'unit' };
  if (item.unit === 'container') return { ask: 'batches' };
  if (item.unit === 'batches') {
    if (item.amount !== Number(item.amount.toFixed(4))) return { ask: 'batches' };
    return { batchCount: item.amount, line: `${recipe.name} · ${formatQuantityFull(item.amount)} ${item.amount === 1 ? 'dose' : 'dosi'}`, requestedPieces: null, piecesPerBatch: recipe.piecesPerBatch };
  }
  if (item.unit === 'portions') {
    const batches = Math.ceil(item.amount / recipe.basePortions);
    const made = batches * recipe.basePortions;
    return {
      batchCount: batches, requestedPieces: null, piecesPerBatch: null,
      line: `${recipe.name} · ${formatQty(item.amount)} porzioni richieste · ${batches} ${batches === 1 ? 'dose' : 'dosi'} da ${formatQty(recipe.basePortions)} porzioni · ${formatQty(made)} porzioni previste`,
    };
  }
  // Pezzi (detti o sottintesi: «40 brioche»): servono i pezzi per dose a catalogo.
  if (recipe.piecesPerBatch === null) return { ask: 'batches' };
  if (!Number.isInteger(item.amount)) return { ask: 'amount' };
  const batches = Math.ceil(item.amount / recipe.piecesPerBatch);
  const made = batches * recipe.piecesPerBatch;
  return {
    batchCount: batches, requestedPieces: item.amount, piecesPerBatch: recipe.piecesPerBatch,
    line: `${recipe.name} · ${formatQty(item.amount)} pezzi richiesti · ${batches} ${batches === 1 ? 'dose' : 'dosi'} da ${formatQty(recipe.piecesPerBatch)} · ${formatQty(made)} pezzi previsti`,
  };
}

function askRecipeItem(frame: Frame, index: number, item: RecipeItem, recipe: RecipeRef, why: 'unit' | 'batches' | 'amount', notes: string[]): Built {
  if (why === 'unit') {
    const options: Option[] = [{ label: `${formatQty(item.amount!)} dosi`, value: 'dosi' }];
    // «pezzi» ha senso solo se il gestionale sa quanti pezzi fa una dose.
    if (recipe.piecesPerBatch !== null) options.unshift({ label: `${formatQty(item.amount!)} pezzi`, value: 'pezzi' });
    const amountWord = formatQty(item.amount!);
    return {
      type: 'ask', notes,
      question: options.length === 2
        ? `Intendevi ${amountWord} pezzi o ${amountWord} dosi di ${recipe.name}?`
        : `Non ho sentito l'unità: ${amountWord} dosi di ${recipe.name}?`,
      pending: { field: 'recipe_unit', frame, index, options },
    };
  }
  if (frame.kind === 'plan' && why === 'batches' && (item.unit === 'pieces' || item.unit === null)
      && recipe.piecesPerBatch === null && !recipe.preparation) {
    const ask = item.planChange === 'add' ? `Quante dosi di ${recipe.name} vuoi aggiungere al piano?` : `${recipe.name}, quante dosi?`;
    return {
      type: 'ask', notes,
      question: `${ask} Per calcolarle mi servono i pezzi per dose. Puoi rispondere, per esempio, «12 pezzi per dose». Ti chiederò conferma prima di salvarli nella ricetta.`,
      pending: { field: 'recipe_batches', frame, index, options: doseOptions(frame, item.amount, null) },
    };
  }
  if (frame.kind === 'plan' && item.planChange === 'add') {
    return { type: 'ask', notes, question: `Quante dosi di ${recipe.name} vuoi aggiungere al piano?`,
      pending: { field: 'recipe_batches', frame, index, options: doseOptions(frame, null, recipe.basePortions) } };
  }
  if (why === 'amount') {
    return { type: 'ask', notes, question: `Quante dosi di ${recipe.name}?`, pending: { field: 'recipe_batches', frame, index, options: doseOptions(frame, null, recipe.basePortions) } };
  }
  const said = item.unit === 'container' ? `${formatQty(item.amount!)} ${item.containerLabel ?? 'contenitori'}` : `${formatQty(item.amount!)} pezzi`;
  return {
    type: 'ask', notes,
    question: item.unit === 'container'
      ? `Per ${recipe.name} non so quante dosi sono ${said}: scrivimi il numero di dosi (1 dose = ${formatQty(recipe.basePortions)} porzioni).`
      : `${recipe.name}: quante dosi? (1 dose = ${formatQty(recipe.basePortions)} porzioni)`,
    pending: { field: 'recipe_batches', frame, index, options: doseOptions(frame, item.amount!, recipe.basePortions) },
  };
}

/** Quantità di un ingrediente nell'unità del magazzino. null = non convertibile. */
function toStockUnit(item: IngredientItem, ingredient: IngredientRef): { quantity: number; unit: UnitOfMeasure } | null {
  if (item.amount === null) return null;
  const from = item.unit ?? ingredient.unit;
  const converted = convertQty(item.amount, from, ingredient.unit);
  return converted === null ? null : { quantity: converted, unit: ingredient.unit };
}

function askIngredient(frame: Frame, index: number, item: IngredientItem, ingredient: IngredientRef, notes: string[]): Built | null {
  if (item.amount === null || !(item.amount >= 0)) {
    return { type: 'ask', notes, question: `Quanto ${ingredient.name}? Scrivi la quantità in ${ingredient.unit}.`, pending: { field: 'ingredient_amount', frame, index } };
  }
  if (item.containerLabel) {
    return {
      type: 'ask', notes,
      question: `Non converto ${formatQty(item.amount)} ${item.containerLabel} di ${ingredient.name}: quanti ${ingredient.unit} sono?`,
      pending: { field: 'ingredient_amount', frame, index },
    };
  }
  if (item.unitHole) {
    return { type: 'ask', notes, question: `Non ho capito l'unità: ${formatQty(item.amount)} ${ingredient.unit} di ${ingredient.name}?`, pending: { field: 'ingredient_amount', frame, index } };
  }
  if (toStockUnit(item, ingredient) === null) {
    return {
      type: 'ask', notes,
      question: `${ingredient.name} è gestito in ${ingredient.unit}: non converto ${formatQty(item.amount)} ${item.unit}. Quanti ${ingredient.unit}?`,
      pending: { field: 'ingredient_amount', frame, index },
    };
  }
  return null;
}

export function buildFrame(frame: Frame, catalog: Catalog, notes: string[] = []): Built {
  const recipe = (id: string) => catalog.recipes.find((r) => r.id === id)!;
  const ingredient = (id: string) => catalog.ingredients.find((r) => r.id === id)!;

  switch (frame.kind) {
    case 'preparation': {
      const base = frame.recipeId && recipe(frame.recipeId);
      if (!base || !base.preparation) {
        const choices = catalog.recipes.filter(r => r.preparation).slice(0, 3);
        return { type: 'ask', notes, question: 'Quale semilavorato hai preparato? Scrivi il nome della ricetta.',
          pending: { field: 'base_recipe', frame, options: choices.filter(r => r.name.length <= 20).map(r => ({ label: r.name, value: r.name })) } };
      }
      if (!frame.doses) return { type: 'ask', notes,
        question: `Quante dosi di ${base.name} hai preparato? Le dosi servono per scaricare gli ingredienti.`,
        pending: { field: 'base_doses', frame, options: [1, 2, 3].map(n => ({ label: n === 1 ? '1 dose' : n + ' dosi', value: n + ' dosi' })) } };
      if (!frame.actual || !frame.unit) return { type: 'ask', notes,
        question: `Quanta base hai ottenuto da ${formatQuantityFull(frame.doses)} ${frame.doses === 1 ? 'dose' : 'dosi'} di ${base.name}? Scrivi la quantità effettiva${base.preparation.unit ? ' in ' + base.preparation.unit : ' con l’unità'}.`,
        pending: { field: 'base_actual', frame } };
      const { doses, actual, unit } = frame;
      return { type: 'write', frame, notes, draft: { actionId: 'production.make_preparation', payload: { recipeId: base.id, doses, actual, unit } } };
    }
    case 'plan':
    case 'produced': {
      const items = [];
      for (const [index, item] of frame.items.entries()) {
        const ref = recipe(item.recipeId);
        const batches = toBatches(item, ref);
        if ('ask' in batches) return askRecipeItem(frame, index, item, ref, batches.ask, notes);
        items.push({
          recipeId: ref.id, recipeName: ref.name, batchCount: batches.batchCount, line: batches.line,
          requestedPieces: batches.requestedPieces, piecesPerBatch: batches.piecesPerBatch,
          correctedFrom: item.correctedFrom ?? null,
          ...(frame.kind === 'plan' && item.planChange ? { planChange: item.planChange } : {}),
          ...(frame.kind === 'produced' && item.correctedFrom != null
            ? { correctionUnit: batches.requestedPieces == null ? 'batches' : 'pieces' } : {}),
          // Solo per la produzione fatta: i pezzi ottenuti dichiarati viaggiano con la riga.
          ...(frame.kind === 'produced' && item.obtained !== undefined && item.obtained !== null ? { obtainedPieces: item.obtained } : {}),
        });
      }
      return frame.kind === 'plan'
        ? { type: 'write', frame, notes, draft: { actionId: 'production.plan_set', payload: {
          planDate: frame.date, items, ...(frame.stockCount ? { stockCount: frame.stockCount } : {}),
        } } }
        : { type: 'write', frame, notes, draft: { actionId: 'production.quick_produce', payload: { items } } };
    }
    case 'order': {
      const lines = [];
      for (const [index, item] of frame.lines.entries()) {
        const ref = ingredient(item.ingredientId);
        const open = askIngredient(frame, index, item, ref, notes);
        if (open) return open;
        const stock = toStockUnit(item, ref)!;
        lines.push({ ingredientProductId: ref.id, name: ref.name, quantity: stock.quantity, unit: stock.unit, unitPrice: ref.unitPrice });
      }
      let supplierId = frame.supplierId;
      if (!supplierId) {
        // Senza fornitore detto: vale quello abituale degli ingredienti, se è uno solo.
        const usual = [...new Set(frame.lines.map((l) => ingredient(l.ingredientId).supplierId))];
        if (usual.length === 1 && usual[0]) supplierId = usual[0];
      }
      if (!supplierId) {
        return {
          type: 'ask', notes,
          question: 'A quale fornitore? Scrivi il nome di un fornitore già presente nel gestionale.',
          pending: { field: 'supplier', frame },
        };
      }
      // Fornitore collegato a BakeryOs: niente bozza, l'ordine nasce dal suo catalogo condiviso.
      const shared = catalog.suppliers.find((s) => s.id === supplierId)?.connected === true;
      return {
        type: 'write', frame: { ...frame, supplierId }, notes,
        draft: {
          actionId: shared ? 'orders.shared_place' : 'orders.draft_create',
          payload: { supplierId, supplierName: name(catalog, 'suppliers', supplierId), lines, expectedDate: frame.expectedDate },
        },
      };
    }
    case 'order_ref': {
      const actionId = { send: 'orders.send', cancel: 'orders.cancel', receive_all: 'receipts.receive_all', open_receipt: 'receipts.open' }[frame.op];
      return { type: 'write', frame, notes, draft: { actionId, payload: { supplierId: frame.supplierId, orderId: frame.orderId } } };
    }
    case 'arrival': {
      // Merce senza ordine e senza prodotto («registra la merce in più in un ricevimento senza ordine» a domanda chiusa,
      // «3 kg senza ordine»): si chiede quale prodotto è arrivato, con una domanda che resta aperta e ricorda che è fuori
      // dall'ordine. Prima la scrittura partiva senza prodotto («Dimmi quale prodotto…», nessuna domanda): la risposta
      // successiva poteva finire sotto un'altra domanda ancora aperta, quella sull'ordine.
      if (frame.withoutOrder && !frame.ingredientId) {
        const said = frame.received
          ? ` (${formatQty(frame.received.amount)}${frame.received.containerLabel ? ` ${frame.received.containerLabel}` : frame.received.unit ? ` ${frame.received.unit}` : ''})`
          : '';
        return {
          type: 'ask', notes, pending: { field: 'arrival_amount', frame },
          question: `Quale prodotto è arrivato senza ordine${said}? Scrivimi il nome com'è nel catalogo${frame.received ? '' : ' e la quantità'}.`,
        };
      }
      if (!frame.received) {
        // Senza ordine con il prodotto certo: la domanda dice cosa si registra e dove.
        if (frame.withoutOrder && frame.ingredientId) {
          const ref = ingredient(frame.ingredientId);
          return { type: 'ask', notes, question: `Quanti ${ref.unit} di ${ref.name} registro senza ordine?`, pending: { field: 'arrival_amount', frame } };
        }
        return { type: 'ask', notes, question: 'Quanto è arrivato? Scrivi la quantità ricevuta.', pending: { field: 'arrival_amount', frame } };
      }
      const known = frame.ingredientId ? ingredient(frame.ingredientId) : null;
      // Cartoni, sacchi, casse: quanto pesano non è dimostrabile da qui. Si chiede, non si converte.
      if (frame.received.containerLabel) {
        return {
          type: 'ask', notes, pending: { field: 'arrival_amount', frame },
          question: `Non converto ${formatQty(frame.received.amount)} ${frame.received.containerLabel}${known ? ` di ${known.name}` : ''}: ${known ? `quanti ${known.unit}` : 'quanto'} sono arrivati?`,
        };
      }
      if (frame.received.unitHole) {
        return { type: 'ask', notes, pending: { field: 'arrival_amount', frame }, question: `Non ho capito l'unità di misura: ${known ? `quanti ${known.unit} di ${known.name}` : 'quanto'} sono arrivati?` };
      }
      let received = frame.received.amount;
      let unit = frame.received.unit;
      if (frame.ingredientId) {
        const ref = ingredient(frame.ingredientId);
        const stock = convertQty(received, unit ?? ref.unit, ref.unit);
        if (stock === null) {
          return { type: 'ask', notes, question: `${ref.name} è gestito in ${ref.unit}: quanti ${ref.unit} sono arrivati?`, pending: { field: 'arrival_amount', frame } };
        }
        received = stock;
        unit = ref.unit;
      }
      return {
        type: 'write', frame, notes,
        draft: {
          actionId: frame.withoutOrder ? 'receipts.record_without_order' : 'receipts.record',
          payload: {
            orderId: frame.orderId, supplierId: frame.supplierId, ingredientProductId: frame.ingredientId,
            receivedQty: received, unit, saidExpected: frame.expected, lotNumber: frame.lotNumber,
            ...(frame.expectedUnit ? { saidExpectedUnit: frame.expectedUnit } : {}),
            ...(frame.split ? { split: true } : {}),
            expiryDate: frame.expiryDate, restNote: frame.restNote,
          },
        },
      };
    }
    case 'count': {
      const ref = ingredient(frame.item.ingredientId);
      const open = askIngredient(frame, 0, frame.item, ref, notes);
      if (open) return open;
      const stock = toStockUnit(frame.item, ref)!;
      return { type: 'write', frame, notes, draft: { actionId: 'inventory.count', payload: { ingredientProductId: ref.id, name: ref.name, countedQuantity: stock.quantity, unit: stock.unit } } };
    }
    case 'waste': {
      const ref = ingredient(frame.item.ingredientId);
      const open = askIngredient(frame, 0, frame.item, ref, notes);
      if (open) return open;
      const stock = toStockUnit(frame.item, ref)!;
      if (stock.quantity <= 0) return { type: 'ask', notes, question: `Quanto ${ref.name} hai scartato?`, pending: { field: 'ingredient_amount', frame, index: 0 } };
      return { type: 'write', frame, notes, draft: { actionId: 'inventory.waste', payload: { ingredientProductId: ref.id, name: ref.name, quantity: stock.quantity, unit: stock.unit, reason: frame.reason } } };
    }
    case 'counter_waste': {
      const ref = recipe(frame.item.recipeId);
      if (frame.item.amount === null || !(frame.item.amount > 0) || frame.item.unit === 'hole' || frame.item.unit === 'batches' || frame.item.unit === 'container') {
        return { type: 'ask', notes, question: `Quanti pezzi di ${ref.name}?`, pending: { field: 'recipe_pieces', frame, index: 0 } };
      }
      return { type: 'write', frame, notes, draft: { actionId: 'counter.waste', payload: { recipeId: ref.id, name: ref.name, quantity: frame.item.amount, reason: frame.reason } } };
    }
    case 'counter_close': {
      const closing = frame.closing !== false;
      if (frame.lines.length === 0 && !frame.nothingLeft) {
        return {
          type: 'ask', notes,
          question: 'Chiusura del banco: quanti pezzi sono avanzati? Scrivi ad esempio «3 cornetti e 2 crostate», oppure tocca «Niente avanzi».',
          pending: { field: 'counter_lines', frame, options: [{ label: 'Niente avanzi', value: 'niente' }] },
        };
      }
      for (const [index, item] of frame.lines.entries()) {
        if (item.amount === null || item.unit === 'hole' || item.unit === 'batches' || item.unit === 'container') {
          return { type: 'ask', notes, question: `Quanti pezzi di ${recipe(item.recipeId).name} ${frame.wasteOnly ? 'scarti' : closing ? 'sono avanzati' : 'hai contato'}?`, pending: { field: 'recipe_pieces', frame, index } };
        }
      }
      // Che cosa si fa dei pezzi contati. Una rilevazione non scarta niente; alla chiusura la
      // destinazione serve davvero, quindi — se il messaggio non la dice — si chiede (un tocco).
      const destination = frame.destination ?? (closing ? null : 'keep');
      const undecided = frame.lines.some((l) => (l.waste === undefined || l.waste === null) && (l.amount ?? 0) > 0);
      if (!frame.nothingLeft && undecided && destination === null) {
        return {
          type: 'ask', notes,
          question: 'Chiusura del banco: i pezzi avanzati li butti o li conservi per domani? Se ne butti solo una parte scrivimi ad esempio «butto 2 brioche e ne conservo 5».',
          pending: { field: 'counter_destination', frame, options: [{ label: 'Li butto', value: 'butto' }, { label: 'Li conservo', value: 'conservo' }] },
        };
      }
      return {
        type: 'write', frame, notes,
        draft: {
          actionId: 'counter.close',
          payload: {
            date: frame.date, nothingLeft: frame.nothingLeft, closing,
            ...(closing && !frame.wasteOnly && !frame.nothingLeft ? { countedExplicitly: true } : {}),
            lines: frame.lines.map((l) => ({
              recipeId: l.recipeId, name: recipe(l.recipeId).name, counted: frame.wasteOnly ? null : l.amount,
              waste: l.waste ?? (destination === 'waste' ? l.amount : 0),
            })),
          },
        },
      };
    }
    case 'sale': {
      for (const [index, item] of frame.lines.entries()) {
        if (item.amount === null || !(item.amount > 0) || item.unit === 'hole' || item.unit === 'batches' || item.unit === 'container' || item.unit === 'portions') {
          return { type: 'ask', notes, question: `Quanti pezzi di ${recipe(item.recipeId).name} hai venduto?`, pending: { field: 'recipe_pieces', frame, index } };
        }
      }
      return { type: 'write', frame, notes, draft: { actionId: 'sales.record', payload: { lines: frame.lines.map((l) => ({ recipeId: l.recipeId, name: recipe(l.recipeId).name, quantity: l.amount })) } } };
    }
    case 'booking': {
      for (const [index, item] of frame.items.entries()) {
        if (item.unit === 'portions' && item.amount && Number.isInteger(item.amount) && item.amount > 0) {
          const ref = recipe(item.recipeId);
          const n = item.amount;
          const yieldLine = ref.basePortions > 0
            ? ' Una dose della ricetta è da ' + formatQty(ref.basePortions) + ' porzioni.'
            : '';
          return {
            type: 'ask', notes,
            question: ref.name + ' per ' + formatQty(n) + ' porzioni.' + yieldLine + ' Prenoto un solo pezzo da ' + formatQty(n) + ' porzioni, oppure intendevi ' + formatQty(n) + ' pezzi?',
            pending: { field: 'workshop_portions', frame, index, options: [
              { label: '1 da ' + n + ' porzioni', value: 'un pezzo da ' + n + ' porzioni' },
              { label: n + ' pezzi', value: n + ' pezzi' },
            ] },
          };
        }
        if (item.amount === null || !Number.isInteger(item.amount) || item.amount <= 0 || item.unit === 'hole' || item.unit === 'batches' || item.unit === 'container' || item.unit === 'portions') {
          return { type: 'ask', notes, question: `Quanti pezzi di ${recipe(item.recipeId).name} per la prenotazione?`, pending: { field: 'recipe_pieces', frame, index } };
        }
      }
      if (!frame.customer) return { type: 'ask', notes, question: 'A nome di chi è la prenotazione?', pending: { field: 'customer', frame } };
      if (!frame.date) return { type: 'ask', notes, question: 'Per quale giorno è il ritiro?', pending: { field: 'date', frame } };
      return {
        type: 'write', frame, notes,
        draft: {
          actionId: 'bookings.create',
          payload: {
            customerName: frame.customer, pickupDate: frame.date, pickupTime: frame.time,
            items: frame.items.map((i) => ({
              recipeId: i.recipeId, quantity: i.amount,
              description: recipe(i.recipeId).name + (i.portionsPerPiece ? ' da ' + i.portionsPerPiece + ' porzioni' : ''),
            })),
          },
        },
      };
    }
    case 'check': {
      const items = [];
      for (const [index, item] of frame.items.entries()) {
        const ref = recipe(item.recipeId);
        const override = frame.yields?.[ref.id] ?? null;
        const effective: RecipeRef = override ? { ...ref, piecesPerBatch: override } : ref;
        // Pezzi senza resa: si chiede la resa di UNA dose (vale solo per la simulazione), non le infornate.
        if ((item.unit === 'pieces' || item.unit === null) && item.amount !== null && item.amount > 0 && effective.piecesPerBatch === null) {
          return { type: 'ask', notes, question: frame.simulationOnly ? 'Quanti pezzi di ' + ref.name + ' ottieni da una dose?' : yieldQuestion(ref.name), pending: { field: 'recipe_yield', frame, index } };
        }
        const batches = toBatches(item, effective);
        if ('ask' in batches) return askRecipeItem(frame, index, item, effective, batches.ask, notes);
        items.push({
          recipeId: ref.id, recipeName: ref.name, batchCount: batches.batchCount, line: batches.line,
          requestedPieces: batches.requestedPieces, piecesPerBatch: batches.piecesPerBatch, yieldOverride: override,
        });
      }
      return { type: 'write', frame, notes, draft: { actionId: 'production.plan_check', payload: { planDate: frame.date, items, existing: frame.existing ?? null } } };
    }
    case 'commercial': return buildCommercial(frame);
    case 'direct':
      return { type: 'ask', notes, question: 'Riscrivimi la richiesta per intero.', pending: { field: 'date', frame } };
    case 'booking_ref':
      return { type: 'write', frame, notes, draft: { actionId: 'bookings.set_status', payload: { customerName: frame.customer, status: frame.status } } };
    case 'oven':
      // La consultazione del forno non diventa mai una scrittura: ricostruita, ripropone la sua domanda aperta.
      if (frame.asking === 'recipe' || frame.asking === 'pieces') {
        return { type: 'ask', notes, pending: { field: 'workshop_oven', frame },
          question: frame.asking === 'recipe' ? 'Quale ricetta intendi per «' + frame.name + '»?'
            : 'Quanti pezzi devono essere pronti per le ' + frame.time + '?' };
      }
      return { type: 'ask', notes, question: ovenQuestionText(frame.asking, catalog.recipes.find((r) => r.id === frame.recipeId)?.name ?? 'questa ricetta'), pending: { field: 'oven_value', frame } };
    case 'recipe': {
      const [first] = frame.recipes;
      for (const [index, line] of first.ingredients.entries()) {
        if (line.quantity === null || !(line.quantity > 0) || line.unit === null) {
          // Una dose che non si legge resta aperta: mai una stima.
          return {
            type: 'ask', notes,
            question: `Nella ricetta «${first.name}» non leggo la dose di «${line.name}». Scrivimi quantità e unità (es. «250 g»).`,
            pending: { field: 'recipe_dose', frame, index },
          };
        }
      }
      if (first.piecesPerBatch === null) {
        return { type: 'ask', notes, question: `Per «${first.name}» la resa è incerta. Quanti pezzi ottieni da una dose?`, pending: { field: 'recipe_output_pieces', frame } };
      }
      if (first.basePortions === null) {
        const known = first.piecesPerBatch ? `Ho letto ${first.piecesPerBatch} pezzi per dose. ` : '';
        return { type: 'ask', notes, question: `${known}Quante porzioni rende «${first.name}»?`, pending: { field: 'recipe_portions', frame } };
      }
      return {
        type: 'write', frame, notes,
        draft: {
          actionId: 'recipes.import',
          payload: {
            name: first.name, basePortions: first.basePortions, notes: first.notes,
            ...(first.piecesPerBatch !== undefined ? { piecesPerBatch: first.piecesPerBatch } : {}),
            ingredients: first.ingredients.map((l) => ({
              name: l.name, quantity: l.quantity, unit: l.unit, productId: l.productId,
              ...(l.linkChoice ? { linkChoice: l.linkChoice } : {}),
            })),
          },
        },
      };
    }
  }
}

/**
 * Pulsanti della domanda «quante dosi?»: la dose che copre i pezzi detti e le due vicine, più «Togli» quando nel
 * messaggio c'erano altre ricette. Si risponde con un tocco; scrivere il numero resta possibile.
 */
function doseOptions(frame: Frame, pieces: number | null, portions: number | null): { label: string; value: string }[] {
  const fit = pieces && portions ? Math.max(1, Math.ceil(pieces / portions)) : 1;
  // «10 torte»: spesso una dose è un pezzo; il numero detto è un tocco, accanto alla dose che copre le porzioni.
  const said = pieces && Number.isInteger(pieces) && pieces > fit + 1 && pieces <= 999 ? pieces : fit + 2;
  const counts = [...new Set([fit, fit + 1, said])];
  const many = (frame.kind === 'plan' || frame.kind === 'produced' || frame.kind === 'booking' || frame.kind === 'check') && frame.items.length > 1;
  return [
    ...counts.map((n) => ({ label: `${n} ${n === 1 ? 'dose' : 'dosi'}`, value: String(n) })),
    ...(many ? [{ label: 'Togli', value: '0' }] : []),
  ];
}
