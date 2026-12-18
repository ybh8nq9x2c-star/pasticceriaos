begin;
do $$ begin
 if exists(select from l3.config where enabled) or exists(select from l3.interaction)
 then raise exception 'stop and resolve retention first'; end if;
end $$;
drop function public.pilot_observe(text,uuid,text,integer,jsonb);
drop schema l3 cascade;
commit;
