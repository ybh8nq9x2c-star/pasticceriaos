-- =============================================================================
-- 104_organization_vat_regime_down.sql — Ripristino: toglie il regime IVA.
-- Perde la scelta fatta dagli utenti. Togliere prima il codice che la legge e la
-- scrive (modules/identity). Mai in avanti (CHAIN: !exclude).
-- =============================================================================

alter table public.organizations drop constraint if exists organizations_vat_regime_legal_form_check;
alter table public.organizations drop column if exists vat_regime;
