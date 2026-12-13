begin;
drop trigger check_receipt_repeat on public.purchase_receipts;
drop function public.check_receipt_repeat();
drop function public.receipt_repeat_preview(uuid,date,uuid,text,jsonb);
drop function public.complete_distinct_receipt(uuid,text,boolean);
drop function public.receive_distinct_delivery_note(jsonb,text,uuid);
drop index public.receipt_repeat_supplier;
commit;
