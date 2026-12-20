-- 158. Parametri del canale e dei ritiri nel corpo POST. Nessun nuovo diritto sulle tabelle.
-- VOLATILE impedisce GET/HEAD in PostgREST. Anche il metodo effettivo è verificato.
-- Le prime tre RPC usano lo stesso ruolo del repository del canale.
-- Le altre mantengono JWT della persona, policy RLS e trigger del gestionale.
begin;
set local lock_timeout = '2s';

create function public.channel_sender_lookup(p_channel text, p_sender text, p_phone text, p_revoked boolean)
returns jsonb language plpgsql volatile security invoker set search_path = '' as $$
declare
  wanted text := case when p_revoked then 'revoked' else 'active' end;
  hit jsonb;
begin
  if current_setting('request.method', true) is distinct from 'POST'
     or current_setting('role', true) is distinct from 'service_role' then
    raise insufficient_privilege using message = 'Accesso non consentito';
  end if;
  if p_channel not in ('telegram','web','whatsapp') or p_revoked is null then return null; end if;
  -- Precedenza dell'identità di canale. Il numero è un ripiego esclusivo di WhatsApp.
  if nullif(p_sender, '') is not null then
    select to_jsonb(l) into hit from public.whatsapp_links l
      where l.channel = p_channel and l.status = wanted and l.wa_user_id = p_sender
      order by l.revoked_at desc limit 1;
  end if;
  if hit is null and p_channel = 'whatsapp' and nullif(p_phone, '') is not null then
    select to_jsonb(l) into hit from public.whatsapp_links l
      where l.channel = 'whatsapp' and l.status = wanted and l.wa_phone = p_phone
      order by l.revoked_at desc limit 1;
  end if;
  return hit;
end;
$$;
revoke all on function public.channel_sender_lookup(text, text, text, boolean) from public, anon, authenticated, service_role;
grant execute on function public.channel_sender_lookup(text, text, text, boolean) to service_role;

create function public.channel_delivery_lookup(p_delivery text)
returns jsonb language plpgsql volatile security invoker set search_path = '' as $$
begin
  if current_setting('request.method', true) is distinct from 'POST'
     or current_setting('role', true) is distinct from 'service_role' then
    raise insufficient_privilege using message = 'Accesso non consentito';
  end if;
  return (select to_jsonb(e) from public.whatsapp_events e where e.wamid = p_delivery);
end;
$$;
revoke all on function public.channel_delivery_lookup(text) from public, anon, authenticated, service_role;
grant execute on function public.channel_delivery_lookup(text) to service_role;

create function public.channel_media_lookup(p_link uuid, p_digest text)
returns jsonb language plpgsql volatile security invoker set search_path = '' as $$
begin
  if current_setting('request.method', true) is distinct from 'POST'
     or current_setting('role', true) is distinct from 'service_role' then
    raise insufficient_privilege using message = 'Accesso non consentito';
  end if;
  return (select to_jsonb(e) from public.whatsapp_events e
    where e.link_id = p_link and e.media_sha256 = p_digest and e.transcript_status in ('leggibile','parziale')
    order by e.created_at desc limit 1);
