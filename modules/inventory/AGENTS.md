# modules/inventory/ — Agent Guide

> **Il magazzino è il dominio centrale di BakeryOs. Questa è la fonte di verità.**
> Se sbagli qui, sbagli il prodotto.

## Modello dati (DB)

```
inventory_movements   LEDGER append-only. Source of truth. Ogni entrata/uscita = 1 riga immutabile.
                      quantity_delta: >0 entrata, <0 uscita, =0 VIETATO.
                      Correzioni = NUOVO movimento 'manual_adjustment' (note obbligatorie),
                      mai UPDATE/DELETE di righe esistenti.
                         │ trigger trg_inventory_movement_after_insert (SECURITY DEFINER)
                         ▼
inventory_levels      PROIEZIONE di current_quantity per (org, prodotto).
                      Aggiornata SOLO dal trigger. L'app NON scrive mai current_quantity.
                      Unico campo scrivibile dall'app: min_threshold (configurazione, non stock).
ingredient_batches    Tracciabilità lotto/scadenza (FEFO/HACCP) SOPRA il ledger.
                      NON muove stock di per sé: il carico è già nel movimento.
```

Definizione in `supabase/migrations_v2/005_inventory.sql`. **Leggila prima di toccare il magazzino.**

## INVARIANTE NON NEGOZIABILE

> Lo stock cambia **esclusivamente** inserendo una riga in `inventory_movements`.
> `inventory_levels.current_quantity` è derivato. Mai un `UPDATE` diretto.

Vincoli DB da rispettare quando inserisci un movimento (`service.ts` → `normalizeSign`):
- segno coerente col tipo: `purchase_receipt`/`initial_stock` > 0; `production_usage`/`waste`/`return_to_supplier` < 0; `manual_adjustment` libero.
- `reference_type` ∈ {`purchase_order`,`production_plan`,`manual`} e va **in coppia** con `reference_id` (o entrambi null).
- `manual_adjustment` richiede `notes` non vuote.

## Privilegi del client (059)

`anon`/`authenticated` **non hanno** INSERT/UPDATE/DELETE su `inventory_movements`,
`finished_goods_movements`, `inventory_levels`, `finished_goods_levels` (unica eccezione:
`UPDATE(min_threshold)` su `inventory_levels`). I gesti manuali dell'app passano da:

| RPC (SECURITY DEFINER) | Usata da | Garanzie |
|---|---|---|
| `record_inventory_movement` | `repository.insertMovement` (rettifiche, carichi iniziali, scarti) | org-check ingrediente (P0045), viewer escluso (P0050), solo tipi manuali (P0051), conversione unità (P0212), guardia stock **sotto lock** (P0052) |
| `record_finished_goods_waste` | `repository.insertFinishedGoodsWaste` (invenduto) | org-check ricetta (P0045), viewer escluso (P0050), quantità > 0 |

Un nuovo write-path verso questi ledger = **nuova RPC definer**, mai un insert da PostgREST.

## I TRE write-path verso il ledger (⚠️ rischio doppio conteggio)

Tutti finiscono in `inventory_movements` e si appoggiano allo stesso trigger:

| RPC | Migration | Origine | Semantica |
|-----|-----------|---------|-----------|
| `receive_purchase_order` | 019 | **DEPRECATA (Sprint 2)**: `execute` revocato a `authenticated`, non più invocabile dall'app | (storico) Ricezione TOTALE |
| `receive_marketplace_order` | 023 | `marketplace` (ordine cross-org consegnato) | Idempotente via `purchase_orders.marketplace_order_id UNIQUE` |
| `complete_purchase_receipt` | 035 (+049) | `goods-receipts` (engine) — **unico path di ricezione** | **Incrementale/idempotente** per riga via `qty_posted` (delta = received − posted). Porta il PO a `received` se completo, a `partial` se incompleto (049) |

