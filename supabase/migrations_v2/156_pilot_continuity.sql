-- LEARNING-005 · solo su 155 ferma. Il job viene sostituito nella stessa
-- transazione sulle installazioni con pg_cron e le due iscrizioni esistenti.
begin;
set local lock_timeout='3s';
lock table l3.config,l3.permit,l3.interaction in share row exclusive mode;
do $$
begin
 if to_regprocedure('l3.bind_participant()') is null
 or (select enabled from learning.learning_switch where singleton) is distinct from false
 or exists(select from l3.config where enabled or texts_from is not null or history_from is not null)
 or exists(select from l3.permit where isfinite(since) or texts_from is not null or history_from is not null)
 or exists(select from l3.ticket)
 or (select count(*) from l3.config) not in (0,2)
 then raise exception 'Richiesto PILOTA-002 fermo, senza titoli di lettura'; end if;
end$$;

-- Il permesso 155 rimane il riferimento storico. La cancellazione esplicita
-- del permesso elimina tutte le sue generazioni e tutte e sole le sue copie.
create table l3.generation(
 org uuid not null, anchor uuid not null,
 foreign key(org,anchor) references l3.permit(org,link) on delete cascade,
 previous uuid not null unique, consent uuid primary key, authority uuid not null unique,
 membership uuid not null, tag bytea not null, proof uuid unique,
 texts boolean not null, history boolean not null,
 issued timestamptz not null default clock_timestamp(), issued_xid xid8 not null default pg_current_xact_id(),
 starts timestamptz, stopped timestamptz, reason text,
 check(starts is null or starts>=issued),check((stopped is null)=(reason is null)),
 check(consent<>authority and previous<>consent)
);
create unique index generation_one on l3.generation(org) where stopped is null;
alter table l3.generation enable row level security;
alter table l3.interaction add column technical_link uuid, add column generation uuid;
create table l3.pulse(singleton boolean primary key default true check(singleton),checked timestamptz);
alter table l3.pulse enable row level security;
insert into l3.pulse default values;
revoke all on l3.generation,l3.pulse from public,anon,authenticated,service_role;

create function l3.halt(o uuid, cause text) returns void language plpgsql set search_path='' as $$
begin
 update l3.generation set stopped=clock_timestamp(),reason=cause where org=o and stopped is null;
 delete from l3.sessions where org=o;
 delete from l3.ticket where org=o;
end$$;
-- Anche il vecchio comando di emergenza (false su una riga già spenta)
-- deve fermare il successore. Nessun aggiornamento dei trigger 154/155.
create function l3.bridge_stop() returns trigger language plpgsql set search_path='' as $$
begin
 perform l3.halt(old.org,'manual');
 return new;
end$$;
create trigger continuity_stop after update of enabled on l3.config
 for each row when (not new.enabled) execute function l3.bridge_stop();

create view l3.binding as
 select p.org,p.link as anchor,p.account,p.approval,m.id as membership,w.id as technical,
 w.verified_at,sha256(convert_to(c.org_alias::text||':'||w.wa_user_id,'UTF8')) as tag
 from l3.permit p join l3.config c using(org,slot)
 join public.org_members m on (m.organization_id,m.user_id)=(p.org,p.account)
 join public.whatsapp_links w on (w.organization_id,w.user_id)=(p.org,p.account)
 where w.channel='telegram' and w.status='active' and w.revoked_at is null
 and isfinite(w.verified_at) and w.verified_at<=clock_timestamp()
 and w.wa_user_id ~ '^telegram:[1-9][0-9]{0,19}$'
 and not exists(select from public.whatsapp_links z where z.id<>w.id and z.channel='telegram'
   and z.status='active' and (z.user_id=w.user_id or z.wa_user_id=w.wa_user_id));

create view l3.safety as
 select coalesce((select not enabled from learning.learning_switch where singleton),false)
 and coalesce((select last_sweep between clock_timestamp()-interval '30 min' and clock_timestamp()
   from l3.maintenance where singleton),false) as clean,
 coalesce((select checked between clock_timestamp()-interval '20 min' and clock_timestamp()
   from l3.pulse where singleton),false) as watched;

