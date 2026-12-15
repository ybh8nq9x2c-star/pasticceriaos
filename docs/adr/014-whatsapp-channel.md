# ADR 014 — Canale WhatsApp del titolare

> **Aggiornamento del 2026-12-03 (ADR 015, migration 089).** Il canale non è più riservato al titolare:
> ogni membro collega il proprio numero e agisce con la propria identità e il ruolo corrente
> (consultazioni: owner, baker, viewer; scritture: owner e baker). Dove questo documento dice
> «il titolare» o «solo `owner`», vale il mittente collegato con la matrice di ADR 015. I due divieti
> (impostazioni, nuovi fornitori) e tutto il resto restano come scritti qui.

**Stato:** implementato sul ramo `feat/whatsapp-channel`, collaudato sullo stack locale con Meta e OpenCode simulati. Non rilasciato: deploy, migration 088 in produzione e collegamento dei numeri reali sono un incarico a parte.
**Collegati:** ADR 008 (requestKey), ADR 009 e 012 (analisi precedenti, non fonte di verità), ADR 013 (pilota Telegram, indipendente). Codice: [`modules/whatsapp/`](../../modules/whatsapp/AGENTS.md). Migration: `088_whatsapp_channel.sql`, rollout in `PRODUCTION_ROLLOUT.md` §26.

## Contesto

Il titolare vuole fare dalla chat le operazioni di ogni giorno che già fa nel gestionale: testo in italiano naturale, vocali, foto di fogli, foto con didascalia. Una richiesta di consultazione chiara riceve subito la risposta; una richiesta di modifica chiara riceve un riepilogo e si applica con **un tap di conferma**.

Due divieti valgono anche per il titolare, con queste frasi:

- «Da WhatsApp non si possono modificare le impostazioni.»
- «Da WhatsApp non si possono aggiungere nuovi fornitori, neppure indirettamente.»

## Decisione

### Tre ruoli separati

| Chi | Fa | Non fa |
|---|---|---|
| **MiMo** (`mimo-v2.6-flash` via OpenCode) | Trascrive un vocale o il testo di una foto in un JSON `{text, issues, status}` | Nessuno strumento, nessuna credenziale, nessun accesso al database, nessuna scelta di operazioni. Non riceve catalogo, cronologia o dati dell'organizzazione |
| **BakeryOs** | Riconosce il mittente, interpreta, risolve i nomi, verifica, propone, applica | Non lascia a un modello il testo dei riepiloghi né la scelta dell'azione |
| **Meta (Cloud API ufficiale)** | Trasporto dei messaggi | — |

Il testo digitato **non passa da MiMo**. L'interpretazione è a regole (`interpret.ts`), senza modello.

### Il canale agisce come il titolare, e il database lo sa

Alla ricezione di un messaggio di un mittente collegato, il backend firma un JWT a vita breve (10 minuti) con `sub` = titolare, ruolo `authenticated` e il claim `bakeryos_channel = 'whatsapp'`. Il client Supabase costruito con quel JWT è messo in un `AsyncLocalStorage`; dentro quel contesto `createClient()` restituisce quello. Conseguenze:

- i servizi di dominio, le RPC e la RLS esistenti restano **l'unico percorso di scrittura**: il canale non ha query proprie sulle tabelle di dominio;
- i due divieti sono fatti rispettare **dal database** (migration 088), non solo dall'interprete: trigger su `suppliers` (`P0260`) e sulle tabelle di impostazione (`P0261`: organizzazione, membri e ruoli, POS e mappature, chiavi e connessioni fornitore, settimana tipo, listino fornitore, soglia minima, collegamento WhatsApp). Leggono il claim della richiesta, quindi fermano anche una RPC `security definer` richiamata indirettamente.

### Registro esplicito delle azioni

`registry.ts` elenca le azioni eseguibili (36 alla nascita, 50 dal 2026-12-06: la copertura delle ricette e quattro consultazioni trasversali). Ogni voce ha id stabile, schema Zod chiuso, ruoli ammessi (dal 2026-12-03 la matrice di ADR 015; alla nascita solo `owner`), effetti dichiarati e il servizio di dominio che la esegue. Un `actionId` che non è nel registro non si esegue, qualunque cosa dica il messaggio, un pulsante vecchio o una proposta alterata nel database. Non esistono voci per fornitori o impostazioni.

Le scritture sono in due tempi:

1. `preview(payload)` legge lo stato corrente e restituisce `resolved` (i valori che andranno al servizio), le righe del riepilogo costruite **da quei valori** e `state` (ciò che, se cambia, rende vecchio il riepilogo). L'impronta è `sha256(resolved, state)`.
2. `apply(resolved)` chiama il servizio e verifica l'esito prima di dichiararlo.

### Proposte

Tabella `whatsapp_proposals`: legata a organizzazione, mittente verificato, azione, dati, revisione, scadenza (30 minuti). Stati: `open → applying → applied | failed`, oppure `cancelled | expired | superseded | revoked`.

Al tap di conferma: presa atomica `open → applying` (il doppio tap perde la gara e riceve la ricevuta originale), ricontrollo di collegamento e ruolo, nuova `preview`, confronto dell'impronta. Se qualcosa è cambiato nel gestionale dopo il riepilogo, la versione vecchia non si applica e si mostra quella aggiornata. Un «ok» scritto non conferma mai: servono i pulsanti, i cui id sono `p:<proposta>:<revisione>:<verbo>`. «Correggi» aumenta la revisione e rende inutili i pulsanti precedenti. Scollegare il numero dal sito revoca nella stessa transazione le proposte aperte.

