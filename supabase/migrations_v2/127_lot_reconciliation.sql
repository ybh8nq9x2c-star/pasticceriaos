-- Il conteggio fisico dei lotti corregge solo l'attribuzione della giacenza.
-- Nessuna riscrittura di carichi, prelievi o tracciabilità delle produzioni passate.
begin;

create table public.inventory_lot_counts (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  ingredient_product_id uuid not null references public.ingredient_products(id),
  created_at timestamptz not null default clock_timestamp(),
  created_by uuid not null,
  reason text not null check (length(btrim(reason)) between 1 and 500),
  balance numeric(10,4) not null,
  unit public.unit_of_measure not null,
  counts jsonb not null
);
create index inventory_lot_counts_product on public.inventory_lot_counts
  (organization_id,ingredient_product_id,created_at desc);
alter table public.inventory_lot_counts enable row level security;
revoke all on public.inventory_lot_counts from public, anon, authenticated;
grant select on public.inventory_lot_counts to authenticated;
create policy lot_counts_read on public.inventory_lot_counts for select to authenticated
  using (organization_id=(select public.current_organization_id()));
create trigger lot_counts_channel_guard before insert on public.inventory_lot_counts
  for each row execute function public.fn_whatsapp_forbid_settings();

-- Prima si misura la copertura di ogni singolo scarico, poi si sommano le
-- differenze. Un lotto attribuito in eccesso non copre un altro prelievo.
create index if not exists pbi_movement_lot_review on public.production_batch_ingredients(inventory_movement_id);
create index if not exists usage_org_time_lot_review on public.inventory_movements(organization_id,performed_at)
  where movement_type='production_usage';

create view public.v_inventory_lot_review with (security_invoker=on) as
with per_movement as (
  select m.organization_id, m.ingredient_product_id, m.id, m.performed_at,
    greatest(0, -m.quantity_delta-coalesce(sum(b.quantity_used*public.unit_conversion_factor(b.unit,m.unit)),0)) missing
  from public.inventory_movements m
  left join public.production_batch_ingredients b on b.inventory_movement_id=m.id
    and b.organization_id=m.organization_id and b.ingredient_product_id=m.ingredient_product_id
  where m.organization_id=(select public.current_organization_id()) and m.movement_type='production_usage'
    and m.performed_at >= (((now() at time zone 'Europe/Rome')::date-29)::timestamp at time zone 'Europe/Rome')
    and m.performed_at <= now()
  group by m.id
), uncovered as (
  select organization_id, ingredient_product_id, count(*) as missing_count,
    sum(missing) as missing_quantity, max(performed_at) as last_missing_at
  from per_movement where missing>0 group by organization_id,ingredient_product_id
)
select c.*, p.name, s.name as supplier_name, prep.product_id is not null as is_preparation,
       coalesce(u.missing_count,0) as missing_count, coalesce(u.missing_quantity,0) as missing_quantity,
       u.last_missing_at, l.batches, l.incompatible, h.created_at as last_count_at, h.reason as last_reason
from public.v_inventory_lot_coverage c
join public.ingredient_products p on p.organization_id=c.organization_id and p.id=c.ingredient_product_id
left join public.suppliers s on s.organization_id=c.organization_id and s.id=p.supplier_id
left join public.preparations prep on prep.organization_id=c.organization_id and prep.product_id=p.id
left join uncovered u on u.organization_id=c.organization_id and u.ingredient_product_id=p.id
left join lateral (
  select coalesce(jsonb_agg(jsonb_build_object(
    'id',b.id,'lot',b.lot_number,'expiry',b.expiry_date,'remaining',b.quantity_remaining,
    'received',b.quantity_received,'unit',b.unit,'receivedAt',b.received_at)
    order by b.expiry_date,b.received_at,b.id),'[]'::jsonb) as batches,
    coalesce(bool_or(public.unit_conversion_factor(b.unit,c.unit) is null),false) as incompatible
  from public.ingredient_batches b where b.organization_id=c.organization_id and b.ingredient_product_id=p.id
    and b.is_active and b.quantity_remaining>0
) l on true
left join lateral (
  select a.created_at,a.reason from public.inventory_lot_counts a
    where a.organization_id=c.organization_id and a.ingredient_product_id=p.id
    order by a.created_at desc,a.id limit 1
) h on true
where c.organization_id=(select public.current_organization_id())
  and (c.ledger_quantity<>0 or c.open_lots>0 or u.missing_count>0 or h.created_at is not null);
revoke all on public.v_inventory_lot_review from public, anon;
grant select on public.v_inventory_lot_review to authenticated;

-- Si dichiarano tutti i residui aperti, nelle rispettive unità. L'eventuale
-- nuovo lotto letto sull'etichetta usa la stessa procedura dell'ordine (118).
create function public.reconcile_inventory_lots(
  p_product uuid, p_expected numeric, p_lots jsonb, p_reason text, p_key uuid,
  p_add jsonb default null
) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  org uuid := public.current_organization_id();
  stock numeric;
  u public.unit_of_measure;
  digest text;
  outcome jsonb;
  audit_id uuid;
  new_id uuid;
  label text;
  expiry date;
  added numeric;
  n integer;
  total numeric;
  changes jsonb;
