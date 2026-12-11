# Agente nel sito — errori, allegati, limiti, prove manuali

Riferimenti: [ADR 019](adr/019-agent-in-site.md), `modules/whatsapp/web.ts`, `components/agent/AgentChat.tsx`,
collaudo `modules/whatsapp/__integration__/42-agente-web.itest.ts`. Vale per la chat «Chiedi all'agente» del sito
(canale `web`, migration 101). Telegram e WhatsApp non cambiano.

## 1. Errori: che cosa resta e che cosa offre il pannello

Regola: un errore non fa mai nascere un'operazione nuova. La ripresa riusa lo stesso evento
(`whatsapp_events`, chiave `web:<utente>:<chiave dell'invio>`), la stessa proposta e la stessa chiave di comando
(`request_key`). Dove l'esito di una scrittura è incerto il pannello non dice mai «riprova».

| Caso | Che cosa c'è nel database | Che cosa fa il pannello | Prova |
|---|---|---|---|
| **Prima dell'acquisizione** — rete assente, sessione scaduta, troppi messaggi nel minuto, tetto dei file, risposta del server mai arrivata | Nessun evento. Per i rifiuti di limite nemmeno il file nel deposito. | Il messaggio resta fra i «non inviati» con il suo testo (nel dispositivo, `localStorage`) e il suo allegato (nel dispositivo, IndexedDB): sopravvive a chiusura e ricaricamento. «Riprova» rimanda lo **stesso invio con la stessa chiave**; se nel frattempo era arrivato, non nasce un doppione. | 42 · «errore PRIMA dell'acquisizione…», «limiti dei file PRIMA di salvarli…», «lo stesso messaggio rimandato (risposta persa)…» · e2e 9991 A6 |
| **Giorno della pagina cambiato** (mezzanotte passata con «Domani» aperto) | Nessun evento. | Avviso con il giorno aggiornato; il testo torna nel campo, un allegato resta fra i non inviati e riparte con il giorno nuovo. | 42 · «passata la mezzanotte…» |
| **Transitorio durante l'elaborazione** (eccezione tecnica) | Evento `failed`, senza risposta; le proposte nate in quel turno sono `superseded` (non confermabili). | Avviso «non ho eseguito nessuna operazione» con **«Riprova»**: riparte lo stesso evento (`retryConcluded`). Lo stesso vale se il dispositivo rimanda l'invio. | 42 · «errore tecnico nell'elaborazione…», «lo stesso invio rimandato dal dispositivo…» |
| **Transitorio durante la lettura** di foto, PDF, vocale (lettore non raggiungibile, file non scaricato) | Evento `done` con `transcript_status = errore_tecnico`; il file è nel deposito. | La risposta dice «tocca Riprova tra poco, il file è già qui» e porta **«Riprova»**: stesso evento, stesso file, nessun nuovo caricamento. | 42 · «errore transitorio nella lettura di una foto…», «file non più scaricabile…» |
| **Elaborazione interrotta** (processo fermato a metà) | Evento `received`. | «Sto leggendo…»; il recupero (`sweepWeb`) lo riprende dal solo database. Dopo 30 minuti si chiude con l'avviso e resta ripetibile con «Riprova». | 42 · «lavoro interrotto…», «un messaggio fermo da troppo…» |
| **Errore permanente del contenuto** (foto senza testo leggibile, lettura troncata, formato non ammesso, vocale troppo lungo) | Evento `done` con la risposta che dice che cosa fare. | Nessuna ripresa: rileggere lo stesso file darebbe lo stesso esito. Serve un file diverso, e la risposta lo dice. | 42 · «errore permanente del contenuto…», «un file che non è ciò che dichiara…» |
| **Operazione applicata, risposta persa** (scrittura avvenuta, ricevuta non salvata) | Proposta `applying` con i valori partiti (`payload.applying`) e `interrupted`. | Sotto «Non ho ancora la conferma dell'esito» il pannello **verifica** la stessa proposta (`verifyWebOutcome` → `recoverProposal`, stessa `request_key`): mostra «Esito: fatto, una volta sola» con la ricevuta salvata. La stessa verifica avviene al messaggio successivo e da «Da confermare». | 42 · «operazione applicata ma risposta persa…» |
| **Esito incerto** (azione non ripetibile senza rischio; conferma interrotta e poi accesso tolto) | Proposta `failed` con «esito non confermato» / «Esito non verificato». | «Esito non verificabile da qui: controlla il registro prima di riprovare. Non la ripeto da solo.» Mai «riprova», mai «nulla è stato registrato». | unit `web-thread.test.ts` · 42 · «conferma rimasta a metà, poi rimozione…» |
| **Doppio tocco / conferma contemporanea** da un'altra superficie | Una sola proposta passa da `open` ad `applying` (`settle.ts`); il secondo tocco riceve «Sto già eseguendo…». | Sotto quella risposta compare l'**esito della stessa proposta** appena c'è (ricevuta, rifiuto, incerto); finché è in corso il pannello continua a rileggere. | 42 · «doppio tocco mentre la conferma è in corso…», «doppio tocco e ritentativo…» |

