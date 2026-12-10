# ADR 015 — Reduction System: l'agente al centro, una sola vendita, una sola area Magazzino

Stato: adottato il 3 dicembre 2026 (decisioni del proprietario). Aggiorna ADR 012/014 dove indicato.
Base del lavoro: `d5f68fb` (ramo `feat/reduction-system`). Rilascio, migrazioni di produzione e
collegamenti a servizi reali restano fuori da questo ADR: richiedono un incarico separato.

## Decisioni

1. **Il 90% del lavoro digitale quotidiano si conclude in chat.** WhatsApp è il canale del prodotto;
   Telegram resta il banco di prova dello stesso motore (`modules/whatsapp`), solo su database locale.
2. **La riduzione vale per tutte le persone** (titolare, ricevimento, laboratorio, banco,
   amministrazione). Il canale non è più riservato al titolare: ogni mittente agisce con la **propria**
   identità e il **proprio** ruolo (`owner`, `baker`, `viewer`). Aggiorna ADR 014 §«ruoli».
3. **Console di lettura e recupero.** Il sito resta completo, ma le operazioni ordinarie che l'agente
   copre si chiudono in chat. Una proposta aperta in chat si conferma anche dal sito: è la stessa riga
   di `whatsapp_proposals`, quindi il pulsante in chat risulta consumato.
4. **Una sola area «Magazzino»** per scorte, ordini d'acquisto, ricevimenti e documenti: si uniscono
   accessi e contesto, i fatti di dominio restano distinti.
5. **Le vendite ordinarie vengono solo dagli scontrini dettagliati della cassa** (regime POS, per
   organizzazione). Nel regime POS nessuna vendita manuale: né dal Banco, né da un form, né dall'agente,
   né da una chiamata diretta alla RPC.
6. **«Vendite» esce dalla navigazione.** Storico scontrini e lettura economica entrano in Analytics.
7. **Analytics entra nella Console al posto di Setup.** Ricette e anagrafiche restano nel menu di servizio.
8. **«Scarica per ricetta» si ritira come ingresso autonomo.** Il consumo delle materie prime resta
   legato alla produzione (flusso Produzione e agente). Lo scontrino scarica i finiti, mai le materie prime.
9. **Fedeltà dei dati come condizione di accettazione.** Ogni informazione si acquisisce una volta e
   conserva fonte, momento, natura e stato di verifica. Un dato mancante non è zero; una stima non è
   una misura.

## Cosa NON cambia

- I due divieti del canale (ADR 014): nessuna impostazione e nessun nuovo fornitore dalla chat, neppure
  indirettamente. Restano applicati in interprete, registro e database (088: P0260, P0261).
- MiMo trascrive e basta. Interpretazione ed effetti stanno nel codice e nel registro esplicito.
- Ledger append-only, proiezioni da trigger, RLS, schemi Zod all'ingresso, conferma solo con il pulsante.
- Telegram operativo solo su database locale isolato.

## Regole di riduzione (valgono per ogni operazione)

| Caso | Gesti richiesti |
|---|---|
| Consultazione chiara | Risposta diretta con fonte e orario. Zero conferme |
| Scontrino POS valido | Registrazione automatica. Zero conferme in BakeryOS |
| Scrittura umana ordinaria | Un riepilogo con i valori che il servizio applicherà, un solo gesto finale |
| Campo mancante | Si chiede solo quel campo; il resto del lavoro resta |
| Più righe dello stesso fatto | Una proposta, una conferma |
| Risposta persa | Recupero dell'esito con la stessa identità; mai un secondo effetto |
| Anomalie con la stessa causa | Un gruppo, una correzione |

## Conseguenze tecniche

- **Ruoli nel registro**: ogni azione dichiara i ruoli ammessi; la matrice è testata. Il JWT del canale
  è firmato per l'utente del mittente, quindi RLS e `assert_org_writer` valgono per lui, non per il titolare.
- **Idempotenza dell'effetto**: un'azione può dichiarare `idempotent: true` quando il servizio di dominio
  riconosce la chiave della proposta e conserva l'esito (`command_keys`, 089: stessa chiave e stesso
  contenuto → esito di allora; stessa chiave e contenuto diverso → `P0270`). Solo queste azioni vengono
  **riprese** da sole dopo un'interruzione fra scrittura e ricevuta, con gli stessi valori salvati nella
  proposta (`payload.applying`); le altre dichiarano l'esito incerto una volta e non ripetono nulla.
  Il primo servizio con questo contratto è il conteggio (`record_inventory_count`): saldo sotto lock,
  confronto con il saldo visto (`P0271`), movimento solo se la differenza non è zero.
- **Una conferma per chat e sito** (`modules/whatsapp/settle.ts`): la proposta è una riga sola; il sito la
  mostra in «Da confermare» a chi l'ha aperta e la conferma con la stessa presa in carico atomica e la
  stessa chiave. Chi arriva secondo trova l'esito. I permessi sono sempre quelli del momento della conferma
  o del recupero, mai quelli del momento della proposta.
- **Regime vendite** (`organizations.sales_regime`: `manual` | `pos`): impostazione del sito, mai della
  chat. Si attiva per organizzazione dopo il collaudo della sua cassa; durante il passaggio il regime
  attivo è dichiarato in Analytics e nelle risposte dell'agente.
- **Aggregati di vendita nel database** (giorno operativo `Europe/Rome`), separati dalla lista paginata.
  Un giorno senza flusso POS affidabile è «incompleto», non zero.

## R2 — vendite solo dalla cassa: com'è fatto (migrazione 090)

**Regime.** `organizations.sales_regime` nasce `manual`. Lo cambia il titolare dal sito
(`set_sales_regime`, scheda «Regime delle vendite» in `/sales/pos`): il regime `pos` è rifiutato senza
una cassa collegata e verificata (`P0273`), quindi nessun percorso viene spento prima che la fonte
esista. Nel regime `pos` il trigger `sales_regime_guard` respinge ogni vendita con fonte diversa da
`pos:%` (`P0272`): vale per il form, il Banco, l'agente e una scrittura diretta. Di conseguenza:

| Superficie | Regime manuale | Regime POS |
|---|---|---|
| Banco · vendita rapida, «Vendita manuale» | presenti | assenti: «Vendite dalla cassa» (scontrini di oggi) |
| `/sales/new` | form | pagina che spiega e rimanda; nessun comando |
| Prenotazione «Consegnato» | apre la vendita precompilata | chiude il ritiro e basta |
| Agente «Venduto 5 brioche» (`sales.record`) | riepilogo e conferma | nessuna proposta: spiega e mostra ciò che la cassa ha mandato |
| Proposta di vendita aperta prima del cambio | — | alla conferma non si applica |

