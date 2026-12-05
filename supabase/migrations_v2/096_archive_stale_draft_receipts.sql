-- =============================================================================
-- 096 — Archiviazione dei gusci di ricevimento in UNA scrittura che ricontrolla tutto
--
-- Prima (app, P1-B): l'indice dei ricevimenti leggeva le bozze, sceglieva i gusci (bozza vuota,
-- senza documento, più vecchia di 7 giorni) e li annullava UNO ALLA VOLTA, in sequenza, prima di
-- mostrare la lista; la scrittura non ricontrollava che la bozza fosse ancora vuota.
--
-- Ora: una UPDATE insiemistica, condizionata nel momento della modifica:
--   - stato ancora 'draft', nessun documento d'origine, più vecchia del limite;
--   - nessuna riga (NOT EXISTS su purchase_receipt_lines);
--   - last_line_id ancora nullo: le RPC che aggiungono righe (091) aggiornano la testata, quindi
--     un'aggiunta concorrente blocca la riga e, alla ripresa, la condizione la esclude.
-- SECURITY INVOKER: valgono le stesse policy RLS della scrittura diretta di prima (solo la
-- propria pasticceria, solo chi poteva già annullare). Nessun ledger toccato: sono gusci.
-- Idempotente e recuperabile: ciò che non riesce si riprova alla prossima apertura dell'elenco.
-- Limite dichiarato: un INSERT diretto di una riga (senza RPC) in corso nello stesso istante non
-- blocca la testata; la finestra è quella di una bozza vuota da 7 giorni che riceve la sua prima
-- riga nello stesso millisecondo in cui qualcuno apre l'elenco.
-- Rollback: 096_archive_stale_draft_receipts_down.sql (l'app ricade sul percorso precedente).
-- =============================================================================

create or replace function public.archive_stale_draft_receipts(p_max_age_days integer default 7)
returns integer
language sql
security invoker
set search_path = public
as $$
  with archived as (
    update purchase_receipts r
       set status = 'cancelled', updated_at = now()
     where r.organization_id = current_organization_id()
       and r.status = 'draft'
       and r.source_document_id is null
       and r.last_line_id is null
       and r.created_at < now() - make_interval(days => greatest(coalesce(p_max_age_days, 7), 1))
       and not exists (select 1 from purchase_receipt_lines l where l.receipt_id = r.id)
    returning 1
  )
  select count(*)::integer from archived;
$$;

comment on function public.archive_stale_draft_receipts(integer) is
  '096: annulla i gusci di ricevimento (bozza vuota, senza documento, oltre p_max_age_days) in una scrittura condizionata. SECURITY INVOKER, RLS invariata. Restituisce quante bozze ha archiviato.';

revoke all on function public.archive_stale_draft_receipts(integer) from public, anon;
grant execute on function public.archive_stale_draft_receipts(integer) to authenticated;
