# Matrice di parità: agente nel sito, Telegram, WhatsApp

> File GENERATO da `modules/whatsapp/__integration__/99-matrice-parita.itest.ts` leggendo lo stack locale dopo i
> collaudi del canale. Non modificarlo a mano: rigeneralo (comandi in testa a quel file).

Il sito non ha un interprete, un registro o una conferma suoi: `modules/whatsapp/web.ts` consegna testo, tocchi e
file allo stesso motore (`engine.ts`) che serve Telegram e WhatsApp. La parità è quindi di costruzione; questa
tabella dice quanta ne è stata anche **provata**, azione per azione, facendo passare gli stessi collaudi
d'integrazione dall'adattatore del sito (`CHANNEL_UNDER_TEST=web`).

Azioni del registro: **59**. Provate dal sito: **58**. Riepilogo provato ma conferma non esercitata: **0**.
Stesso percorso ma non esercitate dal sito: **0**. Non più raggiungibili da un messaggio, su nessun canale: **1**.

| Azione | Tipo | Ruoli | Telegram e WhatsApp (collaudi) | Sito (collaudi) | Esito sul sito |
|---|---|---|---|---|---|
| `bookings.assign_recipe` | scrittura | owner, baker | 2 proposte, 2 confermate | 1 proposte, 1 confermate | provata |
| `bookings.coverage` | lettura | owner, baker, viewer | 35 risposte | 22 risposte | provata |
| `bookings.create` | scrittura | owner, baker | 10 proposte, 6 confermate | 5 proposte, 3 confermate | provata |
| `bookings.query` | lettura | owner, baker, viewer | 37 risposte | 22 risposte | provata |
| `bookings.set_status` | scrittura | owner, baker | 10 proposte, 10 confermate | 5 proposte, 5 confermate | provata |
| `catalog.add_from_document` | scrittura | owner, baker | 2 proposte, 2 confermate | 1 proposte, 1 confermate | provata |
| `catalog.ingredient_info` | lettura | owner, baker, viewer | 47 risposte | 19 risposte | provata |
| `costs.recipe_change` | lettura | owner, baker, viewer | 35 risposte | 21 risposte | provata |
| `costs.recipe_margin` | lettura | owner, baker, viewer | 35 risposte | 16 risposte | provata |
| `counter.close` | scrittura | owner, baker | 10 proposte, 8 confermate | 5 proposte, 4 confermate | provata |
| `counter.remaining` | lettura | owner, baker, viewer | 34 risposte | 11 risposte | provata |
| `counter.waste` | scrittura | owner, baker | 2 proposte, 2 confermate | 1 proposte, 1 confermate | provata |
| `documents.apply_prices` | scrittura | owner, baker | 4 proposte, 4 confermate | 2 proposte, 2 confermate | provata |
| `documents.archive` | scrittura | owner, baker | 2 proposte, 2 confermate | 1 proposte, 1 confermate | provata |
| `documents.archive_source` | scrittura | owner, baker | 105 proposte, 89 confermate | 43 proposte, 38 confermate | provata |
| `documents.match` | scrittura | owner, baker | 6 proposte, 6 confermate | 3 proposte, 3 confermate | provata |
| `documents.query` | lettura | owner, baker, viewer | 14 risposte | 7 risposte | provata |
| `documents.resolve_anomaly` | scrittura | owner, baker | 4 proposte, 4 confermate | 2 proposte, 2 confermate | provata |
| `inventory.count` | scrittura | owner, baker | 229 proposte, 108 confermate | 52 proposte, 28 confermate | provata |
| `inventory.expiring` | lettura | owner, baker, viewer | 15 risposte | 11 risposte | provata |
| `inventory.low_stock` | lettura | owner, baker, viewer | 25 risposte | 16 risposte | provata |
| `inventory.movements` | lettura | owner, baker, viewer | 84 risposte | 31 risposte | provata |
| `inventory.stock` | lettura | owner, baker, viewer | 271 risposte | 150 risposte | provata |
| `inventory.waste` | scrittura | owner, baker | 23 proposte, 19 confermate | 80 proposte, 42 confermate | provata |
| `orders.cancel` | scrittura | owner, baker | 18 proposte, 13 confermate | 4 proposte, 3 confermate | provata |
| `orders.draft_create` | scrittura | owner, baker | 41 proposte, 15 confermate | 16 proposte, 6 confermate | provata |
| `orders.send` | scrittura | owner, baker | 7 proposte, 7 confermate | 2 proposte, 2 confermate | provata |
| `orders.shared_place` | scrittura | owner, baker | 9 proposte, 7 confermate | 4 proposte, 3 confermate | provata |
| `orders.status` | lettura | owner, baker, viewer | 39 risposte | 18 risposte | provata |
| `production.apply_template` | scrittura | owner, baker | 2 proposte, 2 confermate | 1 proposte, 1 confermate | provata |
| `production.coverage` | lettura | owner, baker, viewer | 153 risposte | 74 risposte | provata |
| `production.output_actual` | scrittura | owner, baker | 6 proposte, 4 confermate | 3 proposte, 2 confermate | provata |
| `production.oven_check` | lettura | owner, baker, viewer | 37 risposte | 7 risposte | provata |
| `production.oven_profile_save` | scrittura | owner, baker | 6 proposte, 6 confermate | 5 proposte, 5 confermate | provata |
| `production.plan_check` | scrittura | owner, baker | 36 proposte, 13 confermate | 38 proposte, 14 confermate | provata |
| `production.plan_complete` | scrittura | owner, baker | 10 proposte, 8 confermate | 5 proposte, 4 confermate | provata |
| `production.plan_set` | scrittura | owner, baker | 84 proposte, 30 confermate | 63 proposte, 30 confermate | provata |
| `production.plan_view` | lettura | owner, baker, viewer | 42 risposte | 20 risposte | provata |
| `production.quick_produce` | scrittura | owner, baker | 41 proposte, 33 confermate | 16 proposte, 15 confermate | provata |
| `production.requirements` | lettura | owner, baker, viewer | 27 risposte | 17 risposte | provata |
| `production.simulate` | lettura | owner, baker, viewer | 2 risposte | 6 risposte | provata |
| `purchases.spend` | lettura | owner, baker, viewer | 26 risposte | 15 risposte | provata |
| `queue.causes` | lettura | owner, baker, viewer | 17 risposte | 12 risposte | provata |
| `receipts.open` | scrittura | owner, baker | 4 proposte, 4 confermate | 2 proposte, 2 confermate | provata |
| `receipts.open_from_document` | scrittura | owner, baker | 28 proposte, 23 confermate | 5 proposte, 4 confermate | provata |
| `receipts.practice` | scrittura | owner, baker | 292 proposte, 254 confermate | 79 proposte, 66 confermate | provata |
| `receipts.practice_open` | scrittura | owner, baker | 143 proposte, 143 confermate | 42 proposte, 42 confermate | provata |
| `receipts.query` | lettura | owner, baker, viewer | 8 risposte | 4 risposte | provata |
| `receipts.receive_all` | scrittura | owner, baker | 6 proposte, 6 confermate | 3 proposte, 3 confermate | provata |
| `receipts.receive_document` | scrittura | owner, baker | — | — | non nasce più da un messaggio (dalla 100), su nessun canale |
| `receipts.record` | scrittura | owner, baker | 67 proposte, 39 confermate | 22 proposte, 14 confermate | provata |
| `receipts.record_without_order` | scrittura | owner, baker | 40 proposte, 25 confermate | 17 proposte, 11 confermate | provata |
| `recipes.import` | scrittura | owner, baker | 8 proposte, 6 confermate | 4 proposte, 3 confermate | provata |
| `recipes.view` | lettura | owner, baker, viewer | 32 risposte | 16 risposte | provata |
| `sales.receipts` | lettura | owner, baker, viewer | 12 risposte | 6 risposte | provata |
| `sales.record` | scrittura | owner, baker | 10 proposte, 2 confermate | 5 proposte, 1 confermate | provata |
| `sales.summary` | lettura | owner, baker, viewer | 24 risposte | 12 risposte | provata |
| `sales.top_products` | lettura | owner, baker, viewer | 16 risposte | 8 risposte | provata |
| `summary.today` | lettura | owner, baker, viewer | 17 risposte | 12 risposte | provata |

