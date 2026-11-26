# ADR 007 — Origine del prezzo dell'ingrediente

**Data:** 2026-11-26 · **Stato:** **proposto**, da approvare dall'utente · **Area:** catalog / documents / SQL
**Origine:** remediation UX V4 «Provenienza del numero» (PB-03, UX-16; `UX_REMEDIATION_REPORT.md` V0.5 punto 4)
**Schema:** **non implementato**. Questo ADR descrive opzioni e raccomandazione; nessuna migration è stata scritta.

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

**Opzione B**, in una migration dedicata. Il numero è il **primo libero al momento**: oggi la 066 è
prenotata dall'ADR 006, ancora *proposto*, quindi questa sarebbe la **067** (o la 066 se l'ADR 006 viene
respinto). Insieme vanno fatte la RPC `record_ingredient_price` e il guard di colonna. La UI di V4 cambia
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
