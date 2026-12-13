# Matrice di parità: agente nel sito, Telegram, WhatsApp

> File GENERATO da `modules/whatsapp/__integration__/99-matrice-parita.itest.ts` leggendo lo stack locale dopo i
> collaudi del canale. Non modificarlo a mano: rigeneralo (comandi in testa a quel file).

Il sito non ha un interprete, un registro o una conferma suoi: `modules/whatsapp/web.ts` consegna testo, tocchi e
file allo stesso motore (`engine.ts`) che serve Telegram e WhatsApp. La parità è quindi di costruzione; questa
tabella dice quanta ne è stata anche **provata**, azione per azione, facendo passare gli stessi collaudi
d'integrazione dall'adattatore del sito (`CHANNEL_UNDER_TEST=web`).

Azioni del registro: **66**. Provate dal sito: **66**. Riepilogo provato ma conferma non esercitata: **0**.
Stesso percorso ma non esercitate dal sito: **0**. Non più raggiungibili da un messaggio, su nessun canale: **0**.

| Azione | Tipo | Ruoli | Telegram e WhatsApp (collaudi) | Sito (collaudi) | Esito sul sito |
|---|---|---|---|---|---|
| `bookings.assign_recipe` | scrittura | owner, baker | 1 proposte, 1 confermate | 2 proposte, 2 confermate | provata |
| `bookings.coverage` | lettura | owner, baker, viewer | 26 risposte | 30 risposte | provata |
| `bookings.create` | scrittura | owner, baker | 7 proposte, 3 confermate | 12 proposte, 6 confermate | provata |
| `bookings.query` | lettura | owner, baker, viewer | 32 risposte | 47 risposte | provata |
| `bookings.set_status` | scrittura | owner, baker | 5 proposte, 5 confermate | 10 proposte, 10 confermate | provata |
| `catalog.add_from_document` | scrittura | owner, baker | 1 proposte, 1 confermate | 2 proposte, 2 confermate | provata |
| `catalog.ingredient_info` | lettura | owner, baker, viewer | 53 risposte | 57 risposte | provata |
| `costs.recipe_change` | lettura | owner, baker, viewer | 25 risposte | 39 risposte | provata |
| `costs.recipe_margin` | lettura | owner, baker, viewer | 41 risposte | 56 risposte | provata |
| `counter.close` | scrittura | owner, baker | 6 proposte, 4 confermate | 11 proposte, 8 confermate | provata |
| `counter.remaining` | lettura | owner, baker, viewer | 28 risposte | 26 risposte | provata |
| `counter.waste` | scrittura | owner, baker | 1 proposte, 1 confermate | 2 proposte, 2 confermate | provata |
| `documents.apply_prices` | scrittura | owner, baker | 2 proposte, 2 confermate | 4 proposte, 4 confermate | provata |
| `documents.archive` | scrittura | owner, baker | 1 proposte, 1 confermate | 2 proposte, 2 confermate | provata |
| `documents.archive_source` | scrittura | owner, baker | 70 proposte, 59 confermate | 80 proposte, 70 confermate | provata |
| `documents.match` | scrittura | owner, baker | 3 proposte, 3 confermate | 6 proposte, 6 confermate | provata |
| `documents.query` | lettura | owner, baker, viewer | 9 risposte | 16 risposte | provata |
| `documents.resolve_anomaly` | scrittura | owner, baker | 2 proposte, 2 confermate | 4 proposte, 4 confermate | provata |
| `fiscal.regime` | lettura | owner, baker, viewer | 12 risposte | 20 risposte | provata |
| `fiscal.vat_month` | lettura | owner, baker, viewer | 13 risposte | 22 risposte | provata |
| `inventory.count` | scrittura | owner, baker | 202 proposte, 99 confermate | 119 proposte, 53 confermate | provata |
| `inventory.expiring` | lettura | owner, baker, viewer | 11 risposte | 15 risposte | provata |
| `inventory.low_stock` | lettura | owner, baker, viewer | 28 risposte | 34 risposte | provata |
| `inventory.movements` | lettura | owner, baker, viewer | 89 risposte | 60 risposte | provata |
| `inventory.stock` | lettura | owner, baker, viewer | 277 risposte | 237 risposte | provata |
| `inventory.waste` | scrittura | owner, baker | 16 proposte, 12 confermate | 95 proposte, 43 confermate | provata |
| `orders.cancel` | scrittura | owner, baker | 13 proposte, 9 confermate | 8 proposte, 6 confermate | provata |
| `orders.draft_create` | scrittura | owner, baker | 28 proposte, 9 confermate | 35 proposte, 12 confermate | provata |
| `orders.from_plan` | scrittura | owner, baker | 5 proposte, 2 confermate | 10 proposte, 4 confermate | provata |
| `orders.send` | scrittura | owner, baker | 5 proposte, 5 confermate | 4 proposte, 4 confermate | provata |
| `orders.shared_place` | scrittura | owner, baker | 4 proposte, 3 confermate | 8 proposte, 6 confermate | provata |
| `orders.status` | lettura | owner, baker, viewer | 47 risposte | 33 risposte | provata |
| `production.allergens` | lettura | owner, baker, viewer | 92 risposte | 102 risposte | provata |
| `production.apply_template` | scrittura | owner, baker | 1 proposte, 1 confermate | 2 proposte, 2 confermate | provata |
| `production.coverage` | lettura | owner, baker, viewer | 114 risposte | 156 risposte | provata |
| `production.make_preparation` | scrittura | owner, baker | 14 proposte, 8 confermate | 16 proposte, 10 confermate | provata |
| `production.output_actual` | scrittura | owner, baker | 3 proposte, 2 confermate | 6 proposte, 4 confermate | provata |
| `production.oven_check` | lettura | owner, baker, viewer | 37 risposte | 11 risposte | provata |
| `production.oven_profile_save` | scrittura | owner, baker | 6 proposte, 6 confermate | 5 proposte, 5 confermate | provata |
| `production.plan_check` | scrittura | owner, baker | 24 proposte, 8 confermate | 31 proposte, 10 confermate | provata |
| `production.plan_complete` | scrittura | owner, baker | 6 proposte, 4 confermate | 11 proposte, 8 confermate | provata |
| `production.plan_move` | scrittura | owner, baker | 1 proposte, 1 confermate | 2 proposte, 2 confermate | provata |
| `production.plan_set` | scrittura | owner, baker | 71 proposte, 22 confermate | 106 proposte, 43 confermate | provata |
| `production.plan_view` | lettura | owner, baker, viewer | 97 risposte | 41 risposte | provata |
| `production.preparations` | lettura | owner, baker, viewer | 21 risposte | 20 risposte | provata |
| `production.quick_produce` | scrittura | owner, baker | 28 proposte, 20 confermate | 35 proposte, 32 confermate | provata |
| `production.requirements` | lettura | owner, baker, viewer | 23 risposte | 35 risposte | provata |
| `production.simulate` | lettura | owner, baker, viewer | 1 risposte | 7 risposte | provata |
| `purchases.spend` | lettura | owner, baker, viewer | 31 risposte | 31 risposte | provata |
| `queue.causes` | lettura | owner, baker, viewer | 10 risposte | 15 risposte | provata |
| `receipts.open` | scrittura | owner, baker | 2 proposte, 2 confermate | 4 proposte, 4 confermate | provata |
| `receipts.open_from_document` | scrittura | owner, baker | 23 proposte, 19 confermate | 10 proposte, 8 confermate | provata |
| `receipts.practice` | scrittura | owner, baker | 222 proposte, 194 confermate | 162 proposte, 134 confermate | provata |
| `receipts.practice_open` | scrittura | owner, baker | 125 proposte, 125 confermate | 88 proposte, 88 confermate | provata |
| `receipts.query` | lettura | owner, baker, viewer | 6 risposte | 10 risposte | provata |
| `receipts.receive_all` | scrittura | owner, baker | 3 proposte, 3 confermate | 6 proposte, 6 confermate | provata |
| `receipts.receive_document` | scrittura | owner, baker | — | 20 proposte, 5 confermate | provata |
| `receipts.record` | scrittura | owner, baker | 43 proposte, 23 confermate | 44 proposte, 28 confermate | provata |
| `receipts.record_without_order` | scrittura | owner, baker | 24 proposte, 15 confermate | 36 proposte, 24 confermate | provata |
| `recipes.import` | scrittura | owner, baker | 4 proposte, 3 confermate | 8 proposte, 6 confermate | provata |
| `recipes.view` | lettura | owner, baker, viewer | 32 risposte | 48 risposte | provata |
| `sales.receipts` | lettura | owner, baker, viewer | 8 risposte | 14 risposte | provata |
| `sales.record` | scrittura | owner, baker | 7 proposte, 1 confermate | 13 proposte, 2 confermate | provata |
| `sales.summary` | lettura | owner, baker, viewer | 22 risposte | 38 risposte | provata |
| `sales.top_products` | lettura | owner, baker, viewer | 12 risposte | 20 risposte | provata |
| `summary.today` | lettura | owner, baker, viewer | 12 risposte | 17 risposte | provata |

