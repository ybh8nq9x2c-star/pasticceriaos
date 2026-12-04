-- =============================================================================
-- 095_team_access_channel_links.sql — persone, inviti e collegamenti individuali.
--
--   1) whatsapp_links: il CANALE diventa esplicito (`channel`: whatsapp | telegram).
--      Una persona ha al più un collegamento aperto PER CANALE; un'identità del
--      canale appartiene al più a un collegamento attivo. L'indice 088 «uno per
--      utente» è sostituito da «uno per utente e canale». `revoked_reason` dice
--      perché un collegamento è stato chiuso (mai un dato del messaggio).
--   2) Codice di collegamento: consumo atomico per canale, tentativi falliti
--      contati NEL DATABASE per mittente (5 in 10 minuti), identità contesa da
--      due persone risolta dall'indice unico (un solo collegamento valido).
--   3) org_invites: invito a entrare in una pasticceria. Legato all'email del
--      destinatario, a scadenza (7 giorni), monouso; nel database resta solo
--      l'impronta (sha256) del token. Lo accetta SOLO l'utente autenticato con
--      quella email verificata e senza un'altra organizzazione.
--   4) Gestione del team: solo RPC (`team_*`), solo il titolare, sempre sulla
--      propria organizzazione, mai dal canale. Le policy che lasciavano al
--      titolare INSERT/UPDATE/DELETE diretti su org_members sono rimosse: con
--      l'INSERT diretto si poteva agganciare un utente qualunque (anche di
--      un'altra pasticceria) alla propria organizzazione.
--   5) Rimozione di un membro: nella stessa transazione si chiudono i suoi
--      collegamenti, le proposte aperte e le risposte non ancora consegnate.
--   6) Ultimo titolare protetto; un utente, una sola organizzazione (il limite
--      dell'MVP reso esplicito: 002, 009).
--   7) Tracciabilità: `audit_logs` (015). Mai token, codici o identità del canale.
--
-- Compatibilità: le firme 088/089 (`whatsapp_link_start(text)`,
-- `whatsapp_link_revoke()`, `whatsapp_link_status()`, `whatsapp_link_claim(…)`)
-- restano e delegano al canale 'whatsapp'.
-- Errori: P0320 invito/dato non valido · P0324 già membro · P0325 solo titolare
-- o persona non trovata · P0326 ultimo titolare · P0327 non su sé stessi ·
-- P0328 troppi inviti in attesa · P0329 utente già in un'altra organizzazione.
-- =============================================================================

-- ── 1) Canale esplicito sui collegamenti ─────────────────────────────────────
alter table public.whatsapp_links
  add column if not exists channel text not null default 'whatsapp',
  add column if not exists revoked_reason text;