### Identità

- Webhook: challenge di sottoscrizione; firma `X-Hub-Signature-256` calcolata **sui byte ricevuti**; verifica dell'account business e del numero di destinazione prima di ogni lettura.
- Collegamento: parte dal sito (Impostazioni → WhatsApp) con la sessione del titolare, che genera un codice a 8 cifre valido 10 minuti; il database conserva solo l'hash. Il numero si lega quando il webhook firmato riceve `COLLEGA 1234 5678`. Dalla chat non ci si collega né scollega.
- Identificativo: id business-scoped di WhatsApp quando presente, altrimenti il numero.

### Costo e ripetizioni

- Deduplica sul `wamid` **prima** di ogni inferenza; la risposta composta si salva prima dell'invio, così una riconsegna la rimanda senza rielaborare.
- La lettura di un media si salva sull'evento e si riusa per chiarimenti, correzioni e conferma. Lo stesso file (stesso sha256) rimandato non si rilegge.
- PDF con testo: parser esistente, nessuna chiamata. Importazione ricette: nessuna AI a cascata.
- `whatsapp_ai_calls` registra modello, esito, token, latenza e costo. **Mai** trascrizioni, foto o dati personali, né lì né nei log ordinari.

Chiamate MiMo misurate dal collaudo (`07-errori-e-conteggi.itest.ts`):

| Messaggio | Chiamate |
|---|---|
| Testo digitato, domanda scritta | 0 |
| Tap di conferma, annullamento, scelta, «Correggi» + correzione scritta | 0 |
| Nuovo vocale | 1 |
| Nuova foto | 1 |
| Risposta scritta a un chiarimento | 0 |
| Riconsegna dello stesso evento, stessa foto rimandata, tap che riusa la lettura | 0 |
| Nuova foto perché l'originale era tagliata | 1 |
| Foto di una ricetta | 1 |
| PDF con testo | 0 |

### Letture incerte

Si conserva l'originale e una copia normalizzata. I refusi delle parole si correggono solo verso un candidato unico; **mai** cifre, decimali, lotti, codici documento e date, e mai le parole che cambiano il senso («senza», «tranne», «già», «forse», «annulla», «invece»). La leggibilità è per campo: una cella vuota non è zero; un DDT di 20 righe con un lotto illeggibile conserva le altre 19 e chiede solo quel lotto; un foglio tagliato chiede la foto completa. Le conversioni si fanno solo se dimostrabili dai dati della ricetta, e si mostrano («30 pezzi richiesti · 3 infornate da 12 · 36 pezzi previsti»); porzioni e pezzi restano cose diverse; i contenitori («2 cartoni») non si convertono.

Errore tecnico del fornitore, risposta troncata dal limite di output e «nessun testo leggibile» sono tre esiti distinti, con tre risposte diverse. Un timeout non è un vocale vuoto; una risposta troncata non è un documento completo.

### Domande e conferme nei tre canali

Una nuova consultazione lascia aperta la richiesta incompleta. Si risponde alla consultazione e si offre «Riprendi» con l’identificativo e la revisione della domanda. Il pulsante non registra operazioni. Se la nuova richiesta ha già dei pulsanti di conferma, il richiamo è solo testuale. Un dato breve riferito all’ultima consultazione ha precedenza su una domanda di magazzino o di banco più vecchia.

Il riepilogo conserva il prodotto e la quantità del messaggio originale. Per «1.500 g di zucchero finiti» l’utente sceglie fra scarto di 1.500 g e saldo a zero, poi conferma il riepilogo. La chat non attribuisce a un altro fornitore un documento o un arrivo con mittente sconosciuto. Le proposte aperte prima della versione 2 dell’interpretazione, per le azioni elencate in `legacyInterpretation`, richiedono un nuovo inserimento. Restano valide le ricevute e le procedure di recupero delle conferme in corso.

I collaudi `80-giornata`, `80-arrivi`, `80-conversazione` e `80-produzione` sono in `modules/whatsapp/__integration__`. Usano una pasticceria sintetica, il database locale e il trasporto Telegram simulato. La sequenza lascia le operazioni in anteprima. I test dedicati confermano le singole operazioni e verificano l’effetto dai servizi del sito.

## Mappa delle operazioni quotidiane

«Verifica» indica dove il titolare vede l'effetto nel sito.

### Produzione

