-- Un solo salvataggio per ricetta e ingredienti, anche durante l'importazione.
-- Restano attive le policy RLS e la verifica delle unità di replace_recipe_lines.
begin;
create function public.create_recipe_with_lines(p_org uuid, p_header jsonb, p_lines jsonb)
returns uuid language plpgsql security invoker set search_path = pg_catalog, public as $$
declare
  recipe uuid;
begin
  perform public.assert_org_writer('create_recipe_with_lines');
  if p_org is distinct from public.current_organization_id() then
    raise exception 'Pasticceria non disponibile.' using errcode = 'P0045';
  end if;
  if jsonb_typeof(p_lines) is distinct from 'array' or p_lines = '[]'::jsonb then
    raise exception 'Aggiungi almeno un ingrediente.' using errcode = 'P0042';
  end if;
  if exists (
    select from jsonb_array_elements(p_lines) x
    where jsonb_typeof(x->'quantity') is distinct from 'number'
      or (x->>'quantity')::numeric not between 0.0001 and 999999.9999
      or (x->>'quantity')::numeric <> round((x->>'quantity')::numeric, 4)
  ) then
    raise exception 'Controlla le quantità degli ingredienti. Usa al massimo quattro decimali.' using errcode = 'P0042';
  end if;
  insert into public.recipes (
    organization_id, name, category, emoji, base_portions, sell_price_per_portion, vat_rate, notes
  ) values (
    p_org, btrim(p_header->>'name'), nullif(p_header->>'category',''), nullif(p_header->>'emoji',''),
    (p_header->>'basePortions')::integer, (p_header->>'sellPricePerPortion')::numeric,
    (p_header->>'vatRate')::numeric, nullif(p_header->>'notes','')
  ) returning id into recipe;
  perform public.replace_recipe_lines(recipe, p_lines);
  return recipe;
end $$;
revoke all on function public.create_recipe_with_lines(uuid,jsonb,jsonb) from public, anon;
grant execute on function public.create_recipe_with_lines(uuid,jsonb,jsonb) to authenticated;
commit;
