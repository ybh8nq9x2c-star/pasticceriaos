// DDT (094) e fatture già salvate (142). Due azioni con un unico catalogo:
//   • receipts.receive_document  «è arrivato tutto come da DDT»: crea i prodotti che mancano,
//     collega le righe, carica le quantità del documento dichiarate arrivate. UNA conferma.
//   • catalog.add_from_document  solo i prodotti e i collegamenti: nessun ricevimento, nessun carico.
// La foto dimostra che cosa RIPORTA il documento; il tap dichiara che cosa è ARRIVATO: le due
// provenienze restano distinte sulla riga (`docQuantity`/`docUnit` ≠ quantità ricevuta, `basis`).
// La fattura richiede prima i collegamenti, poi una conferma distinta del carico.
// `receiveDeliveryNote` usa il motore dei ricevimenti per entrambi i documenti.
// La chiave della proposta evita duplicati e lo stato viene ricontrollato sotto lock.
// Nessun fornitore nasce da qui: un prodotto nuovo appartiene a un fornitore GIÀ in anagrafica.
import { businessDayOf } from '@/lib/business-calendar';
import { formatQuantityFull } from '@/lib/units';
import { z } from 'zod';
import type { UnitOfMeasure } from '@/lib/database.types';
import * as documents from '@/modules/documents/service';
import type { CommercialDocument } from '@/modules/documents/types';
import { datesIn } from '@/modules/goods-receipts/ddt-table';
import * as receiving from '@/modules/goods-receipts/document-receiving';
import type { DeliveryNoteLine, DeliveryNoteOutcome } from '@/modules/goods-receipts/document-receiving';
import { documentKeys, itemKey, newProductName, proposeLink, type LinkCandidate, type LinkProposal } from '@/modules/goods-receipts/item-links';
import * as receipts from '@/modules/goods-receipts/service';
import type { ReceiptDetail, ReceiptLineView } from '@/modules/goods-receipts/types';
import { practiceCheck, type PracticeCheck } from '@/modules/goods-receipts/review';
import { convertQty } from '@/modules/goods-receipts/units';
import * as ordering from '@/modules/ordering/service';
import type { PurchaseOrder } from '@/modules/ordering/types';
import { fold, formatDate, formatQty, ofDate } from '../language';
import { sourceCoverage, supplierQuestionText } from '../reading';
import { reasonOf } from '../errors';
import { siteLink } from '../site-link';
import type { Catalog } from '../frames';
import type { ReceivingPatch } from '../receiving-amend';
import { arrivalChoice, checkSharedOrder, orderForDdt, routeArrival, sharedLink } from './shared-arrival';
import { chooseLinks, lineHead } from './link-choice';
import { askLineQuantity, toConfirm } from './documents';
import { channelLabel, WRITERS, blocked, type ActionContext, type PreviewResult, type WriteAction } from '../contract';

const uuid = z.string().uuid();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const unit = z.enum(['g', 'kg', 'ml', 'l', 'pz', 'bustina', 'foglio']);
const EPS = 0.00005;
const qty = (n: number, u: string) => `${formatQty(n)} ${u}`;
const round4 = (n: number) => Math.round(n * 10000) / 10000;

export const RECEIVE_ACTION = 'receipts.receive_document';
export const CATALOG_ACTION = 'catalog.add_from_document';
export const isReceivingAction = (actionId: string | null | undefined): boolean => actionId === RECEIVE_ACTION || actionId === CATALOG_ACTION;
/** Risposta scritta o pulsante che lascia una riga senza quantità: resta aperta, con il motivo. */
export const LEAVE_OPEN = 'Lascia aperta';

const lineSchema = z.object({
  invoiceLineId: uuid.optional(),
  code: z.string().max(100).nullable(),
  description: z.string().min(1).max(300),
  quantity: z.number().positive().nullable(), unit: unit.nullable(),
  unitSaid: z.string().max(20).nullable().optional(),
  doubt: z.enum(['unreadable', 'covered', 'empty', 'unit', 'alignment', 'unrecognized', 'arithmetic', 'cut']).nullable().optional(),
  check: z.object({ expected: z.number(), amount: z.number(), implied: z.number().positive().nullable() }).strict().nullable().optional(),
  /** Ciò che la lettura ha trovato sulla riga, com'era: non cambia con le risposte. */
  read: z.object({ quantity: z.number().positive().nullable(), unit: unit.nullable() }).strict(),
  /** Collegamento SCELTO da chi scrive. Assente = lo propone il gestionale, e se è incerto lo chiede. */
  link: z.union([z.object({ kind: z.literal('existing'), productId: uuid }).strict(), z.object({ kind: z.literal('new') }).strict()]).nullable().optional(),
  /** «Lascia aperta»: la riga resta nel ricevimento senza quantità, con il motivo. */
  skip: z.boolean().optional(),
  /** Totale arrivato DETTO per la riga (0 = non arrivata). `unit` null = l'unità della riga. */
  received: z.object({ quantity: z.number().min(0).max(1_000_000), unit: unit.nullable() }).strict().nullable().optional(),
}).strict();

const schema = z.object({
  arrivalChoice, invoiceId: uuid.optional(),
  supplierId: uuid.nullable(), supplierSaid: z.string().max(200).nullable(),
  number: z.string().max(100).nullable(), date: isoDate.nullable(), numberOpen: z.boolean().optional(),
  orderId: uuid.nullable(),
  lines: z.array(lineSchema).max(120),
  /** «Scelgo riga per riga»: le righe incerte si chiedono una alla volta. */
  links: z.enum(['each']).nullable().optional(),
}).strict();
export type ReceivingPayload = z.infer<typeof schema>;
const entrySchema = z.union([schema, z.object({ invoiceId: uuid }).strict()]);
type Entry = z.infer<typeof entrySchema>;
type PayloadLine = ReceivingPayload['lines'][number];

interface Resolved {
  mode: 'receive' | 'catalog';
  supplierId: string; supplierName: string; number: string | null; date: string | null; orderId: string | null;
  command: receiving.DeliveryNoteCommand;
  /** Righe del documento con quantità e unità: vanno in archivio insieme alla foto. */
  archive: { description: string; quantity: number; unit: UnitOfMeasure; key: string }[];
  coverage: 'complete' | 'partial';
  rows: number;
}

// ── Rettifiche scritte («del burro ne sono arrivati 8 kg», «la riga 2 è Farina 00») ──
export function receivingRows(payload: unknown, catalog: Catalog): { description: string; product: string | null }[] {
  const parsed = schema.safeParse(payload);
  if (!parsed.success) return [];
  return parsed.data.lines.map((l) => ({
    description: l.description,
    product: l.link?.kind === 'existing' ? catalog.ingredients.find((i) => i.id === (l.link as { productId: string }).productId)?.name ?? null : null,
  }));
}

/** Applica le rettifiche al payload della proposta. Una quantità detta chiude il dubbio sulla riga; un collegamento scelto resta scelto. */
export function patchReceiving(payload: unknown, patches: readonly ReceivingPatch[]): Record<string, unknown> | null {
  const parsed = schema.safeParse(payload);
  if (!parsed.success) return null;
  const next = structuredClone(parsed.data);
  for (const patch of patches) {
    const line = next.lines[patch.index];
    if (!line) return null;
    if (patch.received) { line.received = patch.received; delete line.skip; }
    if (patch.link) line.link = patch.link;
  }
  return next;
}

// ── Costruzione del riepilogo ────────────────────────────────────────────────
interface Row {
  index: number; key: string; code: string | null; description: string;
  link: 'existing' | 'new' | 'open';
  product: LinkCandidate | null;
  via: 'verified' | 'code' | 'name' | 'chosen' | null;
  newName: string | null; newUnit: UnitOfMeasure | null;
  /** Unità in cui la riga si registra. */
  unit: UnitOfMeasure;
  /** Totale arrivato voluto per la riga, in `unit`; null = la quantità non cambia. */
  total: number | null;
  /** Ciò che il documento riporta, in `unit` (null se non convertibile). */
  documented: number | null;
  docQuantity: number | null; docUnit: string | null;
  basis: 'as_document' | 'stated';
  reason: string | null;
  lineId: string | null; orderLineId: string | null; seenPosted: number;
  /** Già caricato per questa riga, in `unit`. */
  posted: number;
  /** Ciò che questa conferma carica, in `unit`. */
  delta: number;
  note: string | null;
  include: boolean;
}

const VIA: Record<NonNullable<Row['via']>, string> = { verified: 'collegamento già verificato', code: 'stesso codice articolo', name: 'stesso nome', chosen: 'scelto da te' };
const docKeyPrefix = (number: string | null, date: string | null) => `${fold(number ?? '').replace(/\s+/gu, '') || date || 'ddt'}·`;
const head = lineHead;
const settledByStatement = (l: PayloadLine) => !!l.received && (l.received.quantity === 0 || l.received.unit !== null || l.unit !== null);
const needsQuantity = (l: PayloadLine) => !l.skip && !settledByStatement(l) && (l.quantity === null || l.unit === null || toConfirm(l));