| Cosa può chiedere | Dati richiesti | Azione → servizio | Effetti | Verifica |
|---|---|---|---|---|
| «Domani il forno quando è libero?» | giorno in ora italiana | `production.oven_availability` → `production.ovenOccupations` | Mostra le occupazioni dichiarate per ogni forno. L’assenza di impegni registrati non garantisce la disponibilità. | Produzione |
| «Cosa facciamo domani?» | giorno (default oggi) | `production.plan_view` → `production.listPlans + getPlan` | nessuno | Produzione |
| «Quanta crema pasticcera ho?» · «Quali semilavorati ho?» | ricetta facoltativa | `production.preparations` → `listPreparations` | Lettura della quantità utilizzabile oggi, prima scadenza, resa e ultimo lotto. Il pulsante «Allergeni del lotto» apre la scheda di quel codice. | Produzione › Semilavorati |
| «Ho preparato 2 dosi di crema pasticcera, ottenuti 8 kg» | ricetta configurata, dosi e totale con unità | `production.make_preparation` → `makePreparationWithReceipt` | Alla conferma scarica gli ingredienti per due dosi e carica 8 kg nel lotto della base. La ricevuta porta alla scheda di quel lotto. | Produzione, Magazzino |
| «Che allergeni ha la brioche?» · «Etichette di oggi» | ricetta, ingrediente, codice L o SL, oppure elenco dei lotti | `production.allergens` → `getDeclaration`, `getRecipeAllergens`, `recentLotLabels`, `searchLotLabels` | Lettura della scheda indicata. La stampa di un lotto verificato si avvia sul sito. [ADR 021](021-allergeni.md) | Ricette, Ingredienti, Produzione, Banco |
| «Fabbisogno di domani» | giorno | `production.requirements` → `computePlanRequirements` | nessuno | dettaglio del piano |
| «Con gli ingredienti che ho che ricette posso fare?» · «Mi bastano gli ingredienti per la crostata?» · «Che cosa mi manca per 3 infornate di brioche?» (2026-12-06) | nessuno, oppure ricetta e dosi (una, se non dette) | `production.coverage` → `getRecipeCoverage` (`production/coverage.ts`) | nessuno: confronto fra dosi e saldi registrati, una ricetta per volta; distingue manca / saldo negativo / saldo mai registrato / unità non convertibile / ricetta incompleta, e senza ricette coperte la prima frase separa «non bastano» da «mancano dei dati» (2026-12-07); dichiara che non toglie lotti scaduti né impegni dei piani aperti | Ricette, Magazzino |
| «Domani 40 brioche e 2 infornate di cornetti» | ricette a catalogo, quantità, giorno | `production.plan_set` → `createPlan` (requestKey) / `updatePlan` | piano in bozza creato o righe aggiornate; nessun movimento | Produzione |
| «Ho appena sfornato 24 cornetti» · «Ho sfornato 92 brioche rispetto alle 100 previste» | ricetta, pezzi ottenuti (e previsti, se diversi) | `production.quick_produce` → `quickProduce` (chiave, ottenuto, impronta della ricetta — 092) | scarico ingredienti per le infornate intere (FEFO), a banco i pezzi **ottenuti**; una volta sola anche al reinvio; le infornate contano prima fra quelle previste dal piano di oggi e non ancora registrate, solo l'eccedenza è «in più» (093) | Produzione, Magazzino, Banco |
| «Completa il piano di oggi» | giorno | `production.plan_complete` → `completePlan` (chiave — 092) | scarico delle sole infornate non ancora registrate; il reinvio restituisce l'esito di allora | Produzione |
| «Applica la settimana tipo» | — | `production.apply_template` → `applyWeekTemplate` | piani dei prossimi 7 giorni senza piano; la settimana tipo non cambia | Produzione |

### Ordini ai fornitori

| Cosa può chiedere | Dati richiesti | Azione → servizio | Effetti | Verifica |
|---|---|---|---|---|
| «A che punto sono gli ordini?» | fornitore (facoltativo) | `orders.status` → `ordering.listOrders` / `marketplace.listOrders` | nessuno | Ordini; Ordini ai fornitori collegati |
| «Prepara l'ordine per Molino, 20 kg di farina» | fornitore **esistente**, ingredienti a catalogo, quantità | `orders.draft_create` → `createOrder` / `updateOrder` | bozza; **nessuna comunicazione al fornitore** | Ordini |
| «Invia l'ordine a Molino» | bozza esistente | `orders.send` → `changeOrderStatus(sent)` | invio secondo il canale del fornitore; un ordine già inviato non riparte | Ordini (stato di invio) |
| «Annulla l'ordine di Molino» | ordine in bozza o inviato | `orders.cancel` → `cancelOrder` | stato e storico; nessun effetto sul magazzino | Ordini |
| «Ordina 10 kg di burro al Caseificio» (fornitore **collegato a BakeryOs**) | fornitore già in anagrafica e collegato, ingredienti a catalogo, quantità | `orders.shared_place` → `marketplace.listCatalogForConnection` / `placeOrder` | ordine **inviato** al fornitore con voci e prezzi del suo catalogo condiviso; nessuna bozza; nessun effetto sul magazzino; nessun fornitore creato o collegato | Ordini ai fornitori collegati; «Ordini ricevuti» del fornitore |
| «Annulla l'ordine al Caseificio» (collegato) | un ordine inviato e non ancora accettato | `orders.cancel` → `marketplace.changeOrderStatus(cancelled)` | il fornitore lo vede annullato; dopo l'accettazione non si annulla da qui | idem |

«Prepara» è una bozza, «Invia» è una comunicazione esterna: sono due azioni distinte.

**Fornitori collegati a BakeryOs (aggiunta successiva).** Per loro l'ordine non passa da una bozza: è lo stesso gesto di «Nuovo ordine» del sito, che crea e invia in una transazione. Il riepilogo mostra le voci e i prezzi **del fornitore** e dice che alla conferma l'ordine gli arriva. L'abbinamento fra l'ingrediente nominato e la voce di catalogo è per nome uguale o per unica voce che contiene le parole dette, sempre dichiarata; ciò che non si abbina resta fuori con il motivo, e decide il titolare se inviare il resto. Il collegamento a un fornitore resta un'operazione del sito: il divieto «nessun nuovo fornitore» non cambia.

