# Navigazione rapida — Oggi, Produzione, Banco, Magazzino

**Ramo:** `nav/rapida` (da `92047a5`, = produzione al 2026-12-05) · **Stato:** rilasciato il 2026-12-06 insieme alla
correzione del fermo §5 ([ADR 018](docs/adr/018-next-stale-server-patch.md)); collaudi di rilascio ed esito in
`supabase/migrations_v2/PRODUCTION_ROLLOUT.md` §36. Il testo che segue è il rapporto della sessione (2026-12-05 → 06):
dove dice «nulla rilasciato» o «causa non identificata» vale l'aggiornamento in testa al §5.

## Sintesi

- **Navigazione dal menu fra le quattro pagine, a latenza di produzione simulata: utilizzabile p95 da ~1,2 s a
  ~0,85 s** (desktop 1198 → 866 ms, mobile 1166 → 834 ms); schede del magazzino 1079 → 753 ms; chiusura del
  banco 850 → 531 ms p50. A 0 ms nessun peggioramento.
- **Rimisura di rilascio** (2026-12-06, runbook §36.4). Stesso banco, `92047a5` contro il ramo integrato con
  l'ADR 018, ordine ABBA.
  - Menu, p50: 862 → 529 ms su desktop, 817 → 514 ms su mobile emulato. p95: 1062 → 732 e 1029 → 717.
  - Clic rapidi, p50: 1098 → 764 ms su desktop, 1048 → 732 su mobile emulato.
  - I valori assoluti differiscono da quelli sopra (altro stack, altra ora), ma la differenza è simile.
- **Come:** identità speculativa (verifica Auth e letture dell'identità in parallelo, decisione invariata):
  −2 giri app → Supabase per ogni navigazione e −1 per ogni prefetch. Nessuna cache, nessun cambio a permessi,
  dati o SQL; deduplicazione delle letture intatta.
- **Riscontro ≤ 100 ms:** c'era già sui clic del menu con il prefetch arrivato (scheletro a +100 ms; una mia
  lettura precedente del codice che diceva il contrario era sbagliata ed è stata corretta con gli screenshot).
  Mancava sui collegamenti verso sotto-pagine dello stesso layout (chiusura del banco, piano, sezioni e schede
  del magazzino: pagina ferma 0,85–1,2 s) e sui link non ancora prefetchati: ora una barretta sul collegamento
  toccato, 1–2 ms.
- **Resta sopra 1 s** la prima apertura (caricamento completo; Oggi ~1,07–1,14 s p50, sequenza impronta →
  letture lasciata intatta di proposito).
- **Difetto già in produzione, non introdotto né risolto qui:** tocco rapido Produzione → Magazzino su
  telefono che resta sulla pagina vecchia per almeno 10–15 s (base 7/30, finale 8/30 a latenza simulata, WebKit). **Non è
  un blocco del rilascio.** La correzione ADR 010 attuale non copre questo percorso (stessa frequenza con e
  senza); causa esatta non identificata (§5). **Poi trovata e corretta: ADR 018, rilasciata con questo ramo.**
- **Collaudi:** tutti verdi sulla build finale (suite 184/0, 85, 86, 89, canale, ADR 010; §6). Una prova (86 ·
  T9) corretta per una lettura prematura, dichiarata.
- **Regione:** spostamento in EU West preparato fino al GO (§7), beneficio non dichiarato finché non misurato.
- **Non fatto in questa sessione:** misure su telefono reale; nulla spinto, unito o rilasciato.

## 1. Metodo

- **Banco di misura:** `e2e/perf/nav.spec.ts` (+ `nav.config.ts`, `nav-report.mjs`), lanciato con
  `PERF_STACK=nav e2e/perf/run.sh nav base|work <etichetta> <ritardo-server-ms> <rtt-client-ms> desktop|mobile`.
  Stack locale dedicato `bakeryos-nav` (porte 583xx), app di produzione (`next build && next start`) da una
  copia pulita, Supabase dietro il proxy di misura (`e2e/perf/proxy.mjs`, :58399) che aggiunge il ritardo
  a ogni richiesta app → Supabase e registra ogni richiesta con il passo in corso.
