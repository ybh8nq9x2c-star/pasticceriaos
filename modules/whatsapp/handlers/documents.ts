// Documenti commerciali (DDT, fatture): consultare, archiviare, associare e
// confrontare con l'ordine, chiudere un'anomalia.
//   • archiviare NON muove il magazzino e NON aggiorna i prezzi;
//   • il fornitore è sempre uno già in anagrafica: se il documento ne nomina uno
//     sconosciuto si chiede di sceglierne uno esistente, senza crearlo e senza
//     associarlo al «più simile».
import { z } from 'zod';
import { BusinessRuleError } from '@/lib/errors';
import * as documents from '@/modules/documents/service';
import { ANOMALY_TYPE_LABELS, DOCUMENT_TYPE_LABELS, type DocumentListItem } from '@/modules/documents/types';
import * as ordering from '@/modules/ordering/service';
import { fold, formatDate, formatQty, ofDate } from '../language';
import { chooseOrder } from './choose-order';
import { WRITERS, READERS, blocked, type PreviewResult, type ReadAction, type WriteAction } from '../contract';

const uuid = z.string().uuid();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const unit = z.enum(['g', 'kg', 'ml', 'l', 'pz', 'bustina', 'foglio']);
const DOC_STATE: Record<string, string> = { received: 'da controllare', matched: 'verificato', anomaly: 'con anomalie', archived: 'archiviato' };

const label = (d: { documentType: keyof typeof DOCUMENT_TYPE_LABELS; documentNumber: string | null }) =>
  `${DOCUMENT_TYPE_LABELS[d.documentType]}${d.documentNumber ? ` n. ${d.documentNumber}` : ''}`;

export const query: ReadAction<Record<string, never>> = {
  id: 'documents.query', kind: 'read', domain: 'documenti', roles: READERS,
  effects: 'Nessuno: elenca i documenti ancora da controllare e quelli con anomalie aperte.',
  service: 'documents.listDocuments',
  schema: z.object({}).strict(),
  async answer(_payload, ctx) {
    const all = await documents.listDocuments();
    const open = all.filter((d) => d.documentStatus === 'received' || d.documentStatus === 'anomaly');
    if (all.length === 0) return ['Nessun documento in archivio.'];
    if (open.length === 0) return [`Nessun documento da controllare. In archivio ce ne sono ${all.length}.`];
    return [
      `Documenti da guardare (${open.length}):`,
      ...open.slice(0, 12).map((d) => `• ${label(d)} · ${d.supplierName ?? 'fornitore non indicato'} · ${formatDate(d.documentDate, ctx.today)} · ${DOC_STATE[d.documentStatus]}${d.openAnomalies > 0 ? ` (${d.openAnomalies} anomali${d.openAnomalies === 1 ? 'a' : 'e'})` : ''}`),
    ];
  },
};

// ── Archiviare (o confrontare) la foto / il PDF appena ricevuto ─────────────
const docLine = z.object({
  description: z.string().min(1).max(300), quantity: z.number().positive().nullable(), unit: unit.nullable(), ingredientProductId: uuid.nullable(),
}).strict();
const sourceSchema = z.object({
  mode: z.enum(['archive', 'compare']),
  documentType: z.enum(['delivery_note', 'invoice']),
  supplierId: uuid.nullable(), supplierSaid: z.string().max(200).nullable(),
  number: z.string().max(100).nullable(), date: isoDate.nullable(),
  lines: z.array(docLine).max(120), orderId: uuid.nullable(),
}).strict();
type SourcePayload = z.infer<typeof sourceSchema>;
interface SourceResolved {
  mode: 'archive' | 'compare'; documentType: 'delivery_note' | 'invoice'; supplierId: string; supplierName: string;
  number: string | null; date: string; orderId: string | null;
  lines: { description: string; quantity: number; unit: string; ingredientProductId: string | null }[];
}

