-- 154. Nessuna autorizzazione sopravvive al passaggio dalla 152.
begin;
set local lock_timeout='4s';
lock table l3.config, l3.permit, l3.ticket in access exclusive mode;
do $$ begin
 if exists(select from l3.config) or exists(select from l3.permit)
    or exists(select from l3.ticket) or exists(select from learning.learning_switch where enabled)
 then raise exception 'Il pilota deve essere installato spento e senza autorizzazioni'; end if;
end $$;

-- Elimina anche gli eventuali vecchi GRANT. Il nuovo lettore richiede due
-- autorizzazioni SQL esplicite e due transazioni diverse.
drop function l3.read_once(uuid);
alter table l3.ticket add column reader_oid oid not null, add column claimed_in xid8;

create function l3.bind_reader() returns trigger language plpgsql set search_path='' as $$
begin
 new.id:=gen_random_uuid();
 new.claimed_in:=null;
 select oid into strict new.reader_oid from pg_roles
  where rolname=new.reader and rolcanlogin and not rolsuper and not rolbypassrls;
 perform 1 from l3.config c join l3.permit p using(org)
 where c.org=new.org and p.link=new.link and c.enabled and c.review_enabled
  and clock_timestamp()>=greatest(c.starts,p.since) and clock_timestamp()<c.ends
  and (new.purpose='review' or c.manual_export) for share of c,p;
 if not found then raise exception 'Permesso di lettura non attivo'; end if;
 return new;
end $$;
create trigger bind_reader before insert on l3.ticket for each row execute function l3.bind_reader();

-- Un titolo scade entro 15 minuti. Il contatore privato viene creato
-- all'autorizzazione, mai durante la transazione che restituisce i dati.
create function l3.claim_read(ref uuid) returns boolean language plpgsql security definer
 set search_path='' set lock_timeout='2s' as $$
declare t l3.ticket; seq text;
begin
 update l3.ticket k set claimed_in=pg_current_xact_id()
 where k.id=ref and k.claimed_in is null and k.reader=session_user
 and k.reader_oid=(select oid from pg_roles where rolname=session_user and rolcanlogin) and k.until_at>clock_timestamp()
 and exists(select from l3.config c join l3.permit p using(org)
   where c.org=k.org and p.link=k.link and c.enabled and c.review_enabled
   and clock_timestamp()>=greatest(c.starts,p.since) and clock_timestamp()<c.ends
   and (k.purpose='review' or c.manual_export))
 returning k.* into t;
 if not found then return false; end if;
 seq:='once_'||replace(t.id::text,'-','');
 execute format('create sequence l3.%I start with 1 cache 1 no cycle',seq);
 execute format('revoke all on sequence l3.%I from public,anon,authenticated,service_role,%I',seq,t.reader);
 insert into l3.audit(actor,ticket,purpose,profile,outcome,n)
 values(session_user,t.id,t.purpose,t.profile,'claimed',0);
 return true;
end $$;

create function l3.release_counter() returns trigger language plpgsql security definer
 set search_path='' as $$
begin
 if old.claimed_in is not null then
  execute format('drop sequence l3.%I','once_'||replace(old.id::text,'-',''));
 end if;
 return old;
end $$;
create trigger release_counter after delete on l3.ticket for each row execute function l3.release_counter();

-- L'arresto conserva le copie già acquisite fino alla scadenza, ma invalida
-- permessi, titoli e sessioni. Per ripartire servono nuove decisioni individuali.
create function l3.invalidate_access() returns trigger language plpgsql security definer
 set search_path='' as $$
begin
 if tg_table_name='permit' then
  if old.since='infinity' and new.since<'infinity' and new.approval=old.approval then
   raise exception 'Occorre una nuova autorizzazione individuale';
  end if;
  delete from l3.ticket where org=old.org and link=old.link;
  return new;
 end if;
 if old.enabled and not new.enabled then
  new.review_enabled:=false;
  new.manual_export:=false;
  new.history_from:=null;
  new.texts_from:=null;
  update l3.permit set since='infinity',history_from=null,texts_from=null where org=old.org;
  delete from l3.sessions where org=old.org;
 elsif new.enabled and not old.enabled and exists(select from l3.permit where org=old.org and since='infinity') then
  raise exception 'Permessi precedenti disattivati';
 end if;
 delete from l3.ticket where org=old.org;
 return new;
end $$;
create trigger reset_config before update on l3.config for each row execute function l3.invalidate_access();
create trigger reset_permit before update on l3.permit for each row execute function l3.invalidate_access();

-- La traccia claimed deve essere già visibile dopo un commit (anche con
-- SAVEPOINT). nextval non torna indietro se chi legge annulla la transazione.
create function l3.read_once(ref uuid) returns setof jsonb language plpgsql security definer set search_path='' as $$
declare t l3.ticket; a record; n integer:=0;
begin
 select k.* into t from l3.config c join l3.permit p using(org)
 join l3.ticket k on k.org=p.org and k.link=p.link
 where k.id=ref and k.reader=session_user and k.reader_oid=(select oid from pg_roles where rolname=session_user and rolcanlogin)
  and k.claimed_in is not null and k.claimed_in<>pg_current_xact_id()
  and k.until_at>clock_timestamp() and c.enabled and c.review_enabled
  and clock_timestamp()>=greatest(c.starts,p.since) and clock_timestamp()<c.ends
  and (k.purpose='review' or c.manual_export)
 for share of c,p,k;
 if not found then return; end if;
 if nextval(format('l3.%I','once_'||replace(t.id::text,'-',''))::regclass)<>1 then return; end if;
 select p.since,c.starts,greatest(c.texts_from,p.texts_from) as txt,greatest(c.history_from,p.history_from) as hist,
   (p.texts_from is not null and c.texts_from is not null) as can_text,
   (p.history_from is not null and c.history_from is not null) as can_hist
  into a from l3.config c join l3.permit p using(org)
  join public.whatsapp_links w on w.organization_id=p.org and w.id=p.link and w.user_id=p.account
  join public.org_members m on m.organization_id=p.org and m.user_id=p.account
  where c.org=t.org and p.link=t.link and w.status='active' and w.channel='telegram'
   and c.enabled and clock_timestamp()<least(c.ends,t.until_at) and c.review_enabled and (t.purpose='review' or c.manual_export) for share of c,p;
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
 insert into l3.audit(actor,ticket,purpose,profile,outcome,n)
 values(session_user,ref,t.purpose,t.profile,case when n>0 then 'released' else 'empty_or_denied' end,n);
 raise log 'pilot review actor=% ticket=% purpose=% rows=%',session_user,ref,t.purpose,n;
end $$;

revoke all on function l3.read_once(uuid),l3.claim_read(uuid),l3.bind_reader(),
 l3.release_counter(),l3.invalidate_access() from public,anon,authenticated,service_role;
commit;
