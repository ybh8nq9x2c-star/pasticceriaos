-- =============================================================================
-- 091_reduction_receiving_documents.sql — Reduction System, fase R3 (ADR 015).
--
--   1) Identità di acquisizione dei documenti commerciali: impronta del file
--      (un file già acquisito non genera un secondo documento), legame esplicito
--      per il documento CORRETTO o DISTINTO con lo stesso numero, copertura della
--      lettura (una foto tagliata resta parziale), esito del confronto.
--   2) Provenienza delle righe del documento: letta dal documento, scritta
--      dall'operatore, copiata dall'ordine. Una riga copiata dall'ordine non è
--      una seconda fonte: non può «verificare» l'ordine da cui è stata copiata.
--   3) Anomalie con unità e ricevuto: unit_mismatch, received_mismatch.
--   4) Scansioni di ricevimento ATOMICHE e con chiave: due scansioni fisiche
--      simultanee sono due incrementi; il retry della stessa scansione nessuno.
--      L'incremento è `qty_received = qty_received + n` sotto il lock del
--      ricevimento, non «valore letto + n» scritto dall'applicazione.
--   5) Prezzo da fattura con regola temporale: una fattura più vecchia del
--      prezzo corrente non lo cambia (P0280), salvo richiesta esplicita.
--   6) Documenti, righe e anomalie: il viewer legge, non scrive (policy
--      restrittive). Senza, un UPDATE diretto segnava «controllate» le righe
--      copiate dall'ordine e il documento risultava verificato.
--
-- Nessun dato esistente viene riscritto, tranne il backfill della provenienza
-- (righe caricate dal fornitore = copiate dall'ordine: lo erano già).
-- =============================================================================

-- ── 1) Documenti: identità, copertura, esito del confronto ───────────────────
alter table public.commercial_documents
  add column if not exists content_sha256 text
    constraint commercial_documents_sha_check check (content_sha256 is null or content_sha256 ~ '^[0-9a-f]{64}$'),
  add column if not exists reading_coverage text
    constraint commercial_documents_coverage_check check (reading_coverage is null or reading_coverage in ('complete', 'partial')),
  add column if not exists twin_document_id uuid references public.commercial_documents(id) on delete set null,
  add column if not exists twin_relation text
    constraint commercial_documents_twin_relation_check check (twin_relation is null or twin_relation in ('correction', 'distinct')),
  add column if not exists comparison jsonb;

comment on column public.commercial_documents.content_sha256 is
  'Impronta SHA-256 del file caricato. Lo stesso file non genera un secondo documento (091).';
comment on column public.commercial_documents.reading_coverage is
  'complete = tutte le righe del documento sono state lette · partial = fonte tagliata o lettura troncata: il confronto non può dichiararlo verificato.';
comment on column public.commercial_documents.twin_document_id is
  'Documento con la stessa identità (fornitore, tipo, numero, data) di cui questo è una correzione o da cui è dichiarato distinto.';
comment on column public.commercial_documents.comparison is
  'Esito dell''ultimo confronto ordinato–ricevuto–documentato: limite della verifica, note, cifre per riga (091).';

-- Stesso file nella stessa organizzazione: un solo documento. La corsa fra due
-- caricamenti simultanei la chiude l'indice, non un controllo dell'applicazione.
create unique index if not exists uq_cd_org_sha
  on public.commercial_documents (organization_id, content_sha256)
  where content_sha256 is not null;

-- Identità commerciale nel suo ambito: fornitore, tipo, numero, data. NON è
-- unica (numeri riusati, documenti corretti): serve a trovare i candidati.
create index if not exists idx_cd_identity
  on public.commercial_documents (organization_id, supplier_id, document_type, lower(btrim(document_number)), document_date)
  where document_number is not null;

-- ── 2) Provenienza delle righe ───────────────────────────────────────────────
alter table public.document_line_items
  add column if not exists source text not null default 'operator'
    constraint document_line_items_source_check check (source in ('document_read', 'operator', 'order_copy'));
comment on column public.document_line_items.source is
  'document_read = letta dal documento (PDF o foto) · operator = scritta o controllata dall''operatore · order_copy = copiata dall''ordine, non è una fonte indipendente (091).';

-- Precisione coerente con il registro prezzi (numeric(18,8) dalla 070): una
-- fattura in €/g (0,00045) non deve arrotondarsi a 0,0005 nella riga, e la
-- differenza di prezzo per unità d'ordine non deve sparire a 4 decimali.
alter table public.document_line_items
  alter column unit_price type numeric(18,8),
  alter column price_variance type numeric(18,8);

