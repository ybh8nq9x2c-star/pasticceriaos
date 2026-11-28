-- =============================================================================
-- 080_posted_rows_identity_guards.sql — Chiusura P0 · round 2, P1 (P0_SPOTCHECK.md §P1)
--
-- 1. assert_org_writer(): contratto uniforme. Prima la guardia ritornava senza
--    errore se mancava l'organizzazione e ogni writer rispondeva col proprio
--    codice (dispatch P0044, scarto bozza P0001). Ora:
--      non autenticato  → P0001
--      senza org        → P0043
--      viewer / ruolo ∅ → P0050
--    Stessa firma: i 10 writer della 074 la chiamano già come prima istruzione.
-- 2. Righe di ricevimento già contabilizzate (qty_posted > 0): product_id, unit e
--    order_line_item_id sono l'identità del carico registrato e non cambiano più,
--    da NESSUN writer. Unica eccezione: il collegamento null → riga d'ordine
--    scritto dalla conferma (definer, 068) quando l'abbinamento è univoco.
--    Prima il trigger 074 proteggeva solo contatore e riferimento al ricevimento.
-- 3. Righe e testata del piano di produzione:
--    • scrittura diretta del client: viewer escluso (P0050) su piano e righe;
--    • riga con infornate già contabilizzate (posted_batch_count > 0): ricetta e
--      piano immutabili da qualunque writer; la riga non si elimina da client.
--      save_production_plan (definer) sostituisce le righe riportando il
--      contatore sulla stessa ricetta (063), quindi non è toccato.
-- Errori: P0001 · P0043 · P0050 · P0051 (identità di una riga contabilizzata).
-- =============================================================================

-- ── 1. helper con contratto uniforme ─────────────────────────────────────────
create or replace function public.assert_org_writer(p_action text)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'Utente non autenticato.' using errcode = 'P0001', detail = p_action;
  end if;
  if public.current_organization_id() is null then
    raise exception 'Nessuna organizzazione attiva per questo utente.' using errcode = 'P0043', detail = p_action;
  end if;
  if coalesce(public.current_org_role()::text, 'viewer') = 'viewer' then
    raise exception 'Non hai i permessi per questa operazione (ruolo in sola lettura).'
      using errcode = 'P0050', detail = p_action;
  end if;
end;
$$;
revoke all on function public.assert_org_writer(text) from public, anon;
grant execute on function public.assert_org_writer(text) to authenticated;

-- ── 2. ricevimenti: identità della riga contabilizzata ───────────────────────
create or replace function public.fn_receipt_line_posted_identity_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if old.qty_posted > 0 then
    if new.product_id is distinct from old.product_id
       or new.unit is distinct from old.unit then
      raise exception 'Questa riga ha già quantità contabilizzate a magazzino: non può cambiare prodotto o unità. Usa una rettifica.'
        using errcode = 'P0051';
    end if;
    if new.order_line_item_id is distinct from old.order_line_item_id
       and not (old.order_line_item_id is null and not public.is_direct_client_write()) then
      raise exception 'Questa riga ha già quantità contabilizzate a magazzino: non può cambiare riga d''ordine.'
        using errcode = 'P0051';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.fn_receipt_line_posted_identity_guard() from public, anon, authenticated;

drop trigger if exists trg_receipt_line_posted_identity_guard on purchase_receipt_lines;
create trigger trg_receipt_line_posted_identity_guard
  before update of product_id, unit, order_line_item_id on purchase_receipt_lines
  for each row execute function public.fn_receipt_line_posted_identity_guard();

-- ── 3. piano di produzione ───────────────────────────────────────────────────
create or replace function public.fn_plan_client_write_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  -- identità della riga contabilizzata: vale per ogni writer
  if tg_table_name = 'production_plan_items' and tg_op = 'UPDATE' then
    if old.posted_batch_count > 0
       and (new.recipe_id is distinct from old.recipe_id
            or new.production_plan_id is distinct from old.production_plan_id) then
      raise exception 'Questa riga ha già infornate registrate a magazzino: la ricetta non si cambia più.'
        using errcode = 'P0051';
    end if;
  end if;

  if not public.is_direct_client_write() then
    return coalesce(new, old);
  end if;
  if coalesce(public.current_org_role()::text, 'viewer') = 'viewer' then
    raise exception 'Non hai i permessi per modificare la produzione (ruolo in sola lettura).' using errcode = 'P0050';
  end if;
  if tg_table_name = 'production_plan_items' and tg_op = 'DELETE' then
    if old.posted_batch_count > 0 then
      raise exception 'Questa riga ha già infornate registrate a magazzino: non si elimina.' using errcode = 'P0051';
    end if;
  end if;
  return coalesce(new, old);
end;
$$;
revoke all on function public.fn_plan_client_write_guard() from public, anon, authenticated;

drop trigger if exists trg_plan_item_client_write_guard on production_plan_items;
create trigger trg_plan_item_client_write_guard
  before insert or update or delete on production_plan_items
  for each row execute function public.fn_plan_client_write_guard();
drop trigger if exists trg_plan_client_write_guard on production_plans;
create trigger trg_plan_client_write_guard
  before insert or update or delete on production_plans
  for each row execute function public.fn_plan_client_write_guard();

-- Rollback:
--   riapplicare assert_org_writer dalla 074;
--   drop trigger trg_receipt_line_posted_identity_guard on purchase_receipt_lines;
--   drop trigger trg_plan_item_client_write_guard on production_plan_items;
--   drop trigger trg_plan_client_write_guard on production_plans;
--   drop function public.fn_receipt_line_posted_identity_guard(), public.fn_plan_client_write_guard();
