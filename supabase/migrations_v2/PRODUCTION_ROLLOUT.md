# Marketplace — Production rollout runbook

> **STATO: NON ANCORA APPLICATO IN PRODUZIONE.**
> La mutazione del DB di produzione (`btxmjfjctrwlmonbnjpz`) è uno step
> **GO/NO-GO esplicito**. Nulla in questo runbook viene eseguito finché l'owner
> non dà un'istruzione esplicita separata. Documento solo per review.

Lo stesso set di migration è stato applicato e validato su un progetto staging
isolato: schema corretto (9 tabelle, RLS attiva, policy count attesi), test P0 di
tenant-isolation superato (due volte, prima e dopo `018`), tipi rigenerati,
`typecheck` + `build` + `vitest` verdi.

---

## 1. Scope e vincoli

- **Vincolo assoluto:** nessuna mutazione su produzione finché non arriva un
  **GO esplicito**. Le verifiche di questo runbook sono **tutte read-only**.
- **Ordine di rilascio obbligatorio:** **Set A → Set B → Set C.**
  - **Set A — migration DB:** `012–016` + `018` + `019` (questa cartella). `017` = rollback marketplace.
  - **Set B — codice (dipende da Set A):** marketplace (`modules/marketplace/*`,
    `app/supplier/*`, `app/(main)/marketplace/*`, gating account-type nel
    middleware, threading `accountType` in identity) **+ il refactor write-path
    operativo** (`modules/ordering/service.ts` e `modules/production/service.ts`
    ora chiamano le RPC transazionali `receive_purchase_order` /
    `complete_production_plan` di `019`) **+** `lib/database.types.ts`.
  - **Set C — front-end/mobile responsive** (dipende da Set B, solo
    presentational, **nessuna dipendenza DB**): `MobileChrome`, `navConfig`,
    `app/manifest.ts`, `public/icon.svg`, edit responsive, `globals.css`, viewport.
- **Mai** deployare codice che usa `organizations.account_type`,
  `current_account_type()`, `create_organization` 5-arg o le tabelle marketplace
  **prima** che Set A esista nel DB target.
- **Prerequisito (UNKNOWN — confermare in preflight):** questo runbook assume che
  lo schema operativo base (`migrations_v2/001–011`: inventory, production,
  ordering, viste, RLS, trigger, RPC) sia **già in produzione**. Va confermato
  con il preflight read-only §3 prima del GO.

---

## 2. Ordine esatto di applicazione

Applicare in avanti, in quest'ordine (ogni file è idempotente — `if not exists` /
`create or replace` / `drop … if exists`):

1. `012_marketplace_account_type.sql` — enum `account_type` + `organizations.account_type` (DEFAULT `'customer'`) + `current_account_type()` + `create_organization` 5-arg (droppa la 4-arg).
2. `013_marketplace_connections_catalog.sql` — `supplier_connection_keys`, `supplier_customer_connections`, `supplier_catalog_items`, `assert_org_is_supplier()`.
3. `014_marketplace_orders.sql` — `marketplace_orders` + lines + status history + trigger guard/log.
4. `015_marketplace_audit_and_rpc.sql` — `audit_logs` + `connect_supplier_by_key_hash()`.
5. `016_marketplace_rls.sql` — policy RLS + indici.
6. `018_marketplace_harden.sql` — `search_path` pinned sulle 2 funzioni segnalate; revoca EXECUTE RPC su funzioni interne/trigger; revoca PUBLIC/anon su `create_organization` + `connect_supplier_by_key_hash` (resta `authenticated`).
7. `019_ordering_production_txn.sql` — RPC transazionali del loop operativo P0: `receive_purchase_order(uuid)` (movimenti `purchase_receipt` + `quantity_received` + refresh prezzo + stato `received` + history, atomico) e `complete_production_plan(uuid)` (movimenti `production_usage` poi stato `completed`, atomico). **Additiva**: il codice live non le chiama finché Set B non è deployato.

`017_marketplace_down.sql` è il **rollback** marketplace — **non** applicarlo in avanti.
Rollback di `019`: `drop function if exists public.receive_purchase_order(uuid);` e
`drop function if exists public.complete_production_plan(uuid);` (in coda al file).

---

## 3. Preflight read-only

Tutte SELECT/introspezione: **nessuna scrittura**.

- [ ] **GO esplicito** dell'owner per questa finestra.
- [ ] Finestra a basso traffico; team avvisato; nessun altro deploy/migration in corso.
- [ ] Backup/PITR confermato (§4).
- [ ] **Prerequisiti base presenti** (deve tornare tutto valorizzato):

```sql
select
  to_regclass('public.organizations')                  as t_orgs,
  to_regclass('public.org_members')                    as t_members,
  to_regclass('public.inventory_movements')            as t_inv_mov,
  to_regclass('public.inventory_levels')               as t_inv_lvl,
  to_regprocedure('public.current_organization_id()')  as fn_current_org,
  to_regprocedure('public.set_updated_at()')           as fn_set_updated,
  to_regclass('public.v_ingredient_requirements')      as v_req,
  exists(select 1 from pg_type where typname='unit_of_measure') as enum_uom,
  exists(select 1 from pg_type where typname='movement_type')   as enum_mov,
  exists(select 1 from pg_trigger
         where tgname='trg_inventory_movement_after_insert')    as trg_inv_update;
```
- [ ] **Stato di partenza pulito:** `select exists(select 1 from pg_type where typname='account_type');` → atteso `false`.
- [ ] **Baseline advisor** (security + performance) catturata per attribuire i delta post-apply.
- [ ] **Artifact app** Set B+C buildati verdi (`typecheck`, `build`, `vitest`).

> Nota: la feature **non** richiede `pgcrypto` in prod (le chiavi sono hashate in
> Node). `digest()` serve solo alla fixture SQL del test, non alle migration.

---

## 4. Backup / restore

**Prima di applicare:**
- Confermare **PITR** attivo e annotare il timestamp UTC esatto **immediatamente
  prima** della prima migration.
- Snapshot logico opzionale (lo schema marketplace è vuoto all'apply → basta lo schema):
  ```bash
  pg_dump "$PROD_DB_URL" --schema=public --no-owner --format=custom \
    -f pre_marketplace_$(date -u +%Y%m%dT%H%M%SZ).dump
  ```

**Restore (worst case):**
- **Preferito:** **PITR restore** al timestamp pre-apply (copre dati + schema).
- Solo struttura senza PITR: `017_marketplace_down.sql` (vedi §7).

---

## 5. Apply plan

Per ogni file nell'ordine §2, con lo stesso meccanismo validato in staging
(`apply_migration` / SQL editor / CLI):

1. Applica il file.
2. Conferma successo (nessun errore).
3. Procedi al successivo **solo** se ok.

Stop immediato a qualsiasi errore. I file sono additivi: un file fallito lascia i
precedenti applicati (additivi e safe), ma non proseguire finché non è chiaro.

---

## 6. Post-apply verification (read-only + smoke)

**6a. Schema & RLS** (read-only; attesi 9 record, tutti `rls_enabled=true`; policy:
orders 3, keys 3, lines 2, catalog 2, connections 2, audit 2, history 1, orgs ≥1, members ≥1):

```sql
select c.relname, c.relrowsecurity as rls_enabled,
       (select count(*) from pg_policies p where p.tablename=c.relname) as policies
from pg_class c join pg_namespace n on n.oid=c.relnamespace
where n.nspname='public' and c.relkind='r' and c.relname in (
  'organizations','org_members','supplier_connection_keys',
  'supplier_customer_connections','supplier_catalog_items','marketplace_orders',
  'marketplace_order_lines','marketplace_order_status_history','audit_logs')
order by c.relname;
```

**6b. Hardening funzioni** (read-only; trigger/interne solo `postgres`/`service_role`;
`create_organization` + `connect_supplier_by_key_hash` senza PUBLIC/anon):

```sql
select p.proname, coalesce(array_to_string(p.proacl,'; '),'(default)') as acl
from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where n.nspname='public' and p.proname in
 ('fn_marketplace_order_status_guard','fn_marketplace_order_status_log',
  'assert_org_is_supplier','marketplace_order_actor_for_transition',
  'create_organization','connect_supplier_by_key_hash')
order by p.proname;
```

**6b-bis. RPC operative `019`** (read-only; attese `authenticated` + `service_role`, senza PUBLIC/anon):

```sql
select p.proname, p.prosecdef as security_definer,
       coalesce(array_to_string(p.proacl,'; '),'(default)') as acl
from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where n.nspname='public' and p.proname in ('receive_purchase_order','complete_production_plan')
order by p.proname;
```

**6c. Advisor** — rieseguire i security advisor; attese solo le WARNING accettate su
`current_organization_id` / `current_account_type` / `is_org_owner` (helper RLS che
devono restare callable da `authenticated`; ritornano null/false ad anon, nessun
leak). Nessun nuovo ERROR.

**6d. Integrità app esistente** — `select count(*) from organizations where account_type='customer';`
deve uguagliare il conteggio org pre-apply (la colonna ha defaultato ogni org a `customer`).

**6e. Smoke test app** (dopo deploy Set B+C): onboarding customer + supplier;
supplier genera chiave → customer si collega → crea ordine; supplier vede l'ordine e
avanza lo stato → customer vede l'update; un secondo customer NON vede l'ordine del primo.

> Il test SQL completo (`supabase/tests/marketplace_rls.test.sql`) è transazionale e
> fa **rollback**, ma semina `auth.users` e richiede `pgcrypto`: in prod preferire lo
> smoke test app; il test SQL è già passato in staging ed è per uso non-prod.

---

## 7. Rollback

**Trigger di rollback:** una qualsiasi verifica §6 fallisce, advisor con nuovo
ERROR, o lo smoke test rivela un difetto di isolamento/autorizzazione.

- **Rollback strutturale (nessun dato cliente ancora):** eseguire
  `017_marketplace_down.sql`. Droppa gli oggetti marketplace in ordine FK-safe,
  droppa la `create_organization` 5-arg e **ripristina la 4-arg**, poi droppa
  `organizations.account_type` e l'enum **per ultimi**.
  - ⚠️ Safe solo finché nessuna riga dipende dai nuovi oggetti. Se esistono
    connection/ordini reali → preferire PITR.
- **Recovery completa (dati coinvolti):** **PITR restore** al timestamp §4.
- **Rollback codice:** revert del deploy Set B+C. Set A è additivo e defaultato
  (`account_type='customer'`), quindi il revert del solo codice lascia l'app
  customer esistente pienamente funzionante anche con le nuove tabelle presenti.

**Coordinamento:** mai lasciare codice Set B/C live contro un DB su cui Set A è
stato rollbackato → prima revert del codice, poi rollback DB.

---

## 8. Code deploy ordering

1. **Set A** (DB) applicato e verificato (§5–§6).
2. **Set B** (codice marketplace) deployato — dipende da Set A.
3. **Set C** (mobile/presentational) — può viaggiare con Set B o come PR front-end
   separata; nessuna dipendenza DB.

Env vars già presenti (nessuna nuova). Nessuna nuova variabile né migration per il
mobile.

---

## 9. Rischi noti e finestra apply-before-deploy

**Finestra apply-before-deploy (DB applicato, codice non ancora deployato).**
`012` droppa la `create_organization` 4-arg e crea la 5-arg con
`p_account_type DEFAULT 'customer'`. Il codice **attualmente live** chiama l'RPC con
4 arg nominali (`p_name, p_slug, p_city, p_email`); PostgREST li risolve comunque
sulla 5-arg (il param mancante è defaultato), quindi **l'onboarding continua a
funzionare** nella finestra tra apply Set A e deploy Set B. PostgREST ricarica lo
schema cache automaticamente dopo la DDL. → Finestra **safe**, ma va spiegata ai
reviewer e mantenuta breve.

**RISOLTI da `019` + refactor Set B (da validare in staging prima del GO):**
- **`ordering.changeOrderStatus(received)`** ora delega a `receive_purchase_order`
  (RPC transazionale): movimenti → `quantity_received` → refresh prezzo → stato →
  history, atomico. Idempotente (richiede `status='confirmed'`). Niente più ordine
  inverso né scritture parziali.
- **`production.completePlan`** ora delega a `complete_production_plan` (RPC
  transazionale): movimenti `production_usage` poi stato `completed`, atomico.
  Idempotente (richiede `status≠completed`).
- *Bonus:* eliminato l'accoppiamento `ordering`/`production` → `inventory/repository`
  (le RPC sostituiscono `insertMovement`).

**RESIDUO — hardening difesa in profondità (NON bloccante, decisione owner):**
- **`inventory_levels.current_quantity` scrivibile via API:** la policy
  `inventory_levels_update` non limita le colonne → un membro `authenticated`
  potrebbe in teoria scrivere `current_quantity`. L'app **non** lo fa (verificato),
  e l'architettura prevede quel campo come **proiezione** aggiornata solo dal
  trigger su `inventory_movements`. *Fix consigliato (migration separata):*
  `REVOKE UPDATE (current_quantity) ON inventory_levels FROM authenticated;`
  lasciando aggiornabile solo `min_threshold`. Non incluso in `019` per tenerlo
  focalizzato sul contratto transazionale.

**Rischi rollout DB:** vedi §7. Mai lasciare Set B/C contro un DB rollbackato.

---

## 10. Migration della remediation UX (066 → 067 → 068 → 069 → 070) — prima del deploy

Stesse regole di questo runbook: nessuna mutazione in produzione senza **GO esplicito** dell'owner.
Le 066–068 sono `create or replace` di funzioni esistenti (più l'overload della 067): nessun cambio di
schema distruttivo, nessun backfill. La **069** è additiva (tabella, tipo, trigger, RPC) ma **cambia il
write-path del prezzo** e fa un backfill. Vanno applicate **in quest'ordine e prima del deploy** del
codice del branch che le usa:

1. `066_fefo_skip_expired_lots.sql` — `post_production_items`: FEFO senza lotti scaduti (V5).
2. `067_request_key_plan_booking.sql` — overload con `p_request_key` di `save_production_plan` /
   `create_customer_order` (ADR 008). Il codice nuovo chiama l'overload: **deploy dopo l'apply**.
3. `068_receipt_status_per_order_line.sql` — `complete_purchase_receipt` v4: stato del ricevimento
   per riga d'ordine con lotti multipli (ADR 006). Stessa firma: il codice live continua a funzionare
   anche prima del deploy; l'anteprima UI (`computeReceiptStatus`) è allineata nel codice nuovo.
4. `069_ingredient_price_events.sql` — registro prezzi append-only (ADR 007, opzione B):
   `ingredient_products.unit_price` diventa proiezione, guard P0214 su ogni scrittura diretta del
   prezzo, RPC `record_ingredient_price`, `receive_marketplace_order` v3, backfill di **un** evento
   `unknown` per ingrediente con prezzo. **Deploy dell'app subito dopo l'apply**: tra apply e deploy il
   codice live riceve P0214 quando l'utente cambia un prezzo o verifica una fattura (errore visibile,
   nessun dato perso; la verifica fattura del codice vecchio fallisce dopo aver salvato lo stato del
   documento). La ricezione marketplace continua a funzionare (stessa firma).
5. `070_ingredient_price_precision.sql` — precisione dei prezzi convertiti (pre-V7): `unit_price` di
   `ingredient_products` e `ingredient_price_events` a `numeric(18,8)`, proiezione e guard senza
   l'arrotondamento a 4 (€0,45/kg su un prodotto in g = 0,00045 €/g, non 0,0005), riproiezione
   dell'ultimo evento per ogni ingrediente, `v_ingredient_purchase_stats` con prezzi e quantità
   nell'unità del prodotto. **In una transazione**: drop e ricreazione identica delle 5 viste che leggono
   la colonna (`v_low_stock_alerts`, `v_inventory_stock_full`, `v_ingredient_requirements`,
   `v_recipe_costs`, `v_recipe_cost_breakdown`) più `v_ingredient_purchase_stats`; l'`alter type`
   riscrive `ingredient_products` e `ingredient_price_events` sotto lock esclusivo (tabelle piccole:
   secondi). Applicarla **subito dopo la 069, nella stessa finestra**, prima del deploy: il codice nuovo
   legge `total_quantity` nullable e formatta i prezzi a 8 decimali; il codice vecchio con la 070
   funziona (mostra al più 4 decimali). Gli eventi `unknown` del backfill 069 sono già arrotondati
   nell'unità del prodotto: per quelli la cifra persa non torna (serve un nuovo prezzo registrato).

Verifica post-apply (read-only):

```sql
select obj_description('public.complete_purchase_receipt(uuid)'::regprocedure);  -- inizia con 'v4 (068, ADR 006)'
-- 069: ogni prezzo non nullo ha un evento (atteso 0)
select count(*) from ingredient_products ip
 where ip.unit_price is not null
   and not exists (select 1 from ingredient_price_events e where e.ingredient_product_id = ip.id);
select source, count(*) from ingredient_price_events group by 1;          -- subito dopo l'apply: solo 'unknown'
-- 070: scala 8 e viste presenti con security_invoker (atteso: numeric(18,8) ×2, 6 viste)
select format_type(atttypid, atttypmod) from pg_attribute
 where attrelid in ('public.ingredient_products'::regclass, 'public.ingredient_price_events'::regclass)
   and attname = 'unit_price';
select relname, reloptions from pg_class
 where relname in ('v_low_stock_alerts','v_inventory_stock_full','v_ingredient_requirements',
                   'v_recipe_costs','v_recipe_cost_breakdown','v_ingredient_purchase_stats');
-- 070: proiezione = ultimo evento convertito (atteso 0)
select count(*) from ingredient_products ip
  join lateral (select e.unit_price, e.unit from ingredient_price_events e
                 where e.ingredient_product_id = ip.id order by e.seq desc limit 1) l on true
 where unit_conversion_factor(l.unit, ip.unit) is not null
   and ip.unit_price is distinct from round(l.unit_price / unit_conversion_factor(l.unit, ip.unit), 8);
```

Test di regressione (DB locale usa-e-getta, mai prod): `bash scripts/db/local.sh all`
(`receipt_lot_lines.test.sql`, `fefo_expired_lots.test.sql`, `request_key_idempotency.test.sql`,
`ingredient_price_events.test.sql`, `price_precision.test.sql`).
Rollback della 068: riapplicare la sola sezione 3 di `061_partial_receipts_coherence.sql`
(`complete_purchase_receipt` v3); nessun dato da ripristinare (cambia solo il calcolo dello stato).
Rollback della 069 (solo emergenza, **perde il registro**): vedi l'intestazione del file (drop di trigger,
funzioni, tabella e tipo; riapplicare `receive_marketplace_order` da 053 e `receive_purchase_order` da 037)
e rideployare il codice precedente. `unit_price` resta com'era all'ultimo evento.
Rollback della 070: non serve per il codice vecchio (funziona con la scala 8). Tornare a `numeric(10,4)`
richiederebbe lo stesso drop/ricreazione delle viste e **reintrodurrebbe l'arrotondamento**: sconsigliato.

## 11. Migration 071 — target dei job pg_cron in configurazione (B5, pre-V7)

`071_scheduled_job_target_config.sql`: la 034 aveva l'URL del progetto cloud **dentro** il comando del job
`expiry-alerts-daily`, quindi ogni DB costruito dalla catena (staging, locale) chiamava la edge function di
produzione. Con la 071 il job chiama `public.run_expiry_alerts_job()` (SECURITY DEFINER, non eseguibile dai
client) che legge `public.scheduled_job_targets` (RLS senza policy, nessun grant ai client):
`url` NULL = nessuna chiamata.

**Comportamento in produzione invariato.** La riga viene inizializzata **estraendo url e header
`Authorization` dal comando del job già schedulato** (nel DB live: valori reali); stesso nome, stessa
pianificazione (`0 5 * * *`), stessa POST (`Content-Type`, `Authorization`, `x-cron-secret` dal Vault,
body `{}`). Indipendente dal codice applicativo: si può applicare prima o dopo il deploy.

Verifica post-apply (read-only):

```sql
select schedule, command from cron.job where jobname = 'expiry-alerts-daily';
-- atteso: '0 5 * * *' | 'select public.run_expiry_alerts_job();'
select job_name, url, left(auth_header, 12) as auth from public.scheduled_job_targets;
-- atteso in produzione: url = https://btxmjfjctrwlmonbnjpz.supabase.co/functions/v1/expiry-alerts,
-- auth = 'Bearer eyJ…' (NON il placeholder '<NEXT_PUBLIC_…>': se compare il placeholder, il job live
-- aveva già il placeholder prima della 071 — da correggere con un UPDATE della sola colonna auth_header)
```

