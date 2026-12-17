// Documenti commerciali (DDT, fatture): consultare, archiviare, associare e
// confrontare con l'ordine, chiudere un'anomalia.
//   • archiviare NON muove il magazzino e NON aggiorna i prezzi;
//   • il fornitore è sempre uno già in anagrafica: se il documento ne nomina uno
//     sconosciuto si chiede di sceglierne uno esistente, senza crearlo e senza
//     associarlo al «più simile».
import { formatQuantityFull } from '@/lib/units';
import { readInfo, readingDetail, referencedDeliveryNote, type ReadingDetail } from '@/modules/documents/reading-detail';
import { estimateInvoiceVat } from '@/modules/fiscal/estimate';
import { displayRow, isPackage, proposePackages } from '../document-format';
import { checkDocumentVat, vatCheckHeadline, vatIssueText, type VatCheck } from '@/modules/fiscal/document-vat';
import { normalizeVatRate, toCents } from '@/modules/fiscal/vat';
import { saveReadVatSummary } from '@/modules/documents/vat';
import { normalizeTranscript, readAmounts, readVatSummary, type VatSummaryRead } from '../reading';
import { z } from 'zod';
import { BusinessRuleError } from '@/lib/errors';
import * as ddtPrices from '@/modules/documents/ddt-prices';
import * as documents from '@/modules/documents/service';
import { ANOMALY_TYPE_LABELS, DOCUMENT_TYPE_LABELS } from '@/modules/documents/types';
import { VERIFICATION_LIMIT_LABEL } from '@/modules/documents/compare';
import { verifiedUnitPrice } from '@/modules/goods-receipts/ddt-table';
import { commonItem, matchProgress } from '@/modules/documents/matching';
import { documentCause } from '@/modules/documents/cause';
import type { AnomalyType, UnitOfMeasure } from '@/lib/database.types';
import { derivedUnitPrice, formatPriceAmount, formatUnitPrice } from '@/lib/price-format';
import * as ordering from '@/modules/ordering/service';
import { loadReceivingState, resolveItemLinks, setItemLink } from '@/modules/goods-receipts/document-receiving';
import { itemKey, proposeLink } from '@/modules/goods-receipts/item-links';
import { chooseLinks, lineHead, type UndecidedLink } from './link-choice';
import { fold, formatDate, formatQty, ofDate } from '../language';
import { readDocument, sourceCoverage, supplierQuestionText } from '../reading';
import { reasonOf } from '../errors';
import { siteLink } from '../site-link';
import { chooseOrder } from './choose-order';
import { channelLabel, WRITERS, READERS, blocked, type PreviewResult, type ReadAction, type WriteAction } from '../contract';

const uuid = z.string().uuid();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const unit = z.enum(['g', 'kg', 'ml', 'l', 'pz', 'bustina', 'foglio']);
const DOC_STATE: Record<string, string> = { received: 'da controllare', matched: 'verificato', anomaly: 'con anomalie', archived: 'archiviato' };

function invoiceSteps(doc: { id: string; documentType: string }) {
  return doc.documentType === 'invoice'
    ? { next: { actionId: 'documents.invoice_steps', payload: { documentId: doc.id } } }
    : {};
}

function documentLink(id: string): string[] {
  const url = siteLink(`/documents/${id}`);
  return url ? [url] : [];
}

const label = (d: { documentType: keyof typeof DOCUMENT_TYPE_LABELS; documentNumber: string | null }) =>
  `${DOCUMENT_TYPE_LABELS[d.documentType]}${d.documentNumber ? ` n. ${d.documentNumber}` : ''}`;

const queryType = z.enum(['invoice', 'delivery_note']).nullable().optional();
export const query: ReadAction<{ documentType?: 'invoice' | 'delivery_note' | null }> = {
  id: 'documents.query', kind: 'read', domain: 'documenti', roles: READERS,
  effects: 'Nessuno: elenca i documenti ancora da controllare (tutti, solo le fatture o solo i DDT), ciascuno con la causa e il rimando al documento.',
  service: 'documents.listDocuments',
  schema: z.object({ documentType: queryType }).strict(),
  async answer(payload, ctx) {
    const type = payload.documentType ?? null;
    const noun = type === 'invoice' ? ['fattura', 'fatture', 'Nessuna fattura'] : type === 'delivery_note' ? ['DDT', 'DDT', 'Nessun DDT'] : ['documento', 'documenti', 'Nessun documento'];
    const all = (await documents.listDocuments()).filter((d) => !type || d.documentType === type);
    const open = all.filter((d) => d.documentStatus === 'received' || d.documentStatus === 'anomaly');
    if (all.length === 0) return [`${noun[2]} in archivio.`];
    if (open.length === 0) return [`${noun[2]} da controllare. In archivio ce ne sono ${all.length}.`];
    const shown = open.slice(0, 10);
    return [
      `${noun[1][0].toUpperCase()}${noun[1].slice(1)} da verificare (${open.length}):`,
      ...shown.flatMap((d) => {
        const link = siteLink(`/documents/${d.id}`);
        return [
          `• ${label(d)} · ${d.supplierName ?? 'fornitore non indicato'} · ${formatDate(d.documentDate, ctx.today)}`,
          `  Causa: ${documentCause(d) ?? 'da controllare'}.${link ? ` ${link}` : ''}`,
        ];
      }),
      ...(open.length > shown.length ? [`…e altri ${open.length - shown.length}: li trovi in Magazzino › Documenti.`] : []),
      ...(shown.some((d) => !siteLink(`/documents/${d.id}`)) ? ['Li apri dal sito in Magazzino › Documenti.'] : []),
    ];
  },
};

// ── Archiviare (o confrontare) la foto / il PDF appena ricevuto ─────────────
const docLine = z.object({
  ...readInfo,
  // Codice articolo del fornitore, com'è stampato (094): serve a ritrovare il collegamento verificato.
  code: z.string().max(100).nullable().optional(),
  // Confronto con l'ordine: collegamento SCELTO per la riga (un ingrediente, oppure nessuno dei candidati).
  link: z.union([z.object({ kind: z.literal('existing'), productId: uuid }).strict(), z.object({ kind: z.literal('none') }).strict()]).nullable().optional(),
  description: z.string().min(1).max(300), quantity: z.number().positive().nullable(), unit: unit.nullable(), ingredientProductId: uuid.nullable(),
  // Solo per la domanda sul campo aperto: l'unità com'è scritta (CFZ, CT…) e perché la riga non è completa.
  unitSaid: z.string().max(20).nullable().optional(),
  doubt: z.enum(['unreadable', 'covered', 'empty', 'unit', 'alignment', 'unrecognized', 'arithmetic', 'cut']).nullable().optional(),
  // Con `arithmetic`: importo atteso dai numeri letti, importo stampato, quantità che farebbe tornare i conti.
  check: z.object({ expected: z.number(), amount: z.number(), implied: z.number().positive().nullable() }).strict().nullable().optional(),
  // 106 — aliquota IVA stampata sulla riga (colonna IVA), in percento.
  vatRate: z.number().positive().max(100).nullable().optional(),
  // Quantità, prezzo netto e importo STAMPATI sulla riga (solo DDT a colonne con i prezzi): il prezzo si salva se i conti tornano.
  printed: z.object({ quantity: z.number().positive(), net: z.number().positive(), amount: z.number().positive() }).strict().nullable().optional(),
}).strict();
const euro = (value: number) => value.toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** Riga di un documento come la porta una proposta: ciò che serve a chiedere quantità e unità. */
export interface AskableLine {
  code?: string | null;
  description: string; quantity: number | null; unit: string | null; unitSaid?: string | null;
  doubt?: string | null; check?: { expected: number; amount: number; implied: number | null } | null;
}
/** Quantità e unità lette, ma da confermare: i numeri della riga non tornano, o la lettura segnala un taglio su quella riga. */
export const toConfirm = (line: AskableLine) => line.doubt === 'arithmetic' || line.doubt === 'cut';

/**
 * La domanda MIRATA sulla riga `open`: quantità non letta, unità non convertibile, numeri che non
 * tornano o taglio sulla riga. La usano l'archiviazione e la merce arrivata: stessa domanda, stessa
 * risposta (`line_quantity`). `extra` aggiunge una via d'uscita dichiarata (es. «Lascia aperta»).
 */