- **Tempi, tutti dal gesto** (istante del clic/tasto registrato nella pagina, in fase di cattura, quindi senza
  il tempo della pipeline di Playwright):
  - **riscontro** = primo cambiamento visibile della pagina (MutationObserver che conta solo nodi visibili);
    per i caricamenti completi, il First Contentful Paint;
  - **utilizzabile** = il contenuto principale della destinazione è a schermo e lo scheletro
    (`[role=status][aria-busy=true]`) non c'è più. Definizioni per pagina: Oggi = piano + «da fare oggi»;
    Produzione = h1 e «Nuovo piano»; Banco = `#vendita` + carta di chiusura; Magazzino = ricerca + scorte;
    schede = `aria-current=page` sulla scheda giusta;
  - **secondaria** = sezioni in Suspense (costi della home).
- **Richieste:** dal browser (CDP: documento, RSC, prefetch, statici; byte, compresi i prefetch) e dal server
  (log del proxy: letture Supabase per passo).
- **Percorsi:** A prima apertura (contesto nuovo, cache fredda) · B ciclo dal menu Oggi→Produzione→Banco→
  Magazzino→Oggi · C andata, ritorno, indietro, avanti · D ricerca e sezioni del magazzino · E schede del
  magazzino, apertura di un piano, chiusura del banco · F clic rapidi su tre voci diverse (misurati dal primo
  clic; poi si verifica che la pagina finale sia l'ultima cliccata).
- **Dispositivi:** desktop Chromium 1440×900; mobile = **emulazione** Pixel 7 (viewport, tocco, CPU ×4,
  rete 9/1,5 Mbit/s). Nessuna misura su un telefono reale in questa sessione.
- **Regimi di rete:** 0 ms (pavimento: render + soglie del client) e «produzione simulata»: +150 ms per
  ogni richiesta app → Supabase (oggi sfo ↔ Irlanda ~140–150 ms) e RTT browser ↔ app 200 ms (edge di Zurigo
  ↔ sfo). I millisecondi a latenza simulata sono **illustrativi**: la prova strutturale è il numero di giri
  in sequenza nel log del proxy, che non dipende dalla latenza.
- **Dataset:** seed dello stack locale + una corsa completa della suite e2e sulla base (181 passati, 5
  saltati) + volume sintetico M (`e2e/perf/volume.sql`: 200 ingredienti, 10 fornitori, 300 ordini, 300
  documenti) sulla pasticceria E2E. Stato registrato in ogni serie: piano di oggi `draft`, regime vendite
  `manual`. Nessun reseed fra prima e dopo.

## 2. Dove va il tempo (base `92047a5`)

Log del proxy, navigazione dal menu a +150 ms per richiesta (desktop, 20 ripetizioni per passo; ogni riga è
un giro: le richieste sulla stessa riga partono insieme):

| | Oggi | Produzione | Banco | Magazzino |
|---|---|---|---|---|
| middleware | `auth/user` → `org_members` ∥ `current_account_type` | idem | idem | idem |
| identità nella pagina | `auth/user` → `org_members`+organizzazione | idem | idem | idem |
| dati | impronta (7 letture) → 10 letture | `production_plans` | 5 fonti → righe dei ritiri | 6 letture |
| **giri prima del contenuto** | **6** (+2 per i costi, in Suspense) | **5** | **6** | **5** |

- Il layout `(main)` **non** si riesegue nella navigazione interna (nessuna lettura di scorte basse, non
  letti o canale nel log): Next rende dal primo segmento che cambia.
- Dopo l'arrivo, ogni collegamento visibile viene prefetchato: 2–5 richieste, **ognuna paga il middleware
  (2 giri)**. Il prefetch «auto» porta solo l'albero delle rotte (nessun dato), ma basta: al clic il router
  aggiorna subito URL e menu e mostra lo scheletro di `(main)/loading.tsx` dal client. Verificato con
  screenshot a +100/+400/+800 ms (`e2e/perf/peek-nav.mjs`): scheletro e voce attiva a +100 ms su desktop e
  mobile, contenuto quando arriva il giro col server. **Il riscontro entro 100 ms c'è già nella base**; il
  tempo da ridurre è quello fino al contenuto.
- In produzione l'RTT browser ↔ app (Zurigo ↔ sfo, ~200 ms) si somma a questi giri.

## 3. Interventi

1. **Identità speculativa** (`d2008f0`, `lib/supabase/speculative-identity.ts`). Nel middleware e in
   `requireSession`/`requireOrgId` l'id utente viene letto dal token della sessione (nessuna rete); la
   verifica col server Auth (`getUser(token)`) e le letture che dipendono dall'id (appartenenza, tipo di
   account) partono **insieme sullo stesso client**. Le letture valgono solo se la verifica riesce per lo
   stesso id; altrimenti sono scartate senza effetti. Token assente, malformato o a meno di 120 s dalla
   scadenza → percorso sequenziale di prima. `getSession()` fa lo stesso refresh che `getUser()` faceva;
   `getUser(token)` non prende il lock di auth-js, quindi le letture non restano in coda. Nessuna cache,
   nessun header fidato, un solo lettore dei cookie (nessun doppio refresh). Richiesta di appartenenza
   identica a prima: la deduplicazione di Next resta (letture Supabase per passo uguali fra prima e dopo).
   **Giri prima del contenuto:** Produzione e Magazzino 5 → 3, Banco 6 → 4, Oggi 6 → 4; ogni prefetch 2 → 1.