update public.whatsapp_links
   set channel = 'telegram'
 where channel <> 'telegram'
   and (phone_number_id = 'telegram' or wa_user_id like 'telegram:%');

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'whatsapp_links_channel_check') then
    alter table public.whatsapp_links add constraint whatsapp_links_channel_check
      check (channel in ('whatsapp', 'telegram'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'whatsapp_links_revoked_reason_check') then
    alter table public.whatsapp_links add constraint whatsapp_links_revoked_reason_check
      check (revoked_reason is null or revoked_reason in ('self', 'owner', 'member_removed', 'expired_code', 'replaced'));
  end if;
  -- L'identità porta il segno del proprio canale: una chat Telegram non può stare
  -- in un collegamento WhatsApp e viceversa.
  if not exists (select 1 from pg_constraint where conname = 'whatsapp_links_channel_identity') then
    alter table public.whatsapp_links add constraint whatsapp_links_channel_identity check (
      (channel = 'telegram' and wa_phone is null and (wa_user_id is null or wa_user_id ~ '^telegram:[1-9][0-9]*$'))
      or (channel = 'whatsapp' and (wa_user_id is null or wa_user_id !~ '^telegram:'))
    );
  end if;
end $$;

drop index if exists public.whatsapp_links_one_open_per_user;
create unique index if not exists whatsapp_links_one_open_per_user_channel
  on public.whatsapp_links (user_id, channel) where status in ('pending', 'active');
create index if not exists whatsapp_links_org_open
  on public.whatsapp_links (organization_id) where status in ('pending', 'active');

comment on column public.whatsapp_links.channel is
  'Canale del collegamento (095): whatsapp = prodotto; telegram = banco di prova locale. Una persona, un collegamento aperto per canale.';
comment on column public.whatsapp_links.revoked_reason is
  'Perché il collegamento è stato chiuso (095): self, owner, member_removed, expired_code, replaced.';

-- Tentativi falliti di collegamento, per mittente. La chiave è un''impronta: mai l''identità in chiaro.
create table if not exists public.whatsapp_link_attempts (
  sender_key        text        primary key check (sender_key ~ '^[0-9a-f]{64}$'),
  failures          integer     not null default 0 check (failures >= 0),
  window_started_at timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
comment on table public.whatsapp_link_attempts is
  'Codici di collegamento sbagliati per mittente (095): 5 in 10 minuti, poi il mittente attende. Solo service role.';
alter table public.whatsapp_link_attempts enable row level security;
revoke all on public.whatsapp_link_attempts from public, anon, authenticated;
grant all on public.whatsapp_link_attempts to service_role;

-- ── 2) Chiusura di collegamenti: proposte e risposte non consegnate ──────────
-- Interna. Chiude i collegamenti indicati e, nella stessa transazione:
--   • le proposte aperte diventano «revoked» (i pulsanti smettono di valere);
--   • se la persona non fa più parte dell''organizzazione, una conferma rimasta
--     a metà si chiude come NON verificata: nessuno la ripeterà con i permessi
--     di prima (la scrittura eventualmente già registrata resta nel registro);
--   • le risposte composte e non ancora consegnate vengono cancellate: una
--     riconsegna del provider non ha più nulla da rimandare.
create or replace function public.whatsapp_close_links(p_link_ids uuid[], p_reason text)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_n integer;
begin
  if p_link_ids is null or cardinality(p_link_ids) = 0 then
    return 0;
  end if;
  update public.whatsapp_proposals p
     set status = 'revoked', updated_at = now()
   where p.link_id = any(p_link_ids) and p.status = 'open';
  if p_reason = 'member_removed' then
    update public.whatsapp_proposals p
       set status = 'failed', updated_at = now(),
           error = 'Esito non verificato: l''accesso è stato revocato prima della conferma. Controlla il registro nel sito.'
     where p.link_id = any(p_link_ids) and p.status = 'applying';
  end if;
  update public.whatsapp_events e
     set reply = null
   where e.link_id = any(p_link_ids) and e.reply_sent = false and e.reply is not null;
  update public.whatsapp_links l
     set status = 'revoked', revoked_at = now(), code_hash = null, revoked_reason = p_reason
   where l.id = any(p_link_ids) and l.status in ('pending', 'active');
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function public.whatsapp_close_links(uuid[], text) from public, anon, authenticated;
grant execute on function public.whatsapp_close_links(uuid[], text) to service_role;

-- ── 3) Collegamenti per canale ───────────────────────────────────────────────
create or replace function public.channel_link_start(p_channel text, p_code_hash text)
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
    raise exception 'Dalla chat non si possono modificare le impostazioni: usa il sito.'
      using errcode = 'P0261', detail = 'channel_link_start';
  end if;
  if v_user is null then
    raise exception 'Utente non autenticato.' using errcode = 'P0001';
  end if;
  if p_channel is null or p_channel not in ('whatsapp', 'telegram') then
    raise exception 'Canale non valido.' using errcode = 'P0262';
  end if;
  v_org := public.current_organization_id();
  if v_org is null then
    raise exception 'Nessuna organizzazione attiva per questo utente.' using errcode = 'P0043';
  end if;
  if public.current_org_role() is null then
    raise exception 'Non fai parte di questa organizzazione.' using errcode = 'P0050';
  end if;
  if p_code_hash is null or p_code_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Codice di verifica non valido.' using errcode = 'P0262';
  end if;
  if exists (select 1 from public.whatsapp_links
              where user_id = v_user and channel = p_channel and status = 'active') then
    raise exception '% è già collegato: scollega il collegamento attuale prima di crearne un altro.',
      case p_channel when 'telegram' then 'Telegram' else 'WhatsApp' end
      using errcode = 'P0262';
  end if;
  update public.whatsapp_links
     set status = 'revoked', revoked_at = now(), code_hash = null, revoked_reason = 'replaced'
   where user_id = v_user and channel = p_channel and status = 'pending';
  insert into public.whatsapp_links (organization_id, user_id, channel, status, code_hash, code_expires_at)
  values (v_org, v_user, p_channel, 'pending', p_code_hash, v_exp)
  returning id into v_id;
  return jsonb_build_object('id', v_id, 'expires_at', v_exp, 'channel', p_channel);
