# ADR 007 — Origine del prezzo dell'ingrediente

**Data:** 2026-11-26 · **Stato:** **approvato e implementato (opzione B, migration 069; precisione 070)** — approvato dall'utente il 2026-11-27 · **Area:** catalog / documents / SQL
**Origine:** remediation UX V4 «Provenienza del numero» (PB-03, UX-16; `UX_REMEDIATION_REPORT.md` V0.5 punto 4)
**Schema:** `supabase/migrations_v2/069_ingredient_price_events.sql`. Test: `supabase/tests/ingredient_price_events.test.sql`.
Le sezioni «Contesto» e «Opzioni» descrivono lo stato **prima** della 069; la decisione e l'implementazione sono in fondo.

## Estensione del 17 dicembre 2026 per i DDT

La migrazione 148 aggiunge la provenienza `ddt_provisional`. Dopo la registrazione del DDT,
il titolare o un collaboratore con permessi di scrittura può controllare l’anteprima e scegliere
se applicare al catalogo i soli prezzi mancanti. Il netto si divide per la quantità documentata
nell’unità del prodotto, anche quando il conteggio iniziale è zero. I formati da chiarire e i prezzi
in conflitto restano esclusi. La funzione `ddt_prices` ricontrolla l’anteprima prima di scrivere.

L’evento rimanda alla riga del documento. Il catalogo e i costi delle ricette distinguono i valori
provvisori. Una fattura verificata può sostituirli anche a parità di importo. La sola conferma del
ricevimento continua a lasciare invariati i prezzi. La prova SQL è in
`supabase/tests/ddt_provisional_prices.test.sql`.

## Contesto

Il food cost (`v_recipe_costs`, `v_recipe_cost_breakdown`, 021) usa `ingredient_products.unit_price`, una
**cache senza origine** (003: «ultimo prezzo pagato. Source of truth = order_line_items.unit_price_snapshot»).
Il commento non descrive più il sistema. Oggi la cache viene scritta da **cinque** percorsi, e nessuno lascia
traccia di sé:

| Percorso | Dove | Cosa scrive | Unità |
|---|---|---|---|
| Modifica manuale dell'ingrediente | `modules/catalog/repository.ts` (insert/update `unit_price`) | qualunque valore | quella del prodotto |
| Verifica fattura senza anomalie | `modules/documents/service.ts:282` | `document_line_items.unit_price` | **nessuna conversione** dall'unità della riga |
| Ricezione ordine marketplace | `receive_marketplace_order` (023 → 053) | snapshot della riga ÷ fattore | convertita |
| Ricezione storica | `receive_purchase_order` (019, deprecata), `037` | `unit_price_snapshot` | nessuna conversione |
| Listino fornitore | `supplier_price_list` (con `valid_from`) | **non** scrive la cache | — |

La ricezione attuale (`complete_purchase_receipt`, 035/059) **non** aggiorna il prezzo.

C'è una circolarità. Le bozze d'ordine copiano il prezzo dell'anagrafica nello snapshot
(`modules/ordering/service.ts`: `unitPriceSnapshot: product.unitPrice`). Quindi un prezzo inserito a mano
finisce sul primo ordine successivo e da lì sembra «venire» dall'ordine. Uno snapshot d'ordine uguale alla
cache non prova da dove venga il prezzo.

## Cosa fa V4 senza schema nuovo (implementato)

`modules/catalog/price-origin.ts` (puro, testato) confronta il prezzo corrente solo con **fatti registrati**:

1. uguale (a meno della conversione di unità) allo snapshot della **riga d'ordine più recente** (ordine
   inviato, confermato, parziale o ricevuto): «Ultimo prezzo registrato da ordine del 20/11/2026 (Molino
   Rossi)», con link all'ordine e l'avvertenza esplicita «non è un prezzo confermato da DDT o fattura»;
