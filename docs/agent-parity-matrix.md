# Matrice di parità: agente nel sito, Telegram, WhatsApp

> File GENERATO da `modules/whatsapp/__integration__/99-matrice-parita.itest.ts` leggendo lo stack locale dopo i
> collaudi del canale. Non modificarlo a mano: rigeneralo (comandi in testa a quel file).

Il sito non ha un interprete, un registro o una conferma suoi: `modules/whatsapp/web.ts` consegna testo, tocchi e
file allo stesso motore (`engine.ts`) che serve Telegram e WhatsApp. La parità è quindi di costruzione; questa
tabella dice quanta ne è stata anche **provata**, azione per azione, facendo passare gli stessi collaudi
d'integrazione dall'adattatore del sito (`CHANNEL_UNDER_TEST=web`).

Azioni del registro: **59**. Provate dal sito: **57**. Riepilogo provato ma conferma non esercitata: **0**.
Stesso percorso ma non esercitate dal sito: **1**. Non più raggiungibili da un messaggio, su nessun canale: **1**.

| Azione | Tipo | Ruoli | Telegram e WhatsApp (collaudi) | Sito (collaudi) | Esito sul sito |
|---|---|---|---|---|---|
| `bookings.assign_recipe` | scrittura | owner, baker | 1 proposte, 1 confermate | 1 proposte, 1 confermate | provata |
| `bookings.coverage` | lettura | owner, baker, viewer | 19 risposte | 13 risposte | provata |
| `bookings.create` | scrittura | owner, baker | 5 proposte, 3 confermate | 5 proposte, 3 confermate | provata |
| `bookings.query` | lettura | owner, baker, viewer | 20 risposte | 20 risposte | provata |
| `bookings.set_status` | scrittura | owner, baker | 5 proposte, 5 confermate | 5 proposte, 5 confermate | provata |
| `catalog.add_from_document` | scrittura | owner, baker | 1 proposte, 1 confermate | 1 proposte, 1 confermate | provata |
| `catalog.ingredient_info` | lettura | owner, baker, viewer | 25 risposte | 19 risposte | provata |
| `costs.recipe_change` | lettura | owner, baker, viewer | 19 risposte | 19 risposte | provata |
| `costs.recipe_margin` | lettura | owner, baker, viewer | 18 risposte | 16 risposte | provata |
| `counter.close` | scrittura | owner, baker | 5 proposte, 4 confermate | 5 proposte, 4 confermate | provata |
| `counter.remaining` | lettura | owner, baker, viewer | 19 risposte | 11 risposte | provata |
| `counter.waste` | scrittura | owner, baker | 1 proposte, 1 confermate | 1 proposte, 1 confermate | provata |
| `documents.apply_prices` | scrittura | owner, baker | 2 proposte, 2 confermate | 2 proposte, 2 confermate | provata |
| `documents.archive` | scrittura | owner, baker | 1 proposte, 1 confermate | 1 proposte, 1 confermate | provata |
| `documents.archive_source` | scrittura | owner, baker | 57 proposte, 48 confermate | 37 proposte, 32 confermate | provata |
| `documents.match` | scrittura | owner, baker | 3 proposte, 3 confermate | 3 proposte, 3 confermate | provata |
| `documents.query` | lettura | owner, baker, viewer | 7 risposte | 7 risposte | provata |
| `documents.resolve_anomaly` | scrittura | owner, baker | 2 proposte, 2 confermate | 2 proposte, 2 confermate | provata |
| `inventory.count` | scrittura | owner, baker | 135 proposte, 64 confermate | 50 proposte, 26 confermate | provata |
| `inventory.expiring` | lettura | owner, baker, viewer | 9 risposte | 9 risposte | provata |
| `inventory.low_stock` | lettura | owner, baker, viewer | 14 risposte | 14 risposte | provata |
| `inventory.movements` | lettura | owner, baker, viewer | 51 risposte | 27 risposte | provata |
| `inventory.stock` | lettura | owner, baker, viewer | 151 risposte | 112 risposte | provata |
| `inventory.waste` | scrittura | owner, baker | 13 proposte, 11 confermate | 38 proposte, 21 confermate | provata |
| `orders.cancel` | scrittura | owner, baker | 10 proposte, 7 confermate | 4 proposte, 3 confermate | provata |
| `orders.draft_create` | scrittura | owner, baker | 22 proposte, 8 confermate | 16 proposte, 6 confermate | provata |
| `orders.send` | scrittura | owner, baker | 4 proposte, 4 confermate | 2 proposte, 2 confermate | provata |
| `orders.shared_place` | scrittura | owner, baker | 4 proposte, 3 confermate | 4 proposte, 3 confermate | provata |
| `orders.status` | lettura | owner, baker, viewer | 22 risposte | 16 risposte | provata |
| `production.apply_template` | scrittura | owner, baker | 1 proposte, 1 confermate | 1 proposte, 1 confermate | provata |
| `production.coverage` | lettura | owner, baker, viewer | 82 risposte | 70 risposte | provata |
| `production.output_actual` | scrittura | owner, baker | 3 proposte, 2 confermate | 3 proposte, 2 confermate | provata |
| `production.oven_check` | lettura | owner, baker, viewer | 24 risposte | 5 risposte | provata |
| `production.oven_profile_save` | scrittura | owner, baker | 4 proposte, 4 confermate | 3 proposte, 3 confermate | provata |
| `production.plan_check` | scrittura | owner, baker | 22 proposte, 7 confermate | 23 proposte, 5 confermate | provata |
| `production.plan_complete` | scrittura | owner, baker | 5 proposte, 4 confermate | 5 proposte, 4 confermate | provata |
| `production.plan_set` | scrittura | owner, baker | 46 proposte, 16 confermate | 53 proposte, 24 confermate | provata |
| `production.plan_view` | lettura | owner, baker, viewer | 24 risposte | 18 risposte | provata |
| `production.quick_produce` | scrittura | owner, baker | 22 proposte, 17 confermate | 16 proposte, 15 confermate | provata |
| `production.requirements` | lettura | owner, baker, viewer | 15 risposte | 15 risposte | provata |
| `production.simulate` | lettura | owner, baker, viewer | — | — | stesso percorso, non esercitata |
| `purchases.spend` | lettura | owner, baker, viewer | 15 risposte | 13 risposte | provata |
| `queue.causes` | lettura | owner, baker, viewer | 10 risposte | 10 risposte | provata |
| `receipts.open` | scrittura | owner, baker | 2 proposte, 2 confermate | 2 proposte, 2 confermate | provata |
| `receipts.open_from_document` | scrittura | owner, baker | 17 proposte, 14 confermate | 5 proposte, 4 confermate | provata |
| `receipts.practice` | scrittura | owner, baker | 159 proposte, 139 confermate | 79 proposte, 66 confermate | provata |
| `receipts.practice_open` | scrittura | owner, baker | 78 proposte, 78 confermate | 42 proposte, 42 confermate | provata |
| `receipts.query` | lettura | owner, baker, viewer | 4 risposte | 4 risposte | provata |
| `receipts.receive_all` | scrittura | owner, baker | 3 proposte, 3 confermate | 3 proposte, 3 confermate | provata |
| `receipts.receive_document` | scrittura | owner, baker | — | — | non nasce più da un messaggio (dalla 100), su nessun canale |
| `receipts.record` | scrittura | owner, baker | 36 proposte, 20 confermate | 22 proposte, 14 confermate | provata |
| `receipts.record_without_order` | scrittura | owner, baker | 21 proposte, 13 confermate | 17 proposte, 11 confermate | provata |
| `recipes.import` | scrittura | owner, baker | 4 proposte, 3 confermate | 4 proposte, 3 confermate | provata |
| `recipes.view` | lettura | owner, baker, viewer | 16 risposte | 16 risposte | provata |
| `sales.receipts` | lettura | owner, baker, viewer | 6 risposte | 6 risposte | provata |
| `sales.record` | scrittura | owner, baker | 5 proposte, 1 confermate | 5 proposte, 1 confermate | provata |
| `sales.summary` | lettura | owner, baker, viewer | 12 risposte | 12 risposte | provata |
| `sales.top_products` | lettura | owner, baker, viewer | 8 risposte | 8 risposte | provata |
| `summary.today` | lettura | owner, baker, viewer | 10 risposte | 10 risposte | provata |

## Come leggere la tabella

- **Letture**: numero di risposte date da quell'azione (il motore ricorda sull'evento quale consultazione ha fatto).
- **Scritture**: proposte nate con il loro riepilogo e, di queste, quante confermate ed eseguite. Le altre sono state
  annullate, corrette, scadute o lasciate aperte dal collaudo: è il comportamento provato, non un errore.
- I numeri dei due gruppi non sono confrontabili fra loro in valore assoluto: «Telegram e WhatsApp» somma la suite
  normale (compresi i collaudi che esistono solo per quei canali), «Sito» è la stessa suite fatta passare dal sito.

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
