-- =============================================================================
-- 072_counter_close_batch.sql  (V7 — chiusura banco multi-prodotto, tavola
-- «Invenduto-telefono» approvata nel firm-off S3)
--
-- «Conta quello che resta. Un'unica conferma per tutti i prodotti», poi
-- «esito per riga (dopo la conferma)» con «Non riuscito · riprova» sulla sola
-- riga fallita. Due conseguenze tecniche, nessuna regola di dominio nuova:
--
--   1. ESITO PER RIGA: ogni riga gira in un proprio blocco con EXCEPTION
--      (sottotransazione). Una riga rifiutata (prodotto di un'altra org,
--      quantità non valida, vincolo) non annulla le altre: l'utente riprova
--      solo quella. Il ruolo si controlla UNA volta, prima di tutto
--      (viewer ⇒ nessuna riga, errore come la RPC singola 059).
--   2. RIPROVA SENZA DOPPIONI (stesso schema dell'ADR 008, 067): ogni riga
--      porta una chiave stabile `key` (uuid generato dal client una volta per
--      riga e conservato nella bozza). Colonna `request_key` nullable su
--      finished_goods_movements + indice univoco parziale per org. Stessa
--      chiave ⇒ «replayed», nessun secondo scarico.
--
-- Semantica invariata: una riga con quantità > 0 scrive UN movimento 'waste'
-- negativo (come record_finished_goods_waste, 059); quantità 0 = «nessuno
-- scarto», nessun movimento. Il ledger resta append-only, la proiezione
-- finished_goods_levels la aggiorna il trigger. Le materie prime non c'entrano.
--
-- Additiva e reversibile (rollback in fondo). La RPC singola 059 resta.
-- =============================================================================

alter table finished_goods_movements add column if not exists request_key uuid;
comment on column finished_goods_movements.request_key is
  'Chiave della riga di chiusura banco che ha scritto il movimento (072): un ritentativo con la stessa chiave non scarica di nuovo.';

create unique index if not exists finished_goods_movements_request_key_uq
  on finished_goods_movements (organization_id, request_key) where request_key is not null;

create or replace function public.close_counter_batch(
  p_lines jsonb,
  p_notes text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user   uuid := auth.uid();
  v_org    uuid := public.current_organization_id();
  v_role   org_role;
  v_line   jsonb;
  v_key    uuid;
  v_recipe uuid;
  v_qty    numeric;
  v_id     uuid;
  v_out    jsonb := '[]'::jsonb;
  v_notes  text := coalesce(nullif(trim(p_notes), ''), 'Chiusura banco');
begin
  if v_user is null then
    raise exception 'close_counter_batch: utente non autenticato' using errcode = 'P0001';
  end if;
  if v_org is null then
    raise exception 'close_counter_batch: nessuna organizzazione per l''utente' using errcode = 'P0043';
  end if;
  v_role := public.current_org_role();
  if v_role is null or v_role = 'viewer' then
    raise exception 'Non hai i permessi per registrare l''invenduto (ruolo in sola lettura).' using errcode = 'P0050';
  end if;
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'Nessun prodotto da chiudere.' using errcode = 'P0042';
  end if;
  if jsonb_array_length(p_lines) > 200 then
    raise exception 'Troppi prodotti in una chiusura (massimo 200).' using errcode = 'P0042';
  end if;

  for v_line in select value from jsonb_array_elements(p_lines)
  loop
    v_key := null; v_recipe := null; v_qty := null; v_id := null;
    begin
      v_key    := (v_line->>'key')::uuid;
      v_recipe := (v_line->>'recipe_id')::uuid;
      v_qty    := (v_line->>'quantity')::numeric;
      if v_key is null or v_recipe is null or v_qty is null then
        raise exception 'Riga incompleta.' using errcode = 'P0042';
      end if;
      if v_qty < 0 or v_qty > 100000 then
        raise exception 'La quantità di invenduto non può essere negativa.' using errcode = 'P0042';
      end if;
      if not exists (select 1 from recipes where id = v_recipe and organization_id = v_org) then
        raise exception 'Prodotto non trovato in questa organizzazione.' using errcode = 'P0045';
      end if;

      -- ritentativo: la riga è già stata scaricata con questa chiave
      perform pg_advisory_xact_lock(hashtextextended('counter_close:' || v_org::text || ':' || v_key::text, 0));
      select id into v_id from finished_goods_movements
      where organization_id = v_org and request_key = v_key;
      if v_id is not null then
        v_out := v_out || jsonb_build_object('key', v_key, 'recipe_id', v_recipe, 'status', 'replayed', 'movement_id', v_id);
        continue;
      end if;

      if v_qty = 0 then
        v_out := v_out || jsonb_build_object('key', v_key, 'recipe_id', v_recipe, 'status', 'none');
        continue;
      end if;

      insert into finished_goods_movements (
        organization_id, recipe_id, movement_type, quantity_delta, reference_type, performed_by, notes, request_key
      ) values (
        v_org, v_recipe, 'waste', -v_qty, 'manual', v_user, v_notes, v_key
      )
      returning id into v_id;
      v_out := v_out || jsonb_build_object('key', v_key, 'recipe_id', v_recipe, 'status', 'recorded', 'movement_id', v_id);
    exception when others then
      -- la sottotransazione della riga è annullata, le altre restano
      v_out := v_out || jsonb_build_object(
        'key', v_key, 'recipe_id', v_recipe, 'status', 'failed',
        'code', sqlstate,
        'message', case when sqlstate like 'P0%' then sqlerrm else 'Errore nel registrare questa riga.' end
      );
    end;
  end loop;

  return v_out;
end;
$$;
revoke all on function public.close_counter_batch(jsonb, text) from public, anon;
grant execute on function public.close_counter_batch(jsonb, text) to authenticated;

comment on function public.close_counter_batch(jsonb, text) is
  'V7 (072): chiusura banco multi-prodotto. Righe {key uuid, recipe_id uuid, quantity ≥ 0}; esito per riga recorded / none / replayed / failed (sottotransazione per riga). Viewer escluso. Stessa chiave ⇒ nessun secondo scarico.';

-- =============================================================================
-- Rollback (manuale):
--   drop function if exists public.close_counter_batch(jsonb, text);
--   drop index if exists finished_goods_movements_request_key_uq;
--   alter table finished_goods_movements drop column if exists request_key;
-- =============================================================================