export function askLineQuantity(lines: readonly AskableLine[], open: number, extra?: { label: string; value: string }): Extract<PreviewResult<never>, { kind: 'ask' }> {
  const more = extra ? [extra] : [];
  const tail = extra ? ` Oppure tocca «${extra.label}».` : '';
  const line = lines[open];
  if (line.quantity !== null && line.unit !== null && toConfirm(line)) {
    // La quantità si legge, ma non si usa in silenzio: sceglie chi ha il foglio davanti.
    const read = `${formatQuantityFull(line.quantity)} ${line.unit}`;
    const rest = lines.length > 1 ? ' Le altre righe non cambiano.' : '';
    const head = `Riga ${open + 1} «${line.description}»: `;
    if (line.doubt === 'cut') {
      return {
        kind: 'ask', field: 'line_quantity', index: open,
        question: `${head}la lettura segnala che in questo punto la foto potrebbe tagliare il foglio. Leggo ${read}: tocca il pulsante se è giusto, oppure scrivimi la quantità che vedi sul foglio.${rest}${tail}`,
        options: [{ label: read, value: String(line.quantity).replace('.', ',') + ' ' + line.unit }, ...more],
      };
    }
    const implied = line.check?.implied ? `${formatQuantityFull(line.check.implied)} ${line.unit}` : null;
    const sums = line.check ? ` con il prezzo e lo sconto letti l'importo sarebbe ${euro(line.check.expected)} €, sul documento è ${euro(line.check.amount)} €.` : ' quantità, prezzo e importo letti non tornano fra loro.';
    return {
      kind: 'ask', field: 'line_quantity', index: open,
      question: `${head}leggo ${read}, ma${sums} ${implied ? `Con ${implied} i conti tornano. Guarda il foglio: quale quantità registro?` : 'Uno di questi numeri è letto male. Guarda il foglio: tocca il pulsante se la quantità è giusta, oppure scrivimi quella che vedi.'}${rest}${tail}`,
      options: [{ label: read, value: String(line.quantity).replace('.', ',') + ' ' + line.unit }, ...(implied ? [{ label: implied, value: String(line.check?.implied).replace('.', ',') + ' ' + line.unit }] : []), ...more],
    };
  }
  const others = lines.length === 2 ? ' L\'altra riga la tengo com\'è.' : lines.length > 2 ? ` Le altre ${lines.length - 1} righe le tengo come sono.` : '';
  const head = `Riga ${open + 1} «${line.description}»: `;
  const withUnit = 'Scrivimela con l\'unità (es. «5 kg»).';
  const question = line.quantity !== null
    // Quantità letta, unità no: una confezione non diventa pezzi o chili senza sapere quanto contiene.
    ? `${head}sul documento leggo ${formatQuantityFull(line.quantity)}${line.unitSaid ? ` ${line.unitSaid}` : ''}, ${line.unitSaid ? 'un\'unità che non converto da solo' : 'senza un\'unità'}. Scrivimi la quantità da registrare con la sua unità (es. «5 kg» o «6 pz»).`
    : line.doubt === 'alignment' || line.doubt === 'unrecognized'
      ? `${head}non sono riuscito ad associare con certezza le celle alle colonne, quindi non scelgo io la quantità. ${withUnit}`
      : line.unit
        ? `${head}la quantità ${line.doubt === 'covered' ? 'è coperta nella foto' : line.doubt === 'empty' ? 'non è scritta' : 'non si legge'}, l'unità sì (${line.unit}). Scrivimi solo il numero, ad esempio «5».`
        : `${head}la quantità ${line.doubt === 'covered' ? 'è coperta nella foto' : line.doubt === 'empty' ? 'non è scritta' : 'non si legge'}. ${withUnit}`;
  return { kind: 'ask', field: 'line_quantity', index: open, question: `${question}${others}${tail}${line.code ? ` Codice ${line.code}.` : ''}`, ...(extra ? { options: more } : {}) };
}

const sourceSchema = z.object({
  packageMode: z.enum(['manual', 'once', 'remember']).optional(),
  mode: z.enum(['archive', 'compare']),
  documentType: z.enum(['delivery_note', 'invoice']),
  supplierId: uuid.nullable(), supplierSaid: z.string().max(200).nullable(),
  number: z.string().max(100).nullable(), date: isoDate.nullable(),
  // Il numero c'è sul foglio ma la foto lo taglia: si chiede, non si usa ciò che ne resta.
  numberOpen: z.boolean().optional(),
  lines: z.array(docLine).max(120), orderId: uuid.nullable(),
  // Esiste già un documento con la stessa identità (fornitore, tipo, numero, data)
  // ma un file diverso: lo dice chi scrive se questo lo corregge o è un altro.
  sameAs: z.enum(['correction', 'distinct']).nullable().optional(),
  // Totale stampato sul documento, se letto per intero.
  total: z.number().positive().nullable().optional(),
  // «Scelgo riga per riga»: i collegamenti incerti si chiedono uno alla volta (solo nel confronto).
  links: z.enum(['each']).nullable().optional(),
  // 106 — l'IVA letta sulla fattura non torna: lo decide chi scrive (salvarla da controllare, o senza IVA).
  vat: z.enum(['as_read', 'skip']).nullable().optional(),
}).strict();
type SourcePayload = z.infer<typeof sourceSchema>;
type SourceLink = SourcePayload['lines'][number]['link'];
interface SourceResolved {
  readingDetail?: ReadingDetail;
  mode: 'archive' | 'compare'; documentType: 'delivery_note' | 'invoice'; supplierId: string; supplierName: string;
  number: string | null; date: string; orderId: string | null;
  sameAs: 'correction' | 'distinct' | null; coverage: 'complete' | 'partial';
  lines: { description: string; quantity: number; unit: string; ingredientProductId: string | null; unitPrice: number | null; vatRate?: number | null }[];
  /** Totale del documento: solo se coincide con la somma degli importi stampati sulle righe. */
  totalAmount: number | null;
  /** Collegamenti scelti nel confronto: si salvano come verificati per il fornitore (094). */
  linkChoices?: { itemKey: string; itemCode: string | null; itemDescription: string; productId: string }[];
  /** 106 — riepilogo IVA letto dal piede della fattura (euro), da salvare; null = niente da salvare. */
  vatSummary?: { vatRate: number; taxable: number; tax: number }[] | null;
  /** 106 — totale del documento letto, per la quadratura IVA. */
  vatTotal?: number | null;
}

/** 106 — IVA di una fattura fotografata: riepilogo del piede, totale e quadratura (stesse regole del sito). */
function invoiceVat(text: string): { rows: VatSummaryRead[]; total: number | null; check: VatCheck } {
  const lines = normalizeTranscript(text).split('\n');
  const rows = readVatSummary(text);
  const total = readAmounts(lines).total;
  const check = checkDocumentVat({
    lines: [],
    summary: rows.map((r) => ({ vatRate: r.vatRate, vatNature: null, taxableCents: toCents(r.taxable), taxCents: toCents(r.tax) })),
    totalCents: total === null ? null : toCents(total),
  });
  return { rows, total, check };
}


/**
 * Prezzi di un DDT valorizzato. Riga: prezzo netto per unità registrata, solo se l'importo stampato
 * è verificato dai numeri della riga (`verifiedUnitPrice`). Totale: solo se ogni riga porta il suo
 * importo e la somma è il totale stampato; un totale con IVA o spese non è il totale delle righe e
 * non si salva come tale. Vale per il DDT: i prezzi di una fattura fotografata restano fuori, perché
 * da una fattura verificata i prezzi si possono applicare al catalogo.
 */
function pricing(payload: SourcePayload): { prices: (number | null)[]; sum: number; totalAmount: number | null; totalRead: number | null } {
  const none = { prices: payload.lines.map(() => null), sum: 0, totalAmount: null, totalRead: null };
  if (payload.documentType !== 'delivery_note') return none;
  const prices = payload.lines.map((l) => (l.quantity === null ? null : verifiedUnitPrice(l.printed, l.quantity, Boolean(l.unitSaid))));
  const cents = (value: number) => Math.round(value * 100) / 100;
  const sum = cents(payload.lines.reduce((s, l, i) => s + (prices[i] === null ? 0 : l.printed!.amount), 0));
  const totalRead = payload.total ?? null;
  const printedSum = payload.lines.every((l) => l.printed) ? cents(payload.lines.reduce((s, l) => s + l.printed!.amount, 0)) : null;
  const totalAmount = totalRead !== null && printedSum !== null && Math.abs(printedSum - totalRead) <= 0.01 ? totalRead : null;
  return { prices, sum, totalAmount, totalRead };
}

