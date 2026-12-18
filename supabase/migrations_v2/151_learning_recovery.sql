begin;
-- Ripartenza esplicitamente spenta anche per chi aveva provato la 149.
update learning.learning_switch set enabled=false;
update learning.learning_settings set capture_enabled=false;
alter table learning.learning_switch add column since timestamptz not null default now();
alter table learning.learning_settings add column since timestamptz not null default now();

-- Autorizzazione esplicita per collegamento. Il tipo non prova chi ha scritto.
create table learning.participant (
  organization_id uuid references learning.learning_settings on delete cascade,
  link_id uuid references public.whatsapp_links on delete cascade,
  authorization_id uuid not null,
  usage_kind text not null default 'unknown' check(usage_kind in ('daily','test','unknown')),
  since timestamptz not null default now(),
  primary key(organization_id,link_id)
);
create function learning.reset_window() returns trigger language plpgsql set search_path='' as $$
begin
  new.since:=now();
  return new;
end $$;
create trigger learning_global before insert or update on learning.learning_switch
  for each row execute function learning.reset_window();
create trigger learning_org before insert or update on learning.learning_settings
  for each row execute function learning.reset_window();
create trigger learning_link before insert or update on learning.participant
  for each row execute function learning.reset_window();

alter table learning.learning_event_stamp
  add column participant_link uuid,
  add column provenance text not null default 'unknown'
    check(provenance in ('daily','manual_test','automatic_test','unknown')),
  add column reply_sent boolean,
  add column settled boolean not null default false,
  add column reconciled_at timestamptz,
  add unique(organization_id,event_id),
  add foreign key(organization_id,participant_link) references learning.participant on delete cascade;
alter table learning.learning_proposal_history
  add column participant_link uuid,
  add foreign key(organization_id,participant_link) references learning.participant on delete cascade,
  add foreign key(organization_id,cause_event_id) references learning.learning_event_stamp(organization_id,event_id) on delete cascade;
create index learning_conversation on learning.learning_event_stamp(organization_id,participant_link,created_at,event_id);
create index learning_missing on learning.learning_event_stamp(organization_id,created_at) where not settled;

-- Un tentativo ha una propria versione anche quando lo stesso evento viene ripreso.
create table learning.attempt (
  organization_id uuid not null, event_id uuid not null, attempt_id uuid not null,
  first_seen timestamptz not null default now(),
  phase text not null check(phase in ('start','change','finish','duplicate')),
  elapsed_ms integer check(elapsed_ms>=0),
  git_sha text check(git_sha ~ '^[0-9a-f]{7,40}$'), deployment_id uuid,
  software text check(software ~ '^[0-9]+[.][0-9]+[.][0-9]+$'),
  interpreter_version integer, instructions_version integer,
  action_id text check(action_id ~ '^[a-z]+([.][a-z_]+)+$' and length(action_id)<=80),
  error_class text check(error_class in ('infrastructure','model','business','software','unknown')),
  primary key(event_id,attempt_id),
  foreign key(organization_id,event_id) references learning.learning_event_stamp(organization_id,event_id) on delete cascade
);
-- Giudizio separato dall'esito operativo. Nessuna nota libera.
create table learning.review (
  organization_id uuid not null, event_id uuid not null, reviewer uuid not null,
  reviewed_at timestamptz not null default now(),
  classification text not null default 'unknown' check(classification in
    ('unknown','ai_interpretation','software','infrastructure','user_correction','changed_mind','duplicate_operation','incomplete','correct')),
  validation text not null default 'pending' check(validation in ('pending','validated','rejected')),
  destination text not null default 'excluded' check(destination in ('excluded','study','regression')),
  check(validation='validated' or destination='excluded'),
  primary key(event_id,reviewed_at),
  foreign key(organization_id,event_id) references learning.learning_event_stamp(organization_id,event_id) on delete cascade
);
create table learning.access_log (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references learning.learning_settings on delete cascade,
  actor name not null default session_user, at_time timestamptz not null default now(),
  operation text not null check(operation in ('inspect','reconcile','export_denied')),
  expires_at timestamptz not null
);
alter table learning.participant enable row level security;
alter table learning.attempt enable row level security;
alter table learning.review enable row level security;
alter table learning.access_log enable row level security;