export const archiveSource: WriteAction<SourcePayload, SourceResolved> = {
  id: 'documents.archive_source', kind: 'write', domain: 'documenti', roles: WRITERS,
  effects: 'Salva il documento fotografato (file + righe lette) nell\'archivio documenti; in modalità confronto lo associa all\'ordine e segnala le differenze. Nessun movimento di magazzino, nessun aggiornamento prezzi.',
  service: 'documents.createDocument (+ archiveDocument | matchDocumentToOrder)',
  schema: sourceSchema,
  async preview(payload, ctx): Promise<PreviewResult<SourceResolved>> {
    if (!ctx.source) return blocked('Per archiviare mi serve la foto o il PDF del documento.');
    const kind = DOCUMENT_TYPE_LABELS[payload.documentType];
    const supplier = ctx.catalog.suppliers.find((s) => s.id === payload.supplierId);
    if (!supplier) {
      return {
        kind: 'ask', field: 'supplier',
        question: `${payload.supplierSaid ? `Sul documento leggo «${payload.supplierSaid}», che non è tra i tuoi fornitori.` : 'Non leggo il fornitore sul documento.'} Da WhatsApp non si possono aggiungere nuovi fornitori: scrivimi il nome di un fornitore già presente e tengo il documento da parte.`,
      };
    }
    if (payload.lines.length === 0) return blocked(`Non leggo nessuna riga articolo in questo ${kind}: mandami una foto più nitida e completa.`);
    const open = payload.lines.findIndex((l) => l.quantity === null || l.unit === null);
    if (open >= 0) {
      return {
        kind: 'ask', field: 'line_quantity', index: open,
        question: `Riga ${open + 1} «${payload.lines[open].description}»: ${payload.lines[open].unit
          ? `la quantità non si legge, l'unità sì (${payload.lines[open].unit}). Scrivimi solo il numero, ad esempio «5».`
          : 'la quantità non si legge. Scrivimela con l\'unità (es. «5 kg»).'}${payload.lines.length === 2 ? ' L\'altra riga la tengo com\'è.' : payload.lines.length > 2 ? ` Le altre ${payload.lines.length - 1} righe le tengo come sono.` : ''}`,
      };
    }
    if (!payload.date) return { kind: 'ask', field: 'date', question: `Non leggo la data del ${kind}. Che data porta?` };

    const existing = (await documents.listDocuments()).find((d: DocumentListItem) =>
      d.documentType === payload.documentType && !!payload.number && fold(d.documentNumber ?? '') === fold(payload.number) && fold(d.supplierName ?? '') === fold(supplier.name));
    if (existing) return { kind: 'done', message: `${label(existing)} di ${supplier.name} è già in archivio (${DOC_STATE[existing.documentStatus]}): non lo salvo una seconda volta.` };

    let orderId: string | null = null;
    let orderLine: string[] = [];
    if (payload.mode === 'compare') {
      const pool = (await ordering.listOrders()).filter((o) => o.supplierId === supplier.id && ['sent', 'confirmed', 'partial', 'received'].includes(o.status) && (!payload.orderId || o.id === payload.orderId));
      if (pool.length === 0) return blocked(`Non trovo un ordine inviato a ${supplier.name} con cui confrontare questo ${kind}. Posso archiviarlo: rimandami la foto scrivendo «archivia».`);
      if (pool.length > 1 && !payload.orderId) {
        return {
          kind: 'choose', question: `Con quale ordine a ${supplier.name} lo confronto?`,
          options: pool.slice(0, 3).map((o) => ({ label: `Ordine ${formatDate(o.orderDate, ctx.today).replace(/^\S+ /u, '')}`.slice(0, 20), payload: { ...payload, orderId: o.id } })),
        };
      }
      orderId = pool[0].id;
      orderLine = [`Confronto con l'ordine ${ofDate(pool[0].orderDate, ctx.today)}: ti dico subito le differenze.`];
    }
    const lines = payload.lines as { description: string; quantity: number; unit: string; ingredientProductId: string | null }[];
    return {
      kind: 'ready',
      title: `${payload.mode === 'compare' ? 'Confrontare' : 'Archiviare'} ${kind}${payload.number ? ` n. ${payload.number}` : ''} · ${supplier.name}`,
      confirmLabel: payload.mode === 'compare' ? `Confronta ${kind}`.slice(0, 20) : `Archivia ${kind.toLowerCase() === 'ddt' ? 'DDT' : kind.toLowerCase()}`.slice(0, 20),
      lines: [
        `Data documento: ${formatDate(payload.date, ctx.today)} · ${lines.length} rig${lines.length === 1 ? 'a' : 'he'}`,
        ...lines.slice(0, 8).map((l) => `• ${l.description}: ${formatQty(l.quantity)} ${l.unit}`),
        ...(lines.length > 8 ? [`…e altre ${lines.length - 8} righe`] : []),
        ...orderLine,
        `Nessun movimento di magazzino${payload.documentType === 'invoice' ? ' e nessun prezzo aggiornato' : ''}: salvo solo il documento.`,
      ],
      resolved: { mode: payload.mode, documentType: payload.documentType, supplierId: supplier.id, supplierName: supplier.name, number: payload.number, date: payload.date, orderId, lines },
      state: { order: orderId },
    };
  },
  async apply(resolved, ctx) {
    const file = await ctx.source!.file();
    const id = await documents.createDocument({
      supplierId: resolved.supplierId, purchaseOrderId: resolved.orderId ?? '', documentType: resolved.documentType,
      documentNumber: resolved.number ?? '', documentDate: resolved.date, notes: 'Acquisito da WhatsApp',
      lines: resolved.lines.map((l) => ({ description: l.description, quantity: l.quantity, unit: l.unit, ingredientProductId: l.ingredientProductId ?? '' })),
    }, file);
    if (resolved.mode === 'archive') await documents.archiveDocument(id);
    // Esito verificato sul documento riletto.
    const doc = await documents.getDocument(id);
    const name = label(doc);
    if (resolved.mode === 'archive') {
      if (doc.documentStatus !== 'archived') throw new BusinessRuleError('Il documento è stato salvato ma non risulta archiviato: controllalo dal sito.');
      return { lines: [`${name} di ${resolved.supplierName} archiviato: ${doc.lines.length} righe${doc.storagePath ? ', file allegato' : ', ATTENZIONE: file non allegato'}.`, 'Nessun movimento di magazzino.'] };
    }
    const openAnomalies = doc.anomalies.filter((a) => !a.resolved);
    return {
      lines: [
        openAnomalies.length === 0 ? `${name} di ${resolved.supplierName} salvato: corrisponde all'ordine.` : `${name} di ${resolved.supplierName} salvato: ${openAnomalies.length} differenz${openAnomalies.length === 1 ? 'a' : 'e'} rispetto all'ordine.`,
        ...openAnomalies.slice(0, 8).map((a) => `• ${ANOMALY_TYPE_LABELS[a.anomalyType]}: ${a.description}`),
        'Nessun movimento di magazzino.',
      ],
    };
  },
};

