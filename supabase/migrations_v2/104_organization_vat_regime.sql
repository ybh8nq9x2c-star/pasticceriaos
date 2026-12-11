-- =============================================================================
-- 104_organization_vat_regime.sql
-- Regime IVA dell'organizzazione, scelto nella registrazione o nelle impostazioni
-- accanto alla forma giuridica (038). Il software lo legge per adattarsi:
--   ordinario   = l'IVA sugli acquisti si detrae, le vendite la portano:
--                 costi e margini si confrontano al netto IVA;
--   forfettario = niente IVA sulle vendite e IVA sugli acquisti non detraibile:
--                 è un costo.
--
-- ADDITIVO & SAFE: una colonna NULLABLE su `organizations`. NULL = non indicato:
-- l'app si comporta come oggi (tutto al netto IVA) e lo chiede.
-- Scrittura: la policy organizations_update esistente (solo il titolare).
--
-- Coerenza con la forma giuridica, valida per QUALUNQUE scrittore: il forfettario
-- è un regime delle persone fisiche, non delle società (di persone, di capitali,
-- cooperative). Ditta individuale, «altro» e forma non indicata lo ammettono.
-- Stesso elenco in modules/identity/fiscal-regime.ts: se cambi uno, cambia l'altro.
-- =============================================================================

alter table public.organizations
  add column if not exists vat_regime text
    constraint organizations_vat_regime_check
      check (vat_regime is null or vat_regime in ('ordinario', 'forfettario'));

alter table public.organizations
  drop constraint if exists organizations_vat_regime_legal_form_check;
alter table public.organizations
  add constraint organizations_vat_regime_legal_form_check
    check (
      vat_regime is distinct from 'forfettario'
      or legal_form is null
      or legal_form not in ('srl', 'srls', 'spa', 'sas', 'snc', 'sapa', 'cooperativa')
    );

comment on column public.organizations.vat_regime is
  'Regime IVA: ordinario (IVA detraibile, conti al netto) | forfettario (vendite senza IVA, IVA acquisti = costo). NULL = non indicato, l''app usa il netto come in ordinario (104).';