**Identità dello scontrino.** `sales` è unica su `(organization_id, source, external_store_id,
external_sale_id)`: due casse con lo stesso numero sono due vendite; il reinvio non ne crea una terza;
lo storno cerca la vendita nel suo negozio. Un campo che manca non viene sostituito: senza data, senza
righe o senza quantità lo scontrino resta acquisito in `pos_events` come non registrato (visibile,
recuperabile dalla cassa); senza totale la vendita si registra con importo mancante, dichiarato.

**Quadratura.** `pos_day_closures` conserva la chiusura giornaliera dichiarata dalla cassa (numero di
scontrini e, se c'è, totale) per negozio e giorno: è il riferimento esterno che rivela gli scontrini mai
arrivati. `sales_daily(dal, al)` restituisce una riga per giorno di calendario `Europe/Rome` con la
copertura:

| Copertura | Significato | Nel grafico |
|---|---|---|
| `complete` | la chiusura coincide con gli scontrini ricevuti (anche a zero: zero vero) | `=` |
| `incomplete` | scontrini arrivati ma non registrati, o la chiusura ne dichiara di più | `!` |
| `unverified` | scontrini ricevuti, nessuna chiusura con cui confrontarli | `≈` |
| `open` | oggi | `…` |
| `no_data` | regime POS, giorno passato, nulla dalla cassa: **non è zero**, non ha barra | `?` |
| `manual` | giorno fuori dal regime POS: vendite inserite a mano | `M` |

**Analytics** (`components/analytics/SalesSection.tsx`, `modules/sales/{analytics,coverage,period}.ts`):
una barra per giorno del periodo (7 giorni, 30 giorni, mese, mese scorso, date scelte), la tabella
equivalente, i totali dell'intero periodo con le avvertenze accanto, il confronto con il periodo
precedente della stessa lunghezza (non calcolato se uno dei due ha giorni senza dati o incompleti), i
prodotti più venduti per quantità, e — aprendo un giorno — gli scontrini che lo compongono, 50 per
pagina. I totali vengono sempre da `sales_daily`, mai dalla pagina degli scontrini. Periodo, giorno e
pagina vivono nell'indirizzo. `/sales` porta qui conservando giorno e periodo; `/sales/<id>`,
`/sales/inbox` e `/sales/pos` restano dove sono e accendono «Analytics» nella Console.

**Parole.** Il valore mostrato è quello degli scontrini (lordo, annullati, netto): non si chiama
«incasso», perché i pagamenti non sono fra i dati ricevuti. Quantità (pezzi o porzioni) e importi stanno
in colonne separate; i prodotti più venduti sono ordinati per quantità, senza importo per prodotto (il
prezzo di cassa è per unità di cassa, la quantità registrata può essere in porzioni).

**Agente.** Tre letture nuove, per i tre ruoli: `sales.summary`, `sales.top_products`, `sales.receipts`
(`modules/whatsapp/handlers/sales.ts`). Usano le stesse funzioni di Analytics e dicono periodo, fonte,
orario di lettura, copertura e avvertenze. Una domanda sul passato («Quanto abbiamo venduto ieri?») è
una lettura; «Ieri abbiamo venduto 60 brioche» resta un racconto che non registra nulla.

**Limiti dichiarati di R2.**
- Il contratto reale del provider (campi, sedi, chiusura giornaliera, recupero dello storico, sconti,
  resi parziali, pagamenti) non è stato verificato su specifiche o campioni del provider: l'adattatore
  `mipos` legge i nomi di campo che già tollerava. Finché non lo è, il regime POS non va attivato su
  un'attività reale. La forma dell'evento di chiusura (`day_closure` / `z_report`) è un'ipotesi.
- Pagamenti, acconti e saldi non arrivano: nessun «incasso». Sconti e resi parziali non hanno un modello
  proprio: l'annullo è dell'intero scontrino.
- Il collegamento stabile fra prenotazione e scontrino non c'è: «Consegnato» non apre più una vendita,
  ma lo scontrino della torta non è legato alla sua prenotazione. Serve un riferimento sullo scontrino
  (dato del provider); un abbinamento a mano sarebbe un gesto in più.
- Il recupero dello storico dalla cassa a pagine (pull) non esiste: la cassa spinge gli eventi e li
  ripete; il recupero è il reinvio. Gli scontrini mancanti si vedono, non si richiedono da soli.

## R3 — ricevimento e documenti: com'è fatto (migrazione 091)

**Una voce sola, «Magazzino».** Il menu operativo passa da cinque voci a una: Scorte, Ordini,
Ricevimenti, Documenti e Movimenti sono le schede della stessa area (`components/warehouse/WarehouseTabs`,
`lib/warehouse-views.ts`). Gli indirizzi restano quelli di prima (`/inventory`, `/orders`, `/receipts`,
`/documents`, `/inventory/movements`), quindi segnalibri e link dei messaggi continuano a valere; tutti
accendono «Magazzino» nel menu, nel drawer e nella barra in basso (che diventa Oggi · Produzione · Banco ·
Magazzino). Ogni vista ricorda i filtri dell'ultima visita (cookie `bo_wh_<vista>`, 30 giorni, mai dati):
tornando da un'altra scheda si ritrova la stessa selezione. Ordini e Documenti hanno ricerca e filtro di
stato; la scheda di un ordine mostra i suoi ricevimenti e documenti, quella di un documento porta a
ricevimento, ordine e anomalie. Il workspace fornitore non cambia.

**Identità di acquisizione.** Un documento acquisito ha un'impronta del file
(`commercial_documents.content_sha256`, unica per organizzazione) e un'identità commerciale: fornitore,
tipo, numero, data. Le regole, uguali per sito e chat (`documents.acquireDocument`,
`goodsReceipts.acquireDocument`):

| Caso | Esito |
|---|---|
| Stesso file | si torna al documento (e al suo ricevimento): nessun secondo documento, nessuna riga in più |
| Altro file, stessa identità, documento di allora senza righe (foto poi PDF) | è lo stesso documento: le righe lette si aggiungono una volta |
| Altro file, stessa identità, documento già compilato | **si chiede**: correzione (`twin_relation = correction`) o documento distinto (`distinct`). Senza scelta non nasce nulla |
| Acquisizione interrotta (testata senza righe, file non archiviato, confronto non fatto) | il passaggio successivo la completa |

Numero e data da soli non bastano: senza fornitore non si deduce nulla. La foto del DDT aperta dalla chat
porta nel documento numero e data letti; senza, il PDF dello stesso DDT caricato dal sito non veniva
riconosciuto e apriva un secondo ricevimento (difetto trovato dal collaudo 13 e chiuso). Un DDT il cui
ricevimento è già contabilizzato non ne apre un altro: lo stesso foglio non giustifica un secondo carico.
L'esito di un'acquisizione è **per parti** (documento, file, confronto): se il file non si archivia lo si
dice, e nessuna risposta dice «fatto» per intero.

**Scanner.** Ogni scansione fisica ha una chiave (`scanKey`) generata dal dispositivo e passa da
`apply_receipt_scan`: l'incremento avviene nel database sulla riga bloccata (`qty = qty + n`), non più
come «leggo, sommo, scrivo». Due scansioni simultanee sono due incrementi; lo stesso invio ripetuto è un
replay senza effetto (`purchase_receipt_scans`); la stessa chiave con dati diversi è rifiutata (`P0281`).

**Confronto a tre.** `modules/documents/compare.ts` (puro) confronta ordinato, ricevuto e documentato
nella stessa unità (`lib/units`): 4000 g sono 4 kg, 5 g non sono 5 kg, kg contro pezzi è
`unit_mismatch` e i numeri nudi non si confrontano. Un DDT sotto l'ordinato è una **consegna parziale**
(nota con il residuo), non un'anomalia; più DDT e più fatture sullo stesso ordine si sommano (fattura
cumulativa); fatturare più del ricevuto è `received_mismatch`. Ogni riga ha una provenienza
(`document_line_items.source`: `operator`, `document_read`, `order_copy`; le righe caricate dal
fornitore sul proprio ordine nascono `order_copy`).
Un documento **non** diventa «verificato» quando:

| Limite | Perché | Come si chiude |
|---|---|---|
| `order_copy` | le righe sono copiate dall'ordine: confrontarle con l'ordine non prova nulla | «Ho controllato le righe» sul documento (solo chi scrive) |
| `partial_reading` | fonte tagliata **nella tabella** (o in un punto non localizzabile): una riga non letta non è una riga mancante | acquisire il documento intero |
| `received_differs` | il DDT non ha un suo ricevimento e il documentato non coincide con il ricevuto dell'ordine | da solo: alla chiusura del ricevimento i documenti dell'ordine si riconfrontano (`refreshOrderComparisons`) |

**Prezzi.** `document_line_items.unit_price` e l'anteprima lavorano a 8 decimali, come il registro: una
variazione da 0,45 a 0,46 €/kg su un prodotto tenuto in grammi non risulta più «uguale». Regola temporale
esplicita: un prezzo da fattura non sostituisce un prezzo corrente **più recente** della data della
fattura (`P0280`). La data di validità del prezzo corrente è la data della fattura (fonte `invoice`), la
data dell'ordine (fonte `order_receipt`: il prezzo è quello pattuito all'ordine, non quello del giorno di
arrivo) o il giorno di registrazione (le altre fonti), nel fuso `Europe/Rome`. Le righe tardive sono
mostrate come tali; si applicano solo con una richiesta esplicita dal sito (`p_allow_late`), mai dalla
chat.

**Agente.** `documents.query` risponde a «Mostrami fatture da verificare» con tipo, fornitore, data e
**causa** di ciascun documento; la stessa differenza su più righe è una causa sola
(`modules/documents/cause.ts`). `documents.apply_prices` (nuova, solo chi scrive) mostra prima → dopo e
applica i prezzi di una fattura verificata; le righe tardive le dichiara e non le applica. Nel confronto
da foto la scelta fra più ordini mostra il contenuto di ciascuno, non tre pulsanti con la stessa data.
Registro: 40 azioni.

**Ruoli.** Le policy della 027 lasciavano scrivere documenti, righe e anomalie a qualunque membro, viewer
compreso: con la 091 un aggiornamento diretto sarebbe bastato a far risultare verificato un documento.
Policy restrittive sulle tre tabelle (INSERT, UPDATE, DELETE solo per ruoli diversi da viewer) e stesso
controllo nel servizio (`requireWriterOrg`). La lettura non cambia.

**Integrazione del 3 dicembre 2026: DDT reale a colonne.** Un DDT vero fotografato sul banco di prova
locale (15 righe, trascrizione completa) veniva fermato da «La foto sembra tagliata» per uno slogan
pubblicitario interrotto nell'intestazione, mostrava i primi 600 caratteri di recapiti e banche e, una
volta letto, prendeva le quantità dalla colonna Colli, perdeva la riga in CFZ e non trovava il numero.
Da allora (`modules/whatsapp/reading.ts`, `modules/goods-receipts/ddt-table.ts`):
- un taglio ha una **zona**; ferma il flusso e rende la lettura parziale solo se cade sulla tabella o
  non si riesce a collocarlo. Numero, data o totale tagliati aprono quel solo campo. Slogan, sfondo e
  aree coperte non fermano nulla. Nessuna lista di slogan, nessuna eccezione per fornitore;
- con un'intestazione di colonne esplicita le righe si leggono **per colonna**; un'unità che il
  gestionale non conosce (CFZ) non si converte: si chiede. Codice cliente, data del trasporto e
  scadenza non diventano numero, data del documento e lotto;
- trascrizione completa ma righe non ricostruite = limite dell'elaborazione, dichiarato come tale e
  senza chiedere un'altra foto; trascrizione senza tabella = nessun documento completo dedotto;
- il messaggio è un riepilogo dei campi estratti («Ho riconosciuto il DDT n. … di …, del …. Ci sono N
  righe da verificare e il totale indicato è … euro.») con «Archivia DDT · Apri ricevimento ·
  Confronta ordine»; fotografare un DDT continua a non caricare il magazzino.
Prove su documenti sintetici con la stessa struttura: `goods-receipts/__tests__/ddt-table.test.ts`,
`whatsapp/__tests__/ddt-columns.test.ts`, `whatsapp/__integration__/16-ddt-colonne-completezza.itest.ts`.

