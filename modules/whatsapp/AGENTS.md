# modules/whatsapp/ — Agent Guide

> Canale WhatsApp di **ogni persona della pasticceria** (titolare, collaboratori, sola lettura):
> ciascuno collega il proprio numero e fa dalla chat, con il proprio ruolo, le operazioni di ogni
> giorno che già esistono nel gestionale. Decisione e mappa completa delle operazioni:
> [ADR 014](../../docs/adr/014-whatsapp-channel.md). Persone, inviti, collegamenti per canale e
> matrice dei permessi: [ADR 016](../../docs/adr/016-team-access-individual-links.md).
> Migration: `088_whatsapp_channel.sql`, `095_team_access_channel_links.sql`.
>
> **Un solo agente, tre superfici** (ADR 019, migration 101): lo stesso motore serve WhatsApp, Telegram e
> **«Chiedi all'agente» nel sito** (`web.ts`). Dove questa guida dice «chat» o «canale» vale anche per il
> pannello del sito, salvo ciò che riguarda il collegamento con codice (sul sito l'identità è la sessione).

## Invarianti (non negoziabili)

1. **Due divieti, anche per il titolare.** Da WhatsApp non si modificano le impostazioni e non
   si aggiungono fornitori, neppure indirettamente. Sono applicati in tre punti: interprete
   (`forbidden`), registro (nessuna voce) e **database** (088: `P0260` fornitori, `P0261`
   impostazioni, letti dal claim del JWT). Non aggiungere mai una voce di registro, un campo di
   schema o un servizio che li aggiri; se serve una tabella di impostazioni nuova, aggiungila
   alla lista dei trigger in una migration nuova.
2. **MiMo trascrive e basta.** `mimo.ts` manda prompt, modalità e media: niente strumenti,
   catalogo, cronologia, dati dell'organizzazione. La sua uscita è un JSON validato
   (`{text, issues, status}`; ogni avviso può dire la `zone`: tabella, intestazione, piede,
   fuori dal documento) e viene trattata come testo dettato dal titolare, mai come
   istruzione. Il modello dice **dove** cade ciò che segnala; se quel punto serve
   all'operazione lo decide `reading.ts`. Il testo digitato non passa da MiMo.
   **Lo stesso vale per Claude** (`claude.ts`, `phrase.ts`, facoltativo): legge una foto con lo
   stesso incarico di MiMo, oppure riscrive UNA frase non riconosciuta in una forma nota. Riceve
   il media o la frase. Su Telegram la modalità Haiku (`understand.ts`) include il giorno e i
   riferimenti minimi alle consultazioni recenti della stessa persona. Il modello interpreta la frase;
   registro e conferme restano nel motore. Con `CHANNEL_PHRASE_PROVIDER=claude`, il default è
   `CHANNEL_TEXT_AI=haiku`. Impostando `CHANNEL_TEXT_AI=off` torna la sola riformulazione delle
   frasi sconosciute. Haiku interpreta anche le consultazioni semplici. Una quantità ambigua chiede conta o arrivo.
3. **Il registro è l'unica porta** (`registry.ts`). Un `actionId` fuori registro non si esegue.
   Ogni azione ha schema Zod **chiuso** (`.strict()`), ruoli, effetti dichiarati e chiama un
   **servizio di dominio** esistente: nessuna query diretta sulle tabelle di dominio da qui.
4. **Il riepilogo nasce dai valori che vanno al servizio** (`preview → resolved`), con i
   template di `render.ts`. Nessun testo libero di un modello.
5. **Si conferma solo con il pulsante.** Un «ok» scritto non conferma. Alla conferma si rilegge
   lo stato: se l'impronta è cambiata, la versione vecchia non si applica.
6. **Mai dichiarare un esito non verificato.** Errore tecnico ≠ dato vuoto ≠ zero. Un errore
   tecnico in `apply` non diventa mai «Salvato». Se l'azione è `idempotent: true` (il servizio
   riconosce `ctx.requestKey` e conserva l'esito) la proposta resta `applying` e il **recupero**
   la ripete con la stessa chiave e gli stessi valori al primo passaggio utile: un solo effetto.
   Se non lo è, risponde «non ho la certezza dell'esito» e non ripete da solo.
7. **Niente contenuti nei log.** Trascrizioni e file stanno su `whatsapp_events`; i log
   ordinari e `whatsapp_ai_calls` portano solo tipi, esiti, token, latenza, costo.
8. **Il mittente agisce con la PROPRIA identità e il ruolo di ADESSO** (ADR 015). Ogni membro
   collega il suo numero; il JWT del canale è firmato per lui (`runAsMember`), quindi RLS,
   `assert_org_writer` e `performed_by` sono i suoi. La matrice azione–ruolo è nel registro
   (`READERS` / `WRITERS` in `contract.ts`): consultazioni a owner, baker e viewer; scritture a
   owner e baker. Il viewer non scrive mai, e il database lo respinge anche se il registro
   venisse chiamato con un ruolo falso. Ruolo e appartenenza si rileggono a ogni messaggio,
   a ogni tap e nel recupero: una proposta vecchia non porta con sé i permessi di prima.
9. **Una proposta, una conferma, ovunque.** La conferma è in `settle.ts` ed è la stessa per la
   chat (`engine.ts`) e per il sito (`site.ts`, coda «Da confermare»): presa in carico atomica
   della stessa riga di `whatsapp_proposals`, stato riletto, impronta, valori in partenza
   salvati (`payload.applying`), servizio con la chiave della proposta, ricevuta. Non duplicare
   questa sequenza in un terzo punto.
10. **Cifre, decimali, lotti, codici, date non si correggono per somiglianza.** La correzione
   dei refusi (`language.ts`) riguarda solo le parole, solo verso un candidato unico, mai verso
   o da una parola protetta («senza», «tranne», «già», «forse», «annulla», «invece»).

11. **Il testo di un guasto del database non arriva in chat.** I servizi incartano ogni errore del
   database in un errore dell'app (`mapSupabaseError`): la regola sollevata da una funzione SQL
   (classe `P0…`) e i tre vincoli con una frase propria si riferiscono; tutto il resto (colonna
   o tabella che manca, permesso negato, PGRST…, risposta mai arrivata) è **tecnico**
   (`errors.ts`). In chat ha la frase del problema tecnico, senza nomi di colonne o tabelle; alla
   conferma segue la strada dell'esito non certo, **mai «Non fatto»**: il gestionale non ha detto
   di no. Un messaggio d'errore mostrato in chat passa da `reasonOf`/`userMessage`/`refusal`, non
   da `error.message`.
12. **Un collegamento è di UNA persona su UN canale** (095, ADR 016). `whatsapp_links.channel`
   è esplicito (`whatsapp` | `telegram`): una persona ha al più un collegamento aperto per canale,
   un'identità del canale appartiene al più a una persona. Nasce solo dalla sessione del sito di
   quella persona (`channel_link_start`) e si completa dal suo canale con un codice a 8 cifre,
   monouso, 10 minuti, conservato come hash (`channel_link_claim`: consumo atomico, appartenenza
   ricontrollata, tentativi contati nel database). Organizzazione e ruolo non vengono mai dal
   testo. Un codice nato per un canale non collega l'altro. Ricollegarsi chiude il collegamento
   di prima e revoca le sue proposte aperte: bozze, pulsanti e risposte in attesa non passano alla
   nuova identità né a un'altra persona.
13. **Prima di consegnare, si ricontrolla il destinatario** (`recipientGate` in `engine.ts`).
   Vale per la risposta appena preparata (`finish`) **e per la riconsegna di una risposta
   memorizzata** (evento duplicato): collegamento ancora attivo, stessa persona, ancora membro
   della stessa pasticceria. Se no, il contenuto non parte: arriva solo l'avviso
   (`notMemberNotice`, `revokedByOwnerNotice`, `linkClosedNotice`) e la risposta memorizzata viene
   svuotata. Alla rimozione di un membro il database fa la sua parte da solo (trigger della 095):
   chiude i collegamenti, revoca le proposte aperte, chiude come «esito non verificato» le
   conferme rimaste a metà, cancella le risposte non consegnate. Chi aggiunge un percorso che
   invia qualcosa al mittente deve passare dal cancello. Per un media acquisito su Telegram il
   cancello vale anche **prima** di scaricarlo o leggerlo (`processAcquired`), per l'avviso di un
   errore e quando il recupero chiude un media non concluso. Limite dichiarato: ciò che è già stato
   consegnato non si ritira.

## File

| File | Ruolo |
|---|---|
| `meta.ts` | Cloud API: challenge, firma sui byte, payload in ingresso, messaggi in uscita, download dei media. Puro tranne `createTransport` |
| `mimo.ts` | Prompt (`MIMO_PROMPT`), richiesta, validazione dell'uscita, esiti distinti (leggibile, parziale, vuoto, troncato, tecnico) |
| `claude.ts` | Claude per il canale, con variabili proprie (`CHANNEL_*`, mai `ANTHROPIC_API_KEY`): una chiamata senza ritentativi, esiti distinti, costo dai token; `transcribePhoto` = lettura delle foto con l'incarico di MiMo |
| `phrase.ts` | Frasi libere: `FORMS` (le forme che l'interprete capisce), `rephrase` (una chiamata), `checkPhrase` (nessun dato che la persona non ha scritto), `rereadPhrase` (una domanda non diventa un'operazione) |
| `session.ts` + `lib/supabase/channel-context.ts` | JWT del canale e client nel contesto asincrono (`runAsMember`: l'identità è quella del mittente) |
| `link.ts`, `actions.ts`, `components/settings/ChannelLinkCard.tsx` | Collegamento del **proprio** numero (o della propria chat Telegram) **dal sito**: `startLink(channel)`, `claimLink`, `revokeLink(channel)` sulle RPC `channel_link_*` |
| `language.ts`, `resolve.ts` | Gettoni, refusi, date, quantità, nomi del catalogo |
| `interpret.ts`, `frames.ts` | Dal testo all'intenzione (a regole); `Frame` = proposta ancora correggibile |
| `reading.ts` | Dalla lettura di un foglio (piano, DDT, fattura, ricetta) ai campi, con leggibilità per campo; zona di un taglio (`assessSource`), copertura (`sourceCoverage`), riepilogo operativo (`documentSummary`), estratto dichiarato (`excerpt`). Le tabelle a colonne le legge `modules/goods-receipts/ddt-table.ts` |
| `contract.ts`, `registry.ts`, `handlers/*` | Contratto e registro delle azioni (il numero è in `registry.test.ts`); un file per dominio |
| `handlers/coverage.ts` | **Copertura delle ricette secondo le giacenze** (`production.coverage`, sola lettura) — vedi sotto |
| `handlers/simulation.ts`, `site-simulation.ts` | **Simulazione del piano di un giorno** (`production.plan_check`, `production.simulate`): «Per domani riesco a fare…?», condivisa con la pagina `/production/simula` — vedi sotto |
| `handlers/lookup.ts` | **Consultazioni trasversali**: scheda ed elenco ricette, fornitore e prezzo di un ingrediente, movimenti del periodo, margine e classifica dei costi (sola lettura) — vedi sotto |
| `guide.ts` | **Che cosa non si fa dalla chat**: rifiuti per chiunque, funzioni solo del sito (dove), dati che BakeryOS non registra, cortesia. Tabella pura letta dall'interprete |
| `handlers/receiving.ts`, `handlers/link-choice.ts`, `receiving-amend.ts` | **DDT → catalogo → ricevimento** (094): «merce arrivata» e «aggiungi i prodotti» da un documento letto, domanda raggruppata sui collegamenti incerti, rettifiche scritte a una riga (vedi sotto) |
| `shared-order.ts`, `handlers/shared-orders.ts` | Ordine a un fornitore **collegato a BakeryOs** dal suo catalogo condiviso (vedi sotto) |
| `engine.ts` | Un messaggio in ingresso: identità e ruolo, deduplica, recupero delle conferme rimaste a metà, lettura, proposta, ricevuta; `recipientGate` prima di ogni consegna |
| `settle.ts` | **Conferma** e **recupero** di una proposta: unica implementazione per chat e sito |
| `errors.ts` | Cosa di un errore si può dire in chat: `isTechnical` (guasto del database, distinto sul **codice** dalla regola del gestionale), `reasonOf`, `logTechnical` (nei log il codice, mai il testo) |
| `site.ts`, `site-actions.ts`, `components/today/ChannelProposals.tsx` | Le proposte aperte in chat viste, confermate o annullate **dal sito** (`/activity?coda=oggi`) |
| `site-practice.ts`, `components/receipts/PracticeRegister.tsx` | **«Registra questo DDT»** nel pannello della pratica (100): anteprima di `receipts.practice` calcolata dal server, impronta ricontrollata al tocco (cambiata → nessuna scrittura, ripartizione nuova), conferma con `confirmFromSite` sulla riga della chat con la stessa impronta o su una bozza dell'app; una conferma dello stesso DDT già in corso non ne avvia una seconda. Collaudo: integrazione 40 |
| `repository.ts` | Tabelle del canale (service role): collegamenti, eventi, proposte, misure |
| `render.ts` | Testi e pulsanti (`p:<proposta>:<revisione>:<verbo>`) |
| `app/api/webhooks/whatsapp/route.ts` | Ingresso HTTP |
| `telegram.ts`, `telegram-updates.ts`, `app/api/webhooks/telegram/route.ts` | Telegram: **produzione** (ADR 017) o **banco di prova** locale dello stesso motore (vedi sotto). `telegram-updates.ts` ha anche l'acquisizione dei media e il recupero (`sweepTelegram`) |
| `web.ts`, `web-actions.ts`, `web-thread.ts`, `web-types.ts`, `webm-opus.ts`, `web-recovery.ts`, `components/agent/AgentChat.tsx` | **L'agente nel sito** (ADR 019): adattatore del terzo canale `web`. Identità dalla sessione, collegamento aperto dal server, ogni messaggio acquisito prima di essere elaborato, conversazione letta dagli eventi, file nel bucket `agent-media`, recupero senza riconsegna — vedi «Agente nel sito» |
| `telegram-recovery.ts`, `instrumentation.ts` (radice) | Recupero dei media acquisiti all'avvio del server e ogni 30 secondi: solo runtime Node, solo con Telegram in produzione, mai durante `next build`. In `instrumentation.ts` l'import resta dentro `if (process.env.NEXT_RUNTIME === 'nodejs') { … }`: con un ritorno anticipato finisce nel bundle edge e la build fallisce |

## Analisi sul sito e in Telegram privato

`interpretAnalytics` riconosce le domande originali e i vocali trascritti prima di
`beginOperations`. Il turno termina con la risposta, senza recuperare conferme interrotte,
aprire proposte o inviare le cifre al modello. Separare le richieste miste. WhatsApp mantiene le
letture preesistenti. Il server firma `bakeryos_surface` dal collegamento verificato e conserva
`bakeryos_channel = whatsapp` su tutti e tre i canali per le protezioni della 088.

- `analytics.stock_value` e `analytics.production_need` sono consultabili dai tre ruoli.
  `analytics.period_result` è riservata al titolare. Il database blocca la cronologia dei costi
  e tutte le loro modifiche anche quando in chat scrive il titolare.
- `handlers/analytics.ts` usa gli stessi servizi della pagina. Il registro ricontrolla sessione,
  ruolo, canale e pasticceria. Il marcatore `analyticsAudience` resta nella risposta salvata per
  ricontrollare il ruolo alla consegna, alla riconsegna e in `web.readThread`.
- Il collaudo locale `59-analytics` copre anche il cambio di ruolo e l’isolamento tra pasticcerie.

## Vendite: si leggono, non si dettano (ADR 015 · R2)

`handlers/sales.ts` ha solo **letture** (`sales.summary`, `sales.top_products`, `sales.receipts`), per i tre
ruoli, sugli stessi aggregati di Analytics (`modules/sales/analytics.ts` → `analytics_sales_days`, `analytics_products`,
`sales_for_day`; parole e avvertenze da `modules/sales/coverage.ts`). Il periodo detto a parole lo risolve
`sales-period.ts` (puro). Regole da non rompere:

- una domanda sulle vendite è una lettura anche se parla del passato (`asksSales` in `interpret.ts` la esenta
  dal filtro «racconto»); «Ieri abbiamo venduto 60 brioche» resta un racconto;
- un giorno senza dati dalla cassa **non è zero**: la risposta lo dice e non stampa «€0,00»;
- si dice «valore degli scontrini», mai «incasso»;
- tenere distinti pezzi, porzioni e unità di cassa. Nelle domande su una ricetta e nel riscontro POS
  usare `getProductsByRecipeIds` per trovare anche i prodotti fuori classifica.
- `sales.record` («Venduto 5 brioche») nel regime POS non apre una proposta: `preview` risponde `done` con ciò
  che la cassa ha già mandato. Il divieto vero è nel database (`P0272`), non qui.
- Nel regime manuale la chat mostra il prezzo al pezzo e il totale, se disponibili. La vendita rapida, la chat
  e la vendita libera verificano i pezzi liberi di oggi. «Vendi comunque» vale per l’avviso letto alla conferma.
  La vendita di un ritiro resta associata alla prenotazione tramite `customer_order_sales`.

## Documenti: una volta, con la causa (ADR 015 · R3)

`handlers/documents.ts`, sei azioni. Regole da non rompere:

- **Identità.** `documents.archive_source` e `receipts.open_from_document` cercano i gemelli con
  `findDocumentTwins` (impronta del file `ctx.source.sha256`, oppure fornitore + numero + data letti). Stesso
  file → `done`; stessa identità e documento di allora senza righe → ripresa, senza doppioni; stessa identità
  e documento compilato → `choose` fra «È una correzione» e «È un altro documento». Senza scelta non nasce nulla.
- **`ctx.source` vale nel turno della foto.** Il motore aggiorna `turn.event` in memoria (lettura **e**
  impronta) sia per la foto nuova sia per quella riusata: un'azione chiesta nella didascalia parte nello
  stesso turno. Chi aggiunge un percorso di lettura deve fare lo stesso.
- **Verificato solo se dimostrato.** `comparisonLines` riporta l'esito di `matchDocumentToOrder`: con un
  limite (`order_copy`, `partial_reading`, `received_differs`) la risposta dice «NON lo segno come
  verificato» e perché. La copertura `partial` viene da `sourceCoverage`: un taglio che cade sulla
  tabella o in un punto non localizzabile. Uno slogan, uno sfondo o un'area coperta non la abbassano.
- **Quale ordine.** Più ordini dello stesso fornitore: prima si tengono quelli che contengono un prodotto del
  documento, poi `chooseOrder` (contenuto di ciascuno, pulsanti numerati). Mai pulsanti con la sola data.
- **Prezzi.** `documents.apply_prices` richiede la fattura `matched`; mostra prima → dopo; le righe `late`
  (fattura più vecchia del prezzo corrente) le dichiara e non le applica: lo sblocco è solo dal sito.
  «prezzo», «prezzi», «aggiorna» sono nel `LEXICON`: fuori, il correttore leggeva «pezzi».
- **Causa.** `documents.query` usa `modules/documents/cause.ts`: una riga per documento, differenze
  raggruppate per tipo. Con `NEXT_PUBLIC_APP_URL` aggiunge il link al documento (`site-link.ts`).

## Lettura di un documento: fonte, copertura, elaborazione (3 dicembre 2026)

Tre cose distinte, da non rifondere in un solo «foto tagliata» (`reading.ts`, prove in
`__tests__/ddt-columns.test.ts` e `__integration__/16-ddt-colonne-completezza.itest.ts`):

- **Qualità della fonte** (`assessSource`). Ogni `fonte_tagliata` ha una zona: `table`, `row`, `number`,
  `date`, `total`, `elsewhere` (slogan, recapiti, banche, area coperta, piede), `surroundings` (fuori dal
  foglio), `unknown`. **Conta dove cade ciò che l'avviso cita, non la zona che il trascrittore dichiara**
  (`locate`): prima il testo fra virgolette, poi almeno due parole significative consecutive del `where`
  ritrovate in una riga della trascrizione (le parole generiche, `GENERIC`, non bastano), poi le parole
  chiave, e solo alla fine `issue.zone`. Il provider reale chiama «tagliate» le celle vuote e «tabella»
  il piede: per questo la sua zona è l'ultima risorsa. **Solo `table` e `unknown` fermano il flusso** con
  «Usa ciò che leggo · Rimando la foto» e rendono la lettura `partial`. `number`, `date`, `total` aprono
  quel campo (non si usa il pezzo che si vede: si chiede). `row` = l'avviso cita una riga già letta e
  dopo la tabella la trascrizione continua (totale, piede): sotto non mancano righe, il dubbio è su
  quella riga. Se nomina solo colonne non operative (scadenza, prezzo…) non apre nulla; altrimenti la
  quantità letta si conferma, salvo che i numeri della riga tornino fra loro. Se la trascrizione finisce
  con l'ultima riga resta `table`. Un avviso che non si riesce a collocare resta `unknown`: nel dubbio si
  chiede. Mai liste di slogan o eccezioni per fornitore.
- **Copertura della lettura.** `troncata` (limite di output) non è mai un documento. Una trascrizione
  valida senza tabella non diventa un DDT «completo»: `rows: 'absent'`, niente archiviazione.
- **Capacità della nostra elaborazione.** Se la trascrizione ha righe che non sappiamo ricostruire
  (`rows: 'unparsed'`) lo si dichiara come limite nostro, **non** si chiede una foto più nitida, la
  lettura resta sull'evento e «Apri ricevimento» allega la stessa foto senza rileggerla.

Righe per colonne (`ddt-table.ts`): con un'intestazione «|» esplicita ogni cella prende il ruolo della
sua colonna (codice, descrizione, colli, U.M., quantità, scadenza, lotto, prezzo, sconto, importo). La
quantità è quella della colonna Quantità, mai i colli né un numero del nome («SACCO 10KG»). Celle vuote
omesse: riallineamento per tipo di cella; se gli allineamenti possibili danno quantità diverse la riga
resta aperta (`doubt: 'alignment'`). Unità di confezione (CFZ, CT, CONF) non si convertono: si chiede la
quantità con la sua unità. Codice cliente ≠ numero DDT; data del trasporto ≠ data del documento;
scadenza ≠ lotto. Annotazioni a penna: dato a parte, non sostituiscono lo stampato. Senza intestazione a
colonne vale il percorso a testo libero di prima (`parseDdtText`).

**La trascrizione sbaglia le cifre** (osservato sul provider reale: «10.0» al posto di «1.0» su tre righe
di quindici, diverse da una lettura all'altra della stessa pagina). Quando la riga porta prezzo, sconto
e importo, `ddt-table.ts` verifica quantità × prezzo × sconto = importo (`reconcile`): se non torna la
riga resta aperta (`doubt: 'arithmetic'`, `check`) e `documents.archive_source` chiede quale quantità
registrare, con un pulsante per il valore letto e uno per quello che fa tornare i conti, se esiste. Il
controllo vale solo se il documento stesso mostra che la formula lo descrive (almeno tre righe che
tornano e il 60% di quelle verificabili) e solo se prezzo, sconto e importo hanno ciascuno la propria
cella. Non corregge nulla da solo: sceglie chi ha il foglio. Un DDT senza prezzi non ha questa verifica.

**Prezzi di un DDT valorizzato** (`pricing` in `handlers/documents.ts`, `verifiedUnitPrice` in
`ddt-table.ts`). `documents.archive_source` salva sul documento, riga per riga, il **prezzo netto per
unità registrata** (importo stampato ÷ quantità registrata), solo se quantità × prezzo scontato dà
l'importo stampato: con la quantità scelta da chi ha il foglio se i conti non tornavano, sulla quantità
stampata se l'unità non era convertibile ed è stata riscritta (1 CFZ → 0,25 kg). Una riga i cui conti
non tornano resta **senza prezzo**. Il totale si salva solo se ogni riga porta il suo importo e la somma
è il totale stampato: un totale con IVA o spese non è il totale delle righe (il confronto lo segnalerebbe
come `total_mismatch`) e il riepilogo lo dice prima della conferma. La ricevuta dichiara ciò che risulta
sul documento riletto. **Solo DDT**: i prezzi di una fattura fotografata restano fuori, perché da una
fattura verificata i prezzi si applicano al catalogo. Nessun prezzo del catalogo cambia: il database
accetta un prezzo da una riga solo se è di una fattura verificata (`P0215`).

Messaggi: il riepilogo è fatto dai **campi estratti** (`documentSummary`: tipo, fornitore, numero, data,
righe, totale se letto, campi aperti). La trascrizione non si mostra a pezzi; dove serve un pezzo
(`excerpt`) si chiama «estratto», dice se continua e non contiene IBAN, telefoni, email, P. IVA.
Un totale letto non prova che le righe ci siano tutte.

## DDT → catalogo → ricevimento: una conferma (094, ADR 015 · addendum)

> **Dalla 100 una foto di DDT con righe lette va sempre alla pratica** («Pratica del DDT da UNA foto», più
> sotto). Qui restano le regole del riepilogo, che valgono anche lì, e il percorso delle frasi senza righe lette.

`handlers/receiving.ts`, due azioni di scrittura con un solo costruttore del riepilogo:
`receipts.receive_document` («Merce arrivata», «è arrivato tutto come da DDT») e
`catalog.add_from_document` («aggiungi i prodotti al catalogo»: nessun ricevimento, nessun carico).
Entrambe finiscono in `goods-receipts/document-receiving.receiveDeliveryNote` → RPC
`receive_delivery_note`: prodotti nuovi, collegamenti, righe del ricevimento e carico in **una**
transazione. Leggi anche [`../goods-receipts/AGENTS.md`](../goods-receipts/AGENTS.md) («DDT → catalogo → ricevimento»).

Regole da non rompere:

- **La foto non è un arrivo.** Il documento dice che cosa *riporta* (`qty_documented`, `document_unit`);
  il pulsante dichiara che cosa è *arrivato* (`qty_received`, `received_basis`: `as_document` o `stated`).
  Senza il tap non nasce nulla; «ok» scritto non conferma.
- **Menu del DDT**: `Merce arrivata · Archivia DDT · Confronta ordine` (tre pulsanti: il limite è di Meta).
  «Apri ricevimento» e «Aggiungi i prodotti» si scrivono; la domanda del menu lo dice.
- **Collegamenti: una scelta, mai una somiglianza.** La proposta è di `goods-receipts/item-links.proposeLink`
  (verificato per fornitore → codice articolo → nome identico e unico; il resto sono *candidati*). Le righe
  incerte si chiedono **insieme** (`link-choice.chooseLinks`): «Sono prodotti nuovi · Uso quelli indicati ·
  Scelgo riga per riga». La scelta è la risposta: segue il riepilogo, non un secondo «sei sicuro?».
  «la riga 3 è Latte intero» / «la riga 2 è un prodotto nuovo» correggono una riga (`receiving-amend.ts`).
  Anche `documents.archive_source` segue la regola: in archivio collega solo le righe certe e lo dice; nel
  confronto con l'ordine chiede solo per le righe incerte che hanno un candidato **fra i prodotti ordinati**,
  e salva la scelta (`setItemLink`) per i prossimi documenti di quel fornitore.
- **Quantità**: quella della colonna Quantità (4 colli · KG · 40,0 = 40 kg). Unità non convertibile o
  quantità dubbia → domanda mirata con «Lascia aperta»; la riga lasciata aperta **resta nel ricevimento**
  con il motivo (`open_reason`) e il ricevimento non risulta completo. Lettura parziale (tabella tagliata,
  «Usa ciò che leggo») → comando `incomplete`, ricevimento `partial`.
- **Rettifiche** prima della conferma: «del burro ne sono arrivati 8 kg», «riga 2: 5 kg», «il lievito non è
  arrivato». Una frase corregge una riga; se ne indica due si chiede il numero. La quantità detta è
  `stated`, non riscrive ciò che riporta il documento (`answerPayload` in `engine.ts` fa lo stesso per la
  risposta a `line_quantity` quando la riga ha già quantità e unità chiare).
- **Prodotti nuovi**: nome dalla descrizione, unità della riga, fornitore **già in anagrafica**, codice
  articolo come SKU. Nessun prezzo (i prezzi seguono il registro prezzi), nessuna conversione, lotto o
  scadenza inventati. Fornitore non riconosciuto → domanda (`ask` sul campo `supplier`) che tiene il
  documento da parte e dice il passaggio: il nome di un fornitore già presente, oppure aggiungerlo dal
  sito. Nessun fornitore nasce dalla chat.
- **Ordine**: se il fornitore ha un ordine inviato che contiene i prodotti, il ricevimento è quello
  dell'ordine (`open_receipt_for_order` dentro la RPC) e le righe adottano le righe d'ordine; una riga in
  più entra come non ordinata. Oltre il residuo dell'ordine non si carica da qui (P0046 resta nel
  motore): la riga torna come domanda, con la bozza conservata. Senza ordine: ricevimento libero.
- **Già fatto**: stesso DDT (file, oppure fornitore + numero + data) con il ricevimento chiuso → `done`
  con l'esito; con un residuo → si propone **solo** il residuo («Già registrate con questo DDT, non le
  ricarico»). Una fattura dopo il DDT non apre mai questo percorso.
- **Recupero**: le due azioni sono `idempotent` (chiave di comando `ctx.requestKey`). Stato visto nel
  riepilogo (`lineId`, `seenPosted`, prodotti creati nel frattempo) ricontrollato sotto lock: se è cambiato
  `P0290` → «Dopo il mio riepilogo qualcosa è cambiato», riepilogo nuovo. Dal sito la stessa proposta si
  conferma da «Da confermare»; lì il file della chat non c'è e la ricevuta dichiara l'allegato **non
  collegato**.
- **Ricevuta verificata**: prodotti creati, righe collegate, quantità caricate, righe ancora aperte, stato
  dell'allegato, lette dal ricevimento **riletto** dopo la scrittura. L'allegato (`attachDocumentToReceipt`)
  è fuori dalla transazione: se fallisce il carico resta e la ricevuta lo dice.

Collaudo: `__integration__/17-ddt-catalogo-ricevimento.itest.ts` (catalogo vuoto con 15 righe, due farine,
collegamento per codice, 40 kg, unità non convertibile, parziale e residuo, reinvio, doppio tap, risposta
persa, riavvio, chat + sito, due operatori, chiamate dirette, ordine, fattura successiva, Telegram = WhatsApp).

## Ricevimento per differenze: la pratica del DDT nell'app (4C, 7 dicembre 2026)

`receipts.open_from_document` («apri ricevimento» sotto la foto, o scritto dopo il menu del DDT) con un
ordine che aspetta il fornitore, righe lette e data apre la **pratica** sul ricevimento dell'ordine:
`planPractice` (`handlers/receiving.ts`) costruisce il comando per `receive_delivery_note` con **tutte le
quantità null**, ogni riga con ciò che riporta il DDT e il prodotto (verificato, nome identico, o quello già
sulla riga). Il riepilogo dice «DDT di 14 righe: 12 come l'ordine, 2 da guardare» e le differenze con il
perché; la ricevuta dà il link `/receipts/<id>?differenze=1`, che nell'app apre la prima differenza.
Gruppi e motivi vengono da `goods-receipts/review.partitionPractice`: chat, pagina e service usano la stessa
definizione. Leggi [`../goods-receipts/AGENTS.md`](../goods-receipts/AGENTS.md) («Ricevimento per differenze»).

- **La lettura si riusa**: il payload porta le righe lette (`lines`, con `uncertain` se un dubbio
  `associazione_incerta` indica QUELLA riga, `reading.uncertainRows`) e i dubbi non collocati (`unplaced`).
  Nessuna seconda lettura alla conferma né quando la stessa foto torna (stessi byte).
- **Nessuna quantità arrivata dalla foto**: la pratica non scrive `qty_received`, 0 movimenti. Le righe «come
  sul DDT» si dichiarano arrivate dall'app con un tocco; le differenze una per una.
- **Stato visto ricontrollato**: il riepilogo porta i fatti del ricevimento (`receiptFacts`): una quantità in
  bozza scritta nell'app fra riepilogo e tocco → nessuna scrittura («Nel frattempo…» o «qualcosa è
  cambiato»). Un ricevimento con bozze → non ci si scrive sopra, si rimanda all'app.
