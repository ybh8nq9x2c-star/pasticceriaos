-- =============================================================================
-- 071_scheduled_job_target_config.sql — B5 (pre-V7)
--
-- Problema: la 034 schedula 'expiry-alerts-daily' con l'URL del progetto CLOUD
-- scritto nel comando del job (`net.http_post(url := 'https://…supabase.co/…')`).
-- Ogni database costruito dalla catena (locale, staging) chiamava quindi la
-- edge function di PRODUZIONE alle 05:00 UTC.
--
-- Soluzione: il job non contiene più URL. Chiama `run_expiry_alerts_job()`, che
-- legge il target da `scheduled_job_targets`:
--   • url NULL → nessuna chiamata in uscita (ambienti locali / di test);
--   • url valorizzato → stessa POST di prima (stessi header, stesso body).
--
-- Produzione invariata: la riga viene inizializzata ESTRAENDO url e header
-- Authorization dal comando del job già schedulato (nel DB live contiene i valori
-- reali, non i placeholder di questo repo). Se il job non esiste, il default è
-- l'URL di produzione attuale, come chiesto per B5. Il secret x-cron-secret resta
-- nel Vault (034), letto al momento della chiamata.
--
-- Ambienti non di produzione: dopo la catena impostano `url = null` (lo fa
-- scripts/e2e/local.sh) o l'URL del proprio progetto. Vedi PRODUCTION_ROLLOUT.md.
-- =============================================================================

create table if not exists public.scheduled_job_targets (
  job_name      text primary key,
  -- NULL = job disattivato: nessuna chiamata in uscita.
  url           text,
  -- Valore completo dell'header Authorization (anon key: pubblica per definizione).
  auth_header   text,
  updated_at    timestamptz not null default now(),
  constraint scheduled_job_targets_url_http check (url is null or url ~ '^https?://[^[:space:]]+$')
);

comment on table public.scheduled_job_targets is
  'B5 (071): target HTTP dei job pg_cron. url NULL = nessuna chiamata. Solo service role / postgres.';

-- Configurazione di piattaforma: nessun accesso dai client (nemmeno in lettura).
alter table public.scheduled_job_targets enable row level security;
revoke all on public.scheduled_job_targets from public, anon, authenticated;

-- Inizializzazione dal job esistente (produzione: valori reali) o dal default.
do $$
declare
  v_cmd  text;
  v_url  text;
  v_auth text;
begin
  select command into v_cmd from cron.job where jobname = 'expiry-alerts-daily';
  if v_cmd is not null then
    v_url  := substring(v_cmd from $re$url\s*:=\s*'([^']+)'$re$);
    v_auth := substring(v_cmd from $re$'Authorization'\s*,\s*'([^']+)'$re$);
  end if;
  insert into public.scheduled_job_targets (job_name, url, auth_header)
  values (
    'expiry-alerts-daily',
    coalesce(v_url, 'https://btxmjfjctrwlmonbnjpz.supabase.co/functions/v1/expiry-alerts'),
    coalesce(v_auth, 'Bearer <NEXT_PUBLIC_SUPABASE_ANON_KEY>')
  )
  on conflict (job_name) do nothing;
end $$;

-- La chiamata: stessa richiesta della 034, target dalla configurazione.
create or replace function public.run_expiry_alerts_job()
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_url  text;
  v_auth text;
begin
  select t.url, t.auth_header into v_url, v_auth
  from public.scheduled_job_targets t
  where t.job_name = 'expiry-alerts-daily';

  if v_url is null then
    return null;  -- disattivato in questo ambiente: nessuna chiamata
  end if;

  return net.http_post(
    url := v_url,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', v_auth,
      'x-cron-secret', (select s.decrypted_secret from vault.decrypted_secrets s where s.name = 'expiry_alerts_cron_secret')
    ),
    body := '{}'::jsonb
  );
end;
$$;

comment on function public.run_expiry_alerts_job() is
  'B5 (071): POST alla edge function expiry-alerts verso scheduled_job_targets.url; NULL = nessuna chiamata.';

revoke all on function public.run_expiry_alerts_job() from public, anon, authenticated;

-- Stesso nome e stessa pianificazione della 034; il comando non contiene URL.
do $$
begin
  if exists (select 1 from cron.job where jobname = 'expiry-alerts-daily') then
    perform cron.unschedule('expiry-alerts-daily');
  end if;
end $$;

select cron.schedule('expiry-alerts-daily', '0 5 * * *', $$select public.run_expiry_alerts_job();$$);
