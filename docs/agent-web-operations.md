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

Il microfono **non è stato provato in automatico**: il browser senza schermo usato dai collaudi non concede
`getUserMedia`. I collaudi coprono solo ciò che avviene **dopo** la registrazione, con un lettore simulato
(vocale Ogg e WebM caricati come file: 42 e 9991 A8). Questa prova è reale e va fatta a mano, su Android (Chrome)
e su iPhone (Safari), con l'app in HTTPS.

Com'è fatto oggi, da sapere prima di provare: il pulsante è uno solo, **microfono → quadrato**. Toccare il
quadrato **ferma e invia** subito. Non c'è riascolto prima dell'invio e non c'è un annullamento della
registrazione: una registrazione partita per errore si può solo fermare (e parte l'invio).

| # | Passo | Atteso |
|---|---|---|
| 1 | Oggi → «Chiedi all'agente». Guarda la barra in basso. | C'è il pulsante con il microfono. Se manca, il browser non registra in Ogg o WebM/Opus: annota modello e browser. |
| 2 | **Permesso**: tocca il microfono la prima volta. | Il browser chiede il permesso. Concedilo: il pulsante diventa un quadrato rosso. |
| 3 | **Avvio**: di' «quanto burro mi resta?» (2–3 secondi). | Il pulsante resta il quadrato per tutta la registrazione; annota se il telefono mostra il suo indicatore del microfono. |
| 4 | **Arresto e invio**: tocca il quadrato. | Compare il tuo messaggio «Vocale», poi «Ho ricevuto il vocale e lo sto ascoltando…», poi entro circa 20 secondi «Ho sentito: «…»» e la giacenza del burro. Nessun pulsante di conferma (è una lettura). |
| 5 | **Scrittura da vocale**: registra «buttati un chilo di zucchero», ferma. | Arriva il riepilogo con «Conferma» e «Annulla»: nulla cambia finché non tocchi. Tocca **Annulla**. |
| 6 | **Riascolto**: cerca un modo per riascoltare il vocale prima o dopo l'invio. | Non previsto: nella conversazione resta la riga «Vocale», senza lettore. |
| 7 | **Annullamento della registrazione**: avvia e prova ad annullare senza inviare. | Non previsto: l'unico comando è il quadrato, che invia. Annota se serve. |
| 8 | **Permesso negato**: nelle impostazioni del sito nel browser togli il permesso del microfono, ricarica, tocca il microfono. | Avviso «Non riesco a usare il microfono: controlla il permesso del browser, oppure scrivi il messaggio.» Niente parte, il campo di testo funziona. |
| 9 | **Rete assente**: modalità aereo, registra e ferma; poi riattiva la rete. | Il vocale resta fra i non inviati con «Riprova» e «Scarta»; «Riprova» lo manda una volta sola. Chiudi e riapri il pannello prima di riprovare: il vocale è ancora lì. |
| 10 | **Vocale lungo**: registra oltre due minuti. | Risposta «Il vocale è troppo lungo: mandamene uno sotto i due minuti, o dividilo.» |

Da annotare per ogni telefono: modello, browser e versione, esito di ogni riga, tempo fra l'arresto e la risposta.

## 5. Che cosa è simulato e che cosa è reale nei collaudi

| Ambito | Simulato | Reale |
|---|---|---|
| Lettura di foto e vocali | Il lettore (MiMo / Claude) risponde con testi preparati | Caricamento, deposito, conversione WebM→Ogg, acquisizione, recupero, proposta, conferma, archivio |
| Testo dei PDF | L'estrazione del testo (`extractPdfText`) | Parser del DDT, pratica, conferma |
| Frasi libere | Le risposte di Claude | Interprete, riformulazione salvata, deduplica |
| Microfono | — (non provato) | Solo la prova manuale del §4 |
| Telegram | Server Telegram finto in locale | Motore, collegamento, recupero |
| Database, RLS, trigger, storage | — | Stack Supabase locale, catena completa delle migration |

## 6. Prove nel browser (spec `9991-agente-web`) e pannello chiuso

| Garanzia | Prova | Che cosa asserisce |
|---|---|---|
| A pannello chiuso «Oggi» non carica nulla dell'agente | A11 (telefono 390 px e desktop 1280 px, con una conversazione e un PDF già esistenti) | nessuna azione del server, nessuna richiesta allo storage, nessuno script caricato che contenga il codice della chat; all'apertura lo script arriva e la conversazione si legge |
| «Riprova» riusa lo stesso evento | A12 | evento `failed` → un tocco → risposta; numero di eventi invariato, lo stesso evento passa a `done` |
| Esito definitivo dopo il doppio tocco | A13 | «Sto già eseguendo…» → l'esito della **stessa** proposta compare da solo («fatto, una volta sola» con la ricevuta); nessuna scrittura dal secondo tocco |
| Allegato non inviato conservato | A14 | invio interrotto → 0 eventi; dopo il ricaricamento il file è ancora fra i non inviati; «Riprova» → 1 evento, 1 oggetto nel deposito |
| Rete assente, risposta persa | A6 | messaggio fra i non inviati anche dopo il ricaricamento; ritentativo con la stessa chiave: 1 evento, 1 proposta |

Peso della pagina: la chat è un modulo caricato all'apertura del pannello (`next/dynamic`), fuori dal primo
caricamento di «Oggi».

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
