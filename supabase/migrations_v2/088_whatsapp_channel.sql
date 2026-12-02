-- =============================================================================
-- 088_whatsapp_channel.sql — canale WhatsApp del titolare (ADR 014)
--
-- Il titolare lavora dalla chat: BakeryOs riconosce il mittente, costruisce una
-- proposta e, al tap di conferma, esegue l'operazione CON L'IDENTITÀ DEL
-- TITOLARE (JWT a vita breve con il claim `bakeryos_channel = 'whatsapp'`).
-- Quindi RLS, RPC e guardie di ruolo esistenti restano l'unico write-path.
--
-- Questa migration aggiunge soltanto:
--   1. `request_channel()`: il canale dichiarato dal JWT della richiesta.
--   2. I DUE DIVIETI DEL CANALE, fatti rispettare qui e non solo nell'app:
--      • P0260 — da WhatsApp nessuna scrittura sull'anagrafica fornitori
--        (INSERT/UPDATE/DELETE su `suppliers`), neppure da una RPC definer
--        richiamata indirettamente (es. ricezione marketplace che creerebbe il
--        fornitore specchio): il trigger legge il claim della richiesta.
--      • P0261 — da WhatsApp nessuna scrittura sulle impostazioni: dati
--        dell'organizzazione, membri e ruoli, cassa (POS) e mappature,
--        chiavi e connessioni fornitore, settimana tipo, listino fornitore,
--        soglie minime (`inventory_levels.min_threshold`) e lo stesso
--        collegamento WhatsApp.
--   3. Le tabelle del canale (collegamenti, eventi, proposte, misure AI):
--      RLS attiva e NESSUN privilegio per anon/authenticated. Le scrive solo
--      il backend (service role) o le RPC qui sotto.
--   4. Le RPC del collegamento: avvio e revoca dalla sessione web del titolare
--      (mai dal canale), stato per la pagina Impostazioni, e la verifica del
--      codice ricevuto in chat (solo service role).
--
-- Additiva: nessuna colonna o funzione esistente cambia. I trigger nuovi non
-- hanno effetto sulle richieste senza il claim (sito, portale, cassa, cron).
-- Errori: P0260 · P0261 · P0262 (collegamento) · P0001/P0043/P0050 (identità).
-- =============================================================================

-- ── 1. canale della richiesta ────────────────────────────────────────────────
create or replace function public.request_channel()
returns text
language plpgsql
stable
set search_path = ''
as $$
declare
  v_claims text := nullif(current_setting('request.jwt.claims', true), '');
begin
  if v_claims is null then
    return null;
  end if;
  return nullif(v_claims::jsonb ->> 'bakeryos_channel', '');
exception when others then
  -- Claim non leggibile: nessun canale dichiarato (la richiesta resta soggetta
  -- alle guardie ordinarie; il canale WhatsApp firma sempre un JSON valido).
  return null;
end;
$$;
comment on function public.request_channel() is
  'Canale dichiarato dal JWT della richiesta (claim bakeryos_channel). ''whatsapp'' = operazione eseguita dal canale WhatsApp con l''identità del titolare (088).';
revoke all on function public.request_channel() from public;
grant execute on function public.request_channel() to anon, authenticated, service_role;

-- ── 2. divieti del canale ────────────────────────────────────────────────────
create or replace function public.fn_whatsapp_forbid_suppliers()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if public.request_channel() = 'whatsapp' then
    raise exception 'Da WhatsApp non si possono aggiungere né modificare i fornitori: usa il sito.'
      using errcode = 'P0260', detail = tg_op;
  end if;
  return coalesce(new, old);
end;
$$;

create or replace function public.fn_whatsapp_forbid_settings()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if public.request_channel() = 'whatsapp' then
    raise exception 'Da WhatsApp non si possono modificare le impostazioni: usa il sito.'
      using errcode = 'P0261', detail = tg_table_name || ':' || tg_op;
  end if;
  return coalesce(new, old);
end;
$$;

create or replace function public.fn_whatsapp_forbid_threshold()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if public.request_channel() = 'whatsapp'
     and new.min_threshold is distinct from old.min_threshold then
    raise exception 'Da WhatsApp non si possono modificare le soglie minime: usa il sito.'
      using errcode = 'P0261', detail = 'inventory_levels:min_threshold';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_whatsapp_forbid_suppliers on public.suppliers;
create trigger trg_whatsapp_forbid_suppliers
  before insert or update or delete on public.suppliers
  for each row execute function public.fn_whatsapp_forbid_suppliers();

do $$
declare
  t text;
