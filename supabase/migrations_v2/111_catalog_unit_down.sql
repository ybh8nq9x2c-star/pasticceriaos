begin;
drop trigger movement_unit_matches on public.inventory_movements;
drop function public.guard_movement_unit();
drop trigger catalog_unit_in_use on public.ingredient_products;
drop function public.guard_catalog_unit();
commit;
