# ADR 018 — Risposta superata applicata sopra la navigazione successiva: fermo Produzione → Magazzino (router di Next 15.5)

**Data:** 2026-12-06 · **Stato:** **opzione A adottata nel rilascio del 2026-12-06**, entro il mandato di rilascio del
titolare («eventuale correzione del blocco mobile», subordinata ai collaudi: vedi «Misure»). Opzione B (Next 16) da
proporre a parte · **Area:** piattaforma (router dell'App Router di Next) · **Origine:** fermo F0 della spec
`60-faseF-mobile` ([`NAVIGAZIONE_RAPIDA.md`](../../NAVIGAZIONE_RAPIDA.md) §5), causa trovata dalla sessione «F0 causa
radice» del 2026-12-06

## Contesto

Sintomo, su build di produzione e soprattutto su telefono: menu → Produzione, poi subito Magazzino dalla barra in
basso. L'URL diventa `/inventory` ma a schermo resta Produzione (titolo «Produzione», schede del Magazzino assenti),
senza errori e **senza fine**: dopo 120 s senza input la pagina è ancora Produzione e non è partita nessuna richiesta
(2/2). Un secondo tocco la sblocca (95/95, ~0,8 s), un ricaricamento anche (5/5). Frequenza nella spec F0 a latenza di
produzione simulata (+150 ms per lettura, iPhone 14 emulato su WebKit): 7/30 su `92047a5` (= produzione fino a questo
rilascio), 8/30 su `nav/rapida`, 17/45 nel primo collaudo della correzione. Il difetto era già in produzione.

### Causa radice (Next 15.5.29, router senza PPR)

1. **Prefetch «auto» senza dati.** Le pagine sono dinamiche e l'unico `loading.tsx` sta in `(main)`, sopra il
   segmento che cambia: il prefetch dei link porta il solo albero.
2. **La navigazione applica l'albero subito e i dati dopo.** Lo scheletro compare e l'URL cambia, ma il segmento nuovo
   non ha dati.
3. **Lazy fetch in render.** `layout-router` trova il segmento senza dati e chiede la pagina. All'arrivo della prima
   riga della risposta invia `ACTION_SERVER_PATCH` con `previousTree`, cioè l'albero del render che l'ha chiesta. In
   15.5.29 è l'unico mittente di questa azione.
4. **Il server patch non controlla di essere ancora valido.** `serverPatchReducer` ignora `previousTree`. All'ultimo
   livello `applyRouterStatePatchToTree` → `applyPatch`, con segmenti diversi, restituisce il patch: **sostituisce**
   `inventory` con `production` mentre l'URL resta `/inventory`.
5. **Decide l'ordine di arrivo.**
   - Produzione poi Magazzino: per ~20 ms l'albero torna a Produzione, poi il patch di Magazzino lo rimette a posto.
   - Magazzino poi Produzione: l'ultimo patch è quello vecchio e non c'è altro in volo. È il **fermo**.
   - Traccia dei reducer: 26 corse riuscite tutte nel primo ordine, 4 fermi tutti nel secondo.

Perché quasi solo su telefono: in Playwright WebKit la prima riga della risposta compressa (gzip) arriva alla pagina
solo a fine flusso, e questo inverte l'ordine. Forzando l'ordine il fermo c'è anche su Chromium: 15/15 nella
riproduzione, e sull'app con la spec desktop di questo ADR. Il difetto è del router; WebKit lo rende frequente.

Non è l'ADR 010: con o senza quella correzione la frequenza resta la stessa (riproduzione 9/30 contro 8/30; app 8/20
contro 6/20). Next 16.4/16.5 non hanno più questo percorso: lì `serverPatchReducer` è un «retry» che si annulla se
`previousTree !== state.tree`, e il layout-router non fa più lazy fetch. Nella riproduzione: 0 fermi.

Il materiale della diagnosi (riproduzione minima, tracce, copie di Next 16) è fuori dal repo, sulla macchina di
sviluppo (`~/.bakeryos-f0repro/`). Il percorso deterministico sull'app è nelle spec di questo ADR.

## Opzioni