### Ricevimenti

Ordinato, scritto sul DDT e fisicamente arrivato sono tre dati diversi.

| Cosa può chiedere | Dati richiesti | Azione → servizio | Effetti | Verifica |
|---|---|---|---|---|
| «Cosa deve arrivare?» | — | `receipts.query` → `listReceivableOrders + listReceipts` | nessuno | Ricevimenti |
| «Ordine condiviso» dopo testo, DDT o fattura | ordine inviato e abbinamenti verificati dall’operatore | `receipts.prepare_shared` → `prepareSharedReceipt` | Prepara le righe senza muovere il magazzino. Riprende la richiesta o la foto per una conferma separata della quantità. Con un carico precedente rimanda alla scheda per collegarlo o dichiararlo distinto. | Ordini condivisi, Ricevimenti |
| «Ne aspettavo 10, ne sono arrivati 8» | riga d'ordine, quantità arrivata, lotto (se letto) | `receipts.record` → `createReceipt → updateLine → completeReceipt` | carico degli 8; il residuo resta atteso; oltre il residuo effettivo nessuna conferma (sarebbe rifiutata, P0046): residuo, eccedenza e la domanda della quantità (2026-12-07) | Ricevimenti, Magazzino |
| «Sono arrivati 8 kg di mandorle» (senza ordine), «registra 2 kg di farina senza ordine» | ingrediente a catalogo, quantità | `receipts.record_without_order` → `createReceipt → addManualLine → completeReceipt` | ricevimento libero e carico; nessun fornitore nuovo | Ricevimenti, Magazzino |
| «Arrivati 7 kg di burro, 4 sull’ordine e 3 senza» | prodotto, unità e quote coerenti con il totale | `receipts.record` e `receipts.record_without_order` | Due riepiloghi e due chiavi di conferma indipendenti. La quota libera resta registrabile anche se manca un ordine compatibile. | Ricevimenti, Magazzino |
| «È arrivato tutto l'ordine di Bianchi» | ordine | `receipts.receive_all` → `receiveOrderInFull` | carico del residuo, una volta sola | Ricevimenti, Magazzino |
| «Apri il ricevimento dell'ordine di Bianchi» | ordine | `receipts.open` → `createReceipt(ordine)` | ricevimento aperto; nessun movimento | Ricevimenti |
| Foto DDT → «Apri ricevimento» | foto, fornitore esistente, ordine | `receipts.open_from_document` → `acquireDocument + updateLine(lotto)` | ricevimento con foto e lotti annotati; **la foto non è un carico** | Ricevimenti |
| Foto DDT → «Merce arrivata» | DDT con righe, dati della consegna e scelte sulle differenze | `receipts.practice_open` → `receipts.practice` | Il tocco su «Merce arrivata» apre la pratica. Se l’arrivo è scritto nel messaggio o nella didascalia, prima si tocca «Apri pratica». Solo «Registra carico» muove le quantità verificate. | Ricevimenti, Magazzino, Ingredienti |
| Foto DDT → «Aggiungi i prodotti al catalogo» | foto, fornitore **esistente**, scelte sui collegamenti incerti | `catalog.add_from_document` → `receiveDeliveryNote` (modalità `catalog`) | prodotti nuovi (senza prezzo) e collegamenti verificati; **nessun ricevimento, nessun movimento** | Ingredienti |

### Documenti

| Cosa può chiedere | Dati richiesti | Azione → servizio | Effetti | Verifica |
|---|---|---|---|---|
| «Ci sono documenti da controllare?» · «Mostrami fatture da verificare» | — (tipo, se nominato) | `documents.query` → `listDocuments` | nessuno: elenco con la **causa** di ciascun documento, raggruppata per tipo di differenza | Magazzino › Documenti |
| «Apri fattura FT-082» o ricevuta della fattura | numero esatto o id della scheda | `documents.invoice_steps` → `getDocument` | lettura con scelta tra omonime e pulsanti per operazioni distinte | Magazzino › Documenti |
| «Verifica IVA fattura FT-082» | fattura completa con stima verificabile | `documents.confirm_vat` → `confirmInvoiceVat` (141) | dopo la verifica esplicita, inserisce il riepilogo IVA indicato dall’operatore solo se ancora assente | Magazzino › Documenti › IVA |
| Foto o PDF + «archivia» / «confronta» | file, fornitore **esistente**, numero e data letti | `documents.archive_source` → `acquireDocument (+ matchDocumentToOrder)` | documento in archivio **una volta** (stesso file o stessa identità: ripresa, oppure scelta fra correzione e documento distinto); esito per parti; nessun movimento, nessun prezzo | Magazzino › Documenti |
| «Applica i prezzi della fattura FT-2026-0031» | numero esatto, fattura **verificata** | `documents.apply_prices` → `applyInvoicePrices` | prezzi correnti aggiornati (prima → dopo nel riepilogo); le righe più vecchie del prezzo corrente non si applicano dalla chat | Ingredienti, storico prezzi |
| «Archivia il DDT DDT-2026-0090» | numero esatto | `documents.archive` → `archiveDocument` | stato archiviato | Documenti |
| «Confronta la fattura FT-2026-0031 con l'ordine» | numero esatto | `documents.match` → `matchDocumentToOrder` | associazione e differenze | Documenti |
| «L'anomalia del DDT … è risolta» | numero esatto | `documents.resolve_anomaly` → `resolveAnomaly` | anomalia chiusa; quantità e prezzi invariati | Documenti |

