begin;
-- Eseguita dopo la scrittura operativa, con una richiesta separata.
create function public.learning_capture(p_org uuid, p_event uuid, p_meta jsonb, p_changes jsonb)
returns void language plpgsql security definer set search_path='' set lock_timeout='50ms' as $$
declare expiry timestamptz;
begin
  if not exists(select 1 from learning.learning_switch where enabled for share) then return; end if;
  select now()+make_interval(days=>retention_days) into expiry
    from learning.learning_settings where organization_id=p_org and capture_enabled for share;
  if not found then return; end if;

  if p_event is not null then
    insert into learning.learning_event_stamp
      (event_id,organization_id,software,git_sha,deployment_id,interpreter_version,instructions_version,
       channel,created_at,status,origin,run_id,error_class,expires_at)
    select e.id,p_org,p_meta->>'software',p_meta->>'git',(p_meta->>'deploy')::uuid,
      (p_meta->>'interpreter')::int,(p_meta->>'instructions')::int,
      l.channel,e.created_at,e.status,case when r.id is null then 'unknown' else 'test' end,r.id,
      coalesce(p_meta->>'error',case when e.status='failed' then 'unknown' end),expiry
    from public.whatsapp_events e
    join public.whatsapp_links l on l.id=e.link_id and l.organization_id=p_org
    left join learning.learning_test_runs r on r.organization_id=p_org and r.link_id=l.id
      and e.created_at>=r.started_at and e.created_at<coalesce(r.ended_at,r.deadline)
    where e.id=p_event and e.organization_id=p_org
    on conflict do nothing;
    if not exists(select 1 from learning.learning_event_stamp where event_id=p_event and organization_id=p_org)
      then return; end if;
  end if;

  insert into learning.learning_proposal_history
    (proposal_id,organization_id,cause_event_id,revision,status,changed_at,origin,expires_at)
  select p.id,p_org,p_event,c.revision,c.status,c.changed_at,
    case c.status when 'expired' then 'expiry' when 'superseded' then 'replacement' else 'application' end,expiry
  from jsonb_to_recordset(p_changes) c(id uuid,revision integer,status text,changed_at timestamptz)
  join public.whatsapp_proposals p on p.id=c.id and p.organization_id=p_org
  where c.revision<=p.revision and c.changed_at<=p.updated_at
  on conflict do nothing;
end $$;
revoke all on function public.learning_capture(uuid,uuid,jsonb,jsonb) from public, anon, authenticated;
grant execute on function public.learning_capture(uuid,uuid,jsonb,jsonb) to service_role;
notify pgrst,'reload schema';
commit;
