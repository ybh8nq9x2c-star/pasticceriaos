begin;
drop function public.record_inventory_movement_once(uuid,uuid,public.movement_type,numeric,public.unit_of_measure,text,text,uuid);
commit;