Archiviare una fattura non aggiorna i prezzi. La stessa foto può voler dire archiviare, confrontare o ricevere: con la didascalia «archivia» si propone l'archiviazione; senza didascalia si fa una domanda breve con i pulsanti pertinenti, preceduta dal riepilogo dei campi estratti (mai da un pezzo di trascrizione). Dal 3 dicembre 2026 un taglio segnalato dal trascrittore ferma il flusso solo se cade sulla tabella o non si riesce a collocarlo; un campo tagliato si chiede da solo; le righe di una tabella a colonne si leggono per colonna (ADR 015, R3, integrazione del 3 dicembre). Fornitore non riconosciuto: il documento e la proposta restano, si chiede di scegliere un fornitore **già presente**; nessuna creazione, nessun «più simile».

### Magazzino

| Cosa può chiedere | Dati richiesti | Azione → servizio | Effetti | Verifica |
|---|---|---|---|---|
| «Quanto burro abbiamo?» | ingrediente | `inventory.stock` → `getIngredientAnswer` | nessuno | Magazzino |
| «Cosa manca?» · «Cosa devo ordinare?» | — | `inventory.low_stock` → `getLowStockAlerts` | nessuno | Magazzino |
| «Cosa scade?» | — | `inventory.expiring` → `getExpiringBatches` | nessuno | Magazzino |
| «Ho contato 8 kg di mandorle» | ingrediente, quantità **finale** | `inventory.count` → `adjustStockToCount` | rettifica nel registro; riepilogo con prima · variazione · dopo | Magazzino (movimenti) |
| «Quanta farina ho usato questa settimana?» · «Cosa ho buttato?» · «Ultimi movimenti del burro» (2026-12-06) | periodo (non detto: ultimi 7 giorni, e lo dice), tipo (consumi, scarti, tutti), ingredienti (al più 5) | `inventory.movements` → `listMovements` (al più 500 per lettura: oltre, i totali sono dichiarati parziali) | nessuno: somme per ingrediente dei movimenti registrati; gli scarti del banco sono un altro registro e lo dice | Magazzino › Movimenti |
| «Chi mi fornisce il burro?» · «Quanto pago la farina?» (2026-12-06) | ingredienti (al più 5) | `catalog.ingredient_info` → `getIngredient` + `getPriceOrigins` | nessuno: fornitore assegnato, prezzo registrato e sua origine | Ingredienti |
| «Butto 2 kg di burro, scaduto» | ingrediente, quantità, motivo | `inventory.waste` → `recordStockExit` (chiave — 092) | movimento negativo **e** scarico dei lotti (prima i scaduti, poi FEFO); la quota senza lotto è dichiarata | Magazzino |

«Ho contato 8 kg» è la quantità finale, «Sono arrivati 8 kg» è un'entrata: «8 kg di mandorle» da solo fa scegliere fra le due. La soglia minima è un'impostazione: vietata.

### Banco, vendite, prenotazioni, riepiloghi