end;
$$;

create or replace function public.channel_link_status(p_channel text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select jsonb_build_object(
      'status', case when l.status = 'pending' and l.code_expires_at <= now() then 'expired' else l.status end,
      'channel', l.channel,
      'display_hint', l.display_hint,
      'verified_at', l.verified_at,
      'code_expires_at', l.code_expires_at,
      'last_seen_at', l.last_seen_at)
    from public.whatsapp_links l
    where l.user_id = auth.uid() and l.channel = p_channel and l.status in ('pending', 'active')
    order by l.created_at desc
    limit 1
  ), jsonb_build_object('status', 'none', 'channel', p_channel));
$$;

-- Revoca dal sito, da parte della persona: solo i PROPRI collegamenti di quel canale.
create or replace function public.channel_link_revoke(p_channel text)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_ids  uuid[];
  v_n    integer;
  v_link record;
begin
  if public.request_channel() = 'whatsapp' then
    raise exception 'Dalla chat non si possono modificare le impostazioni: usa il sito.'
      using errcode = 'P0261', detail = 'channel_link_revoke';
  end if;
  if v_user is null then
    raise exception 'Utente non autenticato.' using errcode = 'P0001';
  end if;
  if p_channel is null or p_channel not in ('whatsapp', 'telegram') then
    raise exception 'Canale non valido.' using errcode = 'P0262';
  end if;
  for v_link in
    select id, organization_id, status from public.whatsapp_links
     where user_id = v_user and channel = p_channel and status in ('pending', 'active')
     for update
  loop
    v_ids := array_append(v_ids, v_link.id);
    if v_link.status = 'active' then
      insert into public.audit_logs (org_id, actor_user_id, action, entity_type, entity_id, metadata)
      values (v_link.organization_id, v_user, 'channel.link_revoked', 'channel_link', v_link.id,
              jsonb_build_object('channel', p_channel, 'by', 'self'));
    end if;
  end loop;
  v_n := public.whatsapp_close_links(v_ids, 'self');
  return v_n;
end;
$$;

