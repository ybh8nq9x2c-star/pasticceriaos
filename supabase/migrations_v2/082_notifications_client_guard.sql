-- =============================================================================
-- 082_notifications_client_guard.sql — Chiusura P0 · round 2, P7 (P0_SPOTCHECK.md §P7)
--
-- La policy `notifications_mark_read` (032) autorizza l'UPDATE per organizzazione
-- senza limitarlo al campo `read`, e i grant Supabase danno UPDATE di tabella ad
-- `authenticated`. Con la 079 la stessa scrittura diretta poteva cambiare
-- `dedup_key` di una notifica del proprio tenant e rompere la deduplica del job
-- (nuova notifica ed email nello stesso giorno), o riscrivere titolo e testo.
--
-- Come in 058 (inventory_levels: solo min_threshold):
--   1. grant di colonna: il client aggiorna SOLO `read` («segna come letto»,
--      modules/activity/service.ts → markAllActivityRead);
--   2. guardia sulle scritture dirette (difesa se un grant venisse riaperto):
--      ogni altra colonna è immutabile da client (P0219); nessun INSERT da client.
-- Il job (service role) e le RPC definer non passano dalla guardia.
-- =============================================================================

revoke insert, update on table public.notifications from anon, authenticated;
grant update (read) on table public.notifications to authenticated;

create or replace function public.fn_notifications_client_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if not public.is_direct_client_write() then
    return new;
  end if;
  if tg_op = 'INSERT' then
    raise exception 'Le notifiche le scrive il sistema, non il client.' using errcode = 'P0219';
  end if;
  if (to_jsonb(new) - 'read') is distinct from (to_jsonb(old) - 'read') then
    raise exception 'Di una notifica si può cambiare solo «letta»: la chiave di deduplica e il testo li scrive il sistema.'
      using errcode = 'P0219';
  end if;
  return new;
end;
$$;
revoke all on function public.fn_notifications_client_guard() from public, anon, authenticated;

drop trigger if exists trg_notifications_client_guard on public.notifications;
create trigger trg_notifications_client_guard
  before insert or update on public.notifications
  for each row execute function public.fn_notifications_client_guard();

-- Rollback:
--   drop trigger trg_notifications_client_guard on public.notifications;
--   drop function public.fn_notifications_client_guard();
--   grant insert, update on table public.notifications to authenticated;  -- stato Supabase di default