-- Amministrazione privata. I due nuovi riferimenti identificano la decisione di
-- ripristino per sede e persona. Mai dedurre la volontà dalla presenza del link.
create function l3.restore_one(o uuid, u uuid, original_org uuid, original_person uuid,
 prior uuid, technical uuid, new_org uuid, new_person uuid, allow_metadata boolean,
 allow_texts boolean, allow_history boolean, identity_proof uuid default null)
returns void language plpgsql set search_path='' as $$
declare b record; refs uuid[]; last_consent uuid;
begin
 if current_setting('transaction_isolation')<>'read committed' then raise exception 'Usare READ COMMITTED'; end if;
 lock table l3.generation in share row exclusive mode;
 refs:=array_remove(array[new_org,new_person,identity_proof],null);
 if allow_metadata is distinct from true or allow_texts is null or allow_history is null
 or new_org is null or new_person is null or cardinality(refs)<>(select count(distinct x) from unnest(refs) x)
 or exists(select from l3.config where approval=any(refs))
 or exists(select from l3.permit where approval=any(refs))
 or exists(select from l3.generation where authority=any(refs) or consent=any(refs) or proof=any(refs))
 or not exists(select from l3.safety where clean and watched)
 or exists(select from l3.generation where org=o and stopped is null)
 then raise exception 'Scelte, riferimenti, arresto o manutenzione da verificare'; end if;
 select x.*,p.telegram_tag,w.wa_user_id into strict b from l3.binding x
 join l3.config c using(org) join l3.permit p using(org)
 join public.whatsapp_links w on w.id=x.technical
 join public.org_members m on m.id=x.membership
 where x.org=o and x.account=u and x.technical=restore_one.technical
 and c.approval=original_org and p.approval=original_person and not c.enabled and p.since='infinity'
 and c.starts<=clock_timestamp() and clock_timestamp()<c.ends
 for share of c,p,w,m nowait;
 select g.consent into last_consent from l3.generation g where g.org=o
   and not exists(select from l3.generation n where n.previous=g.consent);
 if prior is distinct from coalesce(last_consent,original_person)
 or (b.tag<>b.telegram_tag and identity_proof is null)
 or exists(select from l3.config c join l3.permit p using(org)
   where c.org<>o and (p.telegram_tag=sha256(convert_to(c.org_alias::text||':'||b.wa_user_id,'UTF8'))
    or exists(select from l3.generation g where g.org=c.org
      and g.tag=sha256(convert_to(c.org_alias::text||':'||b.wa_user_id,'UTF8')))))
 then raise exception 'Generazione o identità Telegram non ammissibile'; end if;
 insert into l3.generation(org,anchor,previous,consent,authority,membership,tag,proof,texts,history)
 values(o,b.anchor,prior,new_person,new_org,b.membership,b.tag,identity_proof,allow_texts,allow_history);
end$$;

create view l3.incident as
 select c.org,case
 when clock_timestamp()>=c.ends then 'expired'
 when not s.clean or not s.watched then 'maintenance'
 when clock_timestamp()<c.starts or c.enabled or not exists(select from l3.permit p
    join public.org_members m on (m.organization_id,m.user_id)=(p.org,p.account)
    where p.org=c.org and p.slot=c.slot and m.id=g.membership and p.since='infinity')
 then 'identity'
 when exists(select from l3.content d where d.org=c.org and d.deadline<=greatest(h.last_sweep,now()-interval '10 minutes'))
   or exists(select from l3.interaction i where i.org=c.org and i.expires<=greatest(h.last_sweep,now()-interval '10 minutes'))
 then 'overdue' end as cause
 from l3.config c join l3.generation g using(org) cross join l3.safety s cross join l3.maintenance h
 where g.stopped is null;

create view l3.current_route as
 select x.org,x.anchor,x.account,x.technical,x.membership,g.consent,
 greatest(g.starts,x.verified_at,c.starts) as from_at,c.ends,c.keep_hours,g.texts,g.history
 from l3.binding x join l3.generation g on (g.org,g.anchor,g.membership,g.tag)=(x.org,x.anchor,x.membership,x.tag)
 join l3.config c on c.org=x.org join l3.permit p on p.org=x.org cross join l3.safety s
 where g.stopped is null and g.starts<=clock_timestamp() and not c.enabled and p.since='infinity'
 and clock_timestamp()>=c.starts and clock_timestamp()<c.ends and s.clean and s.watched
 and not exists(select from l3.incident i where i.org=x.org and i.cause is not null);