2. **Riscontro sul collegamento toccato** (`b2a10c1`, `af116db`, `components/ui/LinkPending.tsx`,
   `components/ui/FormPending.tsx`). Una barretta dentro il collegamento finché la navigazione è in corso,
   da `useLinkStatus` (stato che `next/link` tiene già: nessun confine Suspense nuovo). Dove serviva,
   misurato: chiusura del banco, apertura di un piano, sezione Banco/Materie e schede del magazzino
   (pagina vecchia ferma 0,85–1,2 s prima); voci del menu quando il prefetch non è ancora arrivato
   (213 ms subito dopo l'apertura di una pagina); invio della ricerca del magazzino (form GET nativo:
   barretta sul pulsante fino al documento nuovo).
3. **Scartati:** `loading.tsx` per segmento (lo scheletro c'è già dove conta; sposterebbe confini che
   riguardano l'ADR 010); `staleTimes` o prefetch completo (dati vecchi fino a minuti dopo una scrittura);
   cache di sessione o header fidati; parallelizzare impronta → letture di Oggi (protegge dagli
   aggiornamenti persi: invariato).

## 4. Prima e dopo

Produzione simulata (+150 ms per richiesta app → Supabase, RTT browser ↔ app 200 ms). Utilizzabile:
serie principali (20 ripetizioni per B, C, E, F; 10 per A, D). p95 solo con almeno 40 campioni.
Riscontro «prima» per B, C, E-magazzino e F dalla serie ripetuta con la regola corretta (6 ripetizioni):
nella serie principale della base quei valori erano falsati (rimozioni sotto `body`, vedi §1).

**Desktop**

| passo | riscontro p50 prima → dopo | utilizzabile p50 prima → dopo | utilizzabile p95 prima → dopo | n prima/dopo |
|---|---:|---:|---:|---:|
| A · prima apertura (4 pagine) | 1089 → **761** | 1090 → **764** | 1401 → **1072** | 40/40 |
| A · prima apertura di Oggi | 1097 → **761** | 1395 → **1069** | — → **—** | 10/10 |
| B · menu, ciclo delle quattro | 17 → **1** | 996 → **677** | 1198 → **866** | 80/80 |
| C · andata | 19 → **18** | 981 → **680** | 1033 → **699** | 40/40 |
| C · ritorno a una pagina appena vista | 17 → **19** | 849 → **533** | 1199 → **865** | 40/40 |
| C · indietro / avanti | 12 → **12** | 17 → **18** | 21 → **22** | 80/80 |
| D · invio ricerca (documento nuovo) | 891 → **566** | 1187 → **870** | — → **—** | 10/10 |
| D · sezione Banco / Materie | 857 → **1** | 878 → **546** | — → **—** | 20/20 |
| E · schede del magazzino | 17 → **1** | 895 → **565** | 1079 → **753** | 100/100 |
| E · apri un piano | 1174 → **1** | 1175 → **868** | — → **—** | 20/20 |
| E · chiusura del banco | 849 → **1** | 850 → **531** | — → **—** | 20/20 |
| F · clic rapidi (dal primo clic) | 20 → **1** | 1246 → **914** | — → **—** | 20/20 |
| G · menu dopo una rettifica (solo dopo) | — → **1** | — → **762** (max 947) | — | 0/10 |

**Mobile (emulazione Pixel 7, CPU ×4, 9/1,5 Mbit/s)**

| passo | riscontro p50 prima → dopo | utilizzabile p50 prima → dopo | utilizzabile p95 prima → dopo | n prima/dopo |
|---|---:|---:|---:|---:|
| A · prima apertura (4 pagine) | 1110 → **787** | 1111 → **792** | 1472 → **1147** | 40/40 |
| A · prima apertura di Oggi | 1113 → **789** | 1466 → **1142** | — → **—** | 10/10 |
| B · menu, ciclo delle quattro | 21 → **2** | 978 → **663** | 1166 → **834** | 80/80 |
| C · andata | 21 → **21** | 968 → **661** | 983 → **666** | 40/40 |
| C · ritorno a una pagina appena vista | 21 → **22** | 834 → **518** | 1165 → **834** | 40/40 |
| C · indietro / avanti | 10 → **11** | 16 → **16** | 22 → **22** | 80/80 |
| D · invio ricerca (documento nuovo) | 839 → **522** | 1144 → **828** | — → **—** | 10/10 |
| D · sezione Banco / Materie | 828 → **2** | 853 → **535** | — → **—** | 20/20 |
| E · schede del magazzino | 22 → **2** | 944 → **627** | 1089 → **774** | 100/100 |
| E · apri un piano | 1150 → **2** | 1151 → **832** | — → **—** | 20/20 |
| E · chiusura del banco | 824 → **2** | 829 → **512** | — → **—** | 20/20 |
| F · clic rapidi (dal primo clic) | 21 → **2** | 1115 → **798** | — → **—** | 20/20 |
| G · menu dopo una rettifica (solo dopo) | — → **2** | — → **779** (max 949) | — | 0/10 |

Note alla tabella:
- «Riscontro dopo» per B, D, E, F, G dalle serie finali con tutti gli indicatori (10 ripetizioni per
  dispositivo); per A e C dalla serie principale. Nella riga E la base mescola schede che mostrano subito
  lo scheletro (17 ms) e Movimenti → Scorte, che restava ferma ~900 ms; dopo, tutte 1–2 ms.
- D · invio ricerca: il «riscontro» qui è il primo disegno del documento nuovo (form GET nativo). Sulla
  pagina di partenza la barretta del pulsante compare 0–1 ms dopo l'invio (misurato nella pagina, 5 su 5).
- **Banco in regime POS** (desktop, ciclo B, 10 ripetizioni): utilizzabile p50 1 011 → 679 ms,
  p95 1 200 → 866 ms (40 campioni per parte). Nessuna differenza di comandi: la pagina Banco non è cambiata.
- **0 ms** (pavimento): nessun peggioramento in nessun percorso. Le navigazioni dal menu restano a ~330 ms:
  è la soglia fissa di 300 ms di React per i confini Suspense già mostrati, non toccata. A desktop, prima
  apertura 355 → 83 ms p50 (massimi 404 → 392): con lo shell più rapido la soglia scatta meno spesso.
- **Richieste:** letture Supabase per passo identiche fra prima e dopo (deduplicazione intatta); prefetch
  e byte per passo invariati (desktop 3,2 → 3,0 prefetch, 27 KB; mobile 2,2 → 2,3, 23 KB). Ogni prefetch
  costa ora un giro di middleware invece di due.
- **Obiettivi:** riscontro ≤ 100 ms ✔ ovunque (1–2 ms con l'indicatore, 11–22 ms per indietro/avanti e
  per i clic già prefetchati); utilizzabile ≤ 1 s p95 nelle navigazioni comuni ✔ (menu 866 / 834 ms,
  schede 753 / 774 ms, ritorno 865 / 834 ms). **Sopra 1 s resta la prima apertura** (A, p95 1 072 / 1 147
  ms; Oggi p50 1 069 / 1 142 ms): sono caricamenti completi con l'RTT del documento e, per Oggi, la sequenza
  impronta → letture lasciata intatta di proposito. **Nessuna navigazione persa o bloccata: NON raggiunto**
  per un difetto che c'è già in produzione e che questo ramo non cambia (§5).

## 5. Difetto già in produzione: tocco rapido Produzione → Magazzino che resta fermo

> **Aggiornamento del 2026-12-06: causa trovata e corretta, [ADR 018](docs/adr/018-next-stale-server-patch.md).** È un
> difetto del router di Next 15.5.29: la risposta «lazy» della pagina lasciata, se arriva dopo quella della navigazione
> successiva, viene applicata sopra (l'albero torna a Produzione, l'URL resta `/inventory`). Il fermo è permanente
> finché non si tocca di nuovo o si ricarica. WebKit lo rende frequente perché consegna tardi la prima riga della
> risposta compressa; con l'ordine forzato succede anche in Chromium. Non c'entra l'ADR 010. Correzione: la risposta
> superata va solo in cache (`scripts/patches/next-stale-server-patch.mjs`). Prove controllate in
> `e2e/tests/60-f0-risposta-superata.spec.ts` (telefono) e `997-f0-risposta-superata.spec.ts` (desktop). I paragrafi
> sotto sono le osservazioni di questa sessione prima della diagnosi: le frasi «non verificato», «causa non
> identificata» e «resta in produzione» sono superate.

**Cosa succede.** Telefono, menu di servizio → Produzione, poi subito (prima che Produzione abbia finito di
arrivare) Magazzino dalla barra in basso: l'URL diventa `/inventory` ma a schermo resta la pagina Produzione
(titolo «Produzione», schede del Magazzino assenti) dopo 10–15 s di attesa, senza errori. Non verificato:
quanto dura oltre i 15 s e se un altro tocco o un ricaricamento la sbloccano. È il percorso della spec
`60-faseF-mobile` · F0, che a 0 ms è passata in tutte le corse fatte (12/12 ripetute, più una per ogni corsa
della suite) e con la latenza di produzione fallisce a caso.

**Confronto fra le due build** (stesso stack e stesso stato per entrambe: quello lasciato dalla suite poi
scartata in §6 perché interrotta, più la ripetizione del progetto mobile e il volume M; F0 non scrive dati; mobile = emulazione
iPhone 14 su **WebKit**, il progetto `audit-mobile`; +150 ms per ogni lettura app → Supabase, come in
produzione ~145 ms; una sola copia dell'app per volta; 30 ripetizioni ciascuna, nessun nuovo tentativo):

| build | fermi / corse | dove fallisce |
|---|---:|---|
| base `92047a5` (= produzione) | **7 / 30** | tutte alla riga 94: URL `/inventory`, schede del Magazzino mai comparse |
| finale `nav/rapida` | **8 / 30** | idem, 8 su 8 |

Differenza dentro il rumore (test esatto di Fisher, p ≈ 1): **non è un blocco del rilascio** secondo il
criterio dato; è un difetto preesistente, presente oggi in produzione con la stessa probabilità a parità di
tempi. Serie precedenti più piccole, su dati diversi: base 1/6 e 3/12, finale 5/12 (più una serie 5/5 su
uno stato lasciato a metà da una suite interrotta, non confrontabile); il campione da 30 + 30 le sostituisce.

**Rapporto con l'ADR 010** (build strumentata `B1_REPRO=instrument`, solo sulla copia; percorso F0 con
`stall-diag` ×20, console di React e del client Flight):

| build della copia | B1 (`repeat-nav`) | B2 (spec 90 ×5) | F0 fermi |
|---|---:|---:|---:|
| finale + strumentazione, **con** la correzione ADR 010 | 20/20 | 43/43 | **8 / 20** |
| finale + strumentazione, **senza** la correzione (`instrument+unfixed`) | 0/10 | — | **6 / 20** |

- **La correzione attuale non copre questo percorso.** Con la correzione ogni ping che arriva durante il render
  viene registrato (il ramo `exitStatus 3`/`4` corretto e il ramo `else` lo fanno entrambi: verificato nel
  sorgente della copia), eppure il fermo resta con la stessa frequenza; togliendola non peggiora. In 6 fermi
  su 8 non c'è nessun ping durante il render; ping durante il render con `exitStatus 3` compaiono anche in corse
  riuscite. Il meccanismo del «ping perso» dell'ADR 010 non spiega questo fermo; la causa esatta (nel router di
  Next o nel client Flight) **non è identificata**.
