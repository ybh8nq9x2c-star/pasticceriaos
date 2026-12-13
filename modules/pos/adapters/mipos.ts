// =============================================================================
// modules/pos/adapters/mipos.ts
// Adapter MiPOS (mipos.gitbook.io/public-api). Verifica HMAC-SHA256 del corpo
// grezzo con la chiave della CONFIG risolta (062, modules/pos/secret.ts);
// normalizza il webhook ricevuta in IncomingSale.
//
// NB SUI CAMPI: la forma del payload qui sotto rispecchia un webhook ricevuta
// MiPOS (evento + oggetto receipt con items). I NOMI DEI CAMPI sono il punto di
// adattamento: se l'integrazione reale differisce, si aggiusta SOLO lo schema zod
// (il resto del pipeline è provider-agnostico). Parser TOLLERANTE: accetta sia il
// nidificato `receipt{...}` sia i campi piatti, e gli alias comuni (sku/plu/id,
// total/total_cents).
// =============================================================================

import crypto from 'node:crypto';
import { z } from 'zod';
import type { IncomingSale, PosAdapter, PosDayClosure, SaleLine } from '../adapter';

const num = z.coerce.number();
const str = z.union([z.string(), z.number()]).transform((v) => String(v));

/** 107 — aliquota comunicata dalla cassa: un numero fra 0 e 100; qualunque altra cosa = non comunicata. */
function posVatRate(raw: unknown): number | null {
  // null, vuoto o testo non numerico NON diventano 0: un'aliquota zero va comunicata come numero.
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' && /^\d{1,3}(?:[.,]\d{1,2})?$/u.test(raw.trim()) ? Number(raw.trim().replace(',', '.')) : NaN;
  return Number.isFinite(n) && n >= 0 && n <= 100 ? Math.round(n * 100) / 100 : null;
}

const lineSchema = z
  .object({
    sku: z.string().optional(),
    plu: z.string().optional(),
    id: str.optional(),
    item_id: str.optional(),
    name: z.string().optional(),
    item_name: z.string().optional(),
    quantity: num.optional(),
    qty: num.optional(),
    unit_price_cents: num.optional(),
    price_cents: num.optional(),
    // 107 — aliquota IVA della riga, in percento (10, 22…), sotto uno dei nomi usati dalle casse.
    vat_rate: z.unknown().optional(),
    tax_rate: z.unknown().optional(),
    vat_percent: z.unknown().optional(),
  })
  .passthrough();

const receiptCore = z
  .object({
    id: str.optional(),
    receipt_id: str.optional(),
    number: str.optional(),
    store_id: z.string().optional(),
    merchant_code: z.string().optional(),
    sold_at: z.string().optional(),
    created_at: z.string().optional(),
    timestamp: z.string().optional(),
    total_cents: num.optional(),
    total: num.optional(),
    items: z.array(lineSchema).optional(),
    lines: z.array(lineSchema).optional(),
  })
  .passthrough();

const payloadSchema = z
  .object({
    type: z.string().optional(),
    event: z.string().optional(),
    event_type: z.string().optional(),
    receipt: receiptCore.optional(),
  })
  .passthrough()
  .and(receiptCore); // ammette anche i campi receipt "piatti" a livello root

// Chiusura giornaliera (rapporto di fine giornata). I NOMI DEI CAMPI sono, come sopra, il
// punto di adattamento: vanno confermati sul contratto reale del provider prima dell'uso.
const closureSchema = z
  .object({
    store_id: z.string().optional(),
    business_day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    receipts_count: num.optional(),
    count: num.optional(),
    total_cents: num.optional(),
    first_receipt: str.optional(),
    last_receipt: str.optional(),
  })
  .passthrough();

const SIGNATURE_PREFIX = /^sha256=/i;