2. altrimenti, uguale a una voce **attiva di listino**: «Coincide con il listino … valido dal …»;
3. altrimenti «**Prezzo inserito a mano o di origine non registrata**», con il fatto vicino che non coincide
   («l'ultimo ordine del … riportava €0,85/kg»).

L'app non dice mai «da fattura» e non mostra uno storico, perché la cache non ne ha uno. Una lettura fallita
diventa «non disponibile», non «inserito a mano».

## Problema da decidere

Per dire «prezzo da fattura verificata del 12/11 (n. 345)» invece di «inserito a mano» serve sapere **chi ha
scritto il prezzo**. È un dato che oggi non esiste. Aggiungerlo cambia la semantica di
`ingredient_products.unit_price`, quindi serve una migration e la decisione spetta all'utente.

## Opzioni

### A — Colonne di origine sulla cache

`ingredient_products` + `unit_price_source` (enum `manual | invoice | order_receipt | price_list | import`),
`unit_price_source_id uuid`, `unit_price_set_at`, `unit_price_set_by`. Ogni write-path le valorizza.

- **Pro:** piccola, una sola migration, lettura banale (nessun join).
- **Contro:** conserva **solo l'ultima** origine e niente storico. Si possono dimenticare: ogni write-path
  futuro deve ricordarsi di scriverle, e un `update unit_price` dal client che non le tocca lascia
  un'origine falsa. Servirebbe un guard di colonna (058), oppure una RPC.

### B — Registro dei prezzi append-only, cache come proiezione (raccomandata)

Nuova tabella `ingredient_price_events` (append-only, stesso schema mentale di `inventory_movements`):
`organization_id`, `ingredient_product_id`, `unit_price`, `unit`, `source` (enum come sopra),
`source_id` (fattura / riga documento / ordine / voce di listino), `recorded_at`, `recorded_by`, `notes`.
`ingredient_products.unit_price` diventa una **proiezione** aggiornata solo da trigger sull'insert, con la
conversione all'unità del prodotto fatta una volta, nel DB.

- Write-path: una RPC `SECURITY DEFINER` `record_ingredient_price(p_ingredient, p_price, p_unit, p_source,
  p_source_id, p_notes)` con org-check, viewer escluso, conversione di unità (P0212 se impossibile).
  `documents.verifyDocument`, la modifica manuale e `receive_marketplace_order` la chiamano. Revoca di
  `UPDATE(unit_price)` al client: guard di colonna come la 058.
- **Pro:** l'origine è un fatto immutabile e il food cost diventa ricostruibile («perché il costo della
  torta è salito il 12/11?»). Corregge anche la scrittura senza conversione della verifica fattura. È lo
  stesso invariante del magazzino (registro → proiezione), quindi niente modello nuovo da imparare.
- **Contro:** migration più ampia (tabella, RLS, trigger, RPC, guard, backfill) e test SQL di isolamento.
- **Backfill onesto:** un solo evento per ingrediente con `source = 'unknown'` e `recorded_at` = migration.
  **Nessuno storico ricostruito** dagli snapshot d'ordine, perché li presenterebbe come prezzi pagati.

### C — Solo lettura: confronto anche con le fatture verificate

Senza schema: aggiungere a `priceOrigin` il confronto con l'ultima `document_line_items.unit_price` di
una fattura `matched` per l'ingrediente.

- **Pro:** zero migration.
- **Contro:** è ancora una **coincidenza**, non un'origine. Un prezzo inserito a mano uguale a quello in
  fattura verrebbe etichettato «da fattura». E la scrittura senza conversione di unità resta. Non risolve
  il problema, lo nasconde meglio: **scartata** come soluzione, accettabile solo come ponte esplicitamente
  etichettato «coincide con la fattura …».

### D — Non fare niente

La UI resta come V4 («inserito a mano o di origine non registrata»). È onesta ma non risponde alla domanda
del titolare su quali prezzi siano verificati.

## Raccomandazione

**Opzione B**, in una migration dedicata. Il numero è il **primo libero al momento dell'approvazione**
(V5 ha usato la 066 e la 067; l'ADR 006, anch'esso proposto, prenderà a sua volta il primo libero). Insieme vanno fatte la RPC `record_ingredient_price` e il guard di colonna. La UI di V4 cambia
solo in `priceOrigin`, che legge l'ultimo evento invece di confrontare i numeri. V6 («prima ricetta con
costo») può partire anche prima, mostrando l'origine di V4.

Da decidere con l'utente:

1. B, A o D;
2. se la verifica fattura deve continuare ad aggiornare il prezzo in automatico o proporlo («applica i 3
   prezzi della fattura»);
3. se il listino deve scrivere la cache quando è l'unico fornitore dell'ingrediente (oggi no).

## Conseguenze se approvata

- Nuovi test SQL: isolamento tra organizzazioni sul registro prezzi, RPC (viewer, org-check, unità),
  trigger di proiezione, guard di colonna, backfill.