**Stato attuale:** la ricezione che muove stock passa **solo** da `complete_purchase_receipt`.
`receive_purchase_order` (019) è deprecata e non invocabile (Sprint 2); `ordering` non ha
più nessun path → `received`. Il PO riflette la verità: `partial` quando è arrivata solo
una parte, `received` quando è completo — entrambi scritti esclusivamente dall'engine.
➜ **Non riaprire scorciatoie di ricezione lato `ordering`: un secondo write-path
ricreerebbe il rischio di doppio carico sullo stesso PO.**

## DUE domini di magazzino (050) — la vendita NON tocca questo ledger

Dalla migration 050 esistono **due** magazzini distinti:

| Dominio | Ledger (source of truth) | Proiezione | Chi lo muove |
|---|---|---|---|
| Materie prime | `inventory_movements` | `inventory_levels` | ricezioni, **produzione** (`production_usage`), rettifiche |
| Prodotti finiti | `finished_goods_movements` | `finished_goods_levels` | **produzione** (+`production_output`), **vendite** (−`sale_deduction`), storni (+`sale_reversal`) |

`complete_production_plan` fa ENTRAMBI: −ingredienti +finiti (resa = `yield_quantity`
con fallback `base_portions`). `ingest_sale*` scala SOLO i finiti: la vendita non
esplode più il BOM e non consuma materie prime (i tipi `sale_deduction`/`sale_reversal`
su `inventory_movements` restano solo per lo storico pre-050 e i relativi storni).
➜ **Non reintrodurre la deduzione ingredienti nel flusso vendita: raddoppierebbe il
consumo per chi completa i piani di produzione.**

## Provenienza dei carichi

Dalla migrazione 132, `post_receipt_lines` registra `inventory_movements.receipt_line_id`.
Un ricevimento può comprendere un primo arrivo manuale e più DDT. Per il documento si usa
la riga caricata o, per lotti e parti fuori ordine, la sua riga madre (`part_of`).
Se manca la riga su un movimento storico di un ricevimento misto, mostra solo il ricevimento.
La quantità e la data da sole non identificano il DDT.

## Pattern corretto per "ricevere merce"

Non scrivere movimenti a mano dalla UI per le ricezioni: usa il **Goods Receipt Engine**
(`modules/goods-receipts`), che già fa movimenti + lotti + avanzamento ordine in una RPC
transazionale e idempotente. `recordMovement`/`recordInitialStock` di questo modulo sono
per movimenti puntuali (carico iniziale, rettifiche, scarichi manuali), non per ricezioni complesse.

## Anti-pattern

- ❌ `update inventory_levels set current_quantity = ...` (qualsiasi forma).
- ❌ Movimento con `quantity_delta = 0` o segno incoerente col tipo.
- ❌ Nuovo write-path verso lo stock che non passi per un movimento (e idealmente per una RPC transazionale).
- ❌ Correggere stock cancellando movimenti storici invece di un `manual_adjustment`.

## Validazione

`npm run typecheck && npm run test`. Test: `__tests__/batch-null-regression.test.ts`.
Per modifiche ai write-path, esercita anche `e2e/tests/40-faseD-ricezione.spec.ts` e
`e2e/tests/80-goods-receipts.spec.ts`.

## «Quanto ho adesso?» (V3) — sola lettura

- `answer.ts` (PURO, `__tests__/answer.test.ts`): `stockAnswer` decide i **tre stati onesti**
  (Zero registrato / Inventario ancora da inizializzare / Dato non disponibile); `plannedUse` e
  `finishedFuture` calcolano le quantità future. **Mai sommarle al saldo**: nessun «saldo previsto».
- `service.ts` → `searchStock`, `getIngredientAnswer`, `getFinishedAnswer`: Zod (`stockSearchSchema`,
  `answerTargetSchema`), client di sessione + RLS, ogni lettura secondaria degrada in «non disponibile».
