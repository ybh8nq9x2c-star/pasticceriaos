-- Rollback della 097: l'app ricade sulle letture complete a pagine (modules/reporting/repository.ts).
drop function if exists public.reporting_orders_overview(uuid);
drop function if exists public.reporting_stock_overview(uuid);