create or replace view l3.eligible as
 select e.id,e.created_at,e.status,e.link_id,r.account as user_id,e.organization_id,
 r.from_at as start_at,r.ends,r.keep_hours,r.texts,r.history
 from public.whatsapp_events e join l3.current_route r on (r.org,r.technical)=(e.organization_id,e.link_id)
 join public.whatsapp_links w on w.id=e.link_id
 where e.wamid ~ '^telegram:[1-9][0-9]{0,19}:[0-9]+$'
 and split_part(e.wamid,':',2)=split_part(w.wa_user_id,':',2)
 and e.created_at>=r.from_at and e.created_at<=clock_timestamp()
 and e.created_at>clock_timestamp()-interval '720 hours';
revoke all on l3.binding,l3.safety,l3.current_route from public,anon,authenticated,service_role;
create or replace function l3.pilot_observe(entity text,target uuid,expected text,ver integer,h jsonb)
returns text language plpgsql security definer set search_path='' set lock_timeout='40ms' as $$
declare tech uuid; new record; grant_id uuid; o uuid; l uuid; r uuid; ev uuid; uid uuid; pid uuid; revision_no integer; typ text;
 st text; k0 text; src text; meta jsonb; snap jsonb; policy record; doc uuid; obj jsonb; due timestamptz;