-- Si rileggono solo gli esiti di eventi già ammessi. Nessun recupero di testi o scritture di dominio.
create function learning.reconcile(p_org uuid) returns integer language plpgsql
set search_path='' set lock_timeout='50ms' as $$
declare n integer; days integer;
begin
  select s.retention_days into days from learning.learning_switch g cross join learning.learning_settings s
    where g.enabled and s.capture_enabled and s.org_kind='test' and s.organization_id=p_org for share of s,g;
  if not found then return 0; end if;
  with batch as (
    select t.event_id,e.status,e.reply_sent from learning.learning_event_stamp t
    join public.whatsapp_events e on e.id=t.event_id and e.organization_id=t.organization_id and e.link_id=t.participant_link
    where t.organization_id=p_org and not t.settled and t.expires_at>now() and e.status in ('done','failed')
      and t.created_at<now()-interval '2 minutes'
    order by t.created_at limit 200 for update of t skip locked
  )
  update learning.learning_event_stamp t set status=b.status,reply_sent=b.reply_sent,settled=true,reconciled_at=now()
    from batch b where t.event_id=b.event_id and t.organization_id=p_org;
  get diagnostics n=row_count;
  insert into learning.access_log(organization_id,operation,expires_at)
    values(p_org,'reconcile',now()+make_interval(days=>days));
  return n;
end $$;

create or replace function public.learning_capture(p_org uuid,p_event uuid,p_meta jsonb,p_changes jsonb)
returns void language plpgsql security definer set search_path='' set lock_timeout='50ms' as $$
declare
  cutoff timestamptz; expiry timestamptz; chosen uuid; link uuid;
  phase_name text:=p_meta->>'phase'; attempt_key uuid; usage_name text;
begin
  select greatest(g.since,s.since),now()+make_interval(days=>s.retention_days),s.dedicated_link
    into cutoff,expiry,chosen from learning.learning_switch g cross join learning.learning_settings s
    where g.enabled and s.organization_id=p_org and s.capture_enabled and s.org_kind='test'
    and s.authorization_id is not null for share of g,s;
  if not found or phase_name is null or phase_name not in ('start','change','finish','duplicate') then return; end if;
  attempt_key:=(p_meta->>'attempt')::uuid;
  if attempt_key is null then return; end if;
  if p_event is not null then
    select l.id,x.usage_kind into link,usage_name
    from public.whatsapp_events e join public.whatsapp_links l on l.id=e.link_id
    join learning.participant x on x.organization_id=e.organization_id and x.link_id=l.id
    where e.id=p_event and e.organization_id=p_org and l.organization_id=p_org
      and l.channel='telegram' and l.status='active' and e.created_at>=greatest(cutoff,x.since)
    for share of x;
    if not found then return; end if;

    insert into learning.learning_event_stamp
      (event_id,organization_id,software,git_sha,deployment_id,interpreter_version,instructions_version,
       channel,created_at,status,origin,run_id,error_class,expires_at,participant_link,reply_sent,settled,provenance)
    select e.id,p_org,p_meta->>'software',p_meta->>'git',(p_meta->>'deploy')::uuid,
      (p_meta->>'interpreter')::int,(p_meta->>'instructions')::int,
      'telegram',e.created_at,e.status,case when r.id is null then 'unknown' else 'test' end,r.id,
      coalesce(p_meta->>'error',case when e.status='failed' then 'unknown' end),expiry,link,e.reply_sent,
      phase_name='finish' and e.status in ('done','failed'),
      case when r.origin='automation' then 'automatic_test' when r.origin='operator' then 'manual_test'
        when usage_name='daily' and link is distinct from chosen then 'daily' else 'unknown' end
    from public.whatsapp_events e
    left join learning.learning_test_runs r on r.organization_id=p_org and r.link_id=link
      and link=chosen and usage_name='test' and e.created_at>=r.started_at
      and e.created_at<coalesce(r.ended_at,r.deadline)
    where e.id=p_event and e.organization_id=p_org and e.link_id=link
    on conflict(event_id) do update set
      status=excluded.status,reply_sent=excluded.reply_sent,settled=excluded.settled,
      error_class=excluded.error_class
    where excluded.settled and learning.learning_event_stamp.organization_id=p_org
      and (not learning.learning_event_stamp.settled or learning.learning_event_stamp.status<>'done'
           or (excluded.reply_sent and learning.learning_event_stamp.reply_sent is not true));
    if not exists(select from learning.learning_event_stamp where organization_id=p_org and event_id=p_event
      and participant_link=link and expires_at>now()) then return; end if;
    insert into learning.attempt(organization_id,event_id,attempt_id,phase,elapsed_ms,git_sha,deployment_id,
      software,interpreter_version,instructions_version,action_id,error_class)
    values(p_org,p_event,attempt_key,phase_name,(p_meta->>'elapsed_ms')::int,p_meta->>'git',
      (p_meta->>'deploy')::uuid,p_meta->>'software',(p_meta->>'interpreter')::int,
      (p_meta->>'instructions')::int,p_meta->>'action',p_meta->>'error')
    on conflict(event_id,attempt_id) do update set phase='finish',elapsed_ms=excluded.elapsed_ms,
      action_id=excluded.action_id,error_class=excluded.error_class
      where excluded.phase='finish' and learning.attempt.phase in ('change','start');
  elsif phase_name<>'change' then return;
  end if;

  if phase_name not in ('change','finish') then return; end if;
  insert into learning.learning_proposal_history
    (proposal_id,organization_id,cause_event_id,revision,status,changed_at,origin,expires_at,participant_link)
  select p.id,p_org,p_event,c.revision,c.status,c.changed_at,
    case c.status when 'expired' then 'expiry' when 'superseded' then 'replacement' else 'application' end,expiry,l.id
  from jsonb_to_recordset(p_changes) c(id uuid,revision integer,status text,changed_at timestamptz)
  join public.whatsapp_proposals p on p.id=c.id and p.organization_id=p_org
  join public.whatsapp_links l on l.id=p.link_id and l.organization_id=p_org and l.channel='telegram' and l.status='active'
  join learning.participant x on x.organization_id=p_org and x.link_id=l.id
  where (p_event is null or l.id=link) and c.revision<=p.revision and c.changed_at<=p.updated_at
    and c.changed_at>=greatest(cutoff,x.since)
  on conflict do nothing;

  -- Un turno successivo riassorbe le interruzioni senza dipendere da un timer.
  if phase_name='finish' and exists(
    select from learning.learning_event_stamp t join public.whatsapp_events e
      on e.id=t.event_id and e.organization_id=t.organization_id
    where t.organization_id=p_org and not t.settled and t.expires_at>now() and e.status in ('done','failed')
      and t.created_at<now()-interval '2 minutes'
  ) then
    begin
      perform learning.reconcile(p_org);
    exception when others then
      raise warning 'learning reconciliation failed';
    end;
  end if;
