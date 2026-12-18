begin;
do $$ begin
 if exists(select from learning.learning_switch where enabled) then raise exception 'stop legacy capture'; end if;
end $$;
create schema l3;
revoke all on schema l3 from public,anon,authenticated,service_role;
create table l3.config(
 singleton boolean primary key default true check(singleton),
 org uuid not null unique references public.organizations,
 approval uuid not null, enabled boolean not null default false,
 starts timestamptz not null, ends timestamptz not null,
 check(ends>starts and ends<=starts+interval '720 hours'),
 history_from timestamptz, texts_from timestamptz,
 check(history_from>=starts),check(texts_from>=starts),
 feedback boolean not null default false check(not feedback),
 files boolean not null default false check(not files),
 keep_hours int not null default 168 check(keep_hours between 1 and 720),
 review_enabled boolean not null default false, manual_export boolean not null default false,
 export_enabled boolean not null default false check(not export_enabled),
 training boolean not null default false check(not training)
);
create table l3.permit(
 org uuid references l3.config(org), slot integer not null unique check(slot in(1,2)),
 link uuid not null unique, account uuid not null unique, approval uuid not null unique,
 since timestamptz not null, history_from timestamptz, texts_from timestamptz,
 check(history_from>=since),check(texts_from>=since),primary key(org,link)
);
create table l3.interaction(
 org uuid not null,link uuid not null,k text not null,kind text not null check(kind in ('turn','state','rectification')),
 event uuid, root uuid not null, proposal uuid, rev int check(rev>0), status text,
 source text not null check(source in ('telegram','web','system','admin','import','technical','unknown')),
 actor uuid, at_time timestamptz not null, release jsonb not null,observed jsonb not null, expires timestamptz not null,
 primary key(org,link,k),foreign key(org,link) references l3.permit on delete cascade);
create table l3.content(org uuid,link uuid,k text, snapshot jsonb not null,primary key(org,link,k),
 foreign key(org,link,k) references l3.interaction on delete cascade);

alter table l3.content add column deadline timestamptz not null;
create function l3.label(v text) returns text language sql immutable as $$
 select case when v ~ '^[A-Za-z0-9._:/-]{1,90}$' then v end
$$;
-- Proiezione ricorsiva. I campi ignoti e i dettagli di trasporto non entrano nello storico.
create function l3.project(v jsonb) returns jsonb language plpgsql immutable set search_path='' as $$
begin
 if jsonb_typeof(v)='object' then
 return coalesce((select jsonb_object_agg(key,l3.project(value)) from jsonb_each(v) where key in
 ('tipo','frase','manca','status','requestedPieces','piecesPerBatch','batchCount','recipeName','planDate','normalized_price','normalized_unit','document_status','purchase_order_id','reading_coverage','supplier_id','overrides','answer','received','position','link','kind','countedQuantity','quantities','size','orderLineId','unitSaid',
 'docQuantity','docUnit','unit_price','ingredient_product_id','document_id','order_line_item_id','receipt_line_id','intake',
 'lines','items','recipes','recipe','ingredients','productId','ingredientId','id','lineId','recipeId','receiptId','documentId',
 'name','quantity','qty','amount','value','unit','unitPrice','price','discount','vat','vatRate','description','basePortions','portions',
 'actionId','payload','draft','interpretationVersion','origin_event_id','quantityBase','unitOfMeasure','title','preparation','yield','unitCost','ingredientProductId','frame','field','options','index','linkChoice')), '{}'::jsonb);
 elsif jsonb_typeof(v)='array' then
 return coalesce((select jsonb_agg(l3.project(value) order by n) from jsonb_array_elements(v) with ordinality t(value,n)),'[]'::jsonb);
 elsif jsonb_typeof(v)='string' and (length(v::text)>2000 or v::text ~* 'https?:|@|bearer|password|token|secret|api.key|collega[ ]+[0-9]') then return 'null'::jsonb;
 end if;
 return v;
end $$;
alter table l3.interaction add column position bigint generated always as identity;
create index l3_states on l3.interaction(org,link,proposal,rev);
create table l3.fault(code text primary key,n bigint not null);
create function l3.fault(c text) returns void language plpgsql as $$
begin
 raise warning 'journal gap %',c;
 insert into l3.fault values(c,1) on conflict(code) do update set n=l3.fault.n+1;
