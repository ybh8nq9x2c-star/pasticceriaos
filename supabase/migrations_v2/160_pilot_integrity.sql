-- LEARNING-006 con INTELLIGENCE-002. Stessa firma e privilegi della 156.
-- La prima RPC riceve solo metadati. La seconda si limita alla nuova copia autorizzata.
begin;
set local lock_timeout='3s';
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

   snap:=jsonb_build_object('request',case
     when new.kind='text' and (h->>'capture' in ('excluded','filtered','unavailable')
         or jsonb_typeof(new.transcript->'text') is distinct from 'string'
         or (new.transcript->>'text') !~ '[^[:space:]]'
         or new.transcript->>'text' ~* 'collega[[:space:]]+[0-9]') then null
     else l3.project(to_jsonb(new.transcript->>'text')) end,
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
   if (new.kind not in ('text','button') and snap->>'request' is null) or snap->>'response' is null or snap->'response' @> '[null]'::jsonb then perform l3.fault('missing_or_filtered'); end if;
  end if;
 end if;
 meta:=meta||jsonb_build_object('origin',coalesce((
  select case when count(*)=1 then min(d.origin) end from l3.sessions d
   join public.whatsapp_events v on v.id=ev and v.link_id=tech and v.organization_id=d.org
   where d.link=l and d.org=o and v.created_at>=d.starts and v.created_at<d.ends),'unknown'));
 if snap is not null and due<=clock_timestamp() then snap:=null;perform l3.fault('expired');end if;
 if octet_length(snap::text)>65536 then snap:=null;perform l3.fault('oversize');end if;
 if typ='turn' and new.kind='text' then
   meta:=meta||jsonb_build_object('capture',case
     when not policy.texts or h->'texts' is distinct from 'true'::jsonb or h->>'capture'='excluded'
       or new.transcript->>'source'='reused' then 'excluded'
     when h->>'capture'='filtered' then 'filtered'
     when jsonb_typeof(snap->'request')='string' and (snap->>'request') ~ '[^[:space:]]' then 'acquired'
     when h->>'capture'='unavailable' then 'unavailable'
     when snap is null then 'technical'
     when new.transcript ? 'text' then 'filtered'
     when h->'hasInput'='true'::jsonb then 'pending'
     else 'unavailable' end,
     'retried',coalesce(h->'resume'='true'::jsonb,false));
 end if;
 if clock_timestamp()>=policy.ends then return 'denied'; end if;
 insert into l3.interaction(org,link,k,kind,event,root,proposal,rev,status,source,actor,at_time,release,observed,expires,technical_link,generation)
 values(o,l,k0,typ,ev,r,pid,revision_no,st,src,uid,clock_timestamp(),
 jsonb_build_object('git',l3.label(h->>'git'),'software',l3.label(h->>'software'),'deployment',(h->>'deployment')::uuid),
 meta,policy.created_at+interval '720 hours',tech,grant_id) on conflict do nothing;
 if not found then return 'repeat'; end if;
 if snap is not null then insert into l3.content values(o,l,k0,snap,due);end if;
 return 'saved';


end $$;

create or replace function public.pilot_observe(entity text,target uuid,expected text,ver integer,h jsonb)
returns text language plpgsql security definer set search_path='' set lock_timeout='40ms' as $$
declare o uuid; l uuid; root_id uuid; ev uuid; epoch uuid; boundary timestamptz; may_fill boolean:=false;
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
 -- Una consultazione 002 può conservare il solo piano, senza un testo operativo.
 -- Qualsiasi altra proiezione, anche vuota, parziale o filtrata, resta esclusa.
 if entity='whatsapp_events' and h->'hasInput'='true'::jsonb and h->'texts'='true'::jsonb
    and h->>'attempt' is not null then
   select exists(
    select from public.whatsapp_events w join l3.eligible e on e.id=w.id
    where w.id=target and w.kind='text' and e.texts and e.status=expected
      and (w.organization_id,w.link_id)=(o,l) and (w.transcript is null or (
        jsonb_typeof(w.transcript)='object' and w.transcript-'queryContext'='{}'::jsonb
        and w.transcript->'queryContext' @> jsonb_build_object(
          'version',1,'userId',e.user_id,'organizationId',o,'linkId',l,
          'sent',h->'telegramDate','update',h->'updateId')
        and jsonb_typeof(w.transcript#>'{queryContext,plan}')='object'
      ))
   ) into may_fill;
 end if;
 if h ? 'input' then
   if not may_fill or entity is distinct from 'whatsapp_events' or h->'hasInput' is distinct from 'true'::jsonb
      or h->'texts' is distinct from 'true'::jsonb or jsonb_typeof(h->'input') is distinct from 'string'
      or (h->>'input') !~ '[^[:space:]]' or h->>'input' ~* 'collega[[:space:]]+[0-9]'
      or l3.project(h->'input') is distinct from h->'input' then return 'denied'; end if;
   update l3.content d set snapshot=jsonb_set(d.snapshot,'{request}',h->'input',false)
   from l3.interaction i join l3.eligible e on e.id=i.event
   where (d.org,d.link,d.k)=(i.org,i.link,i.k) and i.org=o and i.generation=epoch
     and i.technical_link=l and i.root=target and i.event=target and i.kind='turn'
     and i.status=expected and e.status=expected and e.organization_id=o and e.link_id=l
     and e.texts
     and coalesce(i.observed->>'capture','pending')='pending' and i.observed->>'attempt'=h->>'attempt' and i.at_time>clock_timestamp()-interval '5 seconds'
     and d.deadline>clock_timestamp() and i.expires>clock_timestamp()
     and d.snapshot->'request'='null'::jsonb
     and octet_length(jsonb_set(d.snapshot,'{request}',h->'input')::text)<=65536;
   if found then
     update l3.interaction set observed=observed||jsonb_build_object('capture','acquired',
       'retried',coalesce(h->'resume'='true'::jsonb,false))
     where org=o and event=target and kind='turn' and status=expected and generation=epoch
       and technical_link=l and observed->>'attempt'=h->>'attempt';
     return 'saved';
   end if;
   return 'denied';
 end if;
 declare result text;
 begin
   -- Evita di conteggiare due volte il difetto iniziale della copia.
   if entity='whatsapp_events' and h->'resume'='true'::jsonb and exists(
     select from l3.interaction i where i.org=o and i.generation=epoch
       and i.technical_link=l and i.root=target and i.event=target and i.kind='turn'
       and i.status=expected
   ) then
     result:='repeat';
   else
     result:=l3.pilot_observe(entity,target,expected,ver,h||jsonb_build_object('org',o));
   end if;
   -- LEARNING-010. Un solo recupero lato applicazione, senza testo finché
   -- il database non ha riconfermato titolo, tentativo e copia ancora vuota.
   if may_fill and entity='whatsapp_events' and
      (result='saved' or (result='repeat' and h->'resume'='true'::jsonb)) then
     select case when d.snapshot->'request'='null'::jsonb and coalesce(i.observed->>'capture','pending')='pending' then 'need_input'
                 when jsonb_typeof(d.snapshot->'request')='string'
                   and (d.snapshot->>'request') ~ '[^[:space:]]' then 'saved'
                 else 'incomplete' end into result
       from l3.interaction i join l3.content d using(org,link,k)
       join l3.eligible e on e.id=i.event
       where i.org=o and i.generation=epoch and i.technical_link=l and i.root=target
       and i.event=target and i.kind='turn' and i.status=expected and e.texts
       and e.status=expected and e.organization_id=o and e.link_id=l
       and i.observed->>'attempt'=h->>'attempt'
       and i.at_time>clock_timestamp()-interval '5 seconds'
       and i.expires>clock_timestamp() and d.deadline>clock_timestamp();
     return coalesce(result,'incomplete');
   end if;
   if entity='whatsapp_events' and result='saved' and h->'hasInput'='true'::jsonb
      and exists(select from l3.interaction i where i.org=o and i.generation=epoch
        and i.event=target and i.kind='turn' and i.status=expected
        and i.observed->>'capture' in ('pending','technical')) then
     update l3.interaction set observed=observed||'{"capture":"technical"}'::jsonb
       where org=o and generation=epoch and event=target and kind='turn' and status=expected;
     return 'incomplete';
   end if;
   if entity='delivery' and result='saved' and h->'resume'='true'::jsonb then
     update l3.interaction set observed=observed||'{"delivery_recovered":true}'::jsonb
       where org=o and generation=epoch and event=target and kind='turn' and status='done';
   end if;
   return result;
 end;
exception when invalid_text_representation then return 'denied';
 when lock_not_available or serialization_failure then return 'busy';
end$$;
revoke all on function public.pilot_observe(text,uuid,text,integer,jsonb) from public,anon,authenticated;
grant execute on function public.pilot_observe(text,uuid,text,integer,jsonb) to service_role;
commit;