/** Le parti dell'esito del confronto, senza mai dire «fatto» se una è rimasta indietro. */
function comparisonLines(name: string, comparison: documents.AcquireOutcome['comparison'], anomalies: { anomalyType: AnomalyType; description: string }[], documentNumber: string | null): string[] {
  if (comparison === null) return [`${name}: il confronto con l'ordine NON è stato fatto. Scrivimi «confronta ${documentNumber ? `il documento ${documentNumber}` : 'il documento'} con l'ordine».`];
  if ('error' in comparison) return [`${name} è salvato, ma il confronto con l'ordine NON è riuscito: ${comparison.error}`, 'Il documento resta da controllare: riprova il confronto, non serve rimandare la foto.'];
  const head = comparison.status === 'matched' ? `${name}: corrisponde all'ordine.`
    : comparison.status === 'unverified' ? `${name}: nessuna differenza trovata, ma NON lo segno come verificato. ${comparison.limit ? VERIFICATION_LIMIT_LABEL[comparison.limit] : 'Fonte non verificabile'}.`
      : `${name}: ${anomalies.length} differenz${anomalies.length === 1 ? 'a' : 'e'} da guardare.`;
  return [
    head,
    ...anomalies.slice(0, 8).map((a) => `• ${ANOMALY_TYPE_LABELS[a.anomalyType]}: ${a.description}`),
    ...comparison.notes.slice(0, 4).map((n) => `· ${n}`),
    ...(comparison.status === 'matched' && comparison.pricesToApply > 0
      ? [`${comparison.pricesToApply === 1 ? 'C\'è un prezzo' : `Ci sono ${comparison.pricesToApply} prezzi`} da applicare: scrivimi «applica i prezzi della fattura${documentNumber ? ` ${documentNumber}` : ''}».`]
      : []),
  ];
}

