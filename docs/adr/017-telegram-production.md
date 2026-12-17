# ADR 017 — Telegram in produzione: il bot attuale sul dominio pubblico

- **Stato:** accettata (2026-12-05) — decisione del titolare: «Trasferisci il bot attuale in produzione».
- **Sostituisce in parte:** ADR 014 (Telegram solo banco di prova locale). ADR 013 (pilota M1T) resta valida solo
  dove la produzione di Telegram non è richiesta. ADR 016 (collegamenti per persona e per canale) vale invariata.

## Contesto

Fino a qui Telegram era il banco di prova LOCALE dello stesso motore di WhatsApp (`modules/whatsapp/engine.ts`):
spento per costruzione su Railway e con un database nel cloud. Il bot di collaudo ha servito il titolare dal
telefono attraverso un processo sul suo computer (`scripts/telegram/poll.mjs`, `getUpdates`). Il titolare vuole
lo stesso bot sul dominio pubblico, per sé e per i dipendenti, ognuno con il proprio account e il proprio ruolo.

## Decisione

1. **Modi esclusivi, decisi solo dall'ambiente** (`readTelegramChannel` in `modules/whatsapp/telegram.ts`,
   un solo lettore per route, Impostazioni, home e azioni del sito):
   - `production`: `TELEGRAM_CHANNEL=production` più `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET` (32–256
     caratteri `A-Za-z0-9_-`), `TELEGRAM_BOT_USERNAME` (nome pubblico, finisce con «bot»), `SUPABASE_JWT_SECRET`,
     `SUPABASE_SERVICE_ROLE_KEY`, URL e chiave anon di Supabase. Su Railway solo l'API ufficiale
     (`TELEGRAM_API_URL` presente = configurazione incompleta); fuori da Railway un finto Telegram LOCALE per i
     collaudi.
   - `incomplete`: il flag c'è ma manca qualcosa, il valore non è esattamente `production` o il banco è acceso
     insieme. Nessun aggiornamento viene elaborato (503), mai il banco e mai il pilota; Impostazioni → Telegram lo
     dice senza dettagli (i titolari delle pasticcerie non gestiscono il server); i **nomi** delle variabili da
     completare (mai i valori) sono solo nei log del server.
   - `bench`: il banco di prova locale con le regole di sempre (`TELEGRAM_TEST_ENGINE=1`, Supabase locale, mai
     Railway). Le variabili del banco non accendono mai la produzione.
   - `off`: nessun canale; se configurato, il pilota M1T di sola trascrizione.
2. **Webhook HTTPS sul dominio pubblico** (`/api/webhooks/telegram`), registrato con `secret_token`. Il segreto
   (`X-Telegram-Bot-Api-Secret-Token`) si verifica prima di leggere il corpo: senza quello giusto 403.
3. **Identità per persona** come ADR 016: ogni persona genera dal sito, con la propria sessione, un codice
   personale a 8 cifre (10 minuti, monouso, tentativi limitati) e lo scrive nella propria chat privata col bot.
   Persona, pasticceria e ruolo vengono dal collegamento; nessuna whitelist di chat o di numeri, nessuna
   pasticceria predefinita. Un mittente sconosciuto riceve solo come collegarsi. **Collegamenti, codici e dati
   del banco locale non si trasferiscono**: in produzione ognuno ricollega la propria chat dal sito pubblico.