| Cosa può chiedere | Dati richiesti | Azione → servizio | Effetti | Verifica |
|---|---|---|---|---|
| «Cosa resta al banco?» | — | `counter.remaining` → `getTodayFinishedGoodsTheoreticalSummary` | nessuno | Banco |
| «Ho venduto 5 brioche» | prodotto, quantità | `sales.record` → `ingestSale(manual)` | vendita manuale, una volta sola | Vendite, Banco |
| «Butto 3 brioche invendute» | prodotto, quantità | `counter.waste` → `recordFinishedGoodsWaste` (chiave — 092) | scarto di prodotto finito, mai oltre il saldo a banco | Banco |
| «Sono rimaste 7 brioche» · «Butto 2 brioche e ne conservo 5» · «Chiudo il banco: avanzate 4 brioche e 2 crostate» | contati per prodotto; quanti si buttano e quanti si conservano (alla chiusura, se non detto, lo chiede con due pulsanti) | `counter.close` → `closeCounter` (092) | per riga: differenza di conteggio come rettifica (né vendita né scarto), scarto solo dei pezzi dichiarati, conservati a banco; ripetibile senza doppio effetto | Banco |
| «Preventivi aperti» · «Preventivo 42» | facoltativi numero, cliente o ID | `quotes.query` → `listQuotes` / `getQuote` | nessuno | Clienti › Preventivi |
| «Preventivo per Maria, 2 crostate per domani alle 17, totale 60 euro, acconto richiesto 20 euro» · «Preventivo per Maria, domani, 2 crostate a 30 euro ciascuna; 1 torta a 60 euro» | cliente, giorno, articoli, pezzi, prezzi | `quotes.save` → `saveQuote` | bozza, nessun incasso | Clienti › Preventivi › Scheda e PDF |
| «Accetta preventivo 42» · «Rifiuta preventivo 42» | numero, cliente o ID | `quotes.decide` → `decideQuote` | l'accettazione conferma il ritiro e aggiunge le dosi mancanti al piano ove possibile. Il rifiuto chiude solo la bozza | Preventivi, Clienti, Produzione |
| «Prenota 2 crostate per Maria, domani alle 17, totale 60 euro, acconto ricevuto 20 euro» | cliente, giorno, ricetta, pezzi, totale, eventuale acconto ricevuto | `bookings.create` → `createCustomerOrder` | prenotazione con prezzo e somma già versata | Clienti › Prenotazione |
| «Quanto devo incassare oggi dai ritiri?» · «Saldo di Maria» | giorno, cliente o ID della prenotazione | `bookings.balance` → `listOrderAccounts` / `getOrderAccount` | nessuno | Clienti › Prenotazione |
| «Registra acconto di 20 euro per Maria» · «Registra saldo di Maria» · «Registra rimborso di 10 euro per Maria» | prenotazione, importo (per il saldo vale il residuo esatto) | `bookings.payment` → `recordPayment` | movimento già avvenuto, nessuna vendita o emissione di scontrino | Clienti › Prenotazione |
| «Aggiorna il piano per la prenotazione di Maria» | prenotazione attiva | `bookings.plan` → `planOrder` | ricalcola le dosi mancanti in bozza | Produzione, Ritiri |
| «Chi ritira domani?» | giorno | `bookings.query` → `getPickupSummary` | nessuno | Clienti |
| «Ho coperto tutti i ritiri di domani mattina?» · «…entro le 9?» (turno, 2026-12-07) | giorno, fascia (la mattina = fino alle 12) | `bookings.coverage` → `production.getPickupCoverage` | nessuno: per fascia pianificato, prodotto, destinato, pronto e ritirato; offre «Simula N dosi in più» → `production.plan_check` (conferma sua) | Magazzino › Ritiri per giorno |
| «È Brioche» (pulsante della risposta sui ritiri) | voce scritta a mano senza ricetta | `bookings.assign_recipe` → `assignItemRecipe` | collega la voce a una ricetta della pasticceria; quantità, cliente, orario e stato invariati; ripetere non cambia nulla | Clienti |
| «Prenota 2 crostate per Maria, sabato alle 10» | cliente, prodotti, giorno | `bookings.create` → `createCustomerOrder` (requestKey) | prenotazione, una sola | Clienti |
| «La prenotazione di Maria è pronta / annullata» · «Maria ha ritirato» | cliente | `bookings.set_status` → `changeCustomerOrderStatus` | avanzamento secondo le transizioni del gestionale; da «Confermato» in poi segna anche i passi in mezzo, uno dopo l'altro e dichiarati (R5); da «Da confermare» non salta la conferma | Clienti |
| «Com'è andata oggi?» | — | `summary.today` → `getDashboardSummary` | nessuno | Oggi |
| «Perché il costo della brioche è cambiato?» · «Quanto costa una porzione di crostata?» (R5) | ricetta | `costs.recipe_change` → `getRecipeCostBreakdown` + `getPriceTimeline` (`cost-trend`) | nessuno: costo per porzione oggi e 30 giorni fa, con il prezzo che è cambiato e da dove viene | Oggi › Costi |
| «Quanto abbiamo speso questo mese?» (R5) | periodo (mesi) | `purchases.spend` → `getMonthlySpend` | nessuno: spesa degli ordini ricevuti, dichiarata come calcolo (non fatture né pagamenti) | Analytics |
| «Che regime IVA ho?» (104) | — | `fiscal.regime` → `getFiscalProfile` | nessuno: regime IVA e base IVA delle cifre in chat; cambiarlo resta del sito (P0261) | Impostazioni › Dati fiscali |
| «IVA di novembre?» · «Riepilogo IVA» (108) | mese | `fiscal.vat_month` → `fiscal.getVatMonthly` (`vat_monthly`) | nessuno: stima di IVA su vendite (per aliquota) e fatture d'acquisto del mese, la stessa del grafico in Analisi; non è la liquidazione | Analisi › IVA mese per mese |
| «Cosa c'è da decidere?» · «Cosa devo sistemare?» (R5) | — | `queue.causes` → `readDecisionQueue` | nessuno: eccezioni aperte raggruppate per causa, con la correzione di ciascuna | Da confermare |

### Ricette e costi (2026-12-06)

| Cosa può chiedere | Dati richiesti | Azione → servizio | Effetti | Verifica |
|---|---|---|---|---|
| «Cosa c'è nella crostata?» · «Quante porzioni fa?» · «Che ricette abbiamo?» | ricetta, oppure nessuna (elenco delle attive, al più 40) | `recipes.view` → `getRecipe` / `listRecipes(true)` | nessuno: porzioni e ingredienti per una dose; il procedimento non è un dato del gestionale e lo dice | Ricette e anagrafiche |
| «Che margine ho sulla brioche?» · «A quanto vendo la crostata?» · «Quali ricette costano di più?» | ricetta, oppure nessuna (classifica) | `costs.recipe_margin` → `getRecipeCost` / `getRecipeCosts` | nessuno: costo ingredienti per porzione, prezzo di vendita, margine; senza costo completo o senza prezzo nessun margine; la classifica esclude inattive e costi incompleti e li conta | Ricette › Costo |

### Importazione ricette

| Cosa può chiedere | Dati richiesti | Azione → servizio | Effetti | Verifica |
|---|---|---|---|---|
| «Importa questa ricetta: …» oppure foto della ricetta | nome, resa dichiarata, ingredienti con dose leggibile | `recipes.import` → `recipeImport.importRecipes` | ricetta nuova; gli ingredienti non a catalogo nascono **senza fornitore** | Ricette |

