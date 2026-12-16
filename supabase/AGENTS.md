# supabase/ — Agent Guide

DB Postgres gestito da Supabase: schema, **RLS**, **RPC transazionali**, viste, cron.

## Struttura

```
migrations_v2/      ← ✅ migration ATTIVE. Ordine in CHAIN. La 140 è edit_ingredient, le 141–143 riguardano le fatture e le 144–145 le consegne condivise e la 146 i ritiri al banco.
migrations/         ← ⚠️ legacy (001–003). Storico, NON la fonte attuale. Non estendere.
functions/          ← Edge function Deno (expiry-alerts, cron). Esclusa dal tsconfig app.
tests/              ← Test SQL (pgTAP-style) su RLS e RPC.
config.toml         ← Config progetto Supabase locale.
migrations_v2/NOTES.md, PRODUCTION_ROLLOUT.md  ← leggi prima di applicare in prod.
```

## Regole sulle migration (append-only)

- **Mai riscrivere una migration già applicata.** Ogni cambiamento = nuovo file con
  prefisso numerico successivo. Lo storico è immutabile.
- Stile dominante: **additivo & sicuro** — nuove tabelle/enum/colonne *nullable* + RPC.
  Evita modifiche distruttive al comportamento dei write-path esistenti.
- Applicazione: **in ordine di `migrations_v2/CHAIN`** (unico punto di verità; i `*_down.sql` sono `!exclude`).
  Locale/CI: `npm run db:local` (Docker). Contro un DB: `npm run db:chain`. **Non** usare `supabase db push`
  (legge la cartella legacy `migrations/`). Nuova migration = file + riga in `CHAIN`.
- Dopo modifiche allo schema, **rigenera `lib/database.types.ts`** (non editarlo a mano).
  Dalla 094 l'uscita del generatore è `lib/database.generated.ts`: `bash scripts/db/gen-types.sh`
  (`supabase gen types` su un database **locale** con la catena applicata; rifiuta tutto ciò che non è
  127.0.0.1/localhost). Il codice nuovo legge da lì tabelle, colonne e RPC nuove.

## Vendita del ritiro (124, 146)

In regime manuale `register_pickup_sale` blocca la prenotazione pronta o già consegnata, verifica importi e quantità,
registra l’eventuale saldo esplicito tramite `record_customer_payment` e la vendita a prezzo pieno tramite
`ingest_sale_with_effect`. Una sola vendita attiva per ordine. `customer_order_sales` conserva anche gli storni.
La 146 aggiorna anche lo stato a consegnato nella stessa transazione e verifica il versato anche senza incasso.
Il trigger `zz_guard_pickup_delivery` impedisce la consegna manuale diretta senza vendita.
Per registrare la vendita sostitutiva occorre rileggere il ritiro. Il POS continua a ricevere solo lo
scontrino della cassa. Storno della vendita e restituzione del pagamento sono operazioni distinte.

## Ricevimenti e consumi dalla 128

Vedi [ADR 023](../docs/adr/023-giacenze.md). Le firme precedenti restano disponibili.
Per le nuove conferme usa le procedure che ricevono le quantità dichiarate.
Le righe illeggibili o incomplete annullano ora tutto lo scarico. I resoconti
precedenti possono ancora contenere righe saltate.

## RPC = unità transazionali (write-path critici)

Le scritture multi-tabella vivono come funzioni Postgres `security definer set search_path`,
con check `current_organization_id()` esplicito. Inventario delle RPC che muovono stock/ordini:

