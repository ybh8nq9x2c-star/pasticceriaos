# ADR 019 — Un solo agente operativo: «Chiedi all'agente» nel sito è il terzo canale dello stesso motore

**Data:** 2026-12-10 · **Stato:** implementato sul ramo `feat/agente-unico-web`, **non rilasciato** (nessun push,
merge o deploy; migration 101 non applicata in produzione) · **Area:** `modules/whatsapp`, `components/agent`,
scheda «Domani» · **Sostituisce** la parte «Agente nelle pagine» del 7 dicembre 2026 (domande predefinite, sola
lettura)

## Contesto

In Oggi la scheda «Domani» aveva due ingressi conversazionali: il modulo «Cosa riesco a produrre?» (campo, «Verifica»,
pagina `/production/simula`) e «Chiedi all'agente», che offriva solo quattro domande predefinite (`site-agent.ts`) e
restituiva consultazioni e collegamenti. Chi voleva scrivere una frase, mandare un DDT o confermare un'operazione
doveva aprire Telegram. Due agenti diversi per la stessa persona: capacità diverse a seconda di dove si scrive.

## Decisione

1. **Il sito è un canale del motore, non un secondo agente.** `modules/whatsapp/web.ts` consegna testo, tocchi e file
   a `acquireInbound` / `processAcquired` come fanno le route di WhatsApp e Telegram. Nessun interprete, registro,
   handler o percorso di conferma è duplicato. Una nuova azione del registro è disponibile nel sito senza altro
   codice.
2. **Identità dalla sessione.** Il server deriva utente, pasticceria e ruolo da `requireSession()` a ogni richiesta e
   apre da sé un collegamento `channel='web'` (`wa_user_id='web:<utente>'`, vincolo nella 101). Nessun numero, codice
   o Telegram. Il browser non invia mai identità.
3. **La conversazione sono gli eventi.** Nessuna tabella nuova: ogni messaggio è un evento acquisito
   (`whatsapp_events.acquired`), la risposta è quella che il motore salva sull'evento prima di consegnarla
   (`reply`). Il trasporto del sito non consegna nulla: il pannello legge. Niente viene inoltrato a Telegram.
4. **Prima si acquisisce, poi si lavora.** Anche testo e tocchi (in chat li riconsegna il fornitore; sul sito non c'è
   nessuno che riconsegni). Il recupero (`sweepWeb`) riparte dal database: nessun lavoro è affidato alla memoria
   del browser o a un task del processo.
5. **Il giorno della pagina è un contesto verificato.** Da «Domani» il pannello passa il giorno; il server lo accetta
   solo se è il domani di Europe/Rome in quel momento, altrimenti non acquisisce e chiede di ricaricare. Vale come
   default per ciò che si pianifica, mai per i fatti di oggi; una data scritta prevale.
6. **La scheda «Domani» ha una sola voce conversazionale.** Il modulo è tolto; motore di simulazione e pagina
   restano.

## Alternative scartate

- **Campo libero sopra `site-agent.ts`** (una quinta domanda «scrivi tu»): avrebbe richiesto un secondo interprete
  o avrebbe dato solo letture. Escluso dall'incarico.
- **Collegamento a Telegram dal pannello**: obbliga a un secondo strumento e a un collegamento che molti non hanno.
- **Tabella `agent_messages` propria**: due storie da tenere allineate con eventi e proposte, e un secondo punto
  dove perdere un messaggio.
- **Streaming della risposta**: il motore risponde a messaggi interi con pulsanti; lo stato «sto leggendo» più la
  rilettura periodica bastano e sopravvivono a un ricaricamento.

## Conseguenze

- Migration **101** (additiva): canale `web` e vincolo d'identità su `whatsapp_links`, bucket privato `agent-media`.
  Va applicata **prima** del codice; il codice di prima funziona con la 101 applicata.
- Servono al sito le stesse variabili del canale già in produzione per Telegram (`SUPABASE_JWT_SECRET`, service
  role); senza `SUPABASE_JWT_SECRET` il pannello dichiara che l'agente non è disponibile.
- Il testo scritto nel sito resta sull'evento (`acquired.text`): è la conversazione stessa. Stessa conservazione
  degli altri eventi del canale.
- Parità **misurata**, non dichiarata: `docs/agent-parity-matrix.md` è generata dal registro e dalle prove; i
  collaudi d'integrazione del canale girano anche dall'adattatore del sito (`CHANNEL_UNDER_TEST=web`) e l'esecuzione
  termina con un verdetto (`scripts/e2e/web-parity-check.mjs`): ogni caso che dal sito non passa sta in
  `web-parity.manifest.json` come non applicabile al trasporto o coperto da una prova equivalente eseguita; un
  fallimento non spiegato o un difetto aperto fanno fallire il controllo. Esito in `docs/agent-web-runner.md`.
- Errori (11 dicembre 2026): un errore non crea un'operazione nuova. Ciò che non è stato acquisito resta nel
  dispositivo e riparte con la stessa chiave; un evento concluso senza risultato riparte **lui** («Riprova»); dopo un
  doppio tocco il pannello mostra l'esito definitivo della stessa proposta; con esito incerto si verifica, non si
  ripete. Dettaglio, ciclo dei file e limiti in `docs/agent-web-operations.md`.
- La 101 è stata provata anche come aggiornamento di un database alla 100 con dati, con il codice di prima nell'
  intervallo DB → app e dopo un rollback del solo codice (runbook §42.1).
- Persone diverse nello stesso browser (11 dicembre 2026): l'identità resta solo quella della sessione, ma il
  pannello manda con ogni richiesta la chiave opaca (persona e pasticceria) della conversazione che stava mostrando.
  Se la sessione è di un altro il server risponde `identity_changed` senza acquisire, riprendere o verificare nulla, e
  il pannello dimentica ciò che teneva in memoria della persona di prima. La chiave non autorizza niente: senza di
  essa valgono comunque i controlli su persona e pasticceria di eventi, proposte e file.
- Vocale: parte solo con «Ferma e invia»; ogni altro arresto lo scarta e spegne il microfono. Nessuna conferma in
  più rispetto al motore.
- Apertura del pannello: il codice della chat si importa al tocco (`import()`, non `next/dynamic`: il confine
  Suspense costava 300 ms a ogni apertura) e la lettura della conversazione parte insieme. Misure e compromessi in
  `docs/agent-web-operations.md` §8.1.
- Limiti noti: in `modules/whatsapp/AGENTS.md` › «Limiti noti».