- `scripts/db/chain.sh` (`CHAIN`) e `scripts/db/local.sh` (`SUITE`) aggiornati.
- `lib/database.types.ts` aggiornato a mano (tabella ed enum).
- Il commento 003 su `unit_price` va corretto nella nuova migration (`comment on column`).

## Decisione (2026-11-27)

L'utente ha approvato:

1. **Opzione B**: registro append-only `ingredient_price_events`, cache come proiezione.
2. **Fattura verificata: il prezzo è PROPOSTO, l'utente applica.** Niente più scrittura automatica dopo la
   verifica: il documento mostra «Applica i N prezzi della fattura» con il prima/dopo per riga.
3. **Listino**: non scrive la cache, come prima.
4. **Backfill onesto**: un evento `unknown` per ingrediente con prezzo, `recorded_at` = migration, nessuno
   storico ricostruito dagli snapshot d'ordine.

## Implementazione (migration 069)

**SQL** (`069_ingredient_price_events.sql`, registrata in `CHAIN` dopo la 068):

- Tipo `ingredient_price_source` (`manual | invoice | order_receipt | price_list | import | unknown`).
- Tabella `ingredient_price_events` (`seq` identity per l'ordine totale, FK composita
  `(organization_id, ingredient_product_id)` → `ingredient_products (organization_id, id)`, vincolo nuovo
  `ingredient_products_org_id_key`). RLS: solo SELECT per org; `insert/update/delete/truncate` revocati a
  `anon`, `authenticated`, `service_role`. Indice unico parziale: una riga di fattura si applica una volta.
- **Proiezione** `trg_ingredient_price_projection` (AFTER INSERT, definer): `unit_price` = prezzo
  dell'evento ÷ `unit_conversion_factor(evento, prodotto)`, arrotondato a 4 decimali (**8 dalla 070**, vedi
  la nota sulla precisione); **P0212** se non
  convertibile. «Ultimo evento» = `seq` più alto (non `recorded_at`, uguale in tutta la transazione); la
  funzione interna blocca la riga del prodotto prima dell'insert, così l'ordine di `seq` coincide con
  l'ordine di proiezione anche con transazioni concorrenti.
- **Guard** `trg_ingredient_price_guard` (BEFORE INSERT/UPDATE su `ingredient_products`), **più stretto
  della 058**: `unit_price` cambia solo dentro la proiezione (flag di transazione impostato dal trigger
  definer), per **qualunque** writer, client, RPC definer o service role (**P0214**). Il client non inserisce
  prodotti con prezzo. Un writer di sistema (seed, service role) sì: `trg_ingredient_price_seed_event` lo
  registra come evento `unknown`, così ogni prezzo non nullo ha un evento. Cambio di `unit`: il guard
  riproietta l'ultimo evento nella nuova unità (NULL se non convertibile: «Prezzo da inserire»).
- **RPC** `record_ingredient_price(p_ingredient_product_id, p_unit_price, p_unit, p_source, p_source_id,
  p_notes)` (definer): utente e org (P0001/P0043), viewer escluso (**P0050**), ingrediente dell'org
  (**P0045**), fonti dal client solo `manual | invoice | import` (**P0216**), prezzo ≥ 0 (**P0217**).
  `invoice` richiede la riga di una fattura `matched` dell'org con stesso ingrediente, prezzo e unità
  (**P0215**) ed è idempotente per riga. Solo `invoice` ha `source_id`.
- Funzione interna `record_ingredient_price_event(...)` (execute a nessun ruolo client): usata dalla RPC e
  dalle ricezioni.
- `receive_marketplace_order` v3 (da 053): il prodotto creato nasce senza prezzo; il prezzo della riga
  diventa un evento `order_receipt` (`source_id` = PO specchio) nell'unità della riga, convertito dalla
  proiezione. `receive_purchase_order` (037, deprecata, execute revocato in 048) fa lo stesso, così il guard
  non ha eccezioni.
- Backfill: `backfill_ingredient_price_events()` (idempotente, non esposta) eseguita dalla migration prima
  del trigger di proiezione.
- `comment on column ingredient_products.unit_price` corretto: è una proiezione.

`source_id` per fonte: `invoice` → `document_line_items.id`; `order_receipt` → `purchase_orders.id`;
`manual`, `import`, `unknown` → NULL.