export const archiveSource: WriteAction<SourcePayload, SourceResolved> = {
  id: 'documents.archive_source', kind: 'write', domain: 'documenti', roles: WRITERS,
  effects: 'Salva UNA volta il documento fotografato (file + righe lette) nell\'archivio documenti: se quel file o quel documento c\'è già lo riusa o ne completa l\'acquisizione. In modalità confronto lo associa all\'ordine e riporta ordinato, ricevuto e documentato. Di un DDT con i prezzi salva sul documento il prezzo netto delle righe i cui conti tornano e il totale se è la loro somma. Nessun movimento di magazzino, nessun aggiornamento dei prezzi del catalogo.',
  service: 'documents.findDocumentTwins + acquireDocument (+ archiveDocument | matchDocumentToOrder)',
  schema: sourceSchema,
  async preview(payload, ctx): Promise<PreviewResult<SourceResolved>> {
    if (!ctx.source) return blocked('Per archiviare mi serve la foto o il PDF del documento.');
    const kind = DOCUMENT_TYPE_LABELS[payload.documentType];
    const supplier = ctx.catalog.suppliers.find((s) => s.id === payload.supplierId);
    if (!supplier) {
      const hold = payload.mode === 'archive' && payload.documentType === 'delivery_note' && payload.lines.length > 0;
      const question = `${supplierQuestionText(ctx.source.text, payload.supplierSaid, ctx.catalog)} Da questa chat non si possono aggiungere nuovi fornitori. Se è già in anagrafica, scrivimi il nome.`;
      if (!hold) return { kind: 'ask', field: 'supplier', question };
      const ddt = `DDT${payload.number ? ` ${payload.number}` : ''}${payload.date ? ` del ${formatDate(payload.date)}` : ''}`;
      return {
        kind: 'ask', field: 'supplier',
        question: `${question}\nCon «Conserva DDT» salvo la foto e le righe del ${ddt} in una pratica senza fornitore. Puoi completarla dal sito in Ricevimenti. Il magazzino resta invariato.`,
        options: [{ label: 'Conserva DDT', value: 'practice:hold' }],
      };
    }
    if (payload.lines.length === 0) {
      // Senza righe non si archivia e non si confronta. Si dice PERCHÉ: una trascrizione che ha le righe
      // ma che non siamo riusciti a ricostruire è un limite dell'elaborazione, non una foto da rifare.
      const rows = readDocument(ctx.source.text, ctx.source.issues, ctx.catalog).rows;
      const fromSite = `Per registrarlo con le righe usa il sito, in Magazzino › Documenti.`;
      const why = rows === 'unparsed'
        ? `Questo ${kind} si legge, ma non sono riuscito a ricostruire le righe degli articoli: è un limite della mia elaborazione, non della foto, quindi non serve rimandarla. ${fromSite}`
        : `In questo ${kind} non leggo le righe degli articoli. Se sul foglio ci sono, rimandami la foto con la tabella intera nell'inquadratura. ${fromSite}`;
      if (payload.documentType !== 'delivery_note') return blocked(why);
      return {
        kind: 'choose', question: `${why} Intanto posso aprire il ricevimento con questa foto allegata.`,
        options: [{
          label: 'Apri ricevimento', actionId: 'receipts.open_from_document',
          payload: { supplierId: supplier.id, supplierSaid: payload.supplierSaid, orderId: null, number: payload.number, date: payload.date, ...(payload.numberOpen ? { numberOpen: true } : {}), lots: [] },
        }],
      };
    }
    if (payload.packageMode !== 'manual' && payload.lines.some(isPackage)) {
      const codes = payload.lines.filter(isPackage).flatMap(l => l.code ? [l.code] : []);
      // L'assenza dello storico non deve impedire di leggere la foto.
      const history = codes.length ? await documents.packHistory(supplier.id, codes).catch(() => []) : [];
      const batch = proposePackages(payload.lines, history);
      // Un solo collo dubbio sul DDT può essere corretto direttamente, senza un passaggio in più.
      if (payload.documentType === 'delivery_note' && batch.length === 1 && payload.lines.filter(isPackage).length === 1) {
        const { index, line } = batch[0];
        const question = askLineQuantity(payload.lines, index);
        const value = String(line.quantity).replace('.', ',') + ' ' + line.unit;
        return { ...question, question: question.question + ` Se è corretto, scegli ${value}${line.conversion?.via === 'history' ? ' (già confermato)' : ''}.`,
          options: [{ label: value, value }] };
      }
      if (batch.length) {
        const withFormats = (remember: boolean) => {
          const lines = [...payload.lines];
          for (const { index, line } of batch) {
            lines[index] = { ...line, conversion: { ...line.conversion!, remember: remember && !!line.code } };
          }
          return { ...payload, lines, packageMode: remember ? 'remember' : 'once' };
        };
        const canRemember = codes.length > 0;
        return {
          kind: 'choose',
          question: [
            `Controlla le confezioni di ${supplier.name}. Le quantità già in kg restano invariate.`,
            ...batch.map(({ index, line }) => displayRow(line, index) + (line.conversion?.via === 'history' ? ' (già confermato)' : '')),
            ...(canRemember ? ['Con «Usa e ricorda» riproporrò i formati con codice di questo fornitore, inclusi quelli che mi indicherai. Li ricordo solo dopo che salvi il documento.'] : []),
          ].join('\n'),
          options: [
            ...(canRemember ? [{ label: 'Usa e ricorda', payload: withFormats(true) }] : []),
            { label: 'Solo questa volta', payload: withFormats(false) },
            { label: 'Riga per riga', payload: { ...payload, packageMode: 'manual' } },
          ],
        };
      }
    }
    const open = payload.lines.findIndex((l) => l.quantity === null || l.unit === null || toConfirm(l));
    if (open >= 0) {
      const row = payload.lines[open];
      const prompt = askLineQuantity(payload.lines, open);
      if (isPackage(row)) {
        prompt.question = `Riga ${open + 1} «${row.description}»${row.code ? ' · ' + row.code : ''}. Leggo ${formatQuantityFull(row.quantity!)} ${row.unitSaid}. Quanto contiene una confezione? Completa «1 ${row.unitSaid} = … kg» oppure scrivi il totale con l’unità.`;
      }
      return prompt;
    }
    if (!payload.date) return { kind: 'ask', field: 'date', question: `Non leggo la data del ${kind}. Che data porta?` };
    if (payload.numberOpen && !payload.number) {
      return {
        kind: 'ask', field: 'number',
        question: `Il numero di questo ${kind} nella foto non si legge per intero: non uso il pezzo che si vede. Scrivimelo com'è stampato, oppure tocca «Senza numero».`,
        options: [{ label: 'Senza numero', value: 'senza numero' }],
      };
    }

    // Identità di acquisizione: lo stesso file (impronta dei byte ricevuti), oppure
    // lo stesso fornitore, tipo, numero e data. Numero e data da soli non bastano.
    const twins = await documents.findDocumentTwins({
      sha: ctx.source.sha256, supplierId: supplier.id, documentType: payload.documentType, number: payload.number, date: payload.date,
    });
    const twinName = (t: (typeof twins)[number]) => `${DOCUMENT_TYPE_LABELS[t.documentType]}${t.documentNumber ? ` n. ${t.documentNumber}` : ''} ${ofDate(t.documentDate, ctx.today)}`;
    const sameFile = twins.find((t) => t.relation === 'same_file') ?? null;
    const sameIdentity = twins.filter((t) => t.relation === 'same_identity');
    let resume: (typeof twins)[number] | null = null;
    if (sameFile) {
      const unfinished = sameFile.linesCount === 0 || !sameFile.storagePath || (payload.mode === 'compare' && !sameFile.purchaseOrderId);
      if (!unfinished) {
        return {
          kind: 'done',
          message: `Questo file è già in archivio: ${twinName(sameFile)} di ${supplier.name}, ${DOC_STATE[sameFile.documentStatus]}. Non lo salvo una seconda volta.${payload.mode === 'compare' ? ` Per rifare il confronto scrivimi «confronta ${sameFile.documentNumber ? `il documento ${sameFile.documentNumber}` : 'il documento'} con l'ordine».` : ''}`,
        };
      }
      resume = sameFile;
    } else if (sameIdentity.length > 0 && !payload.sameAs) {
      resume = sameIdentity.find((t) => t.linesCount === 0) ?? null;
      if (!resume) {
        const t = sameIdentity[0];
        return {
          kind: 'choose',
          question: `${twinName(t)} di ${supplier.name} è già in archivio (${DOC_STATE[t.documentStatus]}), ma da un altro file. Se è lo stesso documento non serve fare nulla. Altrimenti dimmi cos'è questo:`,
          options: [
            { label: 'È una correzione', payload: { ...payload, sameAs: 'correction' } },
            { label: 'È un altro documento', payload: { ...payload, sameAs: 'distinct' } },
          ],
        };
      }
    }

    // Collegamenti (094): solo quelli certi (già verificato per il fornitore, stesso codice, nome identico
    // e unico). Una somiglianza non collega: in archivio la riga resta testo; nel confronto con l'ordine,
    // dove il collegamento decide l'esito, si CHIEDE (candidati e motivo), e la scelta resta nella bozza.
    // Confronto: gli ordini possibili e i loro prodotti vengono prima dei collegamenti. Un collegamento
    // incerto si chiede solo se porta a un prodotto ORDINATO: per le altre righe non cambierebbe l'esito.
    let candidates: Awaited<ReturnType<typeof ordering.listOrders>> = [];
    let detailed: Awaited<ReturnType<typeof documents.orderProducts>> = [];
    const withoutOrder = (reason: string): PreviewResult<SourceResolved> => ({
      kind: 'choose',
      question: `${reason} Posso salvare il documento senza ordine. Le giacenze restano invariate.`,
      options: [{ label: 'Salva senza ordine', payload: { ...payload, mode: 'archive', orderId: null } }],
    });
    if (payload.mode === 'compare') {
      candidates = (await ordering.listOrders()).filter((o) => o.supplierId === supplier.id && ['sent', 'confirmed', 'partial', 'received'].includes(o.status) && (!payload.orderId || o.id === payload.orderId));
      if (candidates.length === 0) return withoutOrder(`Non trovo un ordine inviato a ${supplier.name}.`);
      detailed = await documents.orderProducts(supplier.id, candidates.map(o => o.id));
    }
    const ordered = new Set(detailed.map(d => d.ingredientProductId));
    const items = payload.lines.map((l) => ({ code: l.code ?? null, description: l.description, unit: l.unit as UnitOfMeasure | null }));
    let linkedIds: (string | null)[];
    const linkChoices: NonNullable<SourceResolved['linkChoices']> = [];
    const chosenLines: string[] = [];
    if (payload.mode === 'compare' || payload.lines.some(l => l.link)) {
      const known = await loadReceivingState({ supplierId: supplier.id, number: null, date: null });
      const undecided: UndecidedLink[] = [];
      linkedIds = payload.lines.map((l, i) => {
        if (l.link?.kind === 'none') return null;
        if (l.link?.kind === 'existing') {
          const chosen = known.products.find((p) => p.id === (l.link as { productId: string }).productId);
          if (chosen) {
            const key = itemKey(items[i]);
            if (key) linkChoices.push({ itemKey: key, itemCode: items[i].code, itemDescription: l.description, productId: chosen.id });
            chosenLines.push(`${lineHead(i, items[i])} → ${chosen.name}`);
            return chosen.id;
          }
        }
        const proposal = proposeLink(items[i], supplier.id, known.products, known.links);
        if (proposal.kind === 'existing') return proposal.product.id;
        if (proposal.kind === 'ambiguous') {
          const inOrder = proposal.candidates.filter((c) => ordered.has(c.id));
          if (inOrder.length > 0) undecided.push({ i, proposal: { ...proposal, candidates: inOrder } });
        }
        return null;
      });
      if (undecided.length > 0) {
        return chooseLinks<SourceLink, SourcePayload['lines'][number], SourcePayload>(payload, undecided, {
          none: { kind: 'none' }, existing: (productId) => ({ kind: 'existing', productId }),
          noneOne: 'Nessuno di questi', noneAll: 'Nessuno di questi',
          askOne: () => 'Per confrontarla con l\'ordine devo sapere se è uno di questi ingredienti.',
          askAll: 'Per confrontarle con l\'ordine devo sapere a quali ingredienti corrispondono. Non collego nulla finché non lo dici tu.',
        });
      }
    } else {
      linkedIds = await resolveItemLinks(supplier.id, items);
    }
    const linkedCount = linkedIds.filter(Boolean).length;

    let orderId: string | null = null;
    let orderLine: string[] = [];
    if (payload.mode === 'compare') {
      // Più ordini: restano quelli che contengono almeno un prodotto letto sul documento.
      // Se ne resta più d'uno si chiede, mostrando il CONTENUTO di ciascuno (stessa data ≠ stesso ordine).
      const sharing = new Set(detailed.filter(o => payload.lines.some((l, i) =>
        l.link?.kind !== 'none' && commonItem({ ingredientProductId: linkedIds[i], description: l.description }, o)
      )).map(o => o.orderId));
      const pool = candidates.filter(o => sharing.has(o.id));
      if (!pool.length) return withoutOrder(`Nessun prodotto del documento corrisponde agli ordini di ${supplier.name}.`);
      if (pool.length > 1) return chooseOrder(pool, `Con quale ordine a ${supplier.name} lo confronto?`, ctx.today, (o) => ({ ...payload, orderId: o.id }));
      orderId = pool[0].id;
      orderLine = [`Confronto con l'ordine ${ofDate(pool[0].orderDate, ctx.today)}: ti dico ordinato, ricevuto e documentato.`];
    }
    // 106 — IVA della fattura: si legge dal piede; se non torna NON si sceglie una cifra, si chiede.
    const vat = payload.documentType === 'invoice' ? invoiceVat(ctx.source.text) : null;
    if (vat && vat.rows.length > 0 && vat.check.status === 'mismatch' && !payload.vat) {
      return {
        kind: 'choose',
        question: [
          'L\'IVA che leggo sulla fattura non torna:',
          ...vat.check.issues.map((i) => `• ${vatIssueText(i)}`),
          'Non scelgo io quale cifra è giusta: può essere la foto, o il documento. Come la salvo?',
        ].join('\n'),
        options: [
          { label: 'IVA da controllare', payload: { ...payload, vat: 'as_read' } },
          { label: 'Senza IVA', payload: { ...payload, vat: 'skip' } },
        ],
      };
    }
    const vatRead = (rows: readonly VatSummaryRead[]) => rows.map((r) => `${formatQty(r.vatRate)}% imponibile ${euro(r.taxable)} €, imposta ${euro(r.tax)} €`).join('; ');
    const coverage = sourceCoverage(ctx.source.text, ctx.source.issues);
    // Importi e codici devono essere leggibili per tutte le righe. Le segnalazioni sulla
    // scadenza o su uno sconto riconciliato rimangono visibili ma non cambiano l'imponibile.
    const risky = ctx.source.issues.some(i =>
      (i.kind === 'associazione_incerta' && !/\b(scadenz[ae]|scont[oi]|colli)\b/iu.test(i.where))
      || (i.kind !== 'fonte_tagliata' && /\b(iva|aliquot[ae]|c\.?\s*i\.?\b|import[oi]\s+(?:illeggibil[ei]|incert[oi]|tagliat[oi]|dubbi[oi]|copert[oi])|total[ei])\b/iu.test(i.where)));
    const inferred = vat && !vat.rows.length && coverage === 'complete' && !risky
      ? estimateInvoiceVat(payload.lines) : null;
    const estimate = inferred && (vat?.total == null || toCents(inferred.total) === toCents(vat.total)) ? inferred : null;
    const ddt = payload.documentType === 'invoice' ? referencedDeliveryNote(ctx.source.text) : undefined;
    const detail = readingDetail.parse({ version: 1, lines: payload.lines, estimateAllowed: !!estimate,
      ...(ddt ? { deliveryNoteNumber: ddt } : {}) });
    const vatLines = !vat ? [] : estimate ? [
      `Stima IVA ${payload.lines.some(l => l.vatSource === 'code') ? 'dai codici C.I.' : 'dalle righe'} · controlla gli importi`,
      ...estimate.rows.map(r => `${formatQty(r.vatRate)}% · ${euro(r.taxable)} € + ${euro(r.tax)} € IVA`),
      `Imponibile ${euro(estimate.taxable)} € · IVA ${euro(estimate.tax)} € · totale stimato ${euro(estimate.total)} €. Resta fuori dal riepilogo IVA fino alla verifica. Dopo il salvataggio tocca «Verifica IVA» qui o controlla la fattura nell’app.`,
    ] : vat.rows.length === 0
      ? ['Non leggo il riepilogo IVA (aliquota, imponibile, imposta): la fattura resta fuori dal riepilogo IVA finché non lo scrivi dal sito (Documenti › la fattura › «Scrivi il riepilogo IVA») o non importi il suo file XML.']
      : payload.vat === 'skip' ? ['La salvo senza IVA: resta fuori dal riepilogo IVA finché non la scrivi dal sito (Documenti › la fattura › «Scrivi il riepilogo IVA»).']
        : vat.check.status === 'mismatch' ? [`IVA salvata com\'è letta (${vatRead(vat.rows)}) e segnata «da controllare»: si corregge dal sito (Documenti › la fattura › «Correggi il riepilogo IVA»).`]
          : [`IVA letta: ${vatRead(vat.rows)}.${vat.total !== null ? ' Torna con il totale del documento.' : ' Imposta e imponibile tornano; il totale non lo leggo.'}`];
    const printedRate = (l: SourcePayload['lines'][number]) =>
      l.vatSource === 'code' || l.vatSource === 'ambiguous' ? null : normalizeVatRate(l.vatRate ?? null);
    const ratedLines = payload.lines.filter(l => printedRate(l) !== null).length;
    if (ratedLines > 0) vatLines.push(`Aliquota IVA letta su ${ratedLines} ${ratedLines === 1 ? 'riga' : 'righe'} su ${payload.lines.length}: la salvo sulla riga.`);
    const priced = pricing(payload);
    const lines = payload.lines.map((l, i) => ({ description: l.description, quantity: l.quantity as number, unit: l.unit as string, ingredientProductId: linkedIds[i], unitPrice: priced.prices[i], vatRate: printedRate(l) }));
    const withPrice = priced.prices.filter((p) => p !== null).length;
    const priceLines = withPrice === 0 ? [] : [
      withPrice === lines.length
        ? `Prezzi netti di tutte le ${lines.length} righe: somma ${euro(priced.sum)} €${priced.totalAmount !== null ? ', come il totale del documento' : ''}.`
        : `Prezzo netto di ${withPrice} ${withPrice === 1 ? 'riga' : 'righe'} su ${lines.length}: le altre restano senza prezzo, perché i loro numeri non tornano o il prezzo non è stampato.${priced.totalAmount !== null ? ` Totale del documento: ${euro(priced.totalAmount)} €.` : ''}`,
      ...(priced.totalRead !== null && priced.totalAmount === null
        ? [`Il totale indicato (${euro(priced.totalRead)} €) è diverso dalla somma delle righe: può comprendere IVA o spese, non lo salvo come totale.`]
        : []),
    ];
    const item = (i: number) => {
      const l = lines[i];
      const row = detail.lines[i];
      if (row.conversion) return displayRow(payload.lines[i], i);
      return `• ${l.description}: ${formatQuantityFull(l.quantity)} ${l.unit}${row.code ? ' · ' + row.code : ''}${row.corrected ? ' (riga ' + (i + 1) + ')' : ''}`;
    };
    const changed = detail.lines.flatMap((l, i) => l.corrected ? [item(i)] : []);
    const ordinary = detail.lines.flatMap((l, i) => l.corrected ? [] : [item(i)]);
    const shown = [...changed, ...ordinary.slice(0, Math.max(0, 8 - changed.length))];
    const remembered = detail.lines.filter(l => l.conversion?.remember).length;
    return {
      kind: 'ready',
      title: `${payload.mode === 'compare' ? 'Confrontare' : 'Archiviare'} ${kind}${payload.number ? ` n. ${payload.number}` : ''} · ${supplier.name}`,
      confirmLabel: payload.mode === 'compare' ? `Confronta ${kind}`.slice(0, 20) : `Archivia ${kind.toLowerCase() === 'ddt' ? 'DDT' : kind.toLowerCase()}`.slice(0, 20),
      lines: [
        `Data documento: ${formatDate(payload.date, ctx.today)} · ${lines.length} rig${lines.length === 1 ? 'a' : 'he'}`,
        ...(changed.length ? [`Righe corrette o convertite (${changed.length})`] : []),
        ...shown,
        ...(lines.length > shown.length ? [`…e altre ${lines.length - shown.length} righe`] : []),
        ...(remembered ? [`Al prossimo documento ti riproporrò ${remembered === 1 ? 'il formato confermato' : 'i ' + remembered + ' formati confermati'} per questo fornitore.`] : []),
        // Ciò che resta solo testo va detto: in archivio quelle righe non hanno un ingrediente.
        ...(payload.documentType === 'delivery_note' && linkedCount < lines.length
          ? [`Collegate a un tuo ingrediente: ${linkedCount} ${linkedCount === 1 ? 'riga' : 'righe'} su ${lines.length}. Le altre restano come testo: per creare i prodotti o registrare la merce scrivimi «è arrivato tutto come da DDT».`]
          : []),
        ...(chosenLines.length > 0 ? [`Collegate da te (${chosenLines.length}): ${chosenLines.join('; ')}. Salvo ${chosenLines.length === 1 ? 'questo collegamento' : 'questi collegamenti'} per i prossimi documenti di ${supplier.name}.`] : []),
        ...(resume ? [`È già in archivio un'acquisizione rimasta a metà di questo documento: completo quella, senza crearne una seconda.`] : []),
        ...(payload.sameAs === 'correction' ? ['Lo salvo come CORREZIONE del documento già in archivio: nel confronto vale questo.'] : []),
        ...(payload.sameAs === 'distinct' ? ['Lo salvo come documento DISTINTO da quello già in archivio con lo stesso numero.'] : []),
        ...(coverage === 'partial' ? ['Lettura parziale (foto tagliata): finché non lo controlli sul sito non risulterà verificato.'] : []),
        ...priceLines,
        ...vatLines,
        ...orderLine,
        `Nessun movimento di magazzino${payload.documentType === 'invoice' ? ' e nessun prezzo aggiornato' : withPrice > 0 ? ' e nessun prezzo del catalogo aggiornato' : ''}: salvo solo il documento.`,
      ],
      resolved: { readingDetail: detail, mode: payload.mode, documentType: payload.documentType, supplierId: supplier.id, supplierName: supplier.name, number: payload.number, date: payload.date, orderId, sameAs: payload.sameAs ?? null, coverage, lines, totalAmount: priced.totalAmount, ...(linkChoices.length > 0 ? { linkChoices } : {}) , vatSummary: vat && vat.rows.length > 0 && payload.vat !== 'skip' ? vat.rows : null, vatTotal: vat?.total ?? null },
      state: { order: orderId, twin: resume?.id ?? null, twins: twins.length },
    };
  },
  async apply(resolved, ctx) {
    const file = await ctx.source!.file();
    const outcome = await documents.acquireDocument({
      supplierId: resolved.supplierId, purchaseOrderId: resolved.orderId ?? '', documentType: resolved.documentType,
      documentNumber: resolved.number ?? '', documentDate: resolved.date, notes: `Acquisito da ${channelLabel(ctx)}`,
      readingCoverage: resolved.coverage, ...(resolved.sameAs ? { sameAs: resolved.sameAs } : {}),
      ...(resolved.totalAmount !== null ? { totalAmount: resolved.totalAmount } : {}),
      lines: resolved.lines.map((l) => ({ description: l.description, quantity: l.quantity, unit: l.unit, ingredientProductId: l.ingredientProductId ?? '', ...(l.unitPrice !== null ? { unitPrice: l.unitPrice } : {}), ...(l.vatRate ? { vatRate: l.vatRate } : {}), source: 'document_read' })),
    }, file, resolved.readingDetail);
    const id = outcome.documentId;
    // 106 — riepilogo IVA letto: si salva sul documento nuovo (mai su uno già in archivio) e si rifà la quadratura.
    let vatOutcome: string[] = [];
    if (resolved.vatSummary && resolved.vatSummary.length > 0 && outcome.reused !== 'same_file' && outcome.reused !== 'resumed') {
      const check = await saveReadVatSummary(id, resolved.vatSummary, resolved.vatTotal ?? null).catch(() => null);
      vatOutcome = [check ? vatCheckHeadline(check) : 'ATTENZIONE: il riepilogo IVA non è stato salvato: scrivilo dal sito (Documenti › la fattura › «Scrivi il riepilogo IVA»).'];
    }
    if (resolved.mode === 'archive') await documents.archiveDocument(id);
    // Esito verificato sul documento riletto, parte per parte: documento, file, confronto.
    const doc = await documents.getDocument(id);
    const name = label(doc);
    const action = resolved.mode === 'archive' ? 'archiviat' : 'salvat';
    const saved = outcome.reused === 'same_file' ? `${name} di ${resolved.supplierName} era già in archivio: non ho creato un secondo documento`
      : outcome.reused === 'resumed' ? `${name} di ${resolved.supplierName}: ho completato l'acquisizione già iniziata, senza doppioni`
        : outcome.reused === 'correction' ? `${name} di ${resolved.supplierName} salvato come correzione del documento precedente`
          : outcome.reused === 'distinct' ? `${name} di ${resolved.supplierName} salvato come documento distinto`
            : `${name} di ${resolved.supplierName} ${action}${resolved.documentType === 'invoice' ? 'a' : 'o'}`;
    const fileLine = doc.storagePath ? 'file allegato' : 'ATTENZIONE: file NON allegato, rimandami la stessa foto e lo completo';
    // Prezzi e totale: si dichiara ciò che risulta sul documento riletto, non ciò che si voleva salvare.
    const pricesSaved = (saved: { lines: { unitPrice: number | null }[]; totalAmount: number | null }): string[] => {
      const n = saved.lines.filter((l) => l.unitPrice !== null).length;
      if (n === 0 && !resolved.lines.some((l) => l.unitPrice !== null)) return [];
      return [`Prezzo salvato su ${n} ${n === 1 ? 'riga' : 'righe'}; totale ${saved.totalAmount !== null ? `${euro(saved.totalAmount)} €` : 'non salvato'}.`];
    };
    if (resolved.mode === 'archive') {
      if (doc.documentStatus !== 'archived') throw new BusinessRuleError('Il documento è stato salvato ma non risulta archiviato: controllalo dal sito.');
      return { ...invoiceSteps(doc), lines: [`${saved}: ${doc.lines.length} righe, ${fileLine}.`, ...pricesSaved(doc), ...vatOutcome, 'Nessun movimento di magazzino.', ...documentLink(id)] };
    }
    let comparison = outcome.comparison;
    if (comparison === null && resolved.orderId) {
      // Documento riusato senza confronto: lo si fa ora, e se non riesce lo si dice.
      comparison = await documents.matchDocumentToOrder(id, resolved.orderId).catch((err: unknown) => ({ error: reasonOf(err) }));
    }
    const after = await documents.getDocument(id);
    // Collegamenti scelti: si salvano come verificati per il fornitore. Un errore qui non cambia l'esito del documento.
    let savedLinks = 0;
    for (const choice of resolved.linkChoices ?? []) {
      try { await setItemLink({ supplierId: resolved.supplierId, ...choice }); savedLinks++; } catch { /* dichiarato sotto */ }
    }
    const wanted = resolved.linkChoices?.length ?? 0;
    return {
      ...invoiceSteps(after),
      lines: [
        `${saved}: ${after.lines.length} righe, ${fileLine}.`,
        ...(wanted > 0 ? [savedLinks === wanted ? `Collegamenti salvati per ${resolved.supplierName}: ${savedLinks}.` : `Collegamenti salvati: ${savedLinks} su ${wanted}. Gli altri li potrai scegliere di nuovo al prossimo documento.`] : []),
        matchProgress(after.lines),
        ...pricesSaved(after),
        ...vatOutcome,
        ...comparisonLines(name, comparison, after.anomalies.filter((a) => !a.resolved), after.documentNumber),
        'Nessun movimento di magazzino.',
        ...documentLink(id),
      ],
    };
  },
};

