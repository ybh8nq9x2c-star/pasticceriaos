# Rapporto — il turno del forno e del laboratorio

**Esito.** I cinque interventi sono fatti e verificati sullo stack locale isolato, in commit locali su
`proto/cosa-produrre-domani` partiti da `origin/main` = `7e26e27`; nessun push, deploy, migrazione in produzione o
messaggio reale. La prova del turno intero è giusta: il banco vede 72 brioche prenotate entro le 9, il titolare
simula la dose in più e controlla ingredienti e forno, il laboratorio registra 70 pezzi, il banco riapre gli stessi
ritiri e legge «Ne mancano 2» — 15 tocchi, 6 campi digitati, 0 riscritti, 0 conti a mente, 0 domande su quale
versione del piano valga, 0 chiamate AI. Sugli stessi dati sintetici: prima 7 compiti su 11 sbagliati o non
completati; dopo 21 compiti, 19 giusti e 2 che lasciano una decisione alla persona, nessun errore e nessun percorso
interrotto.

**Per il rilascio** servono, in quest'ordine, le migrazioni 098 e 099 e poi il codice
(`supabase/migrations_v2/PRODUCTION_ROLLOUT.md` §37 e §38, ciascuna con il suo `_down`).

## Cosa cambia nel lavoro
- **1 · «Gli ingredienti bastano» affidabile.** Pezzi sommati prima di arrotondare alle dosi (10 + 10 brioche =
  1 dose); una ricetta senza ingredienti è detta, con il collegamento per completarla; i piani di oggi tolgono dal
  saldo già nella prima riga; dosi, pezzi e porzioni in una frase («3 dosi → 3 crostate (24 porzioni)»). Stesso
  calcolo in chat, app e piano salvato.
- **2 · «Ho coperto tutti i ritiri di domani mattina?»** Una sola ripartizione derivata
  (`modules/production/pickup-coverage.ts`) letta da chat, app e simulazione: fasce in ordine di orario, stati
  distinti in una riga, «Simula 1 dose in più» con i ritiri coperti nella ricevuta (non «una»: i pulsanti di
  WhatsApp si tagliano a 20 caratteri). Le prenotazioni non si toccano.
- **3 · L'agente nelle pagine, la bozza fra app e Telegram.** «Chiedi all'agente» su Oggi, piano, Banco e
  ricevimento (stesso motore della chat, sola lettura). La simulazione dell'app continua in chat con «riprendi» e
  torna nell'app con «Apri nell'app», anche dopo il login; revisione condivisa, proprietario e ruolo riletti a ogni
  passo (migrazione 098).
- **4 · Meno lavoro durante il turno.** «Usa 2 crostate» in un tocco (A); «Salva in bozza» con ciò che resta da
  coprire accanto al pulsante (B); la foto di un DDT in Telegram apre nell'app la stessa pratica sulla prima
  differenza, «Le altre 12 righe arrivate come sul DDT», nessun movimento prima della conferma (C); «Ne sono uscite
  54 invece di 60» si registra dal piano di oggi con un tocco (D).
- **5 · «Riesco a consegnare per le 7:30?»** Calcolo a ritroso dal ritiro, in Europe/Rome, su dati espliciti
  (migrazione 099: infornate che il forno cuoce insieme, pezzi per infornata, preparazione, riposo o lievitazione,
  cottura, occupazioni già pianificate): orario limite di avvio, infornate e giri di forno, sovrapposizioni, «no» con
  la prima alternativa calcolabile, «il giorno prima del ritiro» quando serve. Ingredienti e orario su righe
  distinte. Un tempo mancante si chiede: vale solo per la simulazione e si salva per i lavori futuri solo con «Salva
  per il futuro» e conferma. La simulazione non prenota il forno e non promette la consegna.
- **Lessico unico.** «Dose» è la dose di ricetta in app e chat (Produzione fatta «Dosi fatte», conferma del piano,
  costi, modello settimanale, aiuto, riepiloghi della chat); «infornata» è solo il carico del forno del punto 5. Chi
  scrive «infornate» viene ancora capito. Una prova (`lib/__tests__/lexicon-dose.test.ts`) impedisce che la parola
  torni nei testi fuori dal forno.