| RPC | File | Effetto |
|-----|------|---------|
| `receive_purchase_order` | 019 | ⚠️ DEPRECATA (execute revocato): ricezione solo via engine 035 |
| `create_recipe_with_lines` | **125** | Crea la ricetta con le righe in una sola transazione. |
| `receive_in_full`, `receipt_repeat_preview` | **126** | Conferma del residuo e controllo dei carichi fra canali. P0295 richiede conferma esplicita, P0296 richiede la verifica delle righe. |
| `reconcile_inventory_lots` | **127** | Conteggio e attribuzione dei residui delle materie prime, senza movimenti di giacenza. |
| `complete_production_plan_measured`, `quick_produce_measured`, `make_preparation_measured` | **128** | Scarico unico per prodotto, versione della ricetta, lotto esplicito o FEFO e storico. Le firme senza pesate delegano allo stesso motore. |
| `production_versions`, `production_usage_period` | **128** | Versioni pianificate e attuali, confronto dei consumi per periodo. |
| `receive_marketplace_order` | 023→053→**069** | Ordine marketplace consegnato → PO specchio + movimenti (idempotente); prezzo = evento `order_receipt` (069) |
| `record_ingredient_price` | **069** | Unico write-path client del prezzo ingrediente (ADR 007): registro `ingredient_price_events` → proiezione `ingredient_products.unit_price` (guard P0214) |
| `complete_purchase_receipt` | 035→061→**068** | **Goods Receipt Engine**: movimenti incrementali idempotenti + lotti; eccedenza P0046 (061); stato per riga d'ordine con lotti multipli (068, ADR 006) |
| `quick_produce` | 063 | Produzione rapida sul piano del giorno (find-or-create), infornate postate subito (`posted_batch_count`); il completamento non le riscarica |
| `configure_preparation`, `replace_recipe_lines` | **121** | Collegamento ricetta e ingrediente, resa, durata e controllo dei cicli. La modifica di scheda e ingredienti è atomica |
| `make_preparation` | **121** | Scarico per dosi, carico del lotto di base per resa effettiva, costo e provenienza. Nessun pezzo a banco. [ADR 020](../docs/adr/020-semilavorati.md) |
| `read_allergen_review`, `save_allergen_review`, `recipe_allergen_preview` | **122** | Il laboratorio verifica la fonte e la composizione di ogni articolo. L’anteprima segue le ricette attuali. [ADR 021](../docs/adr/021-allergeni.md) |
| `capture_base_allergens` (trigger), `allergen_evidence` (interna) | **122** | Al carico della base e all’uscita del prodotto finito si registra in `allergen_lots` la composizione storica, inclusi i lotti delle basi prelevate. |
| `post_production_items` (interna) | 063→066→092→121→122→**128** | Corpo unico di completamento e rapida: FEFO **senza lotti scaduti** (giorno Europe/Rome), `expired_lots_skipped` nell’esito v8. Ogni uscita genera la scheda del lotto nella stessa transazione. Il preflight app (`modules/production/preflight.ts`) replica le regole: se cambi una, cambia l'altra |
| `save_production_plan` | 063, overload **067** | Piano: testata + righe atomiche; infornate postate protette (P0047). Overload con `p_request_key` (ADR 008) → `{id, replayed}` |
| `create_customer_order` | 063, overload **067**, importi **123** | Prenotazione atomica. Il totale richiede il prezzo di ogni voce. Acconto iniziale in `deposit_paid`, solo entro il totale. Con chiave restituisce `{id, replayed}`. |
| `save_customer_quote`, `decide_customer_quote` | **123** | Preventivo con revisione. L’accettazione crea una sola prenotazione confermata e adegua il piano in bozza. La richiesta di acconto resta distinta dall’incasso. Foto nel bucket privato `customer-quotes`, 5 MiB, lettura e inserimento riservati a owner e baker della stessa pasticceria. |
| `plan_customer_order` | **123** | Ricalcola sulla giornata le sole dosi mancanti delle ricette prenotate, tenendo conto dei pezzi già prodotti. Non tocca le scorte. Un piano chiuso richiede verifica manuale. |
| `complete_customer_prices` | **123** | Completa i prezzi mancanti delle prenotazioni con totale ignoto, anche per il POS. Controlla sotto blocco tutte le righe e il netto già incassato. Non registra vendite o pagamenti. |
| `record_customer_payment` | **123** | Acconti successivi, saldo esatto e restituzioni. Il pagato comprende `deposit_paid` iniziale più gli importi di `customer_payments`, con segno negativo per i rimborsi. Blocco sulla prenotazione, controllo del pagato visto e chiave di comando. |
| `begin_order_dispatch` / `record_order_dispatch` | 063 | Invio ordine: sent + `dispatch_id` stabile PRIMA dell'email; doppio submit non rispedisce |
| `rotate_supplier_portal_token` | 063 | Unica via per ruotare il link del portale (solo owner) |
| `record_inventory_movement` / `record_finished_goods_waste` | 059 | Unici write-path client verso i ledger |
| `quick_produce` / `complete_production_plan` | **092** | Chiave di comando (replay, `P0270`), pezzi **ottenuti** (a banco entra l'ottenuto; la 128 mantiene infornate × ricetta per le sole righe senza pesata), impronta della ricetta attesa (`P0274`). Il completamento con chiave restituisce l'esito anche al reinvio |
| `quick_produce` (conteggio sul piano) | 063→092→**093** | Le infornate dette contano prima fra quelle previste dal piano del giorno e non ancora registrate (`posted_batch_count`); solo l'eccedenza aumenta `batch_count`. Il rapporto porta `plan_line` (`planned_before`, `posted_before`, `from_plan`, `extra`, `remaining`). Firma e permessi invariati |
| `record_stock_exit` | **092** | Scarto o reso al fornitore di materia prima: registro **e** lotti (`inventory_movement_lots`), lotto esplicito (`P0057` da indicare, `P0054` insufficiente), quota senza lotto dichiarata. `record_inventory_movement` usa la stessa attribuzione |
| `close_counter_batch` (v3) | 072→077→**092** | Righe `{counted, waste}`: differenza sul saldo = `manual_adjustment` (né vendita né scarto), scarto ≤ contato (`P0058`), riga in `counter_counts`; saldo cambiato = `P0053` per riga |
| `record_finished_goods_waste` | 059→**092** | Chiave di comando e controllo sotto lock: mai oltre il saldo a banco (`P0059`) |
| `open_receipt_for_order` | 061 | Find-or-create atomico della sessione di ricevimento |
| `receive_delivery_note` | **094** | DDT → catalogo → ricevimento in una transazione: prodotti nuovi (senza prezzo), collegamenti verificati, righe con ciò che riporta il documento, carico **via `complete_purchase_receipt`** (nessun write-path nuovo sul ledger). Chiave di comando (`P0270`), stato visto ricontrollato sotto lock (`P0290`), modalità `catalog` senza ricevimento |
| `set_supplier_item_link` / `attach_receipt_document` | **094** | Collegamento verificato articolo del fornitore → ingrediente (`supplier_item_links`, scritta solo dalle RPC); legame fra DDT archiviato e ricevimento, anche a ricevimento chiuso |
| `team_overview`, `team_invite_create / _revoke / _preview / _accept`, `team_member_set_role / _remove / _revoke_link` | **095** | Persone e accessi (ADR 016): unica via per scrivere `org_members` e `org_invites` (grant e policy di scrittura diretta rimossi). Solo titolare, propria organizzazione, mai dal canale (`P0261`); invito con hash del token, 7 giorni, monouso, legato all'email verificata; ultimo titolare protetto (`P0326`, `P0327`); un utente una organizzazione (`P0329`); audit `team.*` |
| `channel_link_start / _status / _revoke / _claim` | 088→**095** | Collegamento del proprio numero o chat: `channel` esplicito, uno aperto per (utente, canale), consumo atomico del codice, tentativi in `whatsapp_link_attempts`. I nomi `whatsapp_link_*` restano come wrapper del canale `whatsapp` |
| `rotate_pos_webhook_secret` | 062 | Ruota il segreto HMAC per-config della cassa |
| `create_organization` | 011 | Onboarding org + membership |
| `current_account_type` | 012 | account_type org (usato da middleware + workspace guard) |
| `archive_stale_draft_receipts` | **096** | Gusci di ricevimento (bozza vuota, senza documento, oltre 7 giorni) annullati in UNA scrittura che ricontrolla righe e `last_line_id` al momento della modifica. SECURITY INVOKER (RLS e guardia dei ruoli invariate). L'indice ricevimenti la chiama in best-effort; senza la 096 l'app usa il percorso precedente |
| `reporting_stock_overview`, `reporting_orders_overview` | **097** | Riepiloghi di Analytics e del dettaglio della giornata sull'INTERO insieme (oltre il `max_rows` 1000 di PostgREST): scorte (righe, senza prezzo, valore noto e positivo, «da riordinare» con la regola di `stockRowState`, stati, primi 5 per valore, avvisi) e ordini aperti (conteggio, importi noti, senza importo, stati). Due funzioni e non una: le fonti restano indipendenti. SQL, STABLE, SECURITY INVOKER (viste `security_invoker`, RLS di chi chiama; un id altrui dà insiemi vuoti); `authenticated` sì, `anon` no. Senza la 097 (PGRST202) l'app ricade sulle letture complete a pagine |
| `save_oven_profile` | **099** | Dati del forno per ricetta (pezzi per infornata, minuti di preparazione, riposo o lievitazione, cottura) e infornate insieme del forno dell'organizzazione (creato al primo salvataggio, poi aggiornato). Scrive solo le chiavi presenti; owner e baker (viewer `P0050`), `P0042` valori fuori limite o chiave sconosciuta, `P0002` ricetta altrui. SECURITY DEFINER: `production_resources`, `recipe_oven_profiles` e `resource_occupations` hanno RLS di sola lettura e scrittura revocata; le occupazioni non hanno ancora una via di scrittura dall'app |

⚠️ I primi quattro scrivono tutti su `inventory_movements`: vedi il rischio doppio
conteggio in [`../modules/inventory/AGENTS.md`](../modules/inventory/AGENTS.md).

## RLS — confine dati

- Ogni tabella di dominio ha RLS attiva, filtrata per `current_organization_id()`.
- È il **terzo livello** di difesa workspace (dopo middleware e layout guard): non
  affidarti solo all'app, ma non indebolire mai le policy.
- Il trigger `update_inventory_level_from_movement` è `SECURITY DEFINER` apposta:
  `inventory_levels.current_quantity` non ha policy di INSERT per utenti normali.

- **Agente nel sito (101)**: `whatsapp_links.channel` ammette `web`; il vincolo `whatsapp_links_channel_identity`
  lega l'identità (`web:<user_id>`) al proprietario della riga, senza numero. Le righe `web` le apre solo il server
  (service role, `ensureWebLink`): le RPC `channel_link_*` non le creano. Bucket privato `agent-media` **senza
  policy**: i file dell'agente si leggono e scrivono solo dal server.

## Anti-pattern

- ❌ Editare un file in `migrations_v2/` già applicato.
- ❌ Aggiungere logica in `migrations/` (legacy).
- ❌ RPC senza check `current_organization_id()` / senza `revoke ... from public, anon`.
- ❌ Modificare `database.types.ts` a mano invece di rigenerarlo.

## Validazione

Test SQL in `tests/` (es. `marketplace_rls.test.sql`, `ordering_production_rpc.test.sql`).
Dopo una migration: rigenera i types, poi `npm run typecheck` nell'app.