// ── Documenti già in archivio ────────────────────────────────────────────────
const refSchema = z.object({ number: z.string().max(100).nullable(), supplierId: uuid.nullable(), documentId: uuid.nullable(), anomalyId: uuid.nullable().optional() }).strict();
type RefPayload = z.infer<typeof refSchema>;

async function pickDocument(payload: RefPayload, statuses: string[], supplierName: string | null, verb: string, types: readonly string[] | null = null) {
  if (payload.supplierId && !supplierName) return { none: true as const };
  const pool = (await documents.listDocuments()).filter((d) =>
    statuses.includes(d.documentStatus) &&
    (!types || types.includes(d.documentType)) &&
    (!payload.documentId || d.id === payload.documentId) &&
    // Numeri di documento: confronto esatto, mai per somiglianza.
    (!payload.number || fold(d.documentNumber ?? '') === fold(payload.number)) &&
    (!supplierName || fold(d.supplierName ?? '') === fold(supplierName)));
  if (pool.length === 0) return { none: true as const };
  if (pool.length > 1 && types?.[0] === 'delivery_note') {
    // Numeri uguali fra fornitori o anni diversi richiedono una scelta esplicita.
    const options = pool.slice(0, 3).map((d, index) => ({
      label: `DDT ${index + 1}`, payload: { ...payload, documentId: d.id },
    }));
    return { choose: {
      kind: 'choose' as const, options,
      question: [
        `Quale DDT devo ${verb}?`,
        ...pool.slice(0, 3).map((d, i) => `${i + 1}. ${label(d)} · ${d.supplierName ?? 'Fornitore da verificare'} · ${d.documentDate.split('-').reverse().join('/')}`),
        ...(pool.length > 3 ? ['Per gli altri DDT apri Documenti nell’app.'] : []),
      ].join('\n'),
    } };
  }
  if (pool.length > 1) {
    return {
      choose: {
        kind: 'choose' as const, question: `Quale documento devo ${verb}?`,
        options: pool.slice(0, 3).map((d) => ({ label: `${label(d)}`.slice(0, 20), payload: { ...payload, documentId: d.id } })),
      },
    };
  }
  const document = await documents.getDocument(pool[0].id);
  if (payload.supplierId && document.supplierId !== payload.supplierId) return { none: true as const };
  return { document };
}