- **Cosa si osserva nei fermi** (console delle due build strumentate, 40 corse). In tutte il tocco su
  Magazzino arriva mentre la risposta di Produzione sta ancora arrivando (fine flusso a ~490 ms dal tocco; la
  risposta di `/inventory` a ~200 ms): è una condizione di partenza, non distingue. Ciò che distingue: in
  **14 fermi su 14** nessuna sospensione sul pezzo `4` prima di ~190 ms, poi `resolved 4 listeners false` dopo
  ~400 ms; lo stesso schema compare in 5 delle 26 corse riuscite, mai nelle altre 21. *Interpretazione* (la
  strumentazione non dice a quale risposta appartiene un pezzo): i primi pezzi della risposta di Produzione
  vengono elaborati dopo che la navigazione verso Magazzino ha cominciato a renderizzare. Condizione
  necessaria, non sufficiente.
- **Perché non dipende da questo ramo:** la prova è il confronto 30 + 30 (stessa frequenza). La base non è
  stata strumentata; le barrette di attesa non toccano il router.
- **Da fare a parte** (non in questo incarico): riproduzione minima fuori dall'app (due navigazioni sovrapposte
  con la prima in streaming, WebKit) e confronto con una versione più recente di Next, in una proposta separata
  di aggiornamento; verificare anche durata e sblocco (altro tocco, ricaricamento). Fino ad allora il difetto
  resta in produzione.