end $$;
revoke all on function public.learning_capture(uuid,uuid,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.learning_capture(uuid,uuid,jsonb,jsonb) to service_role;

-- Canale di controllo riservato. Nessun dato di conversazione in uscita.
create function learning.health(p_org uuid,p_export boolean default false) returns jsonb
language plpgsql set search_path='' as $$
declare result jsonb;
begin
  insert into learning.access_log(organization_id,operation,expires_at)
    select p_org,case when p_export then 'export_denied' else 'inspect' end,
      now()+make_interval(days=>retention_days) from learning.learning_settings where organization_id=p_org;
  if p_export then return '{"allowed":false}'; end if;
  select jsonb_build_object('eligible',count(*),'missing',count(*) filter(where t.event_id is null),
    'unfinished',count(*) filter(where not t.settled),'recovered',count(t.reconciled_at),
    'delivery_unknown',count(*) filter(where t.reply_sent is not true)) into result
  from learning.learning_settings s cross join learning.learning_switch g
  join learning.participant x on x.organization_id=p_org
  join public.whatsapp_links l on l.id=x.link_id and l.organization_id=p_org and l.channel='telegram'
  join public.whatsapp_events e on e.link_id=l.id and e.organization_id=p_org
  left join learning.learning_event_stamp t on t.organization_id=p_org and t.event_id=e.id
  where s.organization_id=p_org and g.enabled and s.capture_enabled and s.org_kind='test'
    and e.created_at>=greatest(s.since,x.since,g.since,now()-make_interval(days=>s.retention_days))
    and e.created_at<now()-interval '2 minutes';
  return result;
end $$;

alter function learning.purge_expired_learning() rename to purge_149;
create function learning.purge_expired_learning() returns void language plpgsql set search_path='' as $$
begin
  perform learning.purge_149();
  delete from learning.access_log where id in
    (select id from learning.access_log where expires_at<=now() limit 500);
end $$;
revoke all on all tables in schema learning from public,anon,authenticated,service_role;
revoke all on all functions in schema learning from public,anon,authenticated,service_role;
notify pgrst,'reload schema';
commit;