-- Le righe caricate dal fornitore sono lo snapshot dell'ordine marketplace:
-- erano già copie dell'ordine, ora è dichiarato.
update public.document_line_items l
   set source = 'order_copy'
  from public.commercial_documents d
 where d.id = l.document_id
   and d.marketplace_order_id is not null
   and d.uploaded_by_org_id is distinct from d.organization_id
   and l.source = 'operator';

-- ── 3) Anomalie: unità non confrontabili, documento diverso dal ricevuto ─────
alter table public.document_anomalies drop constraint if exists document_anomalies_anomaly_type_check;
alter table public.document_anomalies
  add constraint document_anomalies_anomaly_type_check check (anomaly_type in (
    'quantity_mismatch', 'price_mismatch', 'extra_item', 'missing_item', 'total_mismatch',
    'unit_mismatch', 'received_mismatch'));

-- ── 4) Scansioni di ricevimento con chiave ───────────────────────────────────
create table if not exists public.purchase_receipt_scans (
  receipt_id uuid not null references public.purchase_receipts(id) on delete cascade,
  scan_key   text not null constraint purchase_receipt_scans_key_check check (char_length(scan_key) between 8 and 80),
  line_id    uuid references public.purchase_receipt_lines(id) on delete set null,
  qty        numeric(12,4) not null check (qty > 0),
  code       text,
  link       text not null,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  primary key (receipt_id, scan_key)
);
comment on table public.purchase_receipt_scans is
  'Una riga per scansione fisica con chiave: il retry della stessa scansione non incrementa due volte (091). Scrive solo apply_receipt_scan.';

alter table public.purchase_receipt_scans enable row level security;
drop policy if exists purchase_receipt_scans_select on public.purchase_receipt_scans;
create policy purchase_receipt_scans_select on public.purchase_receipt_scans
  for select using (exists (
    select 1 from public.purchase_receipts r
     where r.id = purchase_receipt_scans.receipt_id
       and r.organization_id = public.current_organization_id()));
revoke all on public.purchase_receipt_scans from public, anon, authenticated;
grant select on public.purchase_receipt_scans to authenticated;