**App**:

| Write-path | Prima | Ora |
|---|---|---|
| Creazione ingrediente (`catalog.createIngredient`) | insert con `unit_price` | insert senza prezzo + RPC `manual` (o `import`) |
| Modifica ingrediente (`catalog.updateIngredient`) | update `unit_price` | patch senza prezzo; se il prezzo cambia, RPC `manual` (dopo l'eventuale cambio di unità). Un prezzo registrato non si cancella |
| «Completa il costo» (V6, `completeRecipeCost`) | `updateIngredient` | idem: evento `manual` |
| Import ricette (`recipe-import`) | nessun prezzo | nessun prezzo (passa `source='import'` per il futuro) |
| Verifica fattura (`documents.matchDocumentToOrder`) | update senza conversione di unità | **nessuna scrittura**: conta la proposta (`pricesToApply`) |
| «Applica i N prezzi della fattura» (`documents.applyInvoicePrices`) | — | RPC `invoice`, `source_id` = riga; conversione nel DB |
| Ricezione marketplace / storica | update della cache | evento `order_receipt` |
| Listino | non scrive | non scrive |

`lib/database.types.ts`: `unit_price` tolto da `Insert`/`Update` di `ingredient_products` (il typecheck
trova un nuovo write-path diretto), tabella, enum e RPC aggiunti.

**UI**: `priceOrigin` (`modules/catalog/price-origin.ts`) legge l'**ultimo evento**: «Da fattura n. 345 del
12/11/2026 →» (link al documento, «Applicato dal titolare il …»), «Inserito a mano da te il …», «Da
ricezione ordine del … (fornitore) →» con l'avvertenza che non è un prezzo da fattura, «Da import …», «Di
origine non registrata (prima del registro)». Chi ha registrato si dice per ruolo («da te», «dal
titolare»…): l'app non ha profili con nomi. La scheda ingrediente (`#prezzo`) mostra lo **storico prezzi**,
solo dagli eventi. Il documento verificato mostra `InvoicePricesPanel` (prima/dopo nell'unità
dell'ingrediente, righe già applicate, non convertibili o superate da una riga successiva).

**Fuori scope / residui**: la ricezione engine (`complete_purchase_receipt`) continua a non aggiornare il
prezzo, come prima. «Ultimo prezzo» di Analisi resta il prezzo della riga d'ordine. Gli ordini in bozza
copiano ancora il prezzo dell'anagrafica nello snapshot (non è più un problema di origine: l'origine non si
deduce più dagli snapshot).

**Nota sulla precisione (migration 070, pre-V7, 2026-11-27).** La 069 proiettava con `round(…, 4)` su una
colonna `NUMERIC(10,4)` (003): €0,45/kg su un prodotto in grammi diventava 0,0005 €/g invece di 0,00045
(**+11%** sul food cost), lo stesso per l → ml; anche il registro (`NUMERIC(12,4)`) troncava un prezzo dato
al grammo. La direzione (prezzo ÷ fattore) era giusta e non cambia. La `070_ingredient_price_precision.sql`
porta `ingredient_products.unit_price` e `ingredient_price_events.unit_price` a **`numeric(18,8)`**,
ridefinisce proiezione e guard con `round(…, 8)` (la scala della colonna), riproietta l'ultimo evento di ogni
ingrediente e ricrea identiche le cinque viste che leggono la colonna. Nella stessa migration
`v_ingredient_purchase_stats` (l'«ultimo prezzo» di Analisi) converte `first_price`, `last_price` e
`total_quantity` nell'unità del prodotto (÷ fattore; NULL se la riga d'ordine non è convertibile): prima
mostrava €0,45 «/g» per un ordine a €0,45/kg. Limite: gli eventi `unknown` del backfill 069 erano già
arrotondati nell'unità del prodotto e restano così finché non si registra un nuovo prezzo. Lato app i prezzi
unitari si formattano con `lib/price-format.ts` (fino a 8 decimali sotto 0,01 e, per g/ml, il derivato
€/kg o €/l). Test: `supabase/tests/price_precision.test.sql`.

**Rollout**: 066 → 067 → 068 → **069** → **070** prima del deploy dell'app (`supabase/migrations_v2/PRODUCTION_ROLLOUT.md`
§10). Un'app vecchia contro un DB con la 069 fallisce sulle scritture di prezzo (P0214), non le perde in silenzio.