## Come leggere la tabella

- **Letture**: numero di risposte date da quell'azione (il motore ricorda sull'evento quale consultazione ha fatto).
- **Scritture**: proposte nate con il loro riepilogo e, di queste, quante confermate ed eseguite. Le altre sono state
  annullate, corrette, scadute o lasciate aperte dal collaudo: è il comportamento provato, non un errore.
- I numeri dei due gruppi non sono confrontabili fra loro in valore assoluto: «Telegram e WhatsApp» somma la suite
  normale (compresi i collaudi che esistono solo per quei canali), «Sito» è la stessa suite fatta passare dal sito.

## Collaudi che restano rossi con `CHANNEL_UNDER_TEST=web`

Non sono elencati qui a mano. Ogni caso che dal sito non passa è classificato in
`modules/whatsapp/__integration__/web-parity.manifest.json` (non applicabile al trasporto del sito, oppure coperto
da una prova equivalente con file, test e asserzioni su identità, permessi, recupero e risultato; un difetto
aperto fa fallire il controllo). L'esecuzione a suite intera termina con `scripts/e2e/web-parity-check.mjs`,
che rifiuta fallimenti non spiegati, voci del manifesto non più vere ed equivalenti non eseguiti o non superati.
Il verdetto dell'ultima esecuzione, con lo SHA verificato e i numeri, è in `docs/agent-web-runner.md` (generato).

