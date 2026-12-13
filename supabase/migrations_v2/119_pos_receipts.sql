-- La chiave dello scontrino non cambia. Conservare l'ultima variante
-- contestata senza sostituire i dati che hanno generato il movimento.
begin;
alter table public.pos_events add column conflicting_payload jsonb, add column conflict_at timestamptz;
create function public.check_pos_retry(p_org uuid, p_event uuid, p_payload jsonb)
returns text language plpgsql security invoker set search_path = pg_catalog as $$
declare
  e public.pos_events;
begin
  select * into strict e from public.pos_events where organization_id=p_org and id=p_event for update;
  if e.raw_payload is distinct from p_payload then
    if e.status='failed' and e.event_type='sale' and e.sale_id is null and not exists (
      select 1 from public.sales s where s.organization_id=e.organization_id and s.source='pos:'||e.provider
      and s.external_store_id=e.external_store_id and s.external_sale_id=e.external_receipt_id
    ) then
      -- La cassa può completare uno scontrino non ancora contabilizzato.
      update public.pos_events set raw_payload=p_payload, status='received', error_text=null where id=e.id;
      return 'received';
    end if;
    update public.pos_events set conflicting_payload=p_payload,conflict_at=now() where id=e.id;
    return 'conflict';
  end if;
  return e.status;
end $$;
revoke all on function public.check_pos_retry(uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.check_pos_retry(uuid,uuid,jsonb) to service_role;

-- Le notifiche di vendita e annullamento possono arrivare in qualsiasi ordine.
-- Serializza le due conclusioni per scontrino. Mai interpretare i resi o
-- gli eventi storici privi dell'indicazione di annullamento integrale.
create function public.match_pending_void() returns trigger
language plpgsql security invoker set search_path = pg_catalog as $$
declare
  sale uuid;
  reversal uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended(jsonb_build_array(new.organization_id,
    new.provider,new.external_store_id,new.external_receipt_id)::text, 119));
  select s.id, r.id into sale,reversal
    from public.pos_events e
    join public.pos_events r using (organization_id,provider,external_store_id,external_receipt_id)
    join public.sales s on s.id=e.sale_id and s.organization_id=e.organization_id
      and s.source='pos:'||e.provider and s.external_store_id=e.external_store_id
      and s.external_sale_id=e.external_receipt_id
   where e.organization_id=new.organization_id and e.provider=new.provider
     and e.external_store_id=new.external_store_id and e.external_receipt_id=new.external_receipt_id
     and e.event_type='sale' and e.status='processed'
     and r.event_type='reversal' and r.status='failed' and r.sale_id is null
     and r.raw_payload->>'reversal_scope'='full' and r.conflict_at is null
     and r.error_text='Storno: vendita originale non trovata per questo scontrino.';
  if reversal is not null then
    perform public.reverse_sale_system(new.organization_id,sale);
    update public.pos_events set status='reversed',sale_id=sale,error_text=null,processed_at=now()
      where id=reversal and status='failed';
  end if;
  return new;
end $$;
revoke all on function public.match_pending_void() from public,anon,authenticated;
create trigger pos_match_pending_void after update of status on public.pos_events
  for each row when ((new.event_type='sale' and new.status='processed')
    or (new.event_type='reversal' and new.status='failed'))
  execute function public.match_pending_void();
commit;