- **Rifare le misure:** `e2e/perf/stall.sh base|work <etichetta> 30` (spec 60 F0, +150 ms, classifica i fermi
  alla riga 94) e, con la build strumentata, `node e2e/perf/stall-diag.mjs http://localhost:3402 20 <out.jsonl>`
  con il proxy a 150 ms. Log grezzi di questa sessione in `~/.bakeryos-nav/stall/`.

## 6. Collaudi

Tutti sulla build finale (codice di `6c876c4`), stack `bakeryos-nav`, proxy a 0 ms. Ogni «stack nuovo» =
stack → seed → derive → build e avvio dell'app (i segreti sintetici cambiano a ogni reset).

| collaudo | esito |
|---|---|
| `npm run typecheck` | pulito |
| `npm run test` (vitest) | 1434 / 1434 |
| `npm run lint` | 0 errori (40 avvisi già presenti, nessuno nei file toccati) |
| build di produzione da copia pulita (`local.sh app`: `next build` senza `.env`, senza cache) | riuscita, a ogni giro |
| catena SQL | non applicabile: nessun file sotto `supabase/` cambiato (`git diff 92047a5..HEAD -- supabase` vuoto) |
| suite e2e completa, stack nuovo (97/98/99 col nome del container sostituito per la corsa e poi ripristinato) | **184 passati, 0 falliti**, 4 saltati (A8, E35 e i due di 89: richiedono altra configurazione). Base: 181 passati, 5 saltati, su 186 (la finale ha in più le due prove 996) |
| e2e 85 WhatsApp, stack nuovo | 11 / 11 |
| `local.sh whatsapp` (vitest del canale contro lo stack) | 451 / 451 (20 file) |
| e2e 86 Telegram, stack nuovo | 12 / 12 |
| e2e 89 Telegram in produzione (`TELEGRAM_CHANNEL=production`, segreto di 48 caratteri, senza motore di prova; ricetta §34) | 5 / 5, avvio con `[telegram] recupero dei media acquisiti attivo`; file d'ambiente ripristinato dopo |
| e2e 996 identità speculativa (sessione revocata con token valido → login; un solo refresh) | 2 / 2 nella suite; passa anche sulla base |
| ADR 010, build strumentata con correzione: B1 `repeat-nav` ×20, B2 spec 90 ×5 | 20 / 20, 43 / 43 |
| 60 F0 mobile a +150 ms, 30 + 30 | base 7/30, finale 8/30 fermi (§5) |

