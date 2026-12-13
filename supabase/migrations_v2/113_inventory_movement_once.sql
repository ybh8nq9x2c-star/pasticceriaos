-- F14. La chiave identifica un invio del modulo. L'operazione sul registro
-- resta quella della 092, compresi conversioni, lock, permessi e gestione lotti.
begin;
create function public.record_inventory_movement_once(
  p_request_key uuid,
  p_ingredient_product_id uuid,
  p_movement_type public.movement_type,
  p_quantity_delta numeric,
  p_unit public.unit_of_measure,
  p_notes text default null,
  p_reference_type text default null,
  p_reference_id uuid default null
) returns uuid language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  org uuid := public.current_organization_id();
  fingerprint text;
  previous jsonb;
  movement uuid;
begin
  perform public.assert_org_writer('record_inventory_movement_once');
  if p_request_key is null or org is null then
    raise exception 'Manca la chiave del movimento o la pasticceria.' using errcode = 'P0042';
  end if;
  fingerprint := md5(jsonb_build_array(auth.uid(), p_ingredient_product_id, p_movement_type,
      trim_scale(p_quantity_delta), p_unit, p_notes, p_reference_type, p_reference_id)::text);
  previous := public.command_replay(org,p_request_key,'inventory.movement',fingerprint);
  if previous is not null then return (previous->>'movement_id')::uuid; end if;
  movement := public.record_inventory_movement(p_ingredient_product_id,p_movement_type,
    p_quantity_delta,p_unit,p_notes,p_reference_type,p_reference_id);
  perform public.command_store(org,p_request_key,'inventory.movement',fingerprint,jsonb_build_object('movement_id',movement));
  return movement;
end $$;
revoke all on function public.record_inventory_movement_once(uuid,uuid,public.movement_type,numeric,public.unit_of_measure,text,text,uuid) from public, anon;
grant execute on function public.record_inventory_movement_once(uuid,uuid,public.movement_type,numeric,public.unit_of_measure,text,text,uuid) to authenticated;
commit;
