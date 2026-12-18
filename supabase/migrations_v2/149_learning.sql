begin;
create schema learning;
revoke all on schema learning from public, anon, authenticated, service_role;

create table learning.learning_switch (
  singleton boolean primary key default true check(singleton),
  enabled boolean not null default false
);
insert into learning.learning_switch default values;

create table learning.learning_settings (
  organization_id uuid primary key references public.organizations on delete cascade,
  org_kind text not null check(org_kind in ('commercial','test')),
  capture_enabled boolean not null default false,
  authorization_id uuid,
  retention_days integer not null default 90 check(retention_days between 1 and 365),
  dedicated_link uuid unique references public.whatsapp_links on delete set null,
  check(not capture_enabled or authorization_id is not null)
);

create table learning.learning_test_runs (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references learning.learning_settings on delete cascade,
  link_id uuid not null references public.whatsapp_links on delete cascade,
  started_at timestamptz not null default now(),
  deadline timestamptz not null default now()+interval '1 hour',
  ended_at timestamptz,
  software text not null check(software ~ '^[0-9]+[.][0-9]+[.][0-9]+$'),
  kind text not null check(kind in ('regression','benchmark','manual')),
  origin text not null check(origin in ('automation','operator')),
  expires_at timestamptz not null,
  check(deadline > started_at and deadline <= started_at + interval '1 day'),
  check(ended_at between started_at and deadline)
);
create unique index learning_open_run on learning.learning_test_runs(link_id) where ended_at is null;

create table learning.learning_event_stamp (
  event_id uuid primary key references public.whatsapp_events on delete cascade,
  organization_id uuid not null references learning.learning_settings on delete cascade,
  software text check(software ~ '^[0-9]+[.][0-9]+[.][0-9]+$'),
  git_sha text check(git_sha ~ '^[0-9a-f]{7,40}$'),
  deployment_id uuid,
  interpreter_version integer,
  instructions_version integer,
  channel text not null,
  created_at timestamptz not null,
  status text not null,
  origin text not null check(origin in ('unknown','test')),
  run_id uuid references learning.learning_test_runs on delete set null,
  error_class text check(error_class in ('infrastructure','model','business','software','unknown')),
  expires_at timestamptz not null
);
create index learning_expiry on learning.learning_event_stamp(expires_at);
create index learning_org on learning.learning_event_stamp(organization_id,created_at);

create table learning.learning_proposal_history (
  proposal_id uuid not null references public.whatsapp_proposals on delete cascade,
  organization_id uuid not null references learning.learning_settings on delete cascade,
  cause_event_id uuid references learning.learning_event_stamp on delete cascade,
  revision integer not null check(revision>0),
  status text not null check(status in ('open','applying','applied','failed','expired','superseded','cancelled','revoked')),
  changed_at timestamptz not null,
  origin text not null check(origin in ('application','expiry','replacement','unknown')),
  expires_at timestamptz not null,
  primary key(proposal_id,revision,status,changed_at)
);
create index learning_history_expiry on learning.learning_proposal_history(expires_at);

alter table learning.learning_switch enable row level security;
alter table learning.learning_settings enable row level security;
alter table learning.learning_test_runs enable row level security;
alter table learning.learning_event_stamp enable row level security;
alter table learning.learning_proposal_history enable row level security;
revoke all on all tables in schema learning from public,anon,authenticated,service_role;

-- Solo amministrazione. La sessione scade anche se il banco si interrompe.
create function learning.open_run(p_org uuid, p_kind text, p_origin text, p_version text)
returns uuid language plpgsql set search_path='' as $$
declare result uuid;
begin
  update learning.learning_test_runs set ended_at=deadline
    where organization_id=p_org and ended_at is null and deadline<=now();
  insert into learning.learning_test_runs(organization_id,link_id,kind,origin,software,expires_at)
  select p_org,l.id,p_kind,p_origin,p_version,now()+make_interval(days=>s.retention_days)
  from learning.learning_settings s join public.whatsapp_links l on l.id=s.dedicated_link
  where l.organization_id=p_org and s.organization_id=p_org and l.status='active'
    and s.org_kind='test' and s.capture_enabled and (select enabled from learning.learning_switch)
  returning id into result;
  return result;
end $$;

create function learning.purge_expired_learning() returns void language plpgsql set search_path='' as $$
begin
  delete from learning.learning_proposal_history where ctid in
    (select ctid from learning.learning_proposal_history where expires_at<=now() limit 500);
  delete from learning.learning_event_stamp where event_id in
    (select event_id from learning.learning_event_stamp where expires_at<=now() limit 500);
  delete from learning.learning_test_runs where id in
    (select id from learning.learning_test_runs where expires_at<=now() limit 500);
end $$;
revoke all on all functions in schema learning from public,anon,authenticated,service_role;
commit;
