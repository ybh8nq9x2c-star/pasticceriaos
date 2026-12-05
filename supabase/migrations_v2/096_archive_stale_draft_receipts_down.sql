-- Rollback di 096: l'app (modules/goods-receipts/service.ts) ricade sul percorso precedente
-- quando la funzione non esiste (PGRST202).
drop function if exists public.archive_stale_draft_receipts(integer);