-- Verifica del codice arrivato in chat. SOLO service role (webhook autenticato).
-- L''organizzazione e il ruolo vengono dal collegamento avviato sul sito: nessun
-- valore del messaggio li sceglie.
create or replace function public.channel_link_claim(
  p_channel         text,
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
  v_link     public.whatsapp_links%rowtype;
  v_identity text := coalesce(nullif(p_wa_user_id, ''), nullif(p_wa_phone, ''));
  v_key      text;
  v_fail     integer;
  v_window   timestamptz;
begin
  if p_channel is null or p_channel not in ('whatsapp', 'telegram') then
    return jsonb_build_object('outcome', 'unknown_code');
  end if;
  if v_identity is null then
    return jsonb_build_object('outcome', 'no_identity');
  end if;
  v_key := encode(sha256(convert_to(p_channel || ':' || v_identity, 'UTF8')), 'hex');

  -- Tentativi ripetuti: contati qui, non nella memoria del processo.
  select failures, window_started_at into v_fail, v_window
    from public.whatsapp_link_attempts where sender_key = v_key for update;
  if found and v_window > now() - interval '10 minutes' and v_fail >= 5 then
    return jsonb_build_object('outcome', 'too_many_attempts');
  end if;

  select * into v_link from public.whatsapp_links
   where code_hash = p_code_hash and status = 'pending' and channel = p_channel
   for update;
  if not found or v_link.code_expires_at <= now() then
    insert into public.whatsapp_link_attempts as a (sender_key, failures, window_started_at, updated_at)
    values (v_key, 1, now(), now())
    on conflict (sender_key) do update
      set failures = case when a.window_started_at > now() - interval '10 minutes' then a.failures + 1 else 1 end,
          window_started_at = case when a.window_started_at > now() - interval '10 minutes' then a.window_started_at else now() end,
          updated_at = now();
    if v_link.id is null then
      return jsonb_build_object('outcome', 'unknown_code');
    end if;
    update public.whatsapp_links
       set status = 'revoked', revoked_at = now(), code_hash = null, revoked_reason = 'expired_code'
     where id = v_link.id;
    return jsonb_build_object('outcome', 'expired_code');
  end if;

  -- Il collegamento vale solo finché chi lo ha avviato fa parte dell''organizzazione.
  if not exists (
    select 1 from public.org_members m
     where m.user_id = v_link.user_id and m.organization_id = v_link.organization_id
  ) then
    update public.whatsapp_links
       set status = 'revoked', revoked_at = now(), code_hash = null, revoked_reason = 'member_removed'
     where id = v_link.id;
    return jsonb_build_object('outcome', 'not_member');
  end if;
  if exists (
    select 1 from public.whatsapp_links o
     where o.status = 'active' and o.id <> v_link.id
       and ((nullif(p_wa_user_id, '') is not null and o.wa_user_id = p_wa_user_id)
         or (nullif(p_wa_phone, '') is not null and o.wa_phone = p_wa_phone))
  ) then
    return jsonb_build_object('outcome', 'sender_already_linked');
  end if;
  begin
    update public.whatsapp_links
       set status = 'active', verified_at = now(), last_seen_at = now(),
           code_hash = null, code_expires_at = null,
           wa_user_id = nullif(p_wa_user_id, ''), wa_phone = nullif(p_wa_phone, ''),
           phone_number_id = p_phone_number_id, display_hint = p_display_hint
     where id = v_link.id;
  exception when unique_violation then
    -- Due persone con due codici diversi e la STESSA identità, nello stesso istante:
    -- l''indice unico ne lascia passare una sola.
    return jsonb_build_object('outcome', 'sender_already_linked');
  end;
  delete from public.whatsapp_link_attempts where sender_key = v_key;
  insert into public.audit_logs (org_id, actor_user_id, action, entity_type, entity_id, metadata)
  values (v_link.organization_id, v_link.user_id, 'channel.link_verified', 'channel_link', v_link.id,
          jsonb_build_object('channel', p_channel));
  return jsonb_build_object('outcome', 'linked', 'link_id', v_link.id,
                            'organization_id', v_link.organization_id, 'user_id', v_link.user_id);
end;
$$;

revoke all on function public.channel_link_start(text, text) from public, anon;
revoke all on function public.channel_link_status(text) from public, anon;
revoke all on function public.channel_link_revoke(text) from public, anon;
revoke all on function public.channel_link_claim(text, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.channel_link_start(text, text) to authenticated;
grant execute on function public.channel_link_status(text) to authenticated;
grant execute on function public.channel_link_revoke(text) to authenticated;
grant execute on function public.channel_link_claim(text, text, text, text, text, text) to service_role;

-- Firme 088/089: restano, sul canale 'whatsapp'.
create or replace function public.whatsapp_link_start(p_code_hash text)
returns jsonb language sql security definer set search_path = '' as $$
  select public.channel_link_start('whatsapp', p_code_hash);
$$;
create or replace function public.whatsapp_link_revoke()
returns integer language sql security definer set search_path = '' as $$
  select public.channel_link_revoke('whatsapp');
$$;
create or replace function public.whatsapp_link_status()
returns jsonb language sql stable security definer set search_path = '' as $$
  select public.channel_link_status('whatsapp');
$$;
create or replace function public.whatsapp_link_claim(
  p_code_hash text, p_wa_user_id text, p_wa_phone text, p_phone_number_id text, p_display_hint text
)
returns jsonb language sql security definer set search_path = '' as $$
  select public.channel_link_claim('whatsapp', p_code_hash, p_wa_user_id, p_wa_phone, p_phone_number_id, p_display_hint);
$$;
revoke all on function public.whatsapp_link_start(text) from public, anon;
revoke all on function public.whatsapp_link_revoke() from public, anon;
revoke all on function public.whatsapp_link_status() from public, anon;
revoke all on function public.whatsapp_link_claim(text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.whatsapp_link_start(text) to authenticated;
grant execute on function public.whatsapp_link_revoke() to authenticated;
grant execute on function public.whatsapp_link_status() to authenticated;
grant execute on function public.whatsapp_link_claim(text, text, text, text, text) to service_role;

-- ── 4) org_members: un utente, una organizzazione; scritture solo dalle RPC ──
-- Il limite dell''MVP (002: «un utente appartiene a una sola organizzazione») reso
-- esplicito: una seconda appartenenza renderebbe ambigua l''organizzazione attiva.
create or replace function public.fn_org_members_single_org()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- Due inserimenti contemporanei per lo stesso utente passano uno alla volta.
  perform pg_advisory_xact_lock(hashtextextended('org_members:' || new.user_id::text, 0));
  if exists (
    select 1 from public.org_members m
     where m.user_id = new.user_id and m.organization_id <> new.organization_id
  ) then
    raise exception 'Questo account appartiene già a un''altra organizzazione: un account può far parte di una sola.'
      using errcode = 'P0329';
  end if;
  return new;
end;
$$;
drop trigger if exists trg_org_members_single_org on public.org_members;
create trigger trg_org_members_single_org
  before insert on public.org_members
  for each row execute function public.fn_org_members_single_org();

-- Chi esce dall''organizzazione perde, nella stessa transazione, collegamenti
-- attivi, proposte aperte e risposte non consegnate. Un codice ancora in attesa
-- resta com''è: lo chiude channel_link_claim rispondendo «not_member» (089-6c).
create or replace function public.fn_org_member_removed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.whatsapp_close_links(
    array(select l.id from public.whatsapp_links l
           where l.user_id = old.user_id and l.organization_id = old.organization_id
             and l.status = 'active'),
    'member_removed');
  return old;
end;
$$;
drop trigger if exists trg_org_member_removed on public.org_members;
create trigger trg_org_member_removed
  after delete on public.org_members
  for each row execute function public.fn_org_member_removed();

-- Le scritture dirette del titolare (009) sono sostituite dalle RPC team_*.
drop policy if exists "org_members_insert" on public.org_members;
drop policy if exists "org_members_update" on public.org_members;
drop policy if exists "org_members_delete" on public.org_members;
revoke insert, update, delete on public.org_members from anon, authenticated;

-- ── 5) Inviti ────────────────────────────────────────────────────────────────
create table if not exists public.org_invites (
  id               uuid        primary key default gen_random_uuid(),
  organization_id  uuid        not null references public.organizations(id) on delete cascade,
  email            text        not null check (email = lower(email) and char_length(email) between 3 and 254),
  role             public.org_role not null check (role in ('baker', 'viewer')),
  token_hash       text        not null check (token_hash ~ '^[0-9a-f]{64}$'),
  status           text        not null default 'pending'
                               check (status in ('pending', 'accepted', 'revoked', 'expired')),
  expires_at       timestamptz not null,
  invited_by       uuid        references auth.users(id) on delete set null,
  accepted_by      uuid        references auth.users(id) on delete set null,
  accepted_at      timestamptz,
  revoked_by       uuid        references auth.users(id) on delete set null,
  revoked_at       timestamptz,
  created_at       timestamptz not null default now(),
  constraint org_invites_accepted_check check (status <> 'accepted' or (accepted_by is not null and accepted_at is not null))
);
comment on table public.org_invites is
  'Inviti a entrare in una pasticceria (095). Legati all''email, a scadenza, monouso. Nel database solo l''impronta del token. Nessun accesso diretto dal client: solo le RPC team_*.';
create unique index if not exists org_invites_token_hash on public.org_invites (token_hash);
create unique index if not exists org_invites_one_pending_per_email
  on public.org_invites (organization_id, email) where status = 'pending';
create index if not exists org_invites_org_status on public.org_invites (organization_id, status, created_at desc);

alter table public.org_invites enable row level security;
revoke all on public.org_invites from public, anon, authenticated;
grant all on public.org_invites to service_role;

drop trigger if exists trg_whatsapp_forbid_settings on public.org_invites;
create trigger trg_whatsapp_forbid_settings
  before insert or update or delete on public.org_invites
  for each row execute function public.fn_whatsapp_forbid_settings();

-- ── 6) Gestione del team: solo il titolare, solo la propria organizzazione ───
-- Interna: chi chiama deve essere titolare della propria organizzazione ADESSO.
-- Con `p_lock` le modifiche al team della stessa organizzazione passano una alla
-- volta (due titolari che si declassano a vicenda non lasciano l''organizzazione
-- senza titolare).
create or replace function public.team_assert_owner(p_lock boolean)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_org  uuid;
begin
  if public.request_channel() = 'whatsapp' then
    raise exception 'Dalla chat non si possono modificare le impostazioni: usa il sito.'
      using errcode = 'P0261', detail = 'team';
  end if;
  if v_user is null then
    raise exception 'Utente non autenticato.' using errcode = 'P0001';
  end if;
  v_org := public.current_organization_id();
  if v_org is null then
    raise exception 'Nessuna organizzazione attiva per questo utente.' using errcode = 'P0043';
  end if;
  if p_lock then
    perform pg_advisory_xact_lock(hashtextextended('team:' || v_org::text, 0));
  end if;
  if not exists (
    select 1 from public.org_members m
     where m.user_id = v_user and m.organization_id = v_org and m.role = 'owner'
  ) then
    raise exception 'Solo il titolare può gestire le persone della pasticceria.' using errcode = 'P0325';
  end if;
  return v_org;