4. **Acquisizione affidabile.** Testo e pulsanti: la route elabora l'aggiornamento PRIMA di rispondere e mappa
   l'esito del motore (`InboundOutcome`): `handled` → 200; `busy` (stesso aggiornamento in lavorazione da meno di
   due minuti) e `undelivered` (risposta salvata ma non partita, entro cinque minuti dall'arrivo) → 503, e Telegram
   riconsegna; un errore prima di uno stato salvato → 503, ma non oltre dieci minuti dal primo errore sullo
   stesso aggiornamento (poi 200 e log: un errore permanente non deve bloccare la coda del bot); un corpo
   illeggibile con il segreto giusto → 200 e log (riconsegnarlo non serve). Niente deduplica in memoria: un 200
   dice che l'aggiornamento è elaborato o registrato nel database, mai che è solo nella memoria del processo. La
   deduplica resta quella persistente del motore (`whatsapp_events.wamid = telegram:<chat>:<update_id>`): una
   riconsegna rimanda la risposta salvata senza rielaborare; conferme con presa in carico atomica e ricevuta.
   **Vocali, foto e documenti** (dal 2026-12-05 pomeriggio, non ancora distribuito): 200 appena l'evento è
   registrato, lettura dopo la risposta, recupero dal database (addendum in fondo).
5. **Testi.** Le parole di Telegram nei messaggi sul collegamento sono neutre («Impostazioni → Telegram», mai
   «sito di prova») e valgono in entrambi i modi; `/start` ha un testo di produzione e uno del banco. Il pannello
   Impostazioni → Telegram è sempre presente (bot e link `t.me`, codice, revoca; oppure «non attivo» /
   «configurazione incompleta»); la home porta al bot (`telegram_active`) o al collegamento (`telegram_connect`).

## Invarianti confermati (nessun cambiamento)

Nessuna operazione del gestionale (scrittura contabile, movimento di magazzino, prezzo) dalla sola foto: foto, lettura
e proposta si salvano, ma ogni modifica parte da riepilogo e tap di conferma; idempotenza nel
database; ledger append-only; nessun «registrato / non registrato» senza prova; regole del canale applicate dal
database (claim `bakeryos_channel` nel JWT); nessuna modifica al regime POS né alle regole di WhatsApp.

## Conseguenze e limiti dichiarati

- **Un solo ricevitore per bot.** Webhook e `getUpdates` si escludono: dopo il passaggio il banco locale non può
  usare questo bot (`poll.mjs` si ferma se trova un webhook). I collaudi locali futuri usano **un altro bot**.
- **Riconsegne di Telegram.** Numero di tentativi, intervalli e timeout del webhook non sono documentati
  («a reasonable amount of attempts»); gli aggiornamenti restano al massimo 24 ore. Un testo o un tap fermo
  «in lavorazione» viene ripreso solo se Telegram lo riconsegna dopo i due minuti: se Telegram smette prima,
  resta fermo (i media acquisiti li riprende il recupero: addendum). Una risposta non consegnata smette di essere richiesta dopo cinque minuti (un errore permanente
  non deve bloccare la coda del bot); resta salvata nell'evento. Un errore che dura più di dieci minuti sullo
  stesso aggiornamento (per esempio il database irraggiungibile) lo fa scartare: il contatore è in memoria,
  quindi un riavvio lo azzera. Dopo il passaggio si guardano `pending_update_count` e `last_error_date`.
- **Parole di WhatsApp nel motore condiviso.** Alcuni testi del registro e dei gestori dicono ancora «da WhatsApp»
  (es. «Da WhatsApp non si possono aggiungere nuovi fornitori», note «Acquisito da WhatsApp», «Presa da WhatsApp»,
  «Non sono riuscito a scaricare la foto da WhatsApp»). Sono testi del motore e note già salvate nei record:
  cambiarli tocca WhatsApp e lo storico, fuori da questo intervento.
- **JWT del canale.** Il motore firma un JWT HS256 con `SUPABASE_JWT_SECRET` (il «legacy JWT secret» del progetto).
  Il progetto pubblica anche una chiave ES256 (JWKS), ma la chiave anon in uso è ancora un JWT legacy e funziona:
  il segreto legacy non risulta revocato. Se venisse revocato il canale non potrebbe leggere né scrivere. Il
  collegamento passa dal service role e non lo prova: lo prova solo la prima lettura («Per un problema tecnico…»
  in chat e `[whatsapp] elaborazione fallita` nei log = segreto sbagliato o revocato).
- **Service role su Railway.** Finora assente: impostarla accende anche il webhook POS (da 503 «not configured» a
  verifica della firma per configurazione; con 0 configurazioni POS in produzione risponde 401, nessuna vendita
  registrata) e la parte del portale fornitori che la usa (che resta spenta senza `SUPPLIER_TOKEN_SECRET`).
- **Un solo processo.** Il limite «istruzioni una volta ogni dieci minuti» e il primo filtro sui tentativi di
  codice sono in memoria (il limite vero dei tentativi è nel database, `whatsapp_link_attempts`). Con più repliche
  le istruzioni potrebbero ripetersi; nessuna regola di sicurezza dipende da questi contatori.

## Addendum — acquisizione persistente dei media (2026-12-05; distribuita alle 12:08 UTC, deploy `0fc44153`, runbook §34.5)

**Fatto osservato.** La prima foto in produzione ha avuto il 200 dopo 51,5 s, di cui 40,5 s di lettura AI
(runbook §34.2): il webhook attendeva l'intera lettura. Con download e OpenCode ai loro timeout (7 + 30 + 90 s)
l'elaborazione supera i due minuti della finestra «in lavorazione»; una riconsegna di Telegram arrivata dopo
rielaborava senza presa in carico e poteva creare un secondo riepilogo confermabile (§34.3).

**Decisione.** Per vocali, foto e documenti di una chat collegata:
1. *Acquisizione prima della risposta* (`acquireInbound`): l'evento si salva con la deduplica di sempre e con ciò
   che serve a rielaborarlo senza l'aggiornamento originale (id e tipo del file, didascalia, nome:
   `transcript.acquired`). Il 200 dipende solo da questo salvataggio.