create or replace function public.apply_receipt_scan(p_receipt_id uuid, p_scan_key text, p_plan jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user    uuid := auth.uid();
  v_org     uuid := public.current_organization_id();
  v_receipt purchase_receipts%rowtype;
  v_prev    purchase_receipt_scans%rowtype;
  v_line    purchase_receipt_lines%rowtype;
  v_kind    text := p_plan->>'kind';
  v_qty     numeric := nullif(p_plan->>'qty', '')::numeric;
  v_lot     text := nullif(btrim(coalesce(p_plan->>'lot', '')), '');
  v_expiry  date := nullif(p_plan->>'expiry', '')::date;
  v_product uuid := nullif(p_plan->>'product_id', '')::uuid;
  v_oli     uuid := nullif(p_plan->>'order_line_item_id', '')::uuid;
  v_code    text := nullif(p_plan->>'barcode', '');
  v_unit    unit_of_measure := coalesce(nullif(p_plan->>'unit', ''), 'pz')::unit_of_measure;
  v_gs1     jsonb := coalesce(p_plan->'gs1', '{}'::jsonb);
  v_line_id uuid;
  v_link    text;
begin
  perform public.assert_org_writer('apply_receipt_scan');
  if v_kind is null or v_kind not in ('increment', 'attach_to_expected', 'new_lot_same_line', 'new_line', 'unmatched') then
    raise exception 'apply_receipt_scan: piano non valido' using errcode = 'P0001';
  end if;
  if v_qty is null or v_qty <= 0 or v_qty > 1000000 then
    raise exception 'Quantità della scansione non valida.' using errcode = 'P0001';
  end if;
  if p_scan_key is not null and char_length(p_scan_key) not between 8 and 80 then
    raise exception 'Chiave della scansione non valida.' using errcode = 'P0001';
  end if;

  -- Il lock sulla testata mette in fila le scansioni dello stesso ricevimento:
  -- ogni incremento parte dal valore lasciato dalla precedente.
  select * into v_receipt from purchase_receipts where id = p_receipt_id for update;
  if not found or v_receipt.organization_id is distinct from v_org then
    raise exception 'Ricevimento non trovato.' using errcode = 'P0044';
  end if;
  if v_receipt.status not in ('draft', 'expected', 'partial', 'discrepancy') then
    raise exception 'Il ricevimento è "%": non è più modificabile.', v_receipt.status using errcode = 'P0040';
  end if;

  if p_scan_key is not null then
    select * into v_prev from purchase_receipt_scans where receipt_id = p_receipt_id and scan_key = p_scan_key;
    if found then
      if v_prev.qty <> v_qty or v_prev.code is distinct from v_code then
        raise exception 'Questa chiave appartiene a un''altra scansione: non la riuso con dati diversi.' using errcode = 'P0281';
      end if;
      return jsonb_build_object('replayed', true, 'line_id', v_prev.line_id, 'link', v_prev.link);
    end if;
  end if;

  if v_kind in ('increment', 'attach_to_expected') then
    select * into v_line from purchase_receipt_lines
     where id = nullif(p_plan->>'line_id', '')::uuid and receipt_id = p_receipt_id
     for update;
    if not found then
      raise exception 'La riga non c''è più: rileggi il ricevimento.' using errcode = 'P0044';
    end if;
    if v_kind = 'attach_to_expected' and v_line.lot_number is not null and v_line.lot_number is distinct from v_lot then
      -- Nel frattempo la riga attesa ha preso un altro lotto: questo collo va su
      -- una riga sua, agganciata alla stessa riga d'ordine.
      v_kind := 'new_lot_same_line';
      v_product := v_line.product_id;
      v_oli := v_line.order_line_item_id;
      v_unit := v_line.unit;
    else
      update purchase_receipt_lines
         set qty_received    = qty_received + v_qty,
             lot_number      = case when v_kind = 'attach_to_expected' then v_lot else lot_number end,
             expiry_date     = coalesce(v_expiry, expiry_date),
             scanned_by      = v_user,
             scanned_at      = now(),
             line_status     = case when line_status = 'pending' then 'matched'::receipt_line_status else line_status end,
             gtin            = coalesce(v_gs1->>'gtin', gtin),
             sscc            = coalesce(v_gs1->>'sscc', sscc),
             case_quantity   = coalesce(nullif(v_gs1->>'case_quantity', '')::integer, case_quantity),
             production_date = coalesce(nullif(v_gs1->>'production_date', '')::date, production_date),
             gs1_raw         = coalesce(v_gs1->>'gs1_raw', gs1_raw),
             gs1_ai          = coalesce(v_gs1->'gs1_ai', gs1_ai)
       where id = v_line.id;
      v_line_id := v_line.id;
      v_link := v_kind;
    end if;
  end if;

  if v_line_id is null and v_kind in ('new_lot_same_line', 'new_line') then
    if v_product is null or not exists (
      select 1 from ingredient_products where id = v_product and organization_id = v_org
    ) then
      raise exception 'Prodotto della scansione non trovato.' using errcode = 'P0044';
    end if;
    -- Due scansioni simultanee dello stesso collo nuovo: la seconda trova la riga
    -- appena creata dalla prima e la incrementa, invece di aprirne una gemella.
    select * into v_line from purchase_receipt_lines
     where receipt_id = p_receipt_id and product_id = v_product and lot_number is not distinct from v_lot
     order by sort_order, created_at
     limit 1
     for update;
    if found then
      update purchase_receipt_lines
         set qty_received = qty_received + v_qty,
             expiry_date  = coalesce(v_expiry, expiry_date),
             scanned_by   = v_user,
             scanned_at   = now(),
             line_status  = case when line_status = 'pending' then 'matched'::receipt_line_status else line_status end
       where id = v_line.id;
      v_line_id := v_line.id;
      v_link := 'increment';
    end if;
  end if;

  if v_line_id is null then
    insert into purchase_receipt_lines (
      receipt_id, product_id, order_line_item_id, raw_product_name, sku, barcode, qty_received, unit,
      lot_number, expiry_date, line_status, sort_order, scanned_by, scanned_at,
      gtin, sscc, case_quantity, production_date, gs1_raw, gs1_ai)
    values (
      p_receipt_id,
      case when v_kind = 'unmatched' then null else v_product end,
      case when v_kind = 'new_lot_same_line' then v_oli else null end,
      coalesce(nullif(p_plan->>'raw_name', ''), 'Codice ' || coalesce(v_code, '?')),
      nullif(p_plan->>'sku', ''), v_code, v_qty, v_unit,
      v_lot, v_expiry,
      case when v_kind = 'unmatched' then 'pending'::receipt_line_status else 'matched'::receipt_line_status end,
      (select count(*) from purchase_receipt_lines where receipt_id = p_receipt_id),
      v_user, now(),
      v_gs1->>'gtin', v_gs1->>'sscc', nullif(v_gs1->>'case_quantity', '')::integer,
      nullif(v_gs1->>'production_date', '')::date, v_gs1->>'gs1_raw', v_gs1->'gs1_ai')
    returning id into v_line_id;
    v_link := case when v_kind = 'unmatched' then 'new_line' else v_kind end;
  end if;

  if p_scan_key is not null then
    insert into purchase_receipt_scans (receipt_id, scan_key, line_id, qty, code, link, created_by)
    values (p_receipt_id, p_scan_key, v_line_id, v_qty, v_code, v_link, v_user);
  end if;
  update purchase_receipts set last_line_id = v_line_id, last_line_at = now(), updated_at = now() where id = p_receipt_id;

  return jsonb_build_object('replayed', false, 'line_id', v_line_id, 'link', v_link);
end;
$$;
revoke all on function public.apply_receipt_scan(uuid, text, jsonb) from public, anon;
grant execute on function public.apply_receipt_scan(uuid, text, jsonb) to authenticated;

-- ── 5) Prezzo da fattura: regola temporale ───────────────────────────────────
-- Data di validità di un evento di prezzo, cioè il giorno a cui quel prezzo si
-- riferisce:
--   • `invoice`       → la data della fattura;
--   • `order_receipt` → la data dell'ordine (il prezzo è quello concordato
--                       all'ordine, non il giorno in cui la merce è arrivata:
--                       la fattura di QUELLA consegna non deve risultare tardiva);
--   • tutti gli altri → il giorno (Europe/Rome) della registrazione.
create or replace function public.ingredient_price_head_date(p_ingredient_product_id uuid)
returns date
language sql
stable
security definer
set search_path = public
as $$
  select case
           when e.source = 'invoice' and d.document_date is not null then d.document_date
           when e.source = 'order_receipt' and po.order_date is not null then po.order_date
           else (e.recorded_at at time zone 'Europe/Rome')::date
         end
    from ingredient_price_events e
    left join document_line_items l on e.source = 'invoice' and l.id = e.source_id
    left join commercial_documents d on d.id = l.document_id
    left join purchase_orders po on e.source = 'order_receipt' and po.id = e.source_id
   where e.ingredient_product_id = p_ingredient_product_id
     and e.organization_id = public.current_organization_id()
   order by e.seq desc
   limit 1;
