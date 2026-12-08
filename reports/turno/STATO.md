# Turno del forno e del laboratorio — stato del lavoro

Branch `proto/cosa-produrre-domani` nel worktree `pasticceriaos-web-domani`, partito da `origin/main` =
`7e26e27` (verificato il 2026-12-07: nessun commit successivo). Un commit locale per intervento; niente push.
Il branch segue `origin/main`: **mai un push senza argomenti**.

## Decisioni
- Si resta in questo worktree e branch: isolato e uguale a origin/main; niente secondo worktree (disco).
- Misure «prima» prese sull'app dello stack `bakeryos-agente` (:3400) che serve ancora `7e26e27`, PRIMA di
  ricostruirla: `e2e/measure/turno-paths.spec.ts` (describe «prima»), dati `e2e/helpers/turno-fixtures.ts`,
  uscita in `reports/turno/before-telefono.json` e `before-*.png`.
- Migrazioni solo in `supabase/migrations_v2/` + `CHAIN`, provate solo sullo stack locale; mai sul progetto
  Supabase di produzione.
- Punto 3: la bozza condivisa riusa `whatsapp_proposals` (proprietario, organizzazione, revisione, scadenza ed
  esito ci sono già). Dopo l'audit di ogni query su `link_id`, l'unico cambio di schema è `link_id` facoltativo
  (migrazione 098, solo stack locale; passi di rilascio in `PRODUCTION_ROLLOUT.md` §37: 098 PRIMA del codice). La
  bozza dell'app vale 12 ore (quella della chat 30 minuti), una aperta per persona, azione e giorno, al massimo 5
  (la sesta sostituisce la più vecchia). Ripresa in chat con una frase («riprendi», «riprendi giovedì»), non con
  un deep link (nessun nome del bot nel codice). Un salvataggio rifiutato per ruolo segna la riga «failed», come
  già fa la conferma dal sito: la pagina offre una copia con le stesse quantità.
- Ingressi dell'agente nelle pagine: domande predefinite, risposta dallo stesso motore della chat (`readAnswer`)
  con la sessione del sito, nessuna scrittura dal pannello; le offerte diventano collegamenti dell'app.
- Punto 2: nessuno schema nuovo. UNA ripartizione derivata (`modules/production/pickup-coverage.ts`) letta da
  chat, app e simulazione: i pezzi disponibili (sfornati dichiarati + dosi non ancora sfornate) vanno prima ai
  ritiri già fatti, poi alle fasce in ordine di orario; nessun cliente viene scelto a mano. «Mattina» = fino alle
  12 (detto nella risposta); «entro le 9», «fino alle 9:30», «prima delle 10» restringono la fascia.
- Pulsante «Simula 1 dose in più» (20 caratteri) invece di «Simula una dose in più» (22): i pulsanti di WhatsApp
  si tagliano a 20 (`optionsMessage`); oltre 9 dosi «Simula +N dosi».
- Il «prima» di P2a resta classificato «giusto» (Brioche 4) perché la misura leggeva la mattina come «entro le 9»;
  con il ritiro delle 11:00 (Caffè Sole, 10) quel piano ne lascia 2 scoperti. Il json «prima» non si ritocca: è
  annotato qui e nel rapporto.
- Lessico (punto 1): «dose» è la dose di ricetta (`batch_count`) in app e chat; «infornata» resta al carico del
  forno (punto 5), come nel testo dell'incarico. Chi scrive può ancora dire «infornate»: il parser le legge come
  dosi. Restano con «infornata» i testi del servizio di produzione (riepilogo della sfornata, costi, aiuto) e il
  modulo «Produzione fatta»: da allineare nel punto 4D. Non era stato fatto; allineato dopo il rapporto, su
  richiesta: «Dosi fatte», «1 dose = 20 pezzi», conferma del piano, costi, modello settimanale, aiuto, riepiloghi e
  aiuto della chat dicono «dose»; «infornata» resta nel forno e come parola letta dal parser
  (`lib/__tests__/lexicon-dose.test.ts`). Restano i messaggi d'errore delle funzioni SQL (serve una migrazione).

- Punto 5: schema nuovo solo dove i dati non esistevano (099: forno, profilo per ricetta, occupazioni), provato solo
  sullo stack locale (§38). Una consultazione può chiedere un dato (`ReadAnswer.ask`): ciò che si dice in chat vale
  solo per quella simulazione; salvarlo è un'altra azione, con anteprima e conferma. Nessuna interfaccia nuova per i
  dati del laboratorio e per le occupazioni (dichiarato come limite).