end;
$$;
revoke all on function public.team_assert_owner(boolean) from public, anon, authenticated;

create or replace function public.team_overview()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_org uuid := public.team_assert_owner(false);
begin
  return jsonb_build_object(
    'members', coalesce((
      select jsonb_agg(jsonb_build_object(
        'user_id', m.user_id,
        'email', u.email,
        'role', m.role,
        'joined_at', m.created_at,
        'is_self', m.user_id = auth.uid(),
        'links', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', l.id, 'channel', l.channel, 'status', l.status, 'display_hint', l.display_hint,
            'verified_at', l.verified_at, 'last_seen_at', l.last_seen_at) order by l.channel)
            from public.whatsapp_links l
           where l.user_id = m.user_id and l.organization_id = v_org and l.status = 'active'
        ), '[]'::jsonb)
      ) order by (m.role = 'owner') desc, m.created_at)
        from public.org_members m
        join auth.users u on u.id = m.user_id
       where m.organization_id = v_org
    ), '[]'::jsonb),
    'invites', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', i.id, 'email', i.email, 'role', i.role,
        'status', case when i.expires_at <= now() then 'expired' else 'pending' end,
        'created_at', i.created_at, 'expires_at', i.expires_at) order by i.created_at desc)
        from public.org_invites i
       where i.organization_id = v_org and i.status = 'pending'
    ), '[]'::jsonb)
  );
