import type { Database } from '@/lib/database.generated';
import { createClient } from '@/lib/supabase/server';
import { mapSupabaseError } from '@/lib/errors';
import { readAllPages, chunked, IN_LIST_MAX } from '@/lib/supabase/paging';

export async function lotSources(org:string,ids:string[]|undefined,cutoff?:string) {
  const db=await createClient<Database>();
  const lots=await readAllPages((start,end)=>{
    let q=db.from('ingredient_batches')
      .select('id,ingredient_product_id,unit,is_active,quantity_received,quantity_remaining,receipt_line_id,purchase_order_id,received_at,expiry_date,preparation_runs(unit_cost)')
      .eq('organization_id',org);
    if (ids) q=q.in('ingredient_product_id',ids);
    if (cutoff) q=q.lt('created_at',cutoff);
    else q=q.gt('quantity_remaining',0).eq('is_active',true);
    return q.order('id').range(start,end);
  });
  if (lots.error) throw mapSupabaseError(lots.error);
  const uses:{batchId:string;when:string;quantity:number;unit:string}[]=[];
  if (cutoff) {
    let count=db.from('inventory_lot_counts').select('id').eq('organization_id',org).gte('created_at',cutoff);
    if (ids) count=count.in('ingredient_product_id',ids);
    const check=await count.limit(1);
    if (check.error) throw mapSupabaseError(check.error);
    if (check.data?.length) return null;
    for (const batchIds of chunked(lots.data.map(b=>b.id),IN_LIST_MAX)) {
      const [used,exits]=await Promise.all([
        readAllPages((start,end)=>db.from('production_batch_ingredients')
          .select('ingredient_batch_id,quantity_used,unit,used_at').eq('organization_id',org)
          .in('ingredient_batch_id',batchIds).order('id').range(start,end)),
        readAllPages((start,end)=>db.from('inventory_movement_lots')
          .select('ingredient_batch_id,quantity,unit,created_at').eq('organization_id',org)
          .in('ingredient_batch_id',batchIds).order('id').range(start,end)),
      ]);
      if (used.error) throw mapSupabaseError(used.error);
      if (exits.error) throw mapSupabaseError(exits.error);
      for (const r of used.data) uses.push({batchId:r.ingredient_batch_id,when:r.used_at,quantity:r.quantity_used,unit:r.unit});
      for (const r of exits.data) uses.push({batchId:r.ingredient_batch_id,when:r.created_at,quantity:r.quantity,unit:r.unit});
    }
  }
  const prices=new Map<string,{productId:string;unit:string;value:number}|null>();
  // I prelievi restano necessari per la quadratura. I documenti servono solo
  // per i lotti che avevano ancora un residuo alla data richiesta.
  const later=new Set(uses.filter(r=>cutoff && Date.parse(r.when)>=Date.parse(cutoff)).map(r=>r.batchId));
  const receipts=new Map<string,(typeof lots.data)[number]|null>();
  for (const lot of lots.data) {
    const key=lot.receipt_line_id;
    if (key && (lot.quantity_remaining>0 || later.has(lot.id))) receipts.set(key,receipts.has(key) ? null : lot);
  }
  for (const keys of chunked([...receipts.keys()])) {
    const lines=await readAllPages((start,end)=>db.from('document_line_items')
      .select('id,document_id,receipt_line_id,ingredient_product_id,unit,unit_price,quantity,line_total,commercial_documents!inner(organization_id,document_status,document_type,updated_at)')
      .eq('commercial_documents.organization_id',org).eq('commercial_documents.document_status','matched')
      .eq('commercial_documents.document_type','invoice').in('receipt_line_id',keys).order('id').range(start,end));
    if (lines.error) throw mapSupabaseError(lines.error);
    const corrected=new Set<string>();
    for (const documents of chunked([...new Set(lines.data.map(r=>r.document_id))])) {
      const corrections=await readAllPages((start,end)=>db.from('commercial_documents')
        .select('twin_document_id').eq('organization_id',org).eq('twin_relation','correction')
        .in('twin_document_id',documents).order('id').range(start,end));
      if (corrections.error) throw mapSupabaseError(corrections.error);
      for (const c of corrections.data) if (c.twin_document_id) corrected.add(c.twin_document_id);
    }
    for (const r of lines.data) {
      const key=r.receipt_line_id;
      if (!key) continue;
      // Gli sconti e i formati di confezione possono cambiare il prezzo di riga.
      // Si usa soltanto un prezzo che quadra con l'imponibile documentato.
      const valid=!prices.has(key) && !corrected.has(r.document_id)
        && (!cutoff || Date.parse(r.commercial_documents.updated_at)<Date.parse(cutoff))
        && r.unit_price!=null && r.quantity!=null && r.quantity>0 && r.line_total!=null
        && Math.abs(r.unit_price*r.quantity-r.line_total)<0.005000001;
      prices.set(key,valid && r.ingredient_product_id && r.unit && r.unit_price!=null ?
        {productId:r.ingredient_product_id,unit:r.unit,value:r.unit_price} : null);
    }

    // Una fattura dubbia o rettificata resta senza valore. Solo in assenza
    // della fattura collegata cerchiamo il prezzo registrato al carico.
    const missing=keys.filter(k=>!prices.has(k) && receipts.get(k)?.purchase_order_id);
    if (!missing.length) continue;
    const loads=await readAllPages((start,end)=>db.from('purchase_receipt_lines')
      .select('id,order_line_item_id,product_id,unit,qty_posted,purchase_receipts!purchase_receipt_lines_receipt_id_fkey!inner(organization_id,purchase_order_id,completed_at),order_line_items!purchase_receipt_lines_order_line_item_id_fkey!inner(purchase_order_id,ingredient_product_id,unit,unit_price_snapshot)')
      .eq('purchase_receipts.organization_id',org).eq('purchase_receipts.status','completed')
      .in('id',missing).order('id').range(start,end));
    if (loads.error) throw mapSupabaseError(loads.error);
    const orderLines=loads.data.flatMap(r=>r.order_line_item_id ? [r.order_line_item_id] : []);
    if (!orderLines.length) continue;
    const events=await readAllPages((start,end)=>db.from('ingredient_price_events')
      .select('source_id,ingredient_product_id,unit,unit_price,recorded_at')
      .eq('organization_id',org).eq('source','order_receipt').in('source_id',orderLines)
      .order('id').range(start,end));
    if (events.error) throw mapSupabaseError(events.error);
    const unique=new Map<string,(typeof events.data)[number]|null>();
    for (const event of events.data) {
      if (event.source_id) unique.set(event.source_id,unique.has(event.source_id) ? null : event);
    }
    for (const line of loads.data) {
      const lot=receipts.get(line.id);
      const event=line.order_line_item_id && unique.get(line.order_line_item_id);
      const order=line.order_line_items;
      const receipt=line.purchase_receipts;
      if (!lot || !event || !order || !receipt.completed_at) continue;
      const at=Date.parse(event.recorded_at);
      if (at!==Date.parse(lot.received_at) || at!==Date.parse(receipt.completed_at) || cutoff && at>=Date.parse(cutoff)
        || order.purchase_order_id!==lot.purchase_order_id || receipt.purchase_order_id!==lot.purchase_order_id
        || order.ingredient_product_id!==lot.ingredient_product_id || line.product_id!==lot.ingredient_product_id
        || order.unit!==lot.unit || line.unit!==lot.unit || line.qty_posted!==lot.quantity_received
        || order.unit_price_snapshot!==event.unit_price) continue;
      prices.set(line.id,{productId:event.ingredient_product_id,unit:event.unit,value:event.unit_price});
    }
  }
  return {lots:lots.data,uses,prices};
}
