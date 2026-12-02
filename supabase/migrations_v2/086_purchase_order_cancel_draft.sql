-- =============================================================================
-- 086_purchase_order_cancel_draft.sql — D12 (difetto trovato scrivendo la 085)
--
-- Una bozza d'ordine non si poteva annullare. Il vincolo della 007 legava
-- `sent_at IS NULL` al solo stato 'draft', quindi 'cancelled' pretendeva un
-- `sent_at` che una bozza non ha: set_order_status(…, 'cancelled') falliva con
-- 23514. L'app offre «Annulla ordine» sulle bozze, e la conversione di una bozza
-- in ordine condiviso annulla la bozza d'origine.
--
-- Ciclo di vita:  draft → cancelled            (mai inviato: sent_at resta NULL)
--                 draft → sent → confirmed → partial → received
--                 sent | confirmed → cancelled (inviato: sent_at resta valorizzato)
--
-- `sent_at` continua a dire «quando è stato inviato»: NULL = mai inviato. Nessun
-- consumatore presume «cancelled ⇒ inviato» (verificato: l'unico filtro su
-- sentAt è `status = 'sent' && sentAt`, dashboard/dettaglio; le viste lo
-- espongono soltanto). Additiva: ogni riga esistente soddisfa il nuovo vincolo.
-- =============================================================================

alter table public.purchase_orders
  drop constraint if exists purchase_orders_sent_at_status_check;
alter table public.purchase_orders
  add constraint purchase_orders_sent_at_status_check check (
    (sent_at is null and status in ('draft', 'cancelled'))
    or (sent_at is not null and status in ('sent', 'confirmed', 'received', 'partial', 'cancelled'))
  );

comment on constraint purchase_orders_sent_at_status_check on public.purchase_orders is
  'sent_at = quando l''ordine è stato inviato (NULL = mai inviato). draft → cancelled | sent → confirmed → partial → received; un ordine inviato può essere annullato tenendo sent_at (086).';

-- Rollback (manuale, solo se nessuna bozza è stata annullata nel frattempo):
--   ripristinare il CHECK della 007 (sent_at NULL solo con status = 'draft').
