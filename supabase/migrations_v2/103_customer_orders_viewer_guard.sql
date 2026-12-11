-- =============================================================================
-- 103_customer_orders_viewer_guard.sql — Prenotazioni: il viewer consulta e basta.
--
-- Problema: le policy `co_write` e `coi_write` (029) sono `for all` e controllano
-- solo l'organizzazione. La creazione passa da `create_customer_order`, che il
-- viewer non può chiamare (074: assert_org_writer, P0050), ma una scrittura
-- DIRETTA (PostgREST) su `customer_orders` e `customer_order_items` gli riusciva:
-- cambiare stato, nome, recapiti e note, aggiungere o togliere righe, cancellare
-- la prenotazione. È la riga «Scritture operative dal sito: viewer ❌ DB» della
-- matrice dell'ADR 016, che su queste due tabelle non era vera.
--
-- Regola: lo stesso trigger della 085 (`fn_viewer_direct_write_guard`) anche su
-- queste due tabelle, per INSERT, UPDATE e DELETE: una scrittura diretta del
-- client con ruolo viewer (o senza ruolo) è rifiutata con P0050.
--
-- Che cosa NON cambia:
--   * lettura: `co_select` / `coi_select` e `v_customer_orders_upcoming`
--     (security_invoker) restano per organizzazione, viewer compreso;
--   * isolamento fra organizzazioni: le policy 029 non sono toccate;
--   * owner e baker: scritture dirette dell'app (stato della prenotazione,
--     ricetta di una voce) e RPC `create_customer_order` come prima;
--   * RPC SECURITY DEFINER, service role e cancellazioni a cascata non sono
--     «scritture dirette del client» (058: is_direct_client_write) e passano.
-- Nessun tocco a policy, grant, viste, funzioni; nessun backfill.
-- Ripristino: 103_customer_orders_viewer_guard_down.sql (toglie i due trigger).
-- =============================================================================

drop trigger if exists trg_customer_orders_viewer_guard on public.customer_orders;
create trigger trg_customer_orders_viewer_guard
  before insert or update or delete on public.customer_orders
  for each row execute function public.fn_viewer_direct_write_guard();

drop trigger if exists trg_customer_order_items_viewer_guard on public.customer_order_items;
create trigger trg_customer_order_items_viewer_guard
  before insert or update or delete on public.customer_order_items
  for each row execute function public.fn_viewer_direct_write_guard();

comment on trigger trg_customer_orders_viewer_guard on public.customer_orders is
  '103: il viewer non scrive direttamente le prenotazioni (P0050). Lettura invariata.';
comment on trigger trg_customer_order_items_viewer_guard on public.customer_order_items is
  '103: il viewer non scrive direttamente le righe di una prenotazione (P0050). Lettura invariata.';