## Misure prima e dopo (stessi dati sintetici)
Tempi di macchina: corse automatiche sullo stack locale (Playwright con il telefono 390×664, bot Telegram finto).
**Nessuna osservazione sul campo**: i tempi delle persone vanno raccolti a parte. «AI» conta le chiamate al
modello: in P4c l'unica è la lettura della foto, che l'app poi riusa. I compiti senza «prima» non erano possibili
nell'app di partenza o sono casi aggiunti (rifiuti, decisioni).

| Compito | Esito | Tempo al record verificato (ms) | Tocchi | Campi digitati | Riscritti | Chiarimenti | Cambi di canale | Conti a mente | Errori di quantità | AI |
|---|---|---|---|---|---|---|---|---|---|---|
| P1a-ricetta-incompleta | errore → giusto | 203 → 740 | 0 → 2 | 5 | 0 | 0 | 0 | 0 | 1 → 0 | 0 |
| P1b-dieci-piu-dieci | errore → giusto | 52 → 183 | 0 → 1 | 5 | 0 | 0 | 0 | 0 | 1 → 0 | 0 |
| P1c-unita | non completato → giusto | 974 → 1.132 | 0 → 3 | 0 → 5 | 0 | 0 | 0 | 0 | 0 | 0 |
| P1d-altri-piani | errore → giusto | 47 → 46 | 0 | 5 | 0 | 0 | 0 | 0 | 1 → 0 | 0 |
| P2a-ritiri-chat | giusto → giusto | 270 → 268 | 2 → 3 | 6 → 2 | 3 → 0 | 2 → 0 | 0 | 2 → 0 | 0 | 0 |
| P2b-ritiri-app | giusto → giusto | 1.114 → 1.601 | 9 → 6 | 0 | 0 | 0 | 0 | 2 → 0 | 0 | 0 |
| P2c-ritiri-accettazione | giusto | 297 | 2 | 2 | 0 | 0 | 0 | 0 | 0 | 0 |
| P3-app-telegram | giusto → giusto | 571 → 1.369 | 2 → 3 | 10 → 6 | 5 → 0 | 0 | 1 | 0 | 0 | 0 |
| P3b-link-dopo-login | giusto | 1.267 | 2 | 7 | 0 | 0 | 0 | 0 | 0 | 0 |
| P3c-agente-pagine | giusto | 2.745 | 4 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| P4a-usa-2-crostate | giusto → giusto | 223 → 249 | 3 → 2 | 5 | 0 | 0 | 0 | 0 | 0 | 0 |
| P4b-salva-in-bozza | giusto | 254 | 2 | 5 | 0 | 0 | 0 | 0 | 0 | 0 |
| P4c-ddt-differenze | non completato → giusto | 1.902 → 4.284 | 4 → 10 | 1 → 3 | 0 | 1 → 0 | 0 → 1 | 0 | 0 | 1 |
| P4c-ddt-oltre-ordine | decisione umana | 2.168 | 8 | 3 | 0 | 0 | 1 | 0 | 0 | 1 |
| P4d-sfornata | non completato → giusto | 135 → 206 | 0 → 1 | 2 | 0 | 0 | 0 | 0 | 0 | 0 |
| P4d-sfornata-ritiri | giusto | 182 | 1 | 2 | 0 | 0 | 0 | 0 | 0 | 0 |
| P5-forno | non completato → giusto | 33 → 160 | 0 | 3 | 0 | 0 | 0 | 1 → 0 | 0 | 0 |
| P5-forno-dato-mancante | giusto | 252 | 2 | 4 | 0 | 1 | 0 | 0 | 0 | 0 |
| P5-forno-giorno-prima | giusto | 110 | 0 | 4 | 0 | 0 | 0 | 0 | 0 | 0 |
| P5-forno-orario-superato | decisione umana | 134 | 0 | 3 | 0 | 0 | 0 | 0 | 0 | 0 |
| TURNO-intero | giusto | 1.382 | 15 | 6 | 0 | 0 | 0 | 0 | 0 | 0 |

