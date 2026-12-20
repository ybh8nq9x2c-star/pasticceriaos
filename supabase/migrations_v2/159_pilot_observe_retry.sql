-- LEARNING-006 con INTELLIGENCE-002. Stessa firma e privilegi della 156.
-- La prima RPC riceve solo metadati. La seconda si limita alla nuova copia autorizzata.
begin;
set local lock_timeout='3s';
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
      or btrim(h->>'input')='' or h->>'input' ~* 'collega[[:space:]]+[0-9]'
      or l3.project(h->'input') is distinct from h->'input' then return 'denied'; end if;
   update l3.content d set snapshot=jsonb_set(d.snapshot,'{request}',h->'input',false)
   from l3.interaction i join l3.eligible e on e.id=i.event
   where (d.org,d.link,d.k)=(i.org,i.link,i.k) and i.org=o and i.generation=epoch
     and i.technical_link=l and i.root=target and i.event=target and i.kind='turn'
     and i.status=expected and e.status=expected and e.organization_id=o and e.link_id=l
     and e.texts
     and i.observed->>'attempt'=h->>'attempt' and i.at_time>clock_timestamp()-interval '5 seconds'
     and d.deadline>clock_timestamp() and i.expires>clock_timestamp()
     and d.snapshot->'request'='null'::jsonb
     and octet_length(jsonb_set(d.snapshot,'{request}',h->'input')::text)<=65536;
   if found then return 'saved'; end if;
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
     select case when d.snapshot->'request'='null'::jsonb then 'need_input'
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
   return result;
 end;
exception when invalid_text_representation then return 'denied';
 when lock_not_available or serialization_failure then return 'busy';
end$$;
revoke all on function public.pilot_observe(text,uuid,text,integer,jsonb) from public,anon,authenticated;
grant execute on function public.pilot_observe(text,uuid,text,integer,jsonb) to service_role;
commit;
