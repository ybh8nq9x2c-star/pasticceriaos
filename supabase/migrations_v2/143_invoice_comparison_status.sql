-- Le fatture fotografate con righe estranee o non confrontabili possono
-- risultare verificate dopo la chiusura dell'ultima segnalazione (ante 142).
-- Conserviamo l'ordine del confronto, le differenze risolte e tutte le righe.
-- Nessuna modifica alle fatture archiviate, a un import XML o al magazzino.
begin;
update public.commercial_documents d
   set document_status='received', matched_at=null,
       comparison=jsonb_set(d.comparison,'{limit}','"unmatched_lines"'::jsonb)
 where d.document_type='invoice' and d.document_status='matched'
   and d.reading_detail is not null and d.einvoice is null
   and d.purchase_order_id is not null and d.comparison->>'comparedAt' is not null
   and d.comparison->>'limit' is null
   and exists (select from public.document_line_items l where l.document_id=d.id
                and l.source='document_read' and (l.order_line_item_id is null or l.matched_at is null))
   and exists (select from public.document_anomalies a where a.document_id=d.id
                and a.resolved and a.anomaly_type in ('extra_item','unit_mismatch'))
   and not exists (select from public.document_anomalies a where a.document_id=d.id and not a.resolved);
commit;
