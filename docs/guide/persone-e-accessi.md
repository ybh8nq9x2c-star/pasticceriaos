# Persone e accessi — guida pratica

Ogni persona della pasticceria usa l'agente con **il proprio account** e **il proprio numero**.
I dati sono della pasticceria; ogni operazione porta il nome di chi l'ha fatta.
Decisioni e dettagli tecnici: [ADR 016](../adr/016-team-access-individual-links.md).

## I tre ruoli

| Ruolo (come lo vedi nel sito) | Cosa può fare |
|---|---|
| **Titolare** | Tutto, più la gestione di persone e accessi, i dati fiscali e le altre impostazioni riservate. |
| **Responsabile laboratorio** (collaboratore) | Legge e registra le operazioni di ogni giorno: scorte, ordini, arrivi, produzione, banco. Non gestisce le persone. |
| **Operatore (sola lettura)** | Consulta. Non registra nulla, né dal sito né dalla chat. |

Dalla chat nessuno, nemmeno il titolare, modifica impostazioni, crea fornitori o gestisce persone:
si fa dal sito.

## Per il titolare

1. **Invita.** Sito → Impostazioni → «Persone e accessi». Scrivi l'email della persona, scegli il
   ruolo, premi «Crea invito».
2. **Consegna il link.** Il link compare **una volta sola**: copialo e mandalo tu alla persona
   (BakeryOs non lo spedisce). Vale 7 giorni e si usa una volta. Se lo perdi, annulla l'invito e
   creane uno nuovo.
3. **La persona entra da sé**, con il proprio account e la propria password. Tu non devi conoscere
   la sua password né inserire codici al suo posto.
4. **Segui lo stato.** Nella stessa sezione vedi gli inviti in attesa, i membri, il loro ruolo e se
   hanno collegato il telefono (del numero vedi solo le ultime cifre).
5. **Cambia ruolo** quando serve: vale dal messaggio successivo. Una proposta rimasta aperta in
   chat non conserva i permessi di prima.
6. **Chiudi un collegamento** («Scollega») se una persona cambia o perde il telefono: potrà
   ricollegarsi da sé con il nuovo. Non puoi collegare tu un numero al suo posto.
7. **Rimuovi una persona** («Rimuovi» → «Conferma rimozione»): da quel momento non entra più nella
   pasticceria dal sito e il suo telefono non riceve più alcun dato. Le operazioni che aveva già
   registrato restano, con il suo nome.

Cose da sapere:

- Non puoi rimuovere o declassare te stesso, e la pasticceria non resta mai senza titolare. Per
  passare la mano: promuovi un'altra persona a titolare; sarà lei a cambiare il tuo ruolo.
- Un messaggio **già arrivato** sul telefono di una persona non si può ritirare. La revoca vale da
  quel momento in poi.
- Una persona appartiene a una sola pasticceria per volta.

## Per chi viene invitato

1. **Apri il link** che ti ha mandato il titolare.
2. **Accedi** con il tuo account BakeryOs, oppure creane uno **con la stessa email** a cui è
   intestato l'invito (se ti viene chiesto, conferma l'email e poi riapri il link). Con un'altra
   email l'invito non si può accettare.
3. Premi **«Accetta l'invito»**. Non creare una pasticceria nuova: entri in quella del titolare.
4. **Collega il tuo telefono.** Sito → Impostazioni → «WhatsApp» → «Collega il mio WhatsApp».
   Compare un codice di 8 cifre valido 10 minuti: scrivi dal **tuo** WhatsApp al numero indicato
   «COLLEGA» seguito dal codice. Il codice vale una volta e solo per te.
5. **Usa la chat.** Chiedi («quanto burro abbiamo?») o detta un'operazione: prima di registrare
   qualcosa ricevi un riepilogo e confermi con il pulsante. Le tue proposte le confermi solo tu.
6. **Cambi telefono?** Impostazioni → «Scollega il numero», poi ricollega il nuovo. I pulsanti e le
   proposte del vecchio numero non valgono più.