export const archiveExisting: WriteAction<RefPayload, { documentId: string; name: string }> = {
  id: 'documents.archive', kind: 'write', domain: 'documenti', roles: WRITERS,
  effects: 'Segna come archiviato un documento già presente. Non aggiorna i prezzi e non muove il magazzino.',
  service: 'documents.archiveDocument',
  schema: refSchema,
  async preview(payload, ctx) {
    const supplier = ctx.catalog.suppliers.find((s) => s.id === payload.supplierId)?.name ?? null;
    const found = await pickDocument(payload, ['received', 'matched', 'anomaly'], supplier, 'archiviare');
    if ('choose' in found && found.choose) return found.choose;
    if ('none' in found) return blocked('Non trovo quel documento fra quelli ancora aperti. Se vuoi archiviare un documento nuovo, mandami la foto scrivendo «archivia».');
    const doc = found.document!;
    const openAnomalies = doc.anomalies.filter((a) => !a.resolved).length;
    return {
      kind: 'ready', title: `Archiviare ${label(doc)} · ${doc.supplierName ?? 'fornitore non indicato'}`, confirmLabel: 'Archivia documento',
      lines: [
        `Documento ${ofDate(doc.documentDate, ctx.today)} · ${doc.lines.length} righe · ora è ${DOC_STATE[doc.documentStatus]}`,
        ...(openAnomalies > 0 ? [`Ha ${openAnomalies} anomali${openAnomalies === 1 ? 'a aperta' : 'e aperte'}: archiviandolo restano non risolte.`] : []),
        doc.documentType === 'invoice' ? 'Archiviare la fattura non aggiorna i prezzi degli ingredienti.' : 'Nessun movimento di magazzino.',
      ],
      resolved: { documentId: doc.id, name: label(doc) }, state: { status: doc.documentStatus },
    };
  },
  async apply({ documentId, name }) {
    await documents.archiveDocument(documentId);
    const doc = await documents.getDocument(documentId);
    if (doc.documentStatus !== 'archived') throw new BusinessRuleError('Il documento non risulta archiviato: controllalo dal sito.');
    return { ...invoiceSteps(doc), lines: [`${name} archiviato. Nessun prezzo aggiornato, nessun movimento di magazzino.`, ...documentLink(documentId)] };
  },
};

