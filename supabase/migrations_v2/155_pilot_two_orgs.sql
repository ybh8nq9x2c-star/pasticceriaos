-- PILOTA-002. Installare a raccolta spenta sulla 154, prima di configurare i due partecipanti.
begin;
set local lock_timeout='3s';
lock table l3.config, l3.permit, l3.ticket in access exclusive mode;
do $$begin
 if exists(select from learning.learning_switch where enabled)
 or exists(select from l3.config) or exists(select from l3.permit)
 or exists(select from l3.interaction) or exists(select from l3.ticket)
 or to_regprocedure('l3.claim_read(uuid)') is null
 then raise exception 'Richiesti 154, pilota vuoto e raccolta precedente spenta'; end if;
end$$;

alter table l3.config drop column singleton,
 add column slot integer primary key check(slot in (1,2)),
 add column org_alias uuid not null unique default gen_random_uuid(),
 add unique(org,slot), add unique(approval),
 add check(ends=starts+interval '720 hours' and isfinite(starts) and keep_hours=168),
 add check(not review_enabled and not manual_export);
alter table l3.permit add unique(org),
 add foreign key(org,slot) references l3.config(org,slot),
 add column telegram_tag bytea not null;

-- Una sola apertura nella transazione di iscrizione. Nessun recupero di permessi revocati.
create function l3.guard_pair() returns trigger language plpgsql set search_path='' as $$
begin
 if tg_op='INSERT' then
  if new.enabled or new.starts<>now() then raise exception 'Avvio solo da ora, inizialmente spento'; end if;
  new.org_alias:=gen_random_uuid();
 elsif (new.org,new.slot,new.starts,new.ends,new.approval,new.org_alias)
    is distinct from (old.org,old.slot,old.starts,old.ends,old.approval,old.org_alias)
    or (new.enabled and (new.texts_from,new.history_from) is distinct from (old.texts_from,old.history_from)) then
  raise exception 'Configurazione bloccata';
 elsif new.enabled and not old.enabled then
  if new.starts<>now() or (select count(*) from l3.config c join l3.permit p using(org,slot)
       where c.starts=now() and p.since=c.starts)<>2
   or exists(select from l3.config c join l3.permit p on p.approval=c.approval)
   or exists(select from learning.learning_switch where enabled)
  then raise exception 'Richieste due autorizzazioni e due consensi distinti'; end if;
 end if;
 return new;
end$$;
create trigger guard_pair before insert or update on l3.config for each row execute function l3.guard_pair();

create function l3.bind_participant() returns trigger language plpgsql set search_path='' as $$
begin
 if tg_op='UPDATE' then
  -- La 154 porta a infinito la decorrenza quando si ferma la singola organizzazione.
  if new.since<>'infinity' or new.texts_from is not null or new.history_from is not null
   or (new.org,new.slot,new.link,new.account,new.approval,new.telegram_tag)
    is distinct from (old.org,old.slot,old.link,old.account,old.approval,old.telegram_tag)
  then raise exception 'Permesso non trasferibile'; end if;
 else
  select sha256(convert_to(c.org_alias::text || ':' || w.wa_user_id,'UTF8')) into strict new.telegram_tag
  from l3.config c join public.whatsapp_links w on w.organization_id=c.org
  join public.org_members m on m.organization_id=c.org and m.user_id=w.user_id
  where c.org=new.org and c.slot=new.slot and not c.enabled and c.starts=now() and new.since=c.starts
   and (new.texts_from,new.history_from) is not distinct from (c.texts_from,c.history_from)
   and w.user_id=new.account and w.id=new.link and w.channel='telegram' and w.status='active'
   and w.wa_user_id ~ '^telegram:[0-9]{1,20}$' for share of w,m;
 end if;
 return new;
end$$;
create trigger bind_participant before insert or update on l3.permit for each row execute function l3.bind_participant();
revoke all on function l3.guard_pair(), l3.bind_participant() from public,anon,authenticated,service_role;

