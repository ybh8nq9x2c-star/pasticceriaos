import { z } from 'zod';
import type { Database } from '@/lib/database.generated';
import { BusinessRuleError, ForbiddenError, mapSupabaseError } from '@/lib/errors';
import { chunked, readAllPages } from '@/lib/supabase/paging';
import { createClient } from '@/lib/supabase/server';
import { toCents } from '@/modules/fiscal/vat';
import { requireSession } from '@/modules/identity/service';

export const purchasePeriod = z.object({
  from: z.string().date(),
  to: z.string().date(),
  basis: z.enum(['delivery', 'invoice', 'both']),
  supplierId: z.string().uuid().optional(),
}).strict().refine(({ from, to }) => from <= to && Date.parse(to) - Date.parse(from) <= 365 * 86_400_000);
export type PurchasePeriod = z.infer<typeof purchasePeriod>;
export type PurchaseTotal = { count: number; cents: number; missing: number };
export type PurchaseHistory = {
  delivery?: PurchaseTotal & { undated: number };
  invoice?: PurchaseTotal;
};

type Doc = Database['public']['Tables']['commercial_documents']['Row'];
type Header = Pick<Doc, 'id' | 'subtotal_amount'>;
type Link = Pick<Doc, 'id' | 'twin_document_id'>;
type Db = Awaited<ReturnType<typeof createClient<Database>>>;

// Sono date civili. Un DDT privo della data di consegna compare solo fra gli
// avvisi sui documenti emessi nel periodo, mai nel valore delle consegne.
async function headers(db: Db, org: string, input: PurchasePeriod, source: 'delivery' | 'invoice' | 'undated') {
  const day = source === 'delivery' ? 'delivery_date' : 'document_date';
  const page = await readAllPages<Header>((start, end) => {
    let q = db.from('commercial_documents').select('id, subtotal_amount')
      .eq('organization_id', org)
      .eq('document_type', source === 'invoice' ? 'invoice' : 'delivery_note')
      .gte(day, input.from).lte(day, input.to);
    if (source === 'undated') q = q.is('delivery_date', null);
    if (input.supplierId) q = q.eq('supplier_id', input.supplierId);
    return q.order('id').range(start, end);
  });
  if (page.error) throw mapSupabaseError(page.error);
  return page.data;
}

// Una correzione può spostare la data fuori dall'intervallo. Leggere i soli
// riferimenti nella sede e controllare la presenza di XML senza leggerne il contenuto.
async function corrections(db: Db, org: string, basis: PurchasePeriod['basis']) {
  const page = await readAllPages<Link>((start, end) => {
    let q = db.from('commercial_documents').select('id, twin_document_id')
      .eq('organization_id', org).eq('twin_relation', 'correction');
    if (basis !== 'both') q = q.eq('document_type', basis === 'invoice' ? 'invoice' : 'delivery_note');
    return q.order('id').range(start, end);
  });
  if (page.error) throw mapSupabaseError(page.error);
  return page.data;
}

async function electronicIds(db: Db, org: string, ids: Set<string>) {
  const xml = new Set<string>();
  for (const batch of chunked([...ids])) {
    const { data, error } = await db.from('commercial_documents').select('id')
      .eq('organization_id', org).in('id', batch).not('einvoice', 'is', null);
    if (error) throw mapSupabaseError(error);
    for (const row of data ?? []) xml.add(row.id);
  }
  return xml;
}

function total(rows: Header[], excluded: Set<string>): PurchaseTotal {
  const result = { count: 0, missing: 0, cents: 0 };
  const counted = new Set<string>();
  for (const row of rows) {
    if (excluded.has(row.id)) continue;
    if (counted.has(row.id)) throw new BusinessRuleError('L’archivio è cambiato durante la lettura. Ripeti la domanda.');
    counted.add(row.id);
    result.count++;
    if (row.subtotal_amount === null) result.missing++;
    else result.cents += toCents(row.subtotal_amount);
    if (!Number.isSafeInteger(result.cents)) throw new BusinessRuleError('Importo fuori limite. Riduci il periodo.');
  }
  return result;
}

export async function getPurchaseHistory(raw: PurchasePeriod): Promise<PurchaseHistory> {
  const { organizationId: org, role } = await requireSession();
  if (role !== 'owner') throw new ForbiddenError('Il riepilogo degli acquisti è riservato al titolare.');
  const input = purchasePeriod.parse(raw);
  const db = await createClient<Database>();
  const [delivery, undated, invoice, links] = await Promise.all([
    input.basis === 'invoice' ? [] : headers(db, org, input, 'delivery'),
    input.basis === 'invoice' ? [] : headers(db, org, input, 'undated'),
    input.basis === 'delivery' ? [] : headers(db, org, input, 'invoice'),
    corrections(db, org, input.basis),
  ]);

  // Stessa precedenza della vista IVA (137). Una foto successiva non sostituisce un XML.
  const excluded = new Set<string>();
  if (links.length) {
    const visible = new Set([...delivery, ...undated, ...invoice].map(row => row.id));
    const affected = links.flatMap(({ id, twin_document_id: prior }) =>
      prior && (visible.has(id) || visible.has(prior)) ? [{ id, prior }] : []);
    const xml = await electronicIds(db, org, new Set(affected.flatMap(l => [l.id, l.prior])));
    for (const { id, prior } of affected) {
      excluded.add(xml.has(prior) && !xml.has(id) ? id : prior);
    }
    // Due rettifiche dello stesso originale non sono due forniture.
    const replaced = new Set<string>();
    for (const { id, prior } of affected) {
      if (!visible.has(id) || excluded.has(id)) continue;
      if (replaced.has(prior)) throw new BusinessRuleError('Ci sono più correzioni dello stesso documento. Verifica le versioni prima di sommare gli acquisti.');
      replaced.add(prior);
    }
  }

  return {
    ...(input.basis !== 'invoice' && { delivery: {
      ...total(delivery, excluded), undated: undated.filter(x => !excluded.has(x.id)).length,
    } }),
    ...(input.basis !== 'delivery' && { invoice: total(invoice, excluded) }),
  };
}
