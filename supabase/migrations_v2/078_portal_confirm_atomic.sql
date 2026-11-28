-- =============================================================================
-- 078_portal_confirm_atomic.sql — Chiusura P0, P6 (PRE_PUSH_REVIEW, portale: blocca 434b1f8)
--
-- La conferma dal portale era fatta dal service (modules/portal/service.ts) con
-- tre scritture separate del service role: UPDATE stato per id/stato, poi
-- storico, poi notifica, senza guardare quante righe l'UPDATE avesse cambiato.
-- Con due conferme in gara (doppio tap, due schede) storico e notifica si
-- duplicavano.
-- Ora una sola RPC, una transazione: lo stato passa da 'sent' a 'confirmed' SOLO
-- per l'ordine di QUELLA pasticceria e di QUEL fornitore; storico e notifica si
-- scrivono solo se la riga è davvero cambiata. Due conferme concorrenti: la
-- seconda attende il lock della riga, rivaluta la condizione e trova 0 righe →
-- P0040, nessuna scrittura.
-- Eseguibile SOLO dal service role: il portale non ha una sessione Supabase; il
-- token del portale (HMAC) lo verifica l'app prima di chiamarla.
-- =============================================================================

create or replace function public.portal_confirm_order(
  p_org           uuid,
  p_supplier      uuid,
  p_order         uuid,
  p_supplier_name text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id     uuid;
  v_status public.order_status;
  v_name   text := left(coalesce(nullif(trim(p_supplier_name), ''), 'Il fornitore'), 200);
begin
  update public.purchase_orders
     set status = 'confirmed'
   where id = p_order
     and organization_id = p_org
     and supplier_id = p_supplier
     and status = 'sent'
  returning id into v_id;

  if v_id is null then
    select status into v_status
    from public.purchase_orders
    where id = p_order and organization_id = p_org and supplier_id = p_supplier;
    if v_status is null then
      raise exception 'Ordine non trovato.' using errcode = 'P0044';
    elsif v_status = 'confirmed' then
      raise exception 'Ordine già confermato.' using errcode = 'P0040';
    else
      raise exception 'L''ordine non è in attesa di conferma.' using errcode = 'P0040';
    end if;
  end if;

  insert into public.order_status_history (purchase_order_id, from_status, to_status, changed_by, notes)
  values (p_order, 'sent', 'confirmed', null, 'Confermato dal fornitore ' || v_name || ' via portale');

  insert into public.notifications (organization_id, type, title, message, href)
  values (
    p_org, 'info',
    v_name || ' ha confermato un ordine',
    'Ordine del ' || to_char(now() at time zone 'Europe/Rome', 'DD/MM/YYYY') || ' confermato dal portale fornitore.',
    '/orders/' || p_order::text
  );
end;
$$;
revoke all on function public.portal_confirm_order(uuid, uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.portal_confirm_order(uuid, uuid, uuid, text) to service_role;
comment on function public.portal_confirm_order(uuid, uuid, uuid, text) is
  'P6 (078): conferma dal portale fornitore in una transazione (stato sent→confirmed per org+fornitore, poi storico e notifica solo se la riga è cambiata). Solo service role.';