-- Conservare i filtri della 152 e vincolare anche l'identità Telegram al consenso iniziale.
create or replace view l3.eligible as
 select e.id,e.created_at,e.status,e.link_id,w.user_id,e.organization_id,
 greatest(c.starts,p.since) as start_at,c.ends,c.keep_hours,
 (e.created_at>=c.texts_from and e.created_at>=p.texts_from) as texts,
 (e.created_at>=c.history_from and e.created_at>=p.history_from) as history
 from public.whatsapp_events e join public.whatsapp_links w on w.id=e.link_id and w.organization_id=e.organization_id
 join public.org_members m on m.organization_id=w.organization_id and m.user_id=w.user_id
 join l3.permit p on p.link=w.id and p.account=w.user_id and p.org=w.organization_id
 join l3.config c on c.org=p.org
 where p.telegram_tag=sha256(convert_to(c.org_alias::text || ':' || w.wa_user_id,'UTF8'))
 and c.enabled and now()>=c.starts and clock_timestamp()<c.ends and w.status='active' and w.channel='telegram'
 and w.wa_user_id ~ '^telegram:[0-9]{1,20}$'
 and e.wamid ~ '^telegram:[0-9]{1,20}:[0-9]+$' and split_part(e.wamid,':',2)=split_part(w.wa_user_id,':',2)
 and e.created_at>=greatest(c.starts,p.since) and e.created_at<=clock_timestamp()
 and e.created_at>now()-interval '720 hours';

-- La funzione originale rimane privata. Il chiamante non sceglie la pasticceria.
alter function public.pilot_observe(text,uuid,text,integer,jsonb) set schema l3;
revoke all on function l3.pilot_observe(text,uuid,text,integer,jsonb) from public,anon,authenticated,service_role;
create function public.pilot_observe(entity text,target uuid,expected text,ver integer,h jsonb)
returns text language plpgsql security definer set search_path='' set lock_timeout='40ms' as $$
declare o uuid; l uuid; root_id uuid;
begin
 if current_setting('role',true) is distinct from 'service_role'
  or jsonb_typeof(h->'orgs') is distinct from 'array'
  or h->'orgs' is distinct from (select jsonb_agg(org order by org) from l3.config having count(*)=2)
  or exists(select from learning.learning_switch where enabled)
 then return 'denied'; end if;

 if entity in ('whatsapp_events','delivery') then
  select e.organization_id,e.link_id into o,l from l3.eligible e where e.id=target;
  root_id:=target;
 elsif entity='whatsapp_proposals' then
  select q.organization_id,q.link_id,coalesce((q.payload->>'origin_event_id')::uuid,
    (select i.root from l3.interaction i where i.org=q.organization_id and i.link=q.link_id and i.proposal=q.id
      order by i.position limit 1))
   into o,l,root_id from public.whatsapp_proposals q
   join l3.permit p on (p.org,p.link,p.account)=(q.organization_id,q.link_id,q.user_id)
   where q.id=target and q.created_at>=p.since;
  if not exists(select from l3.eligible e where (e.id,e.organization_id,e.link_id)=(root_id,o,l)) then return 'denied'; end if;
 else return 'denied'; end if;

 if o is null or (h->>'org' is not null and h->>'org'<>o::text)
  or (h->>'event' is not null and not exists(select from l3.eligible e
      where e.id=(h->>'event')::uuid and e.organization_id=o and e.link_id=l))
 then return 'denied'; end if;
 return l3.pilot_observe(entity,target,expected,ver,h||jsonb_build_object('org',o));
exception when invalid_text_representation then return 'denied';
end$$;
revoke all on function public.pilot_observe(text,uuid,text,integer,jsonb) from public,anon,authenticated;
grant execute on function public.pilot_observe(text,uuid,text,integer,jsonb) to service_role;
notify pgrst,'reload schema';
commit;