**Ambienti non di produzione** costruiti dalla catena: subito dopo l'apply
`update public.scheduled_job_targets set url = null;` (oppure l'URL del proprio progetto). Lo stack e2e lo
fa da sé (`scripts/e2e/local.sh stack`, che rifiuta di proseguire se resta un target). Rollback: riapplicare
la 034 (rischedula il comando con l'URL scritto dentro) e `drop function public.run_expiry_alerts_job();
drop table public.scheduled_job_targets;`. Test: `scheduled_job_target.test.sql`.

## 12. Deploy dell'app con la correzione ADR 010 (React incluso in Next)

Non è una migration, ma cambia il **build**. La correzione del ping di React (B1/B2, `docs/adr/010-react-render-phase-ping.md`)
viene applicata da `postinstall` (`scripts/patches/react-render-phase-ping.mjs`) ai file di react-dom inclusi in
Next 15.5.29.

- **Railway (Nixpacks):** `npm ci` esegue `postinstall` e la patch si applica. Non serve alcuna configurazione.
- **Se il build gira con `--ignore-scripts`:** `prebuild` (`--check`) fa **fallire** `npm run build`. Il deploy si
  ferma; non parte un'app senza correzione.
- **Cache di build:** la versione della cache webpack include un'impronta del react-dom incluso in Next
  (`next.config.mjs`). Il primo build dopo la patch ricompila quindi anche se Railway conserva `.next/cache`. Senza
  l'impronta webpack avrebbe riusato il React difettoso: è stato osservato in locale.
- **Verifica dopo il deploy:** nei log di build compare
  `✓ ADR 010: correzione del ping React applicata a 10 file`, e anche, nel prebuild, `… presente in 10 file`.
- **Aggiornamento di Next:** la guardia di versione fa fallire l'install. Leggere l'ADR 010 prima di toccare la patch.

## 13. Migration 072 — chiusura banco multi-prodotto (V7)

`072_counter_close_batch.sql` (catena `CHAIN` dopo la 071). **Additiva**, si applica **prima** del deploy dell'app
V7: la pagina `/banco/chiusura` chiama `close_counter_batch`; con l'app vecchia la funzione resta inutilizzata.

- colonna `finished_goods_movements.request_key uuid` (nullable) + indice univoco parziale
  `(organization_id, request_key) where request_key is not null`: nessuna riga esistente cambia;
- RPC `close_counter_batch(p_lines jsonb, p_notes text)` SECURITY DEFINER, `execute` solo ad `authenticated`:
  una riga `waste` negativa per prodotto con avanzati > 0, esito per riga (sottotransazione), viewer escluso
  (P0050), stessa chiave ⇒ `replayed` (nessun secondo scarico). Materie prime non toccate.

Preflight (read-only):

```sql
select count(*) from finished_goods_movements;                          -- annotare
select 1 from pg_proc where proname = 'close_counter_batch';            -- atteso: nessuna riga
```

Verifica post-apply (read-only):

```sql
select count(*) from finished_goods_movements;                          -- uguale al preflight
select count(*) from finished_goods_movements where request_key is not null;  -- 0
select has_function_privilege('anon', 'public.close_counter_batch(jsonb, text)', 'execute');  -- false
```

Rollback (solo se l'app V7 non è ancora deployata, o dopo averla ritirata): in fondo alla migration. Le righe
scritte dalla chiusura restano nel ledger (append-only) anche senza colonna: perdono solo la chiave di riprova.
Test: `supabase/tests/counter_close_batch.test.sql`.

## 14. Migration 073 — bozze sul server e ultima riga del ricevimento (ADR 011)

`073_work_drafts_last_line.sql` (dopo la 072). **Additiva**, da applicare **prima** del deploy dell'app: l'app V7 con
ADR 011 legge `work_drafts` e scrive `purchase_receipts.last_line_id`; senza la migration Oggi segnalerebbe «Fonte non
disponibile: bozze di piano e import» e il salvataggio delle righe di ricevimento fallirebbe sulla colonna mancante.

- tabella `work_drafts` (RLS lettura per org e non scadute; nessun grant di scrittura), RPC `save_work_draft`,
  `discard_work_draft` (authenticated), `purge_expired_work_drafts()` (nessun grant ai client);
- vincolo univoco `purchase_receipt_lines (id, receipt_id)` (sempre soddisfatto: `id` è già chiave primaria) e colonne
  `purchase_receipts.last_line_id` / `last_line_at` con FK composita.

Preflight (read-only):

```sql
select count(*) from purchase_receipts;   -- annotare
select to_regclass('public.work_drafts'); -- atteso: null
```

Verifica post-apply (read-only):

```sql
select count(*) from purchase_receipts where last_line_id is not null;  -- 0
select count(*) from work_drafts;                                       -- 0
select has_table_privilege('authenticated', 'public.work_drafts', 'insert');  -- false
select has_function_privilege('anon', 'public.save_work_draft(text, text, jsonb, text, uuid)', 'execute');  -- false
```

Nessun job da schedulare: la scadenza a 7 giorni è nella policy di lettura e nella pulizia dentro `save_work_draft`.
Facoltativo, come manutenzione con il service role: `select public.purge_expired_work_drafts();`.
Rollback: in fondo alla migration (prima ritirare l'app che usa le colonne). Test: `supabase/tests/work_drafts.test.sql`.

## 15. Migration 074 — ruolo e tenant nei writer (Chiusura P0, P1)

`074_writer_role_tenant_guards.sql`: ridefinisce 10 writer con lo stesso corpo e la stessa firma, più
`assert_org_writer()`, che fa rispondere al viewer con `P0050`. Aggiunge inoltre due guardie:
- piano–ricetta nello stesso tenant (`P0044`);
- scritture dirette del client su `purchase_receipts` / `purchase_receipt_lines`: il viewer è escluso; `qty_posted`,
  lo stato, i campi interni e i ricevimenti chiusi sono immutabili (`P0051`).

- **Ordine:** dopo la 073, **prima** del deploy dell'app. Il codice live non usa scritture dirette bloccate: annulla
  le bozze e modifica quantità, lotti, DDT e note, tutte cose ammesse. Il viewer perde gesti che la UI già gli
  nasconde.
- **Pre-check (read-only), da eseguire prima:**
  ```sql
  -- righe di piano storiche con ricetta di un'altra org (la 074 le segnala in WARNING; il completamento le rifiuta)
  select count(*) from production_plan_items i join production_plans p on p.id = i.production_plan_id
    join recipes r on r.id = i.recipe_id where r.organization_id <> p.organization_id;
  -- viewer con bozze server proprie (da ora non le possono più scartare)
  select count(*) from work_drafts d join org_members m on m.user_id = d.owner_id
    and m.organization_id = d.organization_id where m.role = 'viewer';
  ```
- **Post-check:**
  ```sql
  select proname from pg_proc where prosrc like '%assert_org_writer%' order by 1;   -- attese 10 righe (8 nomi)
  select tgname from pg_trigger where tgname in ('trg_receipt_client_write_guard',
    'trg_receipt_line_client_write_guard', 'trg_plan_item_recipe_tenant_guard');   -- attese 3
  ```
- **Rollback:**
  - riapplicare le definizioni delle migration d'origine (068, 063, 067, 069, 073);
  - `drop trigger` delle tre guardie;
  - `drop function public.assert_org_writer(text)`.

  Nessun dato da ripristinare.
- **Test:** `writer_role_tenant_guards.test.sql`.

## 16. Migration 075 — bozze: lettura del payload al solo proprietario, slot, scadenza (Chiusura P0, P3)

`075_work_drafts_owner_read_slots.sql`:
- **Lettura:** i client leggono di `work_drafts` solo le colonne della coda, cioè id, org, proprietario, tipo, ambito,
  riga aperta e orari. Il payload e la `request_key` li legge solo il proprietario, con `get_my_work_draft()`.
- **Slot:** `save_work_draft` accetta al massimo 5 bozze aperte per proprietario.
- **Scadenza:** una bozza scaduta è assente ovunque: in coda, alla riapertura e nel conteggio degli slot.

- **Ordine:** 073 → 074 → 075, **tutte prima** del deploy dell'app del branch. L'app nuova legge la propria bozza con
  `get_my_work_draft`; il codice di `main` non usa `work_drafts`.
- **Post-check:**
  ```sql
  select has_column_privilege('authenticated', 'public.work_drafts', 'payload', 'select');   -- atteso false
  select has_column_privilege('authenticated', 'public.work_drafts', 'open_row', 'select');  -- atteso true
  ```
- **Rollback:**
  - `grant select on table work_drafts to authenticated`;
  - `drop function public.get_my_work_draft(text, text)`;
  - riapplicare `save_work_draft` dalla 073;
  - insieme, rideployare un'app che legge la tabella direttamente.
- **App (stesso deploy):**
  - le bozze del dispositivo passano alla chiave `v2`, con l'utente. Le vecchie `v1` si propongono come «di origine
    non verificabile» e passano alla `v2` solo se la persona le riprende;
  - una lettura della bozza sul server fallita blocca il salvataggio della bozza, invece di sovrascriverla.
- **Test:** `work_drafts.test.sql` §7; e2e H4f, H4g.

## 17. Migration 076 e finestra dei prezzi 069/070 (Chiusura P0, P4)

`076_price_events_integrity.sql`:
- **Storico:** un ingrediente con storico dei prezzi non si cancella più (`P0218`, trigger BEFORE DELETE). La
  cancellazione dell'organizzazione intera resta possibile.
- **Replay concorrente:** l'applicazione della stessa riga di fattura è serializzata prima della lettura del replay.
- **NaN:** escluso nei writer (`P0217`) e con vincoli su eventi, proiezione e righe di documento.

**Pre-check (read-only), prima della 076:**
```sql
select count(*) from ingredient_price_events where unit_price = 'NaN'::numeric;   -- atteso 0
select count(*) from ingredient_products where unit_price = 'NaN'::numeric;       -- atteso 0
select count(*) from document_line_items where unit_price = 'NaN'::numeric;       -- atteso 0
```
Se un conteggio non è 0, la 076 fallisce **senza applicare nulla**: è una transazione unica. Correggere a mano quei
valori, con il GO dell'owner, e riprovare.

### Finestra in cui il codice di `main` usa ancora la colonna prezzo (069/070)

Il codice live di `main` scrive `ingredient_products.unit_price` **direttamente**
(`modules/catalog/repository.ts`, create/update ingrediente). Dalla 069 quella scrittura è respinta dal guard `P0214`.
Tra l'apply della 069 e il deploy dell'app nuova, quindi:
- **Cosa si rompe:** creare o modificare un ingrediente **con** un prezzo dà errore e non salva niente (`P0214`).
- **Cosa funziona:** creare o modificare un ingrediente **senza** toccare il prezzo, ricevere merce, produrre,
  vendere. La verifica di una fattura del codice vecchio salva lo stato del documento e poi fallisce sul prezzo.
- **Perdita dati:** nessuna, il registro resta coerente.

**Protezione della finestra:**
1. Comunicare all'organizzazione pilota un **blocco dei prezzi** di 30 minuti: niente modifiche ai prezzi e niente
   verifiche di fatture.
2. Disattivare l'autodeploy di Railway da `main` per la durata della procedura, così il deploy parte solo al passo 6.
3. **Backup** (§4): PITR attivo e timestamp UTC annotato subito prima della prima migration, più un `pg_dump` dello
   schema `public`.
4. Applicare la catena **in quest'ordine, nella stessa sessione**: 066 → 067 → 068 → 069 → 070 → 071 → 072 → 073 →
   074 → 075 → 076 → 077 → 078 → 079 → 080 → 081 → 082 → 083 → 084, con i pre/post-check di §10, §11, §13–§21 (le migration
   del round 2 sono in §21, la 084 del round 3 nella sua sezione). Lo 058 → 065 vengono prima: la produzione è ferma alla
   057, quindi la catena da applicare è **058 → 084** (27 migration), nell'ordine di `CHAIN`.
5. **Edge function `expiry-alerts`** (§19): deploy *prima* dell'app, con il `CRON_SECRET` impostato.
6. Deploy dell'app del branch (merge su `main`, o redeploy manuale), poi riattivare l'autodeploy.
7. Verificare: il log di build mostra `ADR 010 … presente in 10 file`; modificare un prezzo di prova su un ingrediente
   sintetico e controllare che crei un evento `manual`.
8. Fine del blocco dei prezzi.

**Rollback:**
- **Prima del passo 6:** rollback delle migration in ordine inverso, con le note per sezione, oppure PITR al
  timestamp del passo 3.
- **Dopo il passo 6:** rideployare l'app precedente **e** tornare allo schema precedente con PITR. Il codice vecchio
  non funziona contro la 069 (i prezzi restano bloccati), e il codice nuovo non funziona senza di essa. Non lasciare
  mai l'app nuova contro un DB senza 069–076, né l'app vecchia contro un DB con 069.

**Test:** `price_register_integrity.test.sql`; `concurrency/price_invoice_replay.sh`, a due sessioni reali, con la
controprova che fallisce con la versione 069 del writer (`duplicate key … idx_ipe_invoice_line_once`).

## 18. Migration 077 — chiusura banco: replay, conteggi simultanei, ordine dei lock (Chiusura P0, P5)

`077_counter_close_integrity.sql` ridefinisce `close_counter_batch`, con la stessa firma:
- **Replay:** vale solo a contenuto identico. Stessa chiave con un altro prodotto o un'altra quantità ⇒ `P0052`.
- **Saldo visto:** la riga può portare `expected_balance`, confrontato sotto lock con `finished_goods_levels`. Se è
  cambiato ⇒ `P0053`, e la riga non scarica.
- **Lock:** righe elaborate in ordine di prodotto.

- **Ordine:** dopo la 076 e **prima** dell'app. L'app nuova manda sempre `expected_balance`; senza, il
  comportamento è quello della 072, quindi resta compatibile.
- **Effetto visibile:** se tra il conteggio e la conferma il banco cambia (un altro dispositivo, una vendita), la
  riga fallisce con «Il banco di questo prodotto è cambiato dal conteggio (registrato ora: N)». La persona ricarica e
  ricontrolla. È voluto: prima si scaricava due volte.
- **Rollback:** riapplicare `close_counter_batch` dalla 072.
- **Test:** `counter_close_integrity.test.sql`; `concurrency/counter_close_two_devices.sh`, con due sessioni reali e
  la controprova sulla 072 (doppio scarico).

## 20. Migration 078 — conferma dal portale atomica (Chiusura P0, P6)

`078_portal_confirm_atomic.sql`: nuova RPC `portal_confirm_order`, eseguibile **solo dal service role**.
- **Cosa fa:** in una sola transazione porta l'ordine da `sent` a `confirmed`, filtrando per organizzazione e
  fornitore, poi scrive storico e notifica **solo se la riga è cambiata**.
- **Effetto:** una seconda conferma, per doppio tap o due schede, risponde «Ordine già confermato» e non duplica
  storico né notifica.

- **Ordine:** prima del deploy dell'app, che la chiama. Il codice di `main` non la usa, quindi è additiva.
- **Post-check:**
  ```sql
  select has_function_privilege('authenticated', 'public.portal_confirm_order(uuid,uuid,uuid,text)', 'execute');  -- false
  select has_function_privilege('service_role', 'public.portal_confirm_order(uuid,uuid,uuid,text)', 'execute');   -- true
  ```
- **Nello stesso deploy (solo app, nessuna migration):**
  - l'upload dal portale valida i metadati con Zod: tipo, numero, data reale e plausibile, importo di dominio;
  - la prova di possesso POS (`verified_at`) confronta anche organizzazione e versione del segreto.
- **Rollback:** `drop function public.portal_confirm_order(uuid, uuid, uuid, text)` insieme al rideploy dell'app
  precedente.
- **Test:** `portal_confirm_atomic.test.sql`.

## 19. Edge Function `expiry-alerts` e migration 079 (Chiusura P0, P7)

**Cosa cambia:**
- **Segreto obbligatorio:** la funzione è fail-closed. `CRON_SECRET` è obbligatorio, di almeno 32 caratteri; senza,
  risponde 500 e non scrive nulla. Prima, senza segreto, bastava il JWT del gateway, anche l'anon key pubblica, per
  innescare notifiche ed email su tutte le organizzazioni.
- **Deduplica insert-first:** `notifications.dedup_key` con il vincolo univoco `(organization_id, dedup_key)` della
  079. Due avvii simultanei non duplicano né la notifica né l'email.

**Ordine:** 079 (con la catena) → secret → deploy della funzione → app.
1. Applicare la 079. È additiva: colonna nullable più vincolo; le notifiche esistenti hanno `dedup_key` NULL.
2. Impostare il secret e controllare che coincida con il Vault della 034/071, **senza stampare i valori**:
   ```bash
   supabase secrets set CRON_SECRET=<valore del Vault expiry_alerts_cron_secret> --project-ref <ref>
   ```
   ```sql
   -- read-only, confronto senza esporre il valore: lunghezza ≥ 32
   select length(decrypted_secret) >= 32 from vault.decrypted_secrets where name = 'expiry_alerts_cron_secret';
   ```
   Se il Vault ha ancora il placeholder della 034 (`<CRON_SECRET — …>`), generare un valore nuovo e aggiornare **sia**
   il Vault (`vault.update_secret`) **sia** il Function Secret.
3. Deploy: `SUPABASE_PROJECT_REF=<ref> bash scripts/deploy/expiry-alerts.sh`. Lo script rifiuta di pubblicare se
   `CRON_SECRET` non è tra i secret.
4. Verifica in staging, con valori redatti:
   - chiamata senza `x-cron-secret`: atteso 401;
   - chiamata dal job: atteso 200 con `notified` e `dedupSkipped`;
   - seconda chiamata nello stesso giorno: atteso `notified: 0`.

**Rollback:**
- ridistribuire la versione precedente della funzione;
- la 079 si toglie con `alter table notifications drop constraint notifications_org_dedup_key_uq, drop constraint
  notifications_dedup_key_len, drop column dedup_key`.

**Limite della verifica locale:**
- Deno non è installato, e lo stack e2e locale non avvia l'edge runtime: la funzione **non è stata eseguita** qui.
- Sono testate l'autorizzazione (`lib/__tests__/cron-auth.test.ts`) e la deduplica (`notifications_dedup.test.sql`).
- L'esecuzione reale è tra le verifiche di staging (passo 4).

## 21. Chiusura P0 · round 2 (migration 080 → 083)

Risposta a `P0_SPOTCHECK.md`. Stesso ordine di sempre: tutte **dopo la 079** e **prima** del deploy dell'app del branch.

### 21.1 Migration 080 — identità delle righe contabilizzate e contratto di `assert_org_writer` (P1)

`080_posted_rows_identity_guards.sql`:
- **Contratto uniforme della guardia:** non autenticato → `P0001`, autenticato senza organizzazione → `P0043`, viewer
  → `P0050`. Prima, senza organizzazione, ogni writer rispondeva col suo codice (dispatch `P0044`, scarto bozza
  `P0001`). I 10 writer della 074 (8 nomi) non cambiano corpo.
- **Ricevimenti:** su una riga con `qty_posted > 0`, `product_id`, `unit` e `order_line_item_id` non cambiano più, da
  nessun writer (`P0051`). Unica eccezione: la conferma (definer) collega null → riga d'ordine quando l'abbinamento è
  univoco, come già faceva la 068.
- **Produzione:** viewer escluso dalle scritture dirette su `production_plans` e `production_plan_items` (`P0050`).
  Su una riga con `posted_batch_count > 0` ricetta e piano non cambiano da nessun writer, e la riga non si elimina da
  client (`P0051`). `save_production_plan` resta com'è: riporta il contatore sulla stessa ricetta.

- **Pre-check (read-only):**
  ```sql
  -- membri senza organizzazione che chiamano i writer: da ora ricevono P0043 (prima P0044/P0001)
  select count(*) from auth.users u where not exists (select 1 from org_members m where m.user_id = u.id);
  -- viewer con piani in bozza scritti a mano (da ora non li modificano più)
  select count(*) from production_plans p join org_members m on m.user_id = p.created_by
    and m.organization_id = p.organization_id where m.role = 'viewer' and p.status = 'draft';
  ```
- **Post-check:**
  ```sql
  select tgname from pg_trigger where tgname in ('trg_receipt_line_posted_identity_guard',
    'trg_plan_item_client_write_guard', 'trg_plan_client_write_guard');   -- attese 3
  select count(*) from pg_proc where prosrc like '%assert_org_writer(%' and proname <> 'assert_org_writer';  -- 10
  ```
- **Effetto visibile:** nessuno per owner e baker sui gesti della UI (il servizio rifiutava già il cambio di prodotto o
  unità dopo il primo carico). Il viewer perde scritture dirette che la UI già gli nasconde.
- **Rollback:** riapplicare `assert_org_writer` dalla 074; `drop trigger` delle tre guardie; `drop function
  public.fn_receipt_line_posted_identity_guard(), public.fn_plan_client_write_guard()`. Nessun dato da ripristinare.
- **Test:** `posted_rows_identity_guards.test.sql` (con controfattuali a trigger spento);
  `writer_role_tenant_guards.test.sql` A11 sulla firma effettiva a 3 argomenti.

### 21.2 Migration 081 — ordine degli autosalvataggi delle bozze (P3)

`081_work_drafts_write_order.sql`:
- **Ordine in persistenza:** ogni form è uno scrittore (`writer_id`) con una sequenza (`seq`). `save_work_draft` non
  scrive un salvataggio più vecchio di quello già salvato dallo stesso scrittore (`stale`) e non ricrea una bozza
  scartata dopo quella modifica (`discarded`, lapide in `work_draft_discards`, 7 giorni).
- **Firme:** `save_work_draft` da 5 a 7 argomenti, `discard_work_draft` da 2 a 4 (i nuovi con default null). Le
  vecchie firme si tolgono: le chiama solo l'app del branch, che passa alle nuove nello stesso deploy.
- **Ordine:** dopo la 080, **prima** del deploy dell'app. Il codice di `main` non usa `work_drafts`.
- **Post-check:**
  ```sql
  select pronargs from pg_proc where proname in ('save_work_draft', 'discard_work_draft') order by 1;  -- 4, 7
  select has_table_privilege('authenticated', 'public.work_draft_discards', 'select');                -- false
  select has_column_privilege('authenticated', 'public.work_drafts', 'seq', 'select');                  -- false
  ```
- **App (stesso deploy):** «Scarta» sulla bozza del server aspetta la conferma; una copia v1 del dispositivo si
  cancella solo se è quella proposta o ripresa; la chiusura del carrello dopo l'invio toglie solo la copia v2.
- **Rollback:** in fondo alla migration, insieme al rideploy dell'app precedente.
- **Test:** `work_drafts_write_order.test.sql`; e2e H4h (POST ritardato), H4i (scarto non confermato, v1 distinta),
  H4j (carrello).

### 21.3 Migration 082 — notifiche: dal client solo «letta» (P7)

`082_notifications_client_guard.sql`: la policy `notifications_mark_read` (032) ammetteva l'UPDATE di ogni colonna
per organizzazione, `dedup_key` compresa. Ora, come la 058 per `inventory_levels`:
- **grant di colonna:** `authenticated` aggiorna solo `read` e non inserisce;
- **guardia** `trg_notifications_client_guard` sulle scritture dirette: ogni colonna diversa da `read` è immutabile
  (`P0219`), anche se un grant di tabella venisse riaperto. Il job (service role) e le RPC definer non passano dalla
  guardia.

- **Ordine:** dopo la 081, **prima** del deploy della funzione `expiry-alerts` (§19) e dell'app.
- **Effetto visibile:** nessuno. «Segna come lette» in Attività (`markAllActivityRead`) aggiorna solo `read`.
- **Post-check:**
  ```sql
  select has_column_privilege('authenticated', 'public.notifications', 'read', 'update');       -- true
  select has_column_privilege('authenticated', 'public.notifications', 'dedup_key', 'update');  -- false
  select has_table_privilege('authenticated', 'public.notifications', 'insert');                -- false
  ```
  Le grant del progetto reale vanno riscontrate in staging (G10): la prova locale parte dalle grant di default
  dell'immagine Supabase.
- **Rollback:** in fondo alla migration.
- **Test:** `notifications_client_guard.test.sql`, a ruolo `authenticated`, con controfattuale a guardia spenta
  (la chiave cambia e il job duplica la notifica del giorno).

### 21.4 Migration 083 — chiusura banco da una sola lettura (P5)

`083_counter_close_snapshot.sql`: vista `v_counter_close_snapshot` (security_invoker) con la rimanenza del giorno
(063) e il saldo di `finished_goods_levels` **nella stessa riga**. La schermata di chiusura la legge con una sola
query: la quantità proposta al conteggio e il saldo atteso mandato alla 077 vengono dallo stesso istante.

- **App (stesso deploy):** il saldo atteso viaggia con il conteggio e si salva nella bozza del dispositivo. Alla
  ripresa, se il banco è cambiato, la riga chiede «Ho ricontrollato» (o una correzione del conteggio) prima di
  confermare. Le bozze di prima, senza saldo, vanno riviste allo stesso modo.
- **Ordine:** dopo la 082, prima dell’app. Additiva (solo una vista).
- **Post-check:**
  ```sql
  select has_table_privilege('authenticated', 'public.v_counter_close_snapshot', 'select');  -- true
  select has_table_privilege('anon', 'public.v_counter_close_snapshot', 'select');           -- false
  ```
- **Rollback:** `drop view public.v_counter_close_snapshot`, insieme al rideploy dell'app precedente.
- **Test:** `counter_close_snapshot.test.sql` (movimento tra lettura e conferma, con controfattuale a due letture);
  unit `lib/__tests__/counter-close.test.ts` (ripresa di una bozza); e2e H4e2.

### 21.5 Migration 084 — scarto delle bozze con la sequenza (P3, round 3)

`084_work_drafts_discard_order.sql` ridefinisce `discard_work_draft` con la stessa firma della 081: sotto lo stesso
lock, uno scarto con sequenza più bassa della bozza corrente **dello stesso scrittore** non cancella nulla né lascia
la lapide (risponde `false`). Prima un DELETE in ritardo poteva cancellare una versione già confermata.

- **Ordine:** dopo la 083, prima dell'app.
- **App (stesso deploy):** l'import aspetta lo scarto della revisione precedente prima di passare alla nuova; il
  successo di un piano chiude sul server solo la bozza ripresa o salvata da quel form.
- **Rollback:** riapplicare `discard_work_draft` dalla 081.
- **Test:** `work_drafts_write_order.test.sql` §084 (controfattuale con la 081: lo scarto obsoleto cancella); e2e
  H4k, H4l.

## 22. Migration 085 — ruoli su vendite e ordini, guardie sul piano (ANALISI_CLAUDE D1, D8)

`085_sales_orders_roles_plan_guards.sql`:
- **Ruolo negli 8 writer** di vendite e ordini (`ingest_sale`, `reverse_sale`, `relink_sale_lines`, `set_order_status`,
  `mark_order_sent`, `create_purchase_order`, `place_marketplace_order`, `connect_supplier_by_key_hash`): viewer →
  `P0050`. I corpi sono quelli in vigore più la riga di guardia.
- **Tenant della ricetta** in `ingest_sale` e `relink_sale_lines`: ricetta di un'altra organizzazione → `P0045`, nessuna
  scrittura.
- **Scritture dirette** su `purchase_orders`, `order_line_items`, `sales`, `sale_lines`: rifiutate al solo viewer
  (`P0050`). Owner e baker passano, l'app non cambia.
- **Piano:** dal client non si cancella un piano con infornate registrate e non si porta a `completed` con un UPDATE
  (`P0051`). L'annullamento (`cancelled`) resta un UPDATE diretto dell'app.

**Stato: applicata in produzione il 2026-12-02 alle 10:52:11 UTC** (versione `20261202105220`), vedi §25.

**Quando applicarla.** Oggi in produzione tutti i membri sono `owner`: non c'è esposizione, quindi la finestra è libera.
**Diventa un vincolo prima di invitare il primo viewer o baker.** È indipendente dal deploy dell'app: nessun percorso
applicativo cambia, e si può applicare prima o dopo.

**Pre-check (read-only):**
```sql
-- membri non owner: se > 0 la 085 va applicata subito
select role, count(*) from org_members group by 1;
-- piani in bozza con infornate registrate (da ora non cancellabili dal client)
select count(*) from production_plans p where p.status = 'draft'
  and exists (select 1 from production_plan_items i where i.production_plan_id = p.id and i.posted_batch_count > 0);
```

**Post-check:**
```sql
select count(*) from pg_proc p join pg_namespace s on s.oid = p.pronamespace
 where s.nspname = 'public' and p.prosrc like '%assert_org_writer(%' and p.proname <> 'assert_org_writer';  -- atteso 18
select tgname from pg_trigger where tgname in ('trg_purchase_orders_viewer_guard', 'trg_order_line_items_viewer_guard',
  'trg_sales_viewer_guard', 'trg_sale_lines_viewer_guard', 'trg_plan_header_client_guard');                 -- attese 5
```

**Rollback:** riapplicare le 8 funzioni dalle migration d'origine (050, 048, 047, 051, 057), poi `drop trigger` dei
cinque trigger e `drop function` di `fn_viewer_direct_write_guard()` e `fn_plan_header_client_guard()`. Nessun dato da
ripristinare.

**Test:** `writer_roles_sales_orders.test.sql`, con tre controfattuali a guardia spenta.

## 23. Migration 086 — una bozza d'ordine si può annullare (review-2, D12)

`086_purchase_order_cancel_draft.sql` ricrea il vincolo `purchase_orders_sent_at_status_check`: `sent_at IS NULL` vale
per `draft` **e** `cancelled`; `sent_at` valorizzato vale per `sent`, `confirmed`, `received`, `partial`, `cancelled`.
Ciclo di vita: `draft → cancelled | sent → confirmed → partial → received`; un ordine inviato si annulla tenendo `sent_at`.

**Quando applicarla.** **Prima del deploy** dell'app di questo ramo: con la 086 la conversione bozza → ordine condiviso
annulla davvero la bozza d'origine, e senza la 086 l'app nuova mostrerebbe a ogni conversione l'avviso «la bozza
d'origine non è stata annullata». Nessuna dipendenza inversa: la 086 è sicura anche con l'app in produzione oggi
(ogni riga esistente soddisfa il nuovo vincolo, più largo del precedente).

**Pre-check (read-only):**
```sql
-- righe che violerebbero il nuovo vincolo: atteso 0 (il vecchio vincolo è più stretto)
select count(*) from purchase_orders
 where not ((sent_at is null and status in ('draft', 'cancelled'))
         or (sent_at is not null and status in ('sent', 'confirmed', 'received', 'partial', 'cancelled')));
```

**Post-check:**
```sql
select pg_get_constraintdef(oid) from pg_constraint where conname = 'purchase_orders_sent_at_status_check';
-- atteso: il ramo sent_at IS NULL elenca 'draft' e 'cancelled'
```

**Cambio di comportamento.** «Annulla ordine» su una bozza ora funziona (prima falliva sul vincolo e la pagina non lo
diceva). Dopo «Crea ordine condiviso» da una bozza, la bozza d'origine risulta `cancelled` con la nota «Convertita in
ordine condiviso …»; prima restava aperta in silenzio.

**Rollback:** ripristinare il CHECK della 007, possibile solo se nessuna bozza è stata annullata nel frattempo
(`select count(*) from purchase_orders where status = 'cancelled' and sent_at is null` deve dare 0).

**Test:** `purchase_order_cancel_draft.test.sql`, con il controfattuale sul vincolo della 007.

## 24. Migration 087 — il fabbisogno esclude e dichiara le unità non convertibili (review-2, D7)

`087_requirements_unit_incompatible.sql` ridefinisce `v_ingredient_requirements` con `CREATE OR REPLACE VIEW`:
- `total_required` somma solo le righe ricetta la cui unità si converte nell'unità di magazzino (prima: fattore 1);
- tre colonne nuove in coda: `unit_incompatible`, `excluded_lines`, `excluded_recipe_ids`;
- le 16 colonne precedenti restano con nome, ordine e tipo; grant e `security_invoker` invariati.

**Quando applicarla.** **Prima del deploy** dell'app di questo ramo, insieme alla 086. Nessuna dipendenza dall'app, in
nessuno dei due versi: l'app in produzione oggi ignora le colonne nuove (e smette subito di mostrare il fabbisogno a
fattore 1); l'app nuova su un DB ancora alla 086 legge le colonne mancanti come «nessuna esclusione» e si comporta come
prima.

**Pre-check (read-only): cosa cambierà a schermo.**
```sql
-- righe ricetta con unità non convertibile nell'unità di magazzino: oggi contate con fattore 1
select o.name as organizzazione, r.name as ricetta, ip.name as ingrediente, ri.quantity, ri.unit as unita_ricetta, ip.unit as unita_magazzino
from recipe_ingredients ri
join recipes r on r.id = ri.recipe_id
join ingredient_products ip on ip.id = ri.ingredient_product_id
join organizations o on o.id = r.organization_id
where unit_conversion_factor(ri.unit, ip.unit) is null
order by 1, 2, 3;
```
Se la query non restituisce righe, nessun numero cambia. Altrimenti, per quegli ingredienti il dettaglio piano passa da
un fabbisogno inventato a «unità da correggere · esclusa dal calcolo».

**Post-check:**
```sql
select count(*) from information_schema.columns
 where table_schema = 'public' and table_name = 'v_ingredient_requirements';            -- atteso 19
select count(*) from pg_views where schemaname = 'public'
   and definition ~* 'unit_conversion_factor\([^)]*\)\s*,\s*\(?1';                       -- atteso 0
```

**Rollback:** `drop view public.v_ingredient_requirements;` e ricrearla dalla 070 con i suoi grant (la vista della 070 ha
tre colonne in meno, quindi `CREATE OR REPLACE` non basta). Va fatto con l'app vecchia: quella nuova tollera l'assenza
delle colonne.

**Test:** `requirements_unit_incompatible.test.sql`.

## 25. Rilascio in batch del 2026-12-02 — 085, 086, 087 e app `44a8f5b`

Eseguito con backup confermato dall'owner e GO esplicito per ogni scrittura. Ordine seguito, valido anche per i
prossimi rilasci di sole migration additive:

1. **Push del ramo** su origin (nessun deploy).
2. **Pre-check in sola lettura** di §22, §23 e §24.
3. **Migration una alla volta**, nell'ordine di `CHAIN`, con
   `supabase db query --remote=btxmjfjctrwlmonbnjpz --yes -f supabase/migrations_v2/<file>`. Dopo ognuna: registrazione
   in `supabase_migrations.schema_migrations` (versione = orario UTC, nome = file senza estensione) e post-check della
   sua sezione. Al primo errore: stop, niente push su `main`.
   **Il riferimento del progetto va scritto esplicito:** `--remote` da solo risponde «progetto non collegato».
4. **Confronto schema ↔ catena** (tabelle, colonne, viste, policy, trigger, vincoli, funzioni) contro una catena locale
   ricostruita da zero.
5. **Push su `main`** in fast-forward: l'autodeploy di Railway parte da solo. Nel log di build devono comparire
   «ADR 010: correzione del ping React applicata a 10 file» e «presente in 10 file».
6. **Smoke.**

| Passo | Esito |
|---|---|
| 085 | applicata 10:52:11 UTC, registrata `20261202105220` |
| 086 | applicata 10:52:30 UTC, registrata `20261202105230` |
| 087 | applicata 10:52:49 UTC, registrata `20261202105249` |
| Schema ↔ catena | identici; 5 funzioni vecchie diverse solo nei commenti interni |
| Push su `main` | `49b6996` → `44a8f5b` alle 10:54:26 UTC |
| Deploy Railway | `f048d260`, SUCCESS alle 10:56:40 UTC, commit `44a8f5b`; patch ADR 010 su 10 file |

**Nota per i post-check.** Il ruolo di sola lettura della CLI non ha `EXECUTE` su `unit_conversion_factor`: leggere
`v_ingredient_requirements` con `--read-only` dà `42501`. Non è un difetto dell'app (`authenticated` ha il permesso):
per i post-check sulla vista usare i cataloghi (`information_schema`, `pg_views`) oppure il ruolo proprietario.

**Rollback del rilascio.** App: rollback del deploy su Railway al precedente (`781e9f3f`, commit `49b6996`), compatibile
con il DB alla 087. Migration: note di rollback di §22, §23 e §24, in ordine inverso.

## 26. Migration 088 — canale WhatsApp del titolare (ADR 014)

**Applicata in produzione il 2026-12-03** (GO esplicito dell'owner, vedi §31). Il canale resta **spento**: le variabili
`WHATSAPP_*` non sono impostate; accenderlo è un passo a sé, con il suo GO. Testo precedente, per riferimento: va applicata
solo con un incarico esplicito, insieme alla decisione di accendere il canale. Finché le variabili `WHATSAPP_*` e `SUPABASE_JWT_SECRET` non sono impostate nell'app, il webhook risponde 503 e
la 088 non ha alcun effetto visibile.

`088_whatsapp_channel.sql` è additiva:
- `request_channel()`: legge il claim `bakeryos_channel` dal JWT della richiesta;
- trigger `trg_whatsapp_forbid_suppliers` su `suppliers` (`P0260`), `trg_whatsapp_forbid_settings` su `organizations`,
  `org_members`, `pos_configs`, `product_mappings`, `supplier_connection_keys`, `supplier_customer_connections`,
  `production_template_items`, `supplier_price_list`, `scheduled_job_targets` (`P0261`) e
  `trg_whatsapp_forbid_threshold` su `inventory_levels` (solo se cambia `min_threshold`). **Senza il claim non fanno
  nulla**: sito, portale, cassa e cron restano come prima;
- tabelle `whatsapp_links`, `whatsapp_events`, `whatsapp_ai_calls`, `whatsapp_proposals` con RLS attiva e nessun
  privilegio per `anon` e `authenticated`;
- RPC `whatsapp_link_start`, `whatsapp_link_revoke`, `whatsapp_link_status` (sessione del titolare) e
  `whatsapp_link_claim` (solo `service_role`).

**Quando applicarla.** Prima di impostare le variabili d'ambiente del canale. L'app vecchia ignora gli oggetti
nuovi. L'app nuova su un DB senza la 088 mostra in Impostazioni lo stato «nessun collegamento» e, se il canale fosse
configurato, risponderebbe con un errore tecnico: per questo la 088 viene prima delle variabili d'ambiente.

**Stato al 2026-12-02 (sera).** Su richiesta esplicita dell'owner il codice che contiene `modules/whatsapp` è stato
portato su `main` e pubblicato da Railway **senza** applicare la 088 e senza variabili `WHATSAPP_*`: il canale è nel
codice ma spento (webhook 503, Impostazioni «nessun collegamento», banco Telegram disattivato fuori da un ambiente
locale). L'ordine per accenderlo resta: pre-check → 088 → post-check → variabili d'ambiente → smoke.

**Pre-check (read-only).**
```sql
-- nessun oggetto con questi nomi deve già esistere
select tablename from pg_tables where schemaname = 'public' and tablename like 'whatsapp\_%';      -- atteso 0 righe
select proname from pg_proc where pronamespace = 'public'::regnamespace
   and (proname like 'whatsapp\_%' or proname in ('request_channel', 'fn_whatsapp_forbid_suppliers',
        'fn_whatsapp_forbid_settings', 'fn_whatsapp_forbid_threshold'));                             -- atteso 0 righe
-- le undici tabelle su cui nascono i trigger devono esistere tutte
select count(*) from pg_tables where schemaname = 'public' and tablename in
  ('suppliers', 'organizations', 'org_members', 'pos_configs', 'product_mappings', 'supplier_connection_keys',
   'supplier_customer_connections', 'production_template_items', 'supplier_price_list', 'scheduled_job_targets',
   'inventory_levels');                                                                              -- atteso 11
```

**Post-check.**
```sql
select count(*) from pg_trigger where not tgisinternal and tgname like 'trg_whatsapp_forbid_%';      -- atteso 11
select count(*) from pg_tables where schemaname = 'public' and tablename like 'whatsapp\_%'
   and rowsecurity;                                                                                  -- atteso 4
select count(*) from information_schema.role_table_grants where table_schema = 'public'
   and table_name like 'whatsapp\_%' and grantee in ('anon', 'authenticated');                      -- atteso 0
select has_function_privilege('authenticated', 'public.whatsapp_link_claim(text, text, text, text, text)', 'execute'); -- atteso false
```

**Dopo la migration, per accendere il canale** (ognuno è un passo a sé, con il suo GO): variabili d'ambiente della
sezione WhatsApp di `.env.example` su Railway; sottoscrizione del webhook Meta a `/api/webhooks/whatsapp`; verifica
dell'endpoint OpenCode con `scripts/whatsapp/mimo-probe.mjs`; collegamento del numero del titolare da Impostazioni.

**Rollback.** Prima spegnere il canale (togliere le variabili `WHATSAPP_*`), poi eseguire a mano
`088_whatsapp_channel_down.sql` (in `CHAIN` è `!exclude`: non gira mai in avanti). Piani, ordini, ricevimenti e
movimenti creati dal canale restano: sono dati di dominio normali, nati dai servizi di sempre.

**Test:** `whatsapp_channel.test.sql` (divieti con e senza claim, anche da una RPC definer; privilegi delle tabelle;
collegamento: solo il titolare, codice usato una volta, scaduto, numero già collegato; revoca che invalida le proposte).

## 27. Migration 089 e 090 — Reduction System (ADR 015): chiavi di comando, conteggio, regime delle vendite

> **STATO: APPLICATE IN PRODUZIONE il 2026-12-03** (GO esplicito dell'owner; pre-check e post-check superati; funzioni identiche byte per byte allo stack locale, vedi §31). Testo precedente, per riferimento: scritte e provate solo su database locali (`npm run db:local`,
> stack e2e). Applicarle richiede un incarico e un GO espliciti, come ogni scrittura su `btxmjfjctrwlmonbnjpz`.
> Ordine: **089 → 090 → deploy dell'app**. L'app di questo ramo usa oggetti di entrambe.

**089 `reduction_commands_count_members`** — additiva: tabella `command_keys`, RPC `record_inventory_count`
(conteggio con chiave e saldo visto: `P0270`, `P0271`), collegamento del numero per ogni membro (non solo il
titolare). Non modifica righe esistenti.

**090 `reduction_pos_regime_sales_days`** — additiva sui dati, **cambia un vincolo**:
- `organizations.sales_regime` (default `manual`) e `sales_regime_since`: ogni organizzazione resta nel regime
  manuale finché il suo titolare non lo cambia. Nessun comportamento cambia da solo.
- `sales.external_store_id` (default `''`), riempito per le vendite POS dal negozio dell'evento, e il vincolo di
  unicità passa da `(organization_id, source, external_sale_id)` a
  `(organization_id, source, external_store_id, external_sale_id)`.
- `ingest_sale`, `ingest_sale_system` ridefinite sul nuovo vincolo; trigger `sales_regime_guard`; tabella
  `pos_day_closures`; funzioni di lettura `sales_daily`, `sales_top_products`, `sales_for_day`; RPC
  `set_sales_regime`, `record_pos_day_closure`.

**Pre-check (read-only).**
```sql
-- 1) nessun oggetto con questi nomi esiste già
select proname from pg_proc where pronamespace = 'public'::regnamespace
   and proname in ('set_sales_regime', 'sales_regime_guard', 'record_pos_day_closure', 'sales_daily',
                   'sales_top_products', 'sales_for_day', 'record_inventory_count');            -- atteso 0 righe
select tablename from pg_tables where schemaname = 'public'
   and tablename in ('command_keys', 'pos_day_closures');                                       -- atteso 0 righe
-- 2) il vincolo che la 090 sostituisce ha il nome atteso
select conname from pg_constraint where conrelid = 'public.sales'::regclass and contype = 'u';  -- annotare
-- 3) dopo il riempimento del negozio non devono nascere doppioni: per ogni vendita POS, il negozio del suo evento
select s.organization_id, s.source, coalesce(e.external_store_id, '') as store, s.external_sale_id, count(*)
  from public.sales s left join public.pos_events e on e.sale_id = s.id and e.event_type = 'sale'
 group by 1, 2, 3, 4 having count(*) > 1;                                                       -- atteso 0 righe