Note alla tabella: una cella «a → b» è prima → dopo, un solo numero vale per entrambi o solo per il «dopo». Per
«errore» e «non completato» il tempo arriva all'ultima risposta, non a un record verificato: per questo alcuni
«prima» sembrano più rapidi. I tocchi in più di P1 e P4c sono i passi che prima mancavano (aprire la ricetta da
completare, salvare, rivedere e confermare il ricevimento). I cambi di canale contati sono quelli del percorso
voluto (P3 dall'app a Telegram, P4c da Telegram all'app); nessuno è imposto da un vicolo cieco. P5-forno-giorno-prima
mostra le due coperture distinte: «Orario: sì» mentre gli ingredienti non bastano (il piano del giorno prima
impegna 900 g di burro). TURNO-intero non ha un «prima»: con `7e26e27` il turno si fermava già ai ritiri (elenco e
conti a mente, P2a), alla sfornata («Di quale prodotto?», P4d) e al forno («Non ho capito cosa fare», P5).

## Casi che falliscono o lasciano la decisione alla persona
- **P4c-ddt-oltre-ordine** — 2,5 kg di mandorle sul DDT con 2 kg ordinati: il carico è rifiutato alla conferma
  (P0046), 1 ricevimento, 0 movimenti; la persona decide se correggere o ricevere senza ordine. Il riquadro sopra il
  pulsante dice ancora «tutto come atteso» (preesistente: non conosce il residuo).
- **P5-forno-orario-superato** — «no», l'avvio mancato e la prima alternativa iniziando adesso; nessuna promessa e
  nessuna occupazione scritta.
- **P2a** dopo — con 2 dosi in più mancano 100 g di burro: «Salva in bozza» o no lo decide il titolare.
- **P5-forno-dato-mancante** — un chiarimento voluto (il riposo), salvato solo alla conferma.
- Rifiuti per ruolo (prove 23–28): il viewer non vede pulsanti di scrittura; con il ruolo cambiato «riprendi» è
  rifiutato e il salvataggio segna «failed», la pagina offre una copia.
- Errore nascosto del «prima»: P2a era classificato «giusto» (Brioche 4) ma il ritiro delle 11:00 restava scoperto
  di 2; il json non è stato ritoccato.

## Prove (solo stack locale)
- Unitaria 142 file / 1991 test (con la prova del lessico); typecheck pulito; lint 0 errori (41 avvisi, tutti
  preesistenti); `next build` riuscita.
- Catena SQL da zero: 50 suite verdi, fra cui `oven_schedule.test.sql` e `app_drafts_without_link.test.sql`; le
  migrazioni 098 e 099 provate anche con il loro `_down` e di nuovo su.
- Canale (motore reale, servizi e RLS veri, Telegram finto): 28 file / 559 test; le prove 23–28 coprono i cinque
  punti e il turno intero con ruoli veri (banco = viewer, titolare, laboratorio = baker). 0 chiamate AI nei percorsi
  di testo.
- e2e completa (`local.sh all`: stack azzerato, app costruita dal worktree), tre corse: 203 superati e 14 saltati,
  204 e 13, poi 203 e 14 dopo l'allineamento del lessico; 0 falliti in tutte. I superati comprendono 13 test delle
  copie temporanee di 97–99, che sullo stack parallelo si saltano da soli (9 saltati) e sono state eseguite, verdi,
  poi tolte: chi rilancia `local.sh all` su uno stack parallelo ottiene 190–191 superati. Saltati come prima A8,
  E35, TP1 e TP2. H4e (chiusura del banco) si è saltato nella prima e nella terza corsa ed è passato nella seconda:
  la sua precondizione (banco non vuoto dopo una produzione rapida) conta elementi della pagina senza aspettarli, e
  il ramo non tocca né la chiusura del banco né la produzione rapida né la pagina Produzione. Il 6 dicembre, prima
  del ramo, era passato in 7 corse su 7: da tenere d'occhio. Regressione F0 (ADR 018): 8 prove da telefono e 8 da
  desktop verdi in tutte le corse; H6 di `87-home-mattina` verde.
- Misure: 21 compiti «dopo» superati sull'app ricostruita dopo l'allineamento del lessico (53 s di corsa), 11
  «prima» sull'app di `7e26e27`.

