-- La scheda usa la versione letta all'apertura. La modifica dell'anagrafica e
-- l'eventuale prezzo manuale devono riuscire o fallire insieme.
begin;

create function public.edit_ingredient(
  p_ingredient_product_id uuid,
  p_expected_updated_at timestamptz,
  p_patch jsonb
) returns uuid
language plpgsql security invoker set search_path = pg_catalog, public as $$
declare
  org uuid := public.current_organization_id();
  product public.ingredient_products%rowtype;
  had_price boolean;
  price numeric;
  supplier uuid;
begin
  perform public.assert_org_writer('edit_ingredient');
  if org is null or public.current_account_type() is distinct from 'customer' then
    raise exception 'Pasticceria non disponibile.' using errcode = 'P0045';
  end if;

  -- Anche la registrazione da fattura e il cambio di unità bloccano questa riga.
  select * into product from public.ingredient_products
    where id = p_ingredient_product_id and organization_id = org for update;
  if not found then
    raise exception 'Ingrediente non disponibile.' using errcode = 'P0045';
  end if;
  if product.updated_at is distinct from p_expected_updated_at then
    raise exception 'La scheda è cambiata. Riaprila e verifica i dati prima di salvare.' using errcode = 'P0290';
  end if;

  if jsonb_typeof(p_patch) is distinct from 'object' then
    raise exception 'Controlla i dati dell’ingrediente.' using errcode = 'P0042';
  end if;
  if p_patch - array['name','sku','notes','unit','supplier_id','vat_rate','unit_price'] <> '{}'::jsonb
     or jsonb_typeof(p_patch->'name') <> 'string'
     or char_length(btrim(p_patch->>'name')) not between 1 and 200
     or jsonb_typeof(p_patch->'sku') not in ('string','null')
     or char_length(p_patch->>'sku') > 50
     or jsonb_typeof(p_patch->'notes') not in ('string','null')
     or char_length(p_patch->>'notes') > 1000
     or jsonb_typeof(p_patch->'unit') <> 'string'
     or p_patch->'vat_rate' not in ('null'::jsonb,'4'::jsonb,'5'::jsonb,'10'::jsonb,'22'::jsonb)
     or jsonb_typeof(p_patch->'unit_price') not in ('number','null') then
    raise exception 'Controlla i dati dell’ingrediente.' using errcode = 'P0042';
  end if;

  supplier := (p_patch->>'supplier_id')::uuid;
  if supplier is not null and not exists (
    select from public.suppliers where id = supplier and organization_id = org and is_active
  ) then
    raise exception 'Il fornitore non è disponibile.' using errcode = 'P0045';
  end if;
  had_price := product.unit_price is not null;
  price := (p_patch->>'unit_price')::numeric;
  if p_patch ? 'unit_price' and price is null and had_price then
    raise exception 'Un prezzo registrato non si cancella. Indica il nuovo prezzo.' using errcode = 'P0042';
  end if;
  if price < 0 or price >= 10000000000 or round(price, 8) <> price then
    raise exception 'Controlla il prezzo. Puoi usare al massimo otto decimali.' using errcode = 'P0042';
  end if;

  -- La 070 converte l'ultimo evento nell'unità scelta. Il valore di ritorno
  -- contiene già questa conversione. La 111 blocca i cambi di unità in uso.
  if p_patch - 'unit_price' <> '{}'::jsonb then
    update public.ingredient_products set
      name = coalesce(btrim(p_patch->>'name'), name),
      sku = case when p_patch ? 'sku' then nullif(btrim(p_patch->>'sku'), '') else sku end,
      notes = case when p_patch ? 'notes' then nullif(btrim(p_patch->>'notes'), '') else notes end,
      unit = coalesce((p_patch->>'unit')::public.unit_of_measure, unit),
      supplier_id = case when p_patch ? 'supplier_id' then supplier else supplier_id end,
      vat_rate = case when p_patch ? 'vat_rate' then (p_patch->>'vat_rate')::numeric else vat_rate end
    where id = p_ingredient_product_id and organization_id = org
    returning * into strict product;
  end if;
  if price is null and had_price and product.unit_price is null then
    raise exception 'Per cambiare unità, indica il prezzo nella nuova unità di misura.' using errcode = 'P0042';
  end if;
  if price is not null and price is distinct from product.unit_price then
    perform public.record_ingredient_price(product.id, price, product.unit, 'manual');
  end if;
  return product.id;
exception when invalid_text_representation then
  raise exception 'Controlla l’unità di misura e il fornitore.' using errcode = 'P0042';
end $$;

revoke all on function public.edit_ingredient(uuid,timestamptz,jsonb) from public, anon;
grant execute on function public.edit_ingredient(uuid,timestamptz,jsonb) to authenticated;
commit;