function constantTimeEquals(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

export const miposAdapter: PosAdapter = {
  provider: 'mipos',

  verifySignature(rawBody: string, signatureHeader: string | null, secret: string): boolean {
    if (!secret || !signatureHeader) return false;
    const provided = signatureHeader.trim().replace(SIGNATURE_PREFIX, '');
    const expected = crypto.createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');
    return constantTimeEquals(provided, expected);
  },

  peekRouting(body: unknown): { storeId: string | null; merchantCode: string | null } {
    const pick = (o: unknown, k: string): string | null => {
      if (!o || typeof o !== 'object') return null;
      const v = (o as Record<string, unknown>)[k];
      return typeof v === 'string' || typeof v === 'number' ? String(v).trim() || null : null;
    };
    const root = body as Record<string, unknown> | null;
    const receipt = root && typeof root === 'object' ? root.receipt : null;
    return {
      storeId: pick(receipt, 'store_id') ?? pick(root, 'store_id'),
      merchantCode: pick(receipt, 'merchant_code') ?? pick(root, 'merchant_code'),
    };
  },

  parsePayload(body: unknown): IncomingSale {
    const p = payloadSchema.parse(body);
    const r = p.receipt ?? p; // nidificato o piatto

    const externalReceiptId = r.id ?? r.receipt_id ?? r.number;
    if (!externalReceiptId) {
      throw new Error('MiPOS: id ricevuta mancante');
    }

    const eventType = (p.type ?? p.event ?? p.event_type ?? '').toLowerCase();
    const isReversal = /void|refund|cancel|annull|storn|reso|return|rimborso/.test(eventType);
    const partial = /refund|reso|return|rimborso|partial|parzial/.test(eventType) ||
      [p, r].some(obj => [obj.partial, obj.is_partial, obj.partial_refund, obj.refund_amount, obj.refund_cents]
        .some(value => value != null && value !== false));

    const rawLines = r.items ?? r.lines ?? [];
    const lines: SaleLine[] = rawLines.map((l) => ({
      pos_item_id: String(l.sku ?? l.plu ?? l.id ?? l.item_id ?? '').trim(),
      pos_item_name: (l.name ?? l.item_name ?? '').trim(),
      // Campo assente = null: lo decide l'ingest (evento fermo, visibile), mai uno zero presunto.
      quantity: l.quantity ?? l.qty ?? null,
      unit_price_cents: (l.unit_price_cents ?? l.price_cents) === undefined ? null : Math.round((l.unit_price_cents ?? l.price_cents) as number),
      vat_rate: posVatRate(l.vat_rate ?? l.tax_rate ?? l.vat_percent),
    }));

    return {
      external_receipt_id: String(externalReceiptId),
      provider: 'mipos',
      store_id: r.store_id ?? null,
      merchant_code: r.merchant_code ?? null,
      sold_at: r.sold_at ?? r.created_at ?? r.timestamp ?? null,
      lines,
      total_cents: (r.total_cents ?? r.total) === undefined ? null : Math.round((r.total_cents ?? r.total) as number),
      is_reversal: isReversal,
      ...(isReversal ? {
        reversal_scope: partial || lines.length || r.total_cents != null || r.total != null
          ? 'review' as const : 'full' as const,
      } : {}),
    };
  },

  parseDayClosure(body: unknown): PosDayClosure | null {
    const root = (body ?? {}) as Record<string, unknown>;
    const eventType = String(root.type ?? root.event ?? root.event_type ?? '').toLowerCase();
    if (!/day_clos|z_report|chiusura/.test(eventType)) return null;
    const c = closureSchema.parse(root.closure ?? root);
    const day = c.business_day ?? c.date;
    const count = c.receipts_count ?? c.count;
    if (!day || count === undefined || !Number.isInteger(count) || count < 0) throw new Error('MiPOS: chiusura giornaliera senza giorno o numero di scontrini');
    return {
      provider: 'mipos',
      store_id: c.store_id ?? (typeof root.store_id === 'string' ? root.store_id : null),
      business_day: day,
      receipts_count: count,
      total_cents: c.total_cents === undefined ? null : Math.round(c.total_cents),
      first_receipt: c.first_receipt ?? null,
      last_receipt: c.last_receipt ?? null,
    };
  },
};