- **Una modifica a un collaudo** (`6c876c4`, spec 86 · T9): dopo il ricaricamento la prova leggeva `innerText`
  della riga «Farina 00» quando il segmento era ancora nel `<div hidden>` dello streaming (verificato nella
  traccia: righe dentro `<div hidden id="S:0">` accanto allo scheletro); ora attende che la riga sia mostrata,
  come già faceva la prima lettura. La base passava senza modifica (una corsa); causa probabile, non misurata:
  con lo shell più rapido la finestra capita più spesso (un solo fallimento osservato sulla finale). L'utente non vede il segmento nascosto (vede lo scheletro, poi il contenuto). Dopo la modifica:
  passata nella suite completa e nella 86 da stack nuovo.
- Giri non validi scartati, per trasparenza: una suite con l'app avviata prima del reset (segreti vecchi: 5
  fallimenti 403/«link non valido»); una suite interrotta per 12,6 ore dal Mac in stop (WebKit non partito, 13
  prove non eseguite) e una con dati non freschi e proxy rimasto a 150 ms.
- Specs 97/98/99: il nome del container `supabase_db_bakeryos-e2e` è stato sostituito con quello di questo
  stack solo per la corsa e ripristinato con `git checkout` subito dopo (nessuna modifica rimasta).

## 7. Spostamento della regione (preparato, NON eseguito: serve il GO)

