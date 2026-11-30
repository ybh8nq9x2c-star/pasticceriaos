# ADR 013 — Pilota Telegram per l'agente di trascrizione (M1T)

**Stato:** strategia accettata dall'utente il 30/11/2026, pilota implementato. Collaudo reale in attesa.
**Collegati:** ADR 009 — WhatsApp capture, ADR 012 — WhatsApp al centro, prompt di lavoro M1 WhatsApp. [Runbook e rubrica](../../UX_REMEDIATION_REPORT.md#m1t--pilota-telegram)

## Contesto

M1 (prenotazioni via testo e vocale) è fermo sul muro dei ToS: serve la conferma scritta di Meta o di un BSP prima di collegare il canale WhatsApp reale. Nel frattempo la domanda operativa che il titolare vuole rispondere è un'altra e non dipende da Meta:

> «l'agente farà bene il lavoro nel trascrivere i comandi?»

Trascrizione, comprensione dei comandi e costruzione della proposta sono **agnostici al canale**: un messaggio vocale diventa testo, il testo diventa un intento strutturato, l'intento diventa una proposta con valori esatti da confermare. Nessuna di queste fasi sa su quale app viaggia il messaggio.

## Decisione

**D1 — Telegram è solo il banco di prova dell'agente (M1T).** Un bot Telegram internamente consentito (allowlist di chat) riceve testo e note vocali, li trascrive, estrae il comando, mostra la proposta con pulsanti. **Nessuna scrittura**: «Confermo» in prova registra solo il payload che M1 scriverà (dry-run). Nessuna tabella, nessuna migration, nessun RPC toccato.

**D2 — WhatsApp resta il canale di produzione per i clienti.** Il pilota non lo sostituisce: a pilota superato e ToS firmati, M1 parte col prompt esistente, riusando contratto di estrazione, prompt dell'agente e rubrica di misura del pilota. La porta laterale (piano B in-app del prompt M1) resta intoccata.

**D3 — Misura, non gate.** Il pilota risponde con una rubrica su dataset reale (testo sintetico + note vocali del personale), non con un criterio di rilascio. La soglia decisionale la dà il titolare leggendo la rubrica.

**D4 — Riuso dei pattern della codebase.** L'agente segue il confine di rete di `modules/recipe-import/ai/provider.ts`: feature gated da env (nessuna chiave → spenta con messaggio, mai un errore a valle), output strutturato validato con Zod, provider auto-selezionato dalle chiavi presenti. Il webhook vive in `app/api/webhooks/` (già escluso dal matcher del middleware, come il POS).

**D5 — Privacy del pilota.** Il servizio elabora l'audio in memoria e lo scarta. La trascrizione viene mostrata nella chat privata del pilota per la misura. Zero media nello storage di BakeryOS. I log escludono segreti, testi e trascrizioni. Alla conferma registrano solo il payload strutturato del dry-run. Il volume è interno al personale.

## Alternative scartate

- **Telegram come canale clienti**: in Italia le prenotazioni delle torte arrivano su WhatsApp; Telegram è minoritario per questo pubblico. Scartata come canale primario, resta valida come banco di prova.
- **WhatsApp sandbox di Meta**: richiede comunque la decisione sui ToS e la configurazione Meta; non test oggi.
- **Aspettare i ToS**: lascia M1 fermo senza misurare nulla.
- **Pilota con scritture reali su Telegram**: aggiungerebbe RPC/org/service-role per testare ciò che non è in questione (la scrittura è già protetta da RPC + chiave di richiesta 067); allunga il giro senza rispondere alla domanda.

## Conseguenze

- M1T è un piccolo workstream separato: bot + adattatore ASR + estrattore + proposta + rubrica, un commit, nessuna migration.
- Il titolare misura da solo: manda le note vocali, segna gli esiti nella tabella del report.
- Se la rubrica convince, M1 (WhatsApp) parte con un dataset di fixture già pronto e un prompt dell'agente già calibrato; la firma dei ToS resta l'unico blocco residuo.
- Se la rubrica convince ma i ToS non arrivano, il piano B in-app del prompt M1 resta disponibile, con lo stesso motore.