exception when others then raise warning 'journal counter unavailable';
end $$;

-- Finestre dichiarate prima della prova. In caso di sovrapposizione l'origine resta ignota.
create table l3.sessions(
 org uuid,link uuid,starts timestamptz not null,ends timestamptz not null,
 origin text not null check(origin in ('daily','manual_test','automatic_test')),
 check(ends>starts and ends<=starts+interval '720 hours'),
 primary key(org,link,starts),foreign key(org,link) references l3.permit on delete cascade
);
create function l3.shorten() returns trigger language plpgsql set search_path='' as $$
begin
 if new.keep_hours<old.keep_hours then
  update l3.content c set deadline=least(c.deadline,i.expires-interval '720 hours'+make_interval(hours=>new.keep_hours))
   from l3.interaction i where i.org=new.org and (c.org,c.link,c.k)=(i.org,i.link,i.k);
  delete from l3.content where org=new.org and deadline<=clock_timestamp();
 end if;
 return new;
end $$;
create trigger shorter after update of keep_hours on l3.config for each row execute function l3.shorten();

-- Titolo individuale di accesso per una sola lettura. Nessun accesso alle tabelle per il revisore.
create table l3.ticket(
 id uuid primary key default gen_random_uuid(),org uuid,link uuid,
 reader name not null check(reader not in ('anon','authenticated','service_role','authenticator','postgres','supabase_admin')),
 profile text not null check(profile in ('A','B')),
 purpose text not null check(purpose in ('review','export')),
 from_at timestamptz not null,to_at timestamptz not null,
 until_at timestamptz not null default clock_timestamp()+interval '15 minutes',
 check(from_at<to_at and to_at<=from_at+interval '720 hours'),
 foreign key(org,link) references l3.permit on delete cascade,
 check(org is not null and link is not null)
);
create table l3.audit(
 id bigint generated always as identity primary key, at_time timestamptz default clock_timestamp(),
 actor name not null, ticket uuid, purpose text, profile text, outcome text not null,n integer not null
);
create function l3.issue_log() returns trigger language plpgsql set search_path='' as $$
begin
 if new.until_at>clock_timestamp()+interval '15 minutes' or new.to_at>clock_timestamp() then raise exception 'window';end if;
 insert into l3.audit(actor,ticket,purpose,profile,outcome,n) values(session_user,new.id,new.purpose,new.profile,'issued',0);
 return new;
end $$;
create trigger issued after insert on l3.ticket for each row execute function l3.issue_log();

create function l3.read_once(ref uuid) returns setof jsonb language plpgsql security definer set search_path='' as $$
declare t l3.ticket; a record; n integer:=0;
begin
 delete from l3.ticket where id=ref and reader=session_user and until_at>clock_timestamp() returning * into t;
 if found then
  select p.since,c.starts,greatest(c.texts_from,p.texts_from) as txt,greatest(c.history_from,p.history_from) as hist,
   (p.texts_from is not null and c.texts_from is not null) as can_text,
   (p.history_from is not null and c.history_from is not null) as can_hist
  into a from l3.config c join l3.permit p using(org)
  join public.whatsapp_links w on w.organization_id=p.org and w.id=p.link and w.user_id=p.account
  join public.org_members m on m.organization_id=p.org and m.user_id=p.account
  where c.org=t.org and p.link=t.link and w.status='active' and w.channel='telegram'
   and c.review_enabled and (t.purpose='review' or c.manual_export) for share of c,p;
  if found then
   return query
    select jsonb_build_object('profile',t.profile,'position',i.position,'root',i.root,'turn',i.event,
      'proposal',i.proposal,'revision',i.rev,'state',i.status,'kind',i.kind,'source',i.source,
      'origin',i.observed->>'origin','root_at',i.expires-interval '720 hours','at',i.at_time,
      'software',i.release,'facts',i.observed-'attempt','revision_gap',exists(
        select from l3.gaps g where g.org=i.org and g.link=i.link and g.proposal=i.proposal),
      'destination','excluded','validation','pending')
     || case when t.profile='B' then jsonb_build_object('snapshot',b.snapshot) else '{}'::jsonb end
    from l3.interaction i left join l3.content b on (i.org,i.link,i.k)=(b.org,b.link,b.k)
      and t.profile='B' and b.deadline>clock_timestamp() and
       ((i.kind='turn' and a.can_text and i.expires-interval '720 hours'>=a.txt)
        or (i.kind='state' and a.can_hist and i.expires-interval '720 hours'>=a.hist))
    where i.org=t.org and i.link=t.link and i.expires>clock_timestamp()
     and i.expires-interval '720 hours'>=greatest(t.from_at,a.starts,a.since)
     and i.expires-interval '720 hours'<t.to_at
     and (t.profile='A' or b.snapshot is not null or
      (i.kind='state' and i.status<>'open' and a.can_hist and i.expires-interval '720 hours'>=a.hist
       and exists(select from l3.content v join l3.interaction z using(org,link,k)
        where z.org=i.org and z.link=i.link and z.proposal=i.proposal and z.root=i.root and v.deadline>clock_timestamp())))
    order by i.position;
   get diagnostics n=row_count;
  end if;
 end if;
 insert into l3.audit(actor,ticket,purpose,profile,outcome,n)
 values(session_user,ref,t.purpose,t.profile,case when n>0 then 'released' else 'empty_or_denied' end,n);
 raise log 'pilot review actor=% ticket=% purpose=% rows=%',session_user,ref,t.purpose,n;