export const match: WriteAction<RefPayload & { orderId?: string | null }, { documentId: string; orderId: string; name: string }> = {
  id: 'documents.match', kind: 'write', domain: 'documenti', roles: WRITERS,
  effects: 'Associa un documento già presente a un ordine dello stesso fornitore e ne registra le differenze fra ordinato, ricevuto e documentato. Non lo dichiara verificato se le righe sono copiate dall\'ordine o la lettura è parziale. Nessun movimento di magazzino.',
  service: 'documents.matchDocumentToOrder',
  schema: refSchema.extend({ orderId: uuid.nullable().optional() }).strict(),
  async preview(payload, ctx) {
    const supplier = ctx.catalog.suppliers.find((s) => s.id === payload.supplierId)?.name ?? null;
    const found = await pickDocument(payload, ['received', 'anomaly', ...(payload.number || payload.documentId ? ['archived'] : [])], supplier, 'confrontare');
    if ('choose' in found && found.choose) return found.choose;
    if ('none' in found) return blocked('Non trovo quel documento fra quelli da controllare.');
    const doc = found.document!;
    if (!doc.supplierId || (doc.documentStatus === 'archived' && doc.documentType !== 'invoice')) return blocked('Verifica il fornitore e lo stato del documento prima del confronto.');
    const candidates = (await ordering.listOrders()).filter((o) => o.supplierId === doc.supplierId && ['sent', 'confirmed', 'partial', 'received'].includes(o.status) && (!payload.orderId || o.id === payload.orderId) && (doc.documentType === 'invoice' || !doc.purchaseOrderId || o.id === doc.purchaseOrderId));
    if (candidates.length === 0) return blocked(`Non trovo un ordine inviato a ${doc.supplierName ?? 'questo fornitore'} con cui confrontarlo.`);
    // Più ordini aperti: restano solo quelli che contengono almeno un prodotto
    // del documento. Senza corrispondenze si conserva il documento senza cambiare ordine.
    const ordered = await documents.orderProducts(doc.supplierId, candidates.map(o => o.id));
    const sharing = new Set(ordered.filter(o => doc.lines.some(l => commonItem(l, o))).map(o => o.orderId));
    const pool = candidates.filter(o => sharing.has(o.id));
    if (!pool.length) return blocked(`Nessun prodotto del documento corrisponde agli ordini di ${doc.supplierName}. Il documento è già salvato. Controlla gli ingredienti prima del confronto.`);
    if (pool.length > 1) return chooseOrder(pool, 'Con quale ordine lo confronto?', ctx.today, (o) => ({ ...payload, documentId: doc.id, orderId: o.id }));
    return {
      kind: 'ready', title: `Confrontare ${label(doc)} con l'ordine`, confirmLabel: 'Confronta',
      lines: [`${doc.supplierName ?? ''} · ordine ${ofDate(pool[0].orderDate, ctx.today)} · ${doc.lines.length} righe sul documento`, 'Confronto ordinato, ricevuto e documentato nella stessa unità, e i prezzi. Nessun movimento di magazzino, nessun prezzo aggiornato.'],
      resolved: { documentId: doc.id, orderId: pool[0].id, name: label(doc) }, state: { status: doc.documentStatus },
    };
  },
  async apply({ documentId, orderId, name }) {
    const result = await documents.matchDocumentToOrder(documentId, orderId);
    const doc = await documents.getDocument(documentId);
    return { ...invoiceSteps(doc), lines: [matchProgress(doc.lines), ...comparisonLines(name, result, doc.anomalies.filter((a) => !a.resolved), doc.documentNumber), ...documentLink(documentId)] };
  },
};

export const resolveAnomaly: WriteAction<RefPayload, { anomalyId: string; documentId: string; name: string; description: string }> = {
  id: 'documents.resolve_anomaly', kind: 'write', domain: 'documenti', roles: WRITERS,
  effects: 'Segna come risolta un\'anomalia di un documento. Non corregge quantità né prezzi.',
  service: 'documents.resolveAnomaly',
  schema: refSchema,
  async preview(payload, ctx) {
    const supplier = ctx.catalog.suppliers.find((s) => s.id === payload.supplierId)?.name ?? null;
    const found = await pickDocument(payload, ['anomaly'], supplier, 'sistemare');
    if ('choose' in found && found.choose) return found.choose;
    if ('none' in found) return { kind: 'done', message: 'Non trovo documenti con anomalie aperte.' };
    const doc = found.document!;
    const open = doc.anomalies.filter((a) => !a.resolved && (!payload.anomalyId || a.id === payload.anomalyId));
    if (open.length === 0) return { kind: 'done', message: `${label(doc)} non ha anomalie aperte.` };
    if (open.length > 1) {
      return {
        kind: 'choose', question: `${label(doc)} ha ${open.length} anomalie aperte. Quale segno come risolta?\n${open.slice(0, 3).map((a, i) => `${i + 1}. ${a.description}`).join('\n')}`,
        options: open.slice(0, 3).map((a, i) => ({ label: `Anomalia ${i + 1}`, payload: { ...payload, documentId: doc.id, anomalyId: a.id } })),
      };
    }
    return {
      kind: 'ready', title: `Chiudere l'anomalia di ${label(doc)}`, confirmLabel: 'Segna risolta',
      lines: [`${ANOMALY_TYPE_LABELS[open[0].anomalyType]}: ${open[0].description}`, 'La segno come risolta: quantità e prezzi non cambiano.'],
      resolved: { anomalyId: open[0].id, documentId: doc.id, name: label(doc), description: open[0].description }, state: { open: open.length },
    };
  },
  async apply({ anomalyId, documentId, name }) {
    await documents.resolveAnomaly({ anomalyId });
    const doc = await documents.getDocument(documentId);
    const left = doc.anomalies.filter((a) => !a.resolved).length;
    if (doc.anomalies.find((a) => a.id === anomalyId)?.resolved !== true) throw new BusinessRuleError('L\'anomalia non risulta risolta: controllala dal sito.');
    const outcome = left > 0 ? `Ne restano ${left} aperte.` : doc.documentStatus === 'matched'
      ? 'Il documento ora è verificato.' : 'Le segnalazioni sono chiuse. Il documento resta da verificare.';
    return { lines: [`${name}: anomalia segnata come risolta. ${outcome}`, matchProgress(doc.lines)] };
  },
};


// ── Prezzi di una fattura verificata ─────────────────────────────────────────
/** Prezzo come lo legge un pasticcere: al kg / litro quando il prodotto è in g / ml. */
function chatPrice(value: number, unit: UnitOfMeasure): string {
  const d = derivedUnitPrice(value, unit);
  return d ? `€${formatPriceAmount(d.value)}/${d.unit}` : `€${formatPriceAmount(value)}/${unit}`;
}

interface PricesResolved { documentId: string; name: string; lineIds: string[]; late: number }