$$;
revoke all on function public.ingredient_price_head_date(uuid) from public, anon;
grant execute on function public.ingredient_price_head_date(uuid) to authenticated;

-- Data di testa per più ingredienti in una chiamata (anteprima dei prezzi da fattura).
create or replace function public.ingredient_price_head_dates(p_ingredient_product_ids uuid[])
returns table (ingredient_product_id uuid, head_date date)
language sql
stable
security definer
set search_path = public
as $$
  select i.id, public.ingredient_price_head_date(i.id)
    from ingredient_products i
   where i.id = any(p_ingredient_product_ids)
     and i.organization_id = public.current_organization_id();
$$;
revoke all on function public.ingredient_price_head_dates(uuid[]) from public, anon;
grant execute on function public.ingredient_price_head_dates(uuid[]) to authenticated;

-- Stessa funzione della 076 con un parametro in più (p_allow_late). La firma
-- cambia, quindi la vecchia va tolta: due overload renderebbero ambigua la
-- chiamata per nome di PostgREST.
drop function if exists public.record_ingredient_price(uuid, numeric, unit_of_measure, ingredient_price_source, uuid, text);

create or replace function public.record_ingredient_price(
  p_ingredient_product_id uuid,
  p_unit_price            numeric,
  p_unit                  unit_of_measure,
  p_source                ingredient_price_source,
  p_source_id             uuid default null,
  p_notes                 text default null,
  p_allow_late            boolean default false
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user     uuid := auth.uid();
  v_org      uuid := public.current_organization_id();
  v_role     org_role;
  v_existing uuid;
  v_doc_date date;
  v_head     date;
begin
  if v_user is null then
    raise exception 'record_ingredient_price: utente non autenticato' using errcode = 'P0001';
  end if;
  if v_org is null then
    raise exception 'record_ingredient_price: nessuna organizzazione per l''utente' using errcode = 'P0043';
  end if;
  v_role := public.current_org_role();
  if v_role is null or v_role = 'viewer' then
    raise exception 'Non hai i permessi per cambiare i prezzi (ruolo in sola lettura).' using errcode = 'P0050';
  end if;

  if p_unit_price is null or p_unit_price = 'NaN'::numeric or p_unit_price < 0 then
    raise exception 'Prezzo non valido: serve un numero maggiore o uguale a zero.' using errcode = 'P0217';
  end if;
  if p_source not in ('manual', 'invoice', 'import') then
    raise exception 'Un prezzo di origine «%» si registra solo dal suo flusso, non a mano.', p_source
      using errcode = 'P0216';
  end if;

  if p_source = 'invoice' then
    if p_source_id is null then
      raise exception 'Per un prezzo da fattura serve la riga della fattura.' using errcode = 'P0215';
    end if;
    perform pg_advisory_xact_lock(hashtextextended('price-invoice-line:' || p_source_id::text, 0));
    select id into v_existing
    from ingredient_price_events
    where source = 'invoice' and source_id = p_source_id and organization_id = v_org;
    if v_existing is not null then
      return v_existing;
    end if;
    select d.document_date into v_doc_date
      from document_line_items l
      join commercial_documents d on d.id = l.document_id
     where l.id = p_source_id
       and d.organization_id = v_org
       and d.document_type = 'invoice'
       and d.document_status = 'matched'
       and l.ingredient_product_id = p_ingredient_product_id
       and l.unit_price is not null
       and l.unit_price = p_unit_price
       and l.unit = p_unit;
    if not found then
      raise exception 'La riga indicata non è una riga di fattura verificata con questo ingrediente, prezzo e unità.'
        using errcode = 'P0215';
    end if;
    -- 091: una fattura più vecchia del prezzo corrente non lo cambia da sola.
    -- Stesso lock del registro (la riga dell'ingrediente), così la data di testa
    -- letta qui è quella su cui si scrive.
    perform 1 from ingredient_products where id = p_ingredient_product_id and organization_id = v_org for update;
    v_head := public.ingredient_price_head_date(p_ingredient_product_id);
    if not coalesce(p_allow_late, false) and v_head is not null and v_doc_date < v_head then
      raise exception 'Fattura del %: il prezzo corrente è del %, più recente. Non lo cambio.',
        to_char(v_doc_date, 'DD/MM/YYYY'), to_char(v_head, 'DD/MM/YYYY')
        using errcode = 'P0280';
    end if;
  elsif p_source_id is not null then
    raise exception 'Solo un prezzo da fattura ha un documento di origine.' using errcode = 'P0215';
  end if;

  return public.record_ingredient_price_event(
    v_org, p_ingredient_product_id, p_unit_price, p_unit, p_source, p_source_id, v_user, p_notes);
end;
$$;
revoke all on function public.record_ingredient_price(uuid, numeric, unit_of_measure, ingredient_price_source, uuid, text, boolean) from public, anon;
grant execute on function public.record_ingredient_price(uuid, numeric, unit_of_measure, ingredient_price_source, uuid, text, boolean) to authenticated;

-- ── 6) Documenti: il viewer legge, non scrive ────────────────────────────────
-- Le policy della 027 ammettono la scrittura a qualunque membro dell'organizzazione,
-- viewer compreso: con la 091 un UPDATE diretto bastava a segnare «controllate» le
-- righe copiate dall'ordine, cioè a far risultare verificato un documento. Policy
-- RESTRITTIVE (si sommano in AND a quelle esistenti, che restano com'erano): INSERT,
-- UPDATE e DELETE di documenti, righe e anomalie chiedono un ruolo diverso da viewer.
-- La lettura non cambia. Vale anche per il workspace fornitore (stesso ruolo).
do $$
declare
  t text;
  c text;
begin
  foreach t in array array['commercial_documents', 'document_line_items', 'document_anomalies'] loop
    foreach c in array array['insert', 'update', 'delete'] loop
      execute format('drop policy if exists %I on public.%I', t || '_writer_' || c, t);
      if c = 'insert' then
        execute format(
          'create policy %I on public.%I as restrictive for insert to authenticated with check (coalesce(public.current_org_role()::text, ''viewer'') <> ''viewer'')',
          t || '_writer_' || c, t);
      else
        execute format(
          'create policy %I on public.%I as restrictive for %s to authenticated using (coalesce(public.current_org_role()::text, ''viewer'') <> ''viewer'')',
          t || '_writer_' || c, t, c);
      end if;
    end loop;
  end loop;
end $$;

notify pgrst, 'reload schema';