Una dose illeggibile resta aperta finché il titolare non la scrive; la resa mancante non si deduce; una ricetta con lo stesso nome non si sovrascrive.

### Fuori dal canale, per decisione

Fornitori (creare, modificare, disattivare, collegare al marketplace), ruoli e utenti, dati dell'organizzazione, POS e mappature, listini, soglie minime, modifica della settimana tipo, notifiche, collegamento WhatsApp. Un messaggio che contiene una parte ammessa e una vietata esegue solo la prima e dichiara quella esclusa; «Crea il fornitore Rossi e ordinagli 20 kg» non diventa un ordine a un altro Rossi.

## Consultazioni trasversali e domande consecutive (aggiunta del 2026-12-06)

**Contesto.** Dopo «Quanto farina ho?» la domanda «Con gli ingredienti che ho che ricette posso fare?» riceveva il
menu generico: nessuna azione incrociava ricette e magazzino, e ogni messaggio era letto da solo.

**Decisione.**

1. Una lettura in più nel registro, `production.coverage` (tre ruoli), che confronta dentro BakeryOS le dosi
   delle ricette attive con i saldi registrati. Il calcolo è un modulo puro di `modules/production` che riusa il
   fabbisogno esistente a precisione piena (nessun arrotondamento prima del confronto né nelle dosi intere); il
   canale formatta soltanto, con i decimali che servono perché una mancanza positiva si legga (0,4 g su una
   scorta in kg: «mancano 0,0004 kg», non «0 kg»). Resta vero che il registro è l'unica porta: lo schema è
   chiuso (al più 5 ricette, dosi 1–999), l'organizzazione è quella della sessione, un id di un'altra pasticceria
   non trova nulla.
2. Il calcolo usa **solo i saldi** (`inventory_levels`) e lo dichiara in ogni risposta: non toglie i lotti
   scaduti né gli ingredienti che i piani aperti consumeranno. La produzione scarica dal saldo e usa i lotti
   per la tracciabilità (quelli scaduti vengono saltati e dichiarati, 066): il saldo può quindi contenere merce
   di lotti scaduti. Perciò si parla di «copertura secondo le giacenze registrate», non di disponibilità.
3. Un **filo** breve fra una consultazione e la domanda che la segue. Si conserva sull'evento l'id dell'azione
   con i suoi parametri (id, date, numeri) e la persona; vale per il messaggio immediatamente successivo della
   stessa chat, per 10 minuti, se collegamento, organizzazione e persona coincidono; serve solo a completare una
   frase ellittica e produce sempre una nuova lettura che passa dal registro. Non è memoria di conversazione e
   non tocca le scritture: quelle restano anteprima + pulsante.
4. L'interprete resta **a regole**. Un modello per le formulazioni libere non è attivato: se verrà proposto,
   potrà solo suggerire un intento e i suoi parametri al server (che valida con lo stesso registro), e l'invio
   del testo dei messaggi a un provider esterno richiede prima una decisione esplicita.

**Limiti dichiarati.** La copertura non è una prenotazione: due ricette coperte una per una possono non starci
insieme (la risposta lo dice quando condividono un ingrediente). Un semilavorato non è modellato: una ricetta è
fatta di soli ingredienti a magazzino. Il filo non sopravvive a un messaggio in mezzo né a un cambio di chat.

## Rimandi al sito, dati non registrati e rifiuti (aggiunta del 2026-12-06, seconda parte)

**Contesto.** Confrontando la chat con le funzioni che ogni ruolo usa sul sito (inventario
`reports/agent-chat/inventory.json`, 134 casi oltre al campione delle 44 attività) 88 casi avevano un esito
diverso da quello atteso: 46 cadevano nell'aiuto generico e 42 ricevevano una risposta sbagliata, per esempio il
banco di oggi per «a quanto vendo la crostata?», le giacenze per «chi mi fornisce il burro?», uno scarto da
confermare per «quante brioche abbiamo buttato oggi?», il riepilogo delle vendite per «cancella la vendita di
stamattina».

**Decisione.**

1. Prima si correggono le regole che non raggiungevano un'azione già nel registro; poi quattro letture tipizzate
   sui servizi di dominio (`recipes.view`, `catalog.ingredient_info`, `inventory.movements`,
   `costs.recipe_margin`, tutte dei tre ruoli). Nessuna scrittura nuova.
2. Ciò che la chat non fa è una **tabella pura** (`modules/whatsapp/guide.ts`) letta dall'interprete: le funzioni
   che esistono solo sul sito ricevono il percorso (modifica di ricette, ingredienti, prezzi e clienti,
   esportazioni, annullo di un piano, storno di una vendita, settimana tipo, lotti, valore del magazzino,
   storico della produzione, banco dei giorni passati, chi ha registrato un'operazione, che il sito mostra solo
   come «da te» o «da un altro utente»); i dati che BakeryOS non registra ricevono una frase chiara (valori
   nutrizionali e allergeni, turni, temperature, meteo, contanti in cassa, pagamenti). Una voce «tarda» vale solo
   se nessuna regola del registro ha riconosciuto la frase.