Se il titolare ti toglie l'accesso o chiude il tuo collegamento, la chat te lo dice e non mostra
più dati.

## Telegram (sito pubblico)

Dove Telegram è attivo (ADR 017), ognuno collega la **propria chat privata** con il bot di BakeryOs,
con il proprio account, come per WhatsApp:

1. Accedi al sito pubblico con il **tuo** account → Impostazioni → «Telegram». Controlla il nome del
   bot indicato (link `t.me`): scrivi solo a quello.
2. Premi **«Collega la mia chat Telegram»**: compare `COLLEGA xxxx xxxx`, valido 10 minuti e una
   volta sola.
3. Apri la chat **privata** con il bot (non un gruppo) e scrivi quel messaggio. Il bot risponde
   «Collegamento riuscito».
4. Chiedi una lettura («quanto burro abbiamo?»). Le modifiche partono solo dopo il riepilogo e il tuo
   tap di conferma; chi è in sola lettura consulta e basta.
5. Per smettere: Impostazioni → «Scollega la chat». Le proposte aperte in chat non valgono più.

Se in Impostazioni compare «Telegram non è ancora pronto» il canale non è configurato sul server: il
bot non elabora nulla finché il titolare non completa la configurazione (il titolare vede che cosa
manca). Collegamenti fatti sul banco di prova locale non valgono qui: va ricollegata la chat.

## Prova manuale: due persone, due pasticcerie (Telegram, solo in locale)

Telegram serve soltanto a provare lo stesso motore sul proprio computer, con dati finti. Non tocca
la produzione e non manda email vere. Servono: Docker acceso, Node 22, un bot Telegram **dedicato
alle prove** (BotFather → `/newbot`) con il token nel file `.env.telegram`, e due telefoni (o due
account Telegram).

```bash
bash scripts/telegram/bench.sh up
```

```bash
bash scripts/telegram/bench.sh credentials
```

Il primo comando prepara due pasticcerie di prova (A e B) e sei persone; il secondo mostra
l'indirizzo del sito di prova (`http://localhost:3100`) e le credenziali di ciascuna.

1. **Persona 1** (titolare di A) apre il sito di prova in una finestra, accede con le credenziali
   «Pasticceria di prova A · Titolare», va in Impostazioni → «Telegram di prova», preme «Collega la
   mia chat Telegram» e scrive al bot, dalla **propria** chat privata, «COLLEGA» e il codice.
2. **Persona 2** (titolare o collaboratore di B) fa lo stesso in una finestra anonima o in un altro
   browser, con le credenziali di B e dal **proprio** Telegram.
3. Entrambe scrivono al bot: `quanto burro abbiamo?` → risposte diverse (in A il burro è a zero, in
   B ce ne sono 4 kg). Nessuna vede i dati dell'altra.
4. Persona 2, se collaboratore: `ho contato 6 kg di burro` → riepilogo → tap su conferma → nel sito
   di B il movimento porta il suo nome.
5. Da un terzo account Telegram non collegato: qualunque messaggio riceve solo le istruzioni per
   collegarsi. In un gruppo il bot non risponde.
6. Nel sito di A, il titolare apre «Persone e accessi»: invita una persona, oppure usa un
   collaboratore già presente (credenziali nel file). Il collaboratore collega la propria chat;
   il titolare lo vede collegato.
7. Il titolare lo porta a «Operatore (sola lettura)»: dalla chat del collaboratore
   `ho contato 3 kg di farina` viene rifiutato; le domande funzionano ancora.
8. Il titolare preme «Scollega» sulla sua riga: la chat riceve l'avviso e nessun dato; il
   collaboratore può ricollegarsi da sé con un codice nuovo.
9. Il titolare lo rimuove: la chat riceve «non fai più parte della pasticceria», il sito non gli
   mostra più la pasticceria, un vecchio pulsante di conferma non registra nulla.

```bash
bash scripts/telegram/bench.sh down
```

`up` riparte sempre da dati nuovi; `down` spegne tutto ed elimina il file delle credenziali.