begin
  foreach t in array array[
    'organizations', 'org_members', 'pos_configs', 'product_mappings',
    'supplier_connection_keys', 'supplier_customer_connections',
    'production_template_items', 'supplier_price_list', 'scheduled_job_targets'
  ] loop
    execute format('drop trigger if exists trg_whatsapp_forbid_settings on public.%I', t);
    execute format(
      'create trigger trg_whatsapp_forbid_settings before insert or update or delete on public.%I '
      'for each row execute function public.fn_whatsapp_forbid_settings()', t);
  end loop;
end $$;

drop trigger if exists trg_whatsapp_forbid_threshold on public.inventory_levels;
create trigger trg_whatsapp_forbid_threshold
  before update on public.inventory_levels
  for each row execute function public.fn_whatsapp_forbid_threshold();

-- ── 3. tabelle del canale ────────────────────────────────────────────────────
create table if not exists public.whatsapp_links (
  id               uuid        primary key default gen_random_uuid(),
  organization_id  uuid        not null references public.organizations(id) on delete cascade,
  user_id          uuid        not null references auth.users(id) on delete cascade,
  status           text        not null default 'pending'
                               check (status in ('pending', 'active', 'revoked')),
  code_hash        text,
  code_expires_at  timestamptz,
  wa_user_id       text,       -- identificativo business-scoped (BSUID), sempre presente dal 2026
  wa_phone         text,       -- numero (wa_id) quando Meta lo comunica
  phone_number_id  text,       -- numero business che ha ricevuto la verifica
  display_hint     text,       -- «•••• 4567» o nome profilo: mai il numero intero
  created_at       timestamptz not null default now(),
  verified_at      timestamptz,
  revoked_at       timestamptz,
  last_seen_at     timestamptz,
  constraint whatsapp_links_active_identity check (
    status <> 'active' or wa_user_id is not null or wa_phone is not null
  ),
  constraint whatsapp_links_pending_code check (
    status <> 'pending' or (code_hash is not null and code_expires_at is not null)
  )
);
comment on table public.whatsapp_links is
  'Collegamento mittente WhatsApp ↔ titolare (088). Nasce pending dalla sessione web, diventa active quando il codice arriva in chat, si revoca dal sito. Nessun accesso diretto dal client.';
create unique index if not exists whatsapp_links_one_open_per_user
  on public.whatsapp_links (user_id) where status in ('pending', 'active');
create unique index if not exists whatsapp_links_active_wa_user
  on public.whatsapp_links (wa_user_id) where status = 'active' and wa_user_id is not null;
create unique index if not exists whatsapp_links_active_wa_phone
  on public.whatsapp_links (wa_phone) where status = 'active' and wa_phone is not null;
create unique index if not exists whatsapp_links_pending_code
  on public.whatsapp_links (code_hash) where status = 'pending';

create table if not exists public.whatsapp_events (
  id                uuid        primary key default gen_random_uuid(),
  wamid             text        not null,
  link_id           uuid        references public.whatsapp_links(id) on delete set null,
  organization_id   uuid        references public.organizations(id) on delete cascade,
  kind              text        not null check (kind in ('text', 'audio', 'image', 'document', 'button', 'other')),
  status            text        not null default 'received'
                                check (status in ('received', 'done', 'failed')),
  media_id          text,       -- id del media su Meta: serve a riallegare la foto alla conferma, senza rileggerla
  media_mime        text,
  media_sha256      text,
  transcript        jsonb,      -- lettura del media, riusata da interpretazione, correzione e conferma
  transcript_status text        check (transcript_status in
                                  ('leggibile', 'parziale', 'senza_contenuto_leggibile', 'errore_tecnico')),
  reply             jsonb,      -- risposta composta: una riconsegna la rimanda senza rielaborare
  reply_sent        boolean     not null default false,
  created_at        timestamptz not null default now(),
  processed_at      timestamptz,
  constraint whatsapp_events_wamid_key unique (wamid)
);
comment on table public.whatsapp_events is
  'Eventi in ingresso dal webhook WhatsApp (088). wamid univoco = deduplica PRIMA di ogni inferenza. La trascrizione vive qui e non nei log.';
create index if not exists whatsapp_events_link_created on public.whatsapp_events (link_id, created_at desc);

create table if not exists public.whatsapp_ai_calls (
  id              uuid        primary key default gen_random_uuid(),
  event_id        uuid        references public.whatsapp_events(id) on delete set null,
  organization_id uuid        references public.organizations(id) on delete cascade,
  mode            text        not null check (mode in ('audio', 'immagine')),
  model           text        not null,
  outcome         text        not null check (outcome in
                                ('leggibile', 'parziale', 'senza_contenuto_leggibile', 'errore_tecnico', 'troncata')),
  input_tokens    integer,
  output_tokens   integer,
  latency_ms      integer,
  cost            numeric(14, 8),
  created_at      timestamptz not null default now()
);
comment on table public.whatsapp_ai_calls is
  'Misura delle chiamate di trascrizione (088): modello, esito, token, latenza, costo. Nessun contenuto.';
