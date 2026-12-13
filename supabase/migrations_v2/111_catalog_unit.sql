-- Il registro somma le quantità nell'unità dell'ingrediente. Cambiarne solo
-- l'etichetta renderebbe incoerenti anche i saldi oggi pari a zero.
begin;
create function public.guard_catalog_unit() returns trigger
language plpgsql security definer set search_path = pg_catalog, public as $$
begin
  if exists (select from public.inventory_movements where ingredient_product_id = old.id)
     or exists (select from public.inventory_levels where ingredient_product_id = old.id)
     or exists (select from public.ingredient_batches where ingredient_product_id = old.id)
     or exists (select from public.recipe_ingredients where ingredient_product_id = old.id)
     or exists (select from public.order_line_items where ingredient_product_id = old.id)
     or exists (select from public.purchase_receipt_lines where product_id = old.id) then
    raise exception 'Unità già in uso in magazzino, ricette, ordini o ricevimenti. Mantieni l’unità originale o crea un nuovo ingrediente.' using errcode = 'P0333';
  end if;
  return new;
end $$;
revoke all on function public.guard_catalog_unit() from public, anon, authenticated;
create trigger catalog_unit_in_use before update of unit on public.ingredient_products
  for each row when (old.unit is distinct from new.unit) execute function public.guard_catalog_unit();

-- Se il primo movimento arriva insieme al cambio di unità, chi aspetta
-- il lock ricontrolla l'unità effettiva prima di aggiornare la proiezione.
create function public.guard_movement_unit() returns trigger
language plpgsql security definer set search_path = pg_catalog, public as $$
declare u public.unit_of_measure;
begin
  select unit into u from public.ingredient_products
    where id = new.ingredient_product_id and organization_id = new.organization_id for share;
  if not found then
    raise exception 'Ingrediente non disponibile.' using errcode = 'P0045';
  end if;
  if u is distinct from new.unit then
    raise exception 'L’unità del movimento non corrisponde a quella dell’ingrediente. Rileggi la scheda.' using errcode = 'P0333';
  end if;
  return new;
end $$;
revoke all on function public.guard_movement_unit() from public, anon, authenticated;
create trigger movement_unit_matches before insert on public.inventory_movements
  for each row execute function public.guard_movement_unit();
commit;