## Misure «prima» (sintesi, dettaglio nel json)
- P1a ricetta senza ingredienti → «gli ingredienti bastano» (errore).
- P1b 10 + 10 brioche → «per 20 brioche… restano 800 g» (2 dosi invece di 1: errore).
- P1c dettaglio del piano → dosi e porzioni, mai «3 crostate».
- P1d piano di oggi sullo stesso burro → la prima risposta dice «mancano 250 g», il piano di oggi solo più in basso.
- P2a ritiri in chat → elenco, conti a mente, domanda riscritta (3 dati), poi piano a 4 dosi.
- P2b ritiri nell'app → Banco solo oggi; Ritiri per giorno somma tutto il giorno (82), nessuna fascia.
- P3 app → Telegram → impossibile riprendere: 5 dati riscritti.
- P4a «2 crostate» → 3 tocchi (Modifica quantità → 2 crostate → Salva piano).
- P4c DDT 14 righe → letto una volta; pulsanti Merce arrivata / Archivia / Confronta ordine; nell'app nessuna pratica.
- P4d «Ne sono uscite 54 invece di 60» → «Di quale prodotto?»: nulla registrato.
- P5 «per le 7:30» → «Non ho capito cosa fare».

## Fatto e verificato
- Punto 1 — risposta «gli ingredienti bastano» affidabile (stesso calcolo in chat, app e piano salvato):
  - pezzi sommati per ricetta PRIMA di arrotondare alle dosi (10 + 10 brioche = 1 dose, 300 g, restano 1,1 kg);
    dosi esplicite conservate («una dose e 10 pezzi» = 2 dosi), anche sommate a un piano esistente; la stessa
    regola (`wholeBatches`) vale per il piano creato da chat (`production.plan_set`), che sommava le dosi già
    arrotondate di ogni riga;
  - ricetta senza ingredienti: copertura indeterminata, parte nota calcolata, ricetta nominata e collegamento
    diretto `/recipes/<id>/edit` (app) o «Completa la ricetta … » (chat); con una mancanza certa le dice entrambe;
  - altri piani aperti divisi fra PRIMA e DOPO il giorno simulato: quelli di prima tolgono dal saldo e, se
    cambiano la risposta, lo dice la prima riga con le quantità («mancano 850 g di burro, contando i 600 g che
    userà prima il piano di oggi … (senza quel piano ne mancherebbero 250 g)»); quelli di dopo rimasti scoperti
    sono detti subito sotto; il piano del giorno simulato non entra mai (uno per giorno, UNIQUE);
  - lotti con scadenza prima del giorno simulato: quantità detta accanto al saldo (nella prima risposta se crea
    una mancanza); il limite «Conto i saldi registrati» è nel calcolo; merce in arrivo sempre a parte;
  - pezzi, porzioni e dosi distinti con UNA frase (`doseOutputText`): «3 dosi → 3 crostate (24 porzioni)» in
    simulazione, calcolo, ricevuta della chat, dettaglio del piano (numero grande = 3 crostate), Oggi e nuovo
    piano (prima «24 pz (8/inf.)»).
  - Prove: `simulation.test.ts` 31 (13 nuove, rosse prima del codice), `plan-check.test.ts` +4 (chat: 10 + 10,
    `plan_set`, ricetta incompleta, piano di oggi), suite unitaria 1905/1905.

  - Misure «dopo» (stessi dati, app ricostruita, `after-telefono.json`): P1a giusto (2 tocchi: risposta,
    «Completa la ricetta Crostata» → modifica ricetta), P1b giusto (1 tocco, piano Brioche 1, ricevuta «1 dose →
    20 brioche»), P1c giusto (calcolo, ricevuta e dettaglio con «3 dosi → 3 crostate (24 porzioni)»), P1d giusto
    (prima riga con 850 g e 600 g); 0 chiamate AI, 0 campi riscritti. Schermate `after-P1a-*.png`, `after-P1c-*.png`.

