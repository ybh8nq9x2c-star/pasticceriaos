# Matrice di parità: agente nel sito, Telegram, WhatsApp

> File GENERATO da `modules/whatsapp/__integration__/99-matrice-parita.itest.ts` leggendo lo stack locale dopo i
> collaudi del canale. Non modificarlo a mano: rigeneralo (comandi in testa a quel file).

Il sito non ha un interprete, un registro o una conferma suoi: `modules/whatsapp/web.ts` consegna testo, tocchi e
file allo stesso motore (`engine.ts`) che serve Telegram e WhatsApp. La parità è quindi di costruzione; questa
tabella dice quanta ne è stata anche **provata**, azione per azione, facendo passare gli stessi collaudi
d'integrazione dall'adattatore del sito (`CHANNEL_UNDER_TEST=web`).

Azioni del registro: **72**. Provate dal sito: **72**. Riepilogo provato ma conferma non esercitata: **0**.
Stesso percorso ma non esercitate dal sito: **0**. Non più raggiungibili da un messaggio, su nessun canale: **0**.

| Azione | Tipo | Ruoli | Telegram e WhatsApp (collaudi) | Sito (collaudi) | Esito sul sito |
|---|---|---|---|---|---|
| `bookings.assign_recipe` | scrittura | owner, baker | 2 proposte, 2 confermate | 3 proposte, 3 confermate | provata |
| `bookings.balance` | lettura | owner, baker, viewer | 50 risposte | 57 risposte | provata |
| `bookings.coverage` | lettura | owner, baker, viewer | 41 risposte | 39 risposte | provata |
| `bookings.create` | scrittura | owner, baker | 30 proposte, 26 confermate | 33 proposte, 27 confermate | provata |
| `bookings.payment` | scrittura | owner, baker | 24 proposte, 18 confermate | 30 proposte, 22 confermate | provata |
| `bookings.plan` | scrittura | owner, baker | 6 proposte, 6 confermate | 6 proposte, 6 confermate | provata |
| `bookings.query` | lettura | owner, baker, viewer | 36 risposte | 50 risposte | provata |
| `bookings.set_status` | scrittura | owner, baker | 20 proposte, 18 confermate | 21 proposte, 20 confermate | provata |
| `catalog.add_from_document` | scrittura | owner, baker | 2 proposte, 2 confermate | 3 proposte, 3 confermate | provata |
| `catalog.ingredient_info` | lettura | owner, baker, viewer | 53 risposte | 57 risposte | provata |
| `costs.recipe_change` | lettura | owner, baker, viewer | 38 risposte | 47 risposte | provata |
| `costs.recipe_margin` | lettura | owner, baker, viewer | 45 risposte | 60 risposte | provata |
| `counter.close` | scrittura | owner, baker | 11 proposte, 9 confermate | 15 proposte, 12 confermate | provata |
| `counter.remaining` | lettura | owner, baker, viewer | 41 risposte | 30 risposte | provata |
| `counter.waste` | scrittura | owner, baker | 3 proposte, 3 confermate | 3 proposte, 3 confermate | provata |
| `documents.apply_prices` | scrittura | owner, baker | 5 proposte, 5 confermate | 6 proposte, 6 confermate | provata |
| `documents.archive` | scrittura | owner, baker | 2 proposte, 2 confermate | 3 proposte, 3 confermate | provata |
| `documents.archive_source` | scrittura | owner, baker | 131 proposte, 111 confermate | 119 proposte, 104 confermate | provata |
| `documents.match` | scrittura | owner, baker | 7 proposte, 7 confermate | 9 proposte, 9 confermate | provata |
| `documents.query` | lettura | owner, baker, viewer | 15 risposte | 21 risposte | provata |
| `documents.resolve_anomaly` | scrittura | owner, baker | 5 proposte, 5 confermate | 6 proposte, 6 confermate | provata |
| `fiscal.regime` | lettura | owner, baker, viewer | 16 risposte | 24 risposte | provata |
| `fiscal.vat_month` | lettura | owner, baker, viewer | 18 risposte | 27 risposte | provata |
| `inventory.count` | scrittura | owner, baker | 341 proposte, 166 confermate | 163 proposte, 73 confermate | provata |
| `inventory.expiring` | lettura | owner, baker, viewer | 14 risposte | 17 risposte | provata |
| `inventory.low_stock` | lettura | owner, baker, viewer | 33 risposte | 37 risposte | provata |
| `inventory.movements` | lettura | owner, baker, viewer | 113 risposte | 61 risposte | provata |
| `inventory.stock` | lettura | owner, baker, viewer | 417 risposte | 301 risposte | provata |
| `inventory.waste` | scrittura | owner, baker | 25 proposte, 19 confermate | 102 proposte, 48 confermate | provata |
| `orders.cancel` | scrittura | owner, baker | 24 proposte, 17 confermate | 12 proposte, 9 confermate | provata |
| `orders.draft_create` | scrittura | owner, baker | 49 proposte, 19 confermate | 48 proposte, 18 confermate | provata |
| `orders.from_plan` | scrittura | owner, baker | 11 proposte, 4 confermate | 16 proposte, 6 confermate | provata |
| `orders.send` | scrittura | owner, baker | 10 proposte, 10 confermate | 6 proposte, 6 confermate | provata |
| `orders.shared_place` | scrittura | owner, baker | 9 proposte, 7 confermate | 12 proposte, 9 confermate | provata |
| `orders.status` | lettura | owner, baker, viewer | 61 risposte | 38 risposte | provata |
| `production.allergens` | lettura | owner, baker, viewer | 60 risposte | 65 risposte | provata |
| `production.apply_template` | scrittura | owner, baker | 3 proposte, 3 confermate | 3 proposte, 3 confermate | provata |
| `production.coverage` | lettura | owner, baker, viewer | 176 risposte | 200 risposte | provata |
| `production.make_preparation` | scrittura | owner, baker | 6 proposte, 4 confermate | 9 proposte, 6 confermate | provata |
| `production.output_actual` | scrittura | owner, baker | 9 proposte, 6 confermate | 12 proposte, 8 confermate | provata |
| `production.oven_check` | lettura | owner, baker, viewer | 59 risposte | 11 risposte | provata |
| `production.oven_profile_save` | scrittura | owner, baker | 10 proposte, 10 confermate | 5 proposte, 5 confermate | provata |
| `production.plan_check` | scrittura | owner, baker | 42 proposte, 17 confermate | 43 proposte, 17 confermate | provata |
| `production.plan_complete` | scrittura | owner, baker | 12 proposte, 10 confermate | 15 proposte, 12 confermate | provata |
| `production.plan_move` | scrittura | owner, baker | 2 proposte, 2 confermate | 3 proposte, 3 confermate | provata |
| `production.plan_set` | scrittura | owner, baker | 121 proposte, 40 confermate | 145 proposte, 57 confermate | provata |
| `production.plan_view` | lettura | owner, baker, viewer | 119 risposte | 47 risposte | provata |
| `production.preparations` | lettura | owner, baker, viewer | 17 risposte | 14 risposte | provata |
| `production.quick_produce` | scrittura | owner, baker | 52 proposte, 40 confermate | 48 proposte, 45 confermate | provata |
| `production.requirements` | lettura | owner, baker, viewer | 30 risposte | 41 risposte | provata |
| `production.simulate` | lettura | owner, baker, viewer | 2 risposte | 8 risposte | provata |
| `purchases.spend` | lettura | owner, baker, viewer | 45 risposte | 38 risposte | provata |
| `queue.causes` | lettura | owner, baker, viewer | 19 risposte | 23 risposte | provata |
| `quotes.decide` | scrittura | owner, baker | 21 proposte, 15 confermate | 23 proposte, 17 confermate | provata |
| `quotes.query` | lettura | owner, baker, viewer | 16 risposte | 18 risposte | provata |
| `quotes.save` | scrittura | owner, baker | 32 proposte, 21 confermate | 26 proposte, 23 confermate | provata |
| `receipts.open` | scrittura | owner, baker | 5 proposte, 5 confermate | 6 proposte, 6 confermate | provata |
| `receipts.open_from_document` | scrittura | owner, baker | 41 proposte, 34 confermate | 15 proposte, 12 confermate | provata |
| `receipts.practice` | scrittura | owner, baker | 397 proposte, 346 confermate | 243 proposte, 201 confermate | provata |
| `receipts.practice_open` | scrittura | owner, baker | 223 proposte, 223 confermate | 132 proposte, 132 confermate | provata |
| `receipts.query` | lettura | owner, baker, viewer | 9 risposte | 12 risposte | provata |
| `receipts.receive_all` | scrittura | owner, baker | 7 proposte, 7 confermate | 9 proposte, 9 confermate | provata |
| `receipts.receive_document` | scrittura | owner, baker | — | 20 proposte, 5 confermate | provata |
| `receipts.record` | scrittura | owner, baker | 80 proposte, 44 confermate | 66 proposte, 42 confermate | provata |
| `receipts.record_without_order` | scrittura | owner, baker | 47 proposte, 30 confermate | 54 proposte, 36 confermate | provata |
| `recipes.import` | scrittura | owner, baker | 9 proposte, 7 confermate | 12 proposte, 9 confermate | provata |
| `recipes.view` | lettura | owner, baker, viewer | 32 risposte | 48 risposte | provata |
| `sales.receipts` | lettura | owner, baker, viewer | 14 risposte | 18 risposte | provata |
| `sales.record` | scrittura | owner, baker | 12 proposte, 2 confermate | 18 proposte, 3 confermate | provata |
| `sales.summary` | lettura | owner, baker, viewer | 34 risposte | 48 risposte | provata |
| `sales.top_products` | lettura | owner, baker, viewer | 17 risposte | 24 risposte | provata |
| `summary.today` | lettura | owner, baker, viewer | 16 risposte | 20 risposte | provata |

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
