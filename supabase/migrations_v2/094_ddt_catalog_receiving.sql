-- =============================================================================
-- 094_ddt_catalog_receiving.sql — DDT → catalogo → ricevimento, un solo comando.
--
--   1) supplier_item_links: il collegamento VERIFICATO fra un articolo di un
--      fornitore (codice articolo, oppure descrizione quando il codice manca) e
--      un ingrediente della pasticceria. Nasce da una scelta esplicita di chi
--      opera (conferma del DDT, «Associa» o «Crea prodotto» sul ricevimento) e si
--      corregge allo stesso modo. Scrivono solo le RPC.
--   2) purchase_receipt_lines: ciò che RIPORTA IL DOCUMENTO (quantità e unità
--      com'erano scritte, chiave della riga nel documento) resta distinto da ciò
--      che chi opera DICHIARA ARRIVATO (`qty_received`, con `received_basis`:
--      «come da documento» oppure quantità detta). Una riga che non si può
--      caricare porta il suo motivo (`open_reason`).
--   3) receive_delivery_note: UNA transazione per creare i prodotti nuovi,
--      registrare i collegamenti, scrivere le righe del ricevimento e caricare il
--      magazzino con `complete_purchase_receipt` (unico write-path del carico,
--      invariato). Chiave di comando (089): stessa chiave e stessi dati = stesso
--      esito; stessa chiave e dati diversi = P0270. Lo stato visto nel riepilogo
--      (ricevimento, righe, quantità già caricate) si confronta sotto lock:
--      se è cambiato non si applica nulla (P0290). Una riga rimasta aperta o
--      una lettura parziale del documento (`incomplete`) non lasciano il
--      ricevimento «completato». Modalità `catalog`: solo prodotti e
--      collegamenti, nessun ricevimento e nessun movimento.
--   4) attach_receipt_document: lega il documento archiviato al ricevimento
--      anche quando il ricevimento è già chiuso. L'allegato vive fuori dalla
--      transazione del carico: può fallire senza toccarlo.
--
-- Additiva: nessuna funzione esistente cambia firma o corpo. Il carico resta
-- `qty_received − qty_posted` dentro complete_purchase_receipt.
-- =============================================================================

-- ── 1) Collegamenti verificati articolo del fornitore → ingrediente ──────────
create table if not exists public.supplier_item_links (
  id                    uuid primary key default gen_random_uuid(),
  organization_id       uuid not null references public.organizations(id) on delete cascade,
  supplier_id           uuid not null,
  item_key              text not null
    constraint supplier_item_links_key_check check (item_key ~ '^(code|name):.{1,220}$'),
  item_code             text
    constraint supplier_item_links_code_check check (item_code is null or char_length(item_code) between 1 and 60),
  item_description      text not null
    constraint supplier_item_links_description_check check (char_length(btrim(item_description)) between 1 and 300),
  ingredient_product_id uuid not null,
  verified_by           uuid,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  constraint supplier_item_links_unique unique (organization_id, supplier_id, item_key),
  constraint supplier_item_links_supplier_same_org
    foreign key (organization_id, supplier_id) references public.suppliers(organization_id, id) on delete cascade,
  constraint supplier_item_links_product_same_org
    foreign key (organization_id, ingredient_product_id) references public.ingredient_products(organization_id, id) on delete cascade
);
comment on table public.supplier_item_links is
  'Collegamento verificato fra un articolo di un fornitore (codice, o descrizione senza codice) e un ingrediente (094). Scritta solo dalle RPC.';
create index if not exists idx_supplier_item_links_product on public.supplier_item_links (ingredient_product_id);

alter table public.supplier_item_links enable row level security;
revoke all on public.supplier_item_links from public, anon, authenticated;
grant select on public.supplier_item_links to authenticated;
drop policy if exists supplier_item_links_select on public.supplier_item_links;
create policy supplier_item_links_select on public.supplier_item_links
  for select to authenticated using (organization_id = public.current_organization_id());

