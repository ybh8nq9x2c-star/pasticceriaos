begin;
drop trigger pos_match_pending_void on public.pos_events;
drop function public.match_pending_void();
drop function public.check_pos_retry(uuid,uuid,jsonb);
alter table public.pos_events drop column conflicting_payload, drop column conflict_at;
commit;
