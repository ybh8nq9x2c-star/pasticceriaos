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

> Lo stock cambia **solo** via la RPC transazionale **`complete_purchase_receipt`**
> (definizione attuale: **068**, v4; storia 035 → 049 → 054 → 059 → 061 → 068). Mai update diretti delle giacenze.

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
| `review.ts` | V2: eccezioni prima del carico (`partitionForReview`), residuo per riga d'ordine, «Tutta la riga». Puro, testato; stessa semantica per UI e service. |
| `ddt-merge.ts` | V2: PDF caricato su una sessione d'ordine → righe attese, senza righe parallele. Puro, testato. |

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
`receipt-status`) + e2e `e2e/tests/80-goods-receipts.spec.ts`.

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