**A. Riportare nel reducer di Next 15.5.29 la condizione di Next 16.5 (adottata).** In `serverPatchReducer`, prima di
applicare ogni elemento della risposta: se la risposta non è un redirect e `action.previousTree !== state.tree`, il
patch è superato. I dati vanno **solo in cache** (`applyFlightData` in una cache nuova); albero e URL restano invariati.
- **Perché riempire la cache invece di scartare.** Scartando, il nodo di Produzione resterebbe in cache con la
  richiesta risolta e senza dati, e il ritorno su Produzione resterebbe sospeso per sempre. Con la cache piena il
  ritorno funziona (indietro/avanti nella spec).
- **Un falso positivo non perde nulla.** Se lo stato è cambiato ma il segmento è ancora nell'albero
  (indietro/avanti, `router.refresh()`), il segmento si rende dalla cache appena riempita. Lo provano gli scenari 5 e 6
  della spec.
- **Variante scartata.** Confrontare solo il segmento in cima al patch lasciava scoperto il caso annidato
  (dettaglio del piano ↔ lista: 10/10 fermi forzati nella riproduzione).
- Pro: corregge la causa; ~10 righe; è la stessa condizione con cui il framework più recente scarta un patch
  superato; reversibile.
- Contro: una patch sul framework da mantenere fino all'aggiornamento.

**B. Next 16.4.x/16.5.x.** Toglie alla radice questo difetto e, secondo l'ADR 010, anche quello del ping. È un salto
di versione maggiore (segment cache, `proxy` al posto di `middleware`, Turbopack, tempi dello scheletro diversi): va
proposto a parte, con il suo ciclo di verifica. Non entra in questo rilascio.

**C. `prefetch={false}` sui link di barra e menu.** Copre solo quei link (lista → dettaglio resta esposto) e toglie lo
scheletro immediato. Ripiego, non provato sull'app. **Scartata.**

**D. `compress: false`.** Toglie l'innesco WebKit ma non la corsa (Chromium con ordine forzato: 15/15). Nasconde il
difetto e costa banda. **Scartata.**

**E. `loading.tsx` per segmento.** In 15.x il prefetch resta parziale e la pagina arriva ancora con lazy fetch e server
patch. Non provata. **Scartata.**

## Decisione

**Opzione A**, nel rilascio del 2026-12-06, entro il mandato del titolare («eventuale correzione del blocco mobile»,
completata e verificata). B resta da proporre con l'aggiornamento di piattaforma.

### Implementazione

- **Patch.** `scripts/patches/next-stale-server-patch.mjs`, sul modello dell'ADR 010.
  - Inserisce la guardia in `server-patch-reducer.js` di Next, versioni **esm e cjs** (2 file), subito dopo la
    lettura di `segmentPath` e `tree` di ogni elemento della risposta.
  - Marcatore: `/* bakeryos ADR-018: server patch superato, solo cache */`.
- **Applicazione.** In `postinstall`, dopo la patch dell'ADR 010, quindi a ogni `npm ci`, compreso il build su
  Railway. Lo script è idempotente.
- **Guardie.** Versione di Next esatta (`15.5.29`). In ogni file il punto d'innesto deve comparire una sola volta,
  oppure il marcatore. Il numero di file deve essere quello atteso. In ogni altro caso lo script esce con errore.
