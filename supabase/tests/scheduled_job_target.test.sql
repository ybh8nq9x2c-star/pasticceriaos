-- =============================================================================
-- scheduled_job_target.test.sql — regressione migration 071 (B5).
--   A) il job 'expiry-alerts-daily' esiste, stessa pianificazione della 034, e
--      il suo comando NON contiene più URL (chiama run_expiry_alerts_job()).
--   B) la configurazione è inizializzata dal job della 034 (url e Authorization
--      estratti dal comando): produzione invariata.
--   C) url NULL → nessuna richiesta accodata in pg_net.
--   D) url valorizzato → una POST verso quell'URL, header della 034.
--   E) client (anon/authenticated): niente lettura della tabella né esecuzione.
--   F) il vincolo rifiuta un target che non è un URL http(s).
-- Transazione + ROLLBACK.
-- =============================================================================
begin;

create or replace function pg_temp.expect_error(p_sql text, p_state text, p_label text) returns void
language plpgsql as $$
begin
  begin
    execute p_sql;
  exception when others then
    if sqlstate = p_state then return; end if;
    raise exception '[%] atteso SQLSTATE %, ottenuto % (%)', p_label, p_state, sqlstate, sqlerrm;
  end;
  raise exception '[%] lo statement doveva fallire con % ma è passato', p_label, p_state;
end; $$;

-- ═══ A) job ══════════════════════════════════════════════════════════════════
do $$
declare v_cmd text; v_sched text;
begin
  select command, schedule into v_cmd, v_sched from cron.job where jobname = 'expiry-alerts-daily';
  if v_cmd is null then raise exception '[071-A1] job expiry-alerts-daily assente'; end if;
  if v_sched <> '0 5 * * *' then raise exception '[071-A2] pianificazione cambiata: %', v_sched; end if;
  if v_cmd ilike '%http%' then raise exception '[071-A3] il comando del job contiene ancora un URL: %', v_cmd; end if;
  if v_cmd not ilike '%run_expiry_alerts_job()%' then raise exception '[071-A4] comando inatteso: %', v_cmd; end if;
end $$;

-- ═══ B) inizializzazione dal job della 034 ═══════════════════════════════════
do $$
declare v_url text; v_auth text;
begin
  select url, auth_header into v_url, v_auth from public.scheduled_job_targets where job_name = 'expiry-alerts-daily';
  if v_url is distinct from 'https://btxmjfjctrwlmonbnjpz.supabase.co/functions/v1/expiry-alerts' then
    raise exception '[071-B1] url non estratto dalla 034: %', v_url;
  end if;
  if v_auth is distinct from 'Bearer <NEXT_PUBLIC_SUPABASE_ANON_KEY>' then
    raise exception '[071-B2] Authorization non estratto dalla 034: %', v_auth;
  end if;
end $$;

-- ═══ C) url NULL → nessuna chiamata ══════════════════════════════════════════
update public.scheduled_job_targets set url = null where job_name = 'expiry-alerts-daily';
do $$
declare v_before bigint; v_after bigint; v_id bigint;
begin
  select count(*) into v_before from net.http_request_queue;
  v_id := public.run_expiry_alerts_job();
  select count(*) into v_after from net.http_request_queue;
  if v_id is not null or v_after <> v_before then
    raise exception '[071-C1] con url NULL il job ha accodato una richiesta (id %, % → %)', v_id, v_before, v_after;
  end if;
end $$;

-- ═══ D) url valorizzato → POST con gli header della 034 ══════════════════════
-- Porta 9 (discard) su loopback: se il worker di pg_net la invia, non esce dalla macchina.
update public.scheduled_job_targets
   set url = 'http://127.0.0.1:9/functions/v1/expiry-alerts', auth_header = 'Bearer test-anon'
 where job_name = 'expiry-alerts-daily';
do $$
declare v_id bigint; r record;
begin
  v_id := public.run_expiry_alerts_job();
  if v_id is null then raise exception '[071-D1] con url valorizzato nessuna richiesta'; end if;
  select * into r from net.http_request_queue where id = v_id;
  if r.id is null then
    -- il worker può averla già presa in carico: basta che l'id sia stato emesso
    return;
  end if;
  if r.method <> 'POST' or r.url <> 'http://127.0.0.1:9/functions/v1/expiry-alerts' then
    raise exception '[071-D2] richiesta inattesa: % %', r.method, r.url;
  end if;
  if r.headers ->> 'Authorization' <> 'Bearer test-anon' or r.headers ->> 'Content-Type' <> 'application/json'
     or not (r.headers ? 'x-cron-secret') then
    raise exception '[071-D3] header inattesi: %', r.headers;
  end if;
end $$;

-- ═══ E) nessun accesso dai client ════════════════════════════════════════════
set local role anon;
select pg_temp.expect_error($q$select * from public.scheduled_job_targets$q$, '42501', '071-E1 anon legge la configurazione');
select pg_temp.expect_error($q$select public.run_expiry_alerts_job()$q$, '42501', '071-E2 anon esegue il job');
reset role;
set local role authenticated;
select pg_temp.expect_error($q$update public.scheduled_job_targets set url = null$q$, '42501', '071-E3 authenticated modifica la configurazione');
select pg_temp.expect_error($q$select public.run_expiry_alerts_job()$q$, '42501', '071-E4 authenticated esegue il job');
reset role;

-- ═══ F) vincolo sul formato ══════════════════════════════════════════════════
select pg_temp.expect_error(
  $q$update public.scheduled_job_targets set url = 'ftp://example.test/x' where job_name = 'expiry-alerts-daily'$q$,
  '23514', '071-F1 target non http(s)');

select '071 scheduled_job_target: OK' as result;
rollback;
