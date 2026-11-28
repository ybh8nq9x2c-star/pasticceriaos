-- =============================================================================
-- 077_counter_close_integrity.sql — Chiusura P0, P5 (PRE_PUSH_REVIEW, 072, blocca 4feb183)
--
-- close_counter_batch (072), stesse firme e stesso esito per riga, tre correzioni:
-- 1. REPLAY CON CONTENUTO. La chiave di riga trovata bastava a dire «replayed»
--    anche se il movimento registrato era di un altro prodotto o di un'altra
--    quantità. Ora: stesso prodotto e stessa quantità ⇒ replayed; altrimenti la
--    riga fallisce con P0052 («già registrata con un conteggio diverso»).
-- 2. CONTEGGI SIMULTANEI. Due dispositivi generano chiavi diverse per lo stesso
--    conteggio: scaricavano l'invenduto due volte. Ora la riga può portare
--    `expected_balance` (il saldo del banco che chi ha contato aveva davanti):
--    sotto il lock della proiezione finished_goods_levels la RPC lo confronta con
--    il saldo attuale; se nel frattempo è cambiato (l'altro dispositivo, una
--    vendita) la riga fallisce con P0053 e non scrive. Un ritentativo IDENTICO
--    (stessa chiave, stesso contenuto) resta «replayed» anche a saldo cambiato:
--    il confronto del saldo vale solo per una riga non ancora registrata.
-- 3. ORDINE DEI LOCK. Le righe si elaborano in ordine di prodotto (poi chiave),
--    non nell'ordine del chiamante: due chiusure sovrapposte prendono i lock
--    nello stesso ordine e non si aspettano a vicenda in cerchio.
-- Senza `expected_balance` il comportamento è quello della 072 (compatibilità);
-- l'app lo manda sempre.
-- =============================================================================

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
  v_user     uuid := auth.uid();
  v_org      uuid := public.current_organization_id();
  v_role     org_role;
  v_line     jsonb;
  v_key      uuid;
  v_recipe   uuid;
  v_qty      numeric;
  v_expected numeric;
  v_balance  numeric;
  v_id       uuid;
  v_prev     record;
  v_out      jsonb := '[]'::jsonb;
  v_notes    text := coalesce(nullif(trim(p_notes), ''), 'Chiusura banco');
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

  -- 3. ordine stabile dei lock: per prodotto, poi per chiave
  for v_line in
    select value from jsonb_array_elements(p_lines)
    order by value->>'recipe_id', value->>'key'
  loop
    v_key := null; v_recipe := null; v_qty := null; v_expected := null; v_id := null;
    begin
      v_key      := (v_line->>'key')::uuid;
      v_recipe   := (v_line->>'recipe_id')::uuid;
      v_qty      := (v_line->>'quantity')::numeric;
      v_expected := (v_line->>'expected_balance')::numeric;
      if v_key is null or v_recipe is null or v_qty is null then
        raise exception 'Riga incompleta.' using errcode = 'P0042';
      end if;
      if v_qty = 'NaN'::numeric or v_qty < 0 or v_qty > 100000
         or (v_expected is not null and v_expected = 'NaN'::numeric) then
        raise exception 'La quantità di invenduto non può essere negativa.' using errcode = 'P0042';
      end if;
      if not exists (select 1 from recipes where id = v_recipe and organization_id = v_org) then
        raise exception 'Prodotto non trovato in questa organizzazione.' using errcode = 'P0045';
      end if;

      -- 1. ritentativo: stessa chiave ⇒ deve essere lo stesso movimento
      perform pg_advisory_xact_lock(hashtextextended('counter_close:' || v_org::text || ':' || v_key::text, 0));
      select id, recipe_id, quantity_delta into v_prev
      from finished_goods_movements
      where organization_id = v_org and request_key = v_key;
      if found then
        if v_prev.recipe_id = v_recipe and -v_prev.quantity_delta = v_qty then
          v_out := v_out || jsonb_build_object('key', v_key, 'recipe_id', v_recipe, 'status', 'replayed', 'movement_id', v_prev.id);
          continue;
        end if;
        raise exception 'Questa riga è già stata registrata con un conteggio diverso: ricarica la pagina e ricontrolla.'
          using errcode = 'P0052';
      end if;

      if v_qty = 0 then
        v_out := v_out || jsonb_build_object('key', v_key, 'recipe_id', v_recipe, 'status', 'none');
        continue;
      end if;

      -- 2. saldo visto da chi ha contato, confrontato sotto lock
      select current_quantity into v_balance
      from finished_goods_levels
      where organization_id = v_org and recipe_id = v_recipe
      for update;
      v_balance := coalesce(v_balance, 0);
      if v_expected is not null and v_balance <> v_expected then
        raise exception 'Il banco di questo prodotto è cambiato dal conteggio (registrato ora: %): ricarica e ricontrolla.',
          trim(to_char(v_balance, 'FM999999990.###'))
          using errcode = 'P0053';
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
  'V7 (072, P5 077): chiusura banco multi-prodotto. Righe {key, recipe_id, quantity ≥ 0, expected_balance?}; esito per riga recorded / none / replayed / failed. Replay solo a contenuto identico (P0052); saldo confrontato sotto lock (P0053); lock in ordine di prodotto. Viewer escluso.';