## Come leggere la tabella

- **Letture**: numero di risposte date da quell'azione (il motore ricorda sull'evento quale consultazione ha fatto).
- **Scritture**: proposte nate con il loro riepilogo e, di queste, quante confermate ed eseguite. Le altre sono state
  annullate, corrette, scadute o lasciate aperte dal collaudo: è il comportamento provato, non un errore.
- I numeri dei due gruppi non sono confrontabili fra loro in valore assoluto: «Telegram e WhatsApp» somma la suite
  normale (compresi i collaudi che esistono solo per quei canali), «Sito» è la stessa suite fatta passare dal sito.

## Collaudi che restano rossi con `CHANNEL_UNDER_TEST=web` (propri di un canale)

Ultima esecuzione completa (10 dicembre 2026, codice integrato con `origin/main` `611d3b4`): 707 superati su 740,
32 non superati in 9 file, 1 saltato (questa matrice). Nessuno riguarda un'operazione che dal sito manca:

| File | Casi | Perché non vale per il sito |
|---|---|---|
| `01-identita`, `18-persone-accessi` | 6 + 12 | collegamento con codice e numero, revoca del collegamento per canale, riconsegna di una risposta persa, due canali della stessa persona: sul sito l'identità è la sessione e non c'è consegna |
| `11-ruoli-conferma-recupero`, `24-bozza-app-telegram`, `37-ddt-pratica-da-foto` | 2 + 1 + 1 | «numero scollegato» / accesso revocato: chi è rimosso non ha più sessione e il sito rifiuta prima del motore (rifiuto più forte, parole diverse) |
| `21-copertura-ricette`, `22-consultazioni-trasversali` | 4 + 1 | risposta trattenuta in consegna dopo la revoca; due casi leggono l'evento per `wamid` del canale |
| `32-frasi-libere-claude` | 4 | riconsegna dello stesso messaggio dal fornitore del canale; lettura dell'evento per `wamid` |
| `07-errori-e-conteggi` | 1 | «file non scaricabile da WhatsApp»: sul sito il file è già nel deposito al momento dell'acquisizione |

Gli equivalenti del sito (doppio invio, risposta persa, revoca, altra pasticceria, conferma da due superfici) sono
provati in `41-agente-web.itest.ts` e nella spec `9991-agente-web`.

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