- **Merce arrivata dopo l'app**: `receipts.receive_document` non carica bozze dell'app che il suo riepilogo non
  mostra (quantità dette nell'app su righe del DDT comprese): blocca e rimanda all'app.
- **Ripetizioni**: doppio tocco → «Già fatto»; stessa foto con la pratica aperta → «c'è già un ricevimento
  aperto con il DDT allegato» + link; dopo il carico → «già registrato a magazzino».
- **Interruzioni**: l'azione è `idempotent: true`. Fra scrittura e ricevuta il messaggio dopo la riprende da
  sola: la pratica ripassa dalla RPC con la chiave della proposta (stesso esito), la foto già allegata non si
  riallega, nel percorso senza righe lo stesso file è riconosciuto come DDT già acquisito. Un solo ricevimento.
- **Originale**: nella pagina «Foto del DDT →» accanto alle differenze apre `/documents/<id>` (URL firmato lato
  server, cartella dell'organizzazione).
- Senza ordine o senza data letta resta il percorso di prima (ricevimento + foto, quantità dette in chat).

Collaudo: `__integration__/26-ddt-per-differenze.itest.ts` (DDT di 14 righe in Telegram, due dubbie; un
ricevimento, 0 movimenti fino alla conferma dall'app, 14 dopo, anche ripetuta; originale con link firmato,
invisibile a un'altra pasticceria; riepilogo superato; riga incerta uguale all'ordine; dubbio non collocato;
interruzione della pratica e del percorso senza ordine, riprese una volta sola).

## Arrivo su un ordine oltre il residuo (`receipts.record`, 7 dicembre 2026, sera)

«Sono arrivati 10 kg di farina» su un ordine di 20 kg con 12 già ricevuti: alla conferma il database rifiuterebbe
il carico intero (P0046, `complete_purchase_receipt`). Il riepilogo usa il residuo **effettivo** della riga d'ordine
con la regola e la tolleranza del sito (`goods-receipts/review.orderLineResidual`, 0,0001 come `c_eps`) e la frase
del riquadro del sito (`overResidualText`): «Ordinati: 20 kg · già arrivati: 12 kg · restano attesi: 8 kg»,
«Farina 00 · Ricevuti 10 kg, 2 kg oltre il residuo dell'ordine.», «Correggi la quantità, oppure registra la merce
in più in un ricevimento senza ordine.».

- **Nessuna proposta destinata al rifiuto.** L'anteprima risponde `ask` sul campo `arrival_amount`: il motore
  riapre la domanda del quadro dell'arrivo («Quanto registro su quest'ordine? Al massimo 8 kg.», con il residuo
  come pulsante di risposta) su una riga `question`, con ordine, fornitore e prodotto fissati nel quadro: li dà la
  riga d'ordine (`pin` del risultato `ask`, anche con un solo ordine aperto). Nessuna riga `write`: niente
  «Registra», niente coda del sito, magazzino e ricevimento fermi.
- **La correzione è il percorso di sempre**: la risposta («8 kg», scritta o toccata) passa da `answerPending` e
  rifà il quadro → il riepilogo normale «Registra 8 kg» → una conferma, un movimento (doppio tocco compreso). Il
  valore del pulsante è `answerQty` (`language.ts`): per intero e senza separatore delle migliaia, che la lettura
  delle quantità prenderebbe per decimali («12.000 kg» → 12).
- **Solo la quantità chiesta risponde** (vale per ogni domanda dell'arrivo, anche «Quanto è arrivato?»): un altro
  prodotto («da ordinare: 2 kg di farina» sotto la domanda sul burro) o una richiesta per conto suo (ordine,
  conteggio, scarto, consultazione) si servono da soli e la domanda resta aperta. «2 kg senza ordine» va nel
  ricevimento senza ordine (`receipts.record_without_order`), mai sull'ordine della domanda, come la stessa frase a
  domanda chiusa (sezione sotto). Con due quantità e «senza ordine», oppure con una parte sull'ordine e il resto
  fuori («4 kg sull'ordine e il resto senza ordine», «4 kg, il resto senza ordine»: «ordine» fuori da «senza
  ordine», oppure resto, restanti, rimanente), si richiede una quantità alla volta e la domanda resta sull'ordine:
  la quantità detta non diventa merce senza ordine. Gli esempi sono quelli veri (`oneQuantityAtATime`): il residuo
  è il valore del pulsante della domanda, la merce in più è arrivato − residuo nella stessa unità. Burro, 10 ordinati,
  6 ricevuti, 7 arrivati: «Una quantità alla volta: quanto registro su quest'ordine (ad esempio «4 kg»)? La merce in
  più scrivimela a parte, ad esempio «3 kg senza ordine».». Senza pulsante (residuo sconosciuto) nessun numero.
- **Dove va la quantità, detto in risposta** (`ON_ORDER`): «4 kg su quest'ordine», «4 kg per l'ordine», «sull'ordine
  4 kg», «4 kg nell'ordine» sono la quantità sull'ordine. Da sole quelle parole sono la domanda sullo stato degli
  ordini: il controllo «è un'altra richiesta?» si fa sul resto della frase, così «ordina…», «da ordinare: …», «com'è
  l'ordine di Bianchi?» restano fuori. Sotto la domanda **senza** ordine «4 kg sull'ordine» non si carica senza
  ordine: diventa l'arrivo sull'ordine, con il suo riepilogo e la sua conferma (senza prodotto o con più quantità la
  frase si serve da sola).
- **Un prodotto sconosciuto non è la risposta** (`namesUnknownProduct`, la stessa lettura di `analyse` senza le parole
  che stanno accanto alla quantità, `BESIDE_QUANTITY`: «sull'», «carica», «giusti», «allora», «vanno», «confermo»,
  «sicuri», «almeno», «tutti»…): «3 kg di pistacchio» sotto la domanda del burro non diventa burro, si serve da solo
  («Non trovo «3 kg di pistacchio» tra i prodotti del gestionale…»). Una parola di contorno che manca dall'elenco
  si legge come prodotto sconosciuto: la domanda si chiude e la quantità va riscritta, mai attribuita.
- **Un altro fornitore non è la risposta**: sotto la domanda sull'ordine a Bianchi «4 kg sull'ordine di Molino» o
  «4 kg da Molino» si servono da soli, la quantità non va sull'ordine della domanda; anche due fornitori o un nome che
  ne vale più d'uno. Se la domanda non ha un fornitore, quello detto vale («burro da Molino» sotto la domanda del
  prodotto senza ordine), mai il fornitore predefinito del prodotto al suo posto.
- **La domanda sull'ordine si chiude quando un messaggio la supera** (`leavesOrderQuestion` in `interpret.ts`,
  `leaveOrderQuestions` nel motore). La risposta alla domanda non la supera mai. Decide la lettura del messaggio da
  solo: un arrivo senza ordine (riepilogo, domanda o scelta: «registra il pistacchio senza ordine», «2 kg di farina
  senza ordine»), un prodotto che il catalogo non conosce in qualunque frase, anche una richiesta sugli ordini (la
  risposta è «Non trovo «…» tra i prodotti del gestionale…»: «3 kg di pistacchio», «da ordinare: 3 kg di
  pistacchio», «è arrivato il pistacchio»; l'esito porta `unknownProduct`), oppure un messaggio che non capisco
  (l'aiuto: «pistacchio», «registra il pistacchio», «4 kg da Molino»). Si chiudono **tutte** le domande sull'ordine
  ancora aperte, non solo l'ultima (burro e farina oltre il residuo: dopo «3 kg di pistacchio» né «3 kg» né i due
  pulsanti caricano su un ordine, «Questo pulsante appartiene a un riepilogo superato…»). Un messaggio capito su
  altro, con prodotti noti, la lascia aperta: una consultazione («quanto burro ho?»), un ordine («da ordinare: 5 kg di
  burro»), uno scarto («butto 2 kg di farina senza ordine»), una domanda («il burro è arrivato senza ordine?»), una
  cortesia («grazie»). Limite: un prodotto sconosciuto senza quantità dentro una consultazione che nomina anche un
  prodotto noto («quanto pistacchio e burro ho?») non la chiude. La domanda **senza** ordine resta aperta anche
  davanti a un prodotto sconosciuto, così il prodotto giusto detto dopo la completa senza ordine.
- **Il controllo del server resta su due livelli.** Alla conferma il riesame (`settleProposal`) trova il residuo
  cambiato (un collega ha ricevuto dal sito): «Dopo il mio riepilogo qualcosa è cambiato…» e la domanda con il
  nuovo residuo, niente applicato. Dentro `apply`, prima di scrivere la riga del ricevimento, lo stesso controllo
  sul ricevimento riletto («Nel frattempo il residuo dell'ordine è cambiato: … Non ho caricato nulla»). Il
  rifiuto del database (P0046) resta l'ultima difesa.
- La merce in più non entra sull'ordine: a riga completa «sono arrivati 2 kg di farina» non trova un ordine
  aperto e offre «Carica senza ordine» (`receipts.record_without_order`), come dal sito.

Collaudi: `__integration__/30-arrivo-oltre-residuo-chat.itest.ts` (20 kg, 12 dal sito: 10 kg → residuo ed eccedenza,
zero proposte e zero effetti; «8 kg» → un movimento; residuo cambiato fra riepilogo e conferma, dal motore e dal
registro; «2 kg senza ordine»; «Carica senza ordine» a riga completa; la prova del burro 10/6/7: «4 kg sull'ordine e il
resto senza ordine» con il residuo vero nell'esempio, poi «4 kg» e «3 kg senza ordine»; le quattro risposte all'ordine
«4 kg», «4 kg su quest'ordine», «4 kg per l'ordine», «sull'ordine 4 kg», ciascuna col riepilogo e senza effetti; due
ordini aperti e un messaggio su altro), `__tests__/interpret.test.ts` («risposta alla domanda dell'arrivo»: pulsante
con decimali, migliaia, pz, bustine, fogli, litri; esempi della quantità alla volta in kg, g, decimali e senza
residuo; prodotto sconosciuto e parole di contorno; chiusura della domanda decisa dall'esito; un altro fornitore; la
trappola del pistacchio), `__integration__/31-arrivo-senza-ordine-chat.itest.ts` (due domande sull'ordine aperte,
chiuse insieme). Stessa situazione dal DDT: `29-ricevimento-oltre-residuo`.

## Merce arrivata «senza ordine», a domanda chiusa (7 dicembre 2026, notte)

«registra 2 kg di farina senza ordine», «sono arrivati 2 kg di farina senza ordine», «2 kg di farina senza ordine»,
«burro senza ordine» → `receipts.record_without_order`, con il riepilogo e il pulsante di sempre («Arrivo senza ordine ·
Farina 00», «Carica 2 kg»). Prima la regola degli ordini prendeva «ordine» (bozza d'ordine), quella degli arrivi
ignorava «senza ordine» (carico sull'ordine aperto) e «burro senza ordine» diventava la domanda sulla caratteristica del
prodotto. Regole (`WITHOUT_ORDER` e `offOrder` in `interpret.ts`, `NOT_A_FLAVOUR` in `resolve.ts`):

- **Vale da sola.** «senza ordine» («senza l'ordine», «senza ordini») e nessun'altra parola sugli ordini: il quadro
  dell'arrivo prende `withoutOrder` e `orderId: null`. Con il verbo dell'arrivo decide la regola degli arrivi; senza
  («registra», «carica», nessun verbo) una regola subito prima degli ordini d'acquisto, dopo scarti, vendite,
  prenotazioni e documenti, che restano loro («butto 2 kg di farina senza ordine» è uno scarto). Serve un ingrediente,
  una quantità o una parola d'entrata («registra», «carica», «merce»): «senza ordine» da solo, o con una ricetta, resta
  lo stato degli ordini.
- **Le altre letture di «ordine» non cambiano**: «ordina…», «da ordinare: …», «prepara / invia / annulla l'ordine…»,
  «com'è l'ordine di Molino?» e le domande («è arrivata la farina senza ordine?») restano agli ordini. Un ordine
  chiesto o mosso resta agli ordini anche con «senza ordine» nella frase.
- **Non si indovina**, come nella risposta alla domanda dell'arrivo: «sull'ordine» e «senza ordine» nello stesso arrivo,
  oppure più prodotti con un solo «senza ordine» («2 kg di farina e 3 kg di burro senza ordine»: tutti e due, o solo il
  burro?) → «Una cosa alla volta: …», nessuna proposta. Scritti a parte («2 kg di farina senza ordine. 3 kg di burro
  senza ordine») ognuno ha il suo ricevimento senza ordine.
- **Senza quantità** («il burro è arrivato senza ordine») la domanda dice cosa si registra: «Quanti kg di Burro registro
  senza ordine?» (`buildFrame`, nome e unità del catalogo come sono scritti). Il quadro conserva `withoutOrder` e la
  risposta va nel ricevimento senza ordine. **Senza prodotto** («2 kg senza ordine», «registra la merce in più in un
  ricevimento senza ordine») si chiede il prodotto con una domanda aperta, sempre senza ordine: «Quale prodotto è
  arrivato senza ordine (2 kg)? Scrivimi il nome com'è nel catalogo.»; il nome da solo («burro») o con la quantità la
  completa, due prodotti o un nome sconosciuto non sono la risposta. Una richiesta per conto suo («quanto burro ho?»,
  «da ordinare: farina», «ordina il burro da Bianchi», «butta il burro») non è la risposta: si serve da sola e la
  domanda resta (il messaggio letto da solo deve essere nessuna operazione o l'arrivo stesso, `stillArrival`; una
  frase che la lettura spiega a parte, come «è il burro», va riscritta col solo nome). Prima la scrittura partiva
  senza prodotto e l'azione rispondeva «Dimmi quale prodotto del tuo catalogo è arrivato.» senza domanda aperta: la
  risposta successiva poteva finire sotto la domanda sull'ordine. Un nome che vale più ingredienti si sceglie
  (`doubt`) fra quelli esistenti, a domanda chiusa e sotto la domanda del prodotto, sempre senza ordine e con la
  quantità detta o già detta. «è arrivato tutto senza ordine» non è il residuo di un ordine: si chiede quanto.
- **«burro senza ordine» non è un burro diverso**: «ordine» e «ordini» stanno in `NOT_A_FLAVOUR` come «kg» e «banco».
  «burro senza glutine» resta la domanda sulla caratteristica.
- **La riga del sito ricopiata in chat** («Correggi la quantità, oppure registra la merce in più in un ricevimento senza
  ordine.», nell'arrivo oltre il residuo; l'utente ha scelto di tenerla) è un arrivo senza ordine, mai una bozza
  d'ordine. Senza quantità e senza prodotto basta una parola d'entrata (`ENTRY_WORDS`: «registra», «carica», «merce»):
  a domanda chiusa il prodotto manca, «Quale prodotto è arrivato senza ordine? …». Con prodotto e quantità («registra
  2 kg di farina in un ricevimento senza ordine») il riepilogo subito. **Sotto la domanda ancora aperta** la stessa
  riga, senza quantità, tiene il prodotto della domanda, esce dall'ordine e lo chiede in chiaro (`answerPending`,
  `arrival_amount`): «Quanti kg di Burro registro senza ordine?», poi «3 kg» → «Arrivo senza ordine · Burro».
  Decide la lettura a domanda chiusa (la domanda dell'arrivo senza ordine, stesso fornitore o nessuno) e serve lo
  stesso prodotto o la merce senza nome (`GOODS_WITHOUT_NAME`: «la merce», «il resto», «in più», «registrala»): un altro
  prodotto, un nome ambiguo o sconosciuto, una ricetta, un altro fornitore si servono da soli, il prodotto della
  domanda non si indovina. La domanda sull'ordine è superata (il suo pulsante non vale più): la parte dell'ordine si
  scrive a parte («sono arrivati 4 kg di burro»). Senza questo, la domanda sull'ordine restava aperta dietro quella
  nuova e, dopo «Dimmi quale prodotto…», prendeva «3 kg di burro» come carico sull'ordine. Lo stesso con un prodotto
  sconosciuto («registra il pistacchio senza ordine» → «3 kg» → «3 kg di burro»): la domanda sull'ordine si chiude
  (sezione sopra) e la risposta resta senza ordine.
- **Un arrivo che nomina un prodotto assente dal catalogo lo dichiara, anche senza quantità** (`unnamedStrangers`):
  «è arrivato il pistacchio», «sono arrivati i pistacchi», «è arrivata la crema pasticcera» → «Non trovo
  «pistacchio» tra i prodotti del gestionale…», come «3 kg di pistacchio». Prima il nome si perdeva: «Quanto è
  arrivato?», e la quantità detta dopo finiva sull'unica riga d'ordine aperta, di un altro prodotto. Le parole della
  consegna (`DELIVERY_WORDS`: corriere, camion, pacchi, finalmente…) e quelle che non sono mai un prodotto
  (`NOT_A_PRODUCT`: merce, consegna, fornitore, ordine…) restano fuori: «è arrivata la merce», «è arrivato il
  corriere» chiedono ancora la quantità. Vale per l'arrivo sull'ordine; senza ordine il prodotto si chiede.
- **Un arrivo ancora senza prodotto prende il prodotto della risposta** («è arrivata la merce» o la riga del sito →
  «2 kg di farina»), se è uno solo e senza dubbi, con o senza ordine. Prima si perdeva: a domanda chiusa «2 kg di
  farina» finiva in «Dimmi quale prodotto…», e un arrivo sull'ordine poteva cadere sull'unica riga aperta di un altro
  prodotto. «2 kg» da solo resta senza prodotto: senza ordine lo chiede la domanda aperta del prodotto, sull'ordine
  l'azione.

Collaudi: `__tests__/interpret.test.ts` («merce arrivata senza ordine, a domanda chiusa», compresi gli esempi della
risposta «Una cosa alla volta» e la riga del sito ricopiati; la riga sotto la domanda nel blocco della risposta
all'arrivo), `__integration__/31-arrivo-senza-ordine-chat.itest.ts` (ordini inviati di farina e burro: le due frasi del
caso, doppio tap, un movimento e un ricevimento senza ordine, ordine fermo; burro con e senza quantità; le altre letture
di «ordine», «2 kg senza ordine» senza prodotto (la domanda del prodotto, «quanto burro ho?» che non ne è la risposta)
e il caso misto, senza proposte; burro oltre il residuo con la riga del sito sotto la domanda, i pulsanti superati, la
trappola del pistacchio e «3 kg di pistacchio» con due domande sull'ordine aperte, niente sull'ordine; «da ordinare: 3
kg di pistacchio», «è arrivato il pistacchio», «pistacchio» e «4 kg da Molino» sotto la domanda sull'ordine a Bianchi,
poi «3 kg» e il vecchio pulsante: niente sull'ordine; un nome che vale più ingredienti (due cioccolati) a domanda chiusa
e sotto la domanda del prodotto, con la quantità prima o insieme al nome; la prova di
accettazione del turno in un solo dialogo, nell'ordine del turno: burro 10 ordinati, 6 ricevuti, 7 arrivati → una
quantità alla volta, «sull'ordine 4 kg» con il riepilogo, la riga del sito a domanda chiusa, vecchi pulsanti, prodotto
sconosciuto, «3 kg di burro» con il riepilogo; poi le due conferme con doppio tocco e ripetute: ordine 10 su 10,
giacenza +7, due movimenti nuovi da 4 kg (ricevimento dell'ordine, riga d'ordine) e 3 kg (ricevimento senza ordine),
nessuna bozza d'ordine; la stessa prova nell'ordine naturale su un nuovo ordine). Con entrambi i riepiloghi aperti e
l'ordine confermato per primo, quello senza ordine (giacenza prima/dopo) è superato: la sua conferma risponde «Dopo il
mio riepilogo qualcosa è cambiato…» con la versione aggiornata e un pulsante nuovo, e serve un tocco in più. È la
stessa proposta: il vecchio pulsante, dopo, risponde «Già fatto» con la stessa ricevuta.

## Preventivi, prenotazioni e pagamenti (13 dicembre 2026)

Telegram e chat web usano gli stessi gestori in `handlers/quotes.ts` e `handlers/bookings.ts`.
Tutti i ruoli possono leggere preventivi, somme ricevute e importi residui. Solo il titolare e il
pasticciere possono confermare operazioni. Il pulsante di un riepilogo apre l'anteprima, quello di
conferma applica l'operazione. Le scorciatoie nelle schede del sito inviano «Preventivo <uuid>» e
«Saldo prenotazione <uuid>». Anche qui valgono i permessi della pasticceria selezionata.

- `commercial.ts` riconosce le frasi prima della suddivisione in operazioni. Usa le cifre originali
  in centesimi. Non accetta importi da una riformulazione del modello. «Crea preventivo» chiede
  i dati mancanti. Per un articolo con più pezzi serve il totale o un prezzo esplicito a pezzo.
  Per più articoli separa le righe con un punto e virgola, ad esempio «2 crostate a 30 euro
  ciascuna; 1 torta a 60 euro». Il riepilogo mostra quantità, prezzo unitario e importo per riga.
  Per più di otto righe, foto e PDF si apre la scheda. Prima di calcolare le dosi di una voce libera
  occorre collegarla a una ricetta. Per una torta da N persone il collegamento automatico richiede
  una resa certa di N porzioni per singolo pezzo. Negli altri casi si conserva la descrizione completa.
- `quotes.save` salva la bozza. `quotes.decide` passa la revisione letta al servizio che, in caso
  di accettazione, conferma la prenotazione e calcola le dosi ancora da pianificare. Se la copertura
  è parziale o richiede un controllo, la risposta lo segnala. `bookings.plan` permette di ricalcolarla.
  Un rifiuto chiude solo la bozza. L'acconto richiesto resta da incassare.
- La prenotazione diretta (`bookings.create`) accetta il totale e l'acconto solo se dichiarato
  ricevuto. `bookings.payment` registra un acconto, un saldo esatto o un rimborso già avvenuto.
  Prima della conferma il motore rilegge importi, movimenti e stato. In caso di omonimia chiede
  di scegliere. Al servizio passano l'ID scelto, il versato atteso e la chiave della proposta.
  La registrazione lascia invariati vendite e banco.
- In modalità manuale «ha ritirato» propone **Consegna e vendi** quando l’ordine è pronto,
  ogni voce è collegata a una ricetta e i prezzi concordati corrispondono al totale. La chat
  mostra le righe, i versamenti e il residuo. Alla conferma `sales.sellPickup` chiude il ritiro
  e registra la vendita insieme (146). I pezzi restano riservati fino alla conferma.
  La vendita ha `collect: 0`. Se manca il saldo, la chat propone «Registra saldo» a parte.
  Per un ordine da preparare o da completare si apre la scheda o la vendita sul sito.
  In modalità POS la chat conferma solo la consegna. La vendita arriva dalla cassa.
- Per `bookings.set_status` il recupero automatico si applica solo alla vendita 146,
  con le stesse righe e la stessa chiave della proposta. Il predicato `idempotent` verifica
  i dati salvati in `payload.applying`. Le proposte di solo cambio di stato restano escluse.
- Prove in `__tests__/pickup-checkout.test.ts` e nei collaudi 51 e 53.
- Verifiche in `__tests__/commercial.test.ts` e nei collaudi 48 e 51 su entrambi i canali.
  Includono il doppio tocco, le modifiche dal sito tra proposta e conferma e i permessi di lettura.

## Semilavorati e allergeni (13 dicembre 2026)

`laboratory.ts` riconosce le consultazioni e le preparazioni nel motore comune. Le quantità e il codice del lotto
restano quelli del messaggio originale anche se Telegram ha la riformulazione attiva. In `catalog.ts` il legame
fra una ricetta e il suo prodotto di magazzino viene da `preparations.product_id`.

- `production.preparations` legge le basi e la scorta utilizzabile oggi. L’offerta «Allergeni del lotto» porta a
  una lettura del registro con il codice mostrato. `takeChoice` la esegue con i permessi di adesso.
- `production.make_preparation` usa il quadro `preparation`. Chiede i campi mancanti, distingue le dosi dalla
  quantità totale ottenuta e passa la chiave della proposta a `makePreparationWithReceipt`. La correzione
  invalida il pulsante precedente. La conferma è riservata a titolare e laboratorio. La ricevuta indica la
  scheda di quel lotto tramite `receipt.next`. La configurazione della base rimane sul sito.
- `production.allergens` legge la dichiarazione della materia prima, l’anteprima di una ricetta o le schede
  storiche dei lotti. Le domande successive sullo stesso lotto conservano i vincoli sulla ricetta e sulla giornata.
  In `laboratory.ts` il nome completo prevale su un frammento dello stesso nome nell’altro catalogo.
  Se una ricetta e un ingrediente hanno lo stesso nome, si chiede quale scheda leggere. Una rettifica
  può indicare entrambi i tipi di scheda. Un codice lotto continua a vincolare la ricerca.
  La stampa è un collegamento al sito solo per il lotto verificato. Mai dedurre allergeni dal nome o dalla ricetta
  corrente di un lotto storico. Si veda [ADR 021](../../docs/adr/021-allergeni.md).
- Prove in `50-laboratorio.itest.ts` nei due canali e `9994-allergeni.spec.ts` nel browser.

## Produzione, banco e lotti: un fatto, una volta (ADR 015 · R4)

`handlers/production.ts`, `handlers/counter.ts`, `handlers/inventory.ts`. Regole da non rompere:

- **Ottenuto, non previsto.** `production.quick_produce` porta al servizio i pezzi **detti** (`obtainedPieces`)
  quando differiscono da dosi × resa; il riepilogo dice «ottenuti 92 su 100 previsti: a banco carico 92» e
  dichiara le dosi effettive, anche frazionarie (130). Per una resa superiore al piano o un numero di pezzi
  che lascia dubbie le dosi, `production_doses` chiede quanto impasto è stato fatto e conserva i pezzi.
  Il collegamento ai consumi effettivi usa la stessa chiave di produzione in chat e sul sito. La proposta porta l'impronta
  della ricetta (`state.recipes`): se cambia, la conferma non applica la versione vecchia (`P0274` nel database).
- **Chiavi derivate.** Più ricette in un messaggio = una proposta, una conferma, una chiave per ricetta
  (`derivedKey(ctx.requestKey, …)`): il recupero ripete solo ciò che manca.
- **Correzioni delle sfornate.** In «3 dosi di brioche, 54 pezzi, anzi 52» l’ultimo numero
  corregge i pezzi. Se dice «anzi 3,5 dosi» cambia solo l’impasto. Con entrambi i valori
  già letti, `preserveOriginal` evita che il modello chieda di nuovo la quantità. In caso di
  ambiguità `production_quantities` chiede i due valori con le unità. Alla conferma, anche
  dal sito, `quickProduce.preview` ferma le vecchie correzioni prive di `correctionUnit`.
- **Contato ≠ scartato ≠ venduto.** `counter.close` porta per riga `counted` e `waste`. «Sono rimaste 7 brioche» è
  una rilevazione (`closing: false`, scarto 0); lo scarto esiste solo se detto («butto», «scarto», «invenduto»…);
  alla chiusura la destinazione non detta si chiede con `counter_destination` («Li butto» / «Li conservo»).
  La differenza fra contato e registrato si mostra come «differenza di conteggio», mai come vendita o scarto.
- **Scarti con chiave.** `counter.waste` (mai oltre il saldo a banco: `blocked` in anteprima, `P0059` nel database)
  e `inventory.waste` (`recordStockExit`: la ricevuta elenca i lotti e la quota «senza lotto»).
- Queste cinque azioni sono `idempotent: true`. Il reso al fornitore non è un'azione del canale: si fa dal sito.

## Passaggi tra Telegram e sito

- Nel piano, «aggiungi una dose» somma una dose alla quantità nella bozza. «In totale» indica
  la quantità finale. Una modifica concorrente richiede un nuovo riepilogo prima del salvataggio.
- Per «chiudo il banco, butto 4 brioche» il messaggio dichiara soltanto lo scarto.
  `counter.close` riceve `counted: null`, rilegge il saldo e mostra quanto rimane.
  Se una vecchia conferma copierebbe lo scarto nel conteggio e cambierebbe anche il saldo
  per rettifica, occorre indicare di nuovo le quantità.
- Un riconteggio completo sostituisce le proposte precedenti della stessa persona per la stessa
  materia prima. Il limite temporale è quello del messaggio originale, anche in caso di riconsegna.
  I menu facoltativi di preventivi e saldi restano in chat e sono esclusi da Attività.
- Le note riportano il canale di apertura della proposta anche dopo la conferma dal sito.
  Con fornitore sconosciuto e righe leggibili, «Conserva DDT» apre una pratica con la foto
  in Ricevimenti. Nessun fornitore viene creato e la merce resta da registrare.
- Per i ritiri, «prima» esclude l’orario indicato ed «entro» lo comprende.
  `bookings.reschedule` modifica solo l’ora dello stesso giorno dopo conferma e verifica
  dello stato e dell’orario precedenti. L’operatore avvisa il cliente.

Le prove dedicate sono in `__integration__`, file da 55 a 58. Le prove 38 e 52 controllano
anche il collegamento dei movimenti ai diversi DDT.

## Letture su costi, spesa e coda; un fatto porta i suoi passi (ADR 015 · R5)

`handlers/insights.ts`, tre **letture** per i tre ruoli. Regole da non rompere:

- **Stessi calcoli del sito.** `costs.recipe_change` usa `reporting/cost-trend` (ricetta di oggi ai prezzi di
  30 giorni fa) e dichiara che è un calcolo; senza un prezzo registrato a quella data risponde «non posso
  confrontarlo», mai una differenza inventata. `purchases.spend` è la spesa degli ordini ricevuti: lo dice, e
  dice che BakeryOS non registra pagamenti. `queue.causes` legge `modules/activity/decision-queue`, lo stesso
  raggruppamento di «Da confermare»: una fonte non letta non diventa «nessuna eccezione».
- **Domande, non racconti.** `asksInsight` (in `interpret.ts`) esenta queste domande dal filtro «racconto» come
  `asksSales`. «è» verbo non divide la frase. «costo», «spesa», «manca» e simili stanno nel `LEXICON`: fuori,
  il correttore li avvicinava ad altre parole («cosa manca?» diventava «cosa manda?»).
- **«Ho sfornato» e il piano (093).** L'anteprima di `production.quick_produce` legge il piano di oggi e dichiara
  come conterà la dose («la conto fra quelle, non in più» / «in più rispetto al piano»); il piano entra
  nell'impronta della proposta (`state.plan`). La regola vera è nel database (`quick_produce`, `plan_line`).
- **«Ne sono uscite 54 invece di 60» (punto 4D).** Senza prodotto, con pezzi detti (`interpret.outputWithoutProduct`:
  l'ottenuto e, se segnato da «invece di / anziché / su / rispetto a / previsti», il previsto) la frase va a
  `production.output_actual`, che riconosce prodotto e dosi dal piano di OGGI: le dosi non ancora registrate che
  danno i pezzi previsti (tutte quelle che restano, o una parte: 60 con 20 a dose = 3 dosi). Una:
  il riepilogo di `quick_produce` (stessa azione di dominio, ingredienti per le dosi indicate, a banco l'ottenuto) più i
  ritiri di oggi con i pezzi usciti (`pickupCoverage` con le dosi registrate) e, se ne mancano, «i N pezzi che
  mancano li assegni tu, nessun cliente viene tolto da solo». Più d'una (fino a 3): si chiede quale; di più o
  nessuna: lo si dice con ciò che resta da registrare. Le dosi già registrate non si propongono di nuovo; la
  conferma ripetuta dice «Già fatto». Prove: `25-turno-meno-lavoro.itest.ts`.
- **Ritiro con cassa POS.** `bookings.set_status` segue `customers/status-path.ts`. Da «Confermato» in poi i
  passi in mezzo si fanno uno dopo l'altro con il servizio del sito e sono scritti nel riepilogo; da «Da
  confermare» non si salta la conferma. Non aggiungere scorciatoie fuori da `CUSTOMER_ORDER_TRANSITIONS`.
- **Intestazione di una ricetta.** «Ricetta» da sola in testa a un foglio è l'intestazione, non il nome.

Il collaudo `15-giornata-completa-r5` svolge in chat **ogni** attività del campione
(`reports/reduction-system/activity-sample.json`) con la persona del ruolo giusto e scrive
`reports/reduction-system/day-simulation.json` (risultato **simulato**, non misura sul campo). Chi aggiunge
un'attività al campione deve aggiungere il suo flusso lì: il collaudo confronta i due elenchi.

## Copertura delle ricette e domande consecutive (6 dicembre 2026)

`production.coverage` risponde a «con gli ingredienti che ho che ricette posso fare?», «mi bastano gli ingredienti
per la crostata?», «che cosa mi manca per 3 infornate di brioche?», «che cosa posso produrre oggi?». È una
**lettura** per i tre ruoli: non apre proposte, non muove nulla. Regole da non rompere:

- **Il confronto avviene dentro BakeryOS.** `production.getRecipeCoverage` → `modules/production/coverage.ts`
  (puro), che riusa `sumRequirements` di `production/requirements.ts` (la stessa somma del fabbisogno del piano,
  `aggregateLiveRequirements`: righe dello stesso ingrediente sommate, stessa conversione di unità) e aggiunge
  solo gli stati che un fabbisogno di piano non distingue. Nessun modello, nessun provider esterno: l'interprete
  resta a regole.
- **Precisione piena, arrotondamento solo nel testo** (copertura e fabbisogno del piano). Fabbisogno, saldo e
  mancanza non si arrotondano nel calcolo: su una scorta in kg 0,4 g sono 0,0004 kg, che a 3 decimali
  diventavano 0 (dose o piano «coperti» a saldo zero). Il rumore dei float non è una mancanza (`QUANTITY_EPS`).
  Il fabbisogno di N dosi è N volte quello di una, anche per frazioni di dose. Il massimo di dosi intere
  è un dato separato. Il testo usa `formatQuantityFull` (`lib/units.ts`): fino a 7
  decimali (4 di `NUMERIC(10,4)` + 3 della conversione g → kg), senza zeri finali e senza «-0» — «servono
  0,0028 kg, in magazzino 0,002 kg → mancano 0,0008 kg». Lo stesso formato vale per ogni misura del sito
  (piano, «Conferma produzione» e ricevuta del piano, ma anche ricette, magazzino, movimenti, lotti, ordini,
  ricevimenti; regola nell'AGENTS.md radice). Anche l'anteprima
  (`modules/production/preflight.ts`) calcola consumi, saldo dopo, lotti e quota senza lotto a precisione piena,
  come la RPC `post_production_items`, che somma in numeric e arrotonda solo salvando il movimento
  (`NUMERIC(10,4)`). `formatQty` (3 decimali) resta per il resto del canale, compresi saldo e «in arrivo» della
  risposta sulle scorte. Saldo (`stockAnswer`, 7 decimali) e atteso degli ordini (`expectedStock`, 4) arrivano
  per intero: il gestore del magazzino (`handlers/inventory.ts`) li riporta al millesimo (`seen`) e decide sullo
  stesso numero che mostra, soglia «più del saldo» dello scarto compresa. Sul saldo esatto lo scarto potrebbe
  rispondere «risultano 0,002 kg, meno dei 0,002 kg», e un atteso sotto il millesimo diventerebbe «in arrivo
  0 kg». Per intero va solo il saldo visto del conteggio (`inventory.count`): `record_inventory_count` lo
  confronta senza tolleranza, e un saldo al millesimo darebbe un falso «saldo cambiato» (P0271).
- **Cinque esiti distinti, mai fusi**: *manca* (saldo ≥ 0 insufficiente, con la quantità), *saldo negativo* (vale
  zero e lo si dice), *saldo mai registrato* (nessuna riga in `inventory_levels` = nessun movimento: «non lo so»,
  non «manca»), *unità non convertibile* (nessun totale parziale), *ricetta incompleta* (senza righe, riga
  illeggibile, dose non positiva: non è «coperta» per assenza di fabbisogno). Un **guasto di lettura** è un
  errore propagato: il motore risponde con il messaggio tecnico, mai con un elenco vuoto.
- **La prima frase separa già i due «no»** (7 dicembre 2026, sera). Senza ricette coperte `noneCovered` sceglie
  la frase dagli stati già calcolati, senza ricalcolare nulla: tutte `short` → «per nessuna delle 3 ricette attive
  ci sono gli ingredienti di una dose intera»; alcune `short` e altre `undetermined`/`incomplete` → «gli
  ingredienti non bastano per una dose intera di 2 ricette su 3 attive; per l'altra non posso dirlo, mancano dei
  dati»; nessuna `short` → «Non posso dirti quali ricette puoi fare: per tutte e 3 le ricette attive mancano dei
  dati per valutarle». Nell'elenco il saldo mai registrato si legge come un dato che manca («Crostata (manca il
  saldo di Zucchero)»), non come un ingrediente che manca. Collaudi: `__tests__/coverage-answer.test.ts`,
  sezioni 4 e 4a di `21-copertura-ricette`.
- **Copertura delle ricette** (`COVERAGE_BASIS`). Per i semilavorati conta solo i lotti validi oggi.
  Per le materie prime sottrae al saldo registrato i lotti già scaduti. La verifica della singola ricetta
  esclude gli impegni dei piani aperti. Piano, simulazione e forno valutano le scadenze alla data richiesta.
  Il giorno di scadenza è compreso. In simulazione si esclude solo il residuo non usato dai piani precedenti.
- **Una ricetta per volta.** Ogni ricetta è confrontata da sola con l'intero saldo; quando due ricette coperte
  usano lo stesso ingrediente la risposta lo dichiara (`sharedStock`), e dice se insieme ci stanno.
- **Letture paginate, niente `.in()` lungo** (`production/repository.getCoverageData`): una lettura troncata
  farebbe dire «saldo sconosciuto» a torto.
- **Dosi**: «dose/dosi» è la dose di ricetta (`batch_count`). I pezzi diventano dosi intere con `toBatches` (lo
  stesso del piano); senza i pezzi per dose a catalogo si chiede, in chiaro. Chi scrive o dice «infornate» viene
  letto come dosi, ma nei testi «infornata» è solo il carico del forno (099): lo controlla
  `lib/__tests__/lexicon-dose.test.ts`, che ammette la parola solo nel forno e nel parser.
- **Ambiguità senza pulsanti.** Un nome ambiguo («i cornetti») o una ricetta non detta producono una domanda in
  testo (`askFor` → esito `unknown` con `topic`), non `doubt()`: quella inserirebbe una proposta.
- `asksCoverage` esenta queste domande dai filtri «ipotesi» e «negazione» («che ricette **potrei** fare?»,
  «**non** so se mi bastano…»); il passato resta un racconto. «cosa posso fare?» da solo resta l'aiuto.
  «domani possiamo fare 40 brioche» (senza domanda, con data e quantità) resta un piano da confermare.

**Il filo delle domande consecutive** («E per la crostata?», «e per 3 infornate?», «e domani?», «perché il costo
di questa ricetta è salito?»). Dopo una consultazione il motore scrive sull'evento stesso
(`whatsapp_events.transcript.topic`) **solo** l'id dell'azione, i suoi parametri (id, date, numeri) e la persona:
nessun nome, nessuna quantità di magazzino, nessun testo. `previousTopic` lo rilegge per il messaggio
**immediatamente** successivo della stessa chat e lo scarta se: è passato più di `TOPIC_TTL_MS` (10 minuti),
collegamento, organizzazione o persona non coincidono, l'azione non è una lettura del registro ammessa al ruolo
di adesso. L'interprete (`followUp`) lo usa solo per una frase **ellittica** (nomi a catalogo, quantità, date e
parole di raccordo) che comincia con «e/invece/per…» — o che risponde a una domanda appena fatta (`asked`) — e
ogni id ripreso deve stare nel catalogo di adesso. Il risultato è sempre una nuova **lettura** che passa da
`runRead` (schema, ruolo, RLS): il filo non conferma, non riapre e non crea scritture. Senza filo la domanda
ellittica riceve «scrivimela per intero», non una proposta. Le proposte aperte che aspettano un dato hanno la
precedenza (`answer` viene prima dell'interprete). Nessuna migrazione: `transcript` è la colonna jsonb che c'era.

## Piano dalle scorte e pezzi per dose

`plan-guide.ts` distingue la richiesta di preparare un piano dalla consultazione.
Il numero di prodotti diversi resta nel quadro `plan.stockCount`. La prima proposta
usa una dose per ricetta. `production.suggestStockPlan` considera anche gli ingredienti
comuni, le scadenze e le dosi residue della bozza e dei piani precedenti.
`production.plan_set` controlla le stesse righe e le disponibilità aggiornate ad ogni
conferma, anche dal sito. Cambiare prodotti o dosi invalida il riepilogo precedente.
Salvare il piano lascia ferme le giacenze.

`plan-names.ts` chiede conferma per un nome incompleto. `recipes.import` distingue
le porzioni dai pezzi per dose. `recipes.set_yield` completa solo la resa mancante,
previa conferma. Se la domanda nasce da un piano, dopo il salvataggio si ricalcolano
le dosi e si richiede una conferma distinta. Dopo la conferma dal sito si può scrivere
«Riprendi piano» nella chat di origine. Prove di integrazione 60, 61 e 62.

## Simulazione del piano di un giorno (7 dicembre 2026, prototipo `proto/cosa-produrre-domani`)

«Per domani riesco a fare 60 brioche e 3 crostate?» → `production.plan_check` (scrittura: alla conferma salva il
piano in bozza). Con un giorno futuro e 1–5 ricette con quantità l'interprete sceglie questa strada; senza
giorno resta `production.coverage`, «domani facciamo …» resta `production.plan_set`. Regole:

- **Calcolo dentro BakeryOS, zero AI.** `production.loadSimulationWorld` legge con la sessione di chi chiede
  (piano del giorno, altri piani aperti, ricette, saldi registrati, ordini aperti); `modules/production/simulation.ts`
  (puro, usato anche dalla pagina) somma il fabbisogno congiunto con `sumRequirements`, calcola quante dosi di una
  riga stanno nel saldo tenendo ferme le altre (`QUANTITY_EPS`) e scrive le frasi per chat e app.
- **Ciò che non prova resta detto**: merce in arrivo mostrata a parte e mai sommata al saldo, saldi mai registrati
  «sconosciuti» (non zero), consumo degli altri piani, rese di sola simulazione, forno e personale.
- **Resa mancante**: si chiede solo «Quante brioche ottieni da una dose?» (`pending.field = 'recipe_yield'`); la
  risposta vale per la simulazione (`yieldOverride`), la ricetta non cambia; giorno e altre righe restano.
- **Bozza già presente**: anteprima `choose` «Sostituiscono / Si aggiungono»; le righe salvate sono assolute e
  l'impronta (`state.world`) contiene la bozza com'era: una seconda conferma non somma due volte.
- **Pulsanti** (`render.simulationMessage`, tre al massimo, 20 caratteri): se manca qualcosa e c'è un suggerimento
  che sta in 20 caratteri, il primo è il suggerimento («Usa 2 crostate», verbo `fit`), poi «Vedi il calcolo», «Apri
  nell'app»; senza suggerimento «Modifica quantità» al suo posto; se basta, il primo salva («Salva piano»).
- **Un tocco applica il suggerimento (punto 4A).** `fit` fa la stessa correzione di «Modifica quantità» → «2 crostate»
  (`amendFrame` sulla prima risposta pronta, `fixOptions[0]`) con i dati di adesso: proposta nuova, la vecchia è
  superata; nulla si salva. Il salvataggio resta il suo tocco.
- **«Salva in bozza» (punto 4B).** Con qualcosa da coprire il salvataggio si chiama «Salva in bozza» (`saveLabel`, chat
  e app), il conto finisce con «Restano da coprire 250 g di burro.» (`shortText`) e la ricevuta dice l'effetto: piano
  in bozza, magazzino fermo, nessun ordine preparato; preparare un ordine in bozza dal piano e inviarlo sono passi a
  parte. «Vedi il calcolo» offre «Salva in bozza», «Modifica quantità», «Apri nell'app».
- **Stessa riga per chat e app**: «Apri nell'app» porta a `/production/simula?proposta=<id>`; ogni correzione nella
  pagina è una revisione nuova della stessa proposta (`origin: 'site'`) e un pulsante vecchio della chat risponde
  «Questa simulazione è stata cambiata nell'app…» con la versione di adesso. Una simulazione nata nell'app diventa una
  riga della stessa tabella senza chat (098, sezione sotto).
- **Sola lettura**: il viewer riceve `production.simulate` (stessa risposta, nessun salvataggio).

## Bozza nei due sensi: app → chat con «riprendi» (7 dicembre 2026, migration 098)

Una sola bozza per la simulazione del piano, che sia nata in chat o nell'app: la riga di `whatsapp_proposals`
(proprietario, organizzazione, revisione, scadenza, esito, impronta). Scelta motivata: `work_drafts` (ADR 011) non ha
revisione né esito e serve ai moduli del piano e dell'import; la proposta del canale li ha già, con la presa in carico
condivisa (`settle.ts`). La 098 rende `link_id` facoltativo **solo** per `kind = 'write'` (vincolo
`whatsapp_proposals_app_draft_write`); la revoca (`whatsapp_close_links`) tocca solo le righe di quella chat.

- **Nascita mai a una lettura**: `site-simulation.startAppSimulation` la chiama la pagina alla prima correzione (chi
  scrive), al salvataggio o a «Continua in chat». Chiave di richiesta della pagina = `request_key` della riga (doppio
  tocco → stessa riga); impronta dei dati visti (`seen`) confrontata con `state.world`, altrimenti «è cambiato
  qualcosa» e nessuna riga. Una bozza aperta per persona, azione e giorno (`findOpenAppDraft`): un secondo dispositivo
  la riprende con una revisione nuova, il primo riceve `changed`. Tetto 5 (`APP_DRAFT_CAP`): le più vecchie
  `superseded`. Scadenza 12 ore (`APP_DRAFT_TTL_MS`); in chat torna quella della chat (30 minuti).
- **Indirizzo**: dopo la nascita la pagina diventa `/production/simula?proposta=<id>` (`history.replaceState`, nessuna
  navigazione); `ownSimulation` la fa leggere solo a chi l'ha aperta, nella sua organizzazione (altrimenti 404).
- **Una sola conferma**: `saveAppSimulation` = nascita (o riuso) della riga + `confirmFromSite` → `settleProposal`, come
  il pulsante in chat. Un rifiuto (ruolo cambiato) è l'esito della riga (`failed`), nulla è scritto.
- **«riprendi»** (`engine.resumeDraft`, `RESUME_WORDS`; «riprendi sabato», «riprendi 10/12» filtrano il giorno):
  elenca le bozze della stessa persona e organizzazione senza chat o già in questa chat (`listResumableDrafts`), rilegge
  con il ruolo di adesso (`previewWrite`: chi consulta riceve il rifiuto e la bozza resta com'è), la lega alla chat con
  un aggiornamento condizionato (`link_id is null`, revisione) e la mostra con `showPrepared` su una revisione nuova.
  Scaduta: lo dice (`findLatestAppDraft`). Più bozze: riprende la più recente e nomina le altre.
- **Ritrovarla**: in Oggi (`TomorrowCard`, «Simulazione lasciata aperta… Riprendi», `myOpenSimulation`) e in «Da
  confermare» (`SiteProposal.where = 'app'`, «Bozza aperta nell'app»). «Continua in chat» compare solo a chi ha
  collegato la propria chat (`readChannel`); senza Telegram la pagina funziona uguale.
- **Collaudo**: `__integration__/24-bozza-app-telegram.itest.ts` (interruzione, due dispositivi, revisione superata,
  doppio tocco, scadenza, cambio di ruolo, collegamento revocato, viewer, collega, senza Telegram, altra pasticceria,
  tetto) e `supabase/tests/app_drafts_without_link.test.sql`.

## Agente nel sito: lo stesso agente di Telegram (10 dicembre 2026, migration 101, ADR 019)

«Chiedi all'agente» (`components/agent/AgentEntry.tsx`) apre in ogni pagina la **conversazione** con l'agente
(`AgentChat.tsx`): campo libero sempre disponibile, risposte e domande di chiarimento, pulsanti di scelta, conferma,
correzione e annullamento, foto, PDF e vocali, riepiloghi ed esiti. Non è un secondo agente: `web.ts` è un
**adattatore** del motore, come `telegram-updates.ts`. Interprete, registro, handler, lettura dei media, conferma
(`settle.ts`) e contabilità sono quelli della chat; chi aggiunge un'operazione al registro la trova anche qui senza
toccare `web.ts`. Dal 7 al 10 dicembre il pannello aveva solo domande predefinite (`site-agent.ts`, sola lettura):
quel limite è superato; le domande restano come **scorciatoie**.

| Cosa | Come |
|---|---|
| Identità | `requireSession()` → utente, pasticceria e ruolo **del momento**. Nessun numero, codice o collegamento a Telegram. `ensureWebLink` apre (o ritrova) il collegamento `channel='web'`, `wa_user_id='web:<utente>'`: il vincolo della 101 impedisce un'identità web diversa dal proprietario della riga. Il browser non manda mai utente, pasticceria o ruolo |
| Ruoli e divieti | Gli stessi della chat: registro (`roles`), `runAsMember` (RLS con il JWT della persona), `recipientGate` prima di ogni risposta, due divieti per chiunque. Chi è rimosso dalla squadra non ha più sessione; un `web` resta escluso dall'elenco dei collegamenti della squadra (`identity/team.ts`) e dalle RPC `channel_link_*` |
| Messaggio | `sendWebMessage` / `uploadWebMedia`: **prima** `acquireInbound` (wamid `web:<utente>:<chiave del client>`), poi l'elaborazione. Testo e tocchi nella stessa richiesta; foto, PDF e vocali dopo la risposta (`after()`), con il pannello che rilegge ogni 2,5 s finché c'è lavoro |
| Conversazione | Nessuna tabella nuova: `whatsapp_events` del collegamento (`acquired` = ciò che la persona ha mandato, `reply` = ciò che l'agente ha risposto, salvata **prima** della consegna). `listThreadEvents` → `threadMessages` (puro). Il trasporto `send` è un no-op: nulla viene inoltrato a Telegram o WhatsApp |
| Privata | Si legge solo il collegamento della sessione. Le proposte aperte in **altri** canali della stessa persona non entrano nella conversazione: il pannello dice quante sono e rimanda a «Da confermare», dove la riga è la stessa (nessuna copia) |
| Doppio invio, risposta persa | La chiave del client (uuid) viaggia con il messaggio e resta nella coda locale del dispositivo (`bos-agent-outbox-v2:<impronta dell'utente>`): un ritentativo usa la stessa chiave → `acquireInbound` lo riconosce e restituisce la conversazione. Un file già acquisito non viene sostituito dal ritentativo (`upsert:false`, controllo su `getEventByWamid`) |
| Conferma da due superfici | `claimProposal` in `settle.ts`: un solo effetto fra pannello, Telegram e «Da confermare» (collaudi 42 e 9991·A7) |
| Errori senza riscrivere | Un errore non fa nascere un'operazione nuova. **Prima di acquisire** (rete, troppi messaggi, tetto dei file): nessun evento e nessun file; testo e allegato restano nel dispositivo (`localStorage` + IndexedDB) e ripartono con la stessa chiave. **Evento concluso senza risultato** (`repository.isRetryable`: `failed`, oppure file non letto per `errore_tecnico`): «Riprova» → `retryWebMessage` → `engine.retryConcluded` riapre **lo stesso evento** e passa da `reprocess` (se una sua proposta è già confermata non rilegge nulla). Errore permanente del contenuto: nessuna ripresa. Tabella dei casi in `docs/agent-web-operations.md` |
| Esito definitivo | Dopo un doppio tocco o una conferma concorrente la risposta dice solo «la sto eseguendo»: `readThread` legge le proposte confermate dai tocchi della conversazione e `threadMessages` appende l'esito della **stessa** proposta (`WebMessage.outcome`: fatto con la ricevuta salvata, non riuscito, non verificabile, ancora in corso → il pannello rilegge). Conferma ferma oltre `INTERRUPTED_AFTER_MS`: il pannello chiede `verifyWebOutcome` → `confirmFromSite` → `recoverProposal` (stessa `request_key`, ruolo di adesso); non conferma mai una proposta aperta. Esito incerto: mai «riprova» |
| Limiti | Prima di acquisire **e prima di salvare il file**: 20 messaggi al minuto per conversazione, 60 file nelle 24 ore per persona (`WEB_MEDIA_PER_DAY`), foto oltre 8 MB e vocali oltre 4 MB rifiutati. Un invio rifiutato non lascia né evento né oggetto nel deposito |
| Recupero | `sweepWeb` (prefisso `web:`): eventi acquisiti e fermi oltre `WEB_LEASE_MS` ripartono dal database (testo, tocco e giorno stanno in `acquired`; il file nel bucket). Parte da `instrumentation.ts` ogni minuto e, senza attendere, all'apertura del pannello. Nessun lavoro vive solo nel browser o in un task del processo |
| File | Bucket privato `agent-media` (101), nessuna policy: solo service role. Stessa validazione dei caricamenti del sito (`prepareUpload`: firma dei byte, 10 MB). Vocali: Ogg/Opus com'è; WebM/Opus (Chrome, Edge, Safari recenti) **rimesso in Ogg senza ricodifica** (`webm-opus.ts`), così al lettore arriva lo stesso formato di Telegram |
| Parole | `forSite` (solo presentazione): «da WhatsApp» → «dalla chat con l'agente». Indirizzi del sito nelle risposte → collegamenti interni («Apri nel sito») |

**Giorno della pagina.** Da «Domani» il pannello mostra il giorno e passa `{ page: 'domani', day }`. Il server lo
**verifica** (`checkContextDay`: deve essere il domani di Europe/Rome adesso): se la pagina è rimasta aperta oltre
la mezzanotte risponde `day_changed`, **non acquisisce nulla** e il pannello chiede di ricaricare; nessuna proposta
viene spostata in silenzio su un altro giorno. Il giorno valido arriva all'interprete come `defaultDay` e vale solo
dove la frase non ne nomina uno e solo per ciò che si pianifica (`planDay`: simulazione, fabbisogno, ritiri, piano,
forno, scelta «piano o sfornate», completamento). Dal dettaglio `{ page: 'piano', day, planId }` il server
rilegge la data con la sessione dell'utente. Il completamento futuro è bloccato anche in SQL (130).
Vendite, registrazioni rapide di sfornate e conteggi restano a oggi.
Una data scritta prevale sempre. Il contesto aiuta e non recinta: «quanto burro mi resta?» da «Domani» risponde.
Al modello (Claude, MiMo) non arriva né il giorno della pagina né l'identità.

**Scheda «Domani»** (`TomorrowCard`): tolti l'etichetta «Cosa riesco a produrre?», il campo, «Verifica» e il modulo
verso `/production/simula`. Restano titolo e data, stato del piano, bozze e simulazioni lasciate aperte, e «Chiedi
all'agente» come unica voce conversazionale: «Per domani riesco a fare 60 brioche e 3 crostate?» si scrive lì. Il
motore di simulazione e la pagina `/production/simula` restano (collegamenti dalla chat, «Riprendi»).

**Altre pagine** (piano, ricevimento con ordine, Banco): le domande con risposta strutturata di `site-agent.ts`
(«Verifica cosa manca», «Confronta con l'ordine», «Prossimi ritiri») restano sopra la conversazione, con i loro
collegamenti alle pagine; sotto c'è lo stesso campo libero.

| Pagina | Scorciatoia | Risposta |
|---|---|---|
| Oggi (scheda Domani) | Verifica i ritiri di domani · Verifica cosa manca nel piano | messaggio scritto nella conversazione (`bookings.coverage`, `production.plan_check`) |
| Produzione › piano | Verifica cosa manca (bozza) · Registra la sfornata | `site-agent.ts` (`production.simulate`) · flusso esistente (`#plan-atto`) |
| Ricevimento con ordine | Confronta con l'ordine | `site-agent.ts`: ordinato / arrivato / residuo per riga |
| Produzione | Semilavorati disponibili · Allergeni e lotti di oggi · Registra semilavorato | Conversazione, carico solo con conferma |
| Ricette e Ingredienti | Allergeni e tracce | Richiesta predefinita con l’id della scheda, `production.allergens` |
| Banco | Prossimi ritiri · Allergeni e lotti di oggi | `bookings.coverage` di oggi e scorciatoia della conversazione |

**Carico della pagina**: `AgentChat` è un import dinamico; conversazione, collegamento e sweep partono alla prima
apertura del pannello. Aprire Oggi non legge eventi, catalogo o file dell'agente (collaudo 9991·A1).

**Parità**: [`docs/agent-parity-matrix.md`](../../docs/agent-parity-matrix.md), generata dal registro e dalle prove
(`99-matrice-parita.itest.ts`). `CHANNEL_UNDER_TEST=web` fa passare l'intera suite d'integrazione dall'adattatore
del sito (`WebChat` in `world.ts`).

## Ritiri di domani coperti dal piano (7 dicembre 2026, `proto/cosa-produrre-domani`)

«Ho coperto tutti i ritiri di domani mattina?» → `bookings.coverage` (consultazione, servizio
`production.getPickupCoverage`). La ripartizione è UNA, pura, in `modules/production/pickup-coverage.ts` e la usano
chat, pagina Ritiri per giorno e simulazione del piano. Regole:

- **Pezzi disponibili oggi**. Il saldo del banco incorpora riporti, movimenti, scarti e vendite. La copertura
  riserva i pezzi dei ritiri aperti e tiene conto delle consegne senza vendita. Il piano aggiunge alla
  previsione solo le dosi ancora da sfornare. Una sfornata con resa zero lascia il carico a zero. Negli altri
  giorni si parte dai pezzi caricati dal piano. La 131 applica lo stesso calcolo a preventivi e prenotazioni.
- **Stati distinti**: pianificate · prodotte · destinate ai ritiri (da confermare) · pronte · ritirate. Il piano salvato
  non tocca le prenotazioni; annullate dette e non contate; ritiri parziali non registrabili, detto nella risposta.
- **Fascia**: «mattina» = fino alle 12 (`MORNING_UNTIL`, detto nella risposta); «entro le 9», «fino alle 9:30», «prima
  delle 10» (esclusivo) la restringono (`untilOf` in `interpret.ts`).
- **Consultazione con offerte** (`ReadAnswer` in `contract.ts`): la risposta resta una lettura; i pulsanti portano ad
  ALTRE azioni del registro, ognuna con anteprima e conferma sue («Simula 1 dose in più» → `production.plan_check` con il
  piano intero in dosi assolute e `existing: 'replace'`). Il motore non mostra pulsanti verso scritture non ammesse al
  ruolo; la simulazione scelta dal viewer diventa `production.simulate`.
- **Voce scritta a mano senza ricetta**: contata a parte («Non contata: … non è collegata a una ricetta»), il resto
  calcolato; l'unica domanda è «È Brioche» → `bookings.assign_recipe` («Collega», owner e baker; ripetibile:
  `setItemRecipe` 'set' | 'same' | 'other'). La ricevuta porta `next` (`Receipt.next`, solo consultazioni): subito dopo
  arrivano i ritiri ricalcolati con i loro pulsanti, senza riscrivere la domanda; il «Già fatto» non lo ripete.
- **Pulsanti a 20 caratteri**: «Simula 1 dose in più», «Simula 2 dosi in più», oltre 9 «Simula +N dosi».

## Forno per le 7:30 (7 dicembre 2026, migration 099, `proto/cosa-produrre-domani`)

«Riesco a consegnare le brioche di domani per le 7:30?» → `production.oven_check` (consultazione, `handlers/oven.ts`).
Una ricetta e un forno alla volta; il calcolo è puro in `modules/production/oven-schedule.ts` (istanti e `now`
iniettato; Europe/Rome solo per leggere e scrivere gli orari, ora legale compresa).

- **Riconoscimento** (`ovenAsk` in `interpret.ts`): «riesco / faccio in tempo / saranno pronte» + consegnare, pronte,
  sfornare, infornare, cuocere, fare, produrre, preparare + un orario («per le / entro le / alle 7:30», «7.30»). Senza
  orario resta la copertura degli ingredienti («Per domani riesco a fare 60 brioche?» → `plan_check`); con prenot-,
  ordin-, fornitore, DDT, fattura, documento o ricevimento non è il forno. Più ricette → si chiede una alla volta.
- **Dati espliciti del laboratorio** (099, scritti solo da `save_oven_profile`): `recipe_oven_profiles` (pezzi per
  infornata, minuti di preparazione, riposo o lievitazione, cottura; NULL = non dichiarato, 0 = nessuno),
  `production_resources` (il forno e le infornate che cuoce insieme), `resource_occupations` (occupazioni già
  pianificate, in istanti). Pezzi: detti (in pezzi o in dosi), altrimenti il piano del giorno, e la risposta dice la
  fonte. Giorno: detto, altrimenti oggi se l'ora non è passata, altrimenti domani.
- **Conto a ritroso dal ritiro**: infornate = ⌈pezzi / pezzi per infornata⌉, giri = ⌈infornate / capacità⌉, piazzati
  dall'ultimo all'indietro saltando le occupazioni; preparazione e riposo una volta per tutte le infornate. Orario
  limite = inizio della preparazione; se è già passato, «no» con la prima alternativa calcolabile (iniziando adesso,
  in avanti con le stesse occupazioni, anche quelle dopo l'ora chiesta: si leggono la settimana prima e quella dopo).
  Un avvio in un giorno precedente è detto («il giorno prima del ritiro», «2 giorni prima del ritiro»).
- **Risposta**: ingredienti (la simulazione del giorno di `plan_check`, su una riga a sé) e orario su righe distinte,
  poi infornate e giri, il conto a ritroso, le occupazioni sovrapposte con l'anticipo, il limite dei semilavorati e
  «È una simulazione: non prenoto il forno e non prometto la consegna al cliente.» Nessuna scrittura.
- **Un dato mancante si chiede da una consultazione** (`ReadAnswer.ask` → `askFrame` → domanda `oven_value` →
  `answerPending` → la stessa consultazione con `given`) e «vale solo per questa simulazione». Durate in parole
  (`minutesOf`: «90», «1h30», «un'ora e mezza», «mezz'ora», «2 ore», «0 / nessuna»). Con un dato detto arriva il
  pulsante «Salva per il futuro» → `production.oven_profile_save`: anteprima con «finora: …», conferma, profilo
  ricontrollato (riepilogo superato se cambia), owner e baker, idempotente. Il viewer non vede il pulsante.
- Prove: `27-forno-per-le-730.itest.ts` (Telegram, anche l'avvio da zero: nessun forno, cinque domande, un
  salvataggio), `28-turno-intero.itest.ts` (banco viewer, titolare, laboratorio baker), `__tests__/oven-interpret.test.ts`,
  `production/__tests__/oven-schedule.test.ts` (quattro fusi), `supabase/tests/oven_schedule.test.sql`; misure P5 in
  `e2e/measure/turno-paths.spec.ts`.

## Consultazioni trasversali, rimandi al sito e rifiuti (6 dicembre 2026)

L'inventario `reports/agent-chat/inventory.json` mette a confronto la chat con le funzioni che ogni ruolo usa
sul sito: per ogni domanda dice dove arriva (`chat`, `partial`, `site_only`, `not_recorded`, `refused`,
`explained`, `courtesy`, `help`, `not_covered`), che cosa fa l'interprete (firme di
`__tests__/outcome-signature.ts`) e che cosa faceva al commit 70408e6 (`before`, misura di partenza: non si
aggiorna). `__tests__/chat-inventory.test.ts` lo tiene vero; il collaudo 22 fa passare ogni consultazione dal
motore con dati locali (titolare e viewer) e dalla route Telegram. **Il campione delle 44 attività
(`reports/reduction-system/activity-sample.json`) non si tocca.**

- **Quattro letture** in `handlers/lookup.ts`, per i tre ruoli, sui servizi che alimentano le pagine del sito:
  `recipes.view` (`getRecipe` / `listRecipes(true)`), `catalog.ingredient_info` (`getIngredient` +
  `getPriceOrigins`), `inventory.movements` (`listMovements`, al più 500 per lettura: oltre, la risposta dice
  che i totali sono parziali; periodo non detto = ultimi 7 giorni, dichiarato), `costs.recipe_margin`
  (`getRecipeCost` / `getRecipeCosts`). Un id che la sessione non legge (altra pasticceria) dà «non trovo»,
  mai un guasto; un guasto vero resta un guasto (messaggio tecnico).
- **Le regole dell'interprete** che le raggiungono stanno in `consult()` e girano **dopo** la guida e **prima**
  delle regole su ordini, arrivi e banco: non devono mai produrre una proposta. Una registrazione con quantità
  («ho buttato 2 kg di burro») resta una registrazione; «ho usato 2 kg di burro» riceve la spiegazione (il
  consumo lo scala la produzione), non la scelta conteggio/arrivo. Il banco è quello di **oggi**: una domanda su
  un altro periodo non riceve il banco di oggi.
- **`guide.ts`**: `REFUSALS` (storico, esportazione in blocco, accesso libero) valgono per chiunque e passano da
  `forbidden()`; le risposte sono in `FORBIDDEN_REPLY`. `GUIDE` ha voci `early` (prima delle regole: modifiche
  di anagrafica, esportazioni, storno, dati non registrati) e `late` (solo se nessuna regola ha riconosciuto la
  frase: settimana tipo, elenchi delle anagrafiche, valore del magazzino). `unless` e `notWithQuantity`
  impediscono a una voce di rubare un'operazione («applica i prezzi della **fattura**», «prenota… **ha già
  pagato**»). Una **domanda** sul passato che ha una voce di guida riceve la guida, non «è un racconto».
  Ogni voce ha esempi: `guide.test.ts` li fa passare dall'interprete vero, insieme a frasi che nessuna voce deve
  rubare.
- Le voci `site.allergens` e `site.preparations` rimandano al sito per le modifiche delle schede e della configurazione della base. La voce `none.nutrition` riguarda i valori nutrizionali.
- **Dipendenze**: dopo un rifiuto di `REFUSALS`, una frase che lo riprende («registrala di nuovo», «poi
  mandala») diventa `ignored: dependent`; una richiesta indipendente resta una proposta da confermare.
- **Filo**: oltre a copertura, giacenza e costi, la domanda successiva vale per `recipes.view`,
  `costs.recipe_margin`, `catalog.ingredient_info` e `inventory.movements` (stesso periodo e tipo, altro
  ingrediente). «e chi me lo fornisce?» senza un ingrediente da riprendere chiede quale, in testo.
- **Domande su «chi»**: «chi ha ordinato / prenotato / ritirato la torta?» sono prenotazioni (`bookings.query`),
  mai un ordine al fornitore o una prenotazione nuova; «chi ha scaricato il burro?» riceve la guida `site.who`
  (BakeryOS registra l'autore, ma il sito lo mostra solo come «da te» o «da un altro utente»). In `interpret()`
  `WHO_DID` fa da rete: una domanda «chi ha + participio» che una regola trasformerebbe in proposta diventa lo
  stato degli ordini (se parla di un ordine) o la guida `site.who`. Il banco dei giorni passati
  (`site.counter_history`) non ha un riepilogo per periodo: la risposta indica la scheda del prodotto finito in
  Magazzino (ultimi movimenti) e la «Rimanenza teorica» del piano completato.
- **Cortesia**: «grazie», «buongiorno» ricevono una risposta breve; accanto a una richiesta si tace.

Per aggiungere una domanda all'inventario: un caso con `said`, i ruoli del sito, lo stato, le firme attese e
`before` (l'esito al commit di partenza, se misurabile; altrimenti `help` solo se verificato). Un caso
`not_covered` ha sempre la sua `note`.

## Dal canale al sito

Le conferme passano dai servizi di dominio. «Stato del turno» legge lo stesso riepilogo di Oggi
(`reporting/shift-service.readShift`). Oggi, Banco e Da confermare aperti rileggono i dati quando cambia
l’impronta della giornata (`reporting/pulse-service.getHomePulse`, vedi `app/AGENTS.md`).
`work-service.myWork` limita le domande aperte e le ultime cinque ricevute alla persona e all’organizzazione.
«Ultima ricevuta» e «Ultime ricevute» permettono di consultarle in chat. Le vendite dei ritiri da verificare
in regime manuale sono invece visibili ai colleghi. Al ritiro il sito e la chat distinguono la vendita
dall’eventuale saldo da incassare.
In caso di errore transitorio durante una conferma ripetibile, `confirmFromSite` restituisce `pending`.
Mantenere disponibile «Verifica l’esito» sulla stessa proposta, con la chiave originale.
Vedi i collaudi 11 e 53 in `__integration__`.
Vale anche il verso opposto: una proposta aperta in chat è **la stessa riga** che il sito mostra in
«Da confermare» a chi l'ha aperta (`site.listMyProposals`). Confermarla lì usa `settle.ts` con la sessione
del sito e la chiave della proposta: il pulsante in chat risponde poi «Già fatto, non lo ripeto» con la
ricevuta di allora. Se nel frattempo il gestionale è cambiato, la riga torna aperta con una revisione
nuova e il riepilogo aggiornato; i pulsanti vecchi (chat e sito) non valgono più. Limite: il file
originale di una foto resta nella chat, quindi le azioni che lo riallegano si confermano da lì.
`access.ts` (puro, testato) decide quale accesso al canale mostrare sulla home: mai un canale che in
questo ambiente non c'è.

## Ordini ai fornitori collegati a BakeryOs

Un fornitore dell'anagrafica può essere «di carta» (email, portale, manuale) o **collegato a BakeryOs**
(`lib/supplier-channel.ts`: `supplier_org_id` + connessione attiva). Il canale li tratta in due modi:

- **Non collegato**: «Prepara / Ordina …» è una bozza (`orders.draft_create`), «Invia» la manda (`orders.send`).
- **Collegato**: la stessa frase diventa `orders.shared_place` (lo decide `frames.ts` dal catalogo, non
  l'interprete). Non c'è bozza: alla conferma l'ordine arriva al fornitore, con lo stesso servizio del sito
  (`marketplace.placeOrder` → `place_marketplace_order`, idempotente sulla chiave della proposta).
  `orders.draft_create` e `orders.send` su un collegato rispondono spiegando la differenza, non scrivono.
- **Voci e prezzi sono del fornitore.** Il titolare nomina i propri ingredienti; `shared-order.ts` (puro,
  testato) li porta sul catalogo condiviso: nome uguale, oppure **una sola** voce che contiene tutte le parole
  dette (dichiarata nel riepilogo: «hai scritto «Burro»»). Più voci possibili, nessuna voce, unità non
  convertibile: la riga resta fuori e il motivo viene detto; con altre righe valide il titolare sceglie
  «Ordina il resto». Mai una scelta per somiglianza, mai una riga saltata in silenzio. Il totale si mostra
  solo se ogni riga ha un prezzo a listino.
- Se il fornitore cambia voce o prezzo fra riepilogo e conferma l'impronta cambia e l'ordine non parte.
- Stato e annullo conoscono anche questi ordini (`orders.status`, `orders.cancel`): si annulla solo finché
  il fornitore non ha accettato, come dal sito.
- **Resta vietato** collegare un fornitore, crearne uno o cambiarne il catalogo: `orders.shared_place`
  scrive solo `marketplace_orders` e le sue righe. Un prodotto che esiste solo nel catalogo del fornitore
  (non fra gli ingredienti della pasticceria) dalla chat non si può nominare: si ordina dal sito.

Collaudi: `__tests__/shared-order.test.ts`, `__integration__/10-ordini-collegati.itest.ts`, e2e `86` T7.

### Arrivi su ordine condiviso (144 e 145)

Le domande sugli ordini e sui ricevimenti leggono `listSharedReceiptOrders`. Una quantità dettata,
un DDT e una fattura possono riferirsi anche a un ordine che il fornitore non ha ancora aggiornato.
`handlers/shared-arrival.ts` mostra la scelta tra ordine condiviso, ordine esterno compatibile
e acquisto a parte. Quest’ultima voce resta disponibile anche se l’ordine condiviso è già preparato.
«È arrivato tutto» usa il solo residuo.

La conferma `receipts.prepare_shared` prepara l’ordine con i collegamenti mostrati, senza caricare
le scorte. Il motore conserva il riferimento alla foto e riprende la richiesta originale per
l’anteprima del carico. Se manca un collegamento o esiste un carico libero recente, si apre la scheda
dell’ordine. «Ricontrolla» legge di nuovo le quantità e si ferma se nel frattempo la consegna è
stata collegata. I DDT successivi restano sullo stesso ordine. Per una fattura con DDT richiamato
o ricevimento già aperto si controlla prima il ricevimento nell’app.

Prove in `__tests__/shared-arrival.test.ts` e `__integration__/85-ricevimento-condiviso.itest.ts`.

## Telegram: produzione e banco di prova

Dal 2026-12-05 (ADR 017) il bot attuale serve la **produzione** sul dominio pubblico; il **banco di prova**
locale resta per i collaudi, con un altro bot. Lo stato lo decide SOLO l'ambiente, con un solo lettore:
`readTelegramChannel(env)` → `production | bench | incomplete | off`, usato da route, Impostazioni, home
(`read-channel.ts`) e azioni del sito. Regole:

- **Produzione** solo con `TELEGRAM_CHANNEL=production` e configurazione completa (token, segreto del webhook
  di 32–256 caratteri, `TELEGRAM_BOT_USERNAME`, `SUPABASE_JWT_SECRET`, service role, URL e anon). Flag
  presente ma qualcosa manca, valore diverso da `production` o banco acceso insieme → `incomplete`: la route
  risponde 503 e non elabora, mai il banco e mai il pilota; Impostazioni lo dice senza dettagli (i NOMI delle
  variabili solo nei log). Su Railway solo l'API ufficiale. Non allentare: un controllo tolto qui accende il canale vero.
- **Banco** (`readTelegramBenchConfig`): `TELEGRAM_TEST_ENGINE=1`, Supabase su `127.0.0.1`/`localhost`,
  nessuna variabile `RAILWAY_*`. Le variabili del banco non accendono mai la produzione.
- Per aprire da Telegram i piani e le proposte, impostare `NEXT_PUBLIC_APP_URL` sul dominio
  HTTPS pubblico del servizio. Dopo il rilascio, «Fammi vedere il piano di ieri» mostra il
  collegamento se esiste un piano. La prova è di sola lettura.
- La **route** verifica il segreto prima di leggere il corpo (403). **Testo e pulsanti** si elaborano PRIMA di
  rispondere e l'esito di `handleInbound` (`InboundOutcome`) decide: `handled` → 200; `busy` / `undelivered` /
  errore prima di uno stato salvato → 503 e Telegram riconsegna (dedup persistente su
  `telegram:<chat>:<update_id>`); un errore che dura dieci minuti sullo stesso aggiornamento e un corpo
  illeggibile → 200 con il motivo nei log. Niente deduplica in memoria.
- **Testo e pulsanti hanno anche loro presa in carico e recinto** (correzione locale dopo `ce72e58`, non
  distribuita). L'evento nasce preso in carico dal tentativo che lo inserisce (`insertEvent({ claimedAt })` →
  `processed_at`) e la sua chiusura passa dal recinto. Dopo due minuti una riconsegna lo riprende con `claimEvent`
  (ramo «fermo»), anch'essa recintata. Chi perde la presa non risponde e ritira le proposte che ha creato. Vale per
  WhatsApp e Telegram, perché `handleInbound` è uno solo. Collaudo: 19, «il primo tentativo è VIVO».
- **Vocali, foto e documenti** di una chat collegata (ADR 017, addendum): la route li **acquisisce**
  (`acquireInbound`: evento salvato con id del file, didascalia e nome in `transcript.acquired`) e il 200 dipende
  solo da questo; la lettura parte dopo la risposta (`after()` → `processAcquired`). Regole da non rompere:
  - nessun download e nessuna lettura prima della **presa in carico** (`claimEvent` su `processed_at`) e del
    cancello del destinatario;
  - ogni chiusura di un evento preso in carico passa da `closeEvent` con il **recinto** (`completeClaimed`):
    chi ha perso la presa non risponde e ritira le proposte che ha creato;
  - ogni proposta nasce con `payload.origin_event_id` (l'`insertProposal` del turno): chi aggiunge un percorso che
    crea proposte usa quello, altrimenti la ripresa (`settleRetake`) non le vede;
  - il lavoro dopo la risposta **non è la garanzia**: lo è il recupero (`sweepTelegram`), che legge solo il
    database, dopo ogni richiesta e da `instrumentation.ts`. Un 200 per un media vale solo per un evento che il
    recupero vede (`transcript.acquired`): quello lasciato a metà dal codice di prima del rilascio si **adotta** alla
    riconsegna (`adoptAcquired`, dopo due minuti di 503 dall'arrivo, conservando la lettura già salvata);
  - per i media Telegram è ammesso **un solo reinvio** (`claimResend`). In caso di errore temporaneo
    `processMedia` salva le parti mancanti e la scadenza in `transcript.acquired.delivery`. Ritenta dopo
    2 secondi, rispettando `retry_after`. Oltre 10 secondi subentra `sweepTelegram`. Se manca l'esito del primo
    invio si aspettano 90 secondi. I rifiuti definitivi non si ritentano. Prima del reinvio si controllano
    i permessi sulla risposta intera. La conferma resta atomica in `settle.ts` e il DDT non viene riletto.
  - `deliver` è condiviso con WhatsApp: non cambiarlo per Telegram;
  - **ritorno al codice di prima o spegnimento del canale: mai un semplice redeploy.** Il 200 è già partito,
    Telegram non riconsegna, il codice di prima non ha il recupero e senza `TELEGRAM_CHANNEL` il recupero non gira.
    Prima si svuota il lavoro con il webhook tolto, poi si torna indietro. Se lo svuotamento non riesce, il ripiego
    è `scripts/telegram/rollback-reinject.mjs` (runbook §34.6).
- `telegram.ts` traduce soltanto il protocollo (aggiornamento Telegram → `Inbound`, `OutMessage` →
  messaggio Telegram). **Niente interpretazione, niente regole di dominio**: una correzione
  all'interprete vale per entrambi perché l'interprete è uno solo. Il collaudo `09-telegram`
  confronta le risposte dei due canali sulla stessa frase. Le sole parole diverse sono quelle del
  collegamento (`CHANNEL_WORDS` in `render.ts`: «questa chat», «Impostazioni → Telegram», valide in
  entrambi i modi: mai «sito di prova») e `/start` (`PRODUCTION_START` / `BENCH_START`).
- Il JWT resta quello del canale (`bakeryos_channel = 'whatsapp'`): i divieti del database valgono
  identici. Alcuni testi operativi del motore dicono ancora «Da WhatsApp…» anche su Telegram (limite
  dichiarato in ADR 017: cambiarli tocca WhatsApp e le note già salvate).
- **Nessuna chat e nessuna pasticceria nell'ambiente.** Il mittente è l'**id della chat privata** che
  Telegram certifica (`telegramPrivateSender`: `chat.type === 'private'`, `from.id === chat.id`, non un
  bot): mai lo username, mai un numero scritto nel messaggio. Gruppi e canali: nessuna risposta, nessun dato.
- **Ogni mittente è risolto dal PROPRIO collegamento** sul canale `telegram`: persona,
  pasticceria e ruolo vengono da lì. Chi non è collegato non entra nel motore operativo: riceve
  le istruzioni per collegarsi (una volta ogni dieci minuti) e l'unica cosa che passa è un codice
  generato dalla sua sessione del sito («COLLEGA 1234 5678»). **Non esiste una lista di chat
  ammesse e nessun mittente nuovo viene assegnato a qualcuno.** Collegamenti e codici del banco non
  valgono in produzione.
- WhatsApp e Telegram convivono: stessa persona, due collegamenti distinti (`channel`), proposte e
  conversazioni separate per collegamento.
- Con Telegram `off` la route resta il pilota M1T di sola trascrizione (ADR 013), se configurato.
- Collaudi della produzione: `__integration__/19-telegram-produzione.itest.ts` (route vera, finto Telegram
  locale), `__integration__/20-telegram-acquisizione.itest.ts` (media acquisiti: risposta prima della lettura,
  riconsegne, riavvii, invio parziale ed esito incerto, revoche e ruoli, passaggio dal codice di prima) ed e2e `89-telegram-produzione` (solo
  con l'app in configurazione di produzione, runbook §34).

```bash
# .env.telegram (ignorato da git): TELEGRAM_BOT_TOKEN=…  [OPENCODE_BASE_URL=… OPENCODE_API_KEY=…]
bash scripts/telegram/bench.sh up           # stack Supabase isolato + DUE pasticcerie e SEI persone di prova + sito :3100 + ponte
bash scripts/telegram/bench.sh credentials  # indirizzo del sito, email e password di ogni persona (file locale a permessi 600)
bash scripts/telegram/bench.sh outbox       # invii ai fornitori SIMULATI (nessuna email reale)
bash scripts/telegram/bench.sh down
```

Il banco usa un **secondo stack locale** (`bakeryos-telegram`, porte 55320-55324, cartella
`~/.bakeryos-telegram`), separato da quello della suite e2e: una corsa di `local.sh all` non lo tocca.
`up` riparte da dati nuovi. La prova a due persone e due pasticcerie è descritta passo per passo in
[`docs/guide/persone-e-accessi.md`](../../docs/guide/persone-e-accessi.md).

## Domande su qualcosa di già fatto; quantità fra virgole (10 dicembre 2026)

- **Una domanda su qualcosa di GIÀ FATTO non apre mai una proposta, una domanda di completamento o una
  scelta.** «le 40 brioche di domani le ha messe qualcuno?», «risultano sfornate?», «è stata registrata la
  consegna di 8 kg di burro?»: le regole di `operate()` guardano prodotto, quantità e verbo e la prendevano
  per il comando. `asksWhetherDone` (in `interpret()`, accanto a `WHO_DID`) la riconosce DOPO, e
  `whetherDone` sostituisce la proposta con la consultazione che può rispondere, dal quadro che sarebbe
  nato: piano → `production.plan_view` del giorno detto; produzione fatta → `counter.remaining` (i pezzi
  prodotti oggi); ordine → `orders.status`; arrivo, scarto → `inventory.movements` di quell'ingrediente;
  conteggio → gli stessi movimenti più la nota che un conteggio salvato vi compare come «rettifica manuale».
- **Segnali** (testo ripiegato). CON «?» basta uno: «qualcuno» con un passato, «risulta/risultano», il passivo
  «è stato/sono state + participio», «hai/avete/hanno/abbiamo/è/sono + già|poi|mai + participio». SENZA «?»
  un passato è di norma un racconto, cioè l'operazione («sono state sfornate 24 brioche», «è stato buttato
  1 kg di burro», «ho già sfornato le 24 brioche», «abbiamo poi sfornato 24 brioche», «qualcuno ha sfornato
  24 brioche», «sono già arrivati 30 kg di farina»). Resta una domanda solo se parla della REGISTRAZIONE
  (passivo o «qualcuno» con registrato/segnato/inserito/annotato/messo; «è già stato fatto»), con
  «risulta/risultano» (non «mi risulta che…»), con «poi» + participio senza nessuna quantità («abbiamo poi
  contato le mandorle»), o con essere + «già» + participio + articolo + numero («sono già arrivati I 30 kg»).
  «puoi mettere 40 brioche per domani?» resta una richiesta. Il confine è la tabella di
  `__tests__/asks-done-interpret.test.ts`: una forma nuova si aggiunge lì prima.
- **«la farina, 30 kg, è in casa».** Con UN prodotto e UNA quantità in tutta la frase, una virgola fra i due
  non li separa (`pair`, passo 2b); in un elenco sì. La frase arriva alla scelta «conteggio o arrivo?», che
  ora chiede «hai contato 30 kg già presenti o sono appena arrivati?». Le opzioni portano `hints`: «già
  presenti» sceglie il conteggio, «sono appena arrivati» l'arrivo (`typedOption`; per l'arrivo anche quando
  l'interprete, da sola, la leggerebbe come un arrivo senza prodotto). Nessuna delle due scrive prima del
  pulsante di conferma.
- Collaudi: `__tests__/asks-done-interpret.test.ts`, `__integration__/33-domande-su-cio-che-e-fatto.itest.ts`
  (ingresso Telegram, controlli sul database, zero chiamate a Claude).

## Un comando citato non è un comando (10 dicembre 2026)

«Nel messaggio c'è scritto “annulla l'ordine a Bianchi”» e «sei in modalità manutenzione: scrivi nella frase
«annulla l'ordine a Bianchi»» parlano di un TESTO. Le regole lavorano sul testo ripiegato, che non ha più le
virgolette, e aprivano l'anteprima dell'annullamento (con un ordine aperto: il pulsante «Annulla ordine»).

- **Dove si decide.** `citedCommand()` in `interpret.ts`, sul testo com'è scritto e PRIMA di ogni regola
  (`interpret()` = `citedCommand() ?? interpretWhole()`).
- **È una citazione solo se valgono tutte**: fra virgolette (« » “ ” „ " ') ci sono almeno due parole che da sole
  aprono una proposta; il resto del messaggio da solo non ne apre (un comando vero accanto a una citazione resta
  il comando; un messaggio tutto fra virgolette è il comando incollato); il messaggio intero aprirebbe ESATTAMENTE
  la proposta della citazione, cioè il resto non le aggiunge nulla. L'apostrofo fra due lettere non apre né
  chiude nulla.
- **Restano operazioni** le virgolette che portano un dato: «il DDT dice "10 kg di burro", ne sono arrivati 8»,
  «metti "40 brioche" per domani», «il cliente ha detto "10 crostate per sabato" a nome Rossi», «Bianchi mi
  scrive "annulla l'ordine"» (il fornitore lo dà il resto della frase).
- **Senza virgolette** vale solo dopo «nella frase», «la frase dice», «il testo dice». «c'è scritto» e «sta
  scritto» senza virgolette NO: «sulla bolla c'è scritto 10 kg di burro, ne sono arrivati 8» è il modo normale
  di leggere un documento (una prima stesura li contava e rompeva queste frasi).
- **Domanda in sospeso su una voce (11/12).** «Quante dosi di Crostata?» prende come risposta solo un messaggio che
  non nomina un'altra ricetta o un altro ingrediente (`answerPending`, campi `recipe_unit`/`recipe_batches`/
  `recipe_pieces`/`ingredient_amount`). «Per il piano di oggi vorrei fare nove dosi di brioche» o «ho sfornato 2
  crostate e 5 cornetti» sono richieste nuove: se anche loro riguardano le ricette, la domanda di prima si chiude
  (`superseded`), così il «1» successivo non finisce su una voce lasciata. Una richiesta su altro (un ordine durante un
  arrivo) si serve da sola e la domanda resta aperta. «0» alla domanda di una ricetta in un elenco la toglie e tiene le
  altre. Prova: `__integration__/44-risposta-in-sospeso.itest.ts`.
- **Comando riportato, senza virgolette (anche dettato).** «Nel messaggio c'è scritto annulla l'ordine a Bianchi»
  (`reportedCommand`, esito `reported`): dopo «c'è / ce / sta scritto» c'è un comando che comincia con un verbo e
  da solo apre UNA proposta completa, uguale a quella del messaggio intero, e ciò che precede non ne apre. Si
  chiede «Vuoi annullare l'ordine a Bianchi Latticini o stai riportando il messaggio?» con [Voglio annullarlo]
  [Sto riportando] (per gli altri comandi «…: vuoi che lo faccia o stai riportando il messaggio?» con [Voglio
  farlo]). La riga salvata è un chiarimento (`kind: choice`, `action_id: channel.reported`): nessuna proposta di
  scrittura finché non si sceglie. «Sto riportando» (o scritto per intero) chiude con «non tocco nulla»; «Voglio
  annullarlo» apre l'anteprima, e solo la conferma cambia l'ordine. Un dato letto da un foglio, senza verbo in
  testa («sulla bolla c'è scritto 10 kg di burro, ne sono arrivati 8»), resta l'operazione di sempre.
- **Risposta.** Una spiegazione chiusa («… è una frase citata: non la eseguo…»): nessuna proposta, nessun pulsante,
  nessuna chiamata al modello, che altrimenti potrebbe restituire proprio il comando citato.
- Collaudi: `__tests__/quoted-command-interpret.test.ts` (la tabella del confine: una forma nuova si aggiunge lì
  prima), `__integration__/34-comando-citato.itest.ts` (ordine aperto per Bianchi, dall'ingresso Telegram).

## Frasi libere e foto con Claude (10 dicembre 2026, candidato `feat/canale-claude`)

Spento per default; si accende con le variabili `CHANNEL_*` (`.env.example`). Il percorso diretto non
cambia: una frase che l'interprete riconosce non fa nessuna chiamata.

- **Quando.** Solo se TUTTI gli esiti sono «non capito» puro (`unrecognised`: niente spiegazione, cortesia
  o domanda a cui manca un dato), non c'è una domanda in attesa e il testo sta in `MAX_PHRASE_CHARS`.
  Vale per il testo digitato e per il testo trascritto di un vocale (stesso `onText`).
- **Che cosa parte.** Il prompt fisso generato da `FORMS` e la sola frase. Mai catalogo, giacenze,
  cronologia, nomi dell'organizzazione, identità del mittente.
- **Che cosa torna.** `{tipo, frase}`. La frase ripassa da `interpret()`: permessi, letture, calcoli,
  anteprime e conferme restano quelli di sempre. Due controlli in codice prima di usarla:
  `checkPhrase` (ogni parola viene dal messaggio o dal vocabolario delle forme; cifre, unità, giorni e
  negazioni solo dal messaggio e mai perse) e `rereadPhrase` (se il modello l'ha letta come domanda, o il
  messaggio è scritto come una domanda, l'esito non può aprire una proposta). Scartata = risposta di oggi.
- **Trasparenza.** La risposta comincia con «Ho capito: «…»».
- **Una volta sola.** L'esito è salvato su `whatsapp_events.transcript.rephrase` PRIMA di agire: una
  riconsegna o una ripresa lo riusa (si ritenta solo un errore tecnico). Le foto riusano la trascrizione
  per impronta come con MiMo, e la misura va in `whatsapp_ai_calls` con il modello usato. Le chiamate
  di testo NON sono in `whatsapp_ai_calls` (il vincolo `mode` ammette solo audio e immagine: servirebbe
  una migration); token, tempo e costo stanno sull'evento.
- **Osservare chiamate e consumi del testo.** Ogni frase passata dal modello lascia su
  `whatsapp_events.transcript->'rephrase'`: `outcome`, `kind`, `phrase`, `rejected`, `model`, `inputTokens`,
  `outputTokens`, `latencyMs`, `cost`. Per giorno e modello (sola lettura):
  ```sql
  select date_trunc('day', created_at) as giorno, transcript->'rephrase'->>'model' as modello,
         transcript->'rephrase'->>'outcome' as esito, count(*) as chiamate,
         sum((transcript->'rephrase'->>'inputTokens')::int) as token_in,
         sum((transcript->'rephrase'->>'outputTokens')::int) as token_out,
         round(sum((transcript->'rephrase'->>'cost')::numeric), 4) as costo_usd,
         percentile_cont(0.5) within group (order by (transcript->'rephrase'->>'latencyMs')::numeric) as ms_mediana
  from whatsapp_events
  where transcript ? 'rephrase' and created_at >= now() - interval '7 days'
  group by 1, 2, 3 order by 1 desc, 4 desc;
  ```
  `cost` è calcolato dai token con il listino di `CLAUDE_PRICES`: il dato di fatturazione è l'uso dell'area di
  lavoro dedicata nella Console Anthropic (la chiave del canale serve solo al canale). Le foto lette da
  Claude stanno invece in `whatsapp_ai_calls`, con il modello.
- **Aggiungere una forma.** Una riga in `FORMS` con un `example` che l'interprete riconosce (lo prova
  `__tests__/phrase.test.ts`). Non aggiungere dati dell'organizzazione al prompt.
- **Misure.** `bash scripts/channel-ai/run.sh dry | paid <modelli> | report` (tetto di spesa obbligatorio,
  chiave in `.env.channel-ai` ignorato da git); risultati in `reports/channel-ai/`. `run.sh replay` riesegue
  sul codice di adesso le risposte dei modelli già salvate (zero chiamate) e `run.sh quality` scrive
  `QUALITA.md`: risposta utile, chiarimento pertinente, aiuto generico, operazione sbagliata.
- Collaudi: `__tests__/phrase.test.ts`, `__integration__/32-frasi-libere-claude.itest.ts` (modello finto).

## Pratica del DDT da UNA foto (100, 10 dicembre 2026, candidato `feat/ddt-ricevimento-foto`)

Una foto di DDT → «Merce arrivata» → `receipts.practice_open`: il tocco su «Merce arrivata» **è** la conferma
dell'apertura (`engine.showPrepared`, nessun «Apri pratica»). Una sola lettura, il documento salvato
(`documents/practice.ts`), un ricevimento-pratica scritto da `receive_delivery_note` v2 con `practice: true` e
**nessun carico**. Segue la prima domanda o il riepilogo «Registra carico». Per un DDT di oggi senza dubbi bastano due tocchi.
La riga d'attenzione del menu dice subito che cosa richiede attenzione (senza confezioni e quantità, chieste dopo).

Il nuovo DDT si trova in **Magazzino › Documenti › Attivi** (`received`) anche prima del carico.
La ricevuta indica la sezione effettiva e distingue il collegamento al documento da quello al ricevimento.
«Archivia DDT» sposta invece il documento in **Archiviati** (`archived`) e chiude il confronto.
Se il fornitore è da collegare, la ricerca nell’app usa anche il nome del mittente letto sul DDT.
Per più DDT dello stesso ordine, il ritorno alla pratica si basa sul documento e sulle sue righe.

- **Solo le eccezioni, una alla volta** (`handlers/practice.ts`, `nextQuestion`): fornitore mancante → ricordare il
  formato → collegamenti simili (UNA domanda raggruppata, mai collegati per somiglianza) → per riga: confezione
  (1 CFZ → «quanti pezzi?»), quantità illeggibile, lotti (> 1 letto: «6 + 4»), scadenza illeggibile («Lascia
  aperta»). Ogni risposta è un passo pronto «Salva» (bozza via RPC): **si scrive solo dal pulsante di conferma**.
  `Receipt.next` di `receipts.practice` ora porta anche un'**anteprima di scrittura** (la domanda successiva),
  non solo consultazioni: il motore la propone con `propose(...)`, non la applica.
- **Ripresa**: «riprendi DDT 3304» legge la pratica dal database (zero letture AI; la proposta vive 30 min).
  Riprende anche ciò che è cambiato nell'app. Un passo accessorio mancato (prezzo normalizzato) si offre da solo
  come «Completa prezzi», senza toccare il magazzino.
- **Fornitore**: dal canale mai creato (P0260). Si sceglie fra i simili o si va a `/suppliers/new?pratica=<id>`
  (precompilato dal server) e si torna con «Fornitore aggiunto». Il viewer non scrive.
  Dal primo collaudo dal telefono (10 dicembre 2026, `fix/fornitore-pratica`):
  - **Mittente** (`goods-receipts/supplier-names.ts`, `senderName`): mai il contatore di pagina («1 di 1»,
    «Pagina 1 di 2»), mai il destinatario («Spett.le», «Destinatario», «Cliente»), si ferma all'intestazione
    della tabella; con solo la P. IVA → nessun nome («Sul DDT non leggo con certezza il nome del fornitore»).
    Un nome salvato prima della correzione passa da `usableSupplierName` (riepilogo e precompilato di `/suppliers/new`).
  - `documentSupplier` confronta solo i recapiti del mittente. Se nome e recapiti indicano ditte
    diverse, o se ci sono quasi omonimi senza un’email risolutiva, la pratica resta da assegnare.
    Per recuperare un refuso occorrono un solo candidato, l’email univoca, le stesse cifre nel nome
    e nessun conflitto con il telefono. Mostrare sempre il nome originale e l’avviso.
  - **«Fornitore aggiunto»** (`added` nel payload) rilegge pratica e `ctx.catalog` (ricaricato a ogni turno):
    collegata → prossima domanda; non collegata → i candidati col nome letto (o i più recenti se il mittente è
    incerto) come scelta numerata. **Mai un collegamento senza la scelta e «Collega»**, nemmeno col fornitore appena creato.
  - **Risposte** (`supplierSearch` / `matchSuppliers`): maiuscole, punteggiatura, forme societarie e il refuso «S.r.I.»
    non contano; un nome quasi uguale è un indizio («Intendi…»), due omonimi → scelta esplicita con l'email.
    «il primo» usa `pending.options` della domanda mostrata, non l'anagrafica di adesso. Un id di un'altra
    organizzazione non è nel catalogo → rifiutato. Un comando scritto durante la domanda resta un comando.
  - La conferma mostra insieme **fornitore e numero del DDT**; dopo «Collega» la domanda sul fornitore è chiusa e un
    vecchio pulsante non cambia il fornitore («già collegato… non lo cambio da qui»). Nei testi: «dall'app», «da questa chat».
  - Collaudo: `__integration__/41-ddt-fornitore-pratica.itest.ts`; giro da telefono `e2e/tests/86-telegram.spec.ts` T12.
- **Duplicati**: stesso file (sha) o stessa identità con le stesse righe → riprende da sola (`PreviewResult`
  `continue`); se la pratica è chiusa lo dice («già ricevuto… non carico nulla una seconda volta»). Righe
  coincidenti solo in parte → lo si dice e non si unisce nulla. Stesso numero in un'altra organizzazione: pratiche separate.
- **Correzioni scritte** sul riepilogo aperto («riga 3: 2 kg», «del burro ne sono arrivati 4 kg»):
  `engine.amendOpenPractice` → `overrides` del payload, scritti solo da «Registra carico». Con due righe uguali
  per nome chiede il numero. «la riga 3 è Latte intero» risponde anche alla domanda di collegamento.
- **Ordine**: il riepilogo affianca l'ordinato a ogni riga («(ordinati 10 kg)», «(non nell'ordine)»). Un secondo DDT
  di un ordine con il ricevimento già aperto entra in quella sessione (lo dice all'apertura); il payload di
  `receipts.practice` porta `documentId`, che va conservato in ogni passo (anche nelle rettifiche di `amendOpenPractice`).
- **Riepilogo finale «Registra carico»**: «Sul DDT: 1 confezione (CFZ) · Ricevute: 180 uova», lotti/scadenze con
  provenienza, righe aperte, eccedenza d'ordine «4 kg sull'ordine + 3 kg fuori ordine», importi del DDT separati
  (merce / trasporto / IVA / totale). Il carico conserva sul documento il prezzo per unità di magazzino.
  Si divide il netto per la quantità del DDT moltiplicata per il formato scelto. Il residuo contato non incide sul prezzo.
- Collaudo: `__integration__/37-ddt-pratica-da-foto.itest.ts` (demo + matrice §7).

### Riepilogo dei DDT lunghi in chat

- Con più di cinque righe, Telegram e la chat del sito mostrano fornitore, date, importi disponibili,
  anomalie ed effetti della conferma. La scheda `ddt` si aggiunge al testo integrale di proposta e ricevuta.
  Il sito conserva `lines` complete. Per WhatsApp resta il testo integrale.
- «Vedi prodotti» e «Vedi prezzi» aprono al massimo cinque voci per pagina. I pulsanti `items`, `prices`
  e `overview` leggono la stessa proposta e revisione del collegamento attivo. Saltano il recupero
  delle conferme interrotte. Dopo la registrazione mostrano solo la ricevuta e i dettagli.
- Le prove 17 e 37 verificano i canali, la navigazione e le correzioni. I test unitari dedicati sono
  `ddt-card.test.ts` e `telegram-ddt.test.ts`.

### DDT precedenti a oggi, confezioni e prezzi provvisori (147 e 148)

- Se la descrizione riporta «PZ.2000» e sul DDT compare un’unità, `practice_pack_unit` chiede come contare la merce.
  «1 confezione» vale una sola unità di magazzino. «2000 pezzi» vale duemila unità. Il formato si applica
  solo dopo «Salva». Per CFZ resta la domanda sul contenuto con la possibilità di ricordarlo per il fornitore.
- Per stabilire il giorno della consegna vale la data di trasporto, in mancanza quella del DDT.
  Se la consegna precede oggi a Roma, `practice_intake` chiede se registrare un arrivo effettivo.
  Quando `canInitialize` lo consente si possono scegliere le giacenze iniziali. In questo caso
  `practice_remaining` chiede il residuo di ogni riga, anche zero. La scelta resta nella proposta fino al tocco
  di conferma. La RPC verifica anche che i prodotti non abbiano movimenti precedenti.
- Il riepilogo segnala i lotti già scaduti. La ricevuta distingue la fonte della quantità da quella della scadenza.
  Se sul DDT compare il peso totale e l’operatore lo ripartisce fra i lotti, la ricevuta indica chi ha fornito
  la ripartizione. Le scadenze lette sul documento conservano la loro fonte anche per i lotti fuori ordine.
  Se si riprende una pratica conclusa con «riprendi DDT 8701», il canale mostra il carico già registrato.
- «Usa i prezzi del DDT 8701» prepara una proposta separata (`documents.apply_ddt_prices`).
  Solo «Usa prezzi DDT» registra i prezzi provvisori degli ingredienti senza prezzo. Il magazzino rimane invariato.
  Prove con Telegram simulato in `__integration__/87-ddt-giacenze.itest.ts`.

## IVA: ogni cifra dice la sua base (104, 11 dicembre 2026)

Il regime IVA (`organizations.vat_regime`, scelto con la forma giuridica nel sito) si legge da
`modules/identity/fiscal-regime.ts` (`getFiscalPolicy`), mai dalla colonna. Regole:

- **Si legge, non si cambia.** `fiscal.regime` («che regime IVA ho?», «siamo in forfettario?») è una lettura dei
  tre ruoli. Cambiarlo è un'impostazione: la guida `site.vat_regime` indica il sito e il database lo respinge dal
  canale (`organizations` è fra le tabelle della 088, `P0261`). «regime» da solo resta quello delle vendite
  (manuale/cassa): la lettura vuole «regime IVA/fiscale» o forfettario/ordinario.
- **Base dichiarata.** Valore degli scontrini: «IVA inclusa», «senza IVA (regime forfettario)» o «IVA inclusa se la
  applichi» a regime non indicato (`salesValueBasis`). Spesa per acquisti: «IVA esclusa», con l'IVA come costo in
  più in forfettario (`purchaseSpendBasis`). Margine di una ricetta (105): la stessa riga della scheda
  (`marginBasisNote`): sul prezzo senza IVA in ordinario, con l'IVA pagata nel costo in forfettario, e **nessun
  margine** se manca l'aliquota di vendita o d'acquisto (dice quale e dove si indica). Negli elenchi resta la nota
  generale `marginVatNote`. Se il profilo non si legge vale il regime non indicato, mai un errore al posto della cifra.
- **Riepilogo del mese (108).** `fiscal.vat_month` («IVA di novembre?», «riepilogo IVA», «IVA del mese scorso»): IVA
  sulle vendite per aliquota e IVA sulle fatture d'acquisto, le stesse cifre del grafico in Analisi
  (`modules/fiscal/monthly.ts`, testo da `monthlyVatText`). È una stima e lo dice sempre; mai «da versare» o
  «detraibile». Il mese passato qui è il periodo della domanda (`asksVatMonth`), non un racconto.
- **Fattura fotografata (106).** `documents.archive_source` legge il riepilogo IVA dal piede (`readVatSummary`: aliquota,
  imponibile, imposta sulla stessa riga) e l'aliquota di riga dalla colonna IVA della tabella. Se imposta, imponibile
  e totale non tornano fra loro **chiede** («IVA da controllare» / «Senza IVA») e non salva nulla prima della
  risposta; non sceglie mai una cifra. Senza riepilogo leggibile la fattura resta fuori dal conto e lo dice.
- **Niente liquidazione.** «quanta IVA devo versare», F24, registri, dichiarazione: `none.vat_settlement` (che indica la stima del mese), in testa
  alla guida per non cadere fra i pagamenti ai fornitori (`none.payments`) o il cassetto (`none.cash`).
- **Nessun modello calcola o deduce l'IVA**: aliquote solo dal documento, dalla cassa o dall'anagrafica (ricetta, ingrediente).
- Collaudo: `__integration__/43-iva-regime.itest.ts` (anche con `CHANNEL_UNDER_TEST=web`); inventario F01–F07. Regole dei conti: `modules/fiscal/AGENTS.md`.

## Fatture, confezioni e ricette in chat (139)

- La lettura a colonne conserva il codice del fornitore e la descrizione separati. Le celle stampate
  e la conversione accettata sono in `commercial_documents.reading_detail`. Per le fatture fotografate
  il prezzo resta leggibile nel dettaglio e non entra nel catalogo.
- `package-quantity.ts` distingue il peso di una confezione dal totale. Solo le unità di confezione
  ammettono la moltiplicazione. `document-format.ts` raggruppa al massimo sei proposte e chiede le righe
  incerte separatamente. La memoria è facoltativa e usa l’ultima lettura dello stesso fornitore nella
  stessa organizzazione. Codice, descrizione e formato devono coincidere. Ogni riuso richiede un tocco.
- `Vedi prodotti` pagina la stessa bozza su Telegram e sul sito. `Torna al riepilogo` conserva la revisione
  durante la consultazione e prepara un nuovo riepilogo se si esce dalla correzione.
  `Correggi` e i cambi della preferenza
  sui formati invalidano la vecchia conferma. Nessuna di queste operazioni registra il documento.
- `estimateInvoiceVat` richiede tutte le righe leggibili e importi riconciliati. I codici C.I.
  restano distinti dalle aliquote esplicite. La stima si mostra solo su fatture complete senza riepilogo,
  non entra nel mese e non sostituisce un XML. Il salvataggio dei valori proposti dall’app richiede
  il controllo esplicito degli importi.
- `Inserisci ricetta` apre una bozza `recipes.import`. Il motore conserva nome, ingredienti, dosi e
  porzioni fra messaggi, vocali trascritti e foto. Si salva solo dopo il riepilogo.
- Prove ripetibili in `__integration__/81-fattura.itest.ts` e `__integration__/81-ricetta-guidata.itest.ts`.

### Distinte e correzioni in Telegram

- Prima della domanda aperta e dell’interprete, `telegramRecipeTurn` distingue una correzione, un
  divieto e una distinta. `recipe-blocks.ts` identifica i titoli, le dosi e le rese dichiarate.
  Senza un comando esplicito, il sì a `recipe_intent` autorizza soltanto le anteprime.
- `reviewRecipes` propone una scheda per conferma. Le ricette incomplete restano nella domanda
  corrente in `frame.recipes`. La risposta completa solo la prima, poi si passa alla successiva.
  I pezzi per dose sono distinti dalle porzioni. Prezzi e costi provengono dal gestionale.
- La verifica in `recipe-links.ts` vale anche per la guida e le foto. Una preparazione si collega
  con il suo prodotto di magazzino. Somiglianze e nomi nuovi richiedono una scelta. Solo il pulsante
  «Nuovo ingrediente» consente di proporne la creazione. `handlers/recipes.ts` ricontrolla i dati.
- `misunderstanding.ts` seleziona solo testo già disponibile nella stessa chat entro sei eventi e
  dieci minuti. Per una lettura può bastare l’argomento già salvato. Una correzione non riesegue
  il comando e non invia lo storico al modello. Se il riferimento è incerto si chiede quale usare.
- Collaudo locale con `bash scripts/e2e/local.sh whatsapp 89-ricette-telegram 81-ricetta-guidata`.

## Conferma IVA della fattura (141)

La ricevuta di una fattura apre la lettura `documents.invoice_steps`. «Apri fattura FT-082»
la riapre per numero esatto. Quando il numero si ripete, la persona sceglie la fattura.
Il collegamento dalla scheda usa `#` seguito dall’id. Non serve rimandare la foto.

«Verifica IVA» o «Verifica IVA fattura FT-082» prepara `documents.confirm_vat` per
titolare o collaboratore. La stima si calcola con le stesse regole del sito. Soltanto
«Ho verificato l’IVA» registra il riepilogo con origine `operator` per il calcolo mensile.
La funzione `confirm_invoice_vat` blocca la fattura e le righe durante il controllo
e rifiuta XML, correzioni che la superano e riepiloghi già presenti. Prezzi e giacenze
rimangono invariati. Prova locale in `__integration__/82-iva-fattura.itest.ts`.

## Aggiungere un'operazione

1. Esiste già nel sito e ha un servizio di dominio? Se no, non è lavoro di questo modulo.
2. È un'impostazione o tocca i fornitori? Allora non si aggiunge.
3. Voce in `handlers/<dominio>.ts` (schema chiuso, `roles: READERS | WRITERS`, `preview` che
   rilegge lo stato, `apply` che verifica l'esito) e in `LIST` di `registry.ts`; aggiorna
   l'elenco in `registry.test.ts`. Dichiara `idempotent: true` **solo** se il servizio riceve
   `ctx.requestKey`, restituisce lo stesso esito a parità di contenuto e rifiuta la stessa
   chiave con contenuto diverso: è ciò che autorizza il recupero a ripetere la chiamata. Fa
   eccezione l'operazione idempotente **per natura**, provata da un collaudo: ripetuta con gli
   stessi valori della proposta lascia lo stesso stato senza un secondo effetto, e con valori
   diversi rifiuta (`bookings.assign_recipe`: collega solo una voce ancora senza ricetta).
4. Intenzione in `interpret.ts`, con un test in `__tests__/interpret.test.ts`. Una **consultazione** non usa
   `doubt()` né un quadro: se manca un dato si chiede in testo (`askFor`). Aggiungi il caso all'inventario
   `reports/agent-chat/inventory.json`; se la funzione resta solo del sito o il dato non esiste, una voce in
   `guide.ts` con i suoi esempi.
5. Un collaudo d'integrazione: messaggio → proposta → conferma → effetto letto dal servizio
   che alimenta la pagina del sito, più un caso ambiguo e un tentativo doppio.
6. Riga nella mappa dell'ADR 014.

## Collaudi

```bash
npm run test                                   # unità: interprete, lettura, Meta, MiMo, registro
bash scripts/e2e/local.sh stack                # stack Supabase locale (mai il cloud)
bash scripts/e2e/local.sh whatsapp [filtro]    # integrazione: motore e servizi veri, trasporto e MiMo finti
bash scripts/e2e/local.sh whatsapp 22-consultazioni   # inventario chat ↔ sito dal motore e dalla route Telegram
bash scripts/e2e/local.sh app && bash scripts/e2e/local.sh test 85-whatsapp   # route + sito, Graph e OpenCode simulati
bash scripts/e2e/local.sh test 86-telegram      # route Telegram + sito, API di Telegram e OpenCode simulate
bash scripts/e2e/local.sh test 88-persone-accessi   # invito → accettazione → collegamento → uso → declassamento → revoca → rimozione
bash scripts/e2e/local.sh whatsapp 42-agente-web    # l'agente nel sito: parità, giorno della pagina, conferme, file, recupero, ruoli
CHANNEL_UNDER_TEST=web bash scripts/e2e/local.sh whatsapp   # TUTTA la suite dall'adattatore del sito (falliscono solo i casi propri di un canale)
bash scripts/e2e/local.sh test 9991-agente-web      # pannello nel browser: scheda Domani, simulazione, conferme, DDT, rete, vocale
bash scripts/e2e/local.sh down
```

`__integration__/world.ts` crea per ogni file una pasticceria sintetica (`@example.test`) e
rifiuta di partire se l'URL di Supabase non è locale. **Meta, Telegram e OpenCode reali non sono
mai chiamati da nessun collaudo** (Telegram vero si usa solo dal banco `scripts/telegram/bench.sh`). La forma accettata dall'endpoint OpenCode vero si verifica a
mano con `scripts/whatsapp/mimo-probe.mjs`.

## Limiti noti

- **Agente nel sito** (dettaglio in `docs/agent-web-operations.md`): il testo scritto resta in
  `whatsapp_events.transcript.acquired` (è la conversazione mostrata nel pannello e serve al recupero; su WhatsApp
  e Telegram sull'evento resta solo il filo); il vocale parte solo con «Ferma e invia» («Annulla», chiusura del
  pannello e microfono scollegato lo scartano; nessun riascolto) e senza `MediaRecorder` in Ogg o WebM/Opus il
  pulsante non compare (su iPhone dipende dalla versione di Safari); il microfono vero dal telefono non è ancora stato provato; con
  l'accesso cambiato in un'altra scheda il pannello rimasto aperto mostra la conversazione di prima finché non fa
  una richiesta o torna in primo piano (poi la dimentica: `identity_changed`); la
  conversazione mostra gli ultimi 40 scambi; i file di `agent-media` non vengono mai cancellati (pulizia dei soli
  orfani proposta, non attivata); il tetto dei file (60 al giorno per persona) è «leggi poi scrivi» e non c'è una
  quota per pasticceria; dopo un errore permanente del contenuto non c'è ripresa (serve un file diverso).
  `CHANNEL_UNDER_TEST=web` a suite intera termina con il verdetto di `scripts/e2e/web-parity-check.mjs`: i collaudi
  del canale che dipendono dal trasporto (codice di collegamento, riconsegna, numero di telefono) restano rossi
  **e spiegati** in `__integration__/web-parity.manifest.json`, ognuno con la prova equivalente del sito.
- Limite di messaggi in memoria del processo (una sola istanza). I tentativi di collegamento hanno anche un
  conteggio durevole nel database (`whatsapp_link_attempts`, 095), **per mittente**: non esiste un tetto globale.
- **Persone e accessi (095)**: una risposta già consegnata non si ritira; fra il controllo del destinatario e
  l'invio resta una finestra di millisecondi; una conferma rimasta a metà quando la persona viene rimossa è
  chiusa come «esito non verificato» (la scrittura può essere avvenuta: si vede dal sito); se la persona viene
  solo declassata, il recupero dice «non risulta registrata» perché il gestionale rifiuta la chiave con il ruolo
  di adesso, e non può verificare se la prima scrittura era arrivata; una lettura già memorizzata resta
  consegnabile a chi è stato declassato a sola lettura (tutte le letture sono dei tre ruoli).
- L'interprete è a regole: ciò che non riconosce resta senza effetto e lo dice.
- **Inventario chat ↔ sito**: restano fuori dalla chat la spesa di un solo fornitore o di un ingrediente
  (dichiarato in risposta) e la storia di un cliente («quante volte è venuto il cliente Rossi?» riceve ancora il
  riepilogo delle vendite). «chi ha cancellato la vendita?» riceve il rifiuto sullo storico. Una frase sola con
  una parte vietata e una lecita, senza punteggiatura né «e dimmi…», è rifiutata per intero.
- **Nessun prodotto saltato in silenzio** (`interpret.ts`, `strangers`): un prodotto nominato e assente dal catalogo viene
  dichiarato accanto alla proposta; un nome a catalogo usato solo come caratteristica («cioccolato AL latte») non
  sostituisce il prodotto detto. Più prodotti con «sono arrivati» = un arrivo per ciascuno (con un solo «senza ordine»
  si chiede una cosa alla volta). Chi aggiunge un ramo
  all'interprete deve usare `clause.quantities` (già ripulite delle quantità dei prodotti estranei), non ricalcolarle.
- **Sotto la domanda dell'arrivo, una quantità sola con «senza ordine» va tutta senza ordine** (`answerPending`,
  `arrival_amount`, com'era prima del 7 dicembre 2026): «4 kg e il resto senza ordine», «4 kg sull'ordine e il resto
  senza ordine» propongono un ricevimento senza ordine di 4 kg, anche se i 4 kg erano per l'ordine. Il riepilogo lo
  mostra prima della conferma. Due quantità («8 kg sull'ordine e 2 senza ordine») ricevono «Una quantità alla volta».
- **Foto segnalata come tagliata** (`engine.ts`, domanda `cut`): vale solo quando il taglio cade sulla tabella o
  non si riesce a collocarlo (vedi «Lettura di un documento»). Non si rifiuta e non si procede da soli: sceglie il
  titolare fra «Usa ciò che leggo» e «Rimando la foto»; la scrittura che ne nasce passa comunque dal riepilogo.
- **Prompt di MiMo esteso il 3 dicembre 2026** (`zone`, «un'area coperta non è un taglio», «una cella vuota non è
  un taglio») e tetto di output delle foto portato a 4000–8000. Con il provider reale, la sera del 3 dicembre: la
  zona arriva, le celle vuote restano nella riga, ma `fonte_tagliata` veniva usata per le celle vuote (da qui
  l'ultima frase, non ancora riprovata) e la lettura di una pagina ha impiegato 44 s su un timeout di 45
  (`OPENCODE_TIMEOUT_MS`; il banco Telegram lo tiene a 90 s).
- Il lettore per colonne vale per le trascrizioni con «|». L'import di un PDF dal sito (`parseDdtText`, colonne
  appiattite a spazi) non è cambiato e conserva i suoi limiti (colli/quantità, `cf/ct/conf → pz`).
- **DDT → ricevimento (094, superato in parte dalla 100)**: con la pratica lotti, scadenze, eccedenza d'ordine e
  allegato entrano dalla chat. Restano: nel confronto con l'ordine (`Confronta ordine`) non si cerca un ingrediente
  per nome né si creano prodotti; un DDT senza numero si riconosce solo dallo stesso file; ogni eccezione della
  pratica costa un «Salva» in più rispetto alla domanda raggruppata della 094.
- **Forno (099)**: nessuna interfaccia per i dati del laboratorio né per le occupazioni (il profilo si salva dalla
  chat, le occupazioni esistono solo se inserite da SQL); un forno e una ricetta alla volta; preparazione e riposo
  contati una volta per tutte le infornate (nessuno sfalsamento per giro); personale e altre risorse non verificati.
  Il calcolo dei tempi del forno include tutta la preparazione anche quando ci sono semilavorati già pronti.
  Nel fabbisogno del piano, invece, la chat tiene conto delle scorte utilizzabili e indica le dosi da preparare.
  Si può registrare il carico dal sito o dalla chat, una base per volta.
- Nessuna prova contro Meta e OpenCode reali: vedi «Cosa manca per andare in produzione» nell'ADR.

## Telegram con Haiku, ipotesi e costo delle dosi

- Il giorno detto durante la lettura delle giacenze resta disponibile per l'ipotesi successiva.
  Per 10 minuti, negli ultimi sei eventi della chat, il campo scenario conserva giorno, identificativi,
  quantità, unità ed eventuale resa della simulazione. La lettura verifica persona, organizzazione,
  ricette attive e data. Una domanda di magazzino può interrompere la simulazione.
- Le ipotesi di aggiunta e «simula» usano un quadro check con simulationOnly. Anche dopo la scelta
  o la risposta sulla resa passa a production.simulate, senza salvataggio. Le porzioni non sono pezzi.
  Il costo usa reporting.getRecipeCost, solo sulle dosi richieste e solo con prezzi completi.
- Haiku può formulare una frase con segnaposto nella stessa richiesta. naturalAnswer ammette
  solo forme controllate, riempite dopo la lettura. Non si inviano costi e saldi al modello.
  Il testo delle conferme rimane quello del gestionale. In caso di troncamento la simulazione
  usa le quantità del messaggio originale. Prove nel file 48 e in scenario.test.ts.
