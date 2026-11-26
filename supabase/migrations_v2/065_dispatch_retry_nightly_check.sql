-- =============================================================================
-- 065_dispatch_retry_nightly_check.sql  (ADR 004 + ADR 005, remediation UX U1)
--
-- A) retry_order_dispatch: «Riprova invio» su un ordine con invio FALLITO.
--    sent + failed → pending con NUOVO dispatch_id (ADR 004, opzione A: è un
--    nuovo invio dichiarato dello stesso ordine). Su pending/delivered/manual
--    non rispedisce. Il service riusa poi il percorso 063: email con il nuovo
--    id, poi record_order_dispatch (che chiude solo l'invio pendente).
--
-- B) last_reconciliation_check: ultima esecuzione della riconciliazione
--    notturna (055) e conteggio anomalie della SOLA org corrente. Non espone
--    reconciliation_runs (RLS senza policy: contiene i conteggi di tutte le org).
-- =============================================================================

-- ── A) Riprova invio ─────────────────────────────────────────────────────────
create or replace function public.retry_order_dispatch(p_order_id uuid)
returns table (dispatch_id uuid, should_dispatch boolean)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user    uuid := auth.uid();
  v_org     uuid;
  v_status  order_status;
  v_outcome text;
  v_disp    uuid;
begin
  if v_user is null then
    raise exception 'retry_order_dispatch: utente non autenticato' using errcode = 'P0001';
  end if;
  if public.current_org_role() is distinct from 'owner'
     and public.current_org_role() is distinct from 'baker' then
    raise exception 'Solo titolare o laboratorio possono ripetere l''invio.' using errcode = '42501';
  end if;

  select po.organization_id, po.status, po.dispatch_outcome, po.dispatch_id
    into v_org, v_status, v_outcome, v_disp
  from purchase_orders po where po.id = p_order_id for update;
  if v_org is null or v_org is distinct from current_organization_id() then
    raise exception 'Ordine non trovato.' using errcode = 'P0044';
  end if;

  -- invio in corso o interrotto: niente seconda email, stesso id
  if v_status = 'sent' and v_outcome = 'pending' then
    return query select v_disp, false;
    return;
  end if;

  if v_status <> 'sent' or v_outcome is distinct from 'failed' then
    raise exception 'Si può ripetere solo un invio non riuscito.' using errcode = 'P0040';
  end if;

  v_disp := gen_random_uuid();
  update purchase_orders
  set dispatch_outcome = 'pending', dispatch_id = v_disp
  where id = p_order_id;
  insert into order_status_history (purchase_order_id, from_status, to_status, changed_by, notes)
  values (p_order_id, 'sent', 'sent', v_user, 'Nuovo tentativo di invio');
  return query select v_disp, true;
end;
$$;
revoke all on function public.retry_order_dispatch(uuid) from public, anon;
grant execute on function public.retry_order_dispatch(uuid) to authenticated;
comment on function public.retry_order_dispatch(uuid) is
  'ADR 004: sent+failed → pending con nuovo dispatch_id (nuovo invio dichiarato). Su pending ritorna should_dispatch=false; altri esiti → P0040.';

-- ── B) Ultimo controllo notturno, solo per l'org corrente ────────────────────
create or replace function public.last_reconciliation_check()
returns table (ran_at timestamptz, org_anomalies integer)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_org  uuid := public.current_organization_id();
  v_run  record;
  v_key  text;
begin
  if auth.uid() is null or v_org is null then
    raise exception 'last_reconciliation_check: utente non autenticato' using errcode = 'P0001';
  end if;
  select r.ran_at as at, r.findings into v_run
  from reconciliation_runs r order by r.ran_at desc limit 1;
  if v_run is null then
    return;  -- nessuna esecuzione registrata
  end if;
  v_key := v_org::text;
  return query select
    v_run.at,
    coalesce((v_run.findings -> 'raw_ledger_drift'       ->> v_key)::int, 0)
  + coalesce((v_run.findings -> 'finished_goods_drift'   ->> v_key)::int, 0)
  + coalesce((v_run.findings -> 'movement_unit_mismatch' ->> v_key)::int, 0)
  + coalesce((v_run.findings -> 'level_unit_mismatch'    ->> v_key)::int, 0);
end;
$$;
revoke all on function public.last_reconciliation_check() from public, anon;
grant execute on function public.last_reconciliation_check() to authenticated;
comment on function public.last_reconciliation_check() is
  'ADR 005: data dell''ultima riconciliazione notturna e anomalie della SOLA org corrente. Nessun accesso a reconciliation_runs per i tenant.';
