# modules/goods-receipts/ — Agent Guide

> **Goods Receipt Engine**: motore UNICO di ricevimento merce, condiviso da bakery e
> supplier (`mode: 'bakery' | 'supplier'`). Le stesse action servono entrambe le UI
> (`/receipts` e `/supplier/receipts`); il `mode` decide path di revalidate/redirect.

## Cosa fa

Sessione di ricevimento assistita: **foto del DDT** (archiviata, niente OCR), **scanner barcode**,
**import DDT (PDF)** o inserimento manuale — V2: tre ingressi alla stessa bozza (`acquireDocument`) → matching sul catalogo dell'org → completamento che contabilizza
lo stock. Supporta fornitori **connessi BakeryOs** e **fornitori esterni** (la bakery
compra anche da chi non usa BakeryOs).

## INVARIANTE: come muove lo stock

> Il ricevimento manuale usa `complete_purchase_receipt`. Per la pratica di un DDT letto da foto
> il sito e la chat passano da `receive_delivery_note`. I movimenti alimentano le giacenze.
> Mai scrivere direttamente i saldi.

## Consegne precedenti e giacenze iniziali (147)

La data di consegna prevale sulla data del DDT. Per le consegne anteriori a oggi in Italia
si sceglie come registrare la merce. La pratica può inizializzare le scorte di un DDT completo,
senza ordine, con un solo lotto per riga e nessun movimento precedente dei prodotti.
Serve un conteggio esplicito per ogni riga. Anche zero chiude la riga, senza generare movimenti.
Il dato sul documento resta invariato. La quantità iniziale usa l’unità della riga.

`ddt-checks.ts` riconosce i formati da chiarire. Il salvataggio del formato aggiorna la bozza.
La conferma del carico è un passo successivo. `manual-ddt.ts` gestisce il rinvio dalla barra
di conferma alla pratica. Per le eccezioni che richiedono una consegna manuale la barra indica
che le quantità verranno sommate come arrivo. La conferma dei prezzi è indipendente (ADR 007).

Prove in `ddt_initial_stock.test.sql`, `ddt_provisional_prices.test.sql`, nelle integrazioni
87 e 88 e in `e2e/tests/86-telegram.spec.ts` (T14).

**Apertura da ordine** = RPC **`open_receipt_for_order`** (061): find-or-create **atomico**
(advisory lock per ordine + indice "un ricevimento aperto per ordine"). Le righe nascono dal
residuo di ogni riga d'ordine e portano `order_line_item_id`. Mai "cerca + crea" lato app.