begin
 if current_setting('role',true) is distinct from 'service_role' or h is null then return 'denied';end if;
 if entity='delivery' then
  perform 1 from l3.eligible e join l3.permit p on p.org=e.organization_id and p.account=e.user_id join l3.config c on c.org=p.org where e.id=target and e.organization_id=(h->>'org')::uuid and status='done' for share of p,c nowait;
  if not found or not exists(select from public.whatsapp_events where id=target and reply_sent) then return 'denied';end if;
  update l3.interaction set observed=observed||'{"sent":true}'::jsonb where root=target and kind='turn' and status='done' and org=(h->>'org')::uuid;
  if not found then return 'missing';end if;
  return 'saved';
 end if;
 if entity='whatsapp_events' then select * into new from public.whatsapp_events where id=target;
 elsif entity='whatsapp_proposals' then select * into new from public.whatsapp_proposals where id=target;
 else return 'invalid';end if;
 if not found then return 'missing';end if;
  if new.status is distinct from expected or (entity='whatsapp_proposals' and (to_jsonb(new)->>'revision')::int is distinct from ver) then perform l3.fault('stale');return 'stale';end if;

 o:=(h->>'org')::uuid;
 src:='telegram';
 ev:=(h->>'event')::uuid;
 if entity='whatsapp_events' then
  if new.organization_id is distinct from o or new.status='received' then return 'denied'; end if;
  typ:='turn'; l:=new.link_id; r:=new.id; ev:=r; st:=new.status; k0:='t/'||r;
  if st='failed' then k0:=k0||'/failed'; end if;
 elsif entity='whatsapp_proposals' then
  if new.organization_id is distinct from o or new.link_id is null then return 'denied'; end if;
  typ:='state'; l:=new.link_id; r:=(new.payload->>'origin_event_id')::uuid; pid:=new.id; revision_no:=new.revision;
  if r is null then
    select root into r from l3.interaction where org=o and proposal=pid and coalesce(technical_link,link)=l order by position limit 1;
  end if;
  st:=new.status; k0:=concat('p/',pid,'/',revision_no,'/',st);
  if st='expired' then src:='system'; ev:=null; end if;

 else return 'denied';end if;
 select e.* into policy from l3.eligible e join l3.permit p on p.org=e.organization_id and p.account=e.user_id join l3.config c on c.org=p.org where e.id=r and e.organization_id=o and e.link_id=l for share of p,c nowait;
 if not found then return 'denied'; end if;
 if ev is not null and not exists(select from l3.eligible where id=ev and link_id=l and organization_id=o) then return 'denied';end if;
 if typ='state' and ((to_jsonb(new)->>'user_id')::uuid is distinct from policy.user_id or new.created_at<policy.start_at) then return 'denied';end if;
 if typ='state' and src<>'system' and ev is null then return 'denied';end if;
 if typ='state' and exists(select from public.whatsapp_events where id=r and transcript->>'source'='reused') then return 'denied';end if;
 tech:=l;
 select t.anchor,t.consent into strict l,grant_id from l3.current_route t
 where t.org=o and t.account=policy.user_id and t.technical=tech;
 if src='telegram' then uid:=policy.user_id;end if;
 due:=policy.created_at+make_interval(hours=>policy.keep_hours);
 if typ='turn' then
  meta:=jsonb_build_object('media',new.kind,'intent',l3.label(coalesce(h->>'action',new.transcript#>>'{topic,actionId}')),
   'model',l3.label(coalesce(new.transcript#>>'{reader,model}',new.transcript#>>'{understand,calls,0,model}')),
   'validation',l3.label(new.transcript#>>'{understand,calls,0,outcome}'),'error',l3.label(h->>'error'),'attempt',(h->>'attempt')::uuid);
  if new.kind='text' and new.transcript->>'text' ~* '^[[:space:]]*collega[[:space:]]+[0-9]' then return 'denied'; end if;
  if new.transcript->>'source'='reused' then perform l3.fault('reused_excluded');
  elsif policy.texts and h->>'texts'='true' and new.kind in ('text','image','document','audio','button') then

   snap:=jsonb_build_object('request',l3.project(to_jsonb(new.transcript->>'text')),
    'response',(select jsonb_agg(l3.project(to_jsonb(regexp_replace(coalesce(v->>'text',v->>'body'),'https?://[^[:space:]]+','[link]','gi')))) from jsonb_array_elements(new.reply) v));
  end if;
 elsif typ='state' then
  if st='applied' then
   select id into doc from public.commercial_documents where organization_id=o and id=coalesce(new.payload#>>'{draft,payload,documentId}',new.receipt#>>'{next,payload,documentId}')::uuid;
  end if;
  meta:=jsonb_build_object('intent',l3.label(new.action_id),'receipt',new.receipt is not null,'document',doc);
  if st='open' and policy.history and h->>'history'='true' then
   obj:=jsonb_build_object('draft',new.payload->'draft','origin_event_id',r,'interpretationVersion',new.payload->'interpretationVersion');
   if new.pending is not null then obj:=obj||jsonb_build_object('frame',new.pending); end if;
   snap:=l3.project(obj);
  end if;

 end if;
 if typ='turn' then
  meta:=meta||jsonb_build_object('calls',
    (select jsonb_agg(jsonb_build_object('model',l3.label(a->>'model'),'outcome',l3.label(a->>'outcome')) order by n)
     from jsonb_array_elements(case when jsonb_typeof(new.transcript#>'{understand,calls}')='array' then new.transcript#>'{understand,calls}' else '[]'::jsonb end) with ordinality x(a,n) where n<=8),
   'created',new.created_at,'sent',new.reply_sent,
   'decision',l3.label(new.transcript#>>'{understand,decision}'),
   'route',case when h->>'path' in ('recipes','routing','button','understand','media','rephrase') then h->>'path' when new.transcript->>'source'='pdf' then 'pdf_text'
     when new.transcript#>>'{understand,decision}' is not null then 'understand'
     when new.transcript->'topic' is not null then 'topic' else 'unknown' end,
   'call',case when new.transcript#>>'{understand,calls,0,model}' is not null or exists(select from public.whatsapp_ai_calls a where a.event_id=r and a.organization_id=o) then 'recorded' when h->>'attempted'='true' then 'attempted_no_record'
    when h->>'path' in ('button','recipes','routing') and new.kind='text' and new.transcript->'rephrase' is null then 'no_instrumented_call' else 'unknown' end);
  if snap is not null then
   snap:=snap||jsonb_build_object('interpretation',l3.project(new.transcript#>'{understand,reply}'));
   if (new.kind<>'button' and snap->>'request' is null) or snap->>'response' is null or snap->'response' @> '[null]'::jsonb then perform l3.fault('missing_or_filtered'); end if;
  end if;
 end if;
 meta:=meta||jsonb_build_object('origin',coalesce((
  select case when count(*)=1 then min(d.origin) end from l3.sessions d
   join public.whatsapp_events v on v.id=ev and v.link_id=tech and v.organization_id=d.org
   where d.link=l and d.org=o and v.created_at>=d.starts and v.created_at<d.ends),'unknown'));
 if snap is not null and due<=clock_timestamp() then snap:=null;perform l3.fault('expired');end if;
 if octet_length(snap::text)>65536 then snap:=null;perform l3.fault('oversize');end if;
 if clock_timestamp()>=policy.ends then return 'denied'; end if;
 insert into l3.interaction(org,link,k,kind,event,root,proposal,rev,status,source,actor,at_time,release,observed,expires,technical_link,generation)
 values(o,l,k0,typ,ev,r,pid,revision_no,st,src,uid,clock_timestamp(),
 jsonb_build_object('git',l3.label(h->>'git'),'software',l3.label(h->>'software'),'deployment',(h->>'deployment')::uuid),
 meta,policy.created_at+interval '720 hours',tech,grant_id) on conflict do nothing;
 if not found then return 'repeat'; end if;
 if snap is not null then insert into l3.content values(o,l,k0,snap,due);end if;
 return 'saved';


end $$;

-- Un aggiornamento Telegram nuovo richiede la prova temporale del webhook.
-- Per ricevute e scadenze di sistema serve una radice già ammessa qui.
create or replace function public.pilot_observe(entity text,target uuid,expected text,ver integer,h jsonb)
returns text language plpgsql security definer set search_path='' set lock_timeout='40ms' as $$
declare o uuid; l uuid; root_id uuid; ev uuid; epoch uuid; boundary timestamptz;
begin
 if current_setting('role',true) is distinct from 'service_role'
 or current_setting('transaction_isolation')<>'read committed'
 or jsonb_typeof(h->'orgs') is distinct from 'array'
 or h->'orgs' is distinct from (select jsonb_agg(org order by org) from l3.config having count(*)=2)
 then return 'denied'; end if;
 if entity in ('whatsapp_events','delivery') then
   select e.organization_id,e.link_id,e.id into o,l,root_id from l3.eligible e where e.id=target;
 elsif entity='whatsapp_proposals' then
   select q.organization_id,q.link_id,coalesce((q.payload->>'origin_event_id')::uuid,
     (select i.root from l3.interaction i where i.org=q.organization_id and i.technical_link=q.link_id and i.proposal=q.id
      order by i.position limit 1))
   into o,l,root_id from public.whatsapp_proposals q join l3.current_route r
    on (r.org,r.technical,r.account)=(q.organization_id,q.link_id,q.user_id)
   where q.id=target and q.created_at>=r.from_at and q.status=expected and q.revision=ver
   for share of q nowait;
 else return 'denied'; end if;
 if o is null or (h->>'org' is not null and h->>'org'<>o::text) then return 'denied'; end if;
 -- La 088 e la 095 rendono univoci mittente e utente attivi. NOWAIT evita
 -- che Learning metta in coda il bot durante cambio chat o revoca.
 select r.consent,r.from_at into epoch,boundary
 from l3.current_route r join l3.config c using(org) join l3.permit p using(org)
 join l3.generation g on g.consent=r.consent
 join public.org_members m on m.id=r.membership
 join public.whatsapp_links w on w.id=r.technical
 cross join learning.learning_switch sw
 where r.org=o and r.technical=l and g.stopped is null and sw.singleton and not sw.enabled
 and w.status='active' and w.revoked_at is null and w.organization_id=o and w.user_id=r.account
 and (m.organization_id,m.user_id)=(o,r.account)
 for share of c,p,g,w,m,sw nowait;
 if not found or not exists(select from l3.current_route r where (r.org,r.technical,r.consent,r.from_at)=(o,l,epoch,boundary))
 or not exists(select from l3.eligible e where (e.id,e.organization_id,e.link_id)=(root_id,o,l))
 then return 'denied'; end if;

 ev:=(h->>'event')::uuid;
 perform 1 from public.whatsapp_events w where w.id in (root_id,ev)
    and (w.organization_id,w.link_id)=(o,l) for share of w nowait;
 if not found then return 'denied'; end if;
 if entity='delivery' then
   if (ev is not null and ev<>target) or not exists(select from l3.interaction i
    where i.org=o and i.generation=epoch and i.technical_link=l and i.root=target and i.kind='turn' and i.status='done')
   then return 'denied'; end if;
 elsif entity='whatsapp_proposals' and expected='expired' then
   if not exists(select from l3.interaction i where i.org=o and i.generation=epoch and i.technical_link=l
     and i.root=root_id and i.proposal=target) then return 'denied'; end if;
 else
   if ev is null or (entity='whatsapp_events' and ev<>target)
   or (h->>'org') is distinct from o::text or jsonb_typeof(h->'telegramDate') is distinct from 'number'
   or h->>'telegramDate' !~ '^[1-9][0-9]{0,9}$' or h->>'updateId' is null
   or not exists(select from l3.eligible e join public.whatsapp_events w on w.id=e.id
     where (e.id,e.organization_id,e.link_id)=(ev,o,l)
     and split_part(w.wamid,':',3)=h->>'updateId'
     and to_timestamp((h->>'telegramDate')::bigint) between boundary and e.created_at)
   or (root_id<>ev and not exists(select from l3.interaction i
     where i.org=o and i.generation=epoch and i.technical_link=l and i.root=root_id and i.event=root_id))
   then return 'denied'; end if;
 end if;
 return l3.pilot_observe(entity,target,expected,ver,h||jsonb_build_object('org',o));
exception when invalid_text_representation or lock_not_available or serialization_failure then return 'denied';
end$$;
revoke all on function public.pilot_observe(text,uuid,text,integer,jsonb) from public,anon,authenticated;
grant execute on function public.pilot_observe(text,uuid,text,integer,jsonb) to service_role;

create or replace view l3.health as
 select exists(select from l3.current_route) as db_on,
 (select count(*) from l3.permit) as permits,
 (select count(*) from l3.eligible where status<>'received') as closed,
 (select count(distinct event) from l3.interaction where kind='turn') as recorded,
 (select count(distinct link) from l3.interaction where kind='turn' and expires>now()) as chats,
 (select count(*) from l3.interaction where kind='turn' and observed->>'error' is not null) as turn_errors,
 (select count(*) from l3.interaction where kind='state' and status='open' and expires>now()) as revisions,
 (select count(*) from l3.interaction where kind='turn' and expires>now()) as turns,
 (select coalesce(last_sweep>=now()-interval '30 minutes',false) from l3.maintenance) as sweep_recent,
 (select count(*) from l3.eligible e where e.status<>'received' and not exists
 (select from l3.interaction i where i.event=e.id and i.kind='turn' and i.status=e.status)) as missing,
 (select count(*) from l3.eligible e join public.whatsapp_proposals p on p.organization_id=e.organization_id and p.link_id=e.link_id and p.payload->>'origin_event_id'=e.id::text
 where not exists(select from l3.interaction i where i.proposal=p.id and i.rev=p.revision and i.status=p.status)) as stale_proposals,
 (select count(*) from l3.interaction i join public.whatsapp_events e on e.id=i.event
 where i.kind='turn' and i.status='done' and e.reply_sent and i.observed->>'sent' is distinct from 'true') as missing_ack,
 (select count(*) from l3.gaps) as revision_gaps,
 (select max(at_time) from l3.interaction) as latest,
 (select count(*) from l3.content where deadline<=now()) as overdue,
 (select count(*) from l3.interaction where expires<=now()) as overdue_meta,
 (select count(*) from l3.content where snapshot ? 'request') as texts,
 (select count(*) from l3.content where snapshot ? 'draft') as drafts,
 (select coalesce(sum(n),0) from l3.fault) as notices,last_sweep from l3.maintenance;

create function l3.check_continuity() returns void language plpgsql set search_path='' as $$
declare issue record; h l3.health;
begin
 for issue in select * from l3.incident where cause is not null loop
   perform l3.halt(issue.org,issue.cause);
   raise warning 'LEARNING-005 arresto %',issue.cause;
 end loop;
 update l3.pulse set checked=clock_timestamp() where singleton;
 -- Finestra aperta dal monitor successivo al commit. Il timestamp di
 -- preparazione non autorizza messaggi rimasti in coda durante lo stop.
 update l3.generation g set starts=clock_timestamp()
 where starts is null and stopped is null and issued_xid<>pg_current_xact_id()
 and exists(select from l3.binding x where (x.org,x.membership,x.tag)=(g.org,g.membership,g.tag))
 and exists(select from l3.incident i where i.org=g.org and i.cause is null);
 if exists(select from l3.generation g where stopped is null and not exists
    (select from l3.current_route r where r.consent=g.consent)) then
   raise warning 'LEARNING-005 verificare i canali sospesi';
 end if;
 select * into strict h from l3.health;
 if h.missing+h.missing_ack+h.stale_proposals+h.revision_gaps>0 then
   raise warning 'LEARNING-005 verificare gli scarti aggregati';
 end if;
end$$;

create view l3.continuity_health as
 select c.slot,c.ends,case
  when p.approval is null then 'consenso revocato'
  when clock_timestamp()>=c.ends then 'pilota scaduto'
  when not s.clean or not s.watched or i.cause in ('maintenance','overdue') then 'errore tecnico'
  when g.consent is null or i.cause is not null then 'arresto di sicurezza'
  when r.technical is not null then 'raccolta attiva'
  when not exists(select from public.whatsapp_links w where w.user_id=p.account
      and w.channel='telegram' and w.status='active') then 'canale temporaneamente scollegato'
  when g.starts is null and exists(select from l3.binding b where b.org=c.org and b.tag=g.tag)
    then 'in attesa del monitor'
  else 'identità da verificare' end as state,
 g.starts as resumed,
 (select count(*) from l3.interaction j where j.org=c.org and j.kind='turn' and j.expires>now()) as turns,
 (select max(j.at_time) from l3.interaction j where j.org=c.org and j.kind='turn' and j.expires>now()) as latest,
 (select min(d.deadline) from l3.content d where d.org=c.org and d.deadline>now()) as first_deadline
 from l3.config c left join l3.permit p using(org,slot)
 left join l3.generation g on g.org=c.org and g.stopped is null
 left join l3.current_route r on r.org=c.org left join l3.incident i on i.org=c.org
 cross join l3.safety s;
revoke all on l3.continuity_health,l3.incident from public,anon,authenticated,service_role;
revoke all on function l3.halt(uuid,text),l3.bridge_stop(),l3.check_continuity(),
 l3.restore_one(uuid,uuid,uuid,uuid,uuid,uuid,uuid,uuid,boolean,boolean,boolean,uuid)
 from public,anon,authenticated,service_role;

-- Le installazioni senza pilota non hanno job. Su PILOTA-002 una difformità
-- annulla l'intera migrazione, inclusa la sostituzione del monitor.
do $$
declare j bigint;
begin
 if exists(select from l3.config) then
  select jobid into strict j from cron.job where jobname='bakery-p002-check'
   and schedule='4,14,24,34,44,54 * * * *' and active and username=current_user and database=current_database()
   and encode(sha256(convert_to(command,'UTF8')),'hex')='7042330f0dfa566c94d08c07171a03cf8af2e9a24f0fd855d445ec575c166da5';
  if not exists(select from cron.job where jobname='bakery-p002-clean' and schedule='*/10 * * * *'
    and active and username=current_user and database=current_database() and command='select l3.sweep()')
   or (select count(*) from cron.job where jobname in ('bakery-p002-check','bakery-p002-clean'))<>2
   or exists(select from cron.job_run_details where jobid=j and status in ('starting','running','connecting','sending'))
  then raise exception 'Pianificazioni difformi o controllo in corso'; end if;
  perform cron.alter_job(j,command:='select l3.check_continuity()');
  if not exists(select from cron.job where jobid=j and command='select l3.check_continuity()')
    then raise exception 'Monitor non aggiornato'; end if;
 end if;
end$$;
notify pgrst,'reload schema';
commit;