-- 4) quante vendite POS esistono (per stimare il riempimento)
select count(*) from public.sales where source like 'pos:%';
```
La query 3 con righe = **NO-GO**: va capito a mano perché due vendite avrebbero la stessa identità.

**Post-check.**
```sql
select count(*) from public.organizations where sales_regime <> 'manual';                       -- atteso 0
select conname, pg_get_constraintdef(oid) from pg_constraint
 where conrelid = 'public.sales'::regclass and conname = 'sales_external_unique';               -- 4 colonne
select tgname from pg_trigger where tgrelid = 'public.sales'::regclass and tgname = 'sales_regime_guard'; -- 1 riga
select has_function_privilege('authenticated', 'public.record_pos_day_closure(uuid, text, text, date, integer, bigint, text, text, jsonb)', 'execute'); -- false
select has_function_privilege('anon', 'public.sales_daily(date, date)', 'execute');             -- false
```
Smoke dopo il deploy: `/analytics` mostra la sezione «Vendite» con «regime manuale»; `/sales` porta a
`/analytics#vendite`; `/sales/pos` mostra «Regime delle vendite».

**Attivare il regime POS per un'attività** non è parte dell'applicazione della migrazione: è una scelta del
titolare, dal sito, dopo il collaudo della sua cassa. Prerequisito non ancora soddisfatto: la verifica del
contratto reale del provider (ADR 015, «Limiti dichiarati di R2»).

**Rollback.** Prima il codice (deploy precedente), poi il database. Non esiste uno script `down`: le colonne e
le tabelle nuove possono restare senza effetti (regime `manual` ovunque). Se serve togliere il divieto:
`drop trigger sales_regime_guard on public.sales;`. Tornare al vecchio vincolo di unicità è possibile solo se
nessuna coppia di vendite condivide `(organization_id, source, external_sale_id)` con negozi diversi.

**Test:** `reduction_commands_count.test.sql`, `reduction_pos_regime_sales_days.test.sql` (40 suite verdi con
`npm run db:local`); integrazione `modules/whatsapp/__integration__/11-…` e `12-vendite-pos.itest.ts`.

## 28. Migration 091 — Reduction System R3 (ADR 015): identità dei documenti, scansioni con chiave, regola temporale dei prezzi

> **STATO: APPLICATA IN PRODUZIONE il 2026-12-03** (GO esplicito dell'owner; pre-check e post-check superati; funzioni identiche byte per byte allo stack locale, vedi §31). Testo precedente, per riferimento: scritta e provata solo su database locali (`npm run db:local`,
> stack e2e). Applicarla richiede un incarico e un GO espliciti, come ogni scrittura su `btxmjfjctrwlmonbnjpz`.
> Ordine: **089 → 090 → 091 → deploy dell'app**. L'app di questo ramo chiama `apply_receipt_scan`,
> `ingredient_price_head_date` e `record_ingredient_price(…, p_allow_late)`: senza la 091 lo scanner e il
> salvataggio del prezzo di un ingrediente falliscono.

**091 `reduction_receiving_documents`** — additiva sui dati, con tre punti da conoscere:
- colonne nuove su `commercial_documents` (`content_sha256`, `reading_coverage`, `twin_document_id`,
  `twin_relation`, `comparison`) e su `document_line_items` (`source`, default `operator`); indice unico
  parziale `uq_cd_org_sha (organization_id, content_sha256)`: i documenti esistenti hanno impronta nulla e
  non ne sono toccati;
- `document_line_items.unit_price` e `price_variance` passano a 8 decimali (`alter column … type`): riscrive
  la tabella sotto lock esclusivo. Su una tabella grande va fatto in una finestra tranquilla;
- **`record_ingredient_price` viene eliminata e ricreata con un parametro in più** (`p_allow_late boolean
  default false`). Tra il `drop` e il `create` la funzione non esiste: la migrazione va applicata in una
  transazione sola (lo è, se applicata come file unico) e **prima** del deploy dell'app;
- backfill della provenienza: le righe dei documenti caricati dal fornitore diventano `order_copy` (lo erano
  già di fatto). Effetto visibile: quei documenti, se riconfrontati, non risultano più «verificati» finché
  qualcuno non conferma le righe. Gli stati già scritti non vengono modificati dalla migrazione;
- tabella `purchase_receipt_scans` (scrive solo `apply_receipt_scan`), tipi di anomalia `unit_mismatch` e
  `received_mismatch`, funzione di lettura `ingredient_price_head_date`;