-- Interna: scrive o corregge un collegamento. I controlli di ruolo e di
-- organizzazione li fa chi la chiama.
create or replace function public.supplier_item_link_upsert(
  p_org uuid, p_supplier uuid, p_key text, p_code text, p_description text, p_product uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.supplier_item_links
    (organization_id, supplier_id, item_key, item_code, item_description, ingredient_product_id, verified_by)
  values
    (p_org, p_supplier, p_key, nullif(btrim(coalesce(p_code, '')), ''), left(btrim(p_description), 300), p_product, auth.uid())
  on conflict (organization_id, supplier_id, item_key) do update
    set ingredient_product_id = excluded.ingredient_product_id,
        item_code             = coalesce(excluded.item_code, public.supplier_item_links.item_code),
        item_description      = excluded.item_description,
        verified_by           = excluded.verified_by,
        updated_at            = now();
end;
$$;
revoke all on function public.supplier_item_link_upsert(uuid, uuid, text, text, text, uuid) from public, anon, authenticated;

-- Dal sito: «questo articolo del fornitore è questo ingrediente» (oppure, con
-- p_product nullo, «non lo è più»). Stessa tabella che legge la chat.
create or replace function public.set_supplier_item_link(
  p_supplier_id uuid, p_item_key text, p_item_code text, p_item_description text, p_ingredient_product_id uuid
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_org uuid := public.current_organization_id();
begin
  perform public.assert_org_writer('set_supplier_item_link');
  if p_item_key is null or p_item_key !~ '^(code|name):.{1,220}$' then
    raise exception 'Articolo del fornitore non valido.' using errcode = 'P0001';
  end if;
  if not exists (select 1 from suppliers where id = p_supplier_id and organization_id = v_org) then
    raise exception 'Fornitore non trovato.' using errcode = 'P0044';
  end if;
  if p_ingredient_product_id is null then
    delete from supplier_item_links
     where organization_id = v_org and supplier_id = p_supplier_id and item_key = p_item_key;
    return;
  end if;
  if not exists (select 1 from ingredient_products where id = p_ingredient_product_id and organization_id = v_org) then
    raise exception 'Ingrediente non trovato in questa organizzazione.' using errcode = 'P0045';
  end if;
  perform public.supplier_item_link_upsert(
    v_org, p_supplier_id, p_item_key, p_item_code, coalesce(nullif(btrim(p_item_description), ''), p_item_key), p_ingredient_product_id);
end;
$$;
revoke all on function public.set_supplier_item_link(uuid, text, text, text, uuid) from public, anon;
grant execute on function public.set_supplier_item_link(uuid, text, text, text, uuid) to authenticated;

-- ── 2) Righe di ricevimento: documentato ≠ dichiarato arrivato ───────────────
alter table public.purchase_receipt_lines
  add column if not exists qty_documented numeric(12,4)
    constraint purchase_receipt_lines_qty_documented_check check (qty_documented is null or qty_documented > 0),
  add column if not exists document_unit text
    constraint purchase_receipt_lines_document_unit_check check (document_unit is null or char_length(document_unit) between 1 and 20),
  add column if not exists document_key text
    constraint purchase_receipt_lines_document_key_check check (document_key is null or char_length(document_key) between 3 and 240),
  add column if not exists open_reason text
    constraint purchase_receipt_lines_open_reason_check check (open_reason is null or char_length(open_reason) between 1 and 300),
  add column if not exists received_basis text
    constraint purchase_receipt_lines_received_basis_check check (received_basis is null or received_basis in ('as_document', 'stated'));

comment on column public.purchase_receipt_lines.qty_documented is
  'Quantità riportata dal documento (DDT), nell''unità scritta in document_unit. È ciò che il documento dice, non ciò che è arrivato (094).';
comment on column public.purchase_receipt_lines.document_unit is
  'Unità com''è scritta sul documento (KG, CFZ, CT…): può non essere una unità del gestionale.';
comment on column public.purchase_receipt_lines.document_key is
  'Identità della riga nel documento (codice articolo, o descrizione): la stessa riga riletta torna qui, non ne nasce una seconda.';
comment on column public.purchase_receipt_lines.open_reason is
  'Perché la riga del documento non è stata caricata (prodotto da collegare, unità non convertibile, quantità non leggibile).';
comment on column public.purchase_receipt_lines.received_basis is
  'as_document = chi ha confermato ha dichiarato arrivata la quantità del documento · stated = quantità detta da chi ha ricevuto.';

-- La stessa riga del documento, una sola riga nel ricevimento.
create unique index if not exists uq_receipt_lines_document_key
  on public.purchase_receipt_lines (receipt_id, document_key)
  where document_key is not null;

-- Ciò che il documento riporta non si riscrive da un client: lo scrive la conferma.
create or replace function public.fn_receipt_line_document_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if not public.is_direct_client_write() then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if new.qty_documented is not null or new.document_unit is not null or new.document_key is not null then
      raise exception 'I dati del documento sulla riga li scrive solo la conferma del DDT.' using errcode = 'P0051';
    end if;
    return new;
  end if;
  if new.qty_documented is distinct from old.qty_documented
     or new.document_unit is distinct from old.document_unit
     or new.document_key is distinct from old.document_key then
    raise exception 'I dati del documento sulla riga non si modificano: correggi la quantità arrivata.' using errcode = 'P0051';
  end if;
  return new;
end;
$$;
drop trigger if exists trg_receipt_line_document_guard on public.purchase_receipt_lines;
create trigger trg_receipt_line_document_guard
  before insert or update on public.purchase_receipt_lines
  for each row execute function public.fn_receipt_line_document_guard();

-- Il ricevimento valido di un DDT: stesso fornitore, numero e data, con o senza
-- ordine. La usano sia l'anteprima (per dire «già ricevuto») sia la conferma
-- (per non aprirne un secondo): una sola definizione dell'identità.
create or replace function public.find_delivery_note_receipt(p_supplier_id uuid, p_number text, p_date date)
returns uuid
language sql
stable
security definer
set search_path = public
as $$
  select r.id
    from purchase_receipts r
   where r.organization_id = public.current_organization_id()
     and r.supplier_id = p_supplier_id
     and r.status <> 'cancelled'
     and nullif(btrim(coalesce(p_number, '')), '') is not null
     and p_date is not null
     and lower(btrim(r.ddt_number)) = lower(btrim(p_number))
     and r.ddt_date = p_date
   order by r.created_at desc
   limit 1;
$$;
revoke all on function public.find_delivery_note_receipt(uuid, text, date) from public, anon;
grant execute on function public.find_delivery_note_receipt(uuid, text, date) to authenticated;

-- ── 3) Il comando: prodotti, collegamenti, righe e carico in una transazione ─
create or replace function public.receive_delivery_note(p_command jsonb, p_request_key uuid default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user     uuid := auth.uid();
  v_org      uuid := public.current_organization_id();
  v_mode     text := p_command->>'mode';
  v_supplier uuid := nullif(p_command->>'supplier_id', '')::uuid;
  v_number   text := nullif(btrim(coalesce(p_command->>'ddt_number', '')), '');
  v_date     date := nullif(p_command->>'ddt_date', '')::date;
  v_order    uuid := nullif(p_command->>'order_id', '')::uuid;
  v_seen     uuid := nullif(p_command->>'receipt_id', '')::uuid;
  v_lines    jsonb := coalesce(p_command->'lines', '[]'::jsonb);
  v_hash     text;
  v_result   jsonb;
  v_found    uuid;
  v_receipt  purchase_receipts%rowtype;
  v_status   receipt_status;
  v_l        jsonb;
  v_n        int := 0;
  v_key      text;
  v_link     text;
  v_code     text;
  v_desc     text;
  v_name     text;
  v_new_unit unit_of_measure;
  v_product  uuid;
  v_pid      uuid;
  v_pname    text;
  v_punit    unit_of_measure;
  v_psupplier uuid;
  v_psku     text;
  v_pactive  boolean;
  v_line     purchase_receipt_lines%rowtype;
  v_line_id  uuid;
  v_seen_posted numeric;
  v_qty      numeric;
  v_unit     unit_of_measure;
  v_target   unit_of_measure;
  v_factor   numeric;
  v_q        numeric(12,4);
  v_expected numeric(12,4);
  v_docq     numeric(12,4);
  v_reason   text;
  v_created  jsonb := '[]'::jsonb;
  v_reused   jsonb := '[]'::jsonb;
  v_linked   int := 0;
  v_touched  uuid[] := '{}';
  v_posted   jsonb := '[]'::jsonb;
  v_open     jsonb := '[]'::jsonb;
  v_to_post  boolean;
  v_incomplete boolean := coalesce((p_command->>'incomplete')::boolean, false);
begin
  perform public.assert_org_writer('receive_delivery_note');
  if v_mode is null or v_mode not in ('receive', 'catalog') then
    raise exception 'receive_delivery_note: modalità non valida' using errcode = 'P0001';
  end if;
  if jsonb_typeof(v_lines) <> 'array' or jsonb_array_length(v_lines) = 0 or jsonb_array_length(v_lines) > 200 then
    raise exception 'receive_delivery_note: righe non valide' using errcode = 'P0001';
  end if;
  if v_supplier is null or not exists (select 1 from suppliers where id = v_supplier and organization_id = v_org) then
    raise exception 'Fornitore non trovato in questa organizzazione.' using errcode = 'P0044';
  end if;
  if v_mode = 'receive' and v_date is null then
    raise exception 'Per registrare la merce serve la data del documento.' using errcode = 'P0001';
  end if;

  -- Stessa richiesta (chiave e contenuto): l'esito già registrato, nessun secondo effetto.
  v_hash := md5(p_command::text);
  v_result := public.command_replay(v_org, p_request_key, 'receipts.delivery_note', v_hash);
  if v_result is not null then
    return v_result;
  end if;

  -- Una conferma alla volta per organizzazione: due persone che propongono lo
  -- stesso prodotto nuovo, o lo stesso DDT, si mettono in fila qui.
  perform pg_advisory_xact_lock(hashtextextended('delivery_note:' || v_org::text, 0));

  -- ── Ricevimento: quello visto nel riepilogo, o nessuno ─────────────────────
  if v_mode = 'receive' then
    v_found := public.find_delivery_note_receipt(v_supplier, v_number, v_date);
    if v_found is null and v_order is not null then
      select id into v_found from purchase_receipts
       where organization_id = v_org and purchase_order_id = v_order and status in ('draft', 'expected', 'partial')
       order by created_at desc limit 1;
    end if;
    if v_found is not null and v_found is distinct from v_seen then
      raise exception 'Per questo documento nel frattempo è stato aperto o registrato un ricevimento: rivedi il riepilogo aggiornato.'
        using errcode = 'P0290', detail = 'receipt';
    end if;
    if v_seen is not null then
      select * into v_receipt from purchase_receipts where id = v_seen for update;
      if not found or v_receipt.organization_id is distinct from v_org
         or v_receipt.purchase_order_id is distinct from v_order
         or (v_receipt.supplier_id is not null and v_receipt.supplier_id is distinct from v_supplier) then
        raise exception 'Il ricevimento di questo documento non è più quello del riepilogo: rivedilo.'
          using errcode = 'P0290', detail = 'receipt';
      end if;
    elsif v_order is not null then
      -- find-or-create canonico della sessione dell'ordine (061). La chiamata sta in un'istruzione
      -- a sé: dentro il WHERE la riga appena creata non sarebbe visibile alla stessa istruzione.
      v_found := public.open_receipt_for_order(v_order, 'bakery', v_number, v_date, null);
      select * into v_receipt from purchase_receipts where id = v_found for update;
      if not found then
        raise exception 'receive_delivery_note: il ricevimento dell''ordine non risulta aperto' using errcode = 'P0001';
      end if;
    else
      insert into purchase_receipts (organization_id, mode, supplier_id, ddt_number, ddt_date, status, created_by, notes)
      values (v_org, 'bakery', v_supplier, v_number, v_date, 'draft', v_user, 'Merce dichiarata arrivata come da DDT.')
      returning * into v_receipt;
    end if;
    if v_receipt.status in ('completed', 'cancelled') then
      raise exception 'Il ricevimento di questo documento è già chiuso: non carico nulla una seconda volta.'
        using errcode = 'P0040';
    end if;
    update purchase_receipts
       set supplier_id = coalesce(supplier_id, v_supplier),
           ddt_number  = coalesce(ddt_number, v_number),
           ddt_date    = coalesce(ddt_date, v_date),
           updated_at  = now()
     where id = v_receipt.id;
  end if;

  -- ── Righe ──────────────────────────────────────────────────────────────────
  for v_l in select value from jsonb_array_elements(v_lines) loop
    v_n := v_n + 1;
    v_key  := v_l->>'key';
    v_link := v_l->>'link';
    v_code := nullif(btrim(coalesce(v_l->>'code', '')), '');
    v_desc := btrim(coalesce(v_l->>'description', ''));
    if v_key is null or char_length(v_key) not between 3 and 240 or v_desc = '' or char_length(v_desc) > 300
       or v_link is null or v_link not in ('existing', 'new', 'open') then
      raise exception 'receive_delivery_note: riga % non valida', v_n using errcode = 'P0001';
    end if;
    if v_mode = 'catalog' and v_link = 'open' then
      raise exception 'receive_delivery_note: riga % senza prodotto in un comando di solo catalogo', v_n using errcode = 'P0001';
    end if;

    -- Prodotto: esistente, nuovo, oppure nessuno (riga che resta aperta).
    v_product := null;
    v_pid := null; v_pname := null; v_punit := null; v_psupplier := null; v_psku := null; v_pactive := null;
    if v_link = 'existing' then
      select id, name, unit into v_pid, v_pname, v_punit from ingredient_products
       where id = nullif(v_l->>'product_id', '')::uuid and organization_id = v_org and is_active;
      if v_pid is null then
        raise exception 'Un ingrediente collegato a «%» non è più disponibile: rivedi il riepilogo.', v_desc
          using errcode = 'P0290', detail = 'product';
      end if;
      v_product := v_pid;
    elsif v_link = 'new' then
      v_name := btrim(coalesce(v_l->>'new_name', ''));
      if v_name = '' or char_length(v_name) > 200
         or coalesce(v_l->>'new_unit', '') not in ('g', 'kg', 'ml', 'l', 'pz', 'bustina', 'foglio') then
        raise exception 'receive_delivery_note: prodotto nuovo della riga % non valido', v_n using errcode = 'P0001';
      end if;
      v_new_unit := (v_l->>'new_unit')::unit_of_measure;
      -- Lo stesso articolo dello stesso fornitore è già a catalogo (un'altra persona
      -- lo ha appena creato): si riusa, non nasce un doppione.
      if v_code is not null then
        select id, name, unit, supplier_id, sku, is_active into v_pid, v_pname, v_punit, v_psupplier, v_psku, v_pactive
          from ingredient_products
         where organization_id = v_org and supplier_id = v_supplier and is_active
           and lower(btrim(sku)) = lower(v_code)
         order by created_at limit 1;
      end if;
      if v_pid is null then
        select id, name, unit, supplier_id, sku, is_active into v_pid, v_pname, v_punit, v_psupplier, v_psku, v_pactive
          from ingredient_products
         where organization_id = v_org and lower(btrim(name)) = lower(v_name)
         order by (name = v_name) desc, created_at limit 1;
        -- Un nome uguale NON basta a dire che è lo stesso prodotto: serve lo stesso
        -- fornitore e nessun codice diverso.
        if v_pid is not null and not (
             v_pactive
             and v_psupplier is not distinct from v_supplier
             and (v_psku is null or v_code is null or lower(btrim(v_psku)) = lower(v_code))) then
          raise exception 'Esiste già un ingrediente «%» che non è questo prodotto: rivedi il riepilogo.', v_pname
            using errcode = 'P0290', detail = 'name';
        end if;
      end if;
      if v_pid is not null then
        if v_punit is distinct from v_new_unit then
          raise exception '«%» è già a catalogo con un''altra unità (%): rivedi il riepilogo.', v_pname, v_punit
            using errcode = 'P0290', detail = 'unit';
        end if;
        v_product := v_pid;
        if not v_reused @> jsonb_build_array(jsonb_build_object('id', v_pid))
           and not v_created @> jsonb_build_array(jsonb_build_object('id', v_pid)) then
          v_reused := v_reused || jsonb_build_object('id', v_pid, 'name', v_pname, 'unit', v_punit);
        end if;
      else
        -- Nasce senza prezzo: un prezzo letto dal DDT non è un prezzo verificato (registro prezzi, 069).
        insert into ingredient_products (organization_id, supplier_id, name, sku, unit, notes)
        values (v_org, v_supplier, v_name, v_code, v_new_unit,
                'Creato dal DDT' || coalesce(' n. ' || v_number, '') || coalesce(' del ' || to_char(v_date, 'DD/MM/YYYY'), '') || '.')
        returning id into v_product;
        v_created := v_created || jsonb_build_object('id', v_product, 'name', v_name, 'unit', v_new_unit);
      end if;
    end if;

    -- Collegamento verificato: la prossima volta questa riga non si chiede più.
    if v_product is not null and coalesce(v_l->>'link_key', '') ~ '^(code|name):.{1,220}$' then
      perform public.supplier_item_link_upsert(v_org, v_supplier, v_l->>'link_key', v_code, v_desc, v_product);
      v_linked := v_linked + 1;
    end if;

    continue when v_mode = 'catalog';

    -- ── Riga del ricevimento ─────────────────────────────────────────────────
    v_line_id     := nullif(v_l->>'line_id', '')::uuid;
    v_seen_posted := coalesce(nullif(v_l->>'seen_posted', '')::numeric, 0);
    v_qty         := nullif(v_l->>'quantity', '')::numeric;
    v_docq        := nullif(v_l->>'doc_quantity', '')::numeric;
    v_reason      := nullif(btrim(coalesce(v_l->>'open_reason', '')), '');
    if coalesce(v_l->>'unit', '') not in ('g', 'kg', 'ml', 'l', 'pz', 'bustina', 'foglio') then
      raise exception 'receive_delivery_note: unità della riga % non valida', v_n using errcode = 'P0001';
    end if;
    v_unit := (v_l->>'unit')::unit_of_measure;
    if v_qty is not null and (v_qty < 0 or v_qty > 1000000) then
      raise exception 'receive_delivery_note: quantità della riga % non valida', v_n using errcode = 'P0001';
    end if;
    if v_qty is not null and v_qty > 0 and v_product is null then
      raise exception 'La riga «%» non ha un prodotto: non si può caricare.', v_desc using errcode = 'P0042';
    end if;
    if coalesce(v_l->>'basis', 'as_document') not in ('as_document', 'stated') then
      raise exception 'receive_delivery_note: provenienza della riga % non valida', v_n using errcode = 'P0001';
    end if;

    v_line := null;
    if v_line_id is not null then
      select * into v_line from purchase_receipt_lines
       where id = v_line_id and receipt_id = v_receipt.id for update;
      if not found or (v_line.document_key is not null and v_line.document_key <> v_key) then
        raise exception 'Le righe del ricevimento sono cambiate dopo il riepilogo: rivedilo.'
          using errcode = 'P0290', detail = 'line';
      end if;
    elsif exists (select 1 from purchase_receipt_lines where receipt_id = v_receipt.id and document_key = v_key) then
      raise exception 'Questa riga del documento è già nel ricevimento: rivedi il riepilogo aggiornato.'
        using errcode = 'P0290', detail = 'line';
    elsif nullif(v_l->>'order_line_id', '') is not null then
      -- Sessione dell'ordine appena aperta: la riga del documento adotta quella della riga d'ordine,
      -- così ordinato, documentato e ricevuto stanno sulla stessa riga.
      select * into v_line from purchase_receipt_lines
       where receipt_id = v_receipt.id and order_line_item_id = (v_l->>'order_line_id')::uuid
         and document_key is null and not (id = any(v_touched))
       order by sort_order, created_at limit 1 for update;
    end if;
    if v_line.id = any(v_touched) then
      raise exception 'receive_delivery_note: due righe del comando puntano alla stessa riga del ricevimento' using errcode = 'P0001';
    end if;
    -- Quantità già caricate: devono essere quelle viste nel riepilogo.
    if coalesce(v_line.qty_posted, 0) <> v_seen_posted then
      raise exception 'Per «%» nel frattempo è stata registrata altra merce: rivedi il riepilogo aggiornato.', v_desc
        using errcode = 'P0290', detail = 'posted';
    end if;
    if v_line.id is not null and v_line.product_id is not null and v_product is not null
       and v_line.product_id <> v_product and v_line.qty_posted > 0 then
      raise exception 'La riga «%» ha già un carico con un altro prodotto: non cambia collegamento.', v_desc
        using errcode = 'P0290', detail = 'product';
    end if;

    -- Unità della riga: quella già in uso se la riga esiste con un carico o viene
    -- dall'ordine; altrimenti quella del comando. Le quantità si convertono, mai si riscrivono.
    v_target := case when v_line.id is not null and (v_line.qty_posted > 0 or v_line.order_line_item_id is not null)
                     then v_line.unit else v_unit end;
    v_factor := unit_conversion_factor(v_unit, v_target);
    if v_factor is null then
      raise exception 'Unità % della riga «%» incompatibile con quella del ricevimento (%).', v_unit, v_desc, v_target
        using errcode = 'P0212';
    end if;
    if v_product is not null then
      select unit, name into v_punit, v_pname from ingredient_products where id = v_product;
      if unit_conversion_factor(v_target, v_punit) is null then
        raise exception 'Unità % della riga «%» incompatibile con «%» (unità %).', v_target, v_desc, v_pname, v_punit
          using errcode = 'P0212';
      end if;
    end if;
    v_q := case when v_qty is null then coalesce(v_line.qty_received, 0) else round(v_qty * v_factor, 4) end;
    if v_q < coalesce(v_line.qty_posted, 0) then
      raise exception 'Per «%» risultano già caricati % %: non si scende sotto con questa conferma.',
        v_desc, trim(to_char(v_line.qty_posted, 'FM999999990.####')), v_target using errcode = 'P0042';
    end if;
    v_expected := nullif(round(coalesce(nullif(v_l->>'expected', '')::numeric, 0) * v_factor, 4), 0);

    if v_line.id is null then
      insert into purchase_receipt_lines (
        receipt_id, product_id, raw_product_name, sku, qty_expected, qty_received, unit, line_status, sort_order,
        qty_documented, document_unit, document_key, open_reason, received_basis)
      values (
        v_receipt.id, v_product, v_desc, v_code, v_expected, v_q, v_target,
        case when v_product is null then 'pending'::receipt_line_status else 'matched'::receipt_line_status end,
        (select count(*) from purchase_receipt_lines where receipt_id = v_receipt.id),
        v_docq, nullif(btrim(coalesce(v_l->>'doc_unit', '')), ''), v_key, v_reason,
        case when v_qty is not null and v_qty > 0 then coalesce(v_l->>'basis', 'as_document') end)
      returning * into v_line;
    else
      update purchase_receipt_lines
         set product_id     = coalesce(v_product, product_id),
             sku            = coalesce(sku, v_code),
             unit           = v_target,
             qty_expected   = coalesce(qty_expected, v_expected),
             qty_received   = v_q,
             qty_documented = coalesce(v_docq, qty_documented),
             document_unit  = coalesce(nullif(btrim(coalesce(v_l->>'doc_unit', '')), ''), document_unit),
             document_key   = v_key,
             open_reason    = v_reason,
             received_basis = case when v_qty is not null and v_q > qty_posted then coalesce(v_l->>'basis', 'as_document') else received_basis end,
             line_status    = case when line_status = 'pending' and coalesce(v_product, product_id) is not null
                                   then 'matched'::receipt_line_status else line_status end
       where id = v_line.id
      returning * into v_line;
    end if;
    v_touched := v_touched || v_line.id;
  end loop;

  -- ── Carico: l'unico write-path, nella stessa transazione ───────────────────
  if v_mode = 'receive' then
    select exists (select 1 from purchase_receipt_lines where receipt_id = v_receipt.id and qty_received > qty_posted)
      into v_to_post;
    select coalesce(jsonb_agg(jsonb_build_object(
             'line_id', l.id, 'key', l.document_key, 'product_id', l.product_id, 'name', p.name,
             'quantity', l.qty_received - l.qty_posted, 'unit', l.unit, 'basis', l.received_basis) order by l.sort_order, l.created_at), '[]'::jsonb)
      into v_posted
      from purchase_receipt_lines l
      join ingredient_products p on p.id = l.product_id
     where l.receipt_id = v_receipt.id and l.id = any(v_touched) and l.qty_received > l.qty_posted;
    if v_to_post then
      v_status := public.complete_purchase_receipt(v_receipt.id);
    else
      v_status := v_receipt.status;
    end if;
    select coalesce(jsonb_agg(jsonb_build_object(
             'line_id', l.id, 'key', l.document_key, 'description', l.raw_product_name, 'reason', l.open_reason)
             order by l.sort_order, l.created_at), '[]'::jsonb)
      into v_open
      from purchase_receipt_lines l
     where l.receipt_id = v_receipt.id and l.open_reason is not null;
    -- Una riga del documento rimasta aperta, o una lettura che può aver perso righe
    -- (`incomplete`), non lasciano il ricevimento «completato».
    if v_status = 'completed' and (jsonb_array_length(v_open) > 0 or v_incomplete) then
      update purchase_receipts set status = 'partial', completed_at = null, updated_at = now() where id = v_receipt.id;
      v_status := 'partial';
    end if;
  end if;

  v_result := jsonb_build_object(
    'mode', v_mode, 'receipt_id', v_receipt.id, 'status', v_status,
    'created', v_created, 'reused', v_reused, 'linked', v_linked,
    'posted', v_posted, 'open', v_open, 'replayed', false);
  perform public.command_store(v_org, p_request_key, 'receipts.delivery_note', v_hash, v_result);
  return v_result;
end;
$$;
revoke all on function public.receive_delivery_note(jsonb, uuid) from public, anon;
grant execute on function public.receive_delivery_note(jsonb, uuid) to authenticated;
comment on function public.receive_delivery_note(jsonb, uuid) is
  'DDT → catalogo → ricevimento in una transazione (094): prodotti nuovi, collegamenti verificati, righe e carico (complete_purchase_receipt). Chiave di comando (P0270), stato visto (P0290).';

-- ── 4) Documento archiviato ↔ ricevimento, anche a ricevimento chiuso ────────
create or replace function public.attach_receipt_document(p_receipt_id uuid, p_document_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_org     uuid := public.current_organization_id();
  v_current uuid;
begin
  perform public.assert_org_writer('attach_receipt_document');
  select source_document_id into v_current from purchase_receipts
   where id = p_receipt_id and organization_id = v_org for update;
  if not found then
    raise exception 'Ricevimento non trovato.' using errcode = 'P0044';
  end if;
  if not exists (
    select 1 from commercial_documents
     where id = p_document_id and organization_id = v_org and document_type = 'delivery_note') then
    raise exception 'Documento non trovato fra i DDT di questa organizzazione.' using errcode = 'P0044';
  end if;
  if v_current is not null then
    return v_current = p_document_id;
  end if;
  update purchase_receipts set source_document_id = p_document_id where id = p_receipt_id;
  return true;
end;
$$;
revoke all on function public.attach_receipt_document(uuid, uuid) from public, anon;
grant execute on function public.attach_receipt_document(uuid, uuid) to authenticated;

notify pgrst, 'reload schema';