- **Oggi:** app in `sfo` (California), database Supabase `eu-west-1` (Irlanda), edge che serve l'Italia a
  Zurigo. Ogni giro app → Supabase costa ~140–150 ms; l'edge ↔ app ~200 ms anche per una pagina senza letture.
- **Destinazione proposta:** EU West, Amsterdam. L'identificatore esatto della regione si legge nella UI
  (Settings › Scale › Regions) al momento del cambio: il servizio usa la chiave `sfo`, che non è nella tabella
  della documentazione.
- **Il cambio è uno solo:** EU West = 1 replica **e** `sfo` = 0 nella stessa modifica. `railway scale
  eu-west=1` da solo **aggiunge** una replica (due istanze). Il servizio non ha volumi (i due volumi staccati in
  `sfo` non sono montati e non vanno toccati): cambio senza interruzione secondo la documentazione, dominio e
  URL del webhook Telegram invariati, nessun redeploy (stessa immagine).
- **Sequenza al GO:** controlli §34.4 (`in_lavorazione = 0`, `risposta_non_partita = 0`, `getWebhookInfo`
  pending 0) → cambio → replica attiva in EU e `sfo` drenato → `/login` 200, pagine protette 307, webhook con
  segreto errato 403, log di avvio del recupero media Telegram, §34.4 di nuovo → tempi delle quattro pagine e di
  `/api/home/pulse` per 24 ore.
- **Telegram durante il ricambio:** un evento in lavorazione sull'istanza drenata è coperto da acquisizione +
  recupero dei media e dalla riconsegna del testo dopo 2 minuti; la presa in carico è atomica nel DB.
- **Ritorno indietro:** stessa impostazione, `sfo` = 1 e EU West = 0. Per il codice: redeploy di `0fc44153`
  (rollback §35.3).
- **Beneficio atteso: non misurato.** I giri in sequenza sono la prova strutturale (§2–§4); i millisecondi
  veri si vedranno solo con un'istanza in EU. Nessun beneficio è dichiarato da latenza simulata. Costo:
  una replica spostata, non aggiunta (piano del workspace da confermare in Billing).

## 8. Limiti

- Nessuna misura su un telefono reale: tempi mobili su emulazione **Pixel 7 / Chromium**; il fermo di §5 è
  riprodotto su emulazione **iPhone 14 / WebKit**. Né l'uno né l'altro sono stati osservati sul dispositivo o in
  produzione in questa sessione.
- Latenze di produzione simulate dal proxy (+150 ms a lettura, RTT 200 ms): millisecondi illustrativi, giri in
  sequenza strutturali.
- G (menu dopo una rettifica) misurato solo sulla build finale.
- Una modifica a una spec di collaudo (86 · T9), dichiarata in §6.
