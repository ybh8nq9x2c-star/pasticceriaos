# VOLUME 0 — Glossario e principi invarianti

> Collana: **Manuale BakeryOS** · [Indice generale](INDEX.md)
> Fonte: codice reale (`modules/`, `supabase/migrations_v2/`), non descrizioni aspirazionali.
> Ultimo allineamento: commit `371b0c7`, migration `056`.

---

## 0.1 Glossario del dominio

I termini sono definiti **come esistono nel codice**, con la tabella/modulo che li incarna.

| Termine | Definizione operativa | Dove vive |
|---|---|---|
| **Organizzazione** | Il tenant: una pasticceria (`account_type='customer'`) o un fornitore (`account_type='supplier'`). Ogni dato operativo è scopato per `organization_id`. | `organizations`, `org_members` (002, 012) |
| **Workspace** | L'interfaccia legata all'`account_type`: bakery (`app/(main)`) o fornitore (`app/supplier`). Stesso codebase, due esperienze. | `middleware.ts`, `modules/identity/workspace.ts` |
| **Materie prime** | Gli ingredienti acquistati (farina, uova…). Dominio inventariale #1. Anagrafica in `ingredient_products`, giacenza derivata dai movimenti. | `modules/catalog`, `modules/inventory` |
| **Prodotti finiti** | Ciò che la pasticceria produce e vende (cannoncini, torte). Dominio inventariale #2, **separato** dal primo. Identificati dalla **ricetta** (`recipe_id`). | `finished_goods_movements/levels` (050) |
| **Ledger** | Registro **append-only** dei movimenti. Due ledger: `inventory_movements` (materie prime, 005) e `finished_goods_movements` (finiti, 050). È la **source of truth**: non si aggiorna, si appende. | migration 005, 050 |
| **Proiezione** | Tabella derivata dal ledger via trigger (`inventory_levels`, `finished_goods_levels`). Mai scritta dall'app. Se diverge dal ledger è un bug, e la riconciliazione notturna lo segnala. | trigger in 005/050, check in 055 |
| **Movimento** | Una riga di ledger: delta firmato + tipo + riferimento + attore. Tipi materie prime: `purchase_receipt`, `production_usage`, `sale_deduction`(legacy), `waste`, `return_to_supplier`, `manual_adjustment`, `initial_stock`. Tipi finiti: `production_output`, `sale_deduction`, `sale_reversal`, `manual_adjustment`, `waste` (056). | 005, 050, 056 |
| **Ricetta** | Anagrafica di un prodotto finito: BOM (ingredienti+quantità+unità), porzioni base, `yield_quantity`, prezzo di vendita opzionale. | `recipes`, `recipe_ingredients` (004) |
| **BOM / distinta base** | Le righe `recipe_ingredients`. Viene "esplosa" **solo dalla produzione** (mai dalla vendita). | 004, RPC `complete_production_plan` |
| **Piano di produzione** | Cosa si produce in una data: righe ricetta × infornate. Stati: `draft` → `in_progress` → `completed` (o `cancelled`). Il **completamento** è l'atto contabile. | `production_plans/_items`, RPC v4 (050) |
| **Infornata (batch)** | Unità di pianificazione: 1 batch = `base_portions` porzioni della ricetta. | `production_plan_items.batch_count` |
| **Ordine fornitore (acquisto)** | `purchase_orders` + `order_line_items`: ordine di materie prime a un fornitore, inviato via email o specchiato dal marketplace. Stati: `draft→sent→confirmed→partial→received` (+`cancelled`), con `dispatch_outcome` per l'invio onesto (047). | `modules/ordering` |
| **Ricevimento (goods receipt)** | L'**unico ingresso a magazzino** materie prime: `purchase_receipts` + righe. Da DDT PDF, scanner o manuale. Contabilizzazione via RPC `complete_purchase_receipt` (delta-idempotente, guardia unità 054). | `modules/goods-receipts`, 035/049/054 |
| **DDT** | Documento di trasporto del fornitore. Parsato best-effort da PDF (`ddt-parser.ts`), sempre archiviato in `commercial_documents`. | `modules/goods-receipts`, `modules/documents` |
| **GS1 / lotto / scadenza** | Barcode strutturati (GTIN, lotto, scadenza, SSCC) letti dallo scanner; generano `ingredient_batches` alla contabilizzazione per tracciabilità HACCP/FEFO. | `gs1.ts` (039), `ingredient_batches` |
| **FEFO** | *First Expired First Out* — in UI: «a partire da quelli che scadono prima». La produzione (060/063) attribuisce il consumo ai lotti in questo ordine; la pagina Lotti separa «Scaduto · verifica» (nessun suggerimento d'uso) da «In scadenza» (ricette suggerite). Gli scaduti sono ancora allocabili dalla 063: fix previsto in U3 con la 066. | `v_expiring_batches`, dashboard |
| **Ordine cliente (prenotazione)** | `customer_orders`: prenotazione con data/ora ritiro (torte). Alimenta il fabbisogno del piano produzione. Stati: `pending→confirmed→in_production→ready→delivered` (+`cancelled`). NON è una vendita. | `modules/customers` |
| **Vendita** | `sales` + `sale_lines`: uno scontrino (manuale o POS). Se la riga è risolta su una ricetta → movimento `sale_deduction` sui **finiti**. Stati vendita: `processed`, `partially_linked`, `unlinked`, `reversed`, `void`. Stati riga: `deducted`, `unlinked`, `no_bom`, `unit_mismatch`. | `modules/sales`, RPC `ingest_sale*` (050) |
| **POS** | La cassa. Integrazione via webhook firmato (MiPOS, HMAC-SHA256): eventi in `pos_events` (idempotenti), poi motore vendite. | `modules/pos`, 044/050 |
| **Mappatura POS** | `product_mappings`: SKU/PLU della cassa → ricetta (+ `portions_per_unit`). Senza mappatura la vendita è registrata ma **non scala nulla** (`unlinked`). Superficie unica: wizard `/sales/pos`. | `modules/pos` |
| **Scontrini della cassa** (ex «Inbox POS») | `/sales/inbox`: ogni evento della cassa e il suo esito (elaborato/fallito/stornato/non collegato), con «Riprova importazione» (errore cassa) e «Collega prodotto e aggiorna la quantità» (righe già registrate). I dati grezzi stanno in «Dati ricevuti dalla cassa». | `pos/service.ts` |
| **Replay / Relink** | Replay: rielabora un evento `failed` (idempotente). Relink: dopo aver mappato un prodotto, ricollega le righe `unlinked` di una vendita GIÀ registrata e scala i finiti solo per quelle (RPC `relink_sale_lines`). | `pos/service.ts`, 050 |
| **Storno (reversal)** | Annullo/reso: movimenti **inversi** sui finiti (`sale_reversal`), storia intatta. Mai delete. | RPC `reverse_sale*` |
| **Rimanenza teorica** | Vista `v_finished_goods_daily_theoretical`: per prodotto/giorno, `produced − sold − wasted` (056). Risponde a "quanto dovrebbe esserci sul banco". È **derivata**, non un magazzino. | 046 + 056 |
| **Invenduto / waste (finiti)** | Movimento `waste` (delta negativo) sul ledger finiti: il gesto di fine giornata. Registrabile in 1 tap dal blocco rimanenze della dashboard. | 056, `RecordWasteButton` |
| **Marketplace** | Il ponte cliente↔fornitore dentro BakeryOS: catalogo fornitore, connessioni via chiave, **ordine canonico condiviso** `marketplace_orders` (una sola riga, letta da entrambe le parti via RLS). | `modules/marketplace`, 012–016, 051–053 |
| **Connessione** | `supplier_customer_connections`: il legame pasticceria↔fornitore, creato riscattando una chiave (`PSOS-…`) generata dal fornitore. | 013, RPC `connect_supplier_by_key_hash` |
| **PO specchio** | Alla ricezione di un ordine marketplace `delivered`, la RPC `receive_marketplace_order` crea un `purchase_order` locale (FK `marketplace_order_id` UNIQUE = idempotenza) e carica le materie prime. | 023 + 053 |
| **Portale fornitore (token)** | Superficie separata `/portal/[token]` per fornitori SENZA account: link JWT firmato (`SUPPLIER_TOKEN_SECRET`), niente sessione Supabase. Vede solo i `purchase_orders` legati al token; revoca via `portal_token_version`. | `modules/portal` |
| **Registrato / Atteso / Da verificare** | Le tre etichette uniformi di scorte, ricevimento e documenti (V1, `lib/fact-state.ts`). *Registrato*: risulta dal registro dei movimenti, o il documento è confrontato con l'ordine. *Atteso*: residuo (ordinato − ricevuto) di ordini inviati/confermati/parziali, nella stessa unità del magazzino; non è stock. Conta solo i `purchase_orders`: un ordine condiviso del marketplace entra nell'atteso solo quando diventa ordine d'acquisto, cioè alla consegna. *Da verificare*: scorta sotto zero, documento da confrontare o con differenze, ordine con invio non attestato, riga d'ordine in un'altra unità, riga di ricevimento diversa dall'atteso. | `lib/fact-state.ts`, `components/ui/QuantityFact.tsx` |
| **Da fare (Magazzino)** | Stato operativo di un ingrediente con saldo non negativo sotto una soglia positiva. Il gesto proposto è **Ordina**. **Da verificare** indica un saldo sotto zero e propone **Conta e rettifica**. **Registrato** indica le altre righe e apre la scheda. | `lib/inventory-row-state.ts` |
| **Zero registrato (Magazzino)** | Un saldo a zero con soglia zero rimane **Registrato**. Lo stesso saldo con soglia positiva indica una scorta esaurita da riordinare. Nelle schede la provenienza distingue lo zero registrato da un inventario da inizializzare o da una lettura fallita. | `lib/inventory-row-state.ts`, `modules/inventory/answer.ts` |
| **Atteso (Magazzino)** | Residuo degli ordini d’acquisto aperti, nella stessa unità della giacenza. Si legge separatamente dal saldo. Righe con invio non attestato o in un’altra unità richiedono controllo. Se la fonte degli ordini manca, compare **Atteso non disponibile**. | `lib/fact-state.ts`, `app/(main)/inventory/page.tsx` |
| **Ricevuta di passaggio** | V5 (PB-01): dopo ricevimento, prenotazione → piano, prenotazione → consegna, piano → esito e vendita, lo stesso riquadro dice **chi ha confermato cosa** (dal registro: «da te» / «da un altro utente dell'organizzazione» / «autore non registrato»), l'effetto, il **residuo** («niente in sospeso» se non c'è) e la **prossima azione** con il link. | `lib/passage-receipt.ts`, `components/shared/PassageReceipt.tsx` |
| **Bozza su questo dispositivo** | V5: vendita manuale, carrello, piano nuovo e revisione import si salvano nel `localStorage` del browser, con ora di salvataggio e riga aperta. **Non** è sul server: non la vede un collega né un altro telefono, si perde cancellando i dati del browser, scade dopo 7 giorni. La chiave di richiesta sta nella bozza: ritentare non duplica. | `lib/device-draft.ts`, `components/shared/useDeviceDraft.ts` |
| **Preflight di produzione** | V5: cosa farà la conferma prima del tap, con le regole della RPC: consumo per ingrediente, lotti FEFO, lotti scaduti non usati, righe da decidere. Solo letture. | `modules/production/preflight.ts` |
| **Esito di invio** | Lessico unico (`DISPATCH_COPY`): «Email inviata» (attestata), «Ordine salvato · invio da verificare» (pending), «Invio non riuscito · riprova o invia a mano» (failed, con «Riprova invio»), «Da inviare a mano» (nessun canale). «Riprova» compare solo su failed. | `modules/ordering/status-display.ts` |
| **Zero registrato / Da inizializzare / Non disponibile** | I tre stati onesti della scheda «Quanto ho adesso?» (V3, `modules/inventory/answer.ts`). *Zero registrato*: c'è una storia di movimenti e il saldo è 0. *Inventario ancora da inizializzare*: nessun movimento mai, quindi lo 0 della proiezione non è un dato. *Dato non disponibile*: lettura fallita, proiezione mancante o saldo che nessun movimento spiega. Solo il primo mostra un numero. | `modules/inventory/answer.ts` |
| **In arrivo / Previsto in uso** | Quantità future della scheda risposta, sempre separate dal saldo e mai sommate. *In arrivo*: residuo per riga degli ordini d'acquisto aperti (materie prime) o produzione dei piani aperti (finiti). *Previsto in uso*: fabbisogno dei piani futuri non completati (materie prime) o pezzi prenotati dai clienti (finiti). | `modules/inventory/answer.ts` |
| **Fonte del movimento** | Origine apribile di un movimento (V4, `modules/inventory/provenance.ts`): ricevimento (→ documento d'origine), ordine, piano di produzione, vendita. Link solo se il riferimento è riletto nella stessa organizzazione; rettifica, scarto, carico iniziale e reso mostrano il motivo registrato. | `provenance.ts`, `MovementSourceLink` |
| **Origine del prezzo** | Da dove viene il prezzo corrente dell'ingrediente: l'**ultimo evento** del registro prezzi (`ingredient_price_events`, 069, ADR 007). *Da fattura n. … del …* (applicato da una fattura verificata), *inserito a mano da … il …*, *da ricezione ordine del …*, *da import*, *di origine non registrata (prima del registro)* per i prezzi esistenti prima della 069. Lo storico mostrato viene solo dagli eventi. | `price-origin.ts`, ADR 007 |
| **Registro prezzi** | `ingredient_price_events`: append-only, RLS per org, nessuna scrittura diretta dal client. `ingredient_products.unit_price` ne è la **proiezione** (trigger, conversione nell'unità del prodotto, P0212). Unico write-path: RPC `record_ingredient_price` (e le ricezioni). Guard P0214 su ogni altra scrittura del prezzo. | 069, ADR 007 |
| **Documento commerciale** | `commercial_documents` + righe: DDT/fatture/conferme. Motore di **verifica** (confronto a 3 livelli contro l'ordine; nel codice *matching*) con anomalie tipizzate; in UI «Da verificare · da confrontare», «Da verificare · N differenze», «Registrato»; fattura verificata aggiorna la cache prezzi. | `modules/documents` |
| **Anomalia documento** | Differenza tipizzata documento↔ordine: `quantity_mismatch`, `price_mismatch`, `extra_item`, `total_mismatch`. Si risolvono una a una; a zero aperte il documento torna `matched`. | `documents/service.ts` |
| **Riconciliazione notturna** | `run_nightly_reconciliation()` (055, pg_cron 02:30 UTC): drift ledger↔proiezioni (entrambi i domini), anomalie unità, guardia multi-org. Log SEMPRE in `reconciliation_runs`; notifica in-app SOLO su anomalie. | 055 |
| **Notifiche** | `notifications` per-org (`info/warn/error`): scadenze (cron 034) e riconciliazione (055), con dedup giornaliera. | 032, 034, 055 |
| **Idempotency key** | Chiave client-side (UUID per mount) che rende il "piazza ordine" marketplace ripetibile senza duplicati: stesso key ⇒ stesso ordine, retry = successo. | 014 + 051 |
| **Food cost** | Costo ingredienti per porzione dalla BOM, con conversioni unità esplicite (g↔kg, ml↔l) e **esclusione onesta** dei non convertibili. | viste 021 |
| **Costo calcolabile / incompleto** (V6) | Il costo per porzione è **calcolabile** solo se la ricetta ha ingredienti, **ogni** riga ha un prezzo con unità convertibile e la resa (porzioni) è > 0. Altrimenti è **«Costo incompleto: N ingredienti senza prezzo»** (o «con unità da correggere»): mai uno 0 implicito, mai la somma parziale spacciata per costo. Stessa regola in SQL (`v_recipe_costs`) e in TS (`modules/reporting/cost-status.ts`). | 021, V6 |
| **Margine stimato sugli ingredienti** (V6) | (prezzo di vendita − costo ingredienti per porzione) ÷ prezzo di vendita. Si chiama sempre così: **manodopera, energia e altri costi non sono inclusi**. Senza prezzo di vendita non c'è margine. | V6 |
| **Traccia di attivazione** (V6) | Il percorso del primo giorno scelto dal titolare: **prima ricetta** (traguardo: «so quanto costa una porzione di un mio prodotto»), **prima consegna**, **primo piano**. La checklist conta solo i passi della traccia; la cassa è facoltativa. La scelta vive su questo dispositivo. | `lib/activation.ts` |
| **CI** | GitHub Actions: `tsc` + vitest + catena `migrations_v2` da zero + 5 test SQL transazionali + smoke riconciliazione. | `.github/workflows/ci.yml` |

## 0.2 Unità di misura

Enum `unit_of_measure`: `g, kg, ml, l, pz, bustina, foglio` (001). Conversioni ammesse **solo** metriche: `g↔kg`, `ml↔l` (fattori 1000/0.001), definite UNA volta in `unit_conversion_factor` (SQL, 021) e specchiate in TS (`modules/goods-receipts/units.ts`). Tutto il resto è **non convertibile**: i write-path che incontrano un'incompatibilità **falliscono con errore esplicito** (errcode `P0212` nel receiving 053/054), mai fallback silenzioso.

## 0.3 Invarianti non negoziabili

Queste regole sono **imposte dal DB** (trigger, CHECK, RPC, RLS), non solo dal codice applicativo. Qualsiasi modifica che le indebolisce è un bug di dominio.

1. **Due domini inventariali separati.** Materie prime (`inventory_*`) e prodotti finiti (`finished_goods_*`) hanno ledger, proiezioni e regole distinti. Nessuna operazione muove entrambi tranne il **completamento produzione** (che è esattamente il ponte: −materie, +finiti, in una transazione).
2. **Il ledger è la verità; le proiezioni sono derivate.** `inventory_levels` e `finished_goods_levels` si aggiornano SOLO via trigger (`update_inventory_level_from_movement`, `apply_finished_goods_movement`). L'app non ha policy di UPDATE su di esse.
3. **Il ledger è append-only.** Le correzioni sono nuovi movimenti (rettifica, storno), mai update/delete di movimenti passati.
4. **La produzione consuma materie prime e crea finiti.** `complete_production_plan` (v4, 050): movimenti `production_usage` (negativi, con conversione unità, 043) + `production_output` (positivi), atomici, idempotenti (piano già `completed` ⇒ errore, non doppio conteggio).
5. **La vendita tocca SOLO i prodotti finiti.** `ingest_sale`/`ingest_sale_system` (050) creano `sale_deduction` su `finished_goods_movements` per le righe risolte su ricetta. **Nessuna esplosione BOM alla vendita, nessun movimento su materie prime.** Descrivere la vendita come "scarico ingredienti" è un errore concettuale (era il modello pre-050, superato).
6. **La ricezione aumenta SOLO le materie prime.** `complete_purchase_receipt` (049+054): movimenti `purchase_receipt` positivi **nell'unità del prodotto** (conversione metrica o errore `P0212`), delta-idempotenti via `qty_posted`, lotti HACCP se c'è scadenza.
7. **Storni e resi vendita ripristinano SOLO i finiti** (`sale_reversal`, positivo).
8. **Prodotto non mappato ≠ errore.** Una riga vendita senza ricetta viene **registrata** (`unlinked`) senza scaricare nulla: verità onesta + rimedio (mappatura→relink). Il POS non può corrompere lo stock in silenzio.
9. **Idempotenza sugli eventi esterni.** `pos_events` UNIQUE su `(org, provider, store, receipt, event_type)`; `sales` UNIQUE su `(org, source, external_sale_id)`; ordine marketplace UNIQUE su `(customer_org, idempotency_key)`; PO specchio UNIQUE su `marketplace_order_id`. Un retry non duplica mai.
10. **RLS su ogni tabella operativa** con scoping per organizzazione via `current_organization_id()` (deterministica, 052). Il service layer aggiunge filtri espliciti dove il leak sarebbe catastrofico (letture marketplace) — difesa in profondità, non alternativa.
11. **Le scritture critiche passano da RPC transazionali** SECURITY DEFINER con org-check interno: `complete_purchase_receipt`, `complete_production_plan`, `ingest_sale(_system)`, `reverse_sale(_system)`, `relink_sale_lines`, `create_purchase_order`, `mark_order_sent`, `place_marketplace_order`, `receive_marketplace_order`, `connect_supplier_by_key_hash`. Header+righe+effetti = una transazione.
12. **La UI non è mai prova di correttezza.** Ogni esito si verifica sul DB; la riconciliazione notturna (055) è il controllo istituzionale che gli invarianti 1–7 reggono anche domani.

## 0.4 Errori concettuali da evitare (quando si parla del prodotto)

| ❌ Errore | ✅ Realtà |
|---|---|
| "La vendita scarica gli ingredienti via BOM" | La vendita scala i **prodotti finiti**; gli ingredienti li ha già consumati la produzione. (Il modello BOM-alla-vendita è esistito — 042 — ed è stato **superato dalla 050**; alcuni commenti legacy nel codice lo citano ancora: fanno testo i movimenti, non i commenti.) |
| "`inventory_levels` è il magazzino" | È la **proiezione** del magazzino. Il magazzino è `inventory_movements`. |
| "La rimanenza teorica è la giacenza dei finiti" | È `produced − sold − wasted` **del giorno** (vista). La giacenza cumulativa è `finished_goods_levels` (oggi non esposta in UI — vedi VOL-8). |
| "Ordine cliente = vendita" | L'ordine cliente è una **prenotazione** che guida la produzione; la vendita è lo scontrino. Il ritiro NON genera automaticamente una vendita (gap noto, VOL-8). |
| "Il portale fornitore è il workspace fornitore" | Sono due superfici diverse: workspace = account+RLS su `marketplace_orders`; portale = link JWT su `purchase_orders` legacy. |
| "FEFO = il sistema consuma i lotti in scadenza" | FEFO oggi è **visibilità+suggerimento**; il consumo per lotto non esiste (i lotti tracciano l'ingresso). |
| "Se l'evento POS fallisce, la vendita è persa" | L'evento resta in `pos_events` con l'errore; il **replay** è idempotente. |
| "La foto del DDT carica il magazzino" (V2) | La foto (o il PDF) apre solo la **bozza** e archivia il documento: niente lettura automatica dalla foto, nessun movimento. Lo stock cambia solo con «Conferma e aggiorna magazzino» (`complete_purchase_receipt`). L'archiviazione ha un esito proprio: se fallisce il ricevimento esiste comunque e si riallega il file. |
| "Ricevere due volte raddoppia lo stock" | Impossibile per costruzione: delta-posting (`qty_received − qty_posted`) e UNIQUE sul PO specchio. |

---
*Prossimo: [VOLUME 1 — Visione prodotto e superfici](VOL-1-prodotto-superfici.md)*
