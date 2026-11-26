-- =============================================================================
-- 067_request_key_plan_booking.sql  (V5 — ADR 008)
--
-- Chiave di richiesta (idempotenza del RITENTATIVO) per:
--   * save_production_plan  — prima: il retry dopo una risposta persa urtava
--     UNIQUE(org, plan_date) («data già occupata») anche se il piano era salvato;
--   * create_customer_order — prima: il retry creava una SECONDA prenotazione.
--
-- Additiva: colonna nullable + indice univoco parziale + overload con
-- p_request_key che restituisce {id, replayed}. Le firme 063 restano invariate
-- (compatibilità durante il deploy). Semantica di dominio invariata (ADR 008).
-- =============================================================================

alter table production_plans add column if not exists request_key uuid;
alter table customer_orders  add column if not exists request_key uuid;
comment on column production_plans.request_key is
  'Chiave della richiesta che ha creato il piano (067, ADR 008): un ritentativo con la stessa chiave non crea un secondo piano.';
comment on column customer_orders.request_key is
  'Chiave della richiesta che ha creato la prenotazione (067, ADR 008): un ritentativo con la stessa chiave restituisce la stessa prenotazione.';

create unique index if not exists production_plans_request_key_uq
  on production_plans (organization_id, request_key) where request_key is not null;
create unique index if not exists customer_orders_request_key_uq
  on customer_orders (organization_id, request_key) where request_key is not null;

-- ── piano: overload con chiave ───────────────────────────────────────────────
create or replace function public.save_production_plan(
  p_plan_id     uuid,
  p_plan_date   date,
  p_notes       text,
  p_items       jsonb,
  p_request_key uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_org      uuid := public.current_organization_id();
  v_existing uuid;
  v_status   plan_status;
  v_id       uuid;
begin
  if auth.uid() is null then
    raise exception 'save_production_plan: utente non autenticato' using errcode = 'P0001';
  end if;

  -- la chiave conta solo per la CREAZIONE (p_plan_id nullo): la modifica di un
  -- piano esistente è già ripetibile (sostituisce testata e righe).
  if p_plan_id is null and p_request_key is not null then
    perform pg_advisory_xact_lock(hashtextextended('plan_req:' || coalesce(v_org::text, '') || ':' || p_request_key::text, 0));
    select id, status into v_existing, v_status
    from production_plans
    where organization_id = v_org and request_key = p_request_key;
    if v_existing is not null then
      -- ritentativo: nessun nuovo piano. In bozza = modifica di quel piano
      -- (regole 063, P0047 compreso); altrimenti non si tocca.
      if v_status = 'draft' then
        perform public.save_production_plan(v_existing, p_plan_date, p_notes, p_items);
      end if;
      return jsonb_build_object('id', v_existing, 'replayed', true, 'status', v_status);
    end if;
  end if;

  v_id := public.save_production_plan(p_plan_id, p_plan_date, p_notes, p_items);
  if p_plan_id is null and p_request_key is not null then
    update production_plans set request_key = p_request_key where id = v_id;
  end if;
  return jsonb_build_object('id', v_id, 'replayed', false);
end;
$$;
revoke all on function public.save_production_plan(uuid, date, text, jsonb, uuid) from public, anon;
grant execute on function public.save_production_plan(uuid, date, text, jsonb, uuid) to authenticated;
comment on function public.save_production_plan(uuid, date, text, jsonb, uuid) is
  'ADR 008 (067): save_production_plan con chiave di richiesta. Stessa chiave ⇒ nessun secondo piano: in bozza i dati si applicano come modifica, altrimenti il piano non si tocca. Ritorna {id, replayed}.';

-- ── prenotazione: overload con chiave ────────────────────────────────────────
create or replace function public.create_customer_order(
  p_customer_name  text,
  p_customer_phone text,
  p_customer_email text,
  p_pickup_date    date,
  p_pickup_time    time,
  p_notes          text,
  p_deposit_paid   numeric,
  p_items          jsonb,
  p_request_key    uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_org      uuid := public.current_organization_id();
  v_existing uuid;
  v_id       uuid;
begin
  if auth.uid() is null then
    raise exception 'create_customer_order: utente non autenticato' using errcode = 'P0001';
  end if;

  if p_request_key is not null then
    perform pg_advisory_xact_lock(hashtextextended('booking_req:' || coalesce(v_org::text, '') || ':' || p_request_key::text, 0));
    select id into v_existing
    from customer_orders
    where organization_id = v_org and request_key = p_request_key;
    if v_existing is not null then
      -- ritentativo: la prenotazione esiste già, NON si modifica (può essere avanzata).
      return jsonb_build_object('id', v_existing, 'replayed', true);
    end if;
  end if;

  v_id := public.create_customer_order(
    p_customer_name, p_customer_phone, p_customer_email, p_pickup_date, p_pickup_time,
    p_notes, p_deposit_paid, p_items);
  if p_request_key is not null then
    update customer_orders set request_key = p_request_key where id = v_id;
  end if;
  return jsonb_build_object('id', v_id, 'replayed', false);
end;
$$;
revoke all on function public.create_customer_order(text, text, text, date, time, text, numeric, jsonb, uuid) from public, anon;
grant execute on function public.create_customer_order(text, text, text, date, time, text, numeric, jsonb, uuid) to authenticated;
comment on function public.create_customer_order(text, text, text, date, time, text, numeric, jsonb, uuid) is
  'ADR 008 (067): prenotazione con chiave di richiesta. Stessa chiave ⇒ stessa prenotazione, non modificata. Ritorna {id, replayed}.';