- La ricerca usa `ilike` con `likePattern` (metacaratteri neutralizzati) e mai `.or()` con testo utente.
- UI: `/inventory/cerca`, `/inventory/scheda/[materia|finito]/[id]`, `/inventory/ritiri`.

## Provenienza del movimento (V4) — sola lettura

- `provenance.ts` (PURO, `__tests__/provenance.test.ts`): `referenceTarget(type, id, resolved) → { label, href | null }`
  e `movementSource(movimento, indice)` per **tutti** gli elenchi (lista movimenti, scheda ingrediente, scheda
  risposta, resoconto di produzione). Valori di `reference_type` nel dato: `purchase_receipt`
  (→ `purchase_receipts.id`), `purchase_order` (→ `purchase_orders.id`, carico marketplace 023/053),
  `production_plan`, `sale_line` (→ `sale_lines.id`, il link va alla testata `sales`), `manual` (senza id).
- `repository.resolveReferences` rilegge i riferimenti con il **client di sessione + filtro organization_id**:
  un riferimento non riletto (altra org, cancellato, lettura fallita) **non ha link**, solo etichetta.
  Nuovo tipo di riferimento ⇒ aggiungilo in `provenance.ts`, in `resolveReferences` e nei test.
- `service.attachSources(rows)` per agganciare la fonte; `listMovementsWithSources(filter)` per la pagina;
  `exportMovements(raw)` per il CSV (`/api/inventory/movements/export`, schema **stretto**, max 5.000 righe,
  `lib/csv.ts` con difesa da formula injection). Filtri: `movementsFilterSchema` / `lenientMovementsFilter`.

## Ricevuta di passaggio (V5) — sola lettura

- `repository.getLastPosting(orgId, 'purchase_receipt' | 'production_plan', id)` + `service.getPassageActor` danno
  «chi ha confermato e quando» dal registro (`performed_by`, prima materie prime poi finiti). Il sistema non
  conosce i nomi dei colleghi: `lib/passage-receipt.actorLabel` dice «da te» / «da un altro utente dell'organizzazione».
- Il modello della ricevuta è `lib/passage-receipt.ts` (puro, testato), il rendering `components/shared/PassageReceipt.tsx`.
  Per un nuovo passaggio aggiungi un builder lì, non un riquadro locale.
- FEFO di produzione (066): i lotti scaduti non si consumano in automatico; il movimento resta l'intera quantità.

## Chiusura banco multi-prodotto e «Contati oggi» (V7)

- **Write-path finiti per la chiusura:** RPC `close_counter_batch` (072) via `repository.closeCounterBatch` →
  `service.closeCounter` (schema `closeCounterSchema`, viewer rifiutato anche nel service) → `actions.closeCounterAction`.
  Una riga = un movimento `waste` negativo (avanzati > 0) con `request_key` = chiave della riga; 0 = «nessuno scarto».
  **Esito per riga** (`recorded` / `none` / `replayed` / `failed`): una riga fallita non annulla le altre; la riprova
  manda solo le fallite **con la stessa chiave** (nessun doppione). La RPC singola `record_finished_goods_waste` (059)
  resta per il gesto puntuale da Oggi. UI: `/banco/chiusura` (`components/banco/CounterCloseForm.tsx`, bozza su
  dispositivo `counter-close`), logica pura `lib/counter-close.ts`.
- **092 — contati, scartati, conservati.** Le righe della chiusura portano `{counted, waste}` (`closeCounterSchema`):
  la differenza fra contato e saldo è una rettifica di conteggio (`manual_adjustment`, mai vendita né scarto), lo
  scarto non supera il contato (`P0058`), i conservati restano a banco. L'esito per riga porta
  `counted/wasted/kept/difference`; `lib/counter-close.ts` (`counterRowSplit`, `counterOutcomeDetail`) è la logica
  pura. La pagina mostra anche i saldi negativi, non selezionati. `recordFinishedGoodsWaste` passa la chiave e non
  supera il saldo a banco (`P0059`).