end $$;

create view l3.eligible as
 select e.id,e.created_at,e.status,e.link_id,w.user_id,e.organization_id,
 greatest(c.starts,p.since) as start_at,c.ends,c.keep_hours,
 (e.created_at>=c.texts_from and e.created_at>=p.texts_from) as texts,
 (e.created_at>=c.history_from and e.created_at>=p.history_from) as history
 from public.whatsapp_events e join public.whatsapp_links w on w.id=e.link_id and w.organization_id=e.organization_id
 join public.org_members m on m.organization_id=w.organization_id and m.user_id=w.user_id
 join l3.permit p on p.link=w.id and p.account=w.user_id and p.org=w.organization_id
 join l3.config c on c.org=p.org
 where c.enabled and now()>=c.starts and now()<c.ends and w.status='active' and w.channel='telegram'
 and w.wa_user_id ~ '^telegram:[0-9]{1,20}$'
 and e.wamid ~ '^telegram:[0-9]{1,20}:[0-9]+$' and split_part(e.wamid,':',2)=split_part(w.wa_user_id,':',2)
 and e.created_at>=greatest(c.starts,p.since) and e.created_at<=clock_timestamp()
 and e.created_at>now()-interval '720 hours';
create function public.pilot_observe(entity text,target uuid,expected text,ver integer,h jsonb)
returns text language plpgsql security definer set search_path='' set lock_timeout='40ms' as $$
declare new record; existing l3.interaction; reason text; o uuid; l uuid; r uuid; ev uuid; uid uuid; pid uuid; revision_no integer; typ text;
 st text; k0 text; src text; meta jsonb; snap jsonb; policy record; doc uuid; obj jsonb; due timestamptz;
