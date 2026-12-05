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
4. **Acquisizione affidabile.** La route elabora l'aggiornamento PRIMA di rispondere e mappa l'esito del motore
   (`InboundOutcome`): `handled` → 200; `busy` (stesso aggiornamento in lavorazione da meno di due minuti) e
   `undelivered` (risposta salvata ma non partita, entro cinque minuti dall'arrivo) → 503, e Telegram
   riconsegna; un errore prima di uno stato salvato → 503, ma non oltre dieci minuti dal primo errore sullo
   stesso aggiornamento (poi 200 e log: un errore permanente non deve bloccare la coda del bot); un corpo
   illeggibile con il segreto giusto → 200 e log (riconsegnarlo non serve). Niente deduplica in memoria e niente lavoro dopo la
   risposta (`after()`): un riavvio non fa dichiarare acquisito un aggiornamento che poi si perde. La deduplica
   resta quella persistente del motore (`whatsapp_events.wamid = telegram:<chat>:<update_id>`): una riconsegna
   rimanda la risposta salvata senza rielaborare; conferme con presa in carico atomica e ricevuta.
5. **Testi.** Le parole di Telegram nei messaggi sul collegamento sono neutre («Impostazioni → Telegram», mai
   «sito di prova») e valgono in entrambi i modi; `/start` ha un testo di produzione e uno del banco. Il pannello
   Impostazioni → Telegram è sempre presente (bot e link `t.me`, codice, revoca; oppure «non attivo» /
   «configurazione incompleta»); la home porta al bot (`telegram_active`) o al collegamento (`telegram_connect`).

## Invarianti confermati (nessun cambiamento)

Nessuna scrittura contabile dalla sola foto; riepilogo e tap di conferma per ogni modifica; idempotenza nel
database; ledger append-only; nessun «registrato / non registrato» senza prova; regole del canale applicate dal
database (claim `bakeryos_channel` nel JWT); nessuna modifica al regime POS né alle regole di WhatsApp.

## Conseguenze e limiti dichiarati

- **Un solo ricevitore per bot.** Webhook e `getUpdates` si escludono: dopo il passaggio il banco locale non può
  usare questo bot (`poll.mjs` si ferma se trova un webhook). I collaudi locali futuri usano **un altro bot**.
- **Riconsegne di Telegram.** Numero di tentativi, intervalli e timeout del webhook non sono documentati
  («a reasonable amount of attempts»); gli aggiornamenti restano al massimo 24 ore. Un aggiornamento fermo
  «in lavorazione» viene ripreso solo se Telegram lo riconsegna dopo i due minuti: se Telegram smette prima,
  resta fermo. Una risposta non consegnata smette di essere richiesta dopo cinque minuti (un errore permanente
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

## Rollback

`deleteWebhook` (senza `drop_pending_updates`) ferma la ricezione in produzione; togliere `TELEGRAM_CHANNEL` da
Railway la spegne anche se il webhook restasse registrato (503). Il banco locale si riaccende con `poll.mjs` solo
dopo `deleteWebhook`. Procedura completa: `supabase/migrations_v2/PRODUCTION_ROLLOUT.md` §34.