- **092 — uscite di materia prima con i lotti.** Scarto e reso al fornitore passano da `service.recordStockExit`
  (`stockExitSchema` → RPC `record_stock_exit`, chiave obbligata dal form): registro e lotti nella stessa
  transazione, esito con i lotti toccati e la quota «senza lotto». `service.getOpenBatches()` e
  `getLotCoverage()` alimentano `/inventory/movement`. Non compensare mai la differenza registro/lotti: si mostra.
- **«Contati oggi» = rettifiche del giorno** (ora di Roma, `answer.romeDayStartIso(romeToday(now))`):
  materie prime = `inventory_movements` `manual_adjustment` di oggi; banco = `finished_goods_movements`
  `manual_adjustment` + `waste` con `request_key` (chiusura banco). `service.listTodayCounts('materia' | 'banco')`.
  UI: `components/inventory/InventorySections.tsx`, toggle `/inventory` ↔ `/inventory?sezione=banco`.
- La scheda risposta dice fonte e orario di ogni lettura (`components/ui/SourceStamp.tsx`, `lib/source-status.ts`).


## Magazzino a due blocchi (F0b-2) — presentazione

- `app/(main)/inventory/page.tsx` usa «Quanto ho?» per ricerca e riepilogo e «Le scorte» / «A banco oggi» per l’elenco.
  Materie usa tre letture: `getInventoryStockFull`, `listOpenOrderLines`, `listTodayCounts('materia')`. Banco usa
  `getTodayFinishedGoodsTheoreticalSummary` e `listTodayCounts('banco')`. Gli errori di lettura restano espliciti nella fonte interessata.
- `lib/inventory-row-state.ts` decide lo stato operativo lato server. Saldo negativo → **Da verificare**.
  Saldo non negativo sotto una soglia positiva → **Da fare**. Le altre righe sono **Registrato**, compreso lo zero
  con soglia zero. Le eccezioni sono sempre visibili. Le righe registrate si aprono con `?vista=tutti`
  e i disattivati regolari con giacenza hanno un dettaglio dedicato. Una sola azione per riga.
- `components/inventory/InventorySections.tsx` tiene il timbro di «Contati oggi» visibile a dettaglio chiuso.
  «Atteso» mantiene le regole di `lib/fact-state.ts` e resta separato dal saldo. Test in
  `lib/__tests__/inventory-row-state.test.ts` e `e2e/tests/96-f0b2-inventory.spec.ts`.

## Confronto tra giacenza e lotti (127)

- `/inventory/lotti` legge `v_inventory_lot_review` con il client di sessione e paginazione. La differenza fra
  saldo e lotti aperti riguarda oggi. La quantità di produzione senza lotto somma la parte scoperta **per movimento**
  negli ultimi 30 giorni civili di Roma, compresi i prelievi per preparare una base. Gli scaduti fanno parte del
  totale dei lotti. Non sottrarli una seconda volta e non ricostruire i prelievi passati da un conteggio successivo.
- `reconcile_inventory_lots` riceve tutti i residui aperti, nelle rispettive unità, e il saldo visto.
  Sotto lock controlla che saldo e lotti siano invariati, che ogni conteggio rientri nel ricevuto e che il totale
  convertito non superi il saldo. Un’etichetta aggiuntiva può attribuire solo merce già presente
  (`assign_ingredient_batch`, 118). Il conteggio esclude i semilavorati e registra autore, motivo e dettaglio
  prima/dopo in `inventory_lot_counts`. Non scrive movimenti. Gli scarti fisici passano da `record_stock_exit`.
- `StockAdjustPanel` invia una chiave anche per le variazioni manuali. Dopo l’esito positivo rilegge il saldo.
  Prove in `supabase/tests/lot_reconciliation.test.sql` e `__tests__/lot-review.test.ts`.