export const applyPrices: WriteAction<RefPayload, PricesResolved> = {
  id: 'documents.apply_prices', kind: 'write', domain: 'documenti', roles: WRITERS,
  effects: 'Aggiorna il prezzo corrente degli ingredienti con i prezzi di una fattura VERIFICATA, riga per riga (un evento di prezzo per riga, ripetibile senza doppioni). Una fattura più vecchia del prezzo corrente non lo cambia: quelle righe restano da decidere sul sito. Nessun movimento di magazzino.',
  service: 'documents.getInvoicePriceProposal + applyInvoicePrices',
  schema: refSchema,
  async preview(payload, ctx) {
    const supplier = ctx.catalog.suppliers.find((s) => s.id === payload.supplierId)?.name ?? null;
    const found = await pickDocument(payload, ['received', 'matched', 'anomaly'], supplier, 'usare per i prezzi', ['invoice']);
    if ('choose' in found && found.choose) return found.choose;
    if ('none' in found) return blocked('Non trovo quella fattura fra quelle aperte.' + (supplier ? ' Fornitore richiesto: ' + supplier + '. I prezzi si applicano solo da una fattura verificata.' : ''));
    const doc = found.document!;
    if (doc.documentStatus !== 'matched') {
      const open = doc.anomalies.filter((a) => !a.resolved).length;
      return blocked(`${label(doc)} non è ancora verificata${open > 0 ? ` (${open} anomali${open === 1 ? 'a aperta' : 'e aperte'})` : doc.comparison?.limit ? `: ${VERIFICATION_LIMIT_LABEL[doc.comparison.limit].toLowerCase()}` : ': va prima confrontata con l\'ordine'}. I prezzi si applicano solo da una fattura verificata.`);
    }
    const proposal = await documents.getInvoicePriceProposal(doc.id);
    const toApply = proposal.rows.filter((r) => r.status === 'apply');
    const late = proposal.rows.filter((r) => r.status === 'late');
    const lateLines = late.slice(0, 4).map((r) => `• ${r.ingredientName}: resta ${r.before === null ? 'senza prezzo' : chatPrice(r.before, r.productUnit)} (in vigore ${r.currentPriceDate ? ofDate(r.currentPriceDate, ctx.today) : 'da dopo la fattura'}); la fattura dice ${r.after === null ? '—' : chatPrice(r.after, r.productUnit)}`);
    if (toApply.length === 0) {
      if (late.length > 0) {
        return {
          kind: 'done',
          message: [`${label(doc)} ${ofDate(doc.documentDate, ctx.today)} è più vecchia dei prezzi correnti: non li cambio.`, ...lateLines, 'Se vuoi comunque riportare un prezzo più vecchio si fa dal sito, nella pagina della fattura.'].join('\n'),
        };
      }
      const priced = doc.lines.some((l) => l.unitPrice !== null);
      return { kind: 'done', message: priced ? `${label(doc)}: nessun prezzo da applicare, i prezzi correnti sono già questi.` : `${label(doc)} non riporta prezzi di riga: non c'è nulla da applicare.` };
    }
    return {
      kind: 'ready', title: `Applicare i prezzi di ${label(doc)} · ${doc.supplierName ?? ''}`.trim(),
      confirmLabel: toApply.length === 1 ? 'Applica il prezzo' : `Applica ${toApply.length} prezzi`,
      lines: [
        `Fattura ${ofDate(doc.documentDate, ctx.today)}, verificata. Cambio il prezzo corrente di ${toApply.length === 1 ? 'un ingrediente' : `${toApply.length} ingredienti`}:`,
        ...toApply.slice(0, 8).map((r) => `• ${r.ingredientName}: ${r.before === null ? 'nessun prezzo' : chatPrice(r.before, r.productUnit)}${r.beforeProvisional ? ' (provvisorio da DDT)' : ''} → ${chatPrice(r.after as number, r.productUnit)}`),
        ...(toApply.length > 8 ? [`…e altri ${toApply.length - 8}`] : []),
        ...(late.length > 0 ? [`NON cambio ${late.length === 1 ? 'un prezzo' : `${late.length} prezzi`} perché il prezzo corrente è più recente della fattura:`, ...lateLines] : []),
        'I costi delle ricette si ricalcolano con i prezzi nuovi. Nessun movimento di magazzino.',
      ],
      resolved: { documentId: doc.id, name: label(doc), lineIds: toApply.map((r) => r.lineId), late: late.length },
      state: { status: doc.documentStatus, lines: toApply.map((r) => `${r.lineId}:${r.before}:${r.after}`).join('|') },
    };
  },
  async apply({ documentId, name, lineIds, late }) {
    const result = await documents.applyInvoicePrices(documentId, lineIds);
    // Esito riletto: una riga applicata non è più «da applicare».
    const left = (await documents.getInvoicePriceProposal(documentId)).rows.filter((r) => lineIds.includes(r.lineId) && r.status === 'apply');
    if (result.applied === 0 && result.failed.length > 0) throw new BusinessRuleError(`Nessun prezzo applicato. ${result.failed[0].name}: ${result.failed[0].reason}`);
    return {
      lines: [
        `${name}: ${result.applied === 1 ? 'un prezzo applicato' : `${result.applied} prezzi applicati`} su ${lineIds.length}.`,
        ...result.failed.slice(0, 4).map((f) => `• NON applicato ${f.name}: ${f.reason}`),
        ...(left.length > 0 && result.failed.length === 0 ? [`ATTENZIONE: ${left.length} rig${left.length === 1 ? 'a risulta' : 'he risultano'} ancora da applicare, controlla la fattura dal sito.`] : []),
        ...(late > 0 ? [`${late === 1 ? 'Un prezzo è rimasto' : `${late} prezzi sono rimasti`} com'era: la fattura è più vecchia del prezzo corrente.`] : []),
        'Nessun movimento di magazzino.',
      ],
    };
  },
};

const ddtPriceRef = refSchema.omit({ anomalyId: true }).strict().refine(p => !!(p.number || p.documentId));
type DdtPriceResolved = { documentId: string; name: string; fingerprint: string };

export const applyDdtPrices: WriteAction<z.infer<typeof ddtPriceRef>, DdtPriceResolved> = {
  id: 'documents.apply_ddt_prices', kind: 'write', domain: 'documenti', roles: WRITERS, idempotent: true,
  effects: 'Aggiunge prezzi provvisori solo agli ingredienti senza prezzo. Non registra un altro carico.',
  service: 'documents.getDdtPriceProposal + documents.applyDdtPrices',
  schema: ddtPriceRef,
  async preview(payload, ctx) {
    const supplier = ctx.catalog.suppliers.find(s => s.id === payload.supplierId)?.name ?? null;
    const found = await pickDocument(payload, ['received', 'archived', 'anomaly', 'matched'], supplier, 'usare per i prezzi provvisori', ['delivery_note']);
    if ('choose' in found && found.choose) return found.choose;
    if ('none' in found) return blocked('Non trovo il DDT. Controlla il numero, compresi gli zeri iniziali e le eventuali sigle.');
    const doc = found.document!;
    const name = [label(doc), doc.supplierName, doc.documentDate.split('-').reverse().join('/')].filter(Boolean).join(' · ');
    const { rows, toApply, fingerprint } = await ddtPrices.getDdtPriceProposal(doc.id);
    const skipped = rows.length - toApply.length;
    const packages = rows.filter(r => r.status === 'check' && r.checkPack);
    const hint = packages.length
      ? `Per ${packages.map(r => r.name).join(', ')} verifica il formato e il numero di pezzi per confezione sul DDT.`
      : rows.some(r => r.status === 'check' || r.status === 'conflict' || r.status === 'unlinked')
      ? 'Controlla le righe escluse in Documenti nell’app.' : '';
    if (!toApply.length) {
      return { kind: 'done', message: [name, 'Nessun prezzo da aggiungere. Le giacenze restano invariate.', hint, ...documentLink(doc.id)].filter(Boolean).join('\n') };
    }
    const lines = [
      'Prezzi provvisori per il costo delle ricette, in attesa della fattura.',
      ...toApply.map(r => `• ${r.name} · ${formatUnitPrice(r.price, r.unit)}`),
      ...(skipped ? [`Righe escluse dal calcolo dei nuovi prezzi · ${skipped}`, hint] : []),
      'Aggiungo solo i prezzi mancanti. Le giacenze restano invariate.',
    ].filter(Boolean);
    return {
      kind: 'ready', title: name, confirmLabel: 'Usa prezzi DDT', lines,
      resolved: { documentId: doc.id, name, fingerprint }, state: { fingerprint },
    };
  },
  async apply({ documentId, name, fingerprint }, ctx) {
    const result = await ddtPrices.applyDdtPrices(documentId, fingerprint, ctx.requestKey);
    return { lines: [
      name, result.applied === 1 ? 'Un prezzo provvisorio registrato.' : `${result.applied} prezzi provvisori registrati.`,
      'Le ricette usano i nuovi prezzi. Nessun movimento di magazzino.', ...documentLink(documentId),
    ] };
  },
};