- **policy restrittive** su `commercial_documents`, `document_line_items`, `document_anomalies`: INSERT,
  UPDATE e DELETE solo per ruoli diversi da `viewer`. Chi oggi è viewer e registrava documenti dal sito non
  potrà più farlo (era un difetto: l'interfaccia già nascondeva i comandi).

**Pre-check (read-only).**
```sql
-- 1) nessun oggetto con questi nomi esiste già
select proname from pg_proc where pronamespace = 'public'::regnamespace
   and proname in ('apply_receipt_scan', 'ingredient_price_head_date');                         -- atteso 0 righe
select tablename from pg_tables where schemaname = 'public' and tablename = 'purchase_receipt_scans'; -- 0 righe
-- 2) la firma di record_ingredient_price che la 091 sostituisce è quella attesa (6 argomenti)
select pg_get_function_identity_arguments(oid) from pg_proc
 where pronamespace = 'public'::regnamespace and proname = 'record_ingredient_price';           -- 1 riga, senza p_allow_late
-- 3) dimensione della tabella che cambia tipo di colonna
select count(*) from public.document_line_items;
-- 4) viewer che hanno registrato documenti (perderanno la scrittura: informarli)
select m.organization_id, count(*) from public.org_members m where m.role = 'viewer' group by 1;
-- 5) anomalie con tipi fuori dall'elenco nuovo (il vincolo viene ricreato)
select anomaly_type, count(*) from public.document_anomalies group by 1;                        -- solo i 5 tipi storici
```

**Post-check.**
```sql
select numeric_scale from information_schema.columns
 where table_name = 'document_line_items' and column_name = 'unit_price';                       -- 8
select count(*) from public.commercial_documents where content_sha256 is not null;              -- 0 subito dopo
select pg_get_function_identity_arguments(oid) from pg_proc
 where pronamespace = 'public'::regnamespace and proname = 'record_ingredient_price';           -- 1 riga, con p_allow_late
select has_function_privilege('anon', 'public.apply_receipt_scan(uuid, text, jsonb)', 'execute'); -- false
select polname, polpermissive from pg_policy
 where polrelid in ('public.commercial_documents'::regclass, 'public.document_line_items'::regclass,
                    'public.document_anomalies'::regclass) and polname like '%_writer_%';       -- 9 righe, tutte false
select has_table_privilege('authenticated', 'public.purchase_receipt_scans', 'insert');         -- false
```
Smoke dopo il deploy: il menu mostra una sola voce «Magazzino» con le schede; scanner di un ricevimento di
prova (due scansioni = +2); salvataggio a mano del prezzo di un ingrediente; pagina di un documento con il
riquadro «Ordinato · ricevuto · documentato».

**Rollback.** Prima il codice (deploy precedente), poi il database. L'app precedente chiama
`record_ingredient_price` con 6 argomenti nominati: la firma nuova li accetta (il settimo ha un default),
quindi il solo ritorno del codice non richiede nulla sul database. Le colonne e la tabella nuove possono
restare. Per togliere il divieto ai viewer: `drop policy <tabella>_writer_<insert|update|delete>` sulle tre
tabelle. Riportare i prezzi di riga a 4 decimali perderebbe cifre: non farlo.

**Test:** `reduction_receiving_documents.test.sql` (41 suite verdi con `npm run db:local`);
`ingredient_price_events.test.sql` e `posted_rows_identity_guards.test.sql` adattate alla regola nuova
(date delle fatture di prova e censimento delle firme: asserzioni invariate); integrazione
`modules/whatsapp/__integration__/13-ricevimento-documenti-r3.itest.ts`.

---

## 29. Migration 092 — Reduction System R4 (ADR 015): produzione con ottenuto e chiave, lotti coerenti, chiusura del banco

> **STATO: APPLICATA IN PRODUZIONE il 2026-12-03** (GO esplicito dell'owner; pre-check e post-check superati; funzioni identiche byte per byte allo stack locale, vedi §31). Testo precedente, per riferimento: scritta e provata solo su database locali (`npm run db:local`,
> stack e2e). Applicarla richiede un incarico e un GO espliciti, come ogni scrittura su `btxmjfjctrwlmonbnjpz`.
> Ordine: **089 → 090 → 091 → 092 → deploy dell'app**. L'app di questo ramo chiama `quick_produce` e
> `complete_production_plan` con chiave e ottenuti, `record_stock_exit`, `recipe_production_fingerprint` e
> `close_counter_batch` con righe `{counted, waste}`: senza la 092 produzione fatta, scarto/reso di materia
> prima e chiusura del banco falliscono.

**092 `reduction_production_lots_closing`** — additiva sui dati (nessuna riga esistente viene riscritta), con
questi punti da conoscere:

- **tre funzioni vengono eliminate e ricreate con parametri in più in coda** (tutti con default):
  `quick_produce(uuid, integer, date)` → `(…, p_request_key, p_actual_output, p_expected_fingerprint)`;
  `complete_production_plan(uuid)` → `(…, p_request_key, p_actuals)`;
  `record_finished_goods_waste(uuid, numeric, text)` → `(…, p_request_key)`. Tra `drop` e `create` la funzione
  non esiste: la migrazione va applicata in una transazione sola (lo è, se applicata come file unico) e
  **prima** del deploy dell'app. Le chiamate dell'app precedente (argomenti nominati, senza i nuovi) restano valide;
- `post_production_items` (interna) passa alla v8: a banco entra l'ottenuto dichiarato, il consumo resta
  infornate × ricetta. Senza ottenuto dichiarato il comportamento è quello di prima;
- tabelle nuove `inventory_movement_lots` e `counter_counts` (RLS attiva, sola lettura per `authenticated`,
  scrivono solo le RPC), vista `v_inventory_lot_coverage` (`security_invoker`);
- **`record_inventory_movement` ora scala anche i lotti** per scarto e reso (prima scendeva solo il registro).
  Effetto visibile dal primo scarto dopo la migrazione: le quantità dei lotti aperti diminuiscono. I movimenti
  passati **non** vengono riattribuiti: la differenza storica fra registro e lotti resta e si legge nella vista;
- **`record_finished_goods_waste` rifiuta uno scarto oltre il saldo a banco** (`P0059`) e `close_counter_batch`
  rifiuta uno scarto oltre il contato (`P0058`). Chi oggi scarta più pezzi di quelli registrati riceverà un
  errore leggibile: prima deve correggere il conteggio.

**Pre-check (read-only).**
```sql
-- 1) le firme che la 092 sostituisce sono quelle attese
select proname, pg_get_function_identity_arguments(oid) from pg_proc
 where pronamespace = 'public'::regnamespace
   and proname in ('quick_produce', 'complete_production_plan', 'record_finished_goods_waste')
 order by 1;                                                          -- 3 righe, senza p_request_key
-- 2) nessun oggetto nuovo esiste già
select tablename from pg_tables where schemaname = 'public'
   and tablename in ('inventory_movement_lots', 'counter_counts');    -- 0 righe
select proname from pg_proc where pronamespace = 'public'::regnamespace
   and proname in ('record_stock_exit', 'recipe_production_fingerprint', 'allocate_stock_exit'); -- 0 righe
-- 3) la tabella delle chiavi di comando (089) c'è
select to_regclass('public.command_keys');                            -- non nullo
-- 4) quanto registro e lotti sono già distanti oggi (solo per conoscere il punto di partenza)
select count(*) filter (where l.current_quantity > coalesce(b.q, 0)) as registro_oltre_i_lotti,
       count(*) filter (where coalesce(b.q, 0) > greatest(l.current_quantity, 0)) as lotti_oltre_il_registro
  from public.inventory_levels l
  left join lateral (select sum(ib.quantity_remaining) q from public.ingredient_batches ib
                      where ib.ingredient_product_id = l.ingredient_product_id
                        and ib.is_active and ib.quantity_remaining > 0) b on true;
-- 5) prodotti finiti con saldo negativo (compariranno nella chiusura con l'avviso)
select count(*) from public.finished_goods_levels where current_quantity < 0;
```
La query 4 somma i lotti senza conversione di unità: è un ordine di grandezza. Il dato esatto, dopo la
migrazione, è `v_inventory_lot_coverage`.

**Post-check.**
```sql
select proname, pg_get_function_identity_arguments(oid) from pg_proc
 where pronamespace = 'public'::regnamespace
   and proname in ('quick_produce', 'complete_production_plan', 'record_finished_goods_waste')
 order by 1;                                                          -- 3 righe, una per nome, con p_request_key
select has_function_privilege('anon', 'public.record_stock_exit(uuid, text, numeric, unit_of_measure, uuid, text, uuid)', 'execute'); -- false
select has_function_privilege('authenticated', 'public.allocate_stock_exit(uuid, uuid, uuid, numeric, unit_of_measure, uuid, boolean)', 'execute'); -- false
select has_table_privilege('authenticated', 'public.counter_counts', 'insert');           -- false
select has_table_privilege('authenticated', 'public.inventory_movement_lots', 'insert');  -- false
select relrowsecurity from pg_class where oid in ('public.counter_counts'::regclass, 'public.inventory_movement_lots'::regclass); -- t, t
select count(*) from public.counter_counts;                                               -- 0 subito dopo
select count(*) from public.v_inventory_lot_coverage where unattributed_quantity > 0;     -- informativo
```
Smoke dopo il deploy: «Produzione fatta» dentro Produzione con pezzi ottenuti diversi dal previsto (a banco
entrano gli ottenuti); `/production/quick` rinvia a Produzione; uno scarto di materia prima da
`/inventory/movement` elenca i lotti da cui è uscito; chiusura del banco con contati e conservati su un
prodotto di prova.

**Rollback.** Prima il codice (deploy precedente), poi, solo se serve, il database. L'app precedente chiama le
tre funzioni con gli argomenti di prima: le firme nuove li accettano, quindi il solo ritorno del codice non
richiede nulla sul database. Le tabelle e la vista nuove possono restare. Restano attivi anche con l'app
precedente i due controlli nuovi (`P0058`, `P0059`) e lo scarico dei lotti allo scarto: sono correzioni, non
vanno tolte. Le righe di `counter_counts` e `inventory_movement_lots` scritte nel frattempo sono parte del
registro: non cancellarle.

**Test:** `reduction_production_lots_closing.test.sql`; `ordering_production_rpc.test.sql` e
`fefo_expired_lots.test.sql` adattate alle firme nuove; integrazione
`modules/whatsapp/__integration__/14-produzione-banco-lotti-r4.itest.ts`; e2e
`e2e/tests/993-produzione-banco-r4.spec.ts`. I numeri delle corse stanno in `REDUCTION_SYSTEM_REPORT.md`.

---

## 30. Migration 093 — Reduction System R5 (ADR 015): «ho sfornato» conta fra le infornate del piano

> **STATO: APPLICATA IN PRODUZIONE il 2026-12-03** (GO esplicito dell'owner; pre-check e post-check superati; funzioni identiche byte per byte allo stack locale, vedi §31). Testo precedente, per riferimento: scritta e provata solo su database locali (`npm run db:local`,
> `scripts/db/upgrade-check.sh`, stack e2e). Applicarla richiede un incarico e un GO espliciti, come ogni
> scrittura su `btxmjfjctrwlmonbnjpz`. Ordine: **089 → 090 → 091 → 092 → 093 → deploy dell'app**.
> L'app di questo ramo funziona anche senza la 093 (stessa firma di `quick_produce`): senza, resta il
> comportamento vecchio e la ricevuta non dice come è stata contata l'infornata.

**093 `reduction_quick_produce_counts_plan`** — un solo `create or replace function public.quick_produce(...)`,
stessa firma e stessi permessi della 092. Nessuna tabella, nessun dato toccato, rieseguibile.

- **Cambia un comportamento**: quando il piano del giorno prevede la ricetta e ha infornate non ancora
  registrate, la produzione detta (sito «Registra produzione fatta», canale «ho sfornato …») conta **fra
  quelle**; solo l'eccedenza allunga il piano. Prima si sommava sempre: piano da 2, rapida 1, completamento
  = 3 infornate scaricate per 2 fatte.
- Senza righe previste, o a piano già completato, il comportamento è quello di prima (si aggiunge).
- Il rapporto restituito ha un campo in più, `plan_line`. Gli esiti già salvati in `command_keys` non lo
  hanno: l'app lo tratta come assente.
- I piani aperti al momento della migrazione non vengono toccati: se una rapida era già stata sommata a un
  piano non ancora completato, quel piano conserva la riga «allungata». Vale la pena completare o
  controllare i piani aperti del giorno prima di applicarla (pre-check 2).

**Pre-check (read-only).**
```sql
-- 1) la firma è quella della 092
select pg_get_function_identity_arguments(oid) from pg_proc
 where pronamespace = 'public'::regnamespace and proname = 'quick_produce';
 -- p_recipe_id uuid, p_batch_count integer, p_plan_date date, p_request_key uuid, p_actual_output numeric, p_expected_fingerprint text
-- 2) piani non completati con righe in parte registrate (rapide già sommate con la regola vecchia)
select p.organization_id, p.plan_date, count(*) as righe
  from public.production_plan_items i join public.production_plans p on p.id = i.production_plan_id
 where p.status in ('draft', 'in_progress') and i.posted_batch_count > 0 and i.posted_batch_count < i.batch_count
 group by 1, 2 order by 2 desc;
```

**Post-check.**
```sql
select obj_description('public.quick_produce(uuid, integer, date, uuid, numeric, text)'::regprocedure) like '%093%'; -- true
select has_function_privilege('anon', 'public.quick_produce(uuid, integer, date, uuid, numeric, text)', 'execute');          -- false
select has_function_privilege('authenticated', 'public.quick_produce(uuid, integer, date, uuid, numeric, text)', 'execute'); -- true
```

**Rollback.** Rieseguire la sola definizione di `quick_produce` contenuta nella 092 (blocco «2b»). Nessun
dato da ripristinare: le righe di piano scritte con la regola nuova restano valide anche con la vecchia.

---

## 31. Rilascio del 2026-12-03 — 088 → 093 e app del ramo `feat/reduction-system`

Su richiesta esplicita dell'owner («GO: migrazioni, poi push»). Ordine eseguito: pre-check di tutti i paragrafi
§26–§30 in una lettura sola → 088 → 089 → 090 → 091 → 092 → 093 (una `apply_migration` per file, nome = nome del
file) → post-check → push su `main` (deploy Railway).

**Pre-check (prima di scrivere).** Nessun oggetto delle sei migrazioni presente; 11 tabelle dei trigger presenti;
vincolo `sales_external_unique` a tre colonne; 0 doppioni di identità delle vendite; 0 vendite POS; 27 righe in
`document_line_items`; 0 membri viewer; anomalie solo dei quattro tipi storici; firme di `quick_produce`,
`complete_production_plan`, `record_finished_goods_waste` senza `p_request_key`; 0 prodotti finiti sotto zero; 0 piani
aperti con righe registrate a metà.

**Post-check.** Tutti i valori attesi dei paragrafi §26–§30, con una correzione al §26: i trigger
`trg_whatsapp_forbid_%` sono **12**, non 11 (il dodicesimo è su `whatsapp_links`, creato dalla stessa 088; anche lo
stack locale ne ha 12). Tutte le organizzazioni restano in regime `manual`; `counter_counts` vuota; 19 ingredienti
con una quota di registro senza lotto (dato di partenza, informativo).

**Integrità di ciò che è stato applicato.** Per ogni funzione creata o ricreata dalle sei migrazioni (33) e per la
vista `v_inventory_lot_coverage`, `md5(pg_get_functiondef)` in produzione coincide con lo stack locale su cui girano
suite SQL, integrazione ed e2e. Le 781 colonne dello schema `public` coincidono (nome, tipo, scala, nullabilità).

**Differenze preesistenti, non toccate.** Sette funzioni, nessuna delle sei migrazioni le definisce, hanno in
produzione un testo diverso dalla catena locale: `fn_connection_column_guard`, `fn_marketplace_order_immutable_cols`,
`fn_marketplace_order_status_guard`, `is_org_owner`, `reverse_sale_system`, `run_nightly_reconciliation`,
`update_inventory_level_from_movement`. Non è stato indagato se la differenza è di sola forma: va guardata con un
incarico a sé, prima di fidarsi di `upgrade-check.sh` come specchio esatto della produzione.

**Non fatto.** Nessuna variabile d'ambiente cambiata; canale WhatsApp spento; regime POS non attivato per nessuno.

---

## 32. Migration 094 — DDT → catalogo → ricevimento (ADR 015 · addendum)

> **STATO: APPLICATA IN PRODUZIONE il 2026-12-04** (GO esplicito dell'owner: «Applica 094 in prod e poi pusha su
> main per il deploy»; una `apply_migration` con il nome del file; pre-check e post-check superati, vedi in fondo
> al paragrafo). Testo precedente, per riferimento: scritta e provata solo su database locali (`npm run db:local`,
> stack e2e, banco Telegram). Applicarla richiede un incarico e un GO espliciti, come ogni scrittura su
> `btxmjfjctrwlmonbnjpz`. Ordine: **094 → deploy dell'app**. Il sito di questo ramo tollera l'assenza
> della 094 (le colonne nuove si leggono come assenti, il salvataggio del collegamento è best-effort), **il
> canale no**: archiviazione e confronto di un DDT in chat leggono `supplier_item_links`, e «Merce
> arrivata» chiama `receive_delivery_note`. Non fare il deploy prima della migrazione.

**094 `ddt_catalog_receiving`** — additiva e rieseguibile. Nessuna funzione esistente cambia firma o corpo;
`complete_purchase_receipt` resta l'unico punto in cui il ricevimento muove il magazzino.

- Tabella `supplier_item_links` (RLS attiva, `select` per organizzazione, nessuna scrittura diretta).
- `purchase_receipt_lines`: colonne nullable `qty_documented`, `document_unit`, `document_key`,
  `open_reason`, `received_basis`; indice unico parziale `uq_receipt_lines_document_key`
  `(receipt_id, document_key)`; trigger `trg_receipt_line_document_guard` (`P0051` sulle scritture dirette
  dei tre campi del documento).
- Funzioni: `supplier_item_link_upsert` (interna, execute revocato), `set_supplier_item_link`,
  `find_delivery_note_receipt`, `receive_delivery_note`, `attach_receipt_document` (execute ad
  `authenticated`, revocato a `public` e `anon`).
- Nessun dato esistente viene modificato: le righe di ricevimento già presenti restano con i campi nuovi a
  `null` («nessun dato dal documento»).

**Pre-check (read-only).**
```sql
-- 1) nessun oggetto della 094 già presente
select to_regclass('public.supplier_item_links') is null as tabella_assente;
select count(*) = 0 as colonne_assenti from information_schema.columns
 where table_schema = 'public' and table_name = 'purchase_receipt_lines'
   and column_name in ('qty_documented', 'document_unit', 'document_key', 'open_reason', 'received_basis');
select count(*) = 0 as funzioni_assenti from pg_proc
 where pronamespace = 'public'::regnamespace
   and proname in ('receive_delivery_note', 'set_supplier_item_link', 'attach_receipt_document', 'find_delivery_note_receipt', 'supplier_item_link_upsert');
-- 2) prerequisiti: chiavi di comando (089) e chiavi (organization_id, id) di fornitori (059) e ingredienti (069)
select to_regclass('public.command_keys') is not null as chiavi_di_comando;
select count(*) = 2 as chiavi_per_organizzazione from pg_constraint
 where conname in ('suppliers_org_id_key', 'ingredient_products_org_id_key') and contype = 'u';
```
Se una delle due chiavi mancasse, la creazione di `supplier_item_links` fallirebbe sulle chiavi esterne
composite e la migrazione si fermerebbe senza aver scritto nulla (una transazione per file).

**Post-check.**
```sql
select count(*) = 5 from information_schema.columns
 where table_schema = 'public' and table_name = 'purchase_receipt_lines'
   and column_name in ('qty_documented', 'document_unit', 'document_key', 'open_reason', 'received_basis'); -- true
select relrowsecurity from pg_class where oid = 'public.supplier_item_links'::regclass;                      -- true
select has_table_privilege('authenticated', 'public.supplier_item_links', 'insert');                         -- false
select has_function_privilege('anon', 'public.receive_delivery_note(jsonb, uuid)', 'execute');               -- false
select has_function_privilege('authenticated', 'public.receive_delivery_note(jsonb, uuid)', 'execute');      -- true
select has_function_privilege('authenticated', 'public.supplier_item_link_upsert(uuid, uuid, text, text, text, uuid)', 'execute'); -- false
select count(*) = 1 from pg_trigger where tgname = 'trg_receipt_line_document_guard' and not tgisinternal;   -- true
-- censimento del controllo di ruolo (posted_rows_identity_guards.test.sql): 22 firme, 20 nomi
select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace
   and p.prosrc like '%assert_org_writer(%' and p.proname <> 'assert_org_writer';                            -- 22
```

**Rollback.** Nessun `*_down.sql`: gli oggetti sono additivi. Per tornare indietro prima di qualunque uso:
`drop function` delle cinque funzioni, `drop trigger trg_receipt_line_document_guard`, `drop index
uq_receipt_lines_document_key`, `drop table supplier_item_links`; le cinque colonne possono restare (nullable,
ignorate dall'app precedente). Dopo il primo uso **non** si tolgono colonne e tabella: contengono ciò che i
documenti riportavano e le scelte di collegamento di chi ha operato.

**Esito dell'applicazione (2026-12-04).**

- *Pre-check:* nessun oggetto della 094 presente; `command_keys` e le due chiavi `(organization_id, id)`
  presenti; le otto funzioni richiamate dalla migrazione presenti; ultima migrazione registrata la 093;
  19 firme con `assert_org_writer`; 26 righe in `purchase_receipt_lines`.
- *Post-check:* 5 colonne nuove; RLS attiva su `supplier_item_links` con una policy di lettura
  (`authenticated`: select sì, insert no; `anon`: nulla); `receive_delivery_note` eseguibile da
  `authenticated` e non da `anon`; `supplier_item_link_upsert` non eseguibile da `authenticated`; trigger e
  indice presenti; **22 firme / 20 nomi** con `assert_org_writer`; 796 colonne nello schema `public`, come lo
  stack locale.
- *Integrità:* `md5(pg_get_functiondef)` delle sei funzioni della 094, l'impronta delle colonne di
  `supplier_item_links` e quella dei vincoli nuovi coincidono con il database locale su cui girano suite
  SQL, integrazione ed e2e.
- *Dati:* le 26 righe di ricevimento esistenti restano con i cinque campi nuovi a `null`;
  `supplier_item_links` è vuota. Nessun'altra tabella toccata.
- *Non fatto:* nessuna variabile d'ambiente cambiata; canale WhatsApp e regime POS restano come prima.

## 33. Migration 095 — Persone e accessi: inviti, collegamenti per canale (ADR 016)

> **STATO: APPLICATA IN PRODUZIONE il 2026-12-04** (GO esplicito dell'owner alla richiesta di push: «095 in
> prod, poi push»; una `apply_migration` con il nome del file; pre-check e post-check superati, vedi in fondo al
> paragrafo). Testo precedente, per riferimento: scritta e provata solo su database locali (`npm run db:local`,
> stack e2e). Applicarla richiede un incarico e un GO espliciti, come ogni scrittura su `btxmjfjctrwlmonbnjpz`.
> Ordine: **095 → deploy dell'app**, senza finestra lunga fra i due. L'app di questo ramo **non funziona senza
> la 095** nelle parti nuove (Impostazioni → «Persone e accessi», collegamento del numero, canale: chiamano
> `team_*` e `channel_link_*`). L'app precedente continua a funzionare sulla 095 (i nomi `whatsapp_link_*`
> restano), **tranne** un eventuale codice che scrivesse `org_members` direttamente dal client: nel
> repository non ce n'è (solo `create_organization`, che è `security definer`).

**095 `team_access_channel_links`** — additiva nei dati, **restrittiva nei permessi**; rieseguibile.

- `whatsapp_links`: colonne `channel` (`whatsapp` | `telegram`, default `whatsapp`) e `revoked_reason`;
  le righe con identità `telegram:…` passano a `channel = 'telegram'`; l'indice «un collegamento aperto per
  utente» (088) è sostituito da `whatsapp_links_one_open_per_user_channel`.
- Tabelle nuove `whatsapp_link_attempts` e `org_invites` (nessun accesso diretto per `anon`/`authenticated`).
- Funzioni nuove: `channel_link_start / _status / _revoke` (`authenticated`), `channel_link_claim` e
  `whatsapp_close_links` (solo `service_role`), `team_overview`, `team_invite_create / _revoke / _preview /
  _accept`, `team_member_set_role / _remove / _revoke_link` (`authenticated`, con controllo «solo titolare,
  propria organizzazione, mai dal canale»). Le quattro `whatsapp_link_*` restano come wrapper.
- Trigger su `org_members`: `trg_org_members_single_org` (un utente, una organizzazione: `P0329`) e
  `trg_org_member_removed` (chiude collegamenti, proposte e risposte non consegnate di chi esce).
- **Permessi tolti**: policy `org_members_insert / _update / _delete` (009) e grant di `insert, update,
  delete` su `org_members` per `anon` e `authenticated`. Da qui in poi i membri si gestiscono solo dalle RPC.
- Nessun membro, ruolo o collegamento esistente viene modificato (a parte l'etichetta `channel`).

**Pre-check (read-only).**
```sql
-- 1) nessun oggetto della 095 già presente
select to_regclass('public.org_invites') is null as inviti_assenti,
       to_regclass('public.whatsapp_link_attempts') is null as tentativi_assenti;
select count(*) = 0 as canale_assente from information_schema.columns
 where table_schema = 'public' and table_name = 'whatsapp_links' and column_name in ('channel', 'revoked_reason');
-- 2) utenti con più di una appartenenza: il trigger nuovo non li tocca (vale sugli inserimenti),
--    ma vanno conosciuti prima: per loro l'organizzazione attiva è già ambigua. Atteso: 0 righe.
select user_id, count(*) from public.org_members group by user_id having count(*) > 1;
-- 3) collegamenti aperti per utente: al più uno (vincolo 088). Atteso: 0 righe.
select user_id, count(*) from public.whatsapp_links where status in ('pending', 'active') group by user_id having count(*) > 1;
-- 4) collegamenti che cambieranno etichetta di canale (in produzione Telegram operativo è spento). Atteso: 0.
select count(*) from public.whatsapp_links where phone_number_id = 'telegram' or wa_user_id like 'telegram:%';
-- 5) ogni organizzazione ha almeno un titolare. Atteso: 0 righe.
select o.id from public.organizations o
 where not exists (select 1 from public.org_members m where m.organization_id = o.id and m.role = 'owner');
-- 6) le policy che la 095 rimuove sono quelle attese (nomi della 009)
select policyname from pg_policies where schemaname = 'public' and tablename = 'org_members' order by 1;
```
Se il punto 3 o il punto 5 restituiscono righe, **fermarsi**: nel primo caso la creazione dell'indice
fallirebbe (una transazione per file: nulla resterebbe scritto), nel secondo l'organizzazione non avrebbe chi
la amministra con le RPC nuove.

**Post-check.**
```sql
select count(*) = 2 from information_schema.columns
 where table_schema = 'public' and table_name = 'whatsapp_links' and column_name in ('channel', 'revoked_reason'); -- true
select count(*) = 1 from pg_indexes where schemaname = 'public' and indexname = 'whatsapp_links_one_open_per_user_channel'; -- true
select count(*) = 0 from pg_indexes where schemaname = 'public' and indexname = 'whatsapp_links_one_open_per_user';        -- true
select has_table_privilege('authenticated', 'public.org_members', 'insert'),
       has_table_privilege('authenticated', 'public.org_members', 'update'),
       has_table_privilege('authenticated', 'public.org_members', 'delete');                 -- false, false, false
select has_table_privilege('authenticated', 'public.org_members', 'select');                 -- true
select has_table_privilege('authenticated', 'public.org_invites', 'select');                 -- false
select has_function_privilege('authenticated', 'public.team_invite_create(text, public.org_role, text)', 'execute'); -- true
select has_function_privilege('anon', 'public.team_invite_accept(text)', 'execute');         -- false
select has_function_privilege('authenticated', 'public.channel_link_claim(text, text, text, text, text, text)', 'execute'); -- false
select count(*) = 2 from pg_trigger where tgname in ('trg_org_members_single_org', 'trg_org_member_removed') and not tgisinternal; -- true
select count(*) from public.org_members;  -- uguale a prima
```
Poi, dal sito con l'account del titolare: Impostazioni → «Persone e accessi» mostra il titolare; creare un
invito verso un indirizzo proprio e annullarlo.

**Rollback.** Nessun `*_down.sql`. Prima di qualunque uso: ricreare le tre policy della 009 e il grant
`insert, update, delete` su `org_members`; `drop trigger` dei due trigger; `drop function` delle `team_*`,
`channel_link_*`, `whatsapp_close_links`, `fn_org_*`; ripristinare i corpi 088/089 delle `whatsapp_link_*`;
ricreare l'indice `whatsapp_links_one_open_per_user`; `drop table org_invites, whatsapp_link_attempts`. Le due
colonne possono restare. Dopo il primo invito accettato **non** si torna indietro togliendo tabelle: `org_invites`
e `audit_logs` sono la traccia di chi ha fatto entrare chi.

**Non fa parte della 095**: accendere il canale WhatsApp, variabili d'ambiente, regime POS. Restano passi a sé.

**Esito dell'applicazione (2026-12-04).**

- *Pre-check:* nessun oggetto della 095 presente (tabelle, colonne, 0 funzioni `team_*` / `channel_link_*`);
  ultima migrazione registrata la 094; 7 organizzazioni, 8 membri (tutti `owner`); 0 utenti con più di una
  appartenenza; 0 organizzazioni senza titolare; 0 righe in `whatsapp_links` (quindi nessuna etichetta di
  canale da cambiare); policy di `org_members` = le quattro della 009; `create_organization` è `security
  definer`; funzioni e colonne di 088/089 richiamate dalla migrazione presenti.
- *Post-check:* colonne `channel` e `revoked_reason`; indice `whatsapp_links_one_open_per_user_channel`
  presente e quello della 088 rimosso; `authenticated` su `org_members`: select sì, insert/update/delete no;
  unica policy rimasta `org_members_select`; `org_invites` e `whatsapp_link_attempts` con RLS attiva e nessun
  accesso per `authenticated`; `team_invite_create` e `channel_link_start` eseguibili da `authenticated`;
  `team_invite_accept` non da `anon`; `team_assert_owner`, `channel_link_claim` e `whatsapp_close_links` non
  da `authenticated`; trigger `trg_org_members_single_org` e `trg_org_member_removed` su `org_members`,
  `trg_whatsapp_forbid_settings` su `org_invites`.
- *Integrità:* l'impronta delle 20 funzioni della 095 (`md5(pg_get_functiondef)` aggregato), quella delle
  colonne di `org_invites`, `whatsapp_link_attempts`, `whatsapp_links` e quella dei loro vincoli coincidono
  con il database locale su cui girano suite SQL, integrazione ed e2e.
- *Dati:* 7 organizzazioni e 8 membri come prima, stessi ruoli; `org_invites` vuota; nessun'altra tabella
  toccata.
- *Non fatto:* nessuna variabile d'ambiente cambiata; canale WhatsApp e regime POS restano come prima. La
  prova dal sito («Persone e accessi» con l'account del titolare) resta da fare a mano dopo il deploy.

## 34. Telegram in produzione — trasferimento del bot attuale sul dominio pubblico (ADR 017)

> **Nessuna migration.** Bastano la 095 (già applicata) e l'app con `readTelegramChannel`. Il passaggio cambia
> solo variabili di Railway e il webhook del bot. Nessun valore segreto va scritto qui, nei log o nei commit.

**Prerequisiti.** App con ADR 017 distribuita e verde; il bot attuale (token in `.env.telegram` del banco,
mai stampato); dominio pubblico `https://pasticceriaos-production-caa23b3d.up.railway.app` (Railway, servizio
`pasticceriaos`, ambiente `production`). Variabili richieste dalla produzione — **solo i nomi**:

| Variabile | Da dove | Note |
|---|---|---|
| `TELEGRAM_CHANNEL` | `production` | il flag esplicito; qualunque altro valore = configurazione incompleta |
| `TELEGRAM_BOT_TOKEN` | `.env.telegram` del banco | copiato per sostituzione di shell, mai a video |
| `TELEGRAM_WEBHOOK_SECRET` | generato (`openssl rand -hex 32`) | 32–256 caratteri `A-Za-z0-9_-`; lo stesso va in `setWebhook` |
| `TELEGRAM_BOT_USERNAME` | `getMe` → `username` | nome pubblico, mostrato in Impostazioni con il link `t.me` |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase → Project Settings → API | **la imposta il titolare** |
| `SUPABASE_JWT_SECRET` | Supabase → Project Settings → JWT Keys → *Legacy JWT secret* | **la imposta il titolare**; HS256 |
| `OPENCODE_BASE_URL`, `OPENCODE_API_KEY` (facoltative) | `.env.telegram` del banco | vocali e foto; senza, il canale va a testo e lo dice |

Mai su Railway: `TELEGRAM_TEST_ENGINE`, `TELEGRAM_API_URL`, `TELEGRAM_PILOT_*` (con il flag di produzione
presente il pilota comunque non parte). `NEXT_PUBLIC_APP_URL` non serve (i messaggi indicano il percorso a parole).

**Sequenza (un solo ricevitore alla volta).**
1. Push del codice con il flag **assente**: Impostazioni → Telegram dice «non ancora attivo»; la route risponde 503.
2. Il titolare imposta le due chiavi Supabase. Effetti oltre Telegram della service role (assente fino a qui):
   il webhook POS passa da 503 «not configured» a verifica per configurazione (0 configurazioni POS in
   produzione al 2026-12-05 → 401, nessuna vendita registrata); il portale fornitori resta spento senza
   `SUPPLIER_TOKEN_SECRET`. Controllare i soli **nomi** (`railway variables --json` → chiavi).
3. Impostare `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET` (generato UNA volta), `TELEGRAM_BOT_USERNAME`,
   `OPENCODE_*` senza ridistribuire, e **per ultimo** `TELEGRAM_CHANNEL=production`: così nessuno vede mai
   «configurazione incompleta». Attendere il deploy verde; Impostazioni → Telegram mostra il bot.
4. Rollback pronto prima di toccare il bot: comando `deleteWebhook` e comando di riavvio del poller già scritti.
5. Fermare **solo** il processo che riceve gli aggiornamenti sul computer del titolare (`poll.mjs run`, per PID).
   Mai `bench.sh down` (azzera lo stack del banco), nessun comando che azzera database, volumi o credenziali.
6. `getWebhookInfo` → annotare `pending_update_count`. **Non** cancellarli: con il webhook arrivano in produzione
   e vengono da chat non collegate in produzione (0 collegamenti Telegram), quindi ricevono solo le istruzioni;
   vecchi pulsanti di conferma del banco rispondono al tap e non scrivono nulla (provato in
   `19-telegram-produzione.itest.ts`).
7. `setWebhook` con `url=<dominio>/api/webhooks/telegram`, `secret_token` riletto da Railway dentro una pipe
   (mai ricopiato a mano: i due valori non devono divergere), `allowed_updates=["message", "callback_query"]`,
   `max_connections` di default, **senza** `drop_pending_updates`.
8. Verifiche: `getWebhookInfo` (url giusto, `has_custom_certificate=false`, nessun `last_error_message` dopo il
   primo aggiornamento, `pending_update_count` che scende); `POST` senza segreto e con segreto sbagliato → 403;
   log di Railway senza `configurazione incompleta`. Mai forgiare una richiesta con il segreto vero contro la
   produzione.

**Collaudo del titolare (dal sito pubblico, non dal banco).** Accedere con il proprio account → Impostazioni →
Telegram → «Collega la mia chat Telegram» → aprire la chat privata con il bot indicato (link `t.me`) → scrivere
`COLLEGA xxxx xxxx` entro 10 minuti → «Collegamento riuscito» → chiedere una lettura dei propri dati («quanto
burro abbiamo?»). Le scritture reali restano soggette al riepilogo e al tap di conferma. I dipendenti fanno lo
stesso con il proprio account. Il collegamento passa dal service role e non prova il JWT del canale: lo prova
la lettura. «Per un problema tecnico…» in chat con `[whatsapp] elaborazione fallita` nei log di Railway =
`SUPABASE_JWT_SECRET` sbagliato o revocato (va il *Legacy JWT secret*, non revocato).

**Rollback.**
- **Dal rilascio dell'acquisizione (§34.4, deploy `0fc44153`), prima di ogni passo qui sotto c'è lo svuotamento
  di §34.6 (A.1–A.3).** Il codice nuovo ha già risposto 200 ai media acquisiti. Togliere `TELEGRAM_CHANNEL` (che
  ferma il recupero), riavviare il poller (che consumerebbe gli aggiornamenti trattenuti) o fare un rollback del
  deploy prima della fine dello svuotamento lascia quei media senza risposta.
- Fermare la produzione: `deleteWebhook` (senza `drop_pending_updates`) e/o togliere `TELEGRAM_CHANNEL` da Railway
  (la route risponde 503 e non elabora; Impostazioni torna a «non attivo»).
- Tornare al banco locale con lo stesso bot: solo dopo `deleteWebhook`, riavviare il poller come in
  `scripts/telegram/bench.sh` (`poll.mjs` rifiuta di partire se trova un webhook). Mai due ricevitori insieme.
- App: rollback del deploy su Railway al precedente (`4040dd9`), che risponde 503 a Telegram senza config.

**Collaudi locali da qui in poi.** Il bot attuale è della produzione: il banco locale usa un **altro bot**
(BotFather → `/newbot`, token in `.env.telegram`). La configurazione di produzione si prova in locale con
`19-telegram-produzione.itest.ts` (route vera, finto Telegram) e con la spec `89-telegram-produzione.spec.ts`,
che gira solo con l'app avviata in configurazione di produzione: nel file d'ambiente dello stack togliere
`TELEGRAM_TEST_ENGINE`, aggiungere `TELEGRAM_CHANNEL=production` e `TELEGRAM_BOT_USERNAME=<nome>Bot`, portare
`TELEGRAM_WEBHOOK_SECRET` ad almeno 32 caratteri, poi `local.sh app` e `local.sh test 89-telegram-produzione.spec.ts`.

### 34.1 Esito del passaggio (2026-12-05, eseguito)

| Passo | Esito |
|---|---|
| Codice su `main` | `a08f97f` (documenti), `70f6d33` (codice), `da828e4` (correzioni), sopra il redesign `4040dd9`, non toccato |
| Deploy | `9df42b4e` SUCCESS (codice `da828e4`). Deploy precedente per il rollback: `f28d8b61` (`4040dd9`) |
| Variabili (solo nomi) | `TELEGRAM_CHANNEL=production`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`, `TELEGRAM_BOT_USERNAME`, `OPENCODE_API_KEY`, `OPENCODE_BASE_URL`, `OPENCODE_TIMEOUT_MS` (90000), `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_JWT_SECRET` |
| Chiave service role | formato nuovo `sb_secret_…` (non è un JWT): accettata dal client admin, verificata in sola lettura. Il resto del runbook, `.env.example` e il README dicono «service_role» senza citare il formato: va bene lo stesso |
| Segreto JWT | legacy HS256: verifica la firma della chiave anon; un JWT firmato con esso è accettato, uno con firma sbagliata no |
| Webhook | URL del dominio pubblico, segreto riletto da Railway, `allowed_updates` message + callback_query, `max_connections` 40, registrato senza drop (in attesa: 0), nessun errore |
| Richieste non autenticate | senza segreto e con segreto sbagliato → 403 |
| Banco | fermato solo il poller (`poll.mjs run`, per PID). Nessun `bench.sh down` |
| Collegamento reale | 10:10 UTC: codice generato dal sito pubblico (POST `/settings` alle 10:10:23), consegnato da Telegram con 200 in 3 s (10:10:38); collegamento `active`, ruolo `owner`, etichetta mascherata. L'evento del codice resta `received`: `handleUnlinked` non lo chiude |
| Primo messaggio | 10:13 UTC, una foto: 200 dopo 51,5 s; evento `done`, lettura `parziale`, 5 messaggi consegnati (`reply_sent`); nessun errore nei log, `last_error` nullo; 0 proposte e 0 movimenti: nessuna operazione senza conferma (evento e lettura restano salvati). Il JWT del canale è provato: `loadCatalog` gira dentro `runAsMember` |

### 34.2 Tempi della prima foto (solo metadati)

Fonti: log HTTP di Railway (fine e durata della richiesta), `whatsapp_events` (`created_at`, `processed_at`, stato),
`whatsapp_ai_calls` (`created_at`, `latency_ms`, modalità, modello, token, esito). Nessun file aperto, nessun contenuto letto.

| Istante (UTC) | Fatto | Fonte |
|---|---|---|
| ≈ 10:12:59,17 | arrivo della richiesta | **dedotto**: fine 10:13:50,688 − durata 51 516 ms |
| 10:13:00,764 | evento salvato (acquisizione persistente e deduplica), +1,6 s | `whatsapp_events.created_at` |
| ≈ 10:13:05,75 | inizio della lettura AI, +6,6 s (in mezzo: collegamento, ruolo, catalogo, recupero, download) | **dedotto**: riga AI 10:13:46,274 − 40 528 ms |
| 10:13:46,274 | fine della lettura: immagine, mimo-v2.6-flash, 1422 / 1834 token, esito `parziale` | `whatsapp_ai_calls` |
| 10:13:48,810 | evento `done` con la risposta salvata (2,5 s dopo la lettura) | `whatsapp_events.processed_at` |
| 10:13:50,688 | fine della risposta HTTP, dopo 5 invii (≈ 1,9 s) | log HTTP di Railway |

La lettura AI è il 79% dei 51,5 s. L'ora del messaggio su Telegram non si salva: il tempo fra l'invio dal telefono e
l'arrivo della richiesta non si misura.

### 34.3 Esposizione del codice in produzione (`da828e4`)

Il webhook risponde solo dopo l'intera lettura. Nel caso peggiore (richieste a Telegram 7 s, download 30 s,
OpenCode 90 s) l'elaborazione supera i due minuti della finestra «in lavorazione». Il timeout del webhook di
Telegram non è documentato: se scade, Telegram riconsegna; la riconsegna riceve 503 per due minuti, poi il ramo
«fermo» rielabora **senza presa in carico** mentre il primo tentativo può essere ancora vivo, e `whatsapp_proposals`
non ha un vincolo di unicità. Due riepiloghi confermabili per lo stesso messaggio sono quindi possibili: due operazioni
richiederebbero due tap su due riepiloghi diversi, e alcune regole di dominio (stesso DDT, residuo dell'ordine) ne
fermano una parte, non tutte. Ricavato dal codice, non riprodotto contro la produzione.

### 34.4 Acquisizione persistente dei media — rilascio (distribuito il 2026-12-05, deploy `0fc44153`: esito in §34.5)

Disegno e limiti nell'addendum dell'ADR 017. In breve: vocali, foto e documenti di una chat collegata si salvano
(evento con id del file, didascalia, nome) e il webhook risponde 200 subito; la lettura parte dopo la risposta con
presa in carico atomica, cancello del destinatario prima del download, riscontro in chat; ciò che un riavvio
interrompe lo riprende il recupero dal database. Testo e pulsanti restano sincroni. Collaudo:
`__integration__/20-telegram-acquisizione.itest.ts` (19 casi; risposta HTTP in 7 ms con la lettura ferma).

Passaggio dal codice di prima (ADR 017, addendum, punto 5): un media che `da828e4` stava leggendo quando il suo
processo viene fermato resta `received`, con `processed_at` nullo e senza `transcript.acquired`. Telegram non ha
avuto il 200 e lo riconsegna al codice nuovo, che risponde 503 per due minuti dall'arrivo (come faceva il codice di
prima), poi lo adotta prima del 200 e lo legge una volta; da lì lo copre il recupero, entro le sue finestre contate
dall'arrivo originale (ripresa fino a 30 minuti, chiusura con l'avviso fino a 2 ore). Collaudo: i due casi
«rilascio: media lasciato a metà dal codice di prima» (con e senza la lettura già salvata).

Controlli di mutazione (2026-12-05, stack locale isolato): una garanzia tolta alla volta, il collaudo deve fallire.

| Garanzia tolta | Casi che falliscono |
|---|---|
| 200 prima della lettura (webhook che attende la lettura) | 6, fra cui «foto con lettura lenta» (la risposta non arriva) |
| recinto: chi ha perso la presa chiude e risponde lo stesso | 5, fra cui «presa scaduta: un solo tentativo risponde» |
| controllo della ripresa (proposte del tentativo interrotto) | 2: «proposta confermata dal sito», «proposta ancora aperta» |
| cancello del destinatario prima del download | 1: «revoca prima della lettura» (download e lettura AI partono) |
| durata della presa (un secondo tentativo prende l'evento tenuto) | 1: «riconsegna durante la lettura» |
| riscontro solo al primo tentativo | 4 |
| tetto di un solo nuovo invio, nei suoi due livelli (presa del nuovo invio e lista del recupero) | 1: «nuovo invio che non parte nemmeno lui». Togliendo un livello solo il collaudo passa: l'altro basta |
| testo e pulsanti: presa in carico nel ramo «fermo» (collaudi 19 e 11) | 1: «testo con proposta, processo interrotto prima di chiudere» (19). Prima di quel caso nessun collaudo se ne accorgeva. Ripetuto dopo la correzione locale qui sotto: 2, lo stesso caso e «anche la ripresa è recintata» |
| testo e pulsanti: controllo della ripresa nel ramo «fermo» (collaudi 19 e 11) | 1: lo stesso caso. Ripetuto dopo la correzione locale: 2, gli stessi due casi della riga sopra |
| testo e pulsanti: recinto del tentativo originale (evento preso in carico all'inserimento; correzione locale, non distribuita) | 4 in 19. Due cadono per ciò che controllano: i casi «il primo tentativo è VIVO», fermo prima e dopo la proposta. Gli altri due, «processo interrotto prima di chiudere» e «anche la ripresa è recintata», cadono perché simulano il tentativo morto proprio su `completeClaimed`, che la mutazione salta |
| testo e pulsanti: recinto della ripresa nel ramo «fermo» (correzione locale, non distribuita) | 1: «anche la ripresa è recintata» (19). Prima di quel caso nessun collaudo se ne accorgeva (il controllo, rifatto prima di scriverlo, passava 41 su 41) |
| rilascio: adozione dell'evento lasciato a metà dal codice di prima (accettato senza `transcript.acquired`) | 2: i due casi «rilascio» (il recupero non lo vede) |
| rilascio: due minuti di 503 prima dell'adozione (ripreso subito, anche se il processo di prima potrebbe leggerlo) | 1: «riconsegnato dopo il rilascio» |
| rilascio: l'adozione conserva la lettura già salvata | 1: «lettura già salvata dal codice di prima» (seconda lettura AI) |

Prova sull'app vera (`local.sh app`: copia pulita, `next build`, `next start`; stack locale isolato, finti Telegram
e OpenCode, 2026-12-05):
- configurazione del banco, stack da zero: e2e `86-telegram`, `87-home-mattina`, `88-persone-accessi` 25/25; foto e
  vocali (T5, H2, H3) passano dall'acquisizione e da `after()` dentro una richiesta vera;
- configurazione di produzione: all'avvio una riga `[telegram] recupero dei media acquisiti attivo`, nessuna nella
  build; e2e `89-telegram-produzione` 5/5; sonda con lettura AI tenuta 8 s: 200 in 111 ms, riscontro dopo 0,15 s,
  risposta dopo 8,3 s; la stessa foto riconsegnata durante la lettura → 200 in 42 ms, una sola lettura e un solo
  download; riconsegnata dopo la conclusione → 200 in 29 ms, nessun messaggio in più;
- riavvio, configurazione di produzione: foto con la lettura AI che non risponde (200 in 95 ms, riscontro), `kill -9`
  del server a metà lettura (evento `received` con la presa), presa retrodatata di 6 minuti, `next start` di nuovo
  e **nessun traffico**: il timer di avvio scrive `[telegram] recupero { resumed: 1, … }`, arriva una sola risposta,
  nessun secondo riscontro; evento `done` e consegnato, una sola proposta (la domanda sulla foto, `question`), 0
  movimenti.

**Rilascio (solo con il GO del titolare: il push su `main` distribuisce).**
1. Nessuna migration, nessuna variabile nuova, **nessun cambio del webhook** (stesso URL, segreto e `allowed_updates`).
2. Prima del push, nessun messaggio in lavorazione (query qui sotto, `in_lavorazione = 0`); se è diverso da 0,
   aspettare qualche minuto e ripetere. Il momento esposto però non è il push: è l'arresto del processo di prima,
   una build più tardi; per questo la query si ripete dopo il deploy (punto 4). Un evento elaborato dal codice di
   prima non ha `origin_event_id` sulle proposte: una sua ripresa con il codice nuovo non le riconoscerebbe.
3. Push con refspec esplicito e solo in avanti (mai `--force`; il ramo ha `origin/main` come upstream, quindi niente
   `git push` senza argomenti): `git push origin feat/telegram-production:refs/heads/main`. Prima,
   `git ls-remote origin refs/heads/main` deve dare ancora `da828e4`; se `main` è andato avanti (per esempio con il
   redesign), Git rifiuta il push: integrare `main` nel ramo, ripetere i collaudi del canale (`local.sh whatsapp`) e
   la build, poi ripetere da qui. Attendere il deploy SUCCESS.
4. Verifiche:
   - subito dopo il SUCCESS la query qui sotto. `media_del_codice_di_prima` conta i media che il processo di prima
     stava leggendo quando è stato fermato: alla riconsegna successiva ai due minuti dall'arrivo il codice nuovo li
     adotta (la colonna scende, `media_acquisiti` sale) e li legge una volta. I tempi delle riconsegne li decide
     Telegram (`tgswitch.py info`: `pending_update_count`). Se dopo quindici minuti la colonna non è 0 e
     `pending_update_count` è 0, quel media non verrà riconsegnato: chiedere a chi l'ha mandato di rimandarlo
     (l'evento e l'eventuale lettura restano salvati; nessuna operazione del gestionale è partita senza un tap);
   - nei log di avvio `[telegram] recupero dei media acquisiti attivo`, una volta per processo;
   - al primo media: nel log HTTP 200 in circa due secondi (prima 51,5 s); in chat «Ho ricevuto la foto e la sto
     leggendo…», poi il riepilogo;
   - query qui sotto: l'evento è `done` e `risposta_non_partita = 0`;
   - `getWebhookInfo` (`tgswitch.py info`): pending 0 e nessun `last_error_date` dopo il deploy. Se
     `media_del_codice_di_prima` era maggiore di 0 sono attesi, per qualche minuto, un `last_error_date` recente (la
     richiesta interrotta dall'arresto e i 503 dei due minuti) e `pending_update_count` maggiore di 0; in quei minuti
     Telegram può trattenere anche gli aggiornamenti successivi, di qualsiasi chat. L'allarme è un `last_error_date`
     che continua ad avanzare o un `pending_update_count` che non torna a 0;
   - nei log nessun `[telegram] lettura dopo la risposta non conclusa` ripetuto e nessun `[telegram] recupero` con
     `failed` maggiore di 0.
5. Rollback: **non un semplice redeploy**, ma la procedura di §34.6. Prima si svuota il lavoro acquisito con il
   webhook tolto e il codice nuovo ancora acceso. Poi redeploy di `9df42b4e` (codice `da828e4`) e di nuovo il
   webhook. Se lo svuotamento non riesce si usa lo strumento di ripiego `scripts/telegram/rollback-reinject.mjs`. Il
   motivo: il codice di prima non ha il recupero, e Telegram non riconsegna un aggiornamento che ha già avuto 200.

```sql
-- Messaggi Telegram di chat collegate negli ultimi 120 minuti: solo conteggi, nessun contenuto.
-- (Gli eventi dei codici di collegamento hanno link_id nullo e restano «received» per disegno.)
select count(*) filter (where status = 'received')                as in_lavorazione,
       count(*) filter (where status = 'done' and not reply_sent) as risposta_non_partita,
       count(*) filter (where transcript ? 'acquired')            as media_acquisiti,
       count(*) filter (where status = 'received' and kind in ('audio', 'image', 'document')
                          and not coalesce(transcript ? 'acquired', false)) as media_del_codice_di_prima
from whatsapp_events
where wamid like 'telegram:%' and link_id is not null and created_at > now() - interval '120 minutes';
```

Query provata il 2026-12-05 in sola lettura sulla produzione (codice `da828e4`; con la colonna
`media_del_codice_di_prima` alle 11:49 UTC): tutte le colonne a 0, sia negli ultimi 120 minuti sia senza limite di
tempo; in tutto un solo evento Telegram di chat collegate (la foto delle 10:13, chiusa).

Alternativa con migration (decisione del titolare, non necessaria oggi): colonne dedicate per la presa e i tentativi
al posto di `processed_at` e del jsonb, e un indice unico parziale sulle proposte aperte per (`link_id`,
`payload->>'origin_event_id'`), così che le stesse garanzie le faccia rispettare anche il database.

### 34.5 Rilascio dell'acquisizione (2026-12-05, eseguito su richiesta del titolare)

| Momento (UTC) | Esito |
|---|---|
| prima del push | `main` remoto `da828e4`; query: 0 in lavorazione, 0 risposte non partite, 0 media acquisiti, 0 media del codice di prima (un evento in tutto); `getWebhookInfo`: pending 0, nessun `last_error_date`, `max_connections` 40 |
| 12:06:40 | `git push origin feat/telegram-production:refs/heads/main`: `da828e4..ce72e58`, in avanti |
| 12:06:41 → 12:08:17 | deploy `0fc44153` da BUILDING a SUCCESS; `9df42b4e` (codice `da828e4`) in rimozione: resta il punto di rollback (§34.4, punto 5) |
| subito dopo | query: tutte le colonne a 0, quindi nessun media in lettura al momento del passaggio; `getWebhookInfo`: pending 0, nessun `last_error_date`, stesso URL e stessi `allowed_updates`; log di avvio: una riga `[telegram] recupero dei media acquisiti attivo`, `Ready in 1097ms`, nessun errore; `GET /login` 200 |

Nessuna migration, nessuna variabile cambiata, webhook non toccato.

Primo media vero dopo il rilascio: una foto del titolare alle 12:10 UTC, servita dal deploy `0fc44153`, costruito
dal commit `ce72e58` (il codice è quello di `965a70c`; i commit successivi sono solo documenti). Solo metadati,
nessun contenuto aperto. Tre misure distinte:

1. **Acquisizione e risposta HTTP**: 200 in **960 ms** (`totalDuration` del log HTTP di Railway, che registra la
   fine della richiesta alle 12:10:36,105); evento salvato alle 12:10:35,985 con `transcript.acquired`. L'inizio
   della richiesta (≈12:10:35,15) è dedotto: fine − 960 ms.
2. **Lettura AI**: 52.900 ms (`whatsapp_ai_calls.latency_ms`: `mimo-v2.6-flash`, immagine, 1422/2323 token, esito
   `parziale`), conclusa alle 12:11:35,011; inizio dedotto ≈12:10:42,11. I ≈6 s fra la risposta HTTP e l'inizio
   della lettura (presa in carico, riscontro, `getFile`, download) non sono misurati passo per passo.
3. **Risposta finale all'utente**: proposta creata alle 12:11:36,311 (scelta `documents.archive_source`, aperta,
   con `origin_event_id`); evento `done` alle 12:11:36,815 con `reply_sent = true`, cioè Telegram ha accettato
   l'invio (non che il messaggio sia stato letto): ≈61,7 s dall'inizio della richiesta.

Il **riscontro** («Ho ricevuto la foto e la sto leggendo…») non lascia traccia né nel database né nei log, e il log
HTTP registra solo la richiesta in ingresso: queste fonti non ne provano l'invio (lo vede solo chi guarda la chat).
Non è un confronto controllato con la foto delle 10:13 (altra foto, altra lettura: 40,5 s contro 52,9 s). Ciò che
si può dire è strutturale: prima il 200 includeva la lettura (51,5 s, di cui 40,5 s di AI), ora no.

Dopo: `getWebhookInfo` alle 12:12:27 con pending 0 e nessun errore; query: 0 in lavorazione, 0 risposte non partite,
1 media acquisito, 0 del codice di prima; nei log nessun errore e nessun intervento del recupero (non è servito).
Acquisizione, lettura e proposta sono salvate nel database; nessuna operazione del gestionale (movimento di
magazzino, archiviazione, prezzo) è partita: la proposta attende il tap.

**Proposte senza evento d'origine** (create dal codice di prima, ADR 017, limite della transizione). Controllo alle
12:24:50 UTC, in sola lettura, su tutta `whatsapp_proposals` (entrambi i canali, tutti gli stati): **0**. In tutto
una sola proposta, quella delle 12:11, con l'evento d'origine. Se in un altro ambiente ce ne fossero: nessuna
cancellazione automatica. Restano confermabili o annullabili dalla chat e dal sito e scadono a `expires_at`; il solo
punto scoperto è la ripresa del loro evento, possibile solo finché l'evento è `received` (colonna `in_lavorazione`
della query di controllo). In quel caso la ripresa non le ritirerebbe: la persona la annulla dal sito, oppure la si
lascia scadere.

```sql
-- Proposte aperte o in conferma senza evento d'origine, per canale: solo conteggi.
select coalesce(l.channel, '(senza collegamento)') as canale, p.status, count(*) as proposte
from whatsapp_proposals p left join whatsapp_links l on l.id = p.link_id
where p.status in ('open', 'applying') and not coalesce(p.payload ? 'origin_event_id', false)
group by 1, 2;
```

### 34.6 Ritorno al codice di prima con media acquisiti e non conclusi (piano provato in locale il 2026-12-05; mai eseguito in produzione)

**Perché un redeploy non basta.** Il codice nuovo risponde 200 a Telegram appena un vocale, una foto o un
documento è salvato, e lo legge dopo. Telegram non riconsegna un aggiornamento che ha già avuto 200. Il codice di
prima (`da828e4`, deploy `9df42b4e`) non ha il recupero: riprende un evento solo se Telegram gli riconsegna lo stesso
`update_id`. Al ritorno, quindi, un media acquisito e non concluso resterebbe `received` per sempre, dopo che la
persona ha già visto «ti rispondo qui tra poco». Vale lo stesso per una risposta salvata e non partita (`done`,
`reply_sent` falso): il codice nuovo la rimanda una volta, il codice di prima no. Provato (fase 2 della prova qui
sotto): il codice di prima resta acceso 130 s e poi riceve una richiesta estranea; le righe restano invariate, senza
letture e senza download.

Il piano conserva e completa quel lavoro senza contare su Telegram. Si fa con il GO del titolare, come il rilascio.
Il ripiego (B) non scrive direttamente sul database, ma fa elaborare al codice di prima messaggi veri.

**Spegnere il canale non salva quei media.** Lo spegnimento del canale (ADR 017, «Rollback», `tgrollback.sh`)
toglie `TELEGRAM_CHANNEL`, e con quella variabile si ferma anche il recupero (`telegram-recovery.ts` parte solo con
Telegram in produzione). I media acquisiti resterebbero senza risposta allo stesso modo. Per questo i punti A.1–A.3
precedono anche lo spegnimento. In questa sezione `TELEGRAM_CHANNEL` resta com'è.

**Query di svuotamento.** Conta i media acquisiti di chat collegate nelle ultime 24 ore, senza contenuti. Le
colonne seguono le finestre del recupero (`listAcquiredWork`):

```sql
select count(*) filter (where status = 'received' and created_at > now() - interval '2 hours')          as in_lavorazione,
       count(*) filter (where status = 'received' and created_at > now() - interval '2 hours'
                          and processed_at > now() - interval '5 minutes')                            as di_cui_presi,
       count(*) filter (where status = 'done' and not reply_sent and reply is not null
                          and transcript->'acquired'->'resends' is null
                          and created_at > now() - interval '2 hours')                                as da_rimandare,
       count(*) filter (where status = 'done' and not reply_sent and reply is not null
                          and transcript->'acquired'->'resends' is not null)                         as rimando_gia_usato,
       count(*) filter (where created_at <= now() - interval '2 hours'
                          and (status = 'received'
                               or (status = 'done' and not reply_sent and reply is not null
                                   and transcript->'acquired'->'resends' is null)))                  as fuori_finestra,
       count(*) filter (where status = 'failed' and not reply_sent and reply is not null)            as avviso_non_partito
from whatsapp_events
where wamid like 'telegram:%' and link_id is not null and transcript ? 'acquired'
  and created_at > now() - interval '24 hours';
```

Finché il codice nuovo gira, `in_lavorazione` e `da_rimandare` cambiano da sole:
- un evento con meno di 30 minuti dall'arrivo viene ripreso;
- un evento fra 30 minuti e 2 ore viene chiuso con l'avviso;
- una risposta non partita viene rimandata una volta dopo 90 s.

`di_cui_presi` è la parte di `in_lavorazione` che un tentativo tiene in questo momento. Tre colonne sono terminali
anche con il codice nuovo:
- `rimando_gia_usato`;
- `fuori_finestra`;
- `avviso_non_partito`: un media chiuso con un avviso che non è partito (ADR 017, limiti). Nessuno dei due codici lo
  rimanda.

Lo strumento (B.3, sola lettura) le elenca, e chi ha mandato quei media va avvisato. In un ritorno causato da un
guasto `avviso_non_partito` può essere la colonna più grande: va letta, non solo `in_lavorazione`.

**A. Svuotamento (strada normale): il codice nuovo finisce il suo lavoro, poi si torna indietro.**
1. Prima di tutto: query di svuotamento e `tgswitch.py info`. Annotare `pending_update_count`. Nessun poller del
   banco deve girare con il bot di produzione (`poll.mjs`, PID in `~/.bakeryos-telegram/poller.pid` sul computer
   del titolare; `tgrollback.sh` ne avvia uno). Con il webhook tolto consumerebbe gli aggiornamenti trattenuti.
2. `tgswitch.py deletewebhook` (`drop_pending_updates: false`). Telegram smette di consegnare e trattiene ciò che
   arriva, tap compresi. Secondo la sua documentazione lo trattiene fino a 24 ore; qui non è stato provato. Il
   deploy nuovo resta acceso: il suo recupero gira ogni minuto anche senza traffico (`instrumentation.ts`). Finché il
   webhook non torna, la chat non risponde.
3. Ripetere la query ogni minuto finché `in_lavorazione = 0` e `da_rimandare = 0`. Tempi attesi:
   - una lettura in corso finisce nel tempo che le serve, al più circa 2 minuti con i timeout di oggi;
   - un evento tenuto da un processo che non c'è più torna libero quando scade la presa (5 minuti). Il recupero lo
     riprende entro il minuto successivo;
   - una risposta non partita viene rimandata dopo 90 s.

   Il recupero prende al più cinque eventi per tipo a ogni passaggio e li elabora uno dopo l'altro: con molti media
   fermi serve più tempo. Limite pratico: 10 minuti. Se a quel punto i conteggi non scendono più, si passa al
   ripiego (B).
4. Redeploy di `9df42b4e` (codice `da828e4`) su Railway. Attendere SUCCESS e che `0fc44153` risulti rimosso
   (`list-deployments`). Nel frattempo non può nascere nessun media acquisito, perché il webhook è tolto.
5. `tgswitch.py setwebhook` (stesso URL, segreto e `allowed_updates`; `drop_pending_updates: false`): Telegram
   consegna al codice di prima ciò che ha trattenuto. Verifiche:
   - `tgswitch.py info`: `pending_update_count` torna a 0 e nessun `last_error_date` continua ad avanzare;
   - query di svuotamento invariata.

   I pulsanti dei riepiloghi del codice nuovo restano validi: stesse tabelle e stesso formato
   (`p:<proposta>:<revisione>:<verbo>`, invariato fra i due codici). Provato in locale (fase 3c qui sotto): con il
   codice di prima, un tap su una proposta del codice nuovo dà 1 movimento e il secondo 0. Un tap trattenuto arriva
   tardi, e la risposta a Telegram per quel pulsante può non riuscire. Dal codice, non provato con Telegram: il
   client restituisce null senza errore e il tap si elabora lo stesso.

**B. Ripiego: svuotamento impossibile o non concluso.** Si usa in tre casi:
- il codice nuovo non parte o non elabora;
- il ritorno è causato proprio dal lavoro dopo la risposta o dal recupero, e lasciarli girare peggiorerebbe le
  cose;
- il limite di A.3 è superato.

Passi:
1. `tgswitch.py deletewebhook`, se il webhook non è già tolto. Nessun poller del banco con il bot di produzione
   (A.1).
2. Redeploy di `9df42b4e`. Attendere SUCCESS e `0fc44153` rimosso. È il prerequisito dello strumento: **nessun
   processo del codice nuovo deve restare vivo**, altrimenti il suo recupero e il codice di prima elaborerebbero gli
   stessi eventi.
3. Elenco, senza invii:
   ```bash
   railway run node scripts/telegram/rollback-reinject.mjs
   ```
   Per ogni evento: inizio dell'id, tipo, età, stato, azione. Nessun contenuto.
4. `tgswitch.py setwebhook`, poi attendere `pending_update_count = 0` (`tgswitch.py info`). Il motivo: un
   aggiornamento trattenuto può essere la riconsegna di un evento dell'elenco (il codice nuovo interrotto fra il
   salvataggio e il 200). Il codice di prima non prende in carico gli eventi, quindi due elaborazioni insieme
   farebbero due proposte.
5. Invio, con l'URL del campo `url` di `tgswitch.py info`:
   ```bash
   railway run node scripts/telegram/rollback-reinject.mjs --apply --url <url del webhook>
   ```
   Aggiungere `--resend` se l'elenco ha risposte da rimandare. Senza `--url` lo strumento usa `NEXT_PUBLIC_APP_URL`
   + `/api/webhooks/telegram`; l'indirizzo deve essere https. Lo strumento ricostruisce dal database l'aggiornamento
   di ogni evento, con lo stesso `update_id` e la stessa chat, e lo manda al webhook del codice di prima:
   - un invio alla volta, rileggendo la riga prima di ciascuno;
   - nessun nuovo tentativo; si ferma al primo errore o alla prima risposta diversa da 200;
   - un 200 vale solo se la riga è cambiata: non più `received`, oppure, per una risposta rimandata, `reply_sent`.
     Il codice di prima risponde 200 anche quando non elabora, e un indirizzo sbagliato può rispondere 200 a tutto:
     con la riga invariata lo strumento si ferma.

   Il codice di prima legge il media, o riusa la lettura già salvata, prepara risposta e proposta e risponde in chat.
   Una risposta salvata viene rimandata identica. Un evento di ore prima riceve la risposta in ritardo: è una
   proposta, non un'operazione, e `--hours` restringe la finestra (24 ore di default).
6. Righe saltate e arresti dello strumento. Per le proposte nate dall'evento (`payload.origin_event_id`) lo
   strumento segue la regola della ripresa del codice nuovo (`settleRetake`): con sole proposte chiuse (ritirate,
   annullate, scadute, fallite) l'evento si rielabora.

   | Azione nell'elenco | Che cosa fare |
   |---|---|
   | «collegamento non più attivo» | Il codice di prima non lo elaborerebbe, perché la persona non è più collegata con quel collegamento. Nessun invio. Se la persona si è ricollegata, chiederle di rimandare il file |
   | «operazione già partita» | Una proposta dell'evento è in conferma o confermata. Nessun invio: rielaborarlo farebbe una seconda proposta della stessa operazione. Avvisare la persona; l'esito è sul sito |
   | «ha già N proposta/e aperta/e: gestire dal sito» | Il tentativo interrotto aveva già creato la proposta, che è in «Da confermare»; la persona non ha avuto il riepilogo in chat. La si conferma o la si annulla dal sito e si avvisa la persona. Rimandare l'evento al codice di prima creerebbe una seconda proposta |
   | «ATTENDERE: meno di 2 minuti» | Rilanciare dopo: il codice di prima risponderebbe «occupato» |
   | «nuovo invio automatico già usato» | La risposta è salvata ma non è partita due volte. Avvisare la persona; l'eventuale proposta si conferma dal sito |
   | «avviso di chiusura non partito» | Nessun invio possibile: il codice di prima non rimanda gli avvisi. Avvisare la persona |
   | «non ricostruibile» o «tipo ricostruito ≠ …» | Nessun invio. Chiedere alla persona di rimandare il file |
   | arresto: «HTTP 200 ma la riga non è cambiata» | Controllare l'indirizzo (`--url`) e la riga indicata (collegamento, appartenenza) prima di rilanciare: al rilancio quella riga si rimanda per prima. Se il codice di prima continua a non elaborarla, la si esclude con `--skip <inizio dell'id>` (più id separati da virgole) e si avvisa la persona |
7. Verifica: un nuovo elenco (restano solo le righe saltate) e la query di svuotamento.

**Conseguenze prima di un nuovo rilascio del codice nuovo**
- **Proposte senza evento d'origine.** Ogni proposta del codice di prima nasce senza `origin_event_id`, quella del
  ripiego come quelle dei messaggi nuovi: il conteggio di §34.5 sale (nella prova, una per ogni evento rielaborato:
  2 nella prima esecuzione, 5 nella seconda). Si gestiscono come in §34.5, senza cancellazioni automatiche. Ripetere
  quel conteggio prima del nuovo rilascio, per sapere quante sono. Quelle nate da un vocale non hanno nemmeno
  `source_event_id`: un vocale passa dal percorso del testo, in entrambi i codici.
- **Eventi ancora `received` con `transcript.acquired`** (righe saltate o fuori finestra). Il codice nuovo, al
  rilascio:
  - li riprende se hanno meno di 30 minuti dall'arrivo;
  - li chiude con l'avviso fra 30 minuti e 2 ore;
  - li ignora oltre le 2 ore.

  Se riprende un evento saltato per la sua proposta, quella proposta, se è ancora aperta, smette di valere e ne
  nasce una nuova (prova, fase 4: R5). Prima del nuovo rilascio vale comunque il punto 2 di §34.4:
  `in_lavorazione = 0`.

**Prova (2026-12-05).** Stack locale isolato `bakeryos-tgprod`, finti Telegram e OpenCode. Entrambi i codici
(`965a70c` e `da828e4`) costruiti con `next build`, avviati con `next start` e in configurazione di produzione.
Le sonde (`probe-rollback.mjs` per la prima esecuzione, `probe-rollback2.mjs` per la seconda) e le loro uscite
sono conservate fuori dal repository, con gli altri strumenti di verifica della sessione.

Due esecuzioni complete. Qui sotto la seconda, più ampia, fatta dopo una revisione e con lo strumento corretto.
Rispetto alla prima aggiunge:
- un vocale e un PDF;
- un evento la cui sola proposta d'origine è già ritirata;
- un collegamento chiuso;
- un indirizzo sbagliato;
- un tap.

Sui casi in comune la prima ha dato gli stessi esiti (3 invii, tutti 200; svuotamento in 183 s).

La sonda usa una variante della query di svuotamento: stesse condizioni, ma tutte le colonne sulle ultime 2 ore.
La query scritta qui sopra, con `avviso_non_partito`, è stata eseguita così com'è sullo stack locale dopo la prova:
nessun errore.

| Fase | Che cosa | Esito |
|---|---|---|
| 1. codice nuovo | Sette media. R1, R2, R5, R10 (foto) e R8 (vocale): lettura AI ferma. R9 (PDF): download fermo. R3 (foto): la risposta finale non parte | Sette 200 in 12–101 ms. Tutti `received` e presi in carico, tranne R3: `done` con `reply_sent` falso e una proposta con origine. `kill -9` del server durante letture e download: porta libera, nessun processo rimasto |
| stati semi-sintetici | Scritti a mano per avere quei casi in un istante preciso. R2: lettura salvata, scritta come la scrive il codice nuovo. R5: proposta aperta con `origin_event_id` di R5 (copia di quella di R3), come un tentativo morto dopo aver creato la proposta. R10: la stessa copia, ma già `superseded`. R11: copia di R1 su un collegamento revocato | — |
| 2. codice di prima, nessuna riconsegna | 130 s acceso senza traffico, poi una richiesta estranea | La richiesta estranea ha 200 e la sua risposta. Tutte le righe invariate: 0 letture AI, 0 download |
| 3a. strumento verso un indirizzo sbagliato | Un finto webhook che risponde 200 a tutto senza elaborare | Un solo invio (R1), poi l'arresto: «HTTP 200 ma la riga non è cambiata». R1 resta `received` |
| 3b. ripiego, strumento sul codice di prima | Elenco, poi `--apply --resend` | Elenco: R1, R2, R8, R9 e R10 «rielaborare»; R3 «rimandare la risposta salvata»; R5 «ha già 1 proposta aperta»; R11 «collegamento non più attivo»; più 11 righe «nuovo invio già usato» rimaste da collaudi precedenti. Invio: 6 richieste, tutte 200; ogni riga `done` e consegnata. 3 letture AI (R1, il vocale R8, R10) e 4 download (R1, R8, R10 e il PDF R9, letto dal parser). R2 riusa la lettura salvata: nessuna lettura AI, nessun download. R3: risposta salvata rimandata identica, nessuna proposta nuova. R10: la proposta ritirata resta tale e ne nasce una nuova. Il codice di prima riscrive la lettura, quindi R1, R8, R9 e R10 perdono `transcript.acquired`. Elenco dopo: solo R5, R11 e le 11 terminali. Proposte aperte senza origine: da 2 (rimaste dalla prima esecuzione) a 7, una per R1, R2, R8, R9 e R10; quella del vocale R8 non ha nemmeno `source_event_id`. Le 2 della prima esecuzione scadono (30 minuti) durante la fase 4: alla fine sono 5 |
| 3c. tap con il codice di prima | Il pulsante «Conferma» di R3, dal riepilogo rimandato: una proposta creata dal codice nuovo, con `origin_event_id` | 200, 1 movimento, proposta `applied`, risposta «Zucchero: conteggio salvato…». Secondo tap: 0 movimenti |
| 4. svuotamento, codice nuovo con il «webhook tolto» | R6 (lettura AI di 8 s), R7 (la risposta finale non parte) e R5, ancora tenuto dal processo ucciso in fase 1. Da qui nessun aggiornamento arriva al server; uno resta trattenuto | R6 e R7: 200 in 31 e 9 ms. R6 `done` e consegnato 8 s dopo. R7 rimandato dal recupero 119 s dopo il primo invio fallito. R5 ripreso dal recupero alla scadenza della presa (5 minuti): la sua proposta d'origine passa a `superseded`, se ne apre una nuova con origine, la risposta parte. 3 letture AI (R6, R7, R5). Svuotamento concluso in 183 s: `in_lavorazione`, `da_rimandare` e `avviso_non_partito` a 0; 10 `rimando_gia_usato`, tutti rimasti da collaudi precedenti (terminali; la sonda conta solo le ultime 2 ore, l'elenco dello strumento su 24 ore ne mostrava 11). Poi `kill -9`, codice di prima, aggiornamento trattenuto (un testo): 200 in 106 ms e risposta |

Prima di queste due c'è stata un'esecuzione in cui la sonda lanciava lo strumento in modo bloccante, dallo stesso
processo dei finti servizi. Il codice di prima ha avuto un timeout verso il finto Telegram, il suo webhook ha
risposto 503 e lo strumento si è fermato come previsto. Era un difetto della sonda, corretto nelle esecuzioni
successive.

Limiti della prova:
- È locale, con finti Telegram e OpenCode. La produzione non è stata toccata e il ritorno non è mai stato eseguito.
- R2, R5, R10 e R11 sono semi-sintetici. Il PDF è un DDT sintetico con testo, letto dal parser senza AI.
- Conferma dal sito di una proposta del codice nuovo con il codice di prima: non provata. È provato il tap in
  chat; dal codice, sito e chat usano la stessa conferma (`settle.ts`).
- Il «webhook tolto» è simulato: la sonda non consegna, poi consegna al codice di prima l'aggiornamento trattenuto.
  Che Telegram trattenga davvero gli aggiornamenti dopo `deleteWebhook` senza `drop_pending_updates`, e li
  consegni al `setWebhook` successivo, viene dalla sua documentazione.
- Il redeploy di Railway (i due deploy convivono per qualche istante) non è riprodotto: in locale i processi si
  fermano con `kill -9` e si verifica che la porta sia libera.
- Lo strumento ha girato solo contro il codice di prima in locale, mai contro la produzione.

## 35. Rilascio integrato Telegram (ADR 017, `dec9159`) + prestazioni (`perf/fluidita`, migration 096 e 097)

> **STATO: RILASCIATO il 2026-12-05, ≈17:15 UTC.** GitHub `main` e live = `92047a5`, deploy Railway `6a1946a4`;
> migration 096 e 097 applicate in produzione prima del push. L'esito era rimasto nella nota locale di consegna per
> non fare un deploy di sola documentazione; è registrato qui con il rilascio successivo (§36). Gate in §35.4.

Contenuto: gli 8 commit Telegram sopra `ce72e58` (recinto del tentativo originale di testo e pulsanti, testi
«nessuna operazione», piano di ritorno §34.6 e strumento) e il ramo prestazioni (B2–B8 di
`PERFORMANCE_REVIEW.md`, migration 096 e 097). Nessuna variabile nuova, nessun cambio del webhook, nessuna
modifica di regione o piano. Base: `origin/main` = `ce72e58`, distribuito come deploy `0fc44153`.

### 35.1 Migration 096 e 097 — compatibilità, pre-check, backup

- **096 `archive_stale_draft_receipts`**: una funzione nuova, SECURITY INVOKER, `authenticated` sì e `anon` no.
  L'applicazione non scrive dati; la funzione scrive (annulla gusci di ricevimento) **solo quando l'app la chiama**.
  **Mai chiamarla in produzione come prova.**
- **097 `reporting_overview`**: due funzioni nuove, STABLE, SECURITY INVOKER, sola lettura; `authenticated` sì e
  `anon` no. Nessuna tabella, nessun dato.
- **Compatibilità con il codice live (`ce72e58`)**: quel codice non le chiama; nessun oggetto esistente cambia.
  Il codice nuovo funziona anche senza (PGRST202/404 → percorso di riserva, verificato dalla sessione prestazioni),
  quindi l'ordine non è critico: si applicano **prima** del push per evitare il percorso di riserva.
- **Pre-check (sola lettura)**: nessuna delle tre funzioni presente; colonne `purchase_receipts`
  (`last_line_id`, `source_document_id`, `status`, `created_at`, `updated_at`, `organization_id`) e
  `purchase_receipt_lines.receipt_id`; viste `v_inventory_stock_full`, `v_open_orders`, `v_low_stock_alerts` con
  le colonne usate; `current_organization_id()` presente.
- **Backup**: come per la 095 (§33), migration di sole funzioni nuove, senza modifiche a tabelle o dati. Il
  ritorno è `096_…_down.sql` / `097_…_down.sql` (tolgono solo le funzioni, nessun dato perso) e non richiede PITR.
  Si annota comunque il timestamp UTC subito prima della prima `apply_migration`. Lo stato del PITR non è
  leggibile dagli strumenti usati per il rilascio: se fosse richiesto un ripristino di dati, va confermato dal
  titolare nella console Supabase.
- **Post-check**: `prosecdef = false` per le tre funzioni; `has_function_privilege` vero per `authenticated` e
  `service_role`, falso per `anon`; riga in `supabase_migrations` con il nome del file.

### 35.2 Sequenza

1. Gate sul risultato integrato (§35.4) e `git status` pulito.
2. Prima del push, sola lettura: `git ls-remote origin refs/heads/main` = `ce72e58`; query di §34.4
   (`in_lavorazione = 0`, `risposta_non_partita = 0`); proposte aperte senza `origin_event_id`; `getWebhookInfo`
   pending 0.
3. Timestamp UTC, poi `apply_migration` 096 e 097 (nome del file), post-check di §35.1.
4. Push con refspec esplicito e solo in avanti: `git push origin <ramo d'integrazione>:refs/heads/main`.
5. Deploy Railway fino a SUCCESS; commit del deploy = commit atteso.
6. Verifiche live: riga `ADR 010 … presente` nel log di build, riga `[telegram] recupero dei media acquisiti
   attivo` all'avvio, nessun errore nuovo nei log, `/login` 200, route protette con redirect, webhook Telegram con
   segreto sbagliato 403 e senza corpo valido nessuna elaborazione, query di §34.4 di nuovo, `getWebhookInfo`
   pending 0 senza errori recenti.

### 35.3 Rollback

- **App**: ridistribuire il deploy `0fc44153` (codice `ce72e58`). Diversamente da §34.6 (ritorno a `da828e4`, che
  non ha il recupero), `ce72e58` ha già l'acquisizione e il recupero con lo stesso formato degli eventi:
  `claimEvent` e `transcript.acquired` sono invariati fra i due codici (verificato sul diff, non con una prova
  eseguita). Un testo che il codice nuovo ha inserito già preso in carico (`processed_at`) e non concluso è ripreso
  da `ce72e58` alla riconsegna dopo due minuti, come ripresa (`retake`, con il controllo delle proposte del tentativo
  interrotto). Un media acquisito e non concluso lo riprende il recupero di `ce72e58`. Basta quindi un redeploy;
  la query di §34.4 si ripete dopo il ritorno. Se si dovesse tornare più indietro (a `da828e4`), vale §34.6.
- **Migration**: di norma restano (il codice `ce72e58` le ignora). Solo se necessario: `097_…_down.sql`, poi
  `096_…_down.sql`.

### 35.4 Gate sul risultato integrato ed esito

Ramo d'integrazione `release/telegram-perf` da `origin/main` = `ce72e58`: fast-forward di `feat/telegram-production`
(`dec9159`), poi merge di `perf/fluidita` in due passi (`9d0cf6d` → `96598c3`, `2a310a8` → `25a10d0`), nessun
conflitto (nessun file in comune fra i due rami). Gate sul codice di `25a10d0` (dopo, solo questo runbook), Node
22, stack locale dedicato `bakeryos-release` (porte 58321/58322, app :3400), dati sintetici:

| Gate | Comando | Esito |
|---|---|---|
| typecheck | `npx tsc --noEmit -p .` | pulito |
| unit | `npx vitest run` | 122 file, 1421/1421 |
| lint | `npm run lint` | 0 errori, 40 avvisi (gli stessi di `ce72e58`) |
| build di produzione | `local.sh app` (copia pulita, `next build`) | riuscita; `✓ ADR 010: correzione del ping React presente in 10 file` |
| catena SQL | `scripts/db/local.sh all` (container e porta propri) su `96598c3`; nessun SQL cambiato fino a `25a10d0` | 48 suite verdi, riconciliazione ok |
| e2e completa | `local.sh all` | 182 superati, 4 saltati, 0 falliti. Saltati: A8 e E35 (seed), TP1 e TP2 (solo in configurazione di produzione, vedi sotto). Le spec 97, 98 e 99 abilitate con una sostituzione temporanea del nome del container nelle tre spec, annullata dopo la corsa |
| e2e 85 da stack nuovo | `local.sh all tests/85-whatsapp.spec.ts` | 11/11 |
| integrazione del canale | `local.sh whatsapp` | 20 file, 451/451 (compreso `07-errori-e-conteggi`) |
| e2e 86 da stack nuovo | `local.sh all tests/86-telegram.spec.ts` | 12/12 |
| e2e 89, configurazione di produzione di Telegram | env con `TELEGRAM_CHANNEL=production`, nome del bot, segreto di 48 caratteri, senza `TELEGRAM_TEST_ENGINE`; `local.sh app` + `test` | 5/5; all'avvio `[telegram] recupero dei media acquisiti attivo` |
| B4, collaudi repository→DB | `vitest.perf-db.config.ts` contro lo stack dedicato | 21/21 (oltre 1000 ordini con esiti, livello L) |
| B4, scale-check contro SQL | seed e2e + `volume.sql` livello L (2 018 ingredienti, 3 010 ordini, 304 fornitori); `e2e/perf/scale-check.mjs` | tutte le asserzioni superate: `/orders` 3010 (61 pagine), in arrivo 1506, `/inventory` 2013 · 2009 scorte (41 pagine), Analytics «2008 · €157.085,00» = SQL |
| upgrade 095 → 096/097 su DB popolato | sullo stesso stack: `097_down`, `096_down`, poi 096 e 097 in avanti | righe invariate (ordini, ricevimenti, movimenti); `prosecdef` falso; execute `authenticated` e `service_role` sì, `anon` no; scale-check di nuovo verde |

Non eseguito: misure di prestazioni sul risultato integrato (sono della sessione prestazioni, su `248293d`); la
flakiness nota di `16-ddt-colonne-completezza` (segnalata dalla sessione prestazioni) non si è presentata in
questa corsa.

Pre-check di produzione (sola lettura, 2026-12-05 ≈17:12 UTC): `main` remoto `ce72e58`; deploy attivo `0fc44153`;
migration fino alla 095; nessuna delle tre funzioni presente; colonne e viste richieste presenti; query di §34.4
tutta a 0, 0 proposte aperte; `getWebhookInfo`: pending 0, nessun errore, stesso URL e `allowed_updates`.

Esito del rilascio: registrato nella nota locale di consegna (un commit di sola documentazione dopo il push
farebbe un altro deploy).

## 36. Rilascio della navigazione rapida (`nav/rapida`) + correzione del fermo Produzione → Magazzino (ADR 018)

> **STATO: PUBBLICATO su `main` il 2026-12-06** con il push di questo commit (deploy Railway automatico). Mandato
> del titolare dello stesso giorno: verifica finale e rilascio degli ultimi commit completati della navigazione e
> della correzione del blocco mobile, fino alla verifica live. Gate in §36.4. L'esito del deploy e delle verifiche
> live è nella nota locale di consegna (§36.5, commit di sola documentazione non spinto).

Contenuto, sopra `origin/main` = `92047a5` (deploy `6a1946a4`):

- **`nav/rapida`** (`27ffbb9` → `8041391`, 9 commit): identità speculativa (verifica Auth e letture dell'identità in
  parallelo, `lib/supabase/speculative-identity.ts`), riscontro immediato su collegamenti, menu, schede del magazzino
  e ricerca (`LinkPending`, `FormPending`), banco di misura `e2e/perf/`, spec 996, attesa corretta in 86 · T9, rapporto
  `NAVIGAZIONE_RAPIDA.md`.
- **ADR 018**: patch del reducer di Next (`scripts/patches/next-stale-server-patch.mjs`, `postinstall` + `prebuild
  --check`), impronta della cache webpack in `next.config.mjs`, test unitario, spec `60-`/`997-f0-risposta-superata`,
  `F0_REPRO=unfixed` nel banco `scripts/e2e/b1-repro/`, profilo `rel` del banco di misura.
- **Niente altro:** nessuna migration, nessuna variabile nuova, nessun cambio di webhook, bot, provider AI, regione
  (resta `sfo`), piano o repliche.

**Esclusi:** `feat/agente-operativo` (lavoro WhatsApp di un'altra sessione); la riproduzione minima e le copie
strumentate di Next della diagnosi (`~/.bakeryos-f0repro`, `~/.bakeryos-f0accept`, fuori dal repo); script di prova
temporanei; i rami locali non citati sopra.

### 36.1 Dipendenze

- **Database:** nessuna. Nessun file `.sql` cambia (sotto `supabase/` cambia solo questo runbook). Le letture
  speculative usano tabelle e RPC già presenti (`org_members`, `current_account_type`) con lo stesso client e lo
  stesso token: RLS invariata.
- **Canali:** il diff non tocca `modules/whatsapp`, `app/api/webhooks`, `lib/server-routes.ts` né il `matcher` del
  middleware (i webhook restano fuori dal middleware).
- **Piattaforma:** stessa Next `15.5.29` (lockfile invariato). Le due patch del framework (ADR 010 e 018) si
  applicano in `postinstall` e si verificano in `prebuild`: il log di build su Railway deve mostrarle entrambe.

### 36.2 Sequenza

1. Gate sul risultato integrato (§36.4) e `git status` pulito.
2. Prima del push, sola lettura: `git ls-remote origin refs/heads/main` = `92047a5`; query di §34.4
   (`in_lavorazione = 0`, `risposta_non_partita = 0`); `getWebhookInfo` pending 0.
3. Push solo in avanti, con refspec esplicito: `git push origin release/nav-f0:refs/heads/main`.
4. Deploy Railway fino a SUCCESS; commit del deploy = commit atteso; nel log di build
   `✓ ADR 010: … presente in 10 file` e `✓ ADR 018: … presente in 2 file`.
5. Verifiche live in sola lettura:
   - il bundle servito contiene la guardia (`.previousTree!==` in un chunk del client);
   - `/login` 200, route protette con redirect;
   - webhook Telegram con segreto sbagliato 403;
   - all'avvio `[telegram] recupero dei media acquisiti attivo`, nessun errore nuovo nei log;
   - query di §34.4 di nuovo e `getWebhookInfo` pending 0.

### 36.3 Rollback

- **App:** ridistribuire il deploy `6a1946a4` (codice `92047a5`). Questo rilascio non tocca il canale Telegram né
  il formato di `whatsapp_events`: un evento acquisito e confermato con 200 resta nel DB e lo completa il recupero
  di `92047a5` (media) o la riconsegna dopo due minuti (testo), come in §35.3. La query di §34.4 si ripete dopo il
  ritorno.
- **Database:** niente da togliere.
- **Effetto del ritorno:** tornano i tempi di navigazione di `92047a5` e il fermo F0 (preesistente).

### 36.4 Gate sul risultato integrato ed esito

Ramo d'integrazione `release/nav-f0` da `origin/main` = `92047a5`, storia lineare senza merge né conflitti:
- i 9 commit di `nav/rapida` (nati da `92047a5`);
- `f140399` (ADR 018);
- `cfe09bc` (profilo `rel` del banco di misura).

Gate sul codice dell'app di `cfe09bc`. Dopo cambiano solo i documenti (questo runbook, `NAVIGAZIONE_RAPIDA.md`,
ADR 018) e l'helper e2e delle spec ADR 018, per lo scenario 8: quelle due spec sono state rilanciate rosse e verdi,
poi la suite e2e completa sul codice di `d8b46c7` (riga «e2e completa»).
Condizioni: Node 22.22.0, stack locale dedicato `bakeryos-rel` (porte 563xx, app :3601/:3602), dati sintetici.

| Gate | Comando | Esito |
|---|---|---|
| typecheck | `npx tsc --noEmit -p . --incremental false` | pulito |
| unit | `npx vitest run` | 124 file, 1442/1442 |
| lint | `npm run lint` | 0 errori, 40 avvisi, nessuno nei file del ramo |
| build come Railway | `git archive cfe09bc`, `npm ci`, `npm run build` (copia pulita, cache vuota) | riuscita. In `postinstall`: `✓ ADR 010: … applicata a 10 file` e `✓ ADR 018: … applicata a 2 file`. In `prebuild`: `presente in 10 file` e `presente in 2 file`. Un chunk del client contiene la guardia (`.previousTree!==`) |
| cache webpack (ADR 018) | sulla stessa copia, a cache calda: (1) `--revert` e `next build`; (2) correzione riapplicata e `npm run build`; (3) controllo negativo con `next.config.mjs` senza l'impronta dei reducer | con l'impronta, la cache segue il reducer: 0 chunk con la guardia dopo il ripristino, 1 dopo la riapplicazione. Il controllo negativo non ha mostrato il difetto: senza impronta webpack ha ricompilato il reducer comunque (0). L'impronta resta come garanzia in più (ADR 018, Misure) |
| e2e completa | `PERF_STACK=rel bash e2e/perf/run.sh local all` (stack da zero) sul codice di `d8b46c7`, con lo scenario 8 | 200 superati, 4 saltati, 0 falliti (8,3 min). Saltati: A8 ed E35 (seed), TP1 e TP2 (solo in configurazione di produzione, vedi 89). Le spec 97, 98 e 99 abilitate con una sostituzione temporanea del nome del container nelle tre spec, annullata dopo la corsa. Verdi i 16 scenari ADR 018 (8 desktop, 8 telefono, compreso lo scenario 8 a metà suite) e 86 · T9. Corsa precedente su `cfe09bc`, senza lo scenario 8: 198 superati, 4 saltati, 0 falliti |
| e2e 85 da stack nuovo | `local.sh all tests/85-whatsapp.spec.ts` | 11/11 |
| integrazione del canale | `local.sh whatsapp` | 20 file, 451/451 |
| e2e 86 da stack nuovo | `local.sh all tests/86-telegram.spec.ts` | 12/12 |
| e2e 89, configurazione di produzione di Telegram | env con `TELEGRAM_CHANNEL=production`, nome del bot, segreto di 48 caratteri, senza `TELEGRAM_TEST_ENGINE`; `local.sh app` + `test` | 5/5 (compresi TP1 e TP2); all'avvio `[telegram] recupero dei media acquisiti attivo`; file d'ambiente ripristinato dopo la corsa |
| ADR 010, B1/B2 | banco `scripts/e2e/b1-repro/` sullo stack della suite: build con `B1_REPRO=instrument` (con la correzione) e con `instrument+unfixed` (senza). B1 = `repeat-nav.mjs 20` (copia temporanea con la porta dello stack); B2 = `local.sh test tests/90-sales-area.spec.ts --repeat-each=5` | con la correzione: B1 20/20, B2 43/43. Senza: B1 3/20 (17 navigazioni ferme), B2 38/43 (prenotazione 0/5). La protezione ADR 010 resta attiva e il banco la distingue |
| ADR 018, rosso (spec con lo scenario 8 della Server Action, rilanciata dopo la modifica) | stack nuovo, `run.sh derive`; build con `F0_REPRO=unfixed` (`E2E_APP_PREBUILD=scripts/e2e/b1-repro/prebuild.sh PERF_STACK=rel bash e2e/perf/run.sh app base`); fixture sintetica di un piano per lo scenario 4; poi `PERF_STACK=rel bash e2e/perf/run.sh test base tests/60-f0-risposta-superata.spec.ts tests/997-f0-risposta-superata.spec.ts` | 10 falliti, 9 superati. I 5 scenari di risposta superata (1–4 e 8) falliscono su telefono e su desktop, tutti con la firma del fermo (URL nuovo, pagina vecchia). Nello scenario 8 l'esito della Server Action sparisce. Setup e controlli passano. Nessuno scenario saltato |
| ADR 018, verde | stesse spec contro la build del ramo (`run.sh app work`, `run.sh test work …`) | 19/19. Scenario 8: l'esito resta a schermo. Al ritorno con «indietro» su Magazzino si vedono i dati di prima dell'azione fino al ricaricamento («Contati oggi · 2» poi 3): residuo dichiarato nell'ADR 018 |
| fermo naturale: F0 di `60-faseF-mobile` a +150 ms, iPhone 14 WebKit, nessuna risposta trattenuta | `PERF_STACK=rel bash e2e/perf/stall.sh base red-30 30`, poi `… work green-30 30`, poi `… base red-15-dopo 15` | senza correzione 7/30 fermi; con la correzione 0/30; di nuovo senza correzione 5/15 (le condizioni riproducevano ancora il fermo) |
| prova visiva (emulazione) | Produzione trattenuta 2,5 s, poi tocco su Magazzino; WebKit iPhone 14 e Chromium desktop | senza correzione: URL `/inventory` e pagina «Produzione»; con la correzione: «Magazzino» con le schede |
| indicatori di attesa (emulazione) | `e2e/perf/peek-nav.mjs` sulla build del ramo a +150 ms, Chromium desktop e mobile | a +100 ms dal clic: menu e schede hanno già l'URL nuovo e lo scheletro; i collegamenti interni mostrano l'indicatore sul collegamento (`data-nav-pending`). A +800 ms la pagina nuova è a schermo in tutti i casi |
| login e sessione | nella suite completa: setup, 88 (persone e accessi), 996 (sessione revocata con token valido, token scaduto); unit `speculative-identity` e `session` | tutti verdi. La 996 prova due casi: sessione revocata con token ancora valido (login al clic sul menu e al caricamento diretto) e token scaduto (un solo rinnovo, cookie riscritto). Gli unit provano che con id verificato diverso dal `sub` del token la lettura speculativa si scarta |
| cambio di utente con una risposta in volo (caratterizzazione) | spec temporanea, non nel repo, Chromium desktop, contro le due build (`run.sh test base` e `run.sh test work`). A è su Oggi e tocca Magazzino; la risposta, resa subito per A, resta trattenuta 40 s; intanto A esce ed entra B | senza correzione, con B in un'altra pasticceria: il Magazzino di A finisce sulla pagina aperta di B e ricompare con «indietro». Con la correzione la pagina di B resta la sua, ma il Magazzino di A si rivede con «indietro». Con B fornitore nessuna traccia di A con nessuna delle due build. Residuo preesistente, ridotto e non tolto: ADR 018 |

**Tempi dal clic alla pagina utilizzabile.** Mediane in ms, `e2e/perf/nav.spec.ts` percorsi B (menu) e F (clic
rapidi). Condizioni:
- server +150 ms per lettura Supabase, RTT client 200 ms;
- ordine ABBA (base, ramo, ramo, base), 5 giri per metà;
- base = `92047a5` sullo stesso stack.

| | `92047a5` | ramo | differenza (p50) |
|---|---:|---:|---:|
| desktop, menu (n=40): p50 · p95 · max | 862 · 1062 · 1084 | 529 · 732 · 746 | −333 |
| desktop, clic rapidi (n=10): p50 · max | 1098 · 1298 | 764 · 963 | −334 |
| mobile emulato (CPU ×4, 9/1,5 Mbit/s), menu: p50 · p95 · max | 817 · 1029 · 1031 | 514 · 717 · 729 | −303 |
| mobile emulato, clic rapidi: p50 · max | 1048 · 1263 | 732 · 948 | −316 |

Note alla tabella:
- Le letture Supabase per navigazione sono le stesse nei due bracci (13,8 nel percorso B). Il guadagno viene dalla
  verifica Auth in parallelo alle letture dell'identità.
- Le due metà di ogni braccio differiscono al massimo di 15 ms nel percorso B e di 34 ms nel percorso F (5 campioni
  per metà): nessuna deriva rilevante.
- È una misura locale con latenza simulata, non di produzione.
- Scheletro e indicatori non sono contati come miglioramento: il tempo misurato è quello della pagina
  utilizzabile.

**Non eseguito:**
- prova su telefono reale: solo emulazione, cioè il WebKit di Playwright con il profilo iPhone 14 e Chromium con
  viewport mobile;
- prova autenticata in produzione: i passaggi sono nella nota di consegna.

**Limiti noti** (ADR 018, residui):
- Dopo la corsa del fermo, con «indietro» si può rivedere una pagina superata, finché non la si ricarica: dati di
  prima di una Server Action oppure, se nel frattempo sullo stesso dispositivo un utente è uscito ed è entrato un
  altro, la pagina resa per il primo.
- Preesistente: senza la correzione la stessa risposta finisce direttamente sulla pagina aperta.
- Lato server l'isolamento non cambia (Auth autorevole, RLS, letture speculative scartate); il residuo è la copia
  nel browser.
- Rimedio proposto fuori da questo rilascio: uscita con ricaricamento completo della pagina.

**Pre-check di produzione** (sola lettura, 2026-12-06 ≈18:35 UTC; ripetuto ≈18:50 e ≈19:22 UTC, l'ultimo subito
prima del push, con gli stessi valori):
- `main` remoto `92047a5`; nessun altro ramo con lavoro nuovo sulla navigazione (`nav/rapida` fermo a `8041391`).
- Deploy attivo `6a1946a4` (SUCCESS, `sfo`, 1 replica), nessun deploy in corso, nessuna modifica in sospeso nella
  configurazione del servizio.
- Migration fino alla 097 sia nel repo sia in produzione; questo rilascio non ne aggiunge.
- Query di §34.4 tutta a 0.
- `getWebhookInfo`: pending 0, nessun errore, stesso URL e stessi `allowed_updates`.
- Verifiche live del punto 5 su `92047a5` come base (≈19:00 UTC): `/login` 200; `/dashboard`, `/production`,
  `/banco`, `/inventory` e `/settings` 307 verso `/login`; webhook con segreto sbagliato 403; 0 chunk su 7 della
  pagina di login con la guardia. Il controllo della guardia distingue quindi le due build.

**Esito del rilascio:** registrato nella nota locale di consegna. Un commit di sola documentazione dopo il push
farebbe un altro deploy.

## 37. Migration 098 — bozze della simulazione nate nell'app (`proto/cosa-produrre-domani`, NON applicata in produzione)

> Verificata solo sullo stack locale isolato (catena da zero + 49 suite SQL, poi `_down` e di nuovo su, il
> 2026-12-07). Nessuna applicazione in produzione: va fatta **prima** del codice che la usa, con GO esplicito.

- **Cosa cambia**: `whatsapp_proposals.link_id` diventa facoltativo solo per `kind = 'write'` (vincolo
  `whatsapp_proposals_app_draft_write`), indice parziale `whatsapp_proposals_app_drafts` sulle righe senza chat.
  Nessuna funzione nuova, nessun permesso nuovo: la tabella resta del solo service role.
- **Compatibilità**: il codice di prima scrive sempre `link_id`; le righe esistenti non cambiano. La revoca
  (`whatsapp_close_links`, 095) filtra per collegamento e non tocca le bozze senza chat.
- **Pre-check (sola lettura)**: `select count(*) from whatsapp_proposals where link_id is null` = 0;
  `select is_nullable from information_schema.columns where table_name = 'whatsapp_proposals' and column_name = 'link_id'` = `NO`.
- **Ordine**: migration 098 → deploy del codice. Il codice nuovo senza la 098 fallisce alla nascita della bozza
  (violazione di NOT NULL) e la pagina resta sulla copia locale: niente perdita di dati, ma niente bozza.
- **Rollback**: prima il codice di prima (redeploy), poi `098_app_drafts_without_link_down.sql`, che **elimina** le
  bozze nate nell'app (righe con `link_id` null) e rimette NOT NULL. Mai in avanti (`!exclude` nella `CHAIN`).

## 38. Migration 099 — forno per le 7:30 (`proto/cosa-produrre-domani`, NON applicata in produzione)

> Verificata solo sullo stack locale isolato (catena da zero + 50 suite SQL, poi `_down` e di nuovo su, due volte,
> il 2026-12-07). Nessuna applicazione in produzione: va fatta **prima** del codice che la legge, con GO esplicito.

- **Cosa cambia**: tre tabelle nuove (`production_resources`, `recipe_oven_profiles`, `resource_occupations`) con
  RLS di sola lettura per l'organizzazione e insert/update/delete revocati ad `anon` e `authenticated`; una funzione
  `save_oven_profile(uuid, jsonb)` SECURITY DEFINER (owner e baker, viewer `P0050`). Nessuna tabella esistente cambia.
- **Compatibilità**: il codice di prima non legge le tabelle nuove. Dopo la 099 non c'è alcun dato del forno: la
  prima domanda sul forno chiede le infornate insieme e i tempi, uno alla volta, e il salvataggio è un gesto a parte.
- **Pre-check (sola lettura)**: `select to_regclass('public.production_resources'), to_regclass('public.recipe_oven_profiles'), to_regclass('public.resource_occupations')`
  = tre null; `select count(*) from pg_proc where proname = 'save_oven_profile'` = 0.
- **Ordine**: 098 (§37) → 099 → deploy del codice. Il codice nuovo senza la 099 fallisce sulla consultazione del
  forno (tabella assente: risposta d'errore, nessuna scrittura) e sul salvataggio (funzione assente).
- **Rollback**: prima il codice di prima (redeploy), poi `099_oven_schedule_down.sql`, che **elimina** forni, profili
  e occupazioni. Mai in avanti (`!exclude` nella `CHAIN`).
- **Dopo**: le occupazioni non hanno ancora un'interfaccia; finché non c'è, il conto vede solo quelle inserite a mano.


## 39. Rilascio «pezzi liberi al Banco» (`feat/banco-pezzi-liberi`, solo codice, NON rilasciato)

> Nessuna migrazione, nessuna variabile nuova, nessuna dipendenza nuova (`package-lock.json` invariato).
> Verificato solo in locale (stack isolato `bakeryos-banco`). Serve il GO esplicito prima di push e deploy.

- **Cosa cambia**: la vendita rapida del Banco mostra «A banco · Per i ritiri · Liberi ora» e chiede una scelta
  («Annulla» / «Vendi comunque») prima di vendere pezzi dei ritiri di oggi, o quando i liberi sono incerti (ritiri
  consegnati senza una vendita). Giornata di Europe/Rome per pagina, registro, ritiri e controllo sul server. In
  regime POS è sola lettura. Legge tabelle e viste esistenti (vista 063, `customer_orders`, `sales`); scrive solo con
  `ingest_sale`, come prima. Dettaglio in `app/AGENTS.md` («Pezzi liberi al Banco»).
- **Pre-check (sola lettura)**: `git merge-base --is-ancestor origin/main <candidato>` deve riuscire (push
  fast-forward); il deploy live deve essere quello di `origin/main`.
- **Ordine**: push fast-forward del candidato su `main` → autodeploy Railway → attendere SUCCESS.
- **Dopo il deploy**: aprire `/banco` da telefono con un prodotto che ha un ritiro oggi: i tre numeri compaiono;
  un pezzo oltre i liberi apre l'avviso e «Annulla» non scrive nulla. Nei log dell'app compaiono righe
  `{"evt":"banco.liberi",…}`. Da provare sul telefono vero, perché non si può provare in locale: la pagina
  lasciata aperta prima di mezzanotte e toccata dopo (attesi: rifiuto «È cambiata la giornata», numeri di oggi,
  una vendita sola al tocco successivo).
- **Rollback**: redeploy del deploy precedente (codice di prima). Nessun dato da ripristinare: le vendite fatte nel
  frattempo restano valide (stesse tabelle, stessa RPC); quelle confermate con «Vendi comunque» hanno solo una nota
  in più. Non c'è nulla da annullare nel database.
- **Seguiti**: legame vendita–ritiro (toglie l'incertezza alla radice; richiede una migrazione); riconoscere la
  conta del banco; lock per due casse nello stesso istante; avviso anche in `/sales/new` e in chat.

## 40. Rilascio «canale Telegram con Claude Sonnet 5.5» (`feat/canale-claude`, solo codice + variabili del canale)

> Nessuna migrazione, nessuna dipendenza nuova (`@anthropic-ai/sdk` c'era già; `package-lock.json` invariato).
> Contiene anche `34e2afe` (Banco, già live) per fusione di `origin/main`.

- **Cosa cambia**: le frasi che l'interprete non riconosce passano da Claude (`modules/whatsapp/phrase.ts`), che
  restituisce solo una riformulazione riletta dalle regole di BakeryOs; le foto dei DDT si leggono con Claude al
  posto di MiMo (`modules/whatsapp/claude.ts`); i vocali restano a MiMo. Comando citato fra virgolette: spiegazione,
  nessuna proposta; comando riportato senza virgolette («nel messaggio c'è scritto annulla l'ordine a Bianchi»):
  domanda con [Voglio annullarlo] [Sto riportando]. Le righe dei documenti nascono con istanti distinti nell'ordine
  del foglio (`modules/documents/line-order.ts`).
- **Variabili (servizio web, ambiente production)**, tutte e sole del canale:
  `CHANNEL_PHRASE_PROVIDER=claude`, `CHANNEL_PHRASE_MODEL=claude-sonnet-5-5`, `CHANNEL_PHOTO_PROVIDER=claude`,
  `CHANNEL_PHOTO_MODEL=claude-sonnet-5-5`, `CHANNEL_ANTHROPIC_WORKSPACE_ID` (area di lavoro della chiave del banco),
  `CHANNEL_ANTHROPIC_API_KEY` (la imposta il titolare: non passa da chat né da log). Senza chiave le frasi restano
  spente da sole, ma una foto con `CHANNEL_PHOTO_PROVIDER=claude` risponde «lettura non attiva»: il provider foto si
  accende solo DOPO la chiave. Le variabili `OPENCODE_*` (MiMo) restano come sono. WhatsApp non è configurato in
  produzione (nessuna `WHATSAPP_*`): le variabili riguardano solo Telegram.
- **Ordine**: push fast-forward su `main` → autodeploy → SUCCESS → chiave (titolare) → variabili del canale (un
  redeploy) → SUCCESS → prova dal telefono.
- **Osservare chiamate e consumi**: frasi in `whatsapp_events.transcript->'rephrase'` (esito, modello, token, costo;
  SQL in `modules/whatsapp/AGENTS.md`), foto in `whatsapp_ai_calls` (modello, esito, token, costo). Fatturazione:
  Anthropic Console, area di lavoro della chiave.
- **Ripristino rapido (senza deploy di codice)**: `CHANNEL_PHRASE_PROVIDER=off` e `CHANNEL_PHOTO_PROVIDER=mimo`.
  Ripristino del codice: redeploy di `eea0c943` (codice `34e2afe`). Nessun dato da ripristinare.

## 41. Migration 100 — pratica del DDT da una foto (`release/ddt-foto-su-main` = `feat/ddt-ricevimento-foto` su `origin/main` `16c4505`, NON applicata in produzione)

> Verificata solo in locale: catena da zero + suite SQL completa sullo SHA candidato, e una prova d'applicazione
> sopra dati esistenti (catena fino alla 099, un ordine con un ricevimento aperto e 4 kg in bozza, poi la 100 in una
> sola transazione, poi i controlli qui sotto) il 2026-12-10. **L'applicazione in produzione richiede un GO esplicito
> del titolare**: nessun controllo di questa sezione è stato eseguito sul database di produzione.
>
> Codice descritto: il ramo di integrazione `release/ddt-foto-su-main` (merge di `feat/ddt-ricevimento-foto` sopra
> `origin/main` `16c4505`, prestazioni del turno comprese). Su `16c4505` l'ultima migration è la 099: la 100 è il
> numero successivo e nessun altro ramo lo usa. Il ramo non aggiunge altre migration.

- **Cosa cambia** (dettaglio nell'intestazione del file): colonne nuove su `commercial_documents` (consegna, importi
  separati, fornitore letto) e su `document_line_items` (posizione, quantità e unità stampate, prezzi; `quantity` e
  `unit` diventano facoltative); su `purchase_receipt_lines` posizione, provenienza di lotto e scadenza, confezione,
  `part_of` e `off_order` (lotti successivi e parte fuori ordine della stessa riga del DDT); formato della confezione
  su `supplier_item_links`. Funzioni: `receive_delivery_note` v2 (con un documento carica solo le righe di quel DDT;
  più lotti oltre il residuo: il residuo riempie i lotti nell'ordine del DDT, il resto di ogni lotto entra fuori
  ordine con lo stesso lotto e la stessa scadenza; regola fissa), `post_receipt_lines` **interna** (nessun grant:
  la chiamano solo le RPC), `complete_purchase_receipt` v5 (stesso comportamento della v4 + controllo di ruolo),
  `set_receipt_supplier`, `add_practice_supplier`, `receipt_line_state(s)`.
- **Compatibilità**: solo aggiunte e allentamenti (NOT NULL tolti). Il codice di prima chiama `receive_delivery_note`
  con il comando della 094 e `complete_purchase_receipt(uuid)`: entrambi restano validi (suite `ddt_catalog_receiving`,
  `partial_receipts`, `receipt_lot_lines` verdi sopra la 100). Un ricevimento aperto prima della 100 si conferma come
  prima (prova d'applicazione: +4 kg a magazzino, ordine 4/10, stato `partial`).
- **Come si applica**: una `apply_migration` con il nome del file `100_ddt_photo_practice` (una sola transazione;
  il file non contiene istruzioni fuori transazione: due `create index if not exists` su colonne nuove, tabelle
  piccole). In alternativa `psql -1 -v ON_ERROR_STOP=1 -f 100_ddt_photo_practice.sql`.
- **Pre-check (sola lettura)**, valori attesi:
```sql
-- PRE-CHECK 100 (sola lettura)
select 'pre:099 applicata'                 as k, (to_regclass('public.production_resources') is not null)::text as v
union all select 'pre:post_receipt_lines assente', (to_regprocedure('public.post_receipt_lines(uuid,uuid[])') is null)::text
union all select 'pre:part_of assente', (not exists (select 1 from information_schema.columns where table_schema='public' and table_name='purchase_receipt_lines' and column_name='part_of'))::text
union all select 'pre:delivery_date assente', (not exists (select 1 from information_schema.columns where table_schema='public' and table_name='commercial_documents' and column_name='delivery_date'))::text
union all select 'pre:dli.quantity is_nullable (atteso NO)', (select is_nullable from information_schema.columns where table_schema='public' and table_name='document_line_items' and column_name='quantity')
union all select 'pre:receive_delivery_note(jsonb,uuid)', (to_regprocedure('public.receive_delivery_note(jsonb,uuid)') is not null)::text
union all select 'info:ricevimenti aperti', (select count(*)::text from purchase_receipts where status not in ('completed','cancelled'))
union all select 'info:righe con bozza non caricata', (select count(*)::text from purchase_receipt_lines where qty_received > qty_posted)
union all select 'info:movimenti', (select count(*)::text from inventory_movements)
union all select 'info:somma giacenze', (select coalesce(sum(current_quantity),0)::text from inventory_levels);
```
  Attesi: le prime quattro righe `true`, `is_nullable` = `NO`, `receive_delivery_note(jsonb,uuid)` = `true`. Le righe
  `info:` si annotano: devono restare uguali dopo l'applicazione (la 100 non scrive dati).
- **Post-check (sola lettura)**:
```sql
-- POST-CHECK 100 (sola lettura)
select 'post:post_receipt_lines presente' as k, (to_regprocedure('public.post_receipt_lines(uuid,uuid[])') is not null)::text as v
union all select 'post:post_receipt_lines NON eseguibile da authenticated', (not has_function_privilege('authenticated', 'public.post_receipt_lines(uuid,uuid[])', 'execute'))::text
union all select 'post:post_receipt_lines NON eseguibile da anon', (not has_function_privilege('anon', 'public.post_receipt_lines(uuid,uuid[])', 'execute'))::text
union all select 'post:complete_purchase_receipt eseguibile da authenticated', has_function_privilege('authenticated', 'public.complete_purchase_receipt(uuid)', 'execute')::text
union all select 'post:receive_delivery_note eseguibile da authenticated, non da anon', (has_function_privilege('authenticated', 'public.receive_delivery_note(jsonb,uuid)', 'execute') and not has_function_privilege('anon', 'public.receive_delivery_note(jsonb,uuid)', 'execute'))::text
union all select 'post:set_receipt_supplier / add_practice_supplier', (to_regprocedure('public.set_receipt_supplier(uuid,uuid)') is not null and to_regprocedure('public.add_practice_supplier(uuid,text,text,text,text)') is not null)::text
union all select 'post:colonne nuove', (select count(*)::text from information_schema.columns where table_schema='public' and ((table_name='purchase_receipt_lines' and column_name in ('part_of','off_order','document_position','lot_basis','expiry_basis','pack_size','pack_basis')) or (table_name='commercial_documents' and column_name in ('delivery_date','goods_amount','transport_amount','other_amount','supplier_read'))))
union all select 'post:dli.quantity is_nullable (atteso YES)', (select is_nullable from information_schema.columns where table_schema='public' and table_name='document_line_items' and column_name='quantity')
union all select 'info:ricevimenti aperti', (select count(*)::text from purchase_receipts where status not in ('completed','cancelled'))
union all select 'info:righe con bozza non caricata', (select count(*)::text from purchase_receipt_lines where qty_received > qty_posted)
union all select 'info:movimenti', (select count(*)::text from inventory_movements)
union all select 'info:somma giacenze', (select coalesce(sum(current_quantity),0)::text from inventory_levels);
```
  Attesi: tutte le righe `post:` = `true`, `colonne nuove` = 12, `is_nullable = YES`; le righe `info:` identiche al
  pre-check. Esito della prova locale: tutto come atteso; `select public.post_receipt_lines(...)` da `authenticated`
  → `permission denied for function post_receipt_lines`.
- **Ordine**: GO del titolare → pre-check → 100 → post-check → deploy del codice integrato (push su `main`). Il codice nuovo senza la
  100 fallisce sulla pratica (colonne e funzioni assenti: errore, nessuna scrittura); il codice di prima con la 100
  applicata funziona come oggi.
- **Rollback**: il codice di prima, cioè `16c4505` (redeploy del deploy live precedente; nessun revert del merge). La 100 **resta**: è compatibile con il codice
  di prima e non esiste un `_down` (toglierla perderebbe lotti, parti fuori ordine e collegamenti alle righe dei DDT già
  registrati). Righe con `part_of` o `off_order` già caricate restano movimenti normali del registro.
- **Dopo**: dall'app il DDT si registra con «Registra questo DDT» nel pannello della pratica (stessa anteprima e stesso
  comando della chat, divide la parte oltre il residuo con i suoi lotti); in chat resta «riprendi DDT N» → «Registra
  carico». La conferma di tutto il ricevimento resta distinta e oltre il residuo rifiuta come prima (P0046, nessun
  carico); la barra rimanda al pannello del DDT giusto. Nessuna migrazione in più: il pulsante usa le funzioni della 100.

---

## 42. Migration 101 — agente nel sito (`feat/agente-unico-web` su `origin/main` `046bfe1`, NON applicata in produzione)

> Verificata solo in locale il 2026-12-10: catena da zero (100 e 101 in ordine) + `web_agent_channel.test.sql` sullo
> stack `bakeryos-canale`. **L'applicazione in produzione richiede un GO esplicito del titolare**: nessun controllo
> di questa sezione è stato eseguito sul database di produzione. Il ramo era nato su `16c4505` con il numero 100; dopo
> il rilascio della 100 del DDT è stato rinumerato 101 e integrato con `origin/main` `046bfe1`.

- **Cosa cambia**: `whatsapp_links_channel_check` ammette `web`; `whatsapp_links_channel_identity` aggiunge il ramo
  `web` (senza numero, `wa_user_id = 'web:' || user_id`) e vieta un'identità `web:` su un collegamento WhatsApp;
  commento della colonna; bucket privato `agent-media` (10 MB; PDF, JPEG, PNG, WebP, `audio/ogg`), senza policy.
  Nessuna tabella, funzione o dato toccato.
- **Compatibilità**: solo allargamenti. Il codice di prima non crea righe `web` e continua a funzionare.
- **Come si applica**: una `apply_migration` con il nome `101_web_agent_channel` (una transazione).
- **Pre-check (sola lettura)**:
```sql
select 'pre:100 applicata' as k, (to_regprocedure('public.post_receipt_lines(uuid,uuid[])') is not null)::text as v
union all select 'pre:canale web non ammesso', (pg_get_constraintdef(oid) not like '%web%')::text from pg_constraint where conname = 'whatsapp_links_channel_check'
union all select 'pre:bucket agent-media assente', (not exists (select 1 from storage.buckets where id = 'agent-media'))::text
union all select 'pre:nessuna identità web: esistente', (not exists (select 1 from public.whatsapp_links where wa_user_id like 'web:%'))::text
union all select 'info:collegamenti', (select count(*)::text from public.whatsapp_links)
union all select 'info:eventi', (select count(*)::text from public.whatsapp_events);
```
  Attesi: le quattro righe `pre:` = `true` (se l'ultima fosse `false` la 101 fallirebbe sul vincolo: fermarsi).
- **Post-check (sola lettura)**:
```sql
select 'post:canale web ammesso' as k, (pg_get_constraintdef(oid) like '%web%')::text as v from pg_constraint where conname = 'whatsapp_links_channel_check'
union all select 'post:identità web vincolata', (pg_get_constraintdef(oid) like '%web:%')::text from pg_constraint where conname = 'whatsapp_links_channel_identity'
union all select 'post:bucket privato', (select (not public)::text from storage.buckets where id = 'agent-media')
union all select 'post:nessuna policy sul bucket', (not exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects' and (coalesce(qual, '') || coalesce(with_check, '')) like '%agent-media%'))::text
union all select 'info:collegamenti', (select count(*)::text from public.whatsapp_links)
union all select 'info:eventi', (select count(*)::text from public.whatsapp_events);
```
  Attesi: righe `post:` = `true`; righe `info:` identiche al pre-check.
  Le righe `info:` coincidono solo se fra i due controlli non arrivano messaggi: con il canale in uso possono crescere
  (mai diminuire); la 101 non scrive né collegamenti né eventi.
- **Ordine**: GO del titolare → pre-check → 101 → post-check → deploy del codice. Il codice nuovo senza la 101
  fallisce all'apertura del pannello («Valore non valido»: il collegamento `web` viola il vincolo, nessuna riga
  scritta — **provato** in locale l'11 dicembre, vedi sotto); Telegram e il resto del sito non ne risentono.
- **Variabili**: quelle del canale già presenti per Telegram (`SUPABASE_JWT_SECRET`, chiave di servizio). Nessuna nuova.
- **Rollback**: il codice di prima (redeploy del deploy live precedente). La 101 può **restare**: è inerte senza il
  codice. `101_web_agent_channel_down.sql` esiste ma elimina le conversazioni del sito (collegamenti ed eventi `web`):
  solo dopo aver tolto il codice, e solo se si vuole davvero rinunciare a quelle conversazioni; il bucket si svuota a mano.

### 42.1 Prova come aggiornamento (solo locale, 11 dicembre 2026 — nulla in produzione)

Stack `bakeryos-canale` ricreato con la catena fino alla **100** (99 migration), seed, app e collaudi del codice di
`origin/main` `046bfe1` per avere dati veri del canale: 104 utenti, 31 pasticcerie, 85 membri, 94 collegamenti
(WhatsApp e Telegram: attivi, in attesa, revocati), 537 eventi (`done`, `failed`, `received`), 188 proposte in tutti
gli stati. Poi, nell'ordine del rilascio:

| Passo | Esito |
|---|---|
| Codice nuovo **senza** la 101 (ordine sbagliato) | pannello: «Valore non valido», 0 collegamenti e 0 eventi `web` scritti; Telegram 48/48 (file 09 e 20) |
| Pre-check | 4 righe `pre:` = `true` |
| 101 in una transazione (`psql --single-transaction`) | exit 0 |
| Post-check | 4 righe `post:` = `true`; `info:` identiche (94 / 537) |
| Impronta prima/dopo | identiche le impronte md5 di collegamenti, eventi, proposte e membri, i conteggi per stato, i privilegi e le policy delle tabelle `whatsapp_*`, il numero di policy di `storage.objects`; unica differenza: il bucket `agent-media` |
| `supabase/tests/web_agent_channel.test.sql` sul database aggiornato | exit 0 (isolamento e privilegi) |
| **Intervallo DB → app**: codice di `046bfe1` sullo schema 101 | canale: 6 file, 134/134; browser 87 e 88: 16/16. `86-telegram` **non completata**: T3 rossa («di oggi» su un ordine che il seed data in UTC, fra mezzanotte e l'una) e i 9 casi successivi non eseguiti; è la precondizione del collaudo, non la 101, ma su questo passo 86 non è una prova |
| Codice nuovo sul database aggiornato | `42-agente-web` 73/73; `9991`, `87`, `999` verdi; `88` rossa in P3 al primo giro dopo l'avvio dell'app e verde al secondo (chat fissa della fixture, vedi `docs/agent-web-operations.md` §7; ora corretta) |
| **Rollback del solo codice**, 101 al suo posto, con 41 collegamenti `web`, 262 eventi `web` e 23 file presenti | codice di `046bfe1`: canale 87/87 (compreso un collaudo temporaneo: WhatsApp risponde, il recupero di Telegram ignora gli eventi `web`, una proposta nata nel sito si conferma una volta da «Da confermare», l'elenco delle persone si apre e si può chiudere il collegamento o rimuovere la persona); browser: `88` rossa in P3 al primo giro dopo l'avvio (stessa causa di fixture, quindi presente anche sul codice di prima), poi 87 e 88: 16/16 |

Cosa si vede dopo un rollback: in «Persone e accessi» la chat del sito compare come un collegamento in più con
l'etichetta «Sito» (il codice di prima non lo nasconde). È solo estetica: non dà accesso a nulla, e chiuderlo non
toglie niente (il codice nuovo lo riapre alla prossima apertura del pannello). Gli eventi `web` fermi restano fermi
finché non torna il codice nuovo, che li riprende (`sweepWeb`).

`101_web_agent_channel_down.sql` è stato eseguito solo in locale dentro una transazione poi annullata, con 1
collegamento e 6 eventi `web` presenti: toglie collegamenti ed eventi `web`, ripristina i due vincoli, lascia il bucket.
Non è stato provato con molte conversazioni né con file nel bucket. I tipi generati (`lib/database.generated.ts`)
rigenerati dallo schema 101 cambiano solo nella riga d'intestazione (la 101 non tocca lo schema `public` tipizzato).


## 43. Migration 102 — prezzo visto nel carrello (`feat/fornitore-rilascio` su `origin/main` `fc23529`)

Registro completo del rilascio (decisioni, prove, tempi, limiti): `SUPPLIER_RELEASE.md` nella radice.

- **Cosa cambia**: solo il corpo di `place_marketplace_order` (`create or replace`, stessa firma, stessi permessi,
  `search_path` invariato). Una riga di `p_lines` può portare `expected_unit_price`; dopo l'inserimento delle righe
  lo si confronta con lo snapshot del trigger 064 e, se diverso, P0307 e rollback completo. Nessuna tabella né dato.
- **Compatibilità**: una riga senza la chiave non è controllata. Il codice di prima (che non la manda) non cambia
  comportamento; il codice nuovo sul corpo 085 funziona, senza il controllo del prezzo visto.
- **Come si applica**: una `apply_migration` con il nome `102_marketplace_seen_price`.
- **Pre-check (sola lettura)**:
```sql
with f as (select p.* from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'place_marketplace_order')
select 'pre:una sola firma' as k, ((select count(*) from f) = 1)::text as v
union all select 'pre:101 applicata', (select pg_get_constraintdef(oid) like '%web%' from pg_constraint where conname = 'whatsapp_links_channel_check')::text
union all select 'pre:corpo 085', (select md5(prosrc) = 'c88a99c7153ba175ab5626e73a2dfe4c' from f)::text
union all select 'pre:102 assente', (select prosrc not like '%expected_unit_price%' from f)::text
union all select 'info:acl', (select coalesce(proacl::text, 'null') from f)
union all select 'info:security definer', (select prosecdef::text from f)
union all select 'info:config', (select coalesce(proconfig::text, 'null') from f)
union all select 'info:owner', (select pg_get_userbyid(proowner) from f)
union all select 'info:ordini', (select count(*)::text from public.marketplace_orders)
union all select 'info:righe', (select count(*)::text from public.marketplace_order_lines);
```
- **Post-check**: stessa query con `pre:corpo 085` sostituita da `post:corpo 102` (`md5(prosrc) =
  '4674a9652e81be55e309d70e6555397f'`) e `pre:102 assente` da `post:102 presente` (`prosrc like '%P0307%'`). Attesi:
  `post:` = `true`; righe `info:` identiche al pre-check (gli ordini possono solo crescere se nel frattempo se ne inviano).
- **Ordine**: GO del titolare → pre-check → 102 → post-check → push su main (deploy Railway automatico).
- **Rollback**: redeploy del deploy live precedente (codice). La 102 può restare. `102_marketplace_seen_price_down.sql`
  rimette il corpo 085 (md5 sopra), sicuro anche con il codice nuovo: si perde solo il controllo del prezzo visto.
- **Prova locale come aggiornamento** (`scripts/db/check-102-upgrade.sql`, transazione annullata, 2102 ordini):
  85 → 102 → app vecchia senza chiave, prezzo uguale, prezzo diverso (P0307, zero ordini) e ripristino 85 con l'app
  nuova: tutto come atteso.

## 44. Migration 103 — il viewer non scrive le prenotazioni (`fix/viewer-prenotazioni` `5b19562` su `origin/main` `2e00b2e`, applicata in produzione l'11 dicembre 2026)

- **Cosa cambia**: due trigger `before insert or update or delete` su `customer_orders` e `customer_order_items`
  che eseguono `fn_viewer_direct_write_guard` (085): la scrittura diretta di un viewer è rifiutata con P0050.
  Nessuna policy, grant, vista, funzione o dato toccato. Lettura invariata per tutti i ruoli.
- **Compatibilità**: il codice di prima continua a funzionare per owner e baker (stato della prenotazione e ricetta
  di una voce sono scritture dirette ammesse; `create_customer_order` è definer). Per il viewer il codice di prima
  mostrava il comando e ora riceve il rifiuto del database; il codice nuovo lo nasconde e rifiuta nel servizio.
- **Pre-check (sola lettura)**:
```sql
select 'pre:guard 085 presente' as k, (to_regprocedure('public.fn_viewer_direct_write_guard()') is not null)::text as v
union all select 'pre:103 assente', (not exists (select 1 from pg_trigger where tgname in ('trg_customer_orders_viewer_guard', 'trg_customer_order_items_viewer_guard') and not tgisinternal))::text
union all select 'info:viewer', (select count(*)::text from public.org_members where role = 'viewer')
union all select 'info:prenotazioni', (select count(*)::text from public.customer_orders);
```
- **Post-check**: `select count(*) = 2 from pg_trigger where tgname in ('trg_customer_orders_viewer_guard',
  'trg_customer_order_items_viewer_guard') and not tgisinternal and tgenabled = 'O';` → `true`; `info:prenotazioni` invariato.
- **Ordine**: GO del titolare → pre-check → 103 → post-check → push su main. La 103 può precedere il codice.
- **Rollback**: redeploy del deploy precedente (codice); la 103 può restare. `103_customer_orders_viewer_guard_down.sql`
  toglie i due trigger.
- **Prova locale**: `supabase/tests/customer_orders_viewer_guard.test.sql` (in `SUITE`).

### 44.1 Esito del rilascio (11 dicembre 2026)

GO del titolare in chat. Il ramo, nato su `3fb6d84`, è stato integrato con un merge su `origin/main` `2e00b2e`
(nessun conflitto: il commit in mezzo tocca solo il marchio). Controlli ripetuti sul risultato `0ff2da5` con Node 22:
typecheck, test (158 file, 2259 test), build e lint a 0 errori; catena e `SUITE` su database usa e getta, 54 suite verdi.
Non eseguiti: integrazione `.itest.ts` ed e2e.

| Passo | Esito |
|---|---|
| Prova locale di applicazione, rollback e riapplicazione | down toglie i due trigger (pre-check `true`, post-check `false`, il test della 103 fallisce su 103-A6); riapplicata, post-check `true`, `SUITE` verde; una seconda applicazione di seguito passa |
| Pre-check in produzione | `pre:guard 085 presente` e `pre:103 assente` = `true`; `info:viewer` 0, `info:prenotazioni` 0 |
| `apply_migration` `103_customer_orders_viewer_guard` | riuscita, versione `20261211145413` (14:54 UTC) |
| Post-check in produzione | due trigger attivi (`tgenabled = 'O'`), `BEFORE … FOR EACH ROW` per INSERT, UPDATE e DELETE su `customer_orders` e `customer_order_items`, funzione `fn_viewer_direct_write_guard`; `info:prenotazioni` invariato |
| Push su main | `2e00b2e` → `0ff2da5`; deploy Railway `97e03b97` `SUCCESS` alle 14:56 UTC |

- **Rollback**: redeploy di `8d888822` (`2e00b2e`) lasciando la 103; `103_customer_orders_viewer_guard_down.sql` toglie i due trigger.
- **Non verificato dal vivo**: la pagina delle prenotazioni con un viewer vero (al rilascio in produzione non c'erano viewer
  né prenotazioni); il rifiuto dal canale con una sessione reale.

## 146 · Consegna e vendita dei ritiri

Applicare `146_pickup_checkout.sql` dopo la 145 e prima di aggiornare l’app. Nessuna modifica ai dati storici.
La firma di `register_pickup_sale` resta invariata. In modalità manuale richiede un ritiro pronto o una consegna da recuperare.
Verificare su dati di prova `pickup_sale.test.sql` e `concurrency/customer_quotes_concurrency.sh`.
Durante il rilascio una vecchia schermata che tenta la sola consegna in modalità manuale viene respinta. Ricaricare la prenotazione.
Per tornare al flusso precedente ripristinare insieme il codice e, con una nuova migrazione, il corpo della funzione della 124,
rimuovendo il trigger `zz_guard_pickup_delivery` e poi `guard_pickup_delivery()`. Conservare i collegamenti e i pagamenti.