begin
 if current_setting('role',true) is distinct from 'service_role' or h is null then return 'denied';end if;
 if entity='delivery' then
  perform 1 from l3.eligible e join l3.permit p on p.link=e.link_id join l3.config c on c.org=p.org where e.id=target and e.organization_id=(h->>'org')::uuid and status='done' for share of p,c nowait;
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
  if st='failed' then k0:=k0||'/failed/'||coalesce((h->>'attempt')::uuid,gen_random_uuid());end if;
 elsif entity='whatsapp_proposals' then
  if new.organization_id is distinct from o or new.link_id is null then return 'denied'; end if;
  typ:='state'; l:=new.link_id; r:=(new.payload->>'origin_event_id')::uuid; pid:=new.id; revision_no:=new.revision;
  if r is null then
    select root into r from l3.interaction where org=o and link=l and proposal=pid order by position limit 1;
  end if;
  st:=new.status; k0:=concat('p/',pid,'/',revision_no,'/',st);
  if st='expired' then src:='system'; ev:=null; end if;

 else return 'denied';end if;
 select e.* into policy from l3.eligible e join l3.permit p on p.link=e.link_id join l3.config c on c.org=p.org where e.id=r and e.organization_id=o and e.link_id=l for share of p,c nowait;
 if not found then return 'denied'; end if;
 if ev is not null and not exists(select from l3.eligible where id=ev and link_id=l and organization_id=o) then return 'denied';end if;
 if typ='state' and ((to_jsonb(new)->>'user_id')::uuid is distinct from policy.user_id or new.created_at<policy.start_at) then return 'denied';end if;
 if typ='state' and src<>'system' and ev is null then return 'denied';end if;
 if typ='state' and exists(select from public.whatsapp_events where id=r and transcript->>'source'='reused') then return 'denied';end if;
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
   join public.whatsapp_events v on v.id=ev and v.link_id=d.link and v.organization_id=d.org
   where d.link=l and d.org=o and v.created_at>=d.starts and v.created_at<d.ends),'unknown'));
 if snap is not null and due<=now() then snap:=null;perform l3.fault('expired');end if;
 if octet_length(snap::text)>65536 then snap:=null;perform l3.fault('oversize');end if;
 insert into l3.interaction(org,link,k,kind,event,root,proposal,rev,status,source,actor,at_time,release,observed,expires)
 values(o,l,k0,typ,ev,r,pid,revision_no,st,src,uid,clock_timestamp(),
 jsonb_build_object('git',l3.label(h->>'git'),'software',l3.label(h->>'software'),'deployment',(h->>'deployment')::uuid),
 meta,policy.created_at+interval '720 hours') on conflict do nothing;
 if not found then
 select * into strict existing from l3.interaction where org=o and link=l and k=k0;
 reason:=case when (existing.observed-'attempt',existing.status,existing.event,existing.actor,existing.source,existing.root,
 (select snapshot from l3.content where org=o and link=l and k=k0))
 is not distinct from (meta-'attempt',st,ev,uid,src,r,snap) then 'repeat' else 'divergent' end;
 perform l3.fault(reason);
 if reason='repeat' then return reason;end if;
 k0:=k0||'/conflict/'||coalesce(h->>'attempt',gen_random_uuid()::text);
 insert into l3.interaction(org,link,k,kind,event,root,proposal,rev,status,source,actor,at_time,release,observed,expires)
 values(o,l,k0,typ,ev,r,pid,revision_no,st,src,uid,clock_timestamp(),existing.release,meta||'{"disputed":true}'::jsonb,existing.expires)
 on conflict do nothing;
 if not found then return 'conflict_unresolved';end if;
 end if;
 if snap is not null then insert into l3.content values(o,l,k0,snap,due);end if;
 return coalesce(reason,'saved');


end $$;
revoke all on function public.pilot_observe(text,uuid,text,integer,jsonb) from public,anon,authenticated;
grant execute on function public.pilot_observe(text,uuid,text,integer,jsonb) to service_role;
create view l3.gaps as
 select i.org,i.link,i.proposal,n.rev from
 (select org,link,proposal,max(rev) last_rev from l3.interaction where kind='state' group by 1,2,3) i
 cross join lateral generate_series(1,least(i.last_rev,10000)) n(rev)
 where not exists(select from l3.interaction j where j.org=i.org and j.link=i.link and j.proposal=i.proposal and j.rev=n.rev and j.status='open');
create table l3.maintenance(singleton boolean primary key default true check(singleton),last_sweep timestamptz);
insert into l3.maintenance default values;
create function l3.sweep() returns void language plpgsql set search_path='' as $$
begin
 delete from l3.ticket where until_at<=clock_timestamp();
 delete from l3.sessions where ends<=clock_timestamp();
 delete from l3.audit where at_time<=clock_timestamp()-interval '720 hours';
 delete from l3.content where deadline<=now();
 delete from l3.interaction where expires<=now();
 update l3.maintenance set last_sweep=now();
end $$;
create view l3.health as
 select exists(select from l3.config where enabled and now()>=starts and now()<ends) as db_on,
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
revoke all on all tables in schema l3 from public,anon,authenticated,service_role;
revoke all on all functions in schema l3 from public,anon,authenticated,service_role;
do $$ declare t text; begin
 foreach t in array array['config','permit','interaction','content','fault','maintenance','ticket','sessions','audit'] loop
 execute format('alter table l3.%I enable row level security',t);
 end loop;
end $$;
notify pgrst,'reload schema';
commit;