// ── Documenti già in archivio ────────────────────────────────────────────────
const refSchema = z.object({ number: z.string().max(100).nullable(), supplierId: uuid.nullable(), documentId: uuid.nullable(), anomalyId: uuid.nullable().optional() }).strict();
type RefPayload = z.infer<typeof refSchema>;

async function pickDocument(payload: RefPayload, statuses: string[], supplierName: string | null, verb: string) {
  const pool = (await documents.listDocuments()).filter((d) =>
    statuses.includes(d.documentStatus) &&
    (!payload.documentId || d.id === payload.documentId) &&
    // Numeri di documento: confronto esatto, mai per somiglianza.
    (!payload.number || fold(d.documentNumber ?? '') === fold(payload.number)) &&
    (!supplierName || fold(d.supplierName ?? '') === fold(supplierName)));
  if (pool.length === 0) return { none: true as const };
  if (pool.length > 1) {
    return {
      choose: {
        kind: 'choose' as const, question: `Quale documento devo ${verb}?`,
        options: pool.slice(0, 3).map((d) => ({ label: `${label(d)}`.slice(0, 20), payload: { ...payload, documentId: d.id } })),
      },
    };
  }
  return { document: await documents.getDocument(pool[0].id) };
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
    return { lines: [`${name} archiviato. Nessun prezzo aggiornato, nessun movimento di magazzino.`] };
  },
};