create index if not exists whatsapp_ai_calls_org_created on public.whatsapp_ai_calls (organization_id, created_at desc);

create table if not exists public.whatsapp_proposals (
  id              uuid        primary key default gen_random_uuid(),
  organization_id uuid        not null references public.organizations(id) on delete cascade,
  link_id         uuid        not null references public.whatsapp_links(id) on delete cascade,
  user_id         uuid        not null references auth.users(id) on delete cascade,
  kind            text        not null check (kind in ('write', 'choice', 'question')),
  action_id       text        not null check (action_id ~ '^[a-z]+(\.[a-z_]+)+$'),
  payload         jsonb       not null default '{}'::jsonb,
  summary         text        not null,
  pending         jsonb,      -- campo ancora aperto oppure opzioni di una scelta
  fingerprint     text,       -- stato dei record letti quando è nata la proposta
  source_event_id uuid        references public.whatsapp_events(id) on delete set null,
  revision        integer     not null default 1 check (revision > 0),
  status          text        not null default 'open'
                              check (status in ('open', 'applying', 'applied', 'failed',
                                                'cancelled', 'expired', 'superseded', 'revoked')),
  request_key     uuid        not null default gen_random_uuid(),
  receipt         jsonb,
  error           text,
  expires_at      timestamptz not null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  applied_at      timestamptz
);
comment on table public.whatsapp_proposals is
  'Proposte del canale WhatsApp (088): organizzazione, mittente, azione del registro, dati, revisione e scadenza. Il tap conferma una revisione precisa; la ricevuta resta per le riconsegne.';
create index if not exists whatsapp_proposals_link_status on public.whatsapp_proposals (link_id, status, created_at desc);

alter table public.whatsapp_links     enable row level security;
alter table public.whatsapp_events    enable row level security;
alter table public.whatsapp_ai_calls  enable row level security;
alter table public.whatsapp_proposals enable row level security;
revoke all on public.whatsapp_links, public.whatsapp_events, public.whatsapp_ai_calls, public.whatsapp_proposals
  from public, anon, authenticated;
grant all on public.whatsapp_links, public.whatsapp_events, public.whatsapp_ai_calls, public.whatsapp_proposals
  to service_role;

-- Il collegamento è un'impostazione: dal canale non si tocca nemmeno con una RPC definer.
drop trigger if exists trg_whatsapp_forbid_settings on public.whatsapp_links;
create trigger trg_whatsapp_forbid_settings
  before insert or update or delete on public.whatsapp_links
  for each row execute function public.fn_whatsapp_forbid_settings();

-- ── 4. RPC del collegamento ──────────────────────────────────────────────────
-- Avvio dalla sessione web del TITOLARE. Il codice in chiaro lo genera il
-- server applicativo e non entra mai nel database: qui arriva solo l'hash.
create or replace function public.whatsapp_link_start(p_code_hash text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_org  uuid;
  v_id   uuid;
  v_exp  timestamptz := now() + interval '10 minutes';
begin
  if public.request_channel() = 'whatsapp' then
    raise exception 'Da WhatsApp non si possono modificare le impostazioni: usa il sito.'
      using errcode = 'P0261', detail = 'whatsapp_link_start';
  end if;
  -- Stesso contratto della guardia dei writer (080), con in più «solo titolare».
  if v_user is null then
    raise exception 'Utente non autenticato.' using errcode = 'P0001';
  end if;
  v_org := public.current_organization_id();
  if v_org is null then
    raise exception 'Nessuna organizzazione attiva per questo utente.' using errcode = 'P0043';
  end if;
  if coalesce(public.current_org_role()::text, 'viewer') <> 'owner' then
    raise exception 'Solo il titolare può collegare WhatsApp.' using errcode = 'P0050';
  end if;
  if p_code_hash is null or p_code_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Codice di verifica non valido.' using errcode = 'P0262';
  end if;
  if exists (select 1 from public.whatsapp_links where user_id = v_user and status = 'active') then
    raise exception 'WhatsApp è già collegato: scollega il numero attuale prima di collegarne un altro.'
      using errcode = 'P0262';
  end if;
  update public.whatsapp_links
     set status = 'revoked', revoked_at = now(), code_hash = null
   where user_id = v_user and status = 'pending';
  insert into public.whatsapp_links (organization_id, user_id, status, code_hash, code_expires_at)
  values (v_org, v_user, 'pending', p_code_hash, v_exp)
  returning id into v_id;
  return jsonb_build_object('id', v_id, 'expires_at', v_exp);
end;
$$;

-- Revoca dal sito: chiude il collegamento e, nella stessa transazione, invalida
-- le proposte ancora aperte di quel mittente.
create or replace function public.whatsapp_link_revoke()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_n    integer;
begin
  if public.request_channel() = 'whatsapp' then
    raise exception 'Da WhatsApp non si possono modificare le impostazioni: usa il sito.'
      using errcode = 'P0261', detail = 'whatsapp_link_revoke';
  end if;
  if v_user is null then
    raise exception 'Utente non autenticato.' using errcode = 'P0001';
  end if;
  update public.whatsapp_proposals p
     set status = 'revoked', updated_at = now()
    from public.whatsapp_links l
   where l.id = p.link_id and l.user_id = v_user
     and l.status in ('pending', 'active') and p.status = 'open';
  update public.whatsapp_links
     set status = 'revoked', revoked_at = now(), code_hash = null
   where user_id = v_user and status in ('pending', 'active');
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

-- Stato per la pagina Impostazioni: mai l'hash, mai il numero intero.
create or replace function public.whatsapp_link_status()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select jsonb_build_object(
      'status', case when l.status = 'pending' and l.code_expires_at <= now() then 'expired' else l.status end,
      'display_hint', l.display_hint,
      'verified_at', l.verified_at,
      'code_expires_at', l.code_expires_at,
      'last_seen_at', l.last_seen_at)
    from public.whatsapp_links l
    where l.user_id = auth.uid() and l.status in ('pending', 'active')
    order by l.created_at desc
    limit 1
  ), jsonb_build_object('status', 'none'));