**Seconda integrazione, la sera del 3 dicembre 2026 (prima prova con il provider reale).** La stessa
pagina, rifotografata sul banco con il codice nuovo, è stata fermata di nuovo: il trascrittore usava
«fonte tagliata» per le celle vuote (due scadenze non stampate, i pesi del piede detti «tabella», un campo
vuoto dell'intestazione) e la regola si fidava della zona dichiarata. Inoltre due letture della stessa
pagina davano quantità diverse su quattro righe, e l'importo di riga mostrava quale era sbagliata. Da allora:
- la zona di un taglio si decide da **dove cade ciò che l'avviso cita**; la zona dichiarata dal
  trascrittore è l'ultima risorsa. Un avviso su una riga già letta, a tabella chiusa dal piede, è un
  dubbio su quella riga e non sul documento;
- **controllo aritmetico per riga**: quantità × prezzo × sconto deve dare l'importo. Se non torna, la
  quantità non si salva in silenzio: il canale chiede quale registrare, mostrando il valore letto e, se
  esiste, quello che fa tornare i conti. Decide chi ha il foglio; il parser non corregge.

**Terza integrazione, 3 dicembre 2026 (prezzi di un DDT valorizzato).** Archiviando dal canale il
documento conteneva solo quantità e unità: prezzi, importi e totale, già letti e usati per il controllo
aritmetico, andavano persi. Ora `documents.archive_source` salva per ogni riga il prezzo netto per unità
registrata (importo stampato ÷ quantità registrata), **solo se i conti della riga tornano**, e il totale
solo se è la somma degli importi stampati. Una riga che non torna resta senza prezzo; un totale con IVA
o spese non si salva come totale delle righe e il riepilogo lo dice. Vale per il DDT, non per la fattura
fotografata. Nessun prezzo del catalogo cambia: lì un prezzo entra solo da una fattura verificata, con
la sua conferma, e il database lo impone (`P0215`). Nel confronto con l'ordine un prezzo del DDT diverso
da quello ordinato diventa una differenza da guardare.

**Limiti dichiarati di R3.**
- La lettura di una pagina di DDT con il provider reale impiega circa 44 s, su un timeout predefinito di
  45 s (`OPENCODE_TIMEOUT_MS`): in produzione va alzato prima di accendere le foto. L'ultima frase del
  prompt («una cella vuota non è un taglio») non è ancora stata riprovata sul provider.
- Il controllo aritmetico non c'è sui DDT senza prezzi e non vede errori sotto lo 0,5% dell'importo: lì
  una cifra trascritta male passa. Le righe aperte si chiedono una alla volta.
- Il lettore per colonne non vale per l'import PDF dal sito, che usa ancora il parser a testo libero.
- La lettura in chat di una fattura riporta le quantità, non i prezzi di riga: `documents.apply_prices`
  vale per le fatture che hanno prezzi (registrate dal sito o caricate dal fornitore).
- La foto scattata dal sito non viene letta: senza numero e data si riconosce solo come stesso file.
- Se la data del DDT non si legge, il documento prende il giorno di acquisizione (dichiarato in nota):
  lo stesso DDT riacquisito un altro giorno da un altro file non verrebbe riconosciuto.
- Un prezzo a mano registrato dopo la data di una fattura la rende tardiva: è la regola, lo sblocco è
  esplicito e solo dal sito. Un prezzo tardivo non applicato non entra nello storico.
- Le note di credito non vengono sottratte dal fatturato cumulato dell'ordine.
- Una proposta della chat che deve riallegare il file originale si conferma dalla chat, non dal sito.
- `lib/database.types.ts` è aggiornato a mano (lo stack locale non è collegato al generatore).

## R4 — produzione, banco e lotti: com'è fatto (migrazione 092)

**«Scarica per ricetta» non è più un ingresso.** `/production/quick` resta come indirizzo e rinvia a
`/production?registra=1[&recipe=<id>]#registra` conservando la ricetta (`lib/production-links.ts`): il
gesto «Produzione fatta» vive dentro Produzione, accanto al piano del giorno. Nessun file dell'app
collega più l'indirizzo vecchio (controllo in `lib/__tests__/nav-commercial.test.ts`).

**Produzione: ottenuto effettivo, una volta sola.** `quick_produce` e `complete_production_plan` ricevono
la chiave della richiesta (089), i pezzi **ottenuti** e, per la rapida, l'impronta di resa e dosi della
ricetta vista nella proposta (`recipe_production_fingerprint`).

- A banco entrano i pezzi ottenuti. Il consumo degli ingredienti resta **infornate × ricetta** ed è
  dichiarato come calcolo (`consumption_basis = 'recipe'`): una resa diversa non riduce in proporzione
  gli ingredienti. Chi ha fatto meno infornate corregge il numero di infornate.
- Stessa chiave e stessi dati → esito di allora, nessun secondo consumo. Stessa chiave e dati diversi →
  `P0270`. Ricetta cambiata fra proposta e conferma → `P0274`: la conferma si ferma e il riepilogo viene
  rifatto con la ricetta nuova.
- Le infornate già registrate dalla rapida non vengono riscaricate dal completamento (063, invariato).
  Il reinvio del completamento restituisce l'esito registrato, non «piano già completato».
  **Corretto in R5 (093):** fino alla 092 la rapida si *sommava* alle infornate previste; ora conta prima
  fra quelle. Vedi «R5».
- Nel canale: «Ho sfornato 92 brioche rispetto alle 100 previste» → una proposta con «ottenuti 92 su 100
  previsti: a banco carico 92», una conferma. `production.quick_produce` e `production.plan_complete`
  sono `idempotent: true`.

**Lotti coerenti con il registro.** Scarto e reso al fornitore di una materia prima scalano anche i lotti
(`inventory_movement_lots` collega movimento e lotti): prima il registro scendeva e i lotti no.
`record_stock_exit` riceve la chiave e, se serve, il lotto: lo scarto prende prima i lotti scaduti e poi
FEFO; il reso con più lotti aperti chiede quale (`P0057`) e non supera il lotto indicato (`P0054`).
La quantità che il registro ha e i lotti no è **dichiarata** nell'esito («senza lotto») e in
`v_inventory_lot_coverage` (quota senza lotto, lotti oltre il registro, quota in lotti scaduti): nessuna
compensazione automatica. La produzione continua a non consumare lotti scaduti (066) e lo dice
(`expired_lots_skipped`). Sito: `/inventory/movement` mostra i lotti aperti e la copertura; canale:
`inventory.waste` risponde con i lotti da cui è uscita la quantità.

**Chiusura del banco: tre fatti distinti.** Per ogni prodotto si dichiarano i pezzi **contati** e quelli
**scartati**; i **conservati** sono la differenza e restano a banco. `close_counter_batch` (v3) registra:

| Fatto | Come entra nel registro |
|---|---|
| contati ≠ registrati | `manual_adjustment` della differenza: rettifica di conteggio, **né vendita né scarto** |
| scartati | `waste`, mai oltre i contati (`P0058`) |
| conservati | nessun movimento: restano nel saldo |

Ogni riga è salvata in `counter_counts` con il saldo visto; il saldo cambiato nel frattempo ferma la riga
(`P0053`) e le altre proseguono. Una riga fallita si riprende con la stessa chiave. I prodotti con saldo
negativo compaiono nella pagina di chiusura con l'avviso, non selezionati. Lo scarto puntuale
(`record_finished_goods_waste`) ha chiave e non supera il saldo a banco (`P0059`).
Nel canale `counter.close` resta una sola azione (il registro ha ancora 40 azioni): «Sono rimaste 7
brioche» è una rilevazione (nessuno scarto); «Butto 2 brioche e ne conservo 5» porta contati 7, scartati
2, conservati 5; «Chiudo il banco: avanzate 4 brioche» senza dire la destinazione fa una domanda sola con
due pulsanti, «Li butto» / «Li conservo». `counter.close`, `counter.waste` e `inventory.waste` sono
`idempotent: true`.

**Prove.** `supabase/tests/reduction_production_lots_closing.test.sql`; integrazione
`modules/whatsapp/__integration__/14-produzione-banco-lotti-r4.itest.ts` (collaudi 11 e 12); e2e
`e2e/tests/993-produzione-banco-r4.spec.ts`.

### Limiti dichiarati di R4

- Le righe `{quantity}` della 077 (chiamate vecchie di `close_counter_batch`) restano valide e non hanno
  il controllo dello scartabile sul contato.
- Fra il calcolo dell'impronta e la lettura delle dosi resta una finestra minima, mitigata dal blocco
  `for share` sulla ricetta.
- `record_inventory_movement` (059) attribuisce i lotti in automatico anche per il reso; il lotto
  esplicito passa da `record_stock_exit`, che è la via del sito e del canale.
- Un conteggio di materia prima sotto la somma dei lotti è visibile (`lots_excess_quantity`), non compensato.
- Dal canale non si registra un reso al fornitore (solo dal sito) e non si raccolgono i pezzi ottenuti al
  completamento del piano (solo dal sito). Lo scarto di più prodotti finiti in un solo messaggio non è gestito.
- «Ho sfornato 92 pezzi» senza il prodotto fa chiedere il nome: nessuna deduzione dal piano del giorno.
- Alla chiusura, la destinazione non detta costa un tocco in più: è il prezzo di «nessuno scarto implicito».
- `lib/database.types.ts` è aggiornato a mano.

## R5 — coda per cause, giornata completa, misura: com'è fatto (migrazione 093)

**Coda per cause.** «Da confermare» (`/activity?coda=oggi`) mostra, dopo le proposte aperte in chat, le
eccezioni raggruppate per **causa**: una causa, una voce, una correzione. Il raggruppamento è un modulo
puro (`modules/activity/decision-queue.ts`), alimentato da letture che esistevano già
(`modules/activity/queue-service.ts`, con `settleSources`: una fonte che non si legge è dichiarata, mai
trasformata in «nessuna eccezione»). Lo usano il sito (`components/today/CauseQueue.tsx`) e il canale
(`queue.causes`, «cosa c'è da decidere?»): stessi gruppi, stesse parole.

| Causa | Occorrenze | Correzione | Una correzione chiude tutto? | In chat |
|---|---|---|---|---|
| scontrini falliti (`pos_failed`) | scontrini con lo stesso errore | elenco degli scontrini fermi | no | solo dal sito |
| prodotto di cassa non collegato (`pos_unmapped`) | righe di scontrino con quel codice | collegare il prodotto alla ricetta | **sì** (il collegamento riprende tutte le righe) | no: è un'impostazione |
| banco sotto zero (`counter_negative`) | prodotti | «Registra produzione fatta» con la ricetta già scelta | no | «Ho sfornato …» |
| documenti (`document`) | documenti con la stessa causa (`documents/cause.ts`) | il documento | no: ognuno va guardato | «Documenti da verificare» |
| lotti scaduti (`lots_expired`) | ingredienti | scarto con tipo e ingrediente già scelti | no | «Butto … scaduto» |
| lotti oltre il registro (`lots_excess`) | ingredienti | scheda dell'ingrediente (conteggio) | no | «Ho contato …» |

La colonna «chiude tutto» è dichiarata nel gruppo (`fix.resolvesAll`) ed è vera solo dove è dimostrata:
il collaudo collega il prodotto dal sito e verifica che le 30 righe ferme ripartano e la voce sparisca.
Dove non lo è la pagina non lo promette. La quota «senza lotto» (`lots_unattributed`) **non** entra nella
coda: è la condizione normale di chi non usa i lotti, e riempirebbe la coda di rumore. Resta visibile
nella scheda dell'ingrediente e nel movimento.

La correzione porta il contesto con sé: `/inventory/movement?tipo=waste&ingrediente=<id>` apre lo scarto
con tipo, ingrediente e **unità dell'ingrediente** già scelti (solo `waste` e `return_to_supplier`, solo
un ingrediente dell'organizzazione: nessun valore arbitrario dall'indirizzo). Sulla stessa pagina una
causa compare una volta: la voce «lotto scaduto» di «Cose da fare oggi» si ritira quando la coda per
cause la mostra già (`FocusTask.covers`).

**Tre letture nuove nel canale** (`handlers/insights.ts`, registro a 43 azioni, tutte `READERS`):

| Azione | Domanda | Fonte, la stessa del sito |
|---|---|---|
| `costs.recipe_change` | «perché il costo della brioche è cambiato?» | `reporting/cost-trend`: ricetta di oggi ai prezzi di 30 giorni fa, con il prezzo che è cambiato e la sua origine |
| `purchases.spend` | «quanto abbiamo speso questo mese?» | `v_monthly_purchase_spend` (ordini ricevuti) |
| `queue.causes` | «cosa c'è da decidere?» | la coda per cause |

Sono calcoli e lo dicono: il costo confronta la ricetta **di oggi** ai prezzi di allora (le dosi non hanno
uno storico); senza un prezzo registrato a quella data risponde «non posso confrontarlo», non zero; la
spesa è quella degli ordini ricevuti ai prezzi dell'ordine, non fatture né pagamenti.

**«Ho sfornato» conta fra le infornate del piano (093).** Difetto riprodotto dal collaudo del cambio
turno: piano con 2 infornate di brioche, al mattino «ho sfornato 20 brioche», la sera «completa il
piano» → 3 infornate scaricate e 60 pezzi a banco per 2 infornate fatte. Dalla 063 la rapida si sommava
sempre alla riga del piano. Ora le infornate dette contano prima fra quelle previste e non ancora
registrate; solo l'eccedenza allunga il piano; senza righe previste, o a piano completato, si aggiunge
come prima. Il rapporto porta `plan_line` (`from_plan`, `extra`, `remaining`) e lo dicono sia il
riepilogo prima della conferma («questa la conto fra quelle, non in più. Ne resterà 1 da fare.») sia la
ricevuta («contata fra le 2 del piano: ne resta 1 da fare»). Firma e permessi della funzione invariati.

**Altri difetti trovati dalla giornata simulata e chiusi, ciascuno con una prova che prima falliva:**

- «cosa manca?» veniva corretto in «cosa manda?» e restava senza risposta; «cosa devo ordinare?» finiva
  sullo stato degli ordini. Ora sono le scorte sotto soglia (`interpret.test.ts`).
- La foto di una ricetta intestata «Ricetta» veniva importata come «Ricetta 1» (`reading.test.ts`).
- Un ritiro non si poteva chiudere dalla chat: «ha ritirato» su una prenotazione confermata rispondeva
  che il passo successivo era «In produzione», stato che il canale non sa impostare. Ora da «Confermato»
  in poi un fatto avvenuto porta con sé i passi in mezzo (`customers/status-path.ts`: solo transizioni
  ammesse, una dopo l'altra, dichiarate nel riepilogo). Da «Da confermare» non si salta nulla: la
  conferma è una decisione.
- «è» divideva le frasi come una «e» congiunzione («perché il costo … è cambiato?» diventava due frasi).
- Movimento di magazzino dal sito: l'unità partiva sempre da «g» (su un prodotto in litri il primo invio
  veniva rifiutato) e dopo un errore i menu mostravano «Acquisto ricevuto» e nessun ingrediente mentre il
  pulsante diceva «Registra scarto». Ora unità dell'ingrediente, e un errore non cancella nulla (e2e 994 C4).
- Il collaudo R4 della chiusura parziale leggeva gli esiti per posizione: dipendeva dagli id casuali delle
  ricette. Ora li abbina per chiave, come sito e chat (nessun cambio al prodotto).

**Prove.** Unità: `modules/activity/__tests__/decision-queue.test.ts`, `customers/__tests__/status-path.test.ts`,
`production/__tests__/completion-report.test.ts`, `whatsapp/__tests__/{interpret,reading,registry,reduction-coverage}.test.ts`,
`lib/__tests__/today-focus.test.ts`. SQL: `supabase/tests/reduction_quick_produce_plan.test.sql`. Integrazione:
`modules/whatsapp/__integration__/15-giornata-completa-r5.itest.ts` (letture nuove, coda per cause, giornata
completa per persona, cambio turno, rete intermittente). e2e: `e2e/tests/994-coda-per-cause-r5.spec.ts`
(desktop, telefono, tablet 768 px, tastiera, bersagli ≥ 44 px, tabella equivalente al grafico).

### Limiti dichiarati di R5

- **R06** (lettore dei colli) resta fuori dal canale: è un dispositivo collegato al sito.
- **A07** «Spesa e incassi del periodo» è coperta con lo stesso limite del sito: BakeryOS non registra
  pagamenti, quindi «incassi» è il valore degli scontrini e «spesa» è quella degli ordini ricevuti. La
  lettura prudente che non conta A07 è 42 su 44.
- `costs.recipe_change` non vede una modifica alle dosi (non hanno storico) e guarda 30 giorni fissi.
- La coda per cause non raggruppa le proposte aperte in chat (restano una per riga, sopra la coda) e non
  include la quota senza lotto. I collegamenti di cassa non si fanno dalla chat (impostazione).
- Dalla chat non si imposta «In produzione» su una prenotazione: non serve più per chiudere un ritiro,
  ma chi vuole quello stato intermedio lo segna dal sito.
- Il ritiro in un gesto fa più scritture in sequenza (una per transizione), non una transazione: se si
  ferma a metà lo stato è comunque valido e la conferma successiva riparte da lì.
- La 093 cambia il significato di «ho sfornato» quando il piano prevede quella ricetta. Chi la usava per
  dire «in più rispetto al piano» ora lo legge nel riepilogo prima di confermare, e a piano esaurito
  l'infornata resta in più come prima.
- Nomi di prodotto nelle frasi suggerite per la chat sono in minuscolo («latte intero»).

## Addendum — DDT → catalogo → ricevimento: com'è fatto (migrazione 094)

**Problema riprodotto (4 dicembre 2026).** Un DDT reale di 15 righe letto sul banco di prova finiva in
archivio come testo: il catalogo aveva pochi ingredienti, dal canale non si poteva creare un prodotto e
«arrivato» andava ridettato riga per riga. Tre delle quindici righe risultavano «collegate», ma per
**contenimento del nome**: una descrizione che conteneva «farina» diventava l'ingrediente «Farina 00».
Con un ordine aperto, la conferma falliva con un errore di appartenenza della riga (la sessione appena
creata non era visibile all'istruzione che la leggeva).

**Decisione.** Un solo comando, una sola conferma. `receive_delivery_note` (094) crea i prodotti che
mancano, salva i collegamenti scelti, scrive le righe con ciò che il documento riporta e carica la merce
dichiarata arrivata, in una transazione; lo stock si muove comunque solo da `complete_purchase_receipt`.
Non è un percorso contabile nuovo: è il ricevimento di sempre, e il sito prosegue sullo stesso
ricevimento con i servizi di sempre.

| Punto | Com'è fatto |
|---|---|
| Documento ≠ arrivo | `qty_documented` / `document_unit` (ciò che il foglio riporta) restano distinti da `qty_received` + `received_basis` (`as_document`: confermato come da DDT · `stated`: quantità detta). La foto non carica nulla; il tap dichiara l'arrivo |
| Collegamenti | Una scelta, mai una somiglianza (`goods-receipts/item-links.ts`): verificato per organizzazione + fornitore + codice (o descrizione), poi codice = SKU dello stesso fornitore, poi nome identico e unico. Il resto sono candidati mostrati in **una** domanda raggruppata. La scelta si salva (`supplier_item_links`) e non si richiede più, da chat o da sito |
| Prodotti nuovi | Nome, unità della riga, fornitore già in anagrafica, codice articolo. Nessun prezzo, conversione, lotto, scadenza o aliquota inventati. Nessun fornitore nasce dalla chat |
| Quantità | Colonna Quantità (4 colli · KG · 40,0 = 40 kg). Unità non convertibile, quantità dubbia, tabella tagliata: domanda mirata oppure riga **aperta con il motivo**; una lettura incompleta non diventa «tutto ricevuto» (`incomplete` → ricevimento `partial`) |
| Una conferma | Il riepilogo dichiara tutti gli effetti («creo N prodotti, collego le righe indicate, registro la merce ricevuta»). Risolvere un'ambiguità non è seguita da un secondo «sei sicuro?». «Aggiungi i prodotti» è un'azione a sé: una conferma, nessun carico |
| Garanzie | Zod all'ingresso; ruolo e organizzazione ricontrollati nel database (`assert_org_writer`, FK composite); chiave di comando legata al contenuto (`P0270` se cambia); stato visto nel riepilogo confrontato sotto lock (`P0290`); un prodotto nuovo proposto da due operatori nasce una volta; nessuna fusione per nome; un errore annulla tutto |
| Ordine | Con un ordine inviato del fornitore il ricevimento è la sessione dell'ordine: ordinato, documentato e ricevuto sulla stessa riga. Senza ordine: ricevimento libero. Una fattura successiva non apre questo percorso |
| Ripresa | Stesso DDT (file o fornitore + numero + data): esito o **solo** residuo. Doppio tap, risposta persa, riavvio, chat e sito insieme: un effetto. L'allegato è un passo fuori dalla transazione e la ricevuta ne dichiara lo stato |
| Sito | La pagina del ricevimento mostra, con le stesse parole, «Sul DDT: …», la provenienza e la riga rimasta aperta («Da collegare» / «Riga aperta»). «Associa» e «Crea prodotto» salvano il collegamento verificato. Una correzione dal sito invalida il riepilogo aperto in chat |

**Difetti corretti, con la prova che fallisce prima e passa dopo:** collegamento per contenimento
(`goods-receipts/__tests__/matching.test.ts`, `whatsapp/__tests__/ddt-links.test.ts`); sessione dell'ordine
non vista dalla RPC (`supabase/tests/ddt_catalog_receiving.test.sql`, casi 8h–8l); bozza persa
sull'eccedenza di un ordine e falsa «riga non ordinata» nel confronto (collaudi 16 e 17).

### Limiti dichiarati dell'addendum

- Lotti e scadenze letti dal DDT non entrano nel carico: si aggiungono dal sito sulla riga.
- Nel confronto con l'ordine non si cerca un ingrediente per nome e non si creano prodotti: lì si sceglie
  fra i candidati ordinati o si lascia la riga non collegata.
- L'eccedenza oltre il residuo di un ordine non si carica dalla chat (P0046 resta nel motore): si registra dal sito.
- Il file originale vive nella chat: una conferma dal sito registra il carico e dichiara l'allegato non collegato.
- Un DDT senza numero si riconosce solo dallo stesso file.
- «Apri ricevimento» e «Aggiungi i prodotti» non hanno un pulsante nel menu (tre pulsanti): si scrivono.
- Nessuna prova con MiMo, Meta o Telegram reali; la 094 non è applicata in produzione (runbook §32).

> Superati dall'addendum successivo (migrazione 100): lotti e scadenze, l'eccedenza d'ordine e l'allegato.

## Addendum — una foto, una pratica: il DDT passa sempre dalla pratica (migrazione 100, 10 dicembre 2026)

**Motivo.** Con la 094 il riepilogo «Merce arrivata» caricava in un colpo, ma **lotti, scadenze e prezzi
letti dal DDT si perdevano**: non c'era un posto dove tenerli fra la foto e il carico, e il sito li doveva
ridettare. Lotti, scadenze e prezzi (solo documentali, ADR 007) richiedono la **pratica**: un ricevimento in
bozza aperto dalla foto, con il documento archiviato e le sue righe, che si riprende da chat o dal sito.

**Decisione (scelta A).** Ogni DDT con righe lette passa dalla pratica (`receipts.practice_open` →
`receipts.practice`); il riepilogo 094 resta per le frasi senza righe lette e per «aggiungi i prodotti».
Due condizioni, verificate dai collaudi:

1. **Un DDT pulito non costa più tocchi di prima**: foto → «Merce arrivata» (apre la pratica da solo, nessun
   «Apri pratica») → «Registra carico». Due tocchi, come con la 094. Ogni eccezione costa una domanda e un
   «Salva»; solo «Registra carico» muove il magazzino.
2. **Le invarianti del carico restano** (collaudi 17 e 35 portati: cambiano solo le asserzioni sui pulsanti
   e sui testi, non quelle sugli effetti): lettura parziale che non chiude; unità non convertibile → riga
   aperta, mai una conversione inventata; nessun fornitore creato dalla chat; «riga 3: 2 kg» cambia solo la
   terza riga, e per nome con due righe uguali si chiede quale; righe uguali separate fino a
   `purchase_receipt_lines` e al magazzino; la stessa foto rimandata riprende la pratica senza un secondo carico.

| Punto | Prima (094) | Ora (100) |
|---|---|---|
| Lotti e scadenze letti | persi; dal sito | sulla riga, con provenienza (`read` / `confirmed` / `corrected`), fino al carico |
| Prezzi del DDT | non salvati sulle righe | salvati sul documento come **solo documentali**; il catalogo lo cambia una fattura verificata |
| Allegato | fuori dalla transazione, dopo il carico | archiviato all'apertura: la conferma dal sito trova la foto già collegata |
| Stessa foto rimandata | esito o residuo | riprende la pratica dov'era (zero letture AI); se è chiusa lo dice e non carica |
| Secondo DDT di un ordine che ha già un ricevimento aperto | entrava nella sessione dell'ordine: «riga 1: 2 kg» sul residuo, l'eccedenza dal sito | entra nella **stessa** sessione dell'ordine (061: una sola), con righe e foto sue: «2 kg sull'ordine + 3 kg fuori ordine», residuo chiuso. La pratica è (ricevimento, documento): le sue righe sono quelle collegate dalle righe del documento (`document_line_items.receipt_line_id`); la pagina del ricevimento mostra ogni DDT con la sua pratica e il suo file. «Registra carico · DDT N» carica **solo** le righe di quel documento (con lotti e parte fuori ordine); le bozze dell'altro DDT restano bozze |
| Eccedenza sull'ordine | dal sito | «4 kg sull'ordine + 3 kg fuori ordine» (figlia `#fuori-ordine`) |
| Tocchi su un DDT pulito | 2 | 2 |

**Limiti.** Una riga con un'eccezione costa un tocco «Salva» in più rispetto alla domanda raggruppata della
094. Un prodotto nuovo nasce al «Salva» dei collegamenti (lo dichiara: senza prezzo, scorta 0), non a
«Registra carico»: una pratica abbandonata lascia prodotti e collegamenti al fornitore, mentre la 094 senza la
conferma unica non creava nulla. Il guasto di un passo accessorio (prezzo sul documento) non tocca il carico e si
rifà alla ripresa («Completa prezzi», collaudo 37): il caso dell'allegato fallito non esiste più, perché la foto si
archivia all'apertura. Nella sessione di un ordine con più DDT «Registra carico · DDT N» carica SOLO le righe di quel
documento: quelle che le righe del documento archiviato puntano (`document_line_items.receipt_line_id`) con le loro parti
(lotti, `#fuori-ordine`). Il corpo del carico è uno solo (`post_receipt_lines`, interna): `complete_purchase_receipt`
lo chiama senza perimetro (il sito che conferma l'intero ricevimento non cambia), `receive_delivery_note` con il
perimetro del documento; lo stato del ricevimento si calcola sul caricato e resta `partial` finché un altro DDT ha
quantità in bozza. Sotto lock dell'ordine il database ricontrolla il ricevuto della riga d'ordine visto nel riepilogo
(`seen_order_received`, P0290 'order'): se un altro DDT ha caricato sulla stessa riga d'ordine serve un riepilogo nuovo;
una modifica alle righe di un altro DDT (la farina del 5801) non invalida il riepilogo del 5802. La ricevuta elenca
tutti e soli i movimenti della conferma, e il riepilogo li conta allo stesso modo («carico a magazzino 2 righe» = 2 kg
sull'ordine + 3 kg fuori ordine). Residuo già a zero (ordine ancora aperto per altre righe): tutta la riga entra fuori
ordine. Più lotti oltre il residuo (residuo 2, DDT 1 kg LZA + 4 kg LZB): il residuo riempie i lotti nell'ordine del DDT
(LZA 1 + LZB 1 sull'ordine), il resto dello stesso lotto entra fuori ordine (LZB 3) con la sua scadenza; regola fissa,
non scelta da chi opera. L'anteprima mostra i 5 kg letti, i 2 sull'ordine e i 3 fuori ordine con lotto e scadenza; la
ricevuta segna ogni parte «sull'ordine» o «fuori ordine» e chiude con una riga per la riga del DDT divisa. Sul sito la
riga derivata dice «3 kg fuori ordine, dalla riga del DDT r.1» («sul DDT non si legge» resta per una quantità
illeggibile). Dal sito la stessa conferma per documento è «Registra questo DDT» nel pannello della pratica: stessa anteprima, stessi
controlli e stesso comando della chat (`modules/whatsapp/site-practice.ts`); se l'anteprima è cambiata dopo che la pagina
l'ha mostrata (residuo dell'ordine, altra conferma) non registra e mostra la ripartizione nuova. La conferma dell'intero
ricevimento dal sito resta un'altra azione: non divide (P0046 come prima) e rimanda al pannello. Le righe senza documento (aggiunte dal sito o precompilate
dall'ordine) le carica solo la conferma dell'intero ricevimento dal sito. Collaudi: integrazione 38 (anche due tocchi in
parallelo e tocco + conferma intera dal sito in parallelo) e 39 (più lotti oltre il residuo), SQL
`ddt_two_documents_one_order` e `ddt_lots_over_residual`, integrazione 40 (dal sito: anteprima, residuo cambiato, vecchio pulsante, conferme simultanee sito + chat), e2e 86 T10 e T11
(tablet: foto in Telegram, registrazione nell'app). La promozione dei prezzi DDT → catalogo resta un punto aperto dell'ADR 007 (fattura verificata,
`documents.apply_prices`). La migrazione 100 è solo locale: nessuna prova con Telegram, Meta o MiMo reali.

## Misura del 90%

Campione di attività quotidiane per ruolo in `reports/reduction-system/activity-sample.json`, definito
prima dell'implementazione. Le esclusioni sono dichiarate lì; un'attività difficile non esce dal
denominatore. Il rapporto distingue: capacità nel registro, prova d'integrazione, misura sul campo.

| Livello | Che cosa dice | Dove sta | Valore dopo R5 |
|---|---|---|---|
| **Obiettivo** | il 90% delle attività quotidiane di ogni persona si conclude in chat | questo ADR | 90% |
| **Strutturale** | l'azione esiste nel registro ed è permessa al ruolo della persona | `whatsapp/__tests__/reduction-coverage.test.ts` | 43 su 44 (prudente, senza A07: 42 su 44) |
| **Simulato** | ogni attività del campione è stata svolta in chat, dalla persona con il ruolo giusto, fino all'effetto sul gestionale, su servizi e database veri locali | `reports/reduction-system/day-simulation.json`, scritto dal collaudo 15 | 43 su 44 |
| **Sul campo** | persone vere, in giornate vere: tempi, errori, richieste di aiuto | **non misurato** | — |

Il risultato simulato non è una misura sul campo e non la sostituisce: non contiene tempi, attese, frasi
dette in modo imprevisto né il numero di volte in cui una persona ha dovuto aprire il sito. Il 90% si
potrà dichiarare raggiunto solo con quella misura. Il file della simulazione è prodotto dal collaudo e
solo quando la giornata è stata svolta per intero; la prova strutturale verifica che non dichiari più
attività di quante il registro ne permetta.
