-- Delta autonomo sulla 148 o successiva. Numerare solo nella catena autorizzata.
begin;
set local lock_timeout = '4s';
create index whatsapp_stock_request on public.whatsapp_proposals(organization_id,request_key)
  where action_id in ('inventory.count','inventory.waste');

-- La registrazione della chiave appartiene alla stessa transazione del movimento e dei lotti.
-- Se una revoca è passata per prima il rifiuto annulla anche questi effetti.
create function public.guard_stock_confirmation() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  p public.whatsapp_proposals%rowtype;
  v_link uuid;
  a jsonb;
begin
  if new.scope not in ('inventory.count','inventory.exit') then return new; end if;
  select * into p from public.whatsapp_proposals
    where organization_id = new.organization_id and request_key = new.request_key
      and action_id in ('inventory.count','inventory.waste');
  if not found then return new; end if;
  if new.created_by is distinct from p.user_id or auth.uid() is distinct from p.user_id then
    raise exception 'Autore della conferma non valido.' using errcode='P0050';
  end if;
  perform 1 from public.org_members where organization_id = p.organization_id and user_id = p.user_id
    and role in ('owner','baker') for share;
  if not found then raise exception 'Permesso di scrittura revocato.' using errcode='P0050'; end if;
  v_link := p.link_id;
  if v_link is not null then
    perform 1 from public.whatsapp_links where id = v_link and organization_id = p.organization_id
      and user_id = p.user_id and status = 'active' for share;
    if not found then raise exception 'Collegamento non più attivo.' using errcode='P0050'; end if;
  end if;
  -- Rilettura con blocco dopo le eventuali attese. Rifiutare anche una chiave ambigua.
  select * into strict p from public.whatsapp_proposals
    where organization_id = new.organization_id and request_key = new.request_key
      and action_id in ('inventory.count','inventory.waste') for share;
  a := p.payload->'applying';
  if p.status <> 'applying' or p.user_id is distinct from new.created_by
      or p.link_id is distinct from v_link or not exists (
    select 1 from public.inventory_movements m
     where m.organization_id = p.organization_id and m.performed_by = p.user_id
       and m.id = (new.result->>'movement_id')::uuid
       and m.ingredient_product_id = (a->>'ingredientProductId')::uuid
       and m.unit::text = a->>'unit' and m.unit::text = new.result->>'unit'
       and ((p.action_id='inventory.count' and new.scope='inventory.count'
              and m.movement_type='manual_adjustment'
              and to_jsonb(m.qty_before)=a->'previous' and to_jsonb(m.qty_after)=a->'countedQuantity'
              and m.quantity_delta=(new.result->>'delta')::numeric)
         or (p.action_id='inventory.waste' and new.scope='inventory.exit'
              and m.movement_type='waste' and to_jsonb(-m.quantity_delta)=a->'quantity'
              and new.result->>'kind'='waste'))
  ) then raise exception 'La scrittura non corrisponde alla proposta in corso.' using errcode='P0270'; end if;
  return new;
end $$;
revoke all on function public.guard_stock_confirmation() from public,anon,authenticated;
create trigger guard_stock_confirmation before insert on public.command_keys
  for each row when (new.scope in ('inventory.count','inventory.exit'))
  execute function public.guard_stock_confirmation();

-- La chiusura del collegamento nella 095 non deve trasformare un commit in un fallimento.
-- Non reinviare una ricevuta con dati di magazzino dopo la perdita dell'accesso.
create function public.reconcile_closed_confirmation() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_scope text;
  c public.command_keys%rowtype;
  a jsonb := old.payload->'applying';
  v_removed boolean;
begin
  v_removed := not exists(select 1 from public.org_members
    where organization_id=old.organization_id and user_id=old.user_id);
  if old.action_id not in ('inventory.count','inventory.waste') then
    if not v_removed or a is null then return new; end if;
  else
    v_scope := case old.action_id when 'inventory.count' then 'inventory.count' else 'inventory.exit' end;
    select * into c from public.command_keys where organization_id=old.organization_id
      and request_key=old.request_key and scope=v_scope;
    if not found then
      if v_removed then new.status:='revoked'; new.error:='Accesso revocato prima della registrazione.'; end if;
      return new;
    end if;
    if c.created_by=old.user_id and exists (
      select 1 from public.inventory_movements m where m.organization_id=old.organization_id
        and m.id=case when c.result->>'movement_id' ~ '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$' then (c.result->>'movement_id')::uuid end and m.performed_by=old.user_id
        and m.ingredient_product_id::text=a->>'ingredientProductId' and m.unit::text=a->>'unit'
        and m.unit::text=c.result->>'unit'
        and ((old.action_id='inventory.count' and m.movement_type='manual_adjustment'
          and to_jsonb(m.qty_before)=a->'previous' and to_jsonb(m.qty_after)=a->'countedQuantity'
          and to_jsonb(m.quantity_delta)=c.result->'delta')
        or (old.action_id='inventory.waste' and m.movement_type='waste'
          and to_jsonb(-m.quantity_delta)=a->'quantity' and c.result->>'kind'='waste'))
    ) then
      new.status:='applied'; new.applied_at:=c.created_at; new.error:=null;
      new.receipt:=jsonb_build_object('lines',jsonb_build_array('Operazione verificata sul registro.'));
      return new;
    end if;
  end if;
  new.status:='applying';
  new.payload:=old.payload||'{"interrupted":false,"manualReview":true}'::jsonb;
  new.error:='Esito da verificare nel registro. Non ripetere la conferma.';
  return new;
end $$;
revoke all on function public.reconcile_closed_confirmation() from public,anon,authenticated;
create trigger reconcile_closed_confirmation before update of status on public.whatsapp_proposals
  for each row when (old.status='applying' and new.status='failed')
  execute function public.reconcile_closed_confirmation();
commit;