Non cambia: il ruolo è riletto a ogni ripresa (chi è stato declassato o rimosso non recupera una scrittura), e la
ripresa vale solo per i messaggi della propria conversazione.

## 2. Allegati: ciclo di vita

Deposito: bucket privato `agent-media` (migration 101): 10 MB a file, solo PDF, JPEG, PNG, WebP, Ogg. Nessuna
policy: lo legge e lo scrive solo il server (service role). Percorso: `<pasticceria>/<utente>/<chiave dell'invio>.<est>`.

| Stato del file | Dove sta | Chi lo legge | Quando non serve più |
|---|---|---|---|
| **Non ancora inviato** (rete assente, invio fallito) | Solo nel dispositivo (IndexedDB `bos-agent-outbox-files`, per persona). | Il pannello, per riprovare. | Appena l'invio riesce o la persona tocca «Scarta»: il pannello lo toglie. |
| **Caricato, evento non nato** (il salvataggio è riuscito, l'acquisizione no) | `agent-media`, **senza** riga in `whatsapp_events`. | Nessuno. Se la persona riprova con la stessa chiave, l'invio riusa quel file. | È l'unico vero **orfano**: se l'invio viene scartato resta lì. |
| **In lettura** (evento `received`) | `agent-media` + evento con `media_id`. | Il motore (`transport.media`) e il recupero. | Mai durante la lettura. |
| **Letto, proposta aperta** (30 minuti) o **pratica DDT aperta** | `agent-media`. | La conferma lo riscarica (`source.file()`) per archiviarlo. | Mai finché una proposta o una pratica nata da quell'evento può ancora confermarsi. |
| **Letto, non riuscito per un problema tecnico** | `agent-media`. | «Riprova» lo rilegge. | Finché la persona può riprovare (conversazione visibile). |
| **Confermato e archiviato** | Una **copia** va nell'archivio documenti della pasticceria (`documents.acquireDocument`); l'originale resta in `agent-media`. | L'archivio usa la copia. L'originale serve solo a un secondo tocco che ritrova la ricevuta (non rilegge il file). | L'originale è ridondante dopo l'archiviazione, ma è un documento dell'utente: **non si cancella in automatico**. |
| **Letto e mai confermato** (proposta scaduta, annullata) | `agent-media`. | Nessuno, salvo una nuova richiesta sullo stesso messaggio. | Decisione di conservazione, non tecnica (vedi sotto). |

Oggi **nessun file di `agent-media` viene cancellato**, né dal codice né da un job: è lo stesso comportamento dei
media di Telegram (che però restano sui server di Telegram). Il rollback della 101 (`101_…_down.sql`) non elimina
il bucket da SQL: gli oggetti si tolgono prima, a mano, dall'API dello storage.

### Pulizia proposta (non attivata)

Solo i temporanei **dimostrabilmente orfani**: oggetti di `agent-media` senza alcun evento che li nomini, più vecchi
di **7 giorni**. Il margine copre con larghezza i casi in cui l'evento può ancora nascere (ritentativo dello stesso
invio dal dispositivo: l'allegato non inviato resta nel browser e può ripartire giorni dopo) e le operazioni
concorrenti (fra salvataggio e acquisizione passano millisecondi).

Prima un elenco in sola lettura, da far girare a mano e leggere:

```sql
select o.name, o.created_at, (o.metadata ->> 'size')::bigint as bytes
from storage.objects o
where o.bucket_id = 'agent-media'
  and o.created_at < now() - interval '7 days'
  and not exists (select 1 from public.whatsapp_events e where e.media_id = o.name)
order by o.created_at;
```

Solo dopo aver letto l'elenco, e solo con l'accordo del titolare del prodotto, la cancellazione di quei percorsi con
l'API dello storage (mai `delete` diretto su `storage.objects`). Se un ritentativo arrivasse dopo la pulizia, l'invio
ricarica il file dal dispositivo (stessa chiave, `upsert: false` → oggetto nuovo): nessun dato perso.

**Fuori dalla proposta**, perché sono documenti dell'utente: i file con un evento (letti, confermati o no). Per quelli
serve una decisione di conservazione (per esempio «originali già archiviati: N giorni»), che questo incarico non prende.

## 3. Limiti del caricamento dal sito

| Limite | Valore | Dove si applica | Prova |
|---|---|---|---|
| Dimensione della richiesta | 11 MB (`serverActions.bodySizeLimit`) | Next, prima del codice | — |
| Dimensione del file | 10 MB PDF (e bucket), 8 MB foto, 4 MB vocale: rifiutati **prima** di salvare | `prepareWebMedia` e bucket | 42 · «una foto oltre il limite di lettura…», «un file che non è ciò che dichiara…» |
| Tipo | PDF, JPEG, PNG, WebP, Ogg/Opus (WebM/Opus convertito) — verificato dai primi byte, non dal nome | `prepareUpload` | idem |
| Durata del vocale | 120 secondi | motore, alla lettura | collaudi del canale |
| Messaggi al minuto | 20 per conversazione | **prima** di acquisire e di salvare il file | 42 · «errore PRIMA dell'acquisizione…» |
| File nelle 24 ore | 60 per persona e pasticceria (`WEB_MEDIA_PER_DAY`) | **prima** di salvare il file | 42 · «limiti dei file PRIMA di salvarli…» |

Spazio occupato: al più 60 × 10 MB = **600 MB al giorno per persona**, e solo da chi ha una sessione valida in una
pasticceria cliente. Un invio rifiutato non lascia né evento né oggetto. Limiti noti: il conteggio è «leggi poi
scrivi» (due caricamenti nello stesso istante possono superare il tetto di una unità); non c'è una quota complessiva
per pasticceria né un allarme sullo spazio del bucket — da aggiungere se il volume reale lo richiede.

## 4. Prova manuale del microfono (dal telefono)

**Stato: superata l'11 dicembre 2026, secondo il riscontro dell'utente** («Prova superata»), sull'ambiente locale
descritto sotto (ascolto simulato, build `d387adb`). Telefono, browser e singole righe della checklist non sono
stati riportati: l'esito vale per la prova nel suo insieme. Non provato in produzione né con l'ascolto vero.

Come si era arrivati alla prova: Il microfono vero e il permesso del telefono non sono provati in automatico: il browser
senza schermo dei collaudi non ottiene `getUserMedia`. In automatico sono provati (con audio sintetico al posto del
microfono, spec 9991 · A16) i comandi del pannello: permesso negato, avvio, «Annulla», chiusura del pannello,
microfono scollegato, «Ferma e invia», rete assente e ripresa. Questa prova è quella reale e si fa a mano.

### Com'è fatto

- A riposo: il pulsante con il microfono, accanto alla graffetta.
- In registrazione il campo di testo lascia il posto a «● Registro… 0:07» e a **due pulsanti scritti**:
  **Annulla** (scarta, nulla parte) e **Ferma e invia** (ferma e manda subito il vocale all'agente).
- Il vocale parte **solo** con «Ferma e invia». Lo scartano, spegnendo il microfono e dicendolo nel pannello:
  «Annulla», la chiusura del pannello («Registrazione interrotta alla chiusura del pannello: il vocale non è stato
  inviato», mostrato alla riapertura), il microfono scollegato o un errore del registratore.
- Nessuna conferma in più: una scrittura chiesta a voce passa dal riepilogo con «Conferma» e «Annulla» come
  qualunque altro messaggio. Non c'è riascolto.
- Provati in automatico con audio sintetico (A16) anche l'errore del registratore e il permesso che arriva a
  pannello ormai chiuso (il microfono si spegne subito, nulla si registra).
- Il pulsante compare solo se il browser sa registrare in Ogg/Opus o WebM/Opus e la pagina è in HTTPS. Su iPhone
  dipende dalla versione di iOS: le versioni di Safari che registrano solo in MP4/AAC non mostrano il pulsante (il
  server legge solo Opus). La riga 0 della checklist lo verifica sul telefono vero.

### Ambiente per la prova (stack locale, dati sintetici)

```bash
E2E_PROJECT_ID=bakeryos-canale E2E_PORT=3520 bash scripts/e2e/phone-test.sh
```

Lo script crea un accesso dedicato (`prova.telefono@example.test`, titolare di «Pasticceria Prova Telefono» con
Burro 12 kg, Zucchero 20 kg, Farina 50 kg), scrive email e password in `prova-telefono.secrets` (ignorato da git)
e avvia l'inoltro HTTPS sulla rete locale e l'**ascolto simulato**. Telefono e computer devono stare sulla stessa
rete Wi-Fi. Il certificato è autofirmato: il telefono mostra un avviso, si prosegue.

La porta dell'ascolto simulato (4792) è **la stessa per tutti gli stack locali di questo computer**: finché lo
script è acceso, anche le altre build locali che leggono un vocale o una foto ricevono quelle frasi, e il caso A8
della spec 9991 si salta. Va fermato a prova finita (Ctrl-C, o chiudendo il processo). Ogni avvio rigenera la
password dell'accesso di prova.

Se la riga 0 fallisce (niente microfono): su Android si può provare con Chrome aggiornato; se il telefono non
considera sicura la pagina con il certificato autofirmato serve un tunnel HTTPS pubblico verso l'app locale, che
espone l'app fuori dalla rete di casa e va deciso a parte.

**L'ascolto è simulato**: non c'è nessun modello. Qualunque cosa si dica, il primo vocale viene «sentito» come
«quanto burro mi resta», il secondo come «buttati un chilo di zucchero», poi da capo. La prova dice se cattura,
annullamento, invio, rete e ripresa funzionano sul telefono; **non** dice nulla sulla qualità della trascrizione
(quella si prova in produzione o dal banco Telegram).

### Checklist

| # | Passo | Atteso |
|---|---|---|
| 0 | Apri l'indirizzo `https://…:3543/login` stampato dallo script, accetta l'avviso del certificato, accedi. Oggi › scheda «Domani» › «Chiedi all'agente». | In basso, accanto alla graffetta, c'è il **microfono**. Se manca: annota modello, browser e versione e fermati (browser senza Ogg/WebM Opus o pagina non considerata sicura). |
| 1 | **Permesso negato**: tocca il microfono e alla domanda del browser rispondi «Non consentire». | «Non riesco a usare il microfono: controlla il permesso del browser, oppure scrivi il messaggio.» Il campo di testo resta e funziona. |
| 2 | **Permesso concesso**: rimetti il permesso (impostazioni del sito nel browser; su iPhone ricarica la pagina), tocca il microfono, consenti. | Compare «● Registro… 0:00» con il tempo che scorre e i due pulsanti **Annulla** e **Ferma e invia**. Il telefono mostra il suo indicatore del microfono. |
| 3 | **Annullamento**: parla due secondi, tocca **Annulla**. | «Registrazione annullata: il vocale non è stato inviato.» Nessun messaggio «Vocale» nella conversazione. L'indicatore del microfono del telefono si spegne. |
| 4 | **Stop e invio**: tocca il microfono, parla 2–3 secondi, tocca **Ferma e invia**. | Compare il tuo messaggio con «vocale», poi «Ho ricevuto il vocale e lo sto ascoltando…», poi «Ho sentito: «quanto burro mi resta»» e «Burro: 12 kg» (ascolto simulato). Indicatore del microfono spento. |
| 5 | **Scrittura da vocale**: registra di nuovo e tocca **Ferma e invia**. | «Ho sentito: «buttati un chilo di zucchero»» e il riepilogo con **Conferma** e **Annulla**: nulla cambia finché non tocchi. Tocca **Annulla**. |
| 6 | **Chiusura durante la registrazione**: avvia una registrazione e chiudi il pannello (✕ o tocco fuori). | L'indicatore del microfono si spegne subito. Riapri il pannello: «Registrazione interrotta alla chiusura del pannello: il vocale non è stato inviato.» Nessun «Vocale» nuovo. |
| 7 | **Rete interrotta**: avvia una registrazione, metti la modalità aereo, tocca **Ferma e invia**. | Il vocale resta in fondo come non inviato, con **Riprova** e **Scarta**. Nulla è partito. |
| 8 | **Ripresa**: togli la modalità aereo, aspetta il Wi-Fi, tocca **Riprova**. Prima di farlo puoi chiudere e riaprire il pannello: il vocale è ancora lì. | Il vocale parte **una volta sola**: un solo messaggio «vocale», poi la risposta. |
| 9 | (facoltativo) **Blocco schermo o cambio app** durante la registrazione. | Annota che cosa succede: non è provato in automatico. Atteso: se il sistema toglie il microfono, «La registrazione si è interrotta: il vocale non è stato inviato.» |

Da annotare: modello, sistema, browser e versione; esito di ogni riga; tempo fra «Ferma e invia» e la risposta.

## 5. Che cosa è simulato e che cosa è reale nei collaudi

| Ambito | Simulato | Reale |
|---|---|---|
| Lettura di foto e vocali | Il lettore (MiMo / Claude) risponde con testi preparati | Caricamento, deposito, conversione WebM→Ogg, acquisizione, recupero, proposta, conferma, archivio |
| Testo dei PDF | L'estrazione del testo (`extractPdfText`) | Parser del DDT, pratica, conferma |
| Frasi libere | Le risposte di Claude | Interprete, riformulazione salvata, deduplica |
| Microfono | Il flusso audio (un oscillatore al posto del microfono, 9991 · A16) e l'ascolto | Comandi del pannello: avvio, «Annulla», «Ferma e invia», chiusura, scollegamento, rete. Microfono vero e permesso del telefono: solo la prova manuale del §4, **non eseguita** |
| Telegram | Server Telegram finto in locale | Motore, collegamento, recupero |
| Database, RLS, trigger, storage | — | Stack Supabase locale, catena completa delle migration |

## 6. Prove nel browser (spec `9991-agente-web`) e pannello chiuso

| Garanzia | Prova | Che cosa asserisce |
|---|---|---|
| A pannello chiuso «Oggi» non carica nulla dell'agente | A11 (telefono 390 px e desktop 1280 px, con una conversazione e un PDF già esistenti) | nessuna azione del server, nessuna richiesta allo storage, nessuno script caricato che contenga il codice della chat; all'apertura lo script arriva e la conversazione si legge |
| «Riprova» riusa lo stesso evento | A12 | evento `failed` → un tocco → risposta; numero di eventi invariato, lo stesso evento passa a `done` |
| Esito definitivo dopo il doppio tocco | A13 | «Sto già eseguendo…» → l'esito della **stessa** proposta compare da solo («fatto, una volta sola» con la ricevuta); nessuna scrittura dal secondo tocco |
| Allegato non inviato conservato | A14 | invio interrotto → 0 eventi; dopo il ricaricamento il file è ancora fra i non inviati; «Riprova» → 1 evento, 1 oggetto nel deposito |
| Due persone nello stesso browser | A15 (due schede, stesso profilo del browser) | dopo il cambio di accesso nell'altra scheda, «Riprova» sul non inviato di X: avviso, 0 eventi per X e per Y, spariti non inviati, bozza e conversazione di X; una risposta di Y arrivata dopo il ritorno di X sparisce quando si torna sulla scheda; nel dispositivo il non inviato resta solo sotto la chiave di X |
| Vocale solo con «Ferma e invia» | A16 (audio sintetico) | permesso negato → avviso; «Annulla», chiusura del pannello e microfono scollegato → 0 eventi, tracce audio spente, avviso scritto; rete assente → non inviato, «Riprova» → 1 evento; «Ferma e invia» → 1 evento |
| Rete assente, risposta persa | A6 | messaggio fra i non inviati anche dopo il ricaricamento; ritentativo con la stessa chiave: 1 evento, 1 proposta |

Peso della pagina: la chat è un modulo importato all'apertura del pannello (`import()` in `AgentEntry`), fuori dal
primo caricamento di «Oggi».

## 7. Condizioni dei collaudi locali emerse in questa verifica

- **Fra mezzanotte e l'una (Europe/Rome)** alcuni collaudi confrontano una data UTC con «oggi» di Roma e falliscono
  anche su `origin/main`: `10-ordini-collegati` (4 casi, `shared-orders.ts` usa `submittedAt.slice(0,10)`), `86·T3`
  («di oggi» su un ordine che il seed data con `current_date` UTC). Le esecuzioni registrate sono fatte dopo l'una.
- `88-persone-accessi` usava una chat fissa: dopo un giro completo, al primo giro dopo l'avvio dell'app P3 riceveva
  «non fai più parte…» invece di «non è collegata» (anche su `origin/main` `046bfe1`). Ora la chat è nuova a ogni giro.
- `999·V1` richiede due prodotti al banco (il selettore «Prodotto» compare da due in su): il secondo è ora della
  fixture. Era rossa anche su `origin/main` `046bfe1` con lo stesso seed.
- Le misure `domani-paths` vanno eseguite **dopo** `86-telegram` sullo stesso seed (86 chiude l'ordine di burro del
  seed, che altrimenti si somma a quello della fixture).

## 8. Fluidità: stesse misure su `origin/main` e sul candidato (11 dicembre 2026, solo locale)

Stesse condizioni per entrambi: stack `bakeryos-canale` ricreato da zero, seed, build di produzione, `86-telegram`,
poi `domani-paths` e `turno-paths` in modo «dopo», profilo telefono. Base: `046bfe1`. Candidato: `dcd57f2` (primo
giro) e `357f8f2` (ripetizioni; fra i due cambiano solo spec di misura, un collaudo e documenti).

- **Passaggi** (tocchi, testo scritto e riscritto, cambi di schermata, chiamate al modello, cose da ricordare):
  identici in tutti i 35 percorsi (14 «Domani», 21 «Turno»). In «Domani» T2 il percorso del candidato è «Chiedi
  all'agente» al posto del modulo tolto dalla scheda: stessi 5 caratteri scritti, stessi tocchi.
- **Tempi di «Turno»**, mediana di 3 giri (base) e 4 giri (candidato), a blocchi non alternati: somma delle mediane
  19,2 s → 19,1 s. Un solo percorso si sposta oltre il rumore: **P3c «l'agente nelle pagine»** (Oggi e piano, telefono
  e desktop) 2,3 s → 3,2 s, in tutti e quattro i giri. In Oggi la scorciatoia ora è un messaggio della conversazione
  (acquisito, elaborato dal motore, salvato) e non più una lettura diretta: è il costo del percorso unico.
- **Tempi di «Domani»**, mediana di 4 giri per parte: somma delle mediane 12,0 s → 12,7 s. Il percorso cambiato,
  **T2** (domanda da Oggi fino al piano salvato: prima modulo e pagina di simulazione, ora «Chiedi all'agente»), passa
  da 2,1 s a 2,4 s. V3 e V5 superano la soglia sulla mediana ma oscillano fra circa 0,5 e 1,0 s **su entrambi** i
  codici (stessi due valori nei giri della base): non è una differenza attribuibile al candidato. Gli altri
  percorsi coincidono entro il rumore.
- **Peso di «Oggi»** (`next build`): pagina 3,07 kB → 2,08 kB; primo caricamento 116 kB → 117 kB; condiviso 103 kB
  invariato. La chat non è nel primo caricamento (prova A11).

Non misurato: rete lenta, telefono reale, conversazioni lunghe (il pannello legge gli ultimi 40 scambi).

### 8.1 P3c scomposto per fasi, e che cosa è stato corretto (11 dicembre 2026, mattina)

Misure con `e2e/measure/agente-fasi.spec.ts`: base `046bfe1` su `:3521` e candidato su `:3520`, **stesso stack e
stesso database**, a blocchi alternati, profilo telefono. Tempi del collaudo automatico in locale.

**Quanti erano davvero.** I 900 ms (2,3 s → 3,2 s) venivano dalle misure della sera prima, a blocchi **non**
alternati. Rimisurato passo per passo a blocchi alternati, il candidato `c1bb982` stava a 2,88 s contro 2,47 s della
base: circa **+410 ms** (mediana di 6 giri). Il resto era l'oscillazione di ±300 ms per caricamento di pagina
descritta nell'ultima riga, caduta in modo diverso nei due blocchi.

**Dove stava il tempo** (candidato `c1bb982` contro base):

| Causa | Quanto | Evidenza | Esito |
|---|---|---|---|
| La chat compariva 300 ms dopo l'arrivo del suo codice | ~300 ms a ogni apertura in cui si usa la chat | script della chat finito a 34 ms dal tocco, prima azione della chat partita a 338 ms. È l'attesa con cui React sostituisce il segnaposto di un confine Suspense (`next/dynamic`) | **Corretto**: `import()` diretto, la chat compare appena il codice c'è (prima azione a 36 ms) |
| La lettura della conversazione partiva solo dopo il codice **e** dopo l'attesa di React | lettura 338 → 392 ms dal tocco; la domanda parte a 391 ms | istanti delle due azioni. Non è dimostrato che la domanda fosse in coda dietro la lettura: le due cose coincidono | **Corretto**: la lettura parte al tocco insieme al codice (36 → 71 ms), molto prima che si possa toccare la domanda |
| In «Oggi» la domanda è un messaggio del motore e non una lettura diretta | server 90–104 ms contro 48–54 ms | tempi di risposta delle due azioni | **Costo necessario** (vedi la divisione sotto). Tolta una lettura in serie (`ensureWebLink` e ricerca dell'invio ora insieme) |
| La scheda «Domani» è mostrata 300 ms dopo quando arriva un istante dopo l'ossatura della pagina | ±300 ms per caricamento, su **entrambe** le build | 40 caricamenti per parte: in ritardo 19 su 40 (base) e 14 su 40 (candidato); il server manda la scheda negli stessi 6–8 ms | **Non del candidato, non corretto qui**: è l'effetto che fa oscillare P3c (tre caricamenti di pagina) e, la sera prima, V3 e V5 |

**Il tempo sul server, diviso** (stesso codice chiamato in processo contro il database locale, mediana di 25 giri;
qui non c'è la rete né il passaggio dall'azione del server, quindi i totali sono più bassi di quelli visti dal
browser):

| Fase | Apertura del pannello | Messaggio di testo |
|---|---|---|
| Sessione (persona, pasticceria, ruolo) | 2,9 ms | 6,6 ms |
| Collegamento del sito / ricerca dell'invio / limite al minuto | 1,4 ms | 1,6 + 1,6 + 3,3 ms |
| **Acquisizione** (evento salvato prima di elaborare) | — | 4,3 ms |
| **Elaborazione** (presa in carico, interprete, lettura dal registro, risposta salvata) | — | 49,3 ms |
| **Rilettura della conversazione** (eventi, proposte, esiti) | 4,4 ms | 4,7 ms |
| Totale | 7,5 ms | 65,3 ms |

Il costo è quasi tutto nell'elaborazione del motore, la stessa di Telegram. Acquisizione e rilettura, cioè ciò che
rende il messaggio recuperabile e la conversazione persistente, pesano circa 9 ms. In produzione ogni lettura è un
giro di rete verso il database: i numeri assoluti saranno più alti, le proporzioni no. Non misurato in produzione.

Che cosa **non** rallenta: l'apertura del pannello (41 ms su entrambe), la domanda nel piano (stessa azione, 322–324
ms dal tocco al server prima della correzione su entrambe), la parte desktop.

**Dopo la correzione** (`d387adb`), stessi percorsi delle misure ufficiali, 6 blocchi alternati per parte:

| Percorso | Base `046bfe1` | Candidato `d387adb` | Giri (ms) |
|---|---|---|---|
| «Turno» P3c, l'agente nelle pagine | 2,77 s | 2,82 s | base 3247 2803 2427 2663 2812 2741 · candidato 2738 2704 2896 2400 2938 3497 |
| «Domani» T2, dalla domanda al piano salvato | 2,46 s | 1,83 s | base 2461 2455 2457 2075 2503 2439 · candidato 1819 1844 1873 2099 1746 1518 |

Per fasi, in «Oggi» (23 giri per parte, pagina ferma prima del tocco): dal tocco sulla domanda alla risposta in
vista 110 ms (candidato) contro 92 ms (base).

Compromessi che restano, dichiarati:

- In «Oggi» la risposta alla scorciatoia costa circa 50 ms di server in più della lettura diretta di prima: è il
  prezzo di avere un solo percorso (messaggio acquisito, recuperabile, nella conversazione).
- P3c oscilla di ±300 ms per caricamento di pagina su entrambe le build: con 6 giri la differenza di 45 ms fra le
  mediane **non è distinguibile dal rumore**. L'obiettivo di fluidità non è dichiarato raggiunto su questa base.
- Nel piano, con la pagina ferma, il tocco automatico sulla domanda arriva circa 90 ms dopo nel candidato (410
  contro 323 ms): il pannello è più alto e finisce di salire circa 30 ms dopo; il resto non è stato isolato. Nel
  giro passo per passo la differenza è di 5 ms.
- Il codice della chat non si precarica con la pagina (lo vieta la garanzia A11): su una rete lenta la prima
  apertura aspetta lo scaricamento. Non misurato: rete lenta, telefono reale, conversazioni lunghe.

## 9. Persone diverse nello stesso browser

**Il fallimento singolo di «la ripresa non attraversa le persone».** Nei log ce n'erano due, con cause diverse:

- 00:08 (`Nessuna organizzazione associata`): il collaudo era in scrittura, prima del commit `a085ee9`; il collega
  usato non aveva più l'accesso. Le uniche evidenze sono il log e l'orario.
- 00:30 (`expected 'done' to be 'failed'`): **stato condiviso nel collaudo, non un passaggio fra persone.** Il caso
  precedente (foto oltre 8 MB, allora in scrittura) aveva lasciato una foto accettata e ancora in lettura; l'errore
  finto «alla prossima chiamata» è finito su quella lettura (nel log l'evento fallito è `kind: 'image'`, lo stesso
  della foto), e il messaggio che doveva fallire è riuscito. Riprodotto in modo controllato 5 volte su 5 (foto
  accettata e non attesa → stessa firma; foto attesa → il caso passa). Corretta la precondizione: si aspettano le
  letture in corso e l'errore finto vale solo per la conversazione indicata. Le asserzioni non sono cambiate.

**Il difetto vero trovato leggendo il pannello** (non era la causa del fallimento): con il pannello di X aperto in
una scheda e l'accesso cambiato in un'altra scheda dello stesso browser, i non inviati e la bozza di X restavano
nel pannello; «Riprova» li mandava con la sessione di Y (il testo di X diventava un messaggio di Y) e venivano
salvati nel dispositivo sotto la chiave di Y.

Com'è adesso:

| Livello | Regola | Prova |
|---|---|---|
| Server | Ogni richiesta del pannello porta la chiave della persona che stava mostrando. Se la sessione è di un altro: `identity_changed`, nulla acquisito, ripreso o verificato | 42 «ciò che il pannello di X aveva in sospeso…»: testo, tocco su «Conferma», file, ripresa e verifica rifiutati; 0 eventi e 0 file per Y, proposte e giacenze di X invariate |
| Server | Anche senza chiave (richiesta costruita a mano) pulsanti, verifiche, riprese e file di X non valgono per Y | 42 «senza la chiave…»: proposta di X resta aperta, verifica e ripresa senza effetto, il file con la stessa chiave d'invio finisce nella cartella di Y, la conversazione di Y non contiene testi, file, proposte né eventi di X |
| Server | Una richiesta di X ancora in elaborazione non lascia nulla a Y | 42 «richiesta di X ancora in elaborazione…»: Y apre e scrive mentre X è fermo a metà; la risposta resta sull'evento di X |
| Chiave | Di persona **e** pasticceria, opaca | 42 «la chiave del pannello…» |
| Pannello | Alla prima risposta di un'altra persona dimentica non inviati, bozza, avvisi, verifiche e registrazione; tornando sulla scheda rilegge | 9991 · A15 |

Limite dichiarato: finché la scheda rimasta aperta non fa una richiesta e non torna in primo piano, **continua a
mostrare ciò che mostrava** (la conversazione di X, come il resto della pagina di X). Vale per tutto il sito, non
solo per l'agente: l'uscita non ricarica le altre schede.

