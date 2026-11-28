-- =============================================================================
-- 083_counter_close_snapshot.sql — Chiusura P0 · round 2, P5 (P0_SPOTCHECK.md §P5)
--
-- La chiusura banco leggeva il riepilogo teorico (quantità proposta al conteggio)
-- e, con una SECONDA query, il saldo della proiezione (saldo atteso mandato alla
-- 077). Un movimento tra le due letture lasciava il conteggio sul dato vecchio e
-- il saldo atteso su quello nuovo: la RPC confermava un conteggio mai rivisto su
-- quel saldo.
--
-- Una sola lettura: questa vista mette nella STESSA riga la rimanenza del giorno
-- (v_finished_goods_daily_theoretical, 063) e il saldo di finished_goods_levels.
-- Una SELECT = un solo snapshot: quantità mostrata e saldo atteso sono coerenti.
-- security_invoker: stessa RLS delle due fonti. Solo lettura.
-- =============================================================================

create or replace view public.v_counter_close_snapshot
with (security_invoker = on) as
select
  t.organization_id,
  t.business_date,
  t.sellable_product_id,
  t.product_name,
  t.produced_qty,
  t.sold_qty,
  t.wasted_qty,
  t.remaining_theoretical,
  t.opening_qty,
  coalesce(l.current_quantity, 0)::numeric as balance
from public.v_finished_goods_daily_theoretical t
left join public.finished_goods_levels l
  on l.organization_id = t.organization_id and l.recipe_id = t.sellable_product_id;

revoke all on public.v_counter_close_snapshot from public, anon;
grant select on public.v_counter_close_snapshot to authenticated;
comment on view public.v_counter_close_snapshot is
  'P5 round 2 (083): rimanenza del giorno e saldo della proiezione nella stessa riga (stesso snapshot) per la chiusura banco.';

-- Rollback: drop view public.v_counter_close_snapshot;