$$;

-- Verifica del codice arrivato in chat. SOLO service role (webhook firmato).
-- Lega il mittente (BSUID e/o numero) al titolare che ha avviato il collegamento.
create or replace function public.whatsapp_link_claim(
  p_code_hash       text,
  p_wa_user_id      text,
  p_wa_phone        text,
  p_phone_number_id text,
  p_display_hint    text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_link public.whatsapp_links%rowtype;
begin
  if coalesce(p_wa_user_id, '') = '' and coalesce(p_wa_phone, '') = '' then
    return jsonb_build_object('outcome', 'no_identity');
  end if;
  select * into v_link from public.whatsapp_links
   where code_hash = p_code_hash and status = 'pending'
   for update;
  if not found then
    return jsonb_build_object('outcome', 'unknown_code');
  end if;
  if v_link.code_expires_at <= now() then
    update public.whatsapp_links set status = 'revoked', revoked_at = now(), code_hash = null where id = v_link.id;
    return jsonb_build_object('outcome', 'expired_code');
  end if;
  -- Il collegamento vale solo finché chi lo ha avviato è titolare dell'organizzazione.
  if not exists (
    select 1 from public.org_members m
     where m.user_id = v_link.user_id and m.organization_id = v_link.organization_id and m.role::text = 'owner'
  ) then
    return jsonb_build_object('outcome', 'not_owner');
  end if;
  if exists (
    select 1 from public.whatsapp_links o
     where o.status = 'active' and o.id <> v_link.id
       and ((nullif(p_wa_user_id, '') is not null and o.wa_user_id = p_wa_user_id)
         or (nullif(p_wa_phone, '') is not null and o.wa_phone = p_wa_phone))
  ) then
    return jsonb_build_object('outcome', 'sender_already_linked');
  end if;
  update public.whatsapp_links
     set status = 'active', verified_at = now(), last_seen_at = now(),
         code_hash = null, code_expires_at = null,
         wa_user_id = nullif(p_wa_user_id, ''), wa_phone = nullif(p_wa_phone, ''),
         phone_number_id = p_phone_number_id, display_hint = p_display_hint
   where id = v_link.id;
  return jsonb_build_object('outcome', 'linked', 'link_id', v_link.id,
                            'organization_id', v_link.organization_id, 'user_id', v_link.user_id);
end;
$$;

revoke all on function public.whatsapp_link_start(text) from public, anon;
revoke all on function public.whatsapp_link_revoke() from public, anon;
revoke all on function public.whatsapp_link_status() from public, anon;
revoke all on function public.whatsapp_link_claim(text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.whatsapp_link_start(text) to authenticated;
grant execute on function public.whatsapp_link_revoke() to authenticated;
grant execute on function public.whatsapp_link_status() to authenticated;
grant execute on function public.whatsapp_link_claim(text, text, text, text, text) to service_role;

-- Rollback (manuale): vedi 088_whatsapp_channel_down.sql — toglie trigger, RPC e
-- tabelle del canale. Nessun dato di dominio dipende da questa migration.