## Consegne
- Commit, uno per intervento: `116bb10` misure «prima» · `064aac2` punto 1 · `38a398b` punto 2 · `a5f1102` punto 3
  (098) · `082a332`, `40588ce` punto 4 A B D · `7287fd3`, `8df3366` punto 4C · `9617a6e`, `68f5788` punto 5 (099)
  · `b55611f` turno intero · l'ultimo con le misure finali e questo rapporto.
- Schermate da telefono degli stati decisivi: `reports/turno/after-*.png` (turno intero: banco prima, sfornata,
  banco dopo; ricetta incompleta; copertura della mattina e dose in più; bozza ripresa in chat e dopo il login;
  agente nelle pagine; DDT: prima differenza, foto, prima della conferma, rifiuto); «prima» in `before-*.png`. Il
  punto 5 vive in chat: il suo stato decisivo è nella trascrizione.
- Conversazioni Telegram riproducibili: `reports/turno/TRASCRIZIONE-telegram.md` (estratta dai json delle misure,
  con le istruzioni per rigenerarli) e `bash scripts/e2e/local.sh whatsapp 23-copertura 24-bozza 25-turno 26-ddt
  27-forno 28-turno-intero` (6 file, 59 test, rieseguito sull'albero finale).
- Misure: `reports/turno/before-telefono.json`, `after-telefono.json`; decisioni e dettaglio: `STATO.md`.

## Da sapere prima del rilascio
- 098 e 099 prima del codice; nessuna delle due è applicata in produzione.
- `7e26e27`, oggi in produzione, ha rotto H6 di `87-home-mattina`: sul telefono la card di domani spinge le attività
  fuori dal primo schermo. È corretto qui.
- I dati del forno si dichiarano solo dalla chat («Salva per il futuro»); le occupazioni non hanno ancora una via
  dall'app.

## Limiti e seguiti
- Forno: una ricetta e un forno alla volta; preparazione e riposo contati una volta per tutte le infornate; personale
  non verificato; nessuna interfaccia per i dati del laboratorio e per le occupazioni.
- Semilavorati: il gestionale possiede ricette di soli ingredienti a magazzino, giacenze e lotti, il banco dei
  prodotti finiti e le dosi sfornate; non ha sottoricette, stati di fase né orari di preparazione, quindi non può
  provare che un semilavorato sia pronto. La preparazione si conta intera e la risposta lo dice.
- La simulazione dice ancora «Conto gli ingredienti: forno, personale e orari non li verifico.»: vero per la
  simulazione, ma ora il forno si può chiedere; da collegare con un rimando.
- 4C: la prima differenza segue l'ordine alfabetico del ricevimento; servono ordine e data; un dubbio di lettura non
  attribuibile a una riga toglie il tocco «come sul DDT»; i percorsi «tutto arrivato» a un tocco caricano ancora il
  residuo dell'ordine anche su una pratica.
- La prova del turno nell'app usa un solo account sintetico (seed); i ruoli veri sono nella prova 28. L'orologio
  dello stack è quello vero: il laboratorio registra la sfornata oggi sul piano di domani, il giorno del turno
  (nel laboratorio vero avverrebbe la mattina stessa).
- Lessico: restano con «infornate» per la dose i messaggi d'errore scritti nelle funzioni SQL (migrazioni 063, 074,
  080, 085, 092 e 093: per esempio «Alcune infornate sono già state registrate a magazzino»). Compaiono solo quando
  una scrittura è rifiutata; cambiarli chiede una migrazione nuova.
- Decisioni reversibili prese per stare nei limiti esistenti: su Banco «Prossimi ritiri» prende il posto del
  collegamento diretto ai ritiri (che resta nel pannello: tetto di 6 gesti della pagina); con un adattamento
  proposto «Modifica quantità» passa al secondo livello per lasciare «Usa 2 crostate» fra i tre pulsanti.
- Forma da ritoccare: per un giorno oltre domani la risposta dice «per le 7:30 del mercoledì 9 dicembre» (meglio
  «di mercoledì 9 dicembre»). Le voci C09 e C10 dell'inventario delle azioni (punto 2) sono entrate nel commit
  del punto 3 (`a5f1102`).