end;
$$;

create or replace function public.team_invite_create(p_email text, p_role public.org_role, p_token_hash text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_org   uuid := public.team_assert_owner(true);
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_id    uuid;
  v_exp   timestamptz := now() + interval '7 days';
begin
  if v_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' or char_length(v_email) > 254 then
    raise exception 'Indirizzo email non valido.' using errcode = 'P0320';
  end if;
  if p_role is null or p_role not in ('baker', 'viewer') then
    raise exception 'Un invito può assegnare solo il ruolo di collaboratore o di sola lettura.' using errcode = 'P0320';
  end if;
  if p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'Invito non valido.' using errcode = 'P0320';
  end if;
  if exists (
    select 1 from public.org_members m join auth.users u on u.id = m.user_id
     where m.organization_id = v_org and lower(u.email) = v_email
  ) then
    raise exception 'Questa persona fa già parte della pasticceria.' using errcode = 'P0324';
  end if;
  -- Un nuovo invito alla stessa email sostituisce quello in attesa: il vecchio link non vale più.
  update public.org_invites
     set status = 'revoked', revoked_by = auth.uid(), revoked_at = now()
   where organization_id = v_org and email = v_email and status = 'pending';
  if (select count(*) from public.org_invites
       where organization_id = v_org and status = 'pending' and expires_at > now()) >= 50 then
    raise exception 'Ci sono già troppi inviti in attesa: revocane qualcuno prima di crearne altri.' using errcode = 'P0328';
  end if;
  insert into public.org_invites (organization_id, email, role, token_hash, expires_at, invited_by)
  values (v_org, v_email, p_role, p_token_hash, v_exp, auth.uid())
  returning id into v_id;
  insert into public.audit_logs (org_id, actor_user_id, action, entity_type, entity_id, metadata)
  values (v_org, auth.uid(), 'team.invite_created', 'org_invite', v_id, jsonb_build_object('role', p_role));
  return jsonb_build_object('id', v_id, 'expires_at', v_exp);
end;
$$;

create or replace function public.team_invite_revoke(p_invite_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_org uuid := public.team_assert_owner(true);
begin
  update public.org_invites
     set status = 'revoked', revoked_by = auth.uid(), revoked_at = now()
   where id = p_invite_id and organization_id = v_org and status = 'pending';
  if not found then
    raise exception 'Invito non trovato o non più in attesa.' using errcode = 'P0320';
  end if;
  insert into public.audit_logs (org_id, actor_user_id, action, entity_type, entity_id, metadata)
  values (v_org, auth.uid(), 'team.invite_revoked', 'org_invite', p_invite_id, '{}'::jsonb);
end;
$$;

-- Anteprima per chi apre il link: i dettagli dell''invito si vedono SOLO con
-- l''account a cui è destinato.
create or replace function public.team_invite_preview(p_token_hash text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_user   uuid := auth.uid();
  v_invite public.org_invites%rowtype;
  v_email  text;
  v_ok     boolean;
  v_other  uuid;
begin
  if v_user is null then
    raise exception 'Utente non autenticato.' using errcode = 'P0001';
  end if;
  if p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('status', 'unknown');
  end if;
  select * into v_invite from public.org_invites where token_hash = p_token_hash;
  if not found then
    return jsonb_build_object('status', 'unknown');
  end if;
  select lower(u.email), u.email_confirmed_at is not null into v_email, v_ok from auth.users u where u.id = v_user;
  if v_email is distinct from v_invite.email then
    return jsonb_build_object('status', 'wrong_account');
  end if;
  select m.organization_id into v_other from public.org_members m where m.user_id = v_user limit 1;
  return jsonb_build_object(
    'status', case
      when v_invite.status = 'accepted' and v_invite.accepted_by = v_user then 'already_accepted'
      when v_invite.status = 'accepted' then 'used'
      when v_invite.status = 'revoked' then 'revoked'
      when v_invite.status = 'expired' or v_invite.expires_at <= now() then 'expired'
      when not v_ok then 'unverified_email'
      when v_other = v_invite.organization_id then 'already_member'
      when v_other is not null then 'already_in_org'
      else 'valid' end,
    'organization_name', (select o.name from public.organizations o where o.id = v_invite.organization_id),
    'role', v_invite.role,
    'expires_at', v_invite.expires_at);
end;
$$;

-- Accettazione: una volta sola, dalla persona a cui l''invito è destinato.
create or replace function public.team_invite_accept(p_token_hash text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user   uuid := auth.uid();
  v_invite public.org_invites%rowtype;
  v_email  text;
  v_ok     boolean;
  v_other  uuid;
begin
  if public.request_channel() = 'whatsapp' then
    raise exception 'Dalla chat non si possono modificare le impostazioni: usa il sito.'
      using errcode = 'P0261', detail = 'team_invite_accept';
  end if;
  if v_user is null then
    raise exception 'Utente non autenticato.' using errcode = 'P0001';
  end if;
  if p_token_hash is null or p_token_hash !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('outcome', 'unknown');
  end if;
  select * into v_invite from public.org_invites where token_hash = p_token_hash for update;
  if not found then
    return jsonb_build_object('outcome', 'unknown');
  end if;
  select lower(u.email), u.email_confirmed_at is not null into v_email, v_ok from auth.users u where u.id = v_user;
  if v_email is distinct from v_invite.email then
    return jsonb_build_object('outcome', 'wrong_account');
  end if;
  if v_invite.status = 'accepted' then
    return jsonb_build_object('outcome', case when v_invite.accepted_by = v_user then 'already_accepted' else 'used' end);
  end if;
  if v_invite.status = 'revoked' then
    return jsonb_build_object('outcome', 'revoked');
  end if;
  if v_invite.status = 'expired' or v_invite.expires_at <= now() then
    update public.org_invites set status = 'expired' where id = v_invite.id and status = 'pending';
    return jsonb_build_object('outcome', 'expired');
  end if;
  if not v_ok then
    return jsonb_build_object('outcome', 'unverified_email');
  end if;
  -- Stesso lucchetto del trigger su org_members: accettazione e onboarding non si incrociano.
  perform pg_advisory_xact_lock(hashtextextended('org_members:' || v_user::text, 0));
  select m.organization_id into v_other from public.org_members m where m.user_id = v_user limit 1;
  if v_other is not null then
    return jsonb_build_object('outcome', case when v_other = v_invite.organization_id then 'already_member' else 'already_in_org' end);
  end if;
  insert into public.org_members (organization_id, user_id, role)
  values (v_invite.organization_id, v_user, v_invite.role);
  update public.org_invites
     set status = 'accepted', accepted_by = v_user, accepted_at = now()
   where id = v_invite.id;
  insert into public.audit_logs (org_id, actor_user_id, action, entity_type, entity_id, metadata)
  values (v_invite.organization_id, v_user, 'team.invite_accepted', 'org_invite', v_invite.id,
          jsonb_build_object('role', v_invite.role));
  return jsonb_build_object('outcome', 'accepted', 'organization_id', v_invite.organization_id, 'role', v_invite.role);
end;
$$;

create or replace function public.team_member_set_role(p_user_id uuid, p_role public.org_role)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_org uuid := public.team_assert_owner(true);
  v_old public.org_role;
begin
  if p_role is null then
    raise exception 'Ruolo non valido.' using errcode = 'P0320';
  end if;
  if p_user_id = auth.uid() then
    raise exception 'Non puoi cambiare il tuo ruolo: lo cambia un altro titolare.' using errcode = 'P0327';
  end if;
  select m.role into v_old from public.org_members m
   where m.organization_id = v_org and m.user_id = p_user_id for update;
  if not found then
    raise exception 'Persona non trovata nella tua pasticceria.' using errcode = 'P0325';
  end if;
  if v_old = p_role then
    return;
  end if;
  if v_old = 'owner' and (select count(*) from public.org_members m
                           where m.organization_id = v_org and m.role = 'owner') <= 1 then
    raise exception 'La pasticceria deve avere almeno un titolare.' using errcode = 'P0326';
  end if;
  update public.org_members set role = p_role
   where organization_id = v_org and user_id = p_user_id;
  insert into public.audit_logs (org_id, actor_user_id, action, entity_type, entity_id, metadata)
  values (v_org, auth.uid(), 'team.role_changed', 'org_member', p_user_id,
          jsonb_build_object('from', v_old, 'to', p_role));
end;
$$;

create or replace function public.team_member_remove(p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_org uuid := public.team_assert_owner(true);
  v_old public.org_role;
begin
  if p_user_id = auth.uid() then
    raise exception 'Non puoi rimuovere te stesso dalla pasticceria.' using errcode = 'P0327';
  end if;
  select m.role into v_old from public.org_members m
   where m.organization_id = v_org and m.user_id = p_user_id for update;
  if not found then
    raise exception 'Persona non trovata nella tua pasticceria.' using errcode = 'P0325';
  end if;
  if v_old = 'owner' and (select count(*) from public.org_members m
                           where m.organization_id = v_org and m.role = 'owner') <= 1 then
    raise exception 'La pasticceria deve avere almeno un titolare.' using errcode = 'P0326';
  end if;
  -- Il trigger trg_org_member_removed chiude collegamenti, proposte e risposte pendenti.
  delete from public.org_members where organization_id = v_org and user_id = p_user_id;
  insert into public.audit_logs (org_id, actor_user_id, action, entity_type, entity_id, metadata)
  values (v_org, auth.uid(), 'team.member_removed', 'org_member', p_user_id, jsonb_build_object('role', v_old));
end;
$$;

-- Il titolare chiude il collegamento di un membro. Non può crearne uno al suo
-- posto: un collegamento nasce solo dalla sessione della persona e dal suo canale.
create or replace function public.team_member_revoke_link(p_link_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_org  uuid := public.team_assert_owner(true);
  v_link public.whatsapp_links%rowtype;
begin
  select * into v_link from public.whatsapp_links
   where id = p_link_id and organization_id = v_org and status in ('pending', 'active')
   for update;
  if not found then
    raise exception 'Collegamento non trovato nella tua pasticceria.' using errcode = 'P0325';
  end if;
  perform public.whatsapp_close_links(array[v_link.id],
    case when v_link.user_id = auth.uid() then 'self' else 'owner' end);
  insert into public.audit_logs (org_id, actor_user_id, action, entity_type, entity_id, metadata)
  values (v_org, auth.uid(), 'channel.link_revoked', 'channel_link', v_link.id,
          jsonb_build_object('channel', v_link.channel, 'by', case when v_link.user_id = auth.uid() then 'self' else 'owner' end,
                             'member', v_link.user_id));
end;
$$;

revoke all on function public.team_overview() from public, anon;
revoke all on function public.team_invite_create(text, public.org_role, text) from public, anon;
revoke all on function public.team_invite_revoke(uuid) from public, anon;
revoke all on function public.team_invite_preview(text) from public, anon;
revoke all on function public.team_invite_accept(text) from public, anon;
revoke all on function public.team_member_set_role(uuid, public.org_role) from public, anon;
revoke all on function public.team_member_remove(uuid) from public, anon;
revoke all on function public.team_member_revoke_link(uuid) from public, anon;
grant execute on function public.team_overview() to authenticated;
grant execute on function public.team_invite_create(text, public.org_role, text) to authenticated;
grant execute on function public.team_invite_revoke(uuid) to authenticated;
grant execute on function public.team_invite_preview(text) to authenticated;
grant execute on function public.team_invite_accept(text) to authenticated;
grant execute on function public.team_member_set_role(uuid, public.org_role) to authenticated;
grant execute on function public.team_member_remove(uuid) to authenticated;
grant execute on function public.team_member_revoke_link(uuid) to authenticated;

notify pgrst, 'reload schema';