La RPC di completamento, in **una transazione** (lock: receipt → ordine → righe d'ordine → righe → giacenze):
1. verifica che ordine e prodotti siano dell'org del ricevimento (059, P0045);
2. per ogni riga calcola `delta = qty_received − qty_posted` (salta delta = 0);
3. **prima** avanza la riga d'ordine target (`order_line_item_id`) ricalcolando il residuo sotto lock;
   **eccedenza → P0046**, tutto annullato ([ADR 002](../../docs/adr/002-over-receipt-policy.md));
4. **poi** inserisce il movimento `purchase_receipt` (unità del prodotto, `qty_before`/`qty_after`) e il lotto;
5. ricalcola lo stato del receipt **per riga d'ordine** (068, [ADR 006](../../docs/adr/006-receipt-lot-lines-per-order-line.md)):
   le righe di lotto con lo stesso `order_line_item_id` si sommano; gruppo completo ⇒ tutte `received`
   (salvo discrepanza); le righe senza ordine restano riga per riga. Poi porta il PO a `received`/`partial`.
   `types.computeReceiptStatus` (anteprima UI) applica la stessa regola.

✅ **Verificato**: usa correttamente il ledger esistente (`inventory_movements` +
trigger su `inventory_levels`). **Non crea una fonte di verità duplicata.**

## Idempotenza — il cuore del design

`purchase_receipt_lines.qty_posted` = quantità GIÀ contabilizzata. Il prossimo
`complete` registra solo `qty_received − qty_posted`. Quindi:
- doppio submit / doppio scan → **nessun movimento duplicato**;
- ricevimenti parziali incrementali → si aggiunge solo il nuovo delta.

**Non rompere `qty_posted`**: non azzerarlo, non scriverlo dall'app (lo gestisce la RPC).
`updateLine` impedisce di portare `qty_received` sotto `qty_posted` (serve una rettifica di magazzino).

## Consegne dopo un parziale (129)

Nel modulo «Arrivati ora» si indica solo la nuova consegna. `updateLine` somma `qtyArrived` a
`seenPosted` e verifica il progressivo sul database al salvataggio. I chiamanti che inviano
`qtyReceived` continuano a indicare il progressivo. Il lotto e la scadenza della consegna già
contabilizzata non vengono proposti per la successiva.

Per la stessa persona «Registra questo DDT» e «riprendi DDT» rileggono la proposta aperta per
ricevimento e documento, comprese le rettifiche della chat. La 129 limita l’adozione delle righe
d’ordine alle righe ancora vuote. Dopo un carico manuale la pratica ha una riga propria e ripartisce
l’eccedenza secondo il residuo verificato dal database. Prove in `52-ddt-carico-parziale.itest.ts`.

## Doppioni tra ricevimenti diversi (126)

La chat e il sito usano `receipt_repeat_preview`. Il database ripete il controllo sui movimenti prima
di confermare anche gli ordini marketplace. Ogni conferma porta un `receipt_posting_id`. Il confronto
somma i lotti dello stesso prodotto nell'unità di magazzino, sia per singola conferma sia per ricevimento.
Si considera la giornata di Roma per gli arrivi manuali e una finestra di tre giorni prima e dopo per i
documenti e gli ordini marketplace con fornitore noto. Due numeri DDT interamente numerici e diversi
identificano consegne distinte. Due ordini diretti distinti richiedono anche lo stesso numero e data DDT.
La quantità residua e `qty_posted` regolano le conferme successive dello stesso ordine.

Con `P0295` la transazione torna indietro. Dopo «È un’altra consegna» si passa il codice ricevuto dal
database alla RPC `complete_distinct_receipt`, `receive_distinct_delivery_note` o
`receive_distinct_marketplace_order`. Se cambiano le quantità o i carichi già visti, occorre una nuova
conferma. Prove in `supabase/tests/receipt_cross_channel.test.sql` e `__tests__/cross-channel.test.ts`.

## Consegne su ordini condivisi (144 e 145)

Lo stato del fornitore e la quantità che il cliente ha ricevuto sono indipendenti. Dal momento
dell’invio, `marketplace/receiving.ts` elenca le righe con residuo. `review_shared_arrival`
verifica le scelte e prepara un solo ordine locale. `marketplace_order_line_id` identifica la
riga di origine. Gli abbinamenti confermati in `shared_item_links` valgono per il singolo
articolo del fornitore. Il carico successivo usa la normale pratica di ricevimento. Un ordine
già ricevuto in parte non può essere registrato di nuovo per intero dalla vecchia azione.

Per collegare un carico libero a un ordine, la scheda propone i carichi di quel fornitore
a partire da tre giorni prima dell’ordine. Il collegamento richiede un carico completo,
prodotti e unità compatibili e quantità entro il residuo. Aggiorna i riferimenti e il residuo
senza creare movimenti. I parziali restano da verificare. Per un acquisto distinto si registra
la versione di ciascun carico visto. Un carico nuovo o cambiato richiede un nuovo controllo.
Il controllo inverso fra ordine condiviso e carico libero considera anche le quantità diverse
dello stesso prodotto. Le date e le somiglianze servono per avvisare, mai per collegare da sole.

Prove in `supabase/tests/shared_receiving.test.sql`, `modules/whatsapp/__integration__/{84,85,86}-*`
e `e2e/tests/9996-ordine-condiviso.spec.ts`.

## Ricevimento da fattura fotografata (142)

La chat rilegge la fattura già salvata. `catalog.add_from_document` conferma i collegamenti
agli ingredienti e crea eventuali prodotti senza prezzo. `receipts.receive_document` conferma
separatamente le quantità arrivate. Il comando usa gli identificativi della fattura e delle righe
salvate, la quantità nell’unità operativa, la confezione originale e la scadenza leggibile.

La RPC `receive_invoice_items` controlla la richiesta e richiama `receive_delivery_note` nella
stessa transazione. Mantiene il riferimento alla fattura in `source_document_id` e la riga
del ricevimento in `receipt_line_id`. Il numero della fattura si cerca tramite il documento
allegato. Il campo `ddt_number` resta vuoto. Se il carico potrebbe essere già entrato con un DDT,
il percorso da fattura si ferma e rimanda al controllo dei ricevimenti. Le prove sono in
`modules/whatsapp/__integration__/82-ricevimento-fattura.itest.ts`.

## Stati

`receipt_status`: `draft → expected → partial → (completed | discrepancy | cancelled)`.
Modificabile solo se `OPEN_STATUSES = [draft, expected, partial]` (`assertOpen`).
Annullamento consentito solo se nessuna riga ha `qty_posted > 0` (altrimenti serve rettifica).

## File

| File | Ruolo |
|------|-------|
| `service.ts` | Ciclo di vita receipt, matching, completamento. **Non muove stock se non via RPC.** |
| `repository.ts` | Query tipizzate RLS. Zero logica. |
| `matching.ts` | Match prodotto da barcode/sku/nome + `AUTO_MATCH_THRESHOLD`. Coperto da test. |
| `ddt-parser.ts` | Parsing testo DDT → righe. Best-effort, accumula `warnings`. Test dedicato. |
| `ddt-table.ts` | Tabella a colonne esplicite («\|» con intestazione): una cella per ruolo (colli ≠ quantità ≠ prezzo ≠ importo), celle vuote omesse riallineate per tipo, riga aperta se l'allineamento è ambiguo, unità di confezione non convertite, campi d'intestazione (numero ≠ codice cliente, data documento ≠ trasporto), controllo aritmetico per riga (quantità × prezzo × sconto = importo: se non torna la riga resta aperta, mai corretta da sola). Puro, testato. Oggi lo usa la lettura delle foto in chat (`modules/whatsapp/reading.ts`); l'import PDF usa ancora `ddt-parser.ts`. Ogni riga verificabile porta `printed` (quantità, prezzo netto, importo stampati); `verifiedUnitPrice` dà il prezzo per unità registrata solo se i conti tornano |
| `pdf-text.ts` | `extractPdfText(file: File)` via `pdf-parse`. **`server-only`**. ⚠️ vedi sotto. |
| `actions.ts` | `'use server'`, thin; `revalidateReceipt` rinfresca anche `/inventory*`. |
| `scan-target.ts` | V2: dove va una scansione (stessa riga / riga attesa prende il lotto / nuovo lotto sulla stessa riga d'ordine) + ridistribuzione dell'atteso tra lotti (solo lettura per riga: lo stato lo calcola la RPC per riga d'ordine, [ADR 006](../../docs/adr/006-receipt-lot-lines-per-order-line.md)). Puro, testato. |
| `review.ts` | V2: eccezioni prima del carico (`partitionForReview`), residuo per riga d'ordine, «Tutta la riga». 4C: pratica di un DDT letto (`practiceCheck`, `partitionPractice`: differenze / come sul DDT / altre). Riepilogo prima della conferma: `overResidualLines` / `overResidualText` (bozza oltre il residuo **effettivo** dell'ordine, stessa regola e tolleranza del rifiuto P0046). Puro, testato; stessa semantica per chat, UI e service. |
| `ddt-merge.ts` | V2: PDF caricato su una sessione d'ordine → righe attese, senza righe parallele. Puro, testato. |
| `item-links.ts` | 094: a quale ingrediente corrisponde una riga del documento. Un collegamento è una **scelta**: verificato per fornitore → codice articolo → nome identico e unico; ciò che somiglia è solo un candidato. Puro, testato. |
| `document-receiving.ts` | 094: stato da leggere prima del riepilogo (`loadReceivingState`), comando validato (`deliveryNoteCommandSchema`), `receiveDeliveryNote` → RPC `receive_delivery_note`, esito **riletto**; `attachDocumentToReceipt`, `setItemLink`. |
| `document-line.ts` | 094: ciò che una riga dice del documento («Sul DDT: 40 kg», provenienza, motivo della riga aperta). Puro, testato; lo usa `ReceiptLinesPanel`. |

## Ricevuta di passaggio (V5)

`ReceiptViews.ReceiptDetailView` mostra la ricevuta (`lib/passage-receipt.receiptPassage`) appena una riga ha
`qty_posted > 0`: entrato, residuo per riga d'ordine **calcolato con `review.orderLineResidual`** (non duplicarlo),
righe in bozza non contabilizzate, ordine avanzato, chi ha confermato (registro movimenti). È derivata dal dato:
resta visibile a ogni riapertura.

## ⚠️ Trappole runtime (già costate deploy)

- **Node 22 obbligatorio** (minimo tecnico Node 20). `pdf-text.ts` riceve un `File` (global
  Web API): esiste solo da Node 20. Su Node 18 → `File is not defined`. Pin in
  `package.json` `engines.node` e `.nvmrc`.
- **`pdf-parse` non bundlato**: dichiarato in `next.config.mjs`
  `serverExternalPackages`. L'import usa il path interno
  `pdf-parse/lib/pdf-parse.js` (il wrapper rompe webpack). Non "semplificare" l'import.
- Aggiungendo dipendenze qui (es. parser), **sincronizza `package-lock.json`** (già causa di build rotte).

## Rapporto con gli altri write-path

Non è l'unico modo di caricare stock: vedi i **tre write-path** in
[`../inventory/AGENTS.md`](../inventory/AGENTS.md). Preferisci SEMPRE questo engine per
ricezioni reali (scan/DDT/parziali). Non aggiungere un quarto path: estendi questo.

## Validazione

`npm run typecheck && npm run test` (`__tests__/`: `matching`, `ddt-parser`, `ddt-table`,
`receipt-status`, `item-links`, `document-line`) + e2e `e2e/tests/80-goods-receipts.spec.ts`.

## Coda «Da riprendere» e proprietario (V7)

- `ReceiptListItem.createdBy` / `ReceiptDetail.createdBy` = `purchase_receipts.created_by`. La UI dice
  «da te» / «da un altro utente dell'organizzazione» (`lib/resume-queue.receiptOwner`): **nessun nome** (ADR 011
  D1 = A). Visibilità invariata: RLS per organizzazione; un ricevimento lo riprende chiunque dell'org.
- **Riga aperta sul server (ADR 011 D4, 073)**: `touchReceipt(receiptId, lineId)` scrive `last_line_id` /
  `last_line_at` a ogni salvataggio di riga (modifica, scansione, associazione, riga a mano). FK composita: la riga
  deve essere di quel ricevimento. `ReceiptListItem.lastLine` la porta nella coda; `#receipt-line-<id>` apre il
  gruppo e mette il fuoco sulla riga. Nessuna copia in `localStorage`.
- Dettaglio a tre colonne da `lg` (coda aperti · righe · documento e provenienza), una colonna sul telefono.

## Scritture dirette e ruoli (074, Chiusura P0)

- Le scritture via PostgREST su `purchase_receipts` / `purchase_receipt_lines` passano da
  `fn_receipt_client_write_guard`.
  - **Viewer escluso** (`P0050`).
  - `qty_posted`, `receipt_id`, `organization_id`, `mode`, `created_by`, `created_at`, `purchase_order_id` e
    `completed_at` sono immutabili (`P0051`).
  - Lo `status` cambia dal client solo verso `cancelled`, e solo da `draft`/`expected`.
  - Un ricevimento `completed` o `cancelled` non si modifica più.
  - `qty_received` non scende sotto `qty_posted`.
- `complete_purchase_receipt` controlla il ruolo (`assert_org_writer`).
- Un nuovo campo scritto dall'app va **aggiunto consapevolmente**: la guardia blocca solo le colonne interne
  elencate, non le altre.

## DDT già acquisito e scansioni con chiave (091, ADR 015 · R3)

- **Un DDT, un ricevimento.** `importDdt` e `acquireDocument` cercano prima il documento già in archivio
  (`findAcquiredDdt`): stesso file (impronta SHA-256) oppure stesso fornitore, numero e data. Se ha un
  ricevimento non annullato si torna a quello (`duplicate` nell'esito, banner «receipt-already-acquired»),
  **anche se è già contabilizzato**: lo stesso foglio non giustifica un secondo carico. Una seconda copia può
  aggiungere solo le righe, se il documento di allora non ne aveva (foto, poi PDF). Numero e data senza
  fornitore non identificano nulla.
- **Chi ha già letto la foto lo dice.** `acquireDocumentSchema.ddtNumber` / `ddtDate`: il sito non legge le
  foto, la chat sì. Senza quei due campi il documento nato dalla foto non ha identità e il PDF dello stesso
  DDT apre un secondo ricevimento. Non toglierli dalla chiamata di `receipts.open_from_document`.
- **Scanner.** `registerScan` decide *dove* va la scansione (`scan-target.ts`, puro) e passa il piano a
  `apply_receipt_scan(receipt, scanKey, plan)`: lock del ricevimento, incremento `qty_received + n` sulla
  riga, registro in `purchase_receipt_scans`. Mai più «leggo la quantità e scrivo il totale» dall'app: due
  scansioni simultanee ne perdevano una. La chiave la genera il dispositivo per ogni scansione fisica
  (`ScannerPanel`), e il retry la riusa: stessa chiave = `replayed`, stessa chiave con altri dati = `P0281`.
- **Alla chiusura** `completeReceipt` richiama `refreshOrderComparisons(ordine)`: i documenti dell'ordine che
  aspettavano la merce si riconfrontano da soli (vedi `modules/documents/compare.ts`, limite
  `received_differs`).
- Collaudi: `supabase/tests/reduction_receiving_documents.test.sql` (sezione 1) e
  `modules/whatsapp/__integration__/13-ricevimento-documenti-r3.itest.ts` (collaudi 6 e 7).

## DDT → catalogo → ricevimento (094, ADR 015 · addendum)

> **Dalla 100 ogni DDT con righe lette passa dalla pratica** (sezione «Pratica del DDT da una foto» sotto;
> ADR 015, addendum «una foto, una pratica»): lotti, scadenze e prezzi richiedono la pratica, che con la 094
> li perdeva. La RPC e le garanzie qui sotto restano quelle; cambia chi la chiama e quante volte (bozze
> `draft` + un solo carico). Un DDT pulito costa ancora due tocchi.

Una pasticceria può partire dal catalogo vuoto: il primo DDT crea i prodotti, li collega al fornitore e
carica la merce dichiarata arrivata, con **una** conferma. Non è un quarto write-path: lo stock si muove
solo da `complete_purchase_receipt`, chiamata dentro la RPC.

- **`receive_delivery_note(p_command jsonb, p_request_key uuid)`**, una transazione:
  prodotti nuovi → collegamenti (`supplier_item_links`) → righe del ricevimento → carico. Righe del comando:
  `existing` (ingrediente scelto), `new` (nome, unità, fornitore del documento, codice come SKU, **senza
  prezzo**), `open` (resta visibile, senza prodotto o senza quantità, con `open_reason`). `mode: 'catalog'`
  = solo prodotti e collegamenti.
  - Chiave di comando (089): stessi dati → stesso esito; dati diversi → `P0270`.
  - Lock per organizzazione e sul ricevimento. Lo stato visto nel riepilogo (ricevimento, `lineId`,
    `seenPosted`, prodotto «nuovo» nel frattempo nato) si confronta lì: se è cambiato `P0290` e non si
    applica nulla. Due operatori con lo stesso prodotto nuovo: uno lo crea, l'altro lo riusa (stesso
    fornitore, stesso codice o stessa descrizione); stesso nome con un altro codice → rifiuto (`P0290`,
    dettaglio `name`), **mai fusione per nome**. Unità non convertibili fra riga, ricevimento e
    ingrediente → `P0212`.
  - Con un ordine (`orderLineId`) il ricevimento è la sessione dell'ordine (`open_receipt_for_order`):
    resta il confronto ordinato / documentato / ricevuto sulla stessa riga; l'eccedenza la rifiuta il
    motore (P0046), non questa RPC.
  - Una riga `open` o `incomplete: true` (lettura parziale) non lasciano il ricevimento `completed`.
  - Un errore annulla tutto: né prodotti, né collegamenti, né righe, né movimenti.
- **Documento ≠ dichiarato.** `qty_documented`, `document_unit`, `document_key` li scrive solo la RPC
  (guard `trg_receipt_line_document_guard`, P0051 dal client). `qty_received` + `received_basis`
  (`as_document` | `stated`) dicono che cosa è stato dichiarato arrivato. La pagina del ricevimento li
  mostra con `document-line.documentLineFacts` (`receipt-line-document`, `receipt-line-open`), con le
  stesse parole del riepilogo in chat.
- **Collegamenti verificati** (`supplier_item_links`, chiave `code:<codice>` o `name:<descrizione>` per
  fornitore): scrivono solo le RPC (`receive_delivery_note`, `set_supplier_item_link`). Dal sito,
  «Associa» e «Crea prodotto» su una riga salvano la scelta (`rememberItemLink`, best-effort): il DDT
  successivo non la richiede, in chat come sul sito.
- **`matchProduct` non collega più per contenimento** del nome: una descrizione che *contiene* il nome di
  un ingrediente è un candidato, non un match. «Farina per croissant» e «Farina per biscotteria» non
  diventano «Farina 00».
- **Allegato fuori dalla transazione**: `attach_receipt_document` lega il DDT archiviato al ricevimento
  anche se è già chiuso. Se l'upload o il legame falliscono il carico resta e l'esito lo dichiara.
- **Tipi**: tabelle, colonne e RPC della 094 si leggono da `lib/database.generated.ts`
  (`bash scripts/db/gen-types.sh`, solo da un database locale con la catena applicata). Non si ritocca a
  mano, come `lib/database.types.ts`.
- Collaudi: `supabase/tests/ddt_catalog_receiving.test.sql`,
  `modules/whatsapp/__integration__/17-ddt-catalogo-ricevimento.itest.ts`, e2e `86-telegram` T9
  (chat → conferma → pagina del ricevimento).

## Ricevimento per differenze da un DDT letto (4C)

Una foto di DDT (Telegram o WhatsApp) con un ordine che lo aspetta e «apri ricevimento» apre la **pratica**
sul ricevimento dell'ordine; la si riesamina nell'app dalla stessa pagina, con la lettura già fatta. Non è un
nuovo write-path: le righe le scrive `receive_delivery_note` (094) con **tutte le quantità null**, lo stock si
muove solo da «Conferma e aggiorna magazzino».

- **Chi la apre**: `receipts.open_from_document` in chat (`modules/whatsapp/handlers/receipts.ts`,
  `planPractice` in `handlers/receiving.ts`) quando ci sono ordine, righe lette e data; altrimenti il percorso
  di prima (ricevimento dell'ordine + foto, nessuna riga del DDT). Ogni riga porta ciò che riporta il DDT
  (`qty_documented`, `document_unit`, `document_key`), il prodotto (scelta verificata, nome identico o quello
  già sulla riga: un ritentativo non sovrascrive un collegamento rifatto nell'app) e, se serve, `open_reason`.
  La foto si allega a parte (fuori dalla transazione, come il resto della 094).
- **Una definizione sola dei gruppi**: `review.partitionPractice(lines, orderLines, productUnits)` → `null` se
  nessuna riga ha `document_key`; altrimenti `differences` (riga aperta, quantità illeggibile o in un'unità che
  non si converte, fuori ordine, diversa dal residuo, riga incerta della lettura), `asDocument` (il DDT riporta
  esattamente ciò che l'ordine aspetta ancora) e `others` (righe già toccate: in bozza, «stated», caricate).
  La usano il riepilogo in chat, `ReceiptLinesPanel`, `CompleteReceiptBar` e il service.
- **Pagina** (`/receipts/<id>?differenze=1`, il link della chat): gruppo «Differenze dal DDT» in cima, la prima
  differenza aperta, evidenziata e a fuoco; per ogni riga «Ordinato · sul DDT · arrivato»
  (`receipt-line-compare`) e il motivo (`receipt-line-difference`). «Come sul DDT · n righe» a parte.
  La prima differenza è la prima **nell'ordine del ricevimento** (quello dell'ordine, per nome
  d'ingrediente: le righe del DDT adottano le righe d'ordine e ne tengono il posto), non la prima stampata.
- **«Le altre N righe arrivate come sul DDT»** (`fillAsDocumented`): ricalcola i gruppi sul server e mette in
  bozza (`received_basis = 'as_document'`) solo `asDocument`. Le differenze si scrivono una per una
  (`updateLine` / «Tutta la riga» → `stated`, motivo tolto). Sulle pratiche `fillAllExpected` («Segna tutto
  arrivato») è **rifiutato** e la barra non lo mostra: l'atteso è l'ordine, non il documento.
- **La foto non attesta la consegna**: aprire la pratica non scrive nessuna quantità arrivata. Doppio tocco,
  foto rimandata (stessi byte: nessuna nuova lettura) o una modifica nell'app fra riepilogo e tocco non aprono
  un secondo ricevimento e non scrivono righe; «merce arrivata» in chat non carica bozze scritte nell'app.
- **Limiti**: senza ordine o senza data letta resta il percorso di prima. Un dubbio di associazione della
  lettura si colloca solo dalla prima cella stampata («riga 11»), da una citazione o dal nome intero; se non si
  colloca, ogni riga resta da guardare (nessun tocco unico). La merce oltre l'ordine (2,5 kg su 2) non entra
  sull'ordine (P0046): si registra dal sito senza ordine. Il riquadro sopra «Conferma e aggiorna magazzino» lo
  dice prima del tocco («Mandorle pelate · Ricevuti 2,5 kg, 0,5 kg oltre il residuo dell'ordine»), con il residuo
  dell'ordine (ordinato − già arrivato in tutte le sessioni) e la quantità di QUESTA consegna (bozza non ancora a
  magazzino, tutti i lotti), mai l'atteso salvato sulla riga; il pulsante resta, decide la persona. Il riquadro
  legge le righe salvate e solo quelle collegate a una riga d'ordine. In chat la stessa regola e la stessa frase
  valgono per «sono arrivati 10 kg» su un ordine che ne aspetta 8 (`receipts.record`): nessuna conferma da
  rifiutare, la domanda della quantità con il residuo. «È arrivato tutto l'ordine» (chat) e «Ricevuto»
  dalla lista ordini usano `receive_in_full` (126). La RPC apre o riprende la sessione, controlla il
  residuo e lo carica in un'unica transazione. Una quantità già scritta in bozza, un lotto o DDT ancora
  da controllare o una riga extra richiedono la verifica riga per riga (`P0296`).
- Collaudi: `__tests__/practice.test.ts`, `modules/whatsapp/__integration__/26-ddt-per-differenze.itest.ts`,
  misura `e2e/measure/turno-paths.spec.ts` (P4c). Riepilogo oltre il residuo: `__tests__/over-residual.test.ts`,
  `modules/whatsapp/__integration__/29-ricevimento-oltre-residuo.itest.ts` (parziale vero, rifiuto senza effetti,
  8 su 8), `e2e/tests/998-ricevimento-residuo.spec.ts` (la frase sulla pagina),
  `modules/whatsapp/__integration__/30-arrivo-oltre-residuo-chat.itest.ts` (la stessa frase in chat).

## Pratica del DDT da una foto (100, candidato locale)

- `receive_delivery_note` v2: `practice`, `draft`, `document_id`, per riga `seen_state`, `position`, `lot`/`expiry`
  con provenienza (`read` | `confirmed` | `corrected`), `lots` (somma = quantità, P0293; figlie `key#lotto-N`),
  `extra` (figlia `#fuori-ordine`, off_order), `pack` {size, basis, remember} → `supplier_item_links.pack_*`.
- `complete_purchase_receipt` v5: le righe off_order si caricano fuori dall'ordine (4 kg sull'ordine + 3 separati).
- `set_receipt_supplier` / `add_practice_supplier`: sotto lock; chi arriva secondo con un altro fornitore è respinto.
- `practice-state.ts`: `loadPractice` (righe + figlie + hash di stato), `sheetOf` (ciò che dice il FOGLIO: l'unità
  del DDT, non quella di magazzino), ricerca per documento, sha e numero. Lo usano chat e `PracticePanel`.
- `document_line_items`: `code`, `lots_read`, `expiry_read`, `expiry_unreadable`, `normalized_price` (solo documentale).
- **Più DDT, un ordine**: un secondo DDT di un ordine con il ricevimento già aperto scrive in quella sessione (061: una
  sola), con `receiptId` visto nel riepilogo come nella 094; la riga nuova resta sulla riga d'ordine anche se un'altra
  l'ha già adottata (ADR 006), l'eccedenza va nella figlia `#fuori-ordine`. La pratica è (ricevimento, documento):
  `loadPractice(receiptId, documentId)` legge solo le righe collegate da quel documento (`document_line_items.receipt_line_id`),
  numero e data sono del documento, `foreignPending` elenca le bozze degli altri DDT (restano loro: il carico NON le
  prende), `practiceClosed` dice se la pratica DI QUEL DDT è finita. `otherReceiptDocuments` alimenta la pagina (un
  pannello e un «Apri documento» per DDT; «Da confermare» sulle bozze).
- **Carico per documento**: con `document_id` `receive_delivery_note` carica solo il perimetro del documento
  (`post_receipt_lines(receipt, line_ids)`, interna, non concessa ad `authenticated`); senza documento e da
  `complete_purchase_receipt` tutto il ricevimento. Una riga con ordine porta `seenOrderReceived` (ricevuto della riga
  d'ordine visto, sua unità): diverso sotto lock → P0290 'order'. L'impronta del riepilogo include solo le righe d'ordine
  di quel DDT. `extra` = intera quantità è ammesso (residuo già ricevuto: tutto fuori ordine). **Più lotti oltre il residuo**
  (`lots` + `extra` insieme): la quantità sull'ordine riempie i lotti nell'ordine del DDT, il resto di ogni lotto entra
  in una figlia fuori ordine dello stesso lotto (`#fuori-ordine` per il lotto 1, `#lotto-N#fuori-ordine` per gli altri),
  con `part_of` = la riga del DDT. Regola fissa, la stessa in anteprima (`splitLotsOnOrder` in `ddt-practice.ts`):
  anteprima, ricevuta (`posted` in ordine di DDT) e movimenti coincidono. La chat ricompone i lotti dalle parti
  (raggruppate per lotto e scadenza) e rifà il piano sul residuo di adesso; `lots: []` toglie le parti non caricate. I
  lotti di una riga già caricata in parte non cambiano (P0290); la parte fuori ordine sì. Le righe senza documento le
  carica solo `complete_purchase_receipt` (sito), che oltre il residuo rifiuta (P0046) e non divide: la barra di
  conferma rimanda a «Registra questo DDT» nel pannello della pratica (`PracticeRegister`, `whatsapp/site-practice.ts`):
  la stessa azione `receipts.practice` della chat, con l'impronta dell'anteprima mostrata ricontrollata al tocco
  (cambiata → nessuna scrittura, ripartizione nuova); se la stessa persona ha lo stesso riepilogo aperto in chat si
  conferma quella riga (il vecchio pulsante trova «Già fatto»), altrimenti una bozza dell'app (098). Collaudi: 17 (5801 + 5802), 38 (bozza dell'altro DDT, concorrenza,
  ripresa), 39 (più lotti oltre il residuo, dalla foto in Telegram), SQL `ddt_two_documents_one_order.test.sql` e
  `ddt_lots_over_residual.test.sql`, integrazione 40 (dal sito, residuo cambiato, sito + chat insieme), e2e 86 T10 (due pannelli, due foto) e T11 (tablet:
  foto in Telegram, «Registra questo DDT» nell'app, lotti LZA/LZB nel sito).
- Punto aperto (ADR 007): la promozione DDT → catalogo resta della fattura verificata (`documents.apply_prices`).