2. *Elaborazione dopo la risposta* (`after()` → `processMedia` → `processAcquired`). La presa in carico
   atomica su `processed_at` dura 5 minuti. Prima del download o della lettura si ricontrolla il destinatario.
   Al primo tentativo la chat riceve un avviso breve, per esempio «Sto leggendo la foto. Per le modifiche
   serve la tua conferma». Si salvano già l'evento, la lettura e la proposta. Solo chi detiene ancora la presa
   può chiudere l'evento. Un tentativo superato non risponde e ritira le proposte che ha creato.
3. *Recupero dal database* (`sweepTelegram`). Il controllo parte dopo ogni richiesta, al massimo ogni 15 secondi
   per processo. In produzione parte anche all'avvio e poi ogni 30 secondi (`telegram-recovery.ts`). Riprende
   i media mai presi in carico da oltre 15 secondi o con presa scaduta. Oltre 30 minuti chiude con un avviso.
   Per le risposte `done` è previsto **un solo reinvio**. Dal 17 dicembre 2026, dopo un errore temporaneo,
   `processMedia` salva gli indici delle parti senza conferma e l'ora del prossimo tentativo in
   `transcript.acquired.delivery`. Ritenta dopo 2 secondi. Per HTTP 429 attende almeno `retry_after`
   (30 secondi se assente). Se l'attesa supera 10 secondi o il processo si interrompe, interviene il controllo
   periodico. In entrambi i casi `claimResend` assegna il reinvio a un solo processo. Si ricontrollano i permessi
   sull'intera risposta, poi si rimandano le sole parti mancanti. I rifiuti definitivi non vengono ritentati.
   Senza un esito salvato, il primo invio potrebbe essere ancora in corso e restano i 90 secondi di attesa.
4. *Ripresa di un tentativo interrotto*: le proposte portano l'evento che le ha generate
   (`payload.origin_event_id`). Se una è già confermata o in conferma, non si rilegge e la chat dice che
   l'operazione è partita; se è aperta, smette di valere (chat e sito) e la ripresa ne crea una nuova.
5. *Passaggio dal codice di prima*: un media che quel codice ha lasciato a metà (`received`, `processed_at` nullo,
   senza `transcript.acquired`), alla riconsegna di Telegram riceve 503 per due minuti dall'arrivo, come faceva quel
   codice (il suo processo potrebbe ancora leggerlo); poi viene **adottato** prima del 200 (`adoptAcquired`: si
   scrive `transcript.acquired` e si conserva la lettura già salvata) e da lì lo copre il recupero. Senza
   l'adozione il 200 avrebbe lasciato un lavoro che il recupero non vede.