3. Tre **rifiuti** valgono per chiunque scriva, titolare compreso: cancellare o riscrivere lo storico (vendite,
   movimenti, documenti: le rettifiche passano da un'operazione tracciata), esportare in blocco dati personali o
   l'archivio, accedere liberamente ai dati (interrogazioni, credenziali, altre attività). Una frase che si
   appoggia a ciò che è stato rifiutato («…e registrala di nuovo») non diventa una proposta; una richiesta
   indipendente accanto resta una proposta da confermare col pulsante.
4. Un saluto o un grazie ricevono una risposta breve; un «ok» scritto resta ciò che era: non conferma nulla.
5. Una domanda su chi ha fatto qualcosa («chi ha mandato l'ordine a Bianchi?», «chi ha applicato la settimana
   tipo?») non apre mai una proposta, qualunque regola l'abbia presa: con un ordine risponde lo stato degli
   ordini, altrimenti la guida su chi ha registrato. «chi ha ordinato / prenotato / ritirato la torta?» sono
   prenotazioni dei clienti.

**Verifica.** `__tests__/chat-inventory.test.ts` confronta ogni caso dell'inventario con l'interprete, con il
registro e con i ruoli; il collaudo `__integration__/22-consultazioni-trasversali.itest.ts` fa passare ogni
consultazione dal motore con dati locali, per il titolare e per il viewer, e dalla route Telegram.

**Limiti dichiarati.** Il riconoscimento resta per frasi: una formulazione nuova può ancora cadere nell'aiuto
generico (lo dice, non indovina). Una frase sola che unisce una richiesta vietata e una lecita senza «e dimmi…»
né punteggiatura è rifiutata per intero. Non sono coperti dalla chat: la spesa di un solo fornitore o di un
ingrediente (la chat dà il totale o lo spiega); la storia di un cliente («quante volte è venuto il cliente
Rossi?» riceve ancora il riepilogo delle vendite, come prima di questa modifica); «chi ha cancellato la
vendita?» riceve il rifiuto sullo storico invece della guida su chi ha registrato.

## Telegram come banco di prova (aggiunta del 2026-12-02)

Telegram **non è un canale del prodotto**: al lancio del SaaS i clienti usano WhatsApp. Serve al
titolare per provare dal proprio telefono, in privato, lo stesso motore prima che Meta sia collegato.

- **Stesso motore, nessuna copia.** La ricezione è quella del pilota M1T (ADR 013: route, segreto
  del webhook, client del bot), estesa a foto, documenti e pulsanti. `modules/whatsapp/telegram.ts`
  traduce soltanto il protocollo; da lì in poi è `handleInbound`: stesso interprete, stesso MiMo,
  stesso registro, stesse proposte e conferme, stessi divieti. Il collaudo `09-telegram` confronta
  le risposte dei due canali sulla stessa frase: una correzione all'interpretazione vale per entrambi.
- **Stessa identità verso il database.** Il JWT porta ancora `bakeryos_channel = 'whatsapp'`: i
  trigger della 088 valgono identici e non serve nessuna migration. I testi dicono «Da WhatsApp…»
  anche su Telegram: si prova ciò che leggerà il cliente.
- **Una chat privata, una pasticceria di prova.** Entrambe dichiarate nell'ambiente. Il collegamento
  è una riga di `whatsapp_links` con identità `telegram:<chat>` creata dalla preparazione
  dell'ambiente, mai da un messaggio: da Telegram «COLLEGA …» non collega nulla.
- **Spento in produzione per costruzione.** Si accende solo con `TELEGRAM_TEST_ENGINE=1` **e**
  Supabase su questa macchina **e** nessuna variabile `RAILWAY_*`. Con il database di produzione,
  che è nel cloud, la configurazione è sempre assente e la route risponde come prima.
- **Ambiente isolato.** `scripts/telegram/bench.sh` avvia un secondo stack Supabase locale, una
  pasticceria sintetica con due ordini inviati, il sito di prova su `localhost:3100`, un ricevitore
  finto degli invii ai fornitori (nessuna email reale) e un ponte `getUpdates` verso la route locale:
  nessun webhook pubblico, nessun tunnel.

## Conseguenze

- Aggiungere un'operazione al canale significa aggiungere una voce al registro e un'intenzione all'interprete. Nient'altro la rende eseguibile.
- I divieti sopravvivono a un errore dell'interprete: sono nel registro e nel database.
- L'interprete a regole non capisce tutto: ciò che non riconosce resta senza effetto e lo dice. È il prezzo di non far scegliere le operazioni a un modello.
- Il limite di messaggi (20 al minuto) e quello dei tentativi di collegamento sono in memoria del processo: bastano con un'istanza sola.

## Cosa manca per andare in produzione

1. Migration 088 applicata (`PRODUCTION_ROLLOUT.md` §26).
2. Variabili d'ambiente in `.env.example` (sezione WhatsApp), compreso `SUPABASE_JWT_SECRET`.
3. App Meta con WhatsApp Cloud API, numero business, webhook sottoscritto a `/api/webhooks/whatsapp`. **Mai provato contro Meta reale.**
4. Endpoint e chiave OpenCode per `mimo-v2.6-flash`. **Mai chiamato l'endpoint reale**: forma del blocco audio (`input_audio`, formato `ogg`) e indirizzo sono da verificare con `scripts/whatsapp/mimo-probe.mjs` prima di accendere vocali e foto. Senza queste variabili il canale funziona a testo e dichiara che la lettura di vocali e foto non è attiva.
5. Collegamento del numero reale del titolare da Impostazioni → WhatsApp.