begin
  perform public.assert_org_writer('reconcile_inventory_lots');
  if org is null or public.current_account_type()::text is distinct from 'customer' then
    raise exception 'Conteggio riservato al laboratorio.' using errcode='P0050';
  end if;
  if p_key is null or p_expected is null or jsonb_typeof(p_lots) is distinct from 'array'
    or coalesce(length(btrim(p_reason)),0) not between 1 and 500 then
    raise exception 'Verifica il conteggio e indica il motivo della correzione.' using errcode='P0042';
  end if;
  digest:=md5(jsonb_build_array(auth.uid(),p_product,trim_scale(p_expected),p_lots,btrim(p_reason),p_add)::text);
  outcome:=public.command_replay(org,p_key,'inventory.lot_count',digest);
  if outcome is not null then return outcome; end if;
  select l.current_quantity,p.unit into stock,u from public.inventory_levels l
    join public.ingredient_products p on p.id=l.ingredient_product_id and p.organization_id=l.organization_id
    where l.organization_id=org and l.ingredient_product_id=p_product for update of l;
  if not found or exists(select from public.preparations where product_id=p_product) then
    raise exception 'Scegli una materia prima con una giacenza registrata.' using errcode='P0045';
  end if;
  if stock<>p_expected or stock<0 or stock='NaN'::numeric then
    raise exception 'Ricontrolla la giacenza prima di aggiornare i lotti.' using errcode='P0271';
  end if;
  -- Stesso ordine di lock di produzione e scarti. Nessuna riga omessa,
  -- duplicata, di un altro prodotto o modificata durante la pesata.
  perform 1 from public.ingredient_batches b
    where b.organization_id=org and b.ingredient_product_id=p_product and b.is_active and b.quantity_remaining>0
    order by b.expiry_date,b.received_at,b.id for update;
  get diagnostics n = row_count;
  if n<>jsonb_array_length(p_lots) or n<>(
    select count(distinct b.id)
    from jsonb_to_recordset(p_lots) x(id uuid,expected numeric,counted numeric)
    join public.ingredient_batches b on b.id=x.id and b.organization_id=org and b.ingredient_product_id=p_product
    where b.is_active and b.quantity_remaining>0 and b.quantity_remaining=x.expected
  ) then
    raise exception 'I lotti sono cambiati. Ricarica e ricontrolla i residui.' using errcode='P0271';
  end if;
  if exists (
    select from jsonb_to_recordset(p_lots) x(id uuid, counted numeric)
    join public.ingredient_batches b on b.id=x.id
    where x.counted is null or x.counted<0 or x.counted>=1000000 or x.counted>b.quantity_received
      or x.counted<>round(x.counted,4) or public.unit_conversion_factor(b.unit,u) is null
  ) then
    raise exception 'Per ogni lotto indica un residuo fra zero e la quantità ricevuta, con al massimo quattro decimali.' using errcode='P0042';
  end if;
  select coalesce(sum(x.counted*public.unit_conversion_factor(b.unit,u)),0),
    coalesce(jsonb_agg(jsonb_build_object('id',b.id,'lot',b.lot_number,'expiry',b.expiry_date,
      'unit',b.unit,'before',b.quantity_remaining,'after',x.counted) order by b.id),'[]'::jsonb)
    into total,changes from jsonb_to_recordset(p_lots) x(id uuid,counted numeric)
    join public.ingredient_batches b on b.id=x.id;
  if total>stock then
    raise exception 'I lotti superano la giacenza. Controlla il totale o rettifica prima il magazzino.' using errcode='P0042';
  end if;
  update public.ingredient_batches b set quantity_remaining=x.counted
    from jsonb_to_recordset(p_lots) x(id uuid,counted numeric)
    where b.id=x.id and b.organization_id=org and b.ingredient_product_id=p_product and b.quantity_remaining<>x.counted;
  if p_add is not null then
    label:=btrim(p_add->>'lot');
    expiry:=(p_add->>'expiry')::date;
    added:=(p_add->>'quantity')::numeric;
    if coalesce(length(label),0) not between 1 and 100 or expiry is null or not isfinite(expiry)
      or added is null or added<=0 or added<>round(added,4) or total+added>stock then
      raise exception 'Verifica numero, scadenza e quantità del nuovo lotto. La somma deve rientrare nella giacenza.' using errcode='P0042';
    end if;
    if exists(select from public.ingredient_batches b where b.organization_id=org and b.ingredient_product_id=p_product
      and b.is_active and (lower(btrim(b.lot_number))=lower(label) or (b.quantity_remaining>0 and b.unit<>u))) then
      raise exception 'Numero di lotto già presente o lotti in unità diverse. Verifica le etichette.' using errcode='P0042';
    end if;
    new_id:=public.assign_ingredient_batch(p_product,null,label,expiry,added,u,btrim(p_reason));
    total:=total+added;
    changes:=changes||jsonb_build_object('id',new_id,'lot',label,'expiry',expiry,'unit',u,'before',null,'after',added);
  end if;
  insert into public.inventory_lot_counts(organization_id,ingredient_product_id,created_by,reason,balance,unit,counts)
    values(org,p_product,auth.uid(),btrim(p_reason),stock,u,changes) returning id into audit_id;
  outcome:=jsonb_build_object('id',audit_id,'balance',stock,'tracked',total,'untracked',stock-total,'unit',u,'replayed',false);
  perform public.command_store(org,p_key,'inventory.lot_count',digest,outcome);
  return outcome;
end $$;
revoke all on function public.reconcile_inventory_lots(uuid,numeric,jsonb,text,uuid,jsonb) from public,anon;
grant execute on function public.reconcile_inventory_lots(uuid,numeric,jsonb,text,uuid,jsonb) to authenticated;
commit;