## Capacità che non sono azioni del registro

| Capacità | Telegram | Sito | Nota |
|---|---|---|---|
| Testo libero, domande di chiarimento, scelte | sì | sì | stesso interprete; pulsanti di scelta nel pannello |
| Conferma, correzione, annullamento | sì | sì | stessa porta (`settle.ts`): una proposta, un effetto |
| Foto (JPEG, PNG, WebP) e PDF | sì | sì | sul sito con la validazione dei caricamenti (`prepareUpload`) |
| Vocali | sì (Ogg/Opus) | sì | Ogg/Opus com'è; WebM/Opus di Chrome, Edge e Safari rimesso in Ogg (`webm-opus.ts`) |
| Frasi libere con Claude | sì | sì | stesse variabili; al modello arriva solo il testo |
| Recupero dopo un'interruzione | media | testo, tocchi e media | sul sito nessuno riconsegna: tutto si acquisisce prima |
| Proposta condivisa con «Da confermare» | sì | sì | la stessa riga; nessuna copia fra i canali |
| Giorno della pagina come contesto | — | sì («Domani») | solo presentazione e default del giorno; una data scritta prevale |
| Collegamento con codice, numero, revoca dal profilo | sì | non serve | sul sito l'identità è la sessione |
| Avvisi che nominano il canale | «questo numero / questa chat» | «la chat con l'agente» | solo parole (`forSite`) |