- Punto 2 — «Ho coperto tutti i ritiri di domani mattina?»:
  - collegamenti già esistenti verificati prima di aggiungerne: `/banco` solo oggi; `/inventory/ritiri` somma il
    giorno intero; `applyBookingsToPlan` (nuovo piano dalle prenotazioni) contava le porzioni come pezzi (3
    crostate → 1 dose: corretto, ora 3 dosi); `finishedFuture` somma prenotato e previsto; nessun percorso
    per collegare una voce scritta a mano a una ricetta (`coi_write` senza controllo del ruolo);
  - stati distinti in una riga: «Pianificate 60 · prodotte 0 · destinate ai ritiri 72 (6 da confermare) · pronte
    0 · ritirate 0»; un piano salvato non tocca le prenotazioni (provato); annullate dette e non contate; più
    clienti nella stessa fascia («ne mancano 4 su 18»); ritiri parziali non registrabili, detto nella risposta;
    dopo la sfornata «Ne mancano N» (non «da pianificare»), nessuna simulazione su un piano non in bozza;
  - voce che non identifica una ricetta: contata a parte («Non contata: «brioche vuote» … non è collegata»),
    il resto calcolato; l'unica domanda è «È Brioche» → anteprima «Collega» → ricevuta e, subito dopo, i ritiri
    ricalcolati con il loro pulsante (`Receipt.next`, solo consultazioni); collegamento ripetibile senza effetti
    (`setItemRecipe` 'set' | 'same' | 'other'), solo owner/baker, stessa organizzazione;
  - chat: `bookings.coverage` (lettura con offerte: `ReadAnswer`), `bookings.assign_recipe` (scrittura); i
    pulsanti verso scritture non permesse al ruolo non si mostrano; il viewer che sceglie la simulazione riceve
    quella in sola lettura;
  - app: sezione «Copertura dal piano» subito sotto il totale di Ritiri per giorno (fasce «Mattina, fino alle
    12» / «Tutto il giorno»), pulsante «Simula N dosi in più» verso `/production/simula` con il piano intero;
    la simulazione (app e chat) dice i ritiri coperti e i pezzi per il banco, e la ricevuta li ripete;
  - prove: `pickup-coverage.test.ts` 20, `pickup-coverage-chat.test.ts` 15, `passage-receipt.test.ts` +1, registro
    54 azioni; integrazione `23-copertura-ritiri.itest.ts` 10 (motore, servizi e RLS veri: accettazione, doppio
    tocco, viewer, altra pasticceria, collegamento, sfornata e banco); suite unitaria 1945/1945.
  - Misure «dopo»: P2a giusto (MORNING, fino alle 12: 82, 22 da pianificare, «Simula 2 dosi in più» → 100, 18 al
    banco, mancano 100 g di burro → decisione del titolare «Salva così»), P2c accettazione giusta (72 entro le 9 →
    12 → «Simula 1 dose in più» → 80, 8 al banco, piano 3 → 4 solo alla conferma, prenotazioni invariate), P2b
    giusto nell'app (Mattina → fasce → Simula → Salva: 6 tocchi, nessun conto a mente); 0 chiamate AI.