- **Presìdi.**
  - `prebuild` esegue `--check` di entrambe le patch: `npm run build` fallisce se una delle due manca.
  - `lib/__tests__/next-stale-server-patch.test.ts` copre la trasformazione: esm, cjs, idempotenza, ripristino e
    rifiuto dei casi ambigui. Controlla anche che `node_modules` sia corretto.
  - Lo stesso test prova il comportamento sul **reducer vero** di Next, caricato in Node:
    - con il codice originale un patch superato porta l'albero su Produzione con l'URL `/inventory`;
    - con la correzione l'albero resta invariato e la cache è nuova;
    - un patch non superato si applica;
    - un redirect superato porta comunque al login.
  - Le spec e2e `60-f0-risposta-superata` (iPhone 14, WebKit) e `997-f0-risposta-superata` (Chromium desktop)
    trattengono con `page.route` la risposta di una navigazione. Controllano URL e pagina **senza un secondo tocco**.
    Scenari (stesso ordine della spec):
    1. corsa Produzione → Magazzino, poi indietro e avanti (al ritorno Produzione esce dalla cache riempita, senza
       una nuova richiesta);
    2. tre navigazioni con risposte fuori ordine;
    3. indietro su Oggi mentre Produzione è in arrivo;
    4. annidato: dal dettaglio del piano a Magazzino e indietro mentre Magazzino è in arrivo;
    5. indietro e avanti a risposta trattenuta (controllo);
    6. `router.refresh()` a risposta trattenuta (controllo);
    7. redirect al login a sessione scaduta (controllo);
    8. Server Action durante la corsa. La risposta di Magazzino resta trattenuta 10 s, già preparata dal server.
       Intanto si va sul dettaglio di un ingrediente e si registra una rettifica per conteggio, che rinnova
       `/inventory`. All'arrivo della risposta l'esito deve restare a schermo.

    Negli scenari 1–4 e 8 la spec verifica prima che la corsa ci sia davvero: l'URL è cambiato con la risposta
    ancora trattenuta, e nello scenario 8 anche l'esito dell'azione è arrivato prima della risposta.
- **Cache webpack.** `next.config.mjs` aggiunge a `config.cache.version` anche l'impronta dei due reducer. È la
  stessa precauzione dell'ADR 010: Next dichiara `node_modules` come percorso gestito, che webpack valuta per versione
  del pacchetto e non per contenuto.
  - Collaudo di rilascio su copia pulita: con l'impronta, la cache calda segue il reducer in entrambe le direzioni.
  - Il controllo negativo senza impronta non ha mostrato il difetto: webpack ha ricompilato il reducer anche così.
  - L'impronta è dunque una garanzia in più, non una difesa dimostrata necessaria. Dettagli in Misure.
- **Riproduzione.** `--revert <copia>` ripristina il reducer originale solo su una copia e rifiuta il repo. Lo usa
  `scripts/e2e/b1-repro/prebuild.sh` con `F0_REPRO=unfixed`.
- **Residuo dichiarato.** Un redirect superato (risposta con `canonicalUrl`) segue ancora il percorso originale. In
  pratica è il middleware che manda al login a sessione scaduta, dove l'utente arriverebbe comunque.
- **Residuo osservato: dati di prima di una Server Action nel ritorno con «indietro».** Dopo una Server Action che
  rinnova i dati, Next riparte da una cache del router vuota (`server-action-reducer`). Se in quel momento la
  risposta di una pagina lasciata è ancora in arrivo, al suo arrivo entra in quella cache con i dati di prima
  dell'azione.
  - Effetto: tornando su quella pagina con «indietro» si vede la versione di prima, finché la pagina non viene
    richiesta di nuovo (ricarica o nuova navigazione).
  - Osservato nello scenario 8: «Contati oggi · 2 rettifiche» con «indietro», 3 dopo il ricaricamento.
  - Il caso richiede la stessa corsa del fermo. L'esito dell'azione resta corretto sulla pagina aperta.
  - Senza la correzione, la stessa risposta sostituisce la pagina aperta e l'esito sparisce (scenario 8 rosso).
- **Residuo osservato: cambio di utente sullo stesso dispositivo.** Uscita e accesso sono Server Action con
  `redirect()` sotto un solo layout radice, quindi navigazioni senza ricaricamento: la pagina e le sue richieste
  in volo sopravvivono al cambio di utente. Il server resta autorevole (Auth, RLS): la risposta è stata resa
  legittimamente per A. Quello che resta esposto è la copia nel browser.
  - Prova (spec temporanea, non nel repo; stack `bakeryos-rel`, Chromium desktop, stesse build degli scenari).
    A («Pasticceria E2E Locale») è su Oggi e tocca Magazzino. La risposta, resa subito dal server per A, resta
    trattenuta 40 s. Intanto A esce dal menu ed entra B dal modulo di login, poi arriva la risposta.
  - Senza la correzione (il codice live fino a questo rilascio): B entra in un'altra pasticceria («Pasticceria
    Home E2E»). All'arrivo il Magazzino di A finisce sulla pagina aperta di B (URL `/`, «Contati oggi · 4
    rettifiche» di A; quello di B ne conta 0) e ricompare con «indietro».
  - Con la correzione: la pagina di B resta la sua. Il Magazzino di A si rivede con «indietro» (secondo passo,
    su `/inventory`) finché la pagina non viene richiesta di nuovo.
  - B fornitore (altro spazio di lavoro): nessuna traccia di A con nessuno dei due reducer. Il reducer
    originale scarta la risposta perché l'albero non combacia; la correzione la mette in un punto della cache che
    nessuna pagina del fornitore usa.
  - La correzione riduce quindi un'esposizione che c'era già, ma non la toglie. Il caso richiede una risposta in
    volo per tutta la durata di uscita, digitazione delle credenziali e accesso.
  - Rimedio, fuori da questo rilascio: uscita con ricaricamento completo della pagina, che scarta pagina, cache
    del router e richieste in volo.