function whyNoQuantity(l: PayloadLine): string {
  const seen = l.read.quantity !== null ? `sul documento: ${formatQty(l.read.quantity)}${l.unitSaid ? ` ${l.unitSaid}` : l.read.unit ? ` ${l.read.unit}` : ''}` : null;
  if (l.unitSaid && l.unit === null) return `unità «${l.unitSaid}» non convertibile: serve la quantità in kg, g, l, ml o pz${seen ? ` (${seen})` : ''}`;
  if (l.doubt === 'arithmetic') return `quantità da verificare: i numeri della riga non tornano${seen ? ` (${seen})` : ''}`;
  if (l.doubt === 'cut') return `quantità da verificare: la foto potrebbe tagliare la riga${seen ? ` (${seen})` : ''}`;
  return `quantità${l.unit === null ? ' e unità' : ''} da indicare${seen ? ` (${seen})` : ''}`;
}

type Decided = { kind: 'existing'; product: LinkCandidate; via: NonNullable<Row['via']> } | { kind: 'new' } | { kind: 'undecided'; proposal: Extract<LinkProposal, { kind: 'ambiguous' }> };

async function build(mode: 'receive' | 'catalog', payload: ReceivingPayload, ctx: ActionContext, invoice?: CommercialDocument): Promise<PreviewResult<Resolved>> {
  const what = mode === 'receive' ? 'registrare la merce arrivata' : 'aggiungere i prodotti al catalogo';
  if (!ctx.source && !invoice) return blocked(`Per ${what} da un DDT mi serve la foto o il PDF del documento.`);
  const supplier = ctx.catalog.suppliers.find((s) => s.id === payload.supplierId);
  if (!supplier) {
    if (invoice || !ctx.source) return blocked('Verifica il fornitore della fattura in Fornitori prima di procedere.');
    return {
      kind: 'ask', field: 'supplier',
      question: `${supplierQuestionText(ctx.source.text, payload.supplierSaid, ctx.catalog)} Da questa chat non si possono aggiungere nuovi fornitori: scrivimi il nome di un fornitore già presente, oppure aggiungilo dall'app (Fornitori › Nuovo) e poi scrivimi il suo nome. Tengo il documento da parte.`,
    };
  }
  if (payload.lines.length === 0) {
    return blocked(mode === 'receive'
      ? 'In questo DDT non leggo le righe degli articoli: non ho quantità da proporre. Scrivimi «apri ricevimento» per aprirlo con la foto allegata, e dimmi tu cosa è arrivato.'
      : 'In questo DDT non leggo le righe degli articoli: non ho prodotti da proporre.');
  }
  if (mode === 'receive' && !payload.date) return { kind: 'ask', field: 'date', question: 'Non leggo la data del DDT. Che data porta?' };
  if (payload.numberOpen && !payload.number) {
    return {
      kind: 'ask', field: 'number',
      question: 'Il numero di questo DDT nella foto non si legge per intero: non uso il pezzo che si vede. Scrivimelo com\'è stampato, oppure tocca «Senza numero».',
      options: [{ label: 'Senza numero', value: 'senza numero' }],
    };
  }

  const state = await receiving.loadReceivingState({ supplierId: supplier.id, number: invoice ? null : payload.number, date: payload.date });
  const twins = ctx.source && !invoice ? await documents.findDocumentTwins({ sha: ctx.source.sha256, supplierId: supplier.id, documentType: 'delivery_note', number: payload.number, date: payload.date }) : [];
  const sameFile = twins.find((t) => t.relation === 'same_file') ?? null;
  const name = `${invoice ? 'Fattura' : 'DDT'}${payload.number ? ` n. ${payload.number}` : ''}`;

  // ── Il ricevimento di QUESTO documento, se c'è già (stesso fornitore, numero e data; senza numero, lo stesso file) ──
  let receipt: ReceiptDetail | null = state.receipt;
  if (mode === 'receive' && !receipt && sameFile) {
    const live = (await documents.getDocumentLinks(sameFile.id)).receipts.filter((r) => r.status !== 'cancelled');
    const last = live[live.length - 1];
    if (last) receipt = await receipts.getReceipt(last.id);
  }
  if (mode === 'receive' && receipt?.status === 'completed') {
    const loaded = receipt.lines.filter((l) => l.qtyPosted > EPS);
    return {
      kind: 'done',
      message: [
        `${name} di ${supplier.name} è già stato ricevuto${receipt.completedAt ? ` (${formatDate(businessDayOf(receipt.completedAt), ctx.today)})` : ''}: non carico nulla una seconda volta.`,
        ...loaded.slice(0, 12).map((l) => `• ${l.productName ?? l.rawProductName}: ${qty(l.qtyPosted, l.unit)}`),
        ...(loaded.length > 12 ? [`…e altre ${loaded.length - 12} righe`] : []),
        'Residuo da ricevere: nessuno.',
      ].join('\n'),
    };
  }

  // ── Collegamenti: una scelta, mai una somiglianza ──────────────────────────
  const decided: Decided[] = payload.lines.map((l) => {
    if (l.link?.kind === 'new') return { kind: 'new' };
    if (l.link?.kind === 'existing') {
      const chosen = state.products.find((p) => p.id === (l.link as { productId: string }).productId);
      if (chosen) return { kind: 'existing', product: { id: chosen.id, name: chosen.name, unit: chosen.unit }, via: 'chosen' };
    }
    const proposal = proposeLink({ code: l.code, description: l.description, unit: l.unit ?? l.received?.unit ?? null }, supplier.id, state.products, state.links);
    if (proposal.kind === 'existing') return { kind: 'existing', product: proposal.product, via: proposal.via };
    return proposal.kind === 'new' ? { kind: 'new' } : { kind: 'undecided', proposal };
  });
  const undecided = decided.flatMap((d, i) => (d.kind === 'undecided' ? [{ i, proposal: d.proposal }] : []));
  if (undecided.length > 0) {
    return chooseLinks<PayloadLine['link'], PayloadLine, ReceivingPayload>(payload, undecided, {
      none: { kind: 'new' }, existing: (productId) => ({ kind: 'existing', productId }),
      noneOne: 'Prodotto nuovo', noneAll: 'Sono prodotti nuovi',
      askOne: (has) => (has ? 'È uno di questi ingredienti, o un prodotto distinto?' : 'La creo come prodotto distinto?'),
      hintOne: (row) => `Per collegarla a un altro ingrediente scrivimi «la riga ${row} è» seguito dal suo nome.`,
      askAll: 'Sono prodotti nuovi, distinti da quelli che hai? Non collego nulla finché non lo dici tu.',
    });
  }

  const keys = invoice ? invoice.lines.map(l => 'invoice·' + l.id) : documentKeys(payload.lines);
  const taken = new Set(state.takenNames);
  const linkOf = (i: number) => decided[i] as Exclude<Decided, { kind: 'undecided' }>;
  const names = payload.lines.map((l, i) => {
    if (linkOf(i).kind !== 'new') return null;
    const proposed = newProductName(l.description, supplier.name, l.code, taken);
    taken.add(proposed.trim().toLowerCase());
    return proposed;
  });

  // ── Solo catalogo: prodotti e collegamenti, nessuna quantità ───────────────
  if (mode === 'catalog') {
    const lines: DeliveryNoteLine[] = [];
    const fresh: string[] = [];
    const chosen: string[] = [];
    const known: string[] = [];
    const out: string[] = [];
    for (const [i, l] of payload.lines.entries()) {
      const d = linkOf(i);
      const base = { key: keys[i], description: l.description, code: l.code, lineId: null, orderLineId: null, seenPosted: 0, quantity: null, expected: null, docQuantity: null, docUnit: null, basis: 'as_document' as const, openReason: null,
        ...(invoice ? { invoiceLineId: invoice.lines[i].id, position: i + 1 } : {}) };
      if (invoice && !itemKey(l)) return blocked(`Controlla il codice e il nome della riga ${i + 1} sulla fattura.`);
      if (d.kind === 'existing') {
        if (invoice && l.unit && convertQty(1, l.unit, d.product.unit) === null) {
          return blocked(`La riga ${i + 1} è in ${l.unit}. «${d.product.name}» è in ${d.product.unit}. Scegli un altro ingrediente o crea un prodotto nella stessa unità della fattura.`);
        }
        if (invoice ? invoice.lines[i].ingredientProductId === d.product.id : d.via !== 'chosen') {
          known.push(`${head(i, l)} → ${d.product.name} (${VIA[d.via]})`); continue;
        }
        chosen.push(`${head(i, l)} → ${d.product.name}`);
        lines.push({ ...base, link: 'existing', productId: d.product.id, newName: null, newUnit: null, linkKey: itemKey(l), unit: invoice ? l.unit! : d.product.unit });
        continue;
      }
      const stockUnit = l.unit ?? l.received?.unit ?? null;
      if (!stockUnit) { out.push(`${head(i, l)} — unità «${l.unitSaid ?? 'non letta'}»: non è un'unità di magazzino e non la scelgo io`); continue; }
      fresh.push(`${head(i, l)} → «${names[i]}» in ${stockUnit}`);
      lines.push({ ...base, link: 'new', productId: null, newName: names[i], newUnit: stockUnit, linkKey: itemKey(l), unit: stockUnit });
    }
    if (lines.length === 0) {
      return {
        kind: 'done',
        message: [
          invoice ? 'Tutte le righe della fattura sono già collegate agli ingredienti.' :
            out.length === 0 ? `I prodotti di questo ${name} sono già a catalogo: non c'è nulla da aggiungere.` : `Di questo ${name} non posso aggiungere prodotti da qui.`,
          ...known.slice(0, 12).map((k) => `• ${k}`),
          ...out.slice(0, 8).map((o) => `• ${o}`),
          ...(out.length > 0 ? ['Per queste righe crea il prodotto dal sito (Ingredienti), scegliendo tu l\'unità.'] : []),
        ].join('\n'),
      };
    }
    return {
      kind: 'ready',
      title: `${invoice ? 'Collegare ingredienti' : 'Aggiungere prodotti al catalogo'} · ${name} · ${supplier.name}`,
      confirmLabel: invoice ? 'Salva collegamenti' : 'Aggiungi prodotti',
      lines: [
        ...(fresh.length > 0 ? [`Prodotti nuovi (${fresh.length}), fornitore ${supplier.name}:`, ...fresh] : []),
        ...(chosen.length > 0 ? [`Righe che collego a ingredienti che hai già (${chosen.length}):`, ...chosen] : []),
        ...(known.length > 0 ? [`Già a catalogo (${known.length}): non cambiano.`, ...known.slice(0, 6), ...(known.length > 6 ? [`…e altre ${known.length - 6}`] : [])] : []),
        ...(out.length > 0 ? [`Restano fuori (${out.length}):`, ...out] : []),
        `${fresh.length > 0 ? `Creo ${fresh.length === 1 ? 'un prodotto' : `${fresh.length} prodotti`}` : 'Non creo prodotti'}${chosen.length > 0 ? ` e collego ${chosen.length === 1 ? 'una riga' : `${chosen.length} righe`}` : ''}. ${invoice ? 'I prodotti nuovi nascono senza prezzo. L’IVA e i prezzi a catalogo restano invariati.' : 'I prodotti nascono senza prezzo: i prezzi del DDT non sono prezzi verificati.'}`,
        ...(invoice ? ['Per cambiare un abbinamento scrivi «la riga 2 è Farina 00» o «la riga 2 è un prodotto nuovo».'] : []),
        'Nessun carico a magazzino, nessun ricevimento.',
      ],
      resolved: {
        mode, supplierId: supplier.id, supplierName: supplier.name, number: payload.number, date: payload.date, orderId: null,
        command: { mode: 'catalog', ...(invoice ? { invoiceId: invoice.id } : {}), supplierId: supplier.id, number: payload.number, date: payload.date, orderId: null, receiptId: null, incomplete: false, lines },
        archive: [], coverage: !invoice && ctx.source ? sourceCoverage(ctx.source.text, ctx.source.issues) : invoice?.readingCoverage ?? 'partial', rows: payload.lines.length,
      },
      state: { products: state.products.length, links: state.links.length },
    };
  }

  // ── Quantità: si chiede solo ciò che la lettura non dà con sufficiente evidenza ──
  if (!ctx.source) return blocked('Mi serve la foto o il PDF del documento.');
  let reusedQuantities = 0;
  let lines = payload.lines;
  if (lines.some(needsQuantity) && sameFile && sameFile.linesCount === lines.length) {
    // Lo stesso file è già in archivio con le sue righe: le quantità confermate allora non si ridettano.
    const archived = (await documents.getDocument(sameFile.id)).lines;
    lines = lines.map((l, i) => {
      const was = archived[i];
      if (!needsQuantity(l) || !was || was.description.trim() !== l.description.trim()) return l;
      reusedQuantities++;
      return { ...l, quantity: was.quantity, unit: was.unit, doubt: null, check: null };
    });
  }
  const open = lines.findIndex(needsQuantity);
  if (open >= 0) return askLineQuantity(lines, open, { label: LEAVE_OPEN, value: LEAVE_OPEN.toLowerCase() });

  // ── Ordine: uno solo, dimostrato dai prodotti collegati ────────────────────
  const linked = new Set(decided.flatMap((d) => (d.kind === 'existing' ? [d.product.id] : [])));
  let order: PurchaseOrder | null = null;
  let otherOrders = 0;
  if (receipt) {
    order = receipt.purchaseOrderId ? await ordering.getOrder(receipt.purchaseOrderId) : null;
    if (order) {
      const review = await checkSharedOrder(order.marketplaceOrderId, order.id, { actionId: RECEIVE_ACTION, payload });
      if (review) return review;
    }
  } else {
    const found = await orderForDdt(RECEIVE_ACTION, payload, supplier.id, linked, decided.some(d => d.kind !== 'existing'), ctx.today);
    if (found.decision) return found.decision;
    order = found.order;
    otherOrders = found.others;
  }
  // La sessione aperta dell'ordine (061): la merce di questo DDT entra lì.
  if (!receipt && order) {
    const session = (await receipts.listReceipts({ status: ['draft', 'expected', 'partial'] })).find((r) => r.purchaseOrderId === order!.id);
    if (session) receipt = await receipts.getReceipt(session.id);
  }
  const prefix = docKeyPrefix(payload.number, payload.date);
  const docKeys = keys.map((k) => `${prefix}${k}`.slice(0, 240));
  if (receipt) {
    // Quantità scritte dal sito e non ancora confermate: non le carico io insieme a questo DDT.
    // Una quantità DETTA nell'app (basis «stated») è del sito anche sulle righe di questo DDT (4C: la pratica
    // si completa dall'app). Le altre righe di questo DDT si ricontrollano sotto, riga per riga.
    const mine = new Set(docKeys);
    const pendingSite = receipt.lines.filter((l) => l.qtyReceived > l.qtyPosted + EPS && !(l.documentKey && mine.has(l.documentKey) && l.receivedBasis !== 'stated'));
    if (pendingSite.length > 0) {
      return blocked(`Per ${order ? `l'ordine a ${supplier.name}` : `questo ${name}`} c'è un ricevimento aperto dal sito con quantità non ancora confermate (${pendingSite.map((l) => l.productName ?? l.rawProductName).slice(0, 3).join(', ')}). Completalo o svuotalo dal sito: non voglio caricare quantità che non mi hai detto tu.`);
    }
  }

  // ── Righe ──────────────────────────────────────────────────────────────────
  const claimedReceiptLines = new Set<string>();
  const claimedOrderLines = new Set<string>();
  const rows: Row[] = [];
  for (const [i, l] of lines.entries()) {
    const d = linkOf(i);
    let product = d.kind === 'existing' ? d.product : null;
    let via: Row['via'] = d.kind === 'existing' ? d.via : null;
    const said = l.received ?? null;
    const lineUnit = l.unit;
    const docQuantity = l.unitSaid ? l.read.quantity : l.quantity ?? l.read.quantity;
    const docUnit = l.unitSaid ?? lineUnit ?? l.read.unit;
    let total: number | null = null;
    let documented: number | null = null;
    let rowUnit: UnitOfMeasure | null = lineUnit;
    let basis: Row['basis'] = l.unitSaid ? 'stated' : 'as_document';
    let reason: string | null = null;
    let note: string | null = null;

    if (said) {
      basis = 'stated';
      if (said.quantity === 0) {
        total = 0;
        reason = 'dichiarata non arrivata';
      } else {
        const saidUnit = said.unit ?? lineUnit;
        const inLineUnit = lineUnit && saidUnit ? convertQty(said.quantity, saidUnit, lineUnit) : null;
        if (inLineUnit !== null && l.quantity !== null && !toConfirm(l)) { total = inLineUnit; documented = l.quantity; }
        else { total = said.quantity; rowUnit = saidUnit; }
        if (documented !== null && total < documented - EPS) reason = `arrivati ${qty(total, rowUnit!)} su ${qty(documented, rowUnit!)} del documento`;
        if (documented !== null && total > documented + EPS) note = `più del documento (${qty(documented, rowUnit!)})`;
      }
    } else if (l.skip || l.quantity === null || lineUnit === null) {
      reason = whyNoQuantity(l);
    } else {
      total = l.quantity;
      documented = l.quantity;
    }

    // Prodotto nuovo: nasce nell'unità della riga. Senza unità (o non arrivata) non nasce nulla.
    let link: Row['link'] = d.kind === 'existing' ? 'existing' : 'new';
    let newUnit: UnitOfMeasure | null = null;
    if (link === 'new') {
      if (rowUnit === null || total === 0 || (total === null && l.skip)) link = 'open';
      else newUnit = rowUnit;
    }
    // Unità incompatibile con l'ingrediente collegato: nessuna conversione inventata.
    if (link === 'existing' && product && rowUnit !== null && convertQty(1, rowUnit, product.unit) === null) {
      reason = `il documento è in ${rowUnit}, «${product.name}» è gestito in ${product.unit}: nessuna conversione nota. Dimmi la quantità in ${product.unit} («riga ${i + 1}: … ${product.unit}») o collegala a un altro prodotto`;
      link = 'open'; total = null; product = null; via = null;
    }
    const unitOfRow: UnitOfMeasure = rowUnit ?? product?.unit ?? 'pz';

    // Riga già nel ricevimento (lo stesso DDT è tornato), oppure riga dell'ordine che questa evade.
    let lineId: string | null = null;
    let orderLineId: string | null = null;
    let seenPosted = 0;
    let posted = 0;
    let additive = false;
    let existing: ReceiptLineView | null = receipt?.lines.find((x) => x.documentKey === docKeys[i]) ?? null;
    const orderLines = order && product ? order.lineItems.filter((li) => li.ingredientProductId === product!.id) : [];
    if (!existing && order && product && orderLines.length === 1 && !claimedOrderLines.has(orderLines[0].id)) {
      const oli = orderLines[0];
      const sessionLine = receipt?.lines.find((x) => x.orderLineItemId === oli.id && !x.documentKey && !claimedReceiptLines.has(x.id)) ?? null;
      if (sessionLine) { existing = sessionLine; additive = true; }
      else if (!receipt) orderLineId = oli.id;
      claimedOrderLines.add(oli.id);
    }
    if (existing) {
      claimedReceiptLines.add(existing.id);
      lineId = existing.id;
      seenPosted = existing.qtyPosted;
      const inRowUnit = convertQty(existing.qtyPosted, existing.unit, unitOfRow);
      if (inRowUnit === null && existing.qtyPosted > EPS) {
        reason = `per questa riga risultano già caricati ${qty(existing.qtyPosted, existing.unit)}, un'unità diversa da quella del documento: si completa dal sito`;
        total = null;
      } else posted = inRowUnit ?? 0;
      // Un carico già fatto non cambia prodotto: vale quello della riga.
      if (existing.qtyPosted > EPS && existing.productId && existing.productId !== product?.id) {
        const kept = state.products.find((p) => p.id === existing!.productId);
        if (kept) { product = { id: kept.id, name: kept.name, unit: kept.unit }; via = 'verified'; link = 'existing'; newUnit = null; }
      }
      if (total !== null) {
        if (additive) total = round4(posted + total);
        else if (total < posted - EPS) {
          if (said) return blocked(`Per «${l.description}» risultano già caricati ${qty(posted, unitOfRow)}: da qui non posso scendere a ${qty(total, unitOfRow)}. Una correzione al ribasso si fa dal magazzino, con una rettifica.`);
          total = null;
        }
      }
    }
    let delta = total === null ? 0 : Math.max(round4(total - posted), 0);

    // L'ordine non accetta più del suo residuo (ADR 002): l'eccedenza non si carica da qui.
    if (order && product && delta > EPS && orderLines.length > 0) {
      const residual = orderLines.reduce((sum, li) => sum + Math.max(convertQty(li.quantity - li.quantityReceived, li.unitSnapshot, unitOfRow) ?? 0, 0), 0);
      if (orderLines.some((li) => convertQty(1, unitOfRow, li.unitSnapshot) === null)) {
        reason = `l'ordine la aspetta in ${orderLines[0].unitSnapshot}, il documento è in ${unitOfRow}: nessuna conversione nota`;
        total = null; delta = 0;
      } else if (delta > residual + EPS) {
        reason = residual > EPS
          ? `il documento riporta ${qty(delta, unitOfRow)}, l'ordine ne aspetta ancora ${qty(round4(residual), unitOfRow)}: dimmi quanti ne carico su questo ordine («riga ${i + 1}: ${qty(round4(residual), unitOfRow)}»); l'eccedenza si registra dal sito, senza ordine`
          : `l'ordine risulta già evaso per questo prodotto: i ${qty(delta, unitOfRow)} del documento si registrano dal sito, senza ordine`;
        total = null; delta = 0;
      }
    } else if (order && product && delta > EPS && orderLines.length === 0) {
      note = [note, 'non è nell\'ordine: entra come merce non ordinata'].filter(Boolean).join('; ');
    }

    const changes = !existing || delta > EPS || (existing.openReason ?? null) !== reason || (!!product && existing.productId !== product.id);
    rows.push({
      index: i, key: docKeys[i], code: l.code, description: l.description, link, product, via,
      newName: link === 'new' ? names[i] : null, newUnit, unit: unitOfRow, total, documented, docQuantity, docUnit, basis, reason,
      lineId, orderLineId, seenPosted, posted, delta, note, include: changes,
    });
  }

  // 4C — la RPC carica TUTTE le quantità in bozza del ricevimento: entra solo ciò che questo riepilogo mostra.
  // Una bozza segnata nell'app («come sul DDT») che questa conferma non riscrive blocca, e lo si dice.
  if (receipt) {
    const covered = new Set(rows.filter((r) => r.include && r.lineId && r.total !== null).map((r) => r.lineId!));
    const unseen = receipt.lines.filter((l) => l.qtyReceived > l.qtyPosted + EPS && !covered.has(l.id));
    if (unseen.length > 0) {
      const link = siteLink(`/receipts/${receipt.id}`);
      return blocked(`Per ${order ? `l'ordine a ${supplier.name}` : `questo ${name}`} il ricevimento ha quantità in bozza segnate nell'app che questo riepilogo non mostra (${unseen.map((l) => l.productName ?? l.rawProductName).slice(0, 3).join(', ')}): non le carico io. Completalo dall'app${link ? `: ${link}` : ''}, oppure dimmi la quantità arrivata di quelle righe.`);
    }
  }
  const included = rows.filter((r) => r.include);
  const loading = rows.filter((r) => r.delta > EPS);
  const creating = included.filter((r) => r.link === 'new');
  const stillOpen = rows.filter((r) => r.reason !== null);
  if (receipt && receipt.lines.some((x) => x.documentKey?.startsWith(prefix)) && loading.length === 0 && creating.length === 0) {
    // Già ricevuto: si mostra l'esito e ciò che resta, senza riproporre il carico.
    const done = receipt.lines.filter((x) => x.documentKey?.startsWith(prefix) && x.qtyPosted > EPS);
    return {
      kind: 'done',
      message: [
        `${name} di ${supplier.name} è già stato registrato: non carico nulla una seconda volta.`,
        ...done.slice(0, 12).map((x) => `• ${x.productName ?? x.rawProductName}: ${qty(x.qtyPosted, x.unit)}`),
        ...(stillOpen.length > 0 ? [`Restano aperte (${stillOpen.length}):`, ...stillOpen.slice(0, 8).map((r) => `• ${head(r.index, r)} — ${r.reason}`), 'Per una riga arrivata dopo scrivimi ad esempio «riga 3: 5 kg».'] : ['Residuo da ricevere: nessuno.']),
      ].join('\n'),
    };
  }
  if (loading.length === 0 && creating.length === 0) {
    // Nulla da caricare ADESSO, ma una quantità detta può sbloccare una riga: la bozza resta aperta
    // (collegamenti e risposte già dati non si perdono) e si chiede proprio quella.
    const fixable = stillOpen.find((r) => !lines[r.index].skip && lines[r.index].received?.quantity !== 0);
    if (fixable) {
      return {
        kind: 'ask', field: 'line_quantity', index: fixable.index,
        question: [
          `Di questo ${name} non c'è nessuna riga che posso caricare adesso:`,
          ...stillOpen.slice(0, 8).map((r) => `• ${head(r.index, r)} — ${r.reason}`),
          `Scrivimi quanto è arrivato per la riga ${fixable.index + 1}, con l'unità (es. «2 kg»), oppure riga per riga («riga ${fixable.index + 1}: 2 kg»). Tengo il documento da parte.`,
        ].join('\n'),
      };
    }
    return blocked([
      `Di questo ${name} non c'è nessuna riga che posso caricare adesso:`,
      ...stillOpen.slice(0, 8).map((r) => `• ${head(r.index, r)} — ${r.reason}`),
      'Dimmi le quantità arrivate riga per riga (es. «riga 1: 5 kg»), oppure scrivimi «apri ricevimento» e completalo dal sito.',
    ].join('\n'));
  }

  const coverage = sourceCoverage(ctx.source.text, ctx.source.issues);
  const quantityOf = (r: Row): string => {
    if (r.delta <= EPS) return r.posted > EPS ? `già caricati ${qty(r.posted, r.unit)}` : 'nessun carico';
    const converted = r.product && r.product.unit !== r.unit ? convertQty(r.delta, r.unit, r.product.unit) : null;
    const from = r.docUnit && r.docQuantity !== null && fold(r.docUnit) !== r.unit ? ` (sul DDT ${formatQty(r.docQuantity)} ${r.docUnit}: quantità detta da te)` : '';
    return [
      `${qty(r.delta, r.unit)}${converted !== null ? ` = ${qty(converted, r.product!.unit)} a magazzino` : ''}${from}`,
      r.posted > EPS ? `già caricati ${qty(r.posted, r.unit)}` : null,
      r.basis === 'stated' && !from ? 'quantità detta da te' : null,
      r.note,
    ].filter(Boolean).join(' · ');
  };
  // Righe che questo DDT ha già caricato per intero: si dichiarano in una riga sola, non si ripropongono.
  const settled = rows.filter((r) => r.reason === null && r.delta <= EPS && r.posted > EPS);
  const existingRows = rows.filter((r) => r.link === 'existing' && r.reason === null && !settled.includes(r));
  const newRows = rows.filter((r) => r.link === 'new' && r.reason === null && !settled.includes(r));
  const partialRows = rows.filter((r) => r.reason !== null && r.delta > EPS);
  const openRows = rows.filter((r) => r.reason !== null && r.delta <= EPS);
  const target = (r: Row) => (r.link === 'existing' ? `${r.product!.name}${r.via ? ` (${VIA[r.via]})` : ''}` : r.link === 'new' ? `nuovo prodotto «${r.newName}» in ${r.newUnit}` : 'da collegare');
  const partial = stillOpen.length > 0 || coverage === 'partial';
  const effects = [
    creating.length > 0 ? `creo ${creating.length === 1 ? 'un prodotto' : `${creating.length} prodotti`}` : null,
    'collego le righe indicate',
    `registro la merce ricevuta (${loading.length} ${loading.length === 1 ? 'riga' : 'righe'})`,
  ].filter(Boolean).join(', ');

  const command: receiving.DeliveryNoteCommand = {
    mode: 'receive', supplierId: supplier.id, number: payload.number, date: payload.date, orderId: order?.id ?? null,
    receiptId: receipt?.id ?? null, incomplete: coverage === 'partial',
    lines: included.map((r) => ({
      key: r.key, description: r.description, code: r.code, link: r.link,
      productId: r.link === 'existing' ? r.product!.id : null, newName: r.newName, newUnit: r.newUnit,
      linkKey: r.link === 'open' ? null : itemKey({ code: r.code, description: r.description }),
      lineId: r.lineId, orderLineId: r.orderLineId, seenPosted: r.seenPosted,
      quantity: r.link === 'open' ? (r.total === 0 ? 0 : null) : r.total, unit: r.unit,
      expected: r.documented, docQuantity: r.docQuantity, docUnit: r.docUnit ? r.docUnit.slice(0, 20) : null,
      basis: r.basis, openReason: r.reason ? r.reason.slice(0, 200) : null,
    })),
  };

  const repeat = await receiving.previewRepeat(command, new Map(included.map(r => [r.key, r.delta])));
  if (repeat) command.repeatReview = repeat.review;
  return {
    kind: 'ready',
    title: `Merce arrivata · ${name} · ${supplier.name}`,
    confirmLabel: repeat ? 'È un’altra consegna' : 'Registra arrivo',
    lines: [
      ...(repeat ? [repeat.message] : []),
      `DDT ${ofDate(payload.date!, ctx.today)} · ${rows.length} rig${rows.length === 1 ? 'a' : 'he'} · ${order ? `ordine ${ofDate(order.orderDate, ctx.today)}: ordinato, documentato e ricevuto restano sulla stessa riga` : 'senza ordine'}`,
      ...(!order && otherOrders > 0 ? [`Con ${supplier.name} c'è un ordine aperto, ma nessuna riga di questo DDT è collegata a un suo prodotto: lo registro come merce senza ordine.`] : []),
      ...(settled.length > 0 ? [`Già registrate con questo DDT, non le ricarico (${settled.length}): ${settled.slice(0, 4).map((r) => r.product?.name ?? r.description).join(', ')}${settled.length > 4 ? `, e altre ${settled.length - 4}` : ''}.`] : []),
      ...(existingRows.length > 0 ? [`Già a catalogo (${existingRows.length}):`, ...existingRows.map((r) => `${head(r.index, r)} → ${target(r)} · ${quantityOf(r)}`)] : []),
      ...(newRows.length > 0 ? [`Prodotti nuovi (${newRows.length}), fornitore ${supplier.name}:`, ...newRows.map((r) => `${head(r.index, r)} → ${target(r)} · ${quantityOf(r)}`)] : []),
      ...(partialRows.length > 0 ? [`Arrivate in parte (${partialRows.length}):`, ...partialRows.map((r) => `${head(r.index, r)} → ${target(r)} · ${quantityOf(r)} — ${r.reason}`)] : []),
      ...(openRows.length > 0 ? [`Restano aperte, non le carico (${openRows.length}):`, ...openRows.map((r) => `${head(r.index, r)} → ${target(r)} — ${r.reason}`)] : []),
      ...(reusedQuantities > 0 ? [`Per ${reusedQuantities === 1 ? 'una riga' : `${reusedQuantities} righe`} uso la quantità che avevi già confermato archiviando questo documento.`] : []),
      ...(coverage === 'partial' ? ['Lettura parziale (foto tagliata): potrebbero mancare righe. Il ricevimento NON risulterà completo.'] : []),
      `Alla conferma ${effects}. ${partial ? 'Il ricevimento resta aperto per ciò che manca.' : 'Il ricevimento si chiude.'}`,
      'Con il tap dichiari che questa merce è arrivata fisicamente: la foto dice solo che cosa riporta il documento. I prodotti nuovi nascono senza prezzo; nessun prezzo del catalogo cambia.',
      'Per correggere scrivimi ad esempio «del burro ne sono arrivati 8 kg» oppure «riga 3: 8 kg».',
    ],
    resolved: {
      mode, supplierId: supplier.id, supplierName: supplier.name, number: payload.number, date: payload.date, orderId: order?.id ?? null, command,
      archive: lines.flatMap((l, i) => (l.quantity !== null && l.unit !== null ? [{ description: l.description, quantity: l.quantity, unit: l.unit, key: docKeys[i] }] : [])),
      coverage, rows: rows.length,
    },
    state: {
      repeat: repeat?.review,
      receipt: receipt ? [receipt.id, receipt.status, receipt.lines.map((x) => [x.id, x.qtyPosted, x.qtyReceived, x.productId, x.documentKey])] : null,
      order: order ? [order.id, order.status, order.lineItems.map((li) => [li.id, li.quantityReceived])] : null,
    },
  };
}

// ── 4C · Pratica del DDT: la lettura sul ricevimento dell'ordine, nessuna quantità arrivata ──
export const practiceLineSchema = lineSchema.extend({ uncertain: z.literal(true).optional() }).strict();
export type PracticeLine = z.infer<typeof practiceLineSchema>;

export interface PracticePlan {
  command: receiving.DeliveryNoteCommand;
  /** Ciò che la pagina mostrerà riga per riga (stessa definizione: review.practiceCheck). */
  rows: { description: string; product: string | null; check: PracticeCheck | null }[];
  /** Il ricevimento visto (null = lo apre la conferma): le sue righe vanno nello stato del riepilogo. */
  receipt: ReceiptDetail | null;
}

/** Perché la riga del DDT non è sicura, detto a chi la verifica nell'app. null = letta senza dubbi. */
function practiceDoubt(l: PracticeLine, unit: UnitOfMeasure, unplaced: readonly string[]): string | null {
  const seen = l.read.quantity !== null ? `${formatQty(l.read.quantity)} ${l.unitSaid ?? l.read.unit ?? unit}` : null;
  if (l.unitSaid && l.unit === null) return `unità «${l.unitSaid}» che non converto: scrivi la quantità arrivata in ${unit}`;
  if (l.quantity === null || l.unit === null) return 'la quantità sul DDT non si legge: scrivi quella arrivata';
  if (l.doubt === 'arithmetic') return `quantità da verificare: i numeri della riga non tornano (sul DDT ${seen})`;
  if (l.doubt === 'cut') return `quantità da verificare: la foto potrebbe tagliare la riga (sul DDT ${seen})`;
  if (l.doubt) return `quantità da verificare: la riga del DDT non si legge per intero (sul DDT ${seen})`;
  if (l.uncertain) return `la lettura non è sicura che ${seen} sia di questa riga: verifica la quantità`;
  if (unplaced.length > 0) return `la lettura segnala una quantità di riga incerta (${unplaced[0].slice(0, 60)}): verifica la quantità`;
  return null;
}

/**
 * Le righe del DDT letto, sul ricevimento dell'ordine: ciò che il documento riporta (quantità e unità
 * com'erano scritte), i dubbi della lettura come motivo aperto, il collegamento all'ingrediente solo se
 * certo. Nessuna quantità arrivata (la foto non è un carico), nessun prodotto creato, nessun collegamento
 * salvato (`linkKey` null). Le righe già sul ricevimento si riprendono con la loro chiave (ritentativo).
 * `elsewhere`: questo DDT è già su un ricevimento di un altro ordine.
 */
export async function planPractice(input: {
  supplierId: string; number: string | null; date: string; lines: readonly PracticeLine[]; unplaced: readonly string[];
  order: PurchaseOrder; receipt: ReceiptDetail | null; incomplete: boolean;
}): Promise<PracticePlan | { elsewhere: ReceiptDetail }> {
  const { supplierId, order, lines } = input;
  const state = await receiving.loadReceivingState({ supplierId, number: input.number, date: input.date });
  let receipt = input.receipt;
  if (state.receipt && state.receipt.id !== receipt?.id) {
    if (state.receipt.purchaseOrderId !== order.id) return { elsewhere: state.receipt };
    receipt = state.receipt;
  }
  const prefix = docKeyPrefix(input.number, input.date);
  const keys = documentKeys(lines).map((k) => `${prefix}${k}`.slice(0, 240));
  const claimedOrderLines = new Set<string>();
  const claimedReceiptLines = new Set<string>();
  const command: receiving.DeliveryNoteLine[] = [];
  const rows: PracticePlan['rows'] = [];
  for (const [i, l] of lines.entries()) {
    const existing = receipt?.lines.find((x) => x.documentKey === keys[i]) ?? null;
    // Una riga già sul ricevimento tiene l'ingrediente che ha (scelto anche dall'app): non lo si ripropone.
    const kept = existing?.productId ? state.products.find((p) => p.id === existing.productId) ?? null : null;
    const proposal: LinkProposal = kept
      ? { kind: 'existing', product: { id: kept.id, name: kept.name, unit: kept.unit }, via: 'verified' }
      : proposeLink({ code: l.code, description: l.description, unit: l.unit }, supplierId, state.products, state.links);
    let product: LinkCandidate | null = proposal.kind === 'existing' ? proposal.product : null;
    let unit: UnitOfMeasure = l.unit ?? product?.unit ?? 'pz';
    let reason: string | null = product ? null
      : proposal.kind === 'ambiguous' ? `da collegare: ${proposal.reason}` : 'da collegare: nessun ingrediente del catalogo con questo nome';
    if (product && convertQty(1, unit, product.unit) === null) {
      reason = `il documento è in ${unit}, «${product.name}» è gestito in ${product.unit}: nessuna conversione nota`;
      product = null;
    }
    // La riga è già sul ricevimento (ritentativo): la si riprende. Altrimenti evade la riga d'ordine del suo ingrediente.
    let lineId: string | null = null;
    let orderLineId: string | null = null;
    let seenPosted = 0;
    let orderLine: PurchaseOrder['lineItems'][number] | null = null;
    if (existing) {
      lineId = existing.id;
      seenPosted = existing.qtyPosted;
      if (existing.orderLineItemId || existing.qtyPosted > EPS) unit = existing.unit;
      orderLine = existing.orderLineItemId ? order.lineItems.find((li) => li.id === existing.orderLineItemId) ?? null : null;
      claimedReceiptLines.add(existing.id);
      if (orderLine) claimedOrderLines.add(orderLine.id);
    } else if (product) {
      const candidates = order.lineItems.filter((li) => li.ingredientProductId === product!.id && !claimedOrderLines.has(li.id));
      if (candidates.length === 1 && convertQty(1, unit, candidates[0].unitSnapshot) !== null) {
        // L'unità della riga è quella dell'ordine (la RPC converte): ordinato e DDT sulla stessa riga.
        orderLine = candidates[0];
        claimedOrderLines.add(orderLine.id);
        const sessionLine = receipt?.lines.find((x) => x.orderLineItemId === orderLine!.id && !x.documentKey && !claimedReceiptLines.has(x.id)) ?? null;
        if (sessionLine) { lineId = sessionLine.id; seenPosted = sessionLine.qtyPosted; claimedReceiptLines.add(sessionLine.id); }
        else if (!receipt) orderLineId = orderLine.id;
      }
    }
    const lineUnit: UnitOfMeasure = existing ? existing.unit : orderLine ? orderLine.unitSnapshot : unit;
    reason = reason ?? practiceDoubt(l, lineUnit, input.unplaced);
    const docQuantity = l.unitSaid ? l.read.quantity : l.quantity ?? l.read.quantity;
    const docUnit = (l.unitSaid ?? l.unit ?? l.read.unit ?? null)?.slice(0, 20) ?? null;
    command.push({
      key: keys[i], description: l.description, code: l.code, link: product ? 'existing' : 'open',
      productId: product?.id ?? null, newName: null, newUnit: null, linkKey: null,
      lineId, orderLineId, seenPosted, quantity: null, unit, expected: null,
      docQuantity, docUnit, basis: 'as_document', openReason: reason ? reason.slice(0, 200) : null,
    });
    const check = practiceCheck(
      {
        id: lineId ?? `riga-${i}`, productId: product?.id ?? null, orderLineItemId: orderLine?.id ?? null, unit: lineUnit,
        qtyExpected: null, qtyReceived: existing?.qtyReceived ?? 0, qtyPosted: existing?.qtyPosted ?? 0,
        lotNumber: null, expiryDate: null, discrepancyReason: null, lineStatus: 'pending',
        qtyDocumented: docQuantity, documentUnit: docUnit, documentKey: keys[i], openReason: reason, receivedBasis: existing?.receivedBasis ?? null,
      },
      orderLine ? { ordered: orderLine.quantity, received: orderLine.quantityReceived, unit: orderLine.unitSnapshot } : null,
      product?.unit ?? null,
    );
    rows.push({ description: l.description, product: product?.name ?? null, check });
  }
  return {
    command: {
      mode: 'receive', supplierId, number: input.number, date: input.date, orderId: order.id,
      receiptId: receipt?.id ?? null, incomplete: input.incomplete, lines: command,
    },
    rows, receipt,
  };
}

/** Le righe del ricevimento come le ha viste il riepilogo: un cambio dall'app lo rende superato. */
export function receiptFacts(receipt: ReceiptDetail | null) {
  return receipt ? [receipt.id, receipt.status, receipt.lines.map((x) => [x.id, x.qtyPosted, x.qtyReceived, x.productId, x.documentKey, x.receivedBasis])] : null;
}

// ── Allegato: fuori dalla transazione del carico ─────────────────────────────
/** Collega al ricevimento il DDT archiviato (o lo archivia adesso). Non lancia: dice com'è andata. */
async function attach(resolved: Resolved, receipt: ReceiptDetail, ctx: ActionContext): Promise<string> {
  const failed = (why: string) => `Allegato: la foto del DDT NON è collegata al ricevimento (${why}). Il carico è registrato comunque: riallegala dal sito, nella pagina del ricevimento.`;
  if (receipt.sourceDocument) {
    return receipt.sourceDocument.storagePath ? 'Allegato: la foto del DDT è collegata al ricevimento.' : failed('il file non risulta archiviato');
  }
  if (!ctx.source) return failed('manca il documento d\'origine');
  try {
    const twins = await documents.findDocumentTwins({ sha: ctx.source.sha256, supplierId: resolved.supplierId, documentType: 'delivery_note', number: resolved.number, date: resolved.date });
    const twin = twins.find((t) => t.relation === 'same_file') ?? twins.find((t) => t.relation === 'same_identity') ?? null;
    let documentId = twin?.id ?? null;
    let stored = Boolean(twin?.storagePath);
    if (!documentId) {
      const file = await ctx.source.file();
      if (resolved.archive.length === 0) {
        await receipts.attachReceiptDocument({ receiptId: receipt.id }, file);
        const after = await receipts.getReceipt(receipt.id);
        return after.sourceDocument?.storagePath ? 'Allegato: la foto del DDT è collegata al ricevimento.' : failed('il file non risulta archiviato');
      }
      const outcome = await documents.acquireDocument({
        supplierId: resolved.supplierId, purchaseOrderId: resolved.orderId ?? '', documentType: 'delivery_note',
        documentNumber: resolved.number ?? '', documentDate: resolved.date, notes: `Acquisito da ${channelLabel(ctx)} con la merce arrivata`, readingCoverage: resolved.coverage,
        lines: resolved.archive.map((l) => {
          const line = receipt.lines.find((x) => x.documentKey === l.key);
          return { description: l.description, quantity: l.quantity, unit: l.unit, ingredientProductId: line?.productId ?? '', source: 'document_read' };
        }),
      }, file);
      documentId = outcome.documentId;
      stored = outcome.fileStored;
      if (!resolved.orderId) await documents.archiveDocument(documentId).catch(() => undefined);
    }
    const linked = await receiving.attachDocumentToReceipt(receipt.id, documentId);
    if (!linked) return failed('il ricevimento ha già un altro documento');
    const short = resolved.rows - resolved.archive.length;
    return stored
      ? `Allegato: la foto del DDT è in archivio e collegata al ricevimento${short > 0 ? ` (${short} ${short === 1 ? 'riga senza quantità non è' : 'righe senza quantità non sono'} nel documento archiviato: restano aperte sul ricevimento)` : ''}.`
      : failed('il documento è in archivio ma il file non è stato salvato');
  } catch (error) {
    return failed(reasonOf(error));
  }
}

// Una fattura non è un DDT. Si parte dall'id della fattura già salvata, mai da una
// nuova lettura della foto. La bozza conserva gli id delle righe, così una risposta
// «riga 2» non può finire su un'altra riga se il documento cambia prima del tap.
async function preview(mode: 'receive' | 'catalog', input: Entry, ctx: ActionContext): Promise<PreviewResult<Resolved>> {
  if ('lines' in input && !input.invoiceId) return build(mode, input, ctx);
  const doc = await documents.getDocument(input.invoiceId!);
  const saved = doc.readingDetail?.lines;
  if (doc.documentType !== 'invoice' || doc.fromEInvoice || !doc.supplierId || !saved || !doc.storagePath ||
      !saved.length || doc.lines.length !== saved.length) {
    return blocked('Per continuare serve una fattura fotografata con fornitore e righe salvate. Controllala in Documenti.');
  }
  if (mode === 'receive' && doc.readingDetail?.deliveryNoteNumber) {
    return blocked(`La fattura richiama il DDT ${doc.readingDetail.deliveryNoteNumber}. Riprendi la consegna in Ricevimenti per evitare un doppio carico.`);
  }
  const old = 'lines' in input ? input : null;
  if (old && (old.lines.length !== saved.length || old.supplierId !== doc.supplierId || old.orderId !== doc.purchaseOrderId ||
      old.number !== doc.documentNumber || old.date !== doc.documentDate)) {
    return blocked('La fattura è cambiata. Riaprila per controllare i dati aggiornati.');
  }
  const lines: PayloadLine[] = [];
  for (const [i, l] of doc.lines.entries()) {
    const read = saved[i];
    const draft = old?.lines[i];
    if (!l.quantity || !l.unit || l.description !== read.description || l.quantity !== round4(read.quantity) || l.unit !== read.unit ||
        l.source !== 'document_read' || (draft && (draft.invoiceLineId !== l.id || draft.code !== (read.code ?? null) ||
        draft.description !== l.description || draft.quantity !== l.quantity || draft.unit !== l.unit))) {
      return blocked(`La riga ${i + 1} non coincide con la lettura salvata. Verifica la fattura in Documenti.`);
    }
    const chosen = draft?.link;
    if (l.ingredientProductId && chosen && (chosen.kind !== 'existing' || chosen.productId !== l.ingredientProductId)) {
      return blocked(`La riga ${i + 1} ha già un collegamento. Controllalo in Documenti prima di cambiare l’ingrediente.`);
    }
    lines.push({
      invoiceLineId: l.id, code: read.code ?? null, description: l.description, unit: l.unit, quantity: l.quantity,
      read: { quantity: read.conversion?.count ?? read.printed?.quantity ?? l.quantity, unit: l.unit },
      unitSaid: read.unitSaid ?? null, received: draft?.received,
      link: l.ingredientProductId ? { kind: 'existing', productId: l.ingredientProductId } : chosen,
    });
  }
  const payload: ReceivingPayload = {
    invoiceId: doc.id, supplierId: doc.supplierId, supplierSaid: doc.supplierName, number: doc.documentNumber,
    date: doc.documentDate, orderId: doc.purchaseOrderId, lines, links: old?.links, arrivalChoice: old?.arrivalChoice,
  };
  const existing = (await documents.getDocumentLinks(doc.id)).receipts.find(r => r.status !== 'cancelled');
  if (existing) {
    const url = siteLink('/receipts/' + existing.id);
    return { kind: 'done', message: `Questa fattura ha già un ricevimento. Per evitare un doppio carico, riprendi quello esistente${url ? ' ' + url : ' in Magazzino → Ricevimenti'}.` };
  }
  const missing = doc.lines.filter(l => !l.ingredientProductId).length;
  if (mode === 'catalog' && !missing) return { kind: 'done', message: 'Tutte le righe della fattura sono già collegate agli ingredienti.' };
  if (!old || (mode === 'receive' && missing)) {
    const catalog = mode === 'catalog' || missing > 0;
    return {
      kind: 'continue',
      preface: catalog
        ? `${missing === 1 ? 'Una riga della fattura è da collegare' : missing + ' righe della fattura sono da collegare'}. Prima controlla gli ingredienti. Il carico richiede una conferma separata.`
        : 'Controlla le quantità effettivamente arrivate e le scadenze prima di confermare.',
      next: { actionId: catalog ? CATALOG_ACTION : RECEIVE_ACTION, payload },
    };
  }
  if (mode === 'catalog') {
    // Un ingrediente scelto e poi disattivato non si sostituisce automaticamente con uno nuovo.
    if (lines.some(l => l.link?.kind === 'existing' && !ctx.catalog.ingredients.some(p => p.id === (l.link as { productId: string }).productId))) {
      return blocked('Un ingrediente non è più attivo. Controlla la fattura prima di proseguire.');
    }
    return build(mode, payload, ctx, doc);
  }
  return invoiceArrival(doc, payload, ctx);
}

/** Tutte le righe hanno già un ingrediente verificato. Il comando usa la quantità
 * operativa e conserva anche la confezione originale. Nessuna riscrittura dei prezzi. */
async function invoiceArrival(doc: CommercialDocument, payload: ReceivingPayload, ctx: ActionContext): Promise<PreviewResult<Resolved>> {
  const supplier = ctx.catalog.suppliers.find(s => s.id === doc.supplierId);
  if (!supplier || !doc.documentNumber?.trim() || doc.readingCoverage !== 'complete') {
    return blocked('Per ricevere da una fattura occorrono il numero, il fornitore già presente e la lettura completa delle righe. Verifica il documento nell’app.');
  }
  const state = await receiving.loadReceivingState({ supplierId: supplier.id, number: doc.documentNumber, date: doc.documentDate });
  if (state.receipt) {
    return blocked('Esiste già un ricevimento per questo fornitore, numero e data. Controlla il DDT in Ricevimenti prima di registrare altra merce.');
  }
  const linked = new Set(doc.lines.flatMap(l => l.ingredientProductId ? [l.ingredientProductId] : []));
  const associated = doc.purchaseOrderId ? await ordering.getOrder(doc.purchaseOrderId) : null;
  // Alcune vecchie fatture erano state associate all'unico ordine del fornitore
  // anche con zero corrispondenze. Non usare quell'ordine per registrare la merce.
  let order = associated?.lineItems.some(l => linked.has(l.ingredientProductId)) ? associated : null;
  // Un confronto già salvato è vincolante. Se invece manca, anche un ordine
  // condiviso preparato dopo aver fotografato la fattura può ricevere la merce.
  if (!associated) {
    const route = await routeArrival({
      actionId: RECEIVE_ACTION, payload, supplierId: supplier.id, productIds: linked,
      today: ctx.today, hasStandard: false, separate: true,
    });
    if (route.decision) return route.decision;
    if (route.orderId) {
      order = await ordering.getOrder(route.orderId);
      if (!order.marketplaceOrderId || !order.lineItems.some(l => linked.has(l.ingredientProductId))) {
        return blocked('L’ordine condiviso non contiene questi ingredienti. Controlla la fattura prima di registrare la merce.');
      }
    }
  }
  if (order) {
    const existing = (await receipts.listReceipts({ status: ['draft', 'expected', 'partial'] })).find(r => r.purchaseOrderId === order.id);
    if (order.supplierId !== supplier.id || !['sent', 'confirmed', 'partial'].includes(order.status) ||
        order.lineItems.some(l => linked.has(l.ingredientProductId) && l.quantityReceived > 0) || existing ||
        (order.marketplaceOrderId && order.status === 'partial')) {
      const url = existing ? siteLink('/receipts/' + existing.id) : order.marketplaceOrderId ? sharedLink(order.marketplaceOrderId) : null;
      return blocked('Per l’ordine collegato verifica l’eventuale DDT e le quantità già ricevute in Magazzino → Ricevimenti. Nessun nuovo carico.' + (url ? '\n' + url : ''));
    }
    const review = await checkSharedOrder(order.marketplaceOrderId, order.id, { actionId: RECEIVE_ACTION, payload });
    if (review) return review;
  }
  const command: receiving.DeliveryNoteCommand = {
    invoiceId: doc.id, mode: 'receive', supplierId: supplier.id, number: doc.documentNumber,
    date: doc.documentDate, orderId: order?.id ?? null, receiptId: null, incomplete: false, lines: [],
  };
  const summary: string[] = [];
  for (const [index, l] of payload.lines.entries()) {
    const line = doc.lines[index];
    const source = doc.readingDetail!.lines[index];
    const product = state.products.find(p => p.id === line.ingredientProductId);
    const received = l.received;
    const u = line.unit!;
    const quantity = received ? convertQty(received.quantity, received.unit ?? u, u) : line.quantity;
    const inStock = product && quantity && convertQty(quantity, u, product.unit);
    if (!product || !quantity || !inStock || quantity > 1_000_000) {
      return blocked(`Controlla l’ingrediente, l’unità e la quantità della riga ${index + 1}. Per una consegna incompleta usa Magazzino → Ricevimenti. Nessuna riga caricata.`);
    }
    const matches = order?.lineItems.filter(o => o.ingredientProductId === product.id) ?? [];
    const selected = matches[0];
    const onOrder = selected && convertQty(quantity, u, selected.unitSnapshot);
    if (selected && (matches.length > 1 || !onOrder || onOrder > selected.quantity - selected.quantityReceived + 0.0001 ||
        command.lines.some(other => other.orderLineId === selected.id))) {
      return blocked(`La riga ${index + 1} richiede una verifica sull’ordine. Controlla le quantità in Ricevimenti prima del carico.`);
    }
    const pack = source.conversion?.count ?? source.printed?.quantity ?? line.quantity!;
    const originalUnit = source.unitSaid ?? source.cells?.unit ?? u;
    const expiryText = source.cells?.expiry?.trim();
    const expiry = expiryText ? datesIn(expiryText) : [];
    if ((expiryText && expiry.length !== 1) || source.uncertain) {
      return blocked(`La riga ${index + 1} ha dati incerti. Verifica la foto e le scadenze nella scheda prima di registrare la merce.`);
    }
    const changed = quantity !== line.quantity;
    command.lines.push({
      key: 'invoice·' + line.id, invoiceLineId: line.id, position: index + 1,
      description: line.description, code: l.code, productId: product.id, link: 'existing',
      linkKey: null, newName: null, newUnit: null, lineId: null, orderLineId: selected?.id ?? null, seenPosted: 0,
      quantity, unit: u, expected: line.quantity, docQuantity: pack, docUnit: originalUnit,
      basis: received ? 'stated' : 'as_document', openReason: null,
      ...(expiry[0] ? { expiry: expiry[0], expiryBasis: 'read' as const } : {}),
    });
    summary.push([
      `${index + 1}. ${line.description} → ${product.name} · ${formatQuantityFull(inStock)} ${product.unit}`,
      source.unitSaid || changed || u !== product.unit ? `in fattura ${formatQuantityFull(pack)} ${originalUnit}` : null,
      expiry[0] ? 'scadenza ' + expiry[0].split('-').reverse().join('/') : null,
      order && !selected ? 'fuori ordine' : null,
      selected && onOrder ? `residuo dopo il carico ${formatQuantityFull(Math.max(0, round4(selected.quantity - selected.quantityReceived - onOrder)))} ${selected.unitSnapshot}` : null,
    ].filter(Boolean).join(' · '));
  }
  const repeat = await receiving.previewRepeat({ ...command, orderId: null });
  if (repeat) return blocked(`${repeat.message.split(' Verifica le quantità')[0]}\nControlla in Ricevimenti se la merce è già entrata con un DDT. Nessun carico dalla fattura.`);
  return {
    kind: 'ready',
    title: `Ricevi merce · Fattura ${doc.documentNumber ?? ''} · ${supplier.name}`,
    confirmLabel: 'Registra arrivo',
    lines: [
      `${command.lines.length === 1 ? '1 riga' : command.lines.length + ' righe'} · ${doc.documentDate.split('-').reverse().join('/')} · ${order ? 'ordine ' + ofDate(order.orderDate, ctx.today) : 'senza ordine'}`,
      ...(associated && !order ? ['Nessun prodotto coincide con l’ordine associato. Le sue quantità resteranno invariate.'] : []),
      ...summary,
      'Per correggere una quantità scrivi «riga 1, arrivati 8 kg».',
      'Conferma solo la merce che hai ricevuto e non hai già caricato con un DDT. Il carico aggiorna le scorte. IVA e prezzi rimangono invariati.',
    ],
    resolved: {
      mode: 'receive', supplierId: supplier.id, supplierName: supplier.name, number: doc.documentNumber,
      date: doc.documentDate, orderId: order?.id ?? null, command, archive: [], coverage: 'complete', rows: command.lines.length,
    },
    state: { invoice: doc.id, associated: doc.purchaseOrderId, order: order?.status, summary },
  };
}

const BASIS: Record<string, string> = { as_document: 'come da DDT', stated: 'quantità detta da te' };

function receiptLines(resolved: Resolved, outcome: DeliveryNoteOutcome, receipt: ReceiptDetail | null, attachment: string | null): string[] {
  const invoice = Boolean(resolved.command.invoiceId);
  const name = `${invoice ? 'Fattura' : 'DDT'}${resolved.number ? ` n. ${resolved.number}` : ''} di ${resolved.supplierName}`;
  const created = outcome.created.length > 0 ? [`Prodotti creati (${outcome.created.length}): ${outcome.created.map((p) => `${p.name} (${p.unit})`).join(', ')}.`] : [];
  const reused = outcome.reused.length > 0 ? [`Già a catalogo nel frattempo, non ricreati (${outcome.reused.length}): ${outcome.reused.map((p) => p.name).join(', ')}.`] : [];
  if (outcome.mode === 'catalog') {
    return [
      `${name}: catalogo aggiornato.`,
      ...(created.length > 0 ? created : ['Nessun prodotto creato.']), ...reused,
      `Righe collegate: ${outcome.linked}.`,
      invoice ? 'Nessun carico a magazzino. I prodotti nuovi sono senza prezzo. I prezzi esistenti restano invariati.' :
        'Nessun carico a magazzino, nessun ricevimento. I prodotti sono senza prezzo.',
    ];
  }
  const status = outcome.status === 'completed' ? 'completo' : outcome.status === 'partial' ? 'parziale: resta aperto per ciò che manca' : outcome.status === 'discrepancy' ? 'con differenze da controllare' : 'aperto';
  const link = outcome.receiptId ? siteLink(`/receipts/${outcome.receiptId}`) : null;
  return [
    `${name}: merce registrata a magazzino${outcome.posted.length === 0 ? ' — nessuna quantità nuova' : ''}.`,
    ...created, ...reused,
    `Righe collegate: ${invoice ? outcome.posted.length : outcome.linked}.`,
    ...(outcome.posted.length > 0 ? [`Quantità ricevute (${outcome.posted.length}):`, ...outcome.posted.map((p) => `• ${p.name}: ${qty(p.quantity, p.unit)}${p.basis ? ` (${invoice && p.basis === 'as_document' ? 'come da fattura' : BASIS[p.basis]})` : ''}`)] : []),
    ...(outcome.open.length > 0 ? [`Righe ancora aperte (${outcome.open.length}):`, ...outcome.open.map((o) => `• ${o.description} — ${o.reason}`)] : ['Righe ancora aperte: nessuna.']),
    `Ricevimento: ${status}${receipt ? ` · ${receipt.lines.length} righe` : ''}.${link ? ` ${link}` : ' Lo trovi sul sito in Magazzino › Ricevimenti.'}`,
    ...(attachment ? [attachment] : []),
  ];
}

async function apply(resolved: Resolved, ctx: ActionContext) {
  // Una transazione: prodotti, collegamenti, righe, carico. L'esito torna già verificato sul ricevimento riletto.
  const { outcome, receipt } = await receiving.receiveDeliveryNote(resolved.command, ctx.requestKey);
  const invoice = resolved.command.invoiceId;
  const attachment = receipt && !invoice ? await attach(resolved, receipt, ctx) : null;
  return {
    lines: receiptLines(resolved, outcome, receipt, attachment),
    ...(invoice && outcome.mode === 'catalog' ? { next: { actionId: 'documents.invoice_steps', payload: { documentId: invoice } } } : {}),
  };
}

export const receiveDocument: WriteAction<Entry, Resolved> = {
  id: RECEIVE_ACTION, kind: 'write', domain: 'ricevimenti', roles: WRITERS, idempotent: true,
  effects: 'Carica la merce dichiarata arrivata. Sul DDT può creare e collegare prodotti senza prezzo, lasciare righe aperte e riprendere il residuo. Sulla fattura salvata richiede ingredienti già collegati e controlla i carichi precedenti. Nessun fornitore nuovo, nessun prezzo aggiornato.',
  service: 'goodsReceipts.receiveDeliveryNote (RPC receive_invoice_items / receive_delivery_note → complete_purchase_receipt) + documents.acquireDocument + attachDocumentToReceipt',
  schema: entrySchema,
  preview: (payload, ctx) => preview('receive', payload, ctx),
  apply,
};

export const addFromDocument: WriteAction<Entry, Resolved> = {
  id: CATALOG_ACTION, kind: 'write', domain: 'magazzino', roles: WRITERS, idempotent: true,
  effects: 'Da un DDT letto o da una fattura fotografata e salvata crea a catalogo i prodotti che mancano, con il fornitore già in anagrafica e senza prezzo, e salva i collegamenti scelti. Nessun ricevimento, nessun movimento di magazzino, nessun fornitore nuovo.',
  service: 'goodsReceipts.receiveDeliveryNote (RPC receive_invoice_items / receive_delivery_note, modalità catalog)',
  schema: entrySchema,
  preview: (payload, ctx) => preview('catalog', payload, ctx),
  apply,
};