export const match: WriteAction<RefPayload & { orderId?: string | null }, { documentId: string; orderId: string; name: string }> = {
  id: 'documents.match', kind: 'write', domain: 'documenti', roles: WRITERS,
  effects: 'Associa un documento già presente a un ordine dello stesso fornitore e ne registra le differenze. Nessun movimento di magazzino.',
  service: 'documents.matchDocumentToOrder',
  schema: refSchema.extend({ orderId: uuid.nullable().optional() }).strict(),
  async preview(payload, ctx) {
    const supplier = ctx.catalog.suppliers.find((s) => s.id === payload.supplierId)?.name ?? null;
    const found = await pickDocument(payload, ['received', 'anomaly'], supplier, 'confrontare');
    if ('choose' in found && found.choose) return found.choose;
    if ('none' in found) return blocked('Non trovo quel documento fra quelli da controllare.');
    const doc = found.document!;
    const candidates = (await ordering.listOrders()).filter((o) => o.supplierId === doc.supplierId && ['sent', 'confirmed', 'partial', 'received'].includes(o.status) && (!payload.orderId || o.id === payload.orderId) && (!doc.purchaseOrderId || o.id === doc.purchaseOrderId));
    if (candidates.length === 0) return blocked(`Non trovo un ordine inviato a ${doc.supplierName ?? 'questo fornitore'} con cui confrontarlo.`);
    // Più ordini aperti: restano solo quelli che contengono almeno un prodotto
    // del documento (dato dimostrabile dalle righe). Se nessuno o più d'uno, si chiede.
    let pool = candidates;
    const products = new Set(doc.lines.map((l) => l.ingredientProductId).filter((id): id is string => Boolean(id)));
    if (candidates.length > 1 && products.size > 0) {
      const detailed = await Promise.all(candidates.slice(0, 12).map((o) => ordering.getOrder(o.id)));
      const sharing = candidates.filter((o) => detailed.find((d) => d.id === o.id)?.lineItems.some((li) => products.has(li.ingredientProductId)));
      if (sharing.length > 0) pool = sharing;
    }
    if (pool.length > 1) return chooseOrder(pool, 'Con quale ordine lo confronto?', ctx.today, (o) => ({ ...payload, documentId: doc.id, orderId: o.id }));
    return {
      kind: 'ready', title: `Confrontare ${label(doc)} con l'ordine`, confirmLabel: 'Confronta',
      lines: [`${doc.supplierName ?? ''} · ordine ${ofDate(pool[0].orderDate, ctx.today)} · ${doc.lines.length} righe sul documento`, 'Registro le differenze di quantità e prezzo. Nessun movimento di magazzino, nessun prezzo aggiornato.'],
      resolved: { documentId: doc.id, orderId: pool[0].id, name: label(doc) }, state: { status: doc.documentStatus },
    };
  },
  async apply({ documentId, orderId, name }) {
    const result = await documents.matchDocumentToOrder(documentId, orderId);
    const doc = await documents.getDocument(documentId);
    const openAnomalies = doc.anomalies.filter((a) => !a.resolved);
    return {
      lines: [
        result.status === 'matched' ? `${name}: corrisponde all'ordine.` : `${name}: ${openAnomalies.length} differenz${openAnomalies.length === 1 ? 'a' : 'e'} rispetto all'ordine.`,
        ...openAnomalies.slice(0, 8).map((a) => `• ${ANOMALY_TYPE_LABELS[a.anomalyType]}: ${a.description}`),
      ],
    };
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
    return { lines: [`${name}: anomalia segnata come risolta.${left > 0 ? ` Ne restano ${left} aperte.` : ' Il documento ora è verificato.'}`] };
  },
};