end;
$$;
revoke all on function public.channel_media_lookup(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.channel_media_lookup(uuid, text) to service_role;

create function public.pickup_open_by_item(p_org uuid, p_description text)
returns jsonb language plpgsql volatile security invoker set search_path = '' as $$
begin
  if current_setting('request.method', true) is distinct from 'POST'
     or current_setting('role', true) is distinct from 'authenticated' then
    raise insufficient_privilege using message = 'Accesso non consentito';
  end if;
  -- Solo righe corrispondenti come nella precedente relazione !inner.
  return (select coalesce(jsonb_agg(q.item order by q.pickup_date, q.id), '[]'::jsonb) from (
    select o.id, o.pickup_date, to_jsonb(o) || jsonb_build_object('customer_order_items', m.items) as item
      from public.customer_orders o
      cross join lateral (
        select jsonb_agg(to_jsonb(i) || jsonb_build_object('recipes', jsonb_build_object('name', r.name))) as items
          from public.customer_order_items i left join public.recipes r on r.id = i.recipe_id
         where i.customer_order_id = o.id and lower(i.description) = lower(p_description)
      ) m
     where o.organization_id = p_org and o.status not in ('delivered', 'cancelled') and m.items is not null
     order by o.pickup_date, o.id limit 4
  ) q);
end;
$$;
revoke all on function public.pickup_open_by_item(uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.pickup_open_by_item(uuid, text) to authenticated;

create function public.pickup_reschedule_if_current(p_org uuid, p_order uuid, p_name text, p_date date, p_status text, p_previous time, p_time time)
returns boolean language plpgsql volatile security invoker set search_path = '' as $$
begin
  if current_setting('request.method', true) is distinct from 'POST'
     or current_setting('role', true) is distinct from 'authenticated' then
    raise insufficient_privilege using message = 'Accesso non consentito';
  end if;
  -- Confronto atomico sulla riga visibile al chiamante, inclusi nome e orario precedente.
  update public.customer_orders set pickup_time = p_time
    where organization_id = p_org and id = p_order and customer_name = p_name and pickup_date = p_date
      and status::text = p_status and pickup_time is not distinct from p_previous;
  return found;
end;
$$;
revoke all on function public.pickup_reschedule_if_current(uuid, uuid, text, date, text, time, time) from public, anon, authenticated, service_role;
grant execute on function public.pickup_reschedule_if_current(uuid, uuid, text, date, text, time, time) to authenticated;

-- Il canale riusa gli stessi lettori di documenti usati dal gestionale.
create function public.document_file_lookup(p_org uuid, p_digest text, p_uploader uuid)
returns jsonb language plpgsql volatile security invoker set search_path = '' as $$
begin
  if current_setting('request.method', true) is distinct from 'POST'
     or current_setting('role', true) is distinct from 'authenticated' then
    raise insufficient_privilege using message = 'Accesso non consentito';
  end if;
  -- Unicità di sede e impronta garantita da uq_cd_org_sha (091).
  return (select jsonb_build_object('id', d.id, 'document_type', d.document_type,
            'document_status', d.document_status, 'document_number', d.document_number,
            'document_date', d.document_date, 'purchase_order_id', d.purchase_order_id,
            'storage_path', d.storage_path, 'content_sha256', d.content_sha256,
            'marketplace_order_id', d.marketplace_order_id)
          from public.commercial_documents d
          where d.organization_id = p_org and d.content_sha256 = p_digest
            and (p_uploader is null or d.uploaded_by_org_id = p_uploader));
end;
$$;
revoke all on function public.document_file_lookup(uuid, text, uuid) from public, anon, authenticated, service_role;
grant execute on function public.document_file_lookup(uuid, text, uuid) to authenticated;

create function public.receipt_reference_lookup(p_org uuid, p_number text, p_supplier uuid, p_date date, p_receipts boolean)
returns jsonb language plpgsql volatile security invoker set search_path = '' as $$
begin
  if current_setting('request.method', true) is distinct from 'POST'
     or current_setting('role', true) is distinct from 'authenticated' then
    raise insufficient_privilege using message = 'Accesso non consentito';
  end if;
  if p_receipts then
    return (select coalesce(jsonb_agg(q.id order by q.created_at desc), '[]'::jsonb) from (
      select r.id, r.created_at from public.purchase_receipts r
      where r.organization_id = p_org and r.ddt_number ilike p_number and r.source_document_id is not null
        and r.status in ('draft','expected','partial','discrepancy')
      order by r.created_at desc limit 3
    ) q);
  end if;
  if (p_supplier is null) <> (p_date is null) then return '[]'::jsonb; end if;
  return (select coalesce(jsonb_agg(q.id order by q.created_at), '[]'::jsonb) from (
    select d.id, d.created_at from public.commercial_documents d
    where d.organization_id = p_org and d.document_type = 'delivery_note' and d.document_number ilike p_number
      and (p_supplier is null or (d.supplier_id = p_supplier and d.document_date = p_date))
    order by d.created_at limit 5
  ) q);
end;
$$;
revoke all on function public.receipt_reference_lookup(uuid, text, uuid, date, boolean) from public, anon, authenticated, service_role;
grant execute on function public.receipt_reference_lookup(uuid, text, uuid, date, boolean) to authenticated;

notify pgrst, 'reload schema';
commit;