- **Rimozione.** Quando Next viene aggiornato, la guardia di versione fa fallire l'install. Con Next 16 si tolgono lo
  script, i suoi agganci e il test, perché quel codice non esiste più. Con un'altra 15.x si rivedono i pattern.

## Misure

### Diagnosi e primo collaudo (2026-12-06, prima del rilascio)

| | Next 15.5.29 | con la correzione |
|---|---:|---:|
| riproduzione minima, WebKit, ordine naturale | 8/30 | 0/30 |
| riproduzione minima, ordine forzato, WebKit · Chromium | 15/15 · 15/15 | 0/15 · 0/15 |
| riproduzione minima, annidato forzato, WebKit · Chromium | 10/10 · 10/10 | 0/10 · 0/10 |
| app (`nav/rapida`), spec F0 a +150 ms, iPhone 14 WebKit | 17/45 | 0/30 |

### Rilascio

Codice integrato sul ramo di rilascio, build di produzione, stack dedicato `bakeryos-rel` con dati sintetici. La build
«rossa» è la stessa copia con il reducer originale (`F0_REPRO=unfixed`). Comandi ed esiti completi nel runbook
`supabase/migrations_v2/PRODUCTION_ROLLOUT.md` §36.

| spec `60-`/`997-f0-risposta-superata` | reducer originale | con la correzione |
|---|---|---|
| 5 scenari di risposta superata (1–4 e 8, Server Action), iPhone 14 WebKit | **5/5 fermi**: URL nuovo, pagina vecchia | 5/5 coerenti |
| 5 scenari di risposta superata (1–4 e 8), desktop Chromium | **5/5 fermi** | 5/5 coerenti |
| 3 scenari di controllo (indietro/avanti e `router.refresh()` a risposta trattenuta, redirect al login) | passano | passano |
| spec F0 (`60-faseF-mobile`) a +150 ms, iPhone 14 WebKit, ordine naturale (nessuna risposta trattenuta) | **7/30 fermi**; ripetuta dopo la build corretta: **5/15** | 0/30 |

Firme dei fermi con il reducer originale:
- Magazzino → «Produzione» con URL `/inventory`;
- indietro su Oggi → «Produzione» con URL `/dashboard`;
- indietro sul dettaglio del piano → Magazzino con l'URL del piano;
- dopo la Server Action → «Magazzino» con l'URL dell'ingrediente, esito dell'azione sparito.

Build come Railway: `git archive` del commit, `npm ci`, `npm run build`, poi la stessa copia ricompilata. Si conta il
numero di chunk del client che contengono la guardia (`.previousTree!==`).

| build | cache | reducer | `next.config.mjs` | chunk con la guardia |
|---|---|---|---|---:|
| 1 | vuota | corretto (`postinstall`) | con impronta | 1 |
| 2 | calda (1) | originale (`--revert`) | con impronta | 0 |
| 3 | calda (2) | corretto | con impronta | 1 |
| 4 | calda (3) | corretto | senza impronta | 1 |
| 5 | calda (4), compilazione parziale (7,3 s contro ~10,5 s) | originale | senza impronta | 0 |

La build 5 avrebbe mostrato il difetto con 1: webpack ha invece ricompilato il reducer anche senza impronta.