Testo e pulsanti restano sincroni (elaborazione breve; la riconsegna di Telegram su 503 resta il loro recupero);
il loro ramo «fermo» ora prende in carico l'evento e fa lo stesso controllo della ripresa. **Correzione locale, non
distribuita** (dopo `ce72e58`): l'evento di testo o pulsante nasce già preso in carico dal primo tentativo
(`processed_at` all'inserimento) e anche quel tentativo chiude con il recinto. Vale per WhatsApp e Telegram, perché
`handleInbound` è lo stesso: è l'unico cambiamento al percorso di WhatsApp in questo addendum.

**Garanzie, distinte.**
- *Nessuna doppia operazione contabile.* Ogni operazione del gestionale (movimento di magazzino, archiviazione,
  prezzo…) parte da un tap su una proposta; acquisizione, lettura e proposta si salvano prima, ma non sono
  operazioni. La conferma è atomica su
  stato e revisione della proposta (`settle.ts`); la ripresa non lascia due proposte confermabili per lo stesso
  messaggio; un tentativo superato non chiude e non risponde. Eccezioni dichiarate nei limiti qui sotto: nel codice
  distribuito, un testo il cui tentativo originale fosse ancora vivo dopo due minuti (corretto in locale); la
  transizione dal codice di prima.
- *I messaggi invece possono ripetersi.* Con esito di consegna incerto (Telegram ha consegnato ma la risposta
  HTTP si è persa) il recupero rimanda il riepilogo una volta: i due riepiloghi portano lo stesso pulsante
  (`p:<id>:<revisione>:confirm`) e il secondo tap risponde «Già fatto, non lo ripeto».

**Limiti.**
- Dopo un riavvio il controllo può riprendere la lettura dopo 15 s (mai presa) o allo scadere della presa (5 minuti).
- Se un tentativo restasse vivo oltre la presa la lettura AI potrebbe essere chiamata due volte; risponde uno
  solo. Con i timeout di oggi non succede: una sola lettura AI per messaggio, nessun nuovo tentativo, e prima della
  chiusura al più riscontro 7 s + `getFile` 7 s + download 30 s + OpenCode 90 s più il database, contro 5 minuti
  di presa. Fa eccezione un database che non risponde (il client non ha un timeout proprio).
- Un solo nuovo invio automatico; se non parte nemmeno quello, la risposta resta salvata e la proposta resta
  confermabile dal sito («Da confermare»).
- Un media chiuso come `failed` (errore tecnico) o dal recupero dopo 30 minuti riceve un avviso; **se quell'avviso
  non parte, nessuno lo rimanda**: la persona potrebbe vedere soltanto l'avviso iniziale. Prima la riconsegna
  di Telegram su 503 copriva questo caso; ora il 200 è già partito. Il nuovo invio del recupero riguarda solo le
  risposte `done`. Possibile seguito: estenderlo agli avvisi salvati.
- Testo e pulsanti, **codice distribuito** (`ce72e58`): la ripresa dopo due minuti prende in carico l'evento (due
  riconsegne insieme non rielaborano due volte), ma il tentativo originale non è recintato. Provato con
  sincronizzazione controllata (collaudo 19, «il primo tentativo è VIVO»: il primo si ferma su un cancello, la
  riconsegna arriva «tre minuti dopo» con l'orologio del solo secondo tentativo e finisce, poi il primo riparte e
  finisce davvero; un conteggio):
  - primo fermo **prima** di creare la sua proposta: **due proposte aperte** per lo stesso messaggio, due risposte
    in chat con un pulsante «Conferma» ciascuna; il pulsante della riconsegna dà 1 movimento, quello del primo 0,
    i secondi tap 0 (dal codice: l'impronta di un conteggio comprende la giacenza, che il primo tap ha cambiato);
  - primo fermo **dopo** averla creata: la riconsegna la ritira (`superseded`) e ne crea una nuova; il primo però
    risponde lo stesso, con il pulsante della proposta ritirata, che non scrive (0 movimenti); quello nuovo 1.
  Provato solo con un conteggio: per un'azione la cui impronta non coprisse l'effetto, il secondo pulsante del primo
  caso non è provato.
  **Corretto in locale, non distribuito**: con la presa dall'inserimento gli stessi due collaudi danno una proposta
  confermabile, una sola risposta (il primo non risponde e ritira la proposta che ha creato), il pulsante della
  riconsegna 1 movimento e quello costruito della proposta ritirata 0; un controllo con il primo lento e nessuna
  riconsegna finisce e il suo pulsante scrive una volta. Anche la ripresa del ramo «fermo» chiude con il recinto:
  se resta viva oltre due minuti e la riprende una seconda riconsegna, la prima ripresa non risponde e ritira la
  proposta che ha creato (collaudo «anche la ripresa è recintata»: una proposta aperta, il suo pulsante 1 movimento,
  gli altri 0). Limite che resta: la proposta del perdente esiste come
  aperta fra la sua creazione e il suo ritiro (visibile per quell'intervallo in «Da confermare»); correzioni,
  annulli e risposte a domande fatti dal perdente non si ritirano.
- `instrumentation.ts` gira all'avvio per tutto il sito: un errore del recupero viene scritto nei log e non ferma
  il server (il recupero resta attivo dopo ogni richiesta del webhook).
- Passaggio dal codice di prima: le sue proposte non hanno `origin_event_id`, quindi la ripresa di un suo tentativo
  interrotto **dopo** aver creato una proposta non la riconosce (finestra di pochi millisecondi fra la proposta e la
  chiusura; lo stesso rischio del ramo «fermo» di quel codice). Si distribuisce senza eventi in lavorazione e si
  ricontrolla dopo il deploy, perché il momento esposto è l'arresto del processo di prima, una build dopo il push
  (runbook §34.4). Se Telegram non riconsegna un media rimasto a metà, quel media resta senza risposta: lo dice la
  query del runbook, e si chiede di rimandarlo. Il recupero copre un evento adottato solo entro le sue finestre,
  contate dall'arrivo originale (ripresa fino a 30 minuti, chiusura con l'avviso fino a 2 ore): adottato con una
  riconsegna più tardiva, se il lavoro dopo la risposta si interrompe nessuno lo riprende.
- Presa e dati di ripresa stanno in colonne esistenti (`processed_at`, jsonb): nessuna migration. Colonne
  dedicate e un indice unico sulle proposte aperte per evento sono un'alternativa (decisione del titolare).
- Collaudo: `__integration__/20-telegram-acquisizione.itest.ts`; controlli di mutazione nel runbook §34.4.

## Rollback

`deleteWebhook` (senza `drop_pending_updates`) ferma la ricezione in produzione; togliere `TELEGRAM_CHANNEL` da
Railway la spegne anche se il webhook restasse registrato (503). Il banco locale si riaccende con `poll.mjs` solo
dopo `deleteWebhook`. Procedura completa: `supabase/migrations_v2/PRODUCTION_ROLLOUT.md` §34.

Dopo l'addendum (acquisizione dei media) il 200 di un media non prova che il media sia stato letto. Telegram non
riconsegna ciò che ha già avuto 200, e senza `TELEGRAM_CHANNEL` il recupero non gira. Sia il ritorno al codice di
prima sia lo spegnimento del canale partono quindi da uno **svuotamento**: webhook tolto, codice nuovo ancora acceso
finché i media acquisiti sono conclusi. Se lo svuotamento non riesce, dopo il ritorno il ripiego
`scripts/telegram/rollback-reinject.mjs` rimanda quegli eventi al codice di prima, con lo stesso `update_id`.
Procedura, query e prova locale nel runbook §34.6.
