# ADR 006 — Righe di lotto della stessa riga d'ordine: stato del ricevimento calcolato per riga d'ordine

**Data:** 2026-11-26 · **Stato:** **proposto**, da approvare dall'utente · **Area:** goods-receipts / SQL
**Origine:** remediation UX V2 (flagship 1), finding UX-13 di `UX_AUDIT_REPORT.md`

## Contesto

- Con la 061 una sessione d'ordine ha una riga per ogni riga d'ordine (`order_line_item_id`). La RPC
  `complete_purchase_receipt` evade la riga d'ordine indicata e rifiuta l'eccedenza (P0046, ADR 002).
- Un collo può portare un lotto diverso da quello di un altro collo della stessa riga d'ordine. Una riga di
  ricevimento ha un solo `lot_number`/`expiry_date`, quindi due lotti richiedono due righe.
- Fino a V2 la scansione cercava «stesso prodotto e stesso lotto»: un collo con lotto su una riga attesa
  senza lotto creava una **seconda riga scollegata** dall'ordine. L'ordine avanzava (la RPC trovava la riga
  d'ordine per prodotto), ma la riga attesa restava «da ricevere» e il ricevimento risultava parziale.

## Cosa fa V2 senza cambiare SQL (già implementato)

Tutto lato app, senza nuova RPC né migration (`modules/goods-receipts/scan-target.ts`, testato):

1. una scansione con lotto su una riga attesa ancora vuota **assegna il lotto a quella riga**;
2. un lotto diverso crea una riga «Nuovo lotto per la stessa consegna» con lo **stesso
   `order_line_item_id`** (il trigger 061 `fn_receipt_line_order_link_guard` lo consente perché la riga
   d'ordine appartiene all'ordine del ricevimento);
3. l'atteso del gruppo viene **ridistribuito** tra le righe di lotto (`rebalanceGroupExpected`): il totale
   non cambia, la riga principale prende il mancante. Così lo stato calcolato dalla RPC (riga per riga)
   coincide con quello dell'ordine;
4. una scansione senza lotto non eredita il lotto di altre righe.

## Limite residuo (perché serve una decisione)

La RPC ricalcola `line_status` **solo per le righe con delta > 0** e lo stato del ricevimento riga per riga.
Caso scoperto: la riga principale viene contabilizzata come `partial` (es. 4 su 10), poi il resto arriva su
un altro lotto e viene contabilizzato. La ridistribuzione abbassa l'atteso della riga principale a 4, ma il
suo `line_status` resta `partial` perché non ha un nuovo delta, quindi il ricevimento resta «Parziale»
anche se la riga d'ordine è completa. Si presenta solo con **due conferme separate** sulla stessa riga
d'ordine e lotti diversi.

## Proposta (richiede approvazione)

Una migration dedicata — numero: il **primo libero al momento dell'approvazione** (la 066 e la 067 sono state
prese da V5, vedi nota sotto) —, `create or replace function complete_purchase_receipt` (stessa firma, stessa
transazione e stessi lock), con un solo cambio di semantica:

- a fine completamento, `line_status` delle righe con `order_line_item_id` si ricalcola **per gruppo**:
  ricevuto del gruppo ≥ atteso del gruppo ⇒ `received` per tutte le righe del gruppo senza discrepanza;
- lo stato del ricevimento (`v_has_partial`/`v_has_pending`) si calcola **per riga d'ordine** (somma delle
  righe di lotto) e, per le righe senza ordine, riga per riga come oggi;
- test SQL nuovi in `supabase/tests/receipt_lot_lines.test.sql`: due lotti in una conferma; due lotti in due
  conferme (il caso sopra); eccedenza sul secondo lotto ⇒ P0046; idempotenza (`qty_posted`) invariata.

**Nota V5 (2026-11-26).** L'esclusione dei lotti scaduti dall'allocazione FEFO (`post_production_items`) non
fa più parte di questa proposta: è stata implementata da V5 nella **066** (`066_fefo_skip_expired_lots.sql`),
perché è una correzione indipendente da questo ADR. V5 ha usato anche la 067 (ADR 008). Questo ADR prenderà
il primo numero libero al momento dell'approvazione.

## Alternative scartate

- **Più lotti su una sola riga** (tabella figlia `purchase_receipt_line_lots`): è il modello più pulito, ma
  cambia lo schema, la RPC, i lotti (`ingredient_batches.receipt_line_id`) e la UI. Troppo per un fix di
  continuità dello scanner.
- **Lasciare la seconda riga scollegata** (comportamento pre-V2): è il difetto UX-13.
- **Ricalcolare `line_status` dall'app**: scriverebbe uno stato che la RPC considera suo, fuori dalla
  transazione di completamento.

## Decisione richiesta

Approvare la migration come sopra, oppure accettare il limite residuo.