- Punto 3 — agente nelle pagine e bozza nei due sensi:
  - bozza persistente: `/production/simula?proposta=<id>` identifica la bozza; il server rilegge proprietario e
    organizzazione a ogni lettura e scrittura (bozza di un collega o di un'altra pasticceria = non trovata). Nasce
    solo da un'azione del server, mai da una lettura; il doppio tocco ritrova la stessa riga (chiave di richiesta);
  - app → chat: «Continua in chat» nell'intestazione della simulazione; in chat «riprendi» lega la bozza alla chat
    con un aggiornamento condizionato e la rifà con saldo, piano e arrivi di adesso. Pagina e pulsanti della chat
    condividono la revisione: chi cambia per primo rende superati gli altri, la pagina lo dice e si aggiorna;
  - chat → app: «Apri nell'app» porta alla stessa bozza anche dopo il login (indirizzo conservato, provato);
  - senza Telegram: la bozza vive nell'app e si salva dall'app; Oggi mostra «Simulazione lasciata aperta» con
    «Riprendi»; scaduta, «riprendi» lo dice e la pagina riparte da una copia con le stesse quantità;
  - ruoli: il viewer consulta e simula senza creare righe; il collega vede il piano salvato, non la bozza
    personale; link della chat revocato → la proposta della chat è revocata, la bozza dell'app resta salvabile
    dall'app; ruolo cambiato → «riprendi» rifiutato senza toccare la bozza, salvataggio rifiutato («failed»);
  - «Chiedi all'agente» (`components/agent/AgentEntry.tsx`): su telefono pannello dal basso, raggiungibile con il
    pollice; da 768 px pannello laterale non modale sotto la barra, il record resta visibile; in testa sempre
    giorno e oggetto. Oggi: «Verifica i ritiri di domani», «Verifica cosa manca nel piano»; piano: «Verifica cosa
    manca», «Registra la sfornata» (porta a «L'atto»); Banco: «Prossimi ritiri»; ricevimento con ordine:
    «Confronta con l'ordine» (ordinati, arrivati, in questa bozza, residuo per riga). Le azioni rapide restano
    dov'erano. «Registra la sfornata» e «Confronta con l'ordine» per ora portano al punto giusto o riassumono:
    la sostanza arriva con 4D e 4C;
  - H6 di `87-home-mattina` è rotto in produzione da `7e26e27`: sul telefono la card di domani spingeva le attività
    fuori dal primo schermo. Qui la card segue i costi nel DOM; la griglia da desktop non cambia;
  - Banco ha un tetto di 6 gesti (F0b; H6 di `95-faseH-s3` durante la vendita rapida): con l'ingresso
    nell'intestazione erano 7. «Prossimi ritiri» prende quindi il posto del collegamento della sezione ritiri, che
    resta dentro il pannello («Apri i ritiri» / «Vedi altri giorni»); con una sola domanda il tocco risponde subito;
  - prove: catena SQL da zero (49 suite, `app_drafts_without_link.test.sql`, down e up); integrazione
    `24-bozza-app-telegram.itest.ts` 17 (interruzione, due dispositivi, revisione superata, doppio tocco, link
    revocato, cambio di ruolo, viewer, collega, senza Telegram, altra pasticceria, scadenza, tetto, agente =
    stesse righe della chat); suite del canale 24 file / 527; unitaria 1947; typecheck pulito, lint 0 errori;
    e2e completa (`local.sh all`) 191 superati, 0 falliti, 13 saltati (97–99 si saltano da soli sullo stack
    parallelo; A8, E35, TP1, TP2 come prima); ADR 018 F0 da telefono e da desktop verdi;
  - misure «dopo»: P3 giusto (3 tocchi, 0 campi riscritti contro 5, 1 cambio di canale voluto, 0 AI), P3b giusto
    (link della chat → login → stessa bozza, 2 tocchi), P3c giusto (Oggi e piano su telefono, desktop con il
    record visibile, 4 tocchi). Schermate `after-P3*.png`.

- Punto 4 A, B, D — meno lavoro durante il turno:
  - 4A: quando il calcolo propone «Con 60 brioche puoi fare 2 crostate» il primo pulsante è «Usa 2 crostate»
    anche in Telegram (20 caratteri al massimo, tre pulsanti come WhatsApp; «Modifica quantità» passa al secondo
    livello quando c'è un adattamento). Il tocco ricalcola e propone il salvataggio, che resta un tocco a parte;
    un pulsante di un riepilogo superato risponde «riepilogo superato» e non salva;
  - 4B: «Salva così» → «Salva in bozza»; con una mancanza la frase sta accanto al pulsante («Restano da coprire
    250 g di burro.»); la ricevuta porta al piano e dice l'effetto («il magazzino non si muove e nessun ordine è
    stato preparato»); l'ordine resta un passo facoltativo con le sue decisioni;
  - 4D: «Ne sono uscite 54 invece di 60» (anche «anziché», «su 60 previste», «ne sono uscite 54») diventa
    `production.output_actual`: prodotto e dosi dal piano di oggi; con più candidati chiede quale (al massimo 3,
    con le dosi ancora da registrare); prima del tocco previsti, ottenuti e i ritiri di oggi che cambiano («72
    brioche prenotate; con 54 ne mancano 18 dai ritiri delle 08:30 in poi»); la conferma passa da
    `quickProduce` (stesso servizio del sito): banco, Produzione e Oggi leggono la stessa registrazione,
    nessuna prenotazione cambia, i pezzi mancanti «li assegni tu»; doppio tocco «Già fatto», una seconda
    sfornata delle stesse dosi è rifiutata («già tutte registrate»); il viewer non riceve la conferma;
  - prove: `25-turno-meno-lavoro.itest.ts` 10 (Telegram vero del canale, doppio tocco, riepilogo superato,
    viewer, ritiri invariati, farina scalata una volta), `interpret.test.ts` (4D e caso R4 aggiornato), registro
    55 azioni; suite del canale 25 file / 537; unitaria 1951; typecheck pulito, lint 0 errori; e2e completa
    203 superati, 0 falliti, 14 saltati — con le copie temporanee di 97–99 eseguite e verdi sullo stack
    parallelo (poi tolte); A8, E35, TP1, TP2, H4e saltati come prima; ADR 018 F0 verde;
  - misure «dopo» (`after-telefono.json`): P4a giusto (2 tocchi contro 3, ricalcolo senza salvare), P4b giusto
    («Salva in bozza», «Restano da coprire 250 g di burro.», 0 ordini), P4d giusto (1 tocco, banco +54, 3 dosi su
    3, previsti e ottenuti prima del tocco), P4d-ritiri giusto (ritiri nel riepilogo, prenotazioni invariate);
    0 chiamate AI. Percorsi «domani» rieseguiti in modalità dopo: tutti con il piano giusto, un tocco in meno in
    T1, T4, T5 e V9 (`reports/domani/after-telefono.json`, schermate aggiornate).

- Punto 4C — ricevimento per differenze da una foto di DDT arrivata in Telegram:
  - la foto in chat (ordine, righe lette e data) apre nell'app la STESSA pratica: un ricevimento dell'ordine con
    la foto allegata, ogni riga con ciò che riporta il DDT e nessuna quantità arrivata; la lettura già eseguita
    si riusa (nessuna nuova chiamata), il link della chat porta a `/receipts/<id>?differenze=1`;
  - la pagina apre la prima differenza (evidenziata, a fuoco e in vista: il campo scanner non ruba più il fuoco)
    con «Ordinato 2 kg · sul DDT 2,5 kg · arrivato: da verificare»; le differenze si scrivono una per una, le
    altre 12 righe vanno in bozza con un tocco «Le altre 12 righe arrivate come sul DDT» (solo dove il DDT riporta
    ciò che l'ordine aspetta) e si controllano prima di confermare; sulla pratica non c'è «Segna tutto arrivato»;
  - la foto da sola non attesta la consegna: prima della conferma 0 movimenti; «Foto del DDT →» apre l'originale
    del documento archiviato (URL firmato lato server, cartella dell'organizzazione; un'altra pasticceria no);
  - un solo ricevimento: doppio tocco «Già fatto»; foto rimandata → «c'è già un ricevimento aperto»; dopo la
    conferma → «già registrato a magazzino»; un'interruzione fra scrittura e ricevuta si riprende da sola
    (azione idempotente: stessa chiave, foto non riallegata): 1 ricevimento, 1 documento, 0 movimenti; alla
    conferma 14 movimenti, una seconda conferma è rifiutata;
  - limiti: la prima differenza è la prima nell'ordine del ricevimento (alfabetico), non in quello del DDT;
    servono ordine e data; un dubbio di lettura non attribuibile a una riga toglie il tocco «come sul DDT»;
    0,5 kg oltre l'ordine sono rifiutati alla conferma (P0046: decide la persona, correggere o ricevere senza
    ordine); dal candidato `e8acebb` il riquadro sopra il pulsante lo dice prima del tocco, con il residuo
    effettivo dell'ordine (prima diceva «tutto come atteso»); i percorsi a un tocco «tutto arrivato» (chat
    `receipts.receive_all`, `receiveOrderInFull`) caricano ancora il residuo dell'ordine anche su una pratica;
  - prove: `26-ddt-per-differenze.itest.ts` 14 (14 righe di cui 2 dubbie, originale protetto, doppio tocco, foto
    rimandata, modifica dall'app fra riepilogo e tocco, due interruzioni riprese), `practice.test.ts` 6,
    `reading.test.ts`; canale 26 file / 549 prima dei due casi di interruzione; whatsapp 642 unitari; typecheck
    pulito; e2e completa (`local.sh all`) 191 superati, 0 falliti, 13 saltati (97–99 sullo stack parallelo, 89,
    A8, E35); T9 di 86 e ADR 018 F0 verdi;
  - misure «dopo»: P4c giusto (10 tocchi, 3 digitati, 0 campi riscritti, 0 chiarimenti, 1 cambio di
    canale voluto, 1 lettura già acquisita, 4,0 s; 0 movimenti prima della conferma, 14 dopo) contro «prima»
    (nessuna pratica nell'app); P4c-oltre-ordine «decisione umana» (2,5 kg di mandorle: carico rifiutato,
    1 ricevimento, 0 movimenti). Schermate `after-P4c-*.png` (prima differenza, foto del DDT, prima della
    conferma, ricevuta del passaggio, rifiuto).

- Punto 5 — «Riesco a consegnare per le 7:30?» (una famiglia alla volta, il forno come risorsa condivisa):
  - dati espliciti del laboratorio nella migrazione 099 (solo stack locale; §38 di `PRODUCTION_ROLLOUT.md`): il forno
    con le infornate che cuoce insieme; per ricetta pezzi per infornata e minuti di preparazione, riposo o
    lievitazione e cottura (NULL = non dichiarato, 0 = nessuno); le occupazioni già pianificate, in istanti.
    Scritture solo da `save_oven_profile` (owner e baker); le occupazioni non hanno ancora una via dall'app;
  - calcolo puro a ritroso dal ritiro (`modules/production/oven-schedule.ts`, `now` iniettato, Europe/Rome solo per
    leggere e scrivere gli orari, ora legale compresa): infornate, giri di forno che saltano le occupazioni, orario
    limite di avvio, sovrapposizioni con l'anticipo, «no» con la prima alternativa calcolabile (iniziando adesso);
  - in chat (`production.oven_check`): ingredienti e orario su due righe distinte; la fonte dei pezzi detta (piano
    del giorno o domanda); «il giorno prima del ritiro» quando serve; «È una simulazione: non prenoto il forno e non
    prometto la consegna al cliente.»; nessuna scrittura su occupazioni, piani e prenotazioni;
  - tempo mancante: una domanda («Vale solo per questa simulazione»), la risposta in parole («2 ore», «90», «un'ora e
    mezza»), il conto con «Detto ora, solo per questa simulazione», il pulsante «Salva per il futuro» con anteprima
    («finora: non dichiarato») e conferma; il viewer non lo vede; la volta dopo il dato non si chiede più;
  - semilavorati — cosa possiede il gestionale: ricette di soli ingredienti a magazzino (`recipe_ingredients` →
    `ingredient_products`), giacenze e lotti degli ingredienti (`inventory_levels`, `ingredient_batches`), il banco
    dei prodotti finiti per ricetta (`finished_goods_levels`) e le dosi sfornate del piano (`posted_batch_count`).
    Non ha sottoricette, né uno stato di fase (impasto fatto, in lievitazione), né orari di preparazione: non può
    provare che un semilavorato sia pronto. La preparazione si conta intera e la risposta lo dice; un semilavorato
    registrato come ingrediente conta solo nella riga degli ingredienti;
  - prove: `oven-schedule.test.ts` 18 (fattibile, conflitto, più infornate, giorno prima e due giorni prima, orario
    superato, alternativa che salta un'occupazione dopo l'ora chiesta, dato mancante, ora legale di marzo e di
    ottobre; verde in quattro fusi orari), `oven-interpret.test.ts` 10, catena SQL da zero con 50 suite
    (`oven_schedule.test.sql`: scritture dirette rifiutate, viewer, salvataggio parziale, capacità, RLS fra
    pasticcerie, limiti, idempotenza; `_down` e di nuovo su), `27-forno-per-le-730.itest.ts` 7 (Telegram: fattibile
    dal piano, conflitto con il pane, 130 pezzi, durata mancante chiesta e poi salvata, giorno prima, orario superato
    con alternativa dopo un'occupazione successiva, viewer senza «Salva», avvio da zero con cinque domande e un solo
    salvataggio che crea forno e profilo; occupazioni, piani e prenotazioni invariati; 0 chiamate AI); registro 57
    azioni, inventario P24;
  - correzioni dopo la revisione: le occupazioni si leggono anche nella settimana DOPO l'ora chiesta (prima
    l'alternativa «iniziando adesso» non le vedeva); un avvio due o più giorni prima dice «N giorni prima del ritiro»;
  - misure «dopo»: P5-forno giusto (3 campi digitati, 0 tocchi, 0 chiarimenti, 0 chiamate AI; avvio entro le 3:09
    di domani, 3 infornate in 2 giri 5:54–6:30, il pane delle 6:30–7:15 detto con l'anticipo di 1 h, ingredienti a
    parte) contro «prima» («Non ho capito cosa fare», conto a mente); P5-forno-dato-mancante giusto (1 chiarimento,
    2 tocchi, profilo salvato solo alla conferma); P5-forno-giorno-prima giusto (10 h di riposo: «entro le 20:09 di
    domani … il giorno prima del ritiro»; orario sì mentre il burro non basta, impegnato dal piano del giorno
    prima); P5-forno-orario-superato «decisione umana» («no», l'avvio mancato e l'alternativa; nessuna promessa,
    nessuna occupazione). Il percorso è solo in chat: nessuna schermata dell'app, lo stato decisivo è nella
    trascrizione (`TRASCRIZIONE-telegram.md`);
  - limiti: niente interfaccia per i dati del laboratorio e per le occupazioni; una ricetta e un forno alla volta;
    preparazione e riposo una volta per tutte le infornate (nessuno sfalsamento per giro); personale non verificato.

- Prova del turno intero (`e2e/measure/turno-paths.spec.ts`, «dopo · turno intero», compito `TURNO-intero`), sugli
  stessi dati sintetici (72 brioche entro le 9 fra quattro clienti, piano di domani a 60, burro a 1,4 kg, forno a 2
  infornate con il pane dalle 6:30 alle 7:15):
  - banco (app, telefono): Ritiri di domani, mattina → «72 prenotate, 60 nel piano (3 dosi da 20). Restano da
    pianificare 12 brioche.», per fascia Bianchi e Verdi scoperti;
  - titolare (Telegram): «Ho coperto tutti i ritiri di domani mattina?» → «Simula 1 dose in più» → «Per 80 brioche gli
    ingredienti bastano; di burro restano 200 g», 8 per il banco → «Salva piano» (4 dosi) → «Riesco a consegnare le
    brioche di domani per le 7:30?» → «80 pezzi, dal piano di domani (4 dosi)», ingredienti e orario su righe
    distinte, avvio entro le 3:09, 4 infornate in 2 giri 5:54–6:30, il pane detto;
  - laboratorio (app, pagina del piano): «Conferma produzione eseguita», «Hai ottenuto un numero di pezzi diverso?»
    70 su 80 → piano completato, 4 dosi su 4, banco +70;
  - banco (app): gli stessi ritiri → «80 nel piano (4 dosi da 20), 70 già sfornate. Ne mancano 2.»: Bianchi coperta,
    Verdi (da confermare) «ne mancano 2»; prenotazioni invariate, nessuna occupazione del forno creata;
  - esito giusto: 15 tocchi, 6 campi digitati, 0 riscritti, 0 conti a mente, 0 chiarimenti (nessuna domanda su quale
    versione del piano vale: la risposta del forno la nomina), 0 chiamate AI, 1,9 s di macchina; schermate
    `after-TURNO-intero-*.png` (banco prima, sfornata, banco dopo);
  - ruoli veri in `28-turno-intero.itest.ts`: banco = viewer in Telegram (vede, non salva), titolare in Telegram,
    laboratorio = baker dal sito (`completePlan` con 70 ottenuti), di nuovo il banco: «70 già sfornate. Ne mancano 2.»,
    nessuna domanda su prodotto, quantità o versione del piano, prenotazioni invariate, 0 chiamate AI;
  - limiti della prova nell'app: il seed ha un solo account sintetico per la pasticceria Telegram, quindi lì banco,
    titolare e laboratorio usano lo stesso titolare su tre superfici (i ruoli veri sono nella prova 28);
    l'orologio dello stack è quello vero, quindi la sfornata si registra sul piano del giorno del turno (domani) dalla
    pagina del piano; la fixture `domaniWorld` ora azzera tutti i piani da domani in poi, non solo le bozze.

- Verifica integrata sull'albero finale (2026-12-07): unitaria 141 file / 1989, typecheck pulito, lint 0 errori (41
  avvisi preesistenti), `next build` riuscita; catena SQL da zero 50 suite; canale 28 file / 559 (e i 6 file 23–28
  con il comando del rapporto: 59); e2e completa (`local.sh all`), due corse: 203 superati / 14 saltati e 204 / 13,
  0 falliti, con le copie temporanee di 97–99 eseguite e verdi (13 test, poi tolte); H4e saltato nella prima e
  passato nella seconda sullo stesso albero (precondizione del banco, non toccato dal ramo); ADR 018 F0 verde da
  telefono e da desktop (8 + 8) in entrambe; misure «dopo» rieseguite tutte sull'app ricostruita:
  21 compiti, 19 giusti e 2 «decisione umana» (`after-telefono.json`, schermate `after-*.png`).
- Rapporto unico: `RAPPORTO.md`; conversazioni Telegram: `TRASCRIZIONE-telegram.md` (generata dai json).
- Lessico allineato dopo il rapporto (2026-12-07): unitaria 142 file / 1991, typecheck pulito, lint 0 errori,
  build riuscita, canale 28 file / 559, e2e completa 203 superati / 14 saltati / 0 falliti (H4e saltato: si è
  saltato in 2 corse su 3 sullo stesso albero, causa non riprodotta), F0 verde; misure «dopo»
  rieseguite: 21 compiti, 19 giusti e 2 «decisione umana»; schermate e trascrizione aggiornate.

- Candidato per `main` (2026-12-07 sera): codice `e8acebb` (riepilogo DDT sul residuo effettivo dell'ordine; prova 21
  con la seconda risposta di Telegram osservata e il caso senza ricette fattibili) più un commit di soli `reports/`;
  17 avanti e 0 indietro rispetto a `origin/main` = `7e26e27`. Verifiche su `e8acebb`: unitaria 143 file / 2003,
  typecheck pulito, lint 0 errori (41 avvisi preesistenti), build riuscita, catena SQL da zero 50 suite, canale 29
  file / 562, e2e completa 205 superati / 13 saltati / 0 falliti (H4e passato), F0 verde; la misura
  P4c-ddt-oltre-ordine registra il riquadro prima del tocco. Revisione del webhook e causa aperta della vecchia
  risposta: `RAPPORTO.md`, sezione «Candidato per `main`».
- Candidato per `main` aggiornato (2026-12-07 sera): codice `ce39488`, due correzioni dell'agente, e `1d887ac` (8
  dicembre: «8 kg sull'ordine e il resto senza ordine» richiede una quantità alla volta invece di diventare merce
  senza ordine). `receipts.record` oltre il residuo effettivo: residuo ed eccedenza con la frase del sito, nessuna
  proposta confermabile, la domanda della quantità con il residuo come risposta pronta; controllo del server al
  riesame e dentro `apply`. `production.coverage`: prima frase dagli stati già calcolati (tutte scoperte / alcune
  incerte / tutte incerte), «manca il saldo di Zucchero». Più quattro commit di soli `reports/`; 23 avanti e 0
  indietro rispetto a `origin/main` = `7e26e27`. Verifiche su `ce39488`: unitaria 143 file / 2010, typecheck pulito,
  lint 0 errori, build riuscita, canale 30 file / 569 test (in più la 30, cinque test; nella 21 la sezione 4a; nella
  09 il burro oltre il residuo), e2e completa 205 superati / 13 saltati / 0 falliti, con la 998 e le copie temporanee
  di 97–99 (verdi, poi tolte); saltati A8, E35, TP1 e TP2 come prima; H4e passato; F0 (ADR 018) 8 prove da telefono e
  8 da desktop verdi; H6 verde; `supabase/` invariata da `e8acebb`. Su `1d887ac`: unitaria 143 file / 2011, canale 30
  file / 570, typecheck, lint e build; e2e completa non rilanciata (l'ultima è su `ce39488`). Risposte osservate e
  tre aggiunte oltre le due correzioni (guardia sulle risposte alla domanda dell'arrivo, anche per le domande già
  esistenti; «2 kg senza ordine» come risposta; pulsante con `answerQty`): `RAPPORTO.md`, sezione «Candidato per
  `main`».

- Candidato unico per `main` (2026-12-08). Il codice è `cd2a626`, sopra `eb68c38`, con `31c4a97`
  (`fix/arrivo-senza-ordine`) unito nel merge `452f5d6` e la prova di accettazione dell'arrivo oltre il residuo in
  `41ecd32`, `342701f` e `cd2a626`. Lo SHA candidato è il commit di soli `reports/` sopra, 29 avanti e 0
  indietro rispetto a `origin/main` = `7e26e27`. Prova sul burro (10 kg ordinati, 6 ricevuti, ne arrivano 7):
  - una quantità alla volta con il residuo vero;
  - le quattro risposte sull'ordine;
  - la frase del sito a domanda aperta e chiusa;
  - prodotto mancante, ambiguo e sconosciuto;
  - due conferme doppie e ripetute: ordine 10 su 10, giacenza +7 e due movimenti, 4 kg sull'ordine e 3 kg senza.

  Verifiche su `cd2a626`: typecheck pulito; unitaria 143 file / 2034 test; lint 0 errori; build riuscita; canale
  31 file / 580 test (DDT 13 e 16 verdi al primo giro); e2e completa 205 superati, 13 saltati, 0 falliti (H4e, H6,
  F0 e 998 verdi). Dialogo, movimenti e limiti: `RAPPORTO.md`, sezione «Candidato unico per `main`».

## Prossimo passo
- Decisione dell'utente sul rilascio: migrazione 098 (§37) → migrazione 099 (§38) → push su `main` (avanzamento
  veloce allo SHA candidato).
  Niente push finché non lo chiede.
