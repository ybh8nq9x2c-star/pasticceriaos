-- Solo dopo il drenaggio di conferme e riprese, mai come compensazione dei movimenti.
begin;
set local lock_timeout = '4s';
drop trigger reconcile_closed_confirmation on public.whatsapp_proposals;
drop function public.reconcile_closed_confirmation();
drop trigger guard_stock_confirmation on public.command_keys;
drop function public.guard_stock_confirmation();
drop index public.whatsapp_stock_request;
commit;
