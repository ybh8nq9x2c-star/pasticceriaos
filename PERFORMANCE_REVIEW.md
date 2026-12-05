# PERFORMANCE_REVIEW — BakeryOS · Prestazioni

**Data:** 2026-12-05 · **Branch:** `perf/fluidita` (worktree `pasticceriaos-web-perf`), da `ce72e58`
(= `origin/main` = il commit in produzione su Railway, deployment `0fc44153`, regione `sfo`).
**Stato:** non pushato, non mergiato, non deployato. Nessuna modifica a produzione (regioni, variabili,
webhook, migration). Produzione consultata solo in lettura e solo come metriche e configurazione aggregate.

---

## 1. In sintesi

| | |
|---|---|
| **Cosa cambia** | meno giri di rete **in sequenza** prima di ogni pagina (B2), elenchi di documenti, ordini e scorte filtrati e paginati nel DB (B4), impronta della home completa e più leggera (B7), pulizia dei ricevimenti fuori dal percorso bloccante (B5) |
| **Con latenza vicina a quella di oggi** (150 ms simulati per richiesta Supabase) | il branch è più veloce in **tutti i 16 passi** misurati: tra −10 % e −49 % sul contenuto utilizzabile o sulla conferma del server (tabella §4); impronta della home −28 % |
| **Con latenza bassa** (30 ms, modello della situazione dopo B1) | più veloce in 10 passi, pari in 1, **più lento in 4 di 134–171 ms**: caricamenti di documento completi (§5, regressione nota e spiegata) |
| **Correttezza** | casi prima rotti ora funzionano: oltre ~200 documenti `/documents` andava in errore (414); home e Analytics con molti ordini mostravano «Fonte non disponibile» (414); documenti, ordini, scorte, Analytics e «atteso» troncavano a 1000 righe senza dirlo |
| **Da fare prima del rilascio** | applicare la migration 096 (§9); decidere lo scheletro di pagina (§5) prima o insieme a B1 |

Nessuna affermazione qui è «molto più veloce» senza la tabella che la sostiene. Tutti i numeri vengono da
uno stack locale con latenza simulata: sono **confronti** tra due build sugli stessi dati, non previsioni dei
tempi di produzione (§3, §11).

## 2. Metodo

- **Versioni confrontate:** *base* = `ce72e58` (produzione) e *work* = HEAD di `perf/fluidita`. Entrambe come
  build di produzione (`next build && next start`, Node 22) in copie pulite separate
  (`~/.bakeryos-perf/{base,work}/app`, nessun `.env*` copiato), sullo **stesso** stack Supabase locale
  dedicato `bakeryos-perf` (API 57321, DB 57322), stesso Chromium headless, stessa macchina.
- **Latenza:** un proxy di misura (`e2e/perf/proxy.mjs`, :57399) sta tra le app e Supabase, aggiunge un
  ritardo fisso per richiesta (0, 30 o 150 ms) e registra ogni richiesta (metodo, famiglia Auth/REST/RPC,
  forma della query, byte, durata) con il marcatore del passo in corso. 150 ms ≈ il regime di oggi
  (Railway `sfo` ↔ Supabase `eu-west-1`); 30 ms ≈ il regime dopo B1 (stima, non misurata).
- **Dati:** solo sintetici. Seed e2e + livello M di `e2e/perf/volume.sql` (201 ingredienti, 302 ordini × 5
  righe, 150 documenti, fornitori `@example.test`). Livello L (2 201 ingredienti, 3 302 ordini, 3 300
  documenti) per i limiti di scala.
- **Build misurate:** *work* a 0, 30 e 150 ms per i percorsi 1, 2, 4, 5 e 6 è la build di `9f7f4ad`; il
  percorso 3 è rimisurato sulla build con `ac3369d` (limite dei fornitori), 5b sulla stessa. I commit
  successivi non toccano il codice misurato (solo banco, documentazione, una variabile inutilizzata).
- **Percorsi** (`e2e/perf/flows.spec.ts`, Playwright, 10 giri per passo salvo dove indicato):
  1. prima apertura e ritorno alla home; 2. home → magazzino → ricerca → scheda; 3. documenti filtrati e
  dettaglio ordine; 4. Analytics iniziale e cambio periodo (il «dettaglio» chiesto dal mandato **non è
  misurato**); 5. ricevimento: apertura, modifica riga e
  salvataggio, 5b conferma; 6. canale → home già aperta.
- **Cosa si misura per passo:** *visivo* = primo cambiamento a schermo (URL o DOM); *utilizzabile* =
  l'elemento che serve al passo dopo è visibile e abilitato (polling a fotogramma nella pagina, non le
  attese a gradini di Playwright); *conferma server* = il messaggio che compare solo con l'esito della
  Server Action; *altra superficie* = la home aperta mostra una scrittura fatta altrove. Long task del
  browser (> 50 ms) per passo: nessuno rilevato, prima e dopo. Limite: l'osservatore vive nel documento e
  non sopravvive ai caricamenti completi, quindi copre solo i passi nello stesso documento; non ho
  verificato con un task artificiale che scatti. Indizio, non prova, che il client non sia il collo di bottiglia.
- **Statistica:** mediana [min–max] su 10–12 campioni. **Nessun percentile**: i campioni non bastano.
- **Strumenti di supporto:** `probe.mjs` (TTFB e richieste per pagina), `pulse.mjs` (durata di una route),
  `reveal.mjs` (quando il contenuto arriva nel documento e quando diventa visibile), `status.mjs` (stato
  HTTP e URL finale), `docs-check.mjs` (elenco documenti), `summarize.mjs` (richieste per passo).

## 3. Baseline (ce72e58) — cosa costa e perché

### Produzione (sola lettura, metriche aggregate Railway)

`/dashboard` p50 1,8–3,4 s, p95 fino a 7,7 s; `/api/home/pulse` p50 1,4–2,7 s. Volumi reali piccoli
(ordine di grandezza: ~100 ingredienti, ~10 ordini, pochi documenti): la lentezza di oggi **non** viene dal
volume dei dati.

### Modello della latenza (adattato, non misurato)

Il tempo di una pagina in produzione è circa **profondità della catena in sequenza × 180–340 ms per giro**
(Railway in California, Supabase in Irlanda). È un modello adattato alle mediane, coerente con quanto
misurato in locale (a 150 ms il TTFB della base è 1,31–1,53 s ≈ 9–10 giri). L'ipotesi di un costo fisso di
connessione per richiesta non è stata verificata.

### Dove andavano i giri (base, misurato dal proxy)

- **Prima del primo byte di ogni pagina, 9–10 richieste in sequenza:** middleware 3 (`getUser` →
  `org_members` → `current_account_type`), poi nel layout `getUser` → appartenenza → `organizations` →
  tipo di account → contatori, poi canale Telegram → WhatsApp.
- **I prefetch dei link** (~10 per pagina vista) passano tutti dal middleware: con quelli una pagina vista
  generava 11–16 chiamate Auth e altrettante `current_account_type`.
- **`/api/home/pulse`:** 8 giri in sequenza (`getUser` due volte). 29 ms a 0 ms, **1 139 ms** [1 130–1 145]
  a 150 ms (n=15).
- **Salvataggio di una riga del ricevimento:** ~146 richieste per giro (la maggior parte prefetch e
  re-render della pagina dopo la Server Action), ~10 passi in sequenza dentro l'azione.
- **Scala (livello L):** home e Analytics → 414 su `purchase_orders?id=in.(…)` → «Fonte non disponibile»;
  `/documents` in errore (414 sugli `in.(…)` dei documenti, già oltre ~200 documenti); elenco ordini «Tutti
  (1000)» e magazzino «1000 ingredienti» (troncamento silenzioso al `max_rows` di PostgREST).

### Percorsi (base)

Tabelle complete in §4 (colonne *base*). Osservazioni:

- La ricerca del magazzino (form GET nativo) e l'apertura della scheda non danno **nessun riscontro
  visivo** per ~1,5 s a 150 ms: il browser tiene la pagina vecchia finché non arriva tutto il documento.
- Nelle navigazioni interne lo scheletro (`(main)/loading.tsx`) compare a ~570 ms (150 ms) e il contenuto
  arriva ~1 s dopo; a 0 ms resta un divario costante di ~300 ms tra scheletro e contenuto (§5).
- Il ricevimento mostra l'intero catalogo nella select «Aggiungi riga manualmente» (vedi B8, §6).

## 4. Prima e dopo

Tempi in ms, mediana [min–max], n=10. *Utilizzabile* salvo dove indicato.
Fonte: `~/.bakeryos-perf/flows/{base,work}*-d{0,30,150}.json`.

### 150 ms per richiesta (≈ oggi)

| Percorso · passo | base | work | Δ |
|---|---:|---:|---:|
| 1 home · apertura diretta /dashboard | 1358 [1306–1668] | 1221 [1197–1251] | -137 (-10 %) |
| 1 home · menu → Magazzino | 1591 [1556–1647] | 1241 [1216–1274] | -350 (-22 %) |
| 1 home · menu → Oggi (ritorno) | 1363 [1340–1365] | 1198 [1180–1214] | -165 (-12 %) |
| 2 stock · menu → Magazzino | 1572 [1222–1614] | 1241 [1212–1329] | -331 (-21 %) |
| 2 stock · invio ricerca | 1493 [1483–1528] | 1194 [1177–1211] | -299 (-20 %) |
| 2 stock · apri scheda | 1663 [1644–1696] | 1380 [1325–1407] | -283 (-17 %) |
| 3 docs · apri /documents | 1519 [1459–1593] | 1175 [1169–1190] | -344 (-23 %) |
| 3 docs · filtro tipo=fattura | 1537 [1486–1557] | 1218 [1192–1232] | -319 (-21 %) |
| 3 docs · apri /orders | 1869 [1518–1906] | 1186 [1172–1249] | -683 (-37 %) |
| 3 docs · apri dettaglio ordine | 1864 [1799–1890] | 1593 [1552–1617] | -271 (-15 %) |
| 4 analytics · menu → Analisi | 1843 [1384–1867] | 931 [904–947] | -912 (-49 %) |
| 4 analytics · periodo → 7 giorni | 1377 [1358–1393] | 912 [880–928] | -465 (-34 %) |
| 4 analytics · periodo → 30 giorni | 1845 [1827–1860] | 1225 [1207–1229] | -620 (-34 %) |
| 5 receipt · apri ricevimento | 1539 [1528–1556] | 1177 [1158–1211] | -362 (-24 %) |
| 5 receipt · salva riga all’uscita dal campo (conferma server) | 3257 [3220–3283] | 2802 [2799–2840] | -455 (-14 %) |
| 5b confirm · conferma (esito server) | 1842 [1828–1857] | 1531 [1489–1539] | -311 (-17 %) |

### 30 ms per richiesta (≈ dopo B1, stima)

| Percorso · passo | base | work | Δ |
|---|---:|---:|---:|
| 1 home · apertura diretta /dashboard | 656 [336–676] | 546 [526–567] | -110 (-17 %) |
| 1 home · menu → Magazzino | 411 [380–511] | 410 [406–479] | -1 (0 %) |
| 1 home · menu → Oggi (ritorno) | 397 [369–477] | 363 [345–379] | -34 (-9 %) |
| 2 stock · menu → Magazzino | 498 [377–513] | 399 [389–402] | -99 (-20 %) |
| 2 stock · invio ricerca | 411 [387–427] | 545 [529–570] | +134 (33 %) |
| 2 stock · apri scheda | 458 [409–465] | 358 [335–363] | -100 (-22 %) |
| 3 docs · apri /documents | 411 [380–448] | 564 [545–577] | +153 (37 %) |
| 3 docs · filtro tipo=fattura | 422 [404–459] | 593 [587–609] | +171 (41 %) |
| 3 docs · apri /orders | 720 [443–776] | 557 [517–561] | -163 (-23 %) |
| 3 docs · apri dettaglio ordine | 504 [481–527] | 432 [408–470] | -72 (-14 %) |
| 4 analytics · menu → Analisi | 487 [403–569] | 368 [358–373] | -119 (-24 %) |
| 4 analytics · periodo → 7 giorni | 407 [357–412] | 293 [258–309] | -114 (-28 %) |
| 4 analytics · periodo → 30 giorni | 512 [447–529] | 361 [331–363] | -151 (-29 %) |
| 5 receipt · apri ricevimento | 398 [371–415] | 547 [519–556] | +149 (37 %) |
| 5 receipt · salva riga all’uscita dal campo (conferma server) | 837 [795–862] | 734 [713–747] | -103 (-12 %) |

5b (conferma) non misurato a 30 ms.

### 0 ms (solo costo locale)

| Percorso · passo | base | work | Δ |
|---|---:|---:|---:|
| 1 home · apertura diretta /dashboard | 118 [101–407] | 393 [99–415] | +275 (233 %) |
| 1 home · menu → Magazzino | 411 [396–416] | 403 [398–413] | -8 (-2 %) |
| 1 home · menu → Oggi (ritorno) | 362 [358–421] | 362 [357–381] | 0 (0 %) |
| 2 stock · menu → Magazzino | 400 [393–425] | 412 [393–430] | +12 (3 %) |
| 2 stock · invio ricerca | 94 [77–102] | 387 [87–407] | +293 (312 %) |
| 2 stock · apri scheda | 104 [94–121] | 91 [76–110] | -13 (-12 %) |
| 3 docs · apri /documents | 102 [88–416] | 379 [370–412] | +277 (272 %) |
| 3 docs · filtro tipo=fattura | 154 [110–452] | 410 [402–414] | +256 (166 %) |
| 3 docs · apri /orders | 168 [154–470] | 436 [141–456] | +268 (160 %) |
| 3 docs · apri dettaglio ordine | 139 [119–155] | 128 [114–155] | -11 (-8 %) |
| 4 analytics · menu → Analisi | 369 [358–379] | 371 [364–388] | +2 (1 %) |
| 4 analytics · periodo → 7 giorni | 111 [90–137] | 120 [104–124] | +9 (8 %) |
| 4 analytics · periodo → 30 giorni | 112 [96–113] | 112 [94–113] | 0 (0 %) |
| 5 receipt · apri ricevimento | 89 [82–113] | 92 [75–376] | +3 (3 %) |
| 5 receipt · salva riga all’uscita dal campo (conferma server) | 111 [96–121] | 103 [86–121] | -8 (-7 %) |
| 5b confirm · conferma (esito server) | 90 [71–100] | 101 [72–122] | +11 (12 %) |

A 0 ms le differenze sono sotto i 15 ms tranne i caricamenti di documento completo (+256…+293 ms): è la soglia di React di §5, che qui pesa da sola.

### Altra superficie: canale → home già aperta (percorso 6)

La home aperta chiede l'impronta della giornata ogni 8 s (`HomeLive`, invariato) e rilegge i componenti
server solo se è cambiata. Il tempo da una scrittura alla home aggiornata è quindi
**attesa del giro di polling (0–8 s, uniforme) + durata dell'impronta + rilettura della pagina**.
Con 10–12 campioni la mediana misura soprattutto il punto del ciclo in cui cade la scrittura: base 0 ms
2,5 s, work 0 ms 4,5 s; base 150 ms 6,9 s, work 150 ms 5,3 s. **Non sono un confronto**: dal log del proxy,
in ogni giro la home si aggiorna alla prima impronta dopo la scrittura (~100 ms dopo la lettura del piano),
senza un minimo fisso.

Le componenti confrontabili:

| | base | work |
|---|---:|---:|
| `/api/home/pulse`, 0 ms (n=15) | 29 [26–55] | 22 [21–43] |
| `/api/home/pulse`, 150 ms (n=15) | 1 139 [1 130–1 145] | 824 [813–828] (−28 %) |
| giri in sequenza dell'impronta | 8 | 5 (middleware 2, route `getUser` → appartenenza → 7 letture in parallelo) |
| rilettura della home dopo un cambiamento, 30–150 ms | come una navigazione alla home (§4) | idem, più veloce |

Home lasciata aperta 40 s senza scritture (work, 0 ms): 5 impronte (12 richieste ciascuna: 2 Auth,
2 `org_members`, 1 `current_account_type`, 7 letture leggere), **nessuna rilettura della pagina**. Il
giro di polling resta 8 s: accorciarlo avvicinerebbe l'aggiornamento ma moltiplica il carico su Auth per
ogni home aperta; non ci sono misure che lo giustifichino (§8).

## 5. Regressione nota: lo scheletro di pagina e la soglia di 300 ms di React

**Cosa:** con latenza bassa (0–30 ms) i caricamenti di **documento completo** sono più lenti nel branch:
a 30 ms ricerca del magazzino +134 ms, `/documents` +154 ms, filtro per tipo +171 ms, apertura del
ricevimento +149 ms. A 150 ms lo stesso effetto c'è ma è coperto dal guadagno (ogni passo resta più veloce).

**Perché (misurato con `reveal.mjs`, 30 ms, tempi dall'inizio della navigazione, mediana di 6):**

| pagina | base: scheletro / contenuto arrivato / visibile | work: scheletro / arrivato / visibile |
|---|---|---|
| `/documents` | 387 / 389 / 405 | 230 / 301 / 546 |
| `/inventory/cerca?q=…` | 382 / 382 / 386 | 224 / 261 / 535 |
| `/receipts/[id]` | 383 / 385 / 398 | 240 / 310 / 553 |
| `/dashboard` | 353 / 355 / 650 | 250 / 313 / 562 |

Nel branch il server produce il contenuto **prima** (261–313 ms contro ~385), ma lo mostra **dopo**. Con B2
il layout non aspetta più la catena di identità ripetuta, quindi lo shell con lo scheletro di
`(main)/loading.tsx` parte subito e viene dipinto; il contenuto arriva dopo il primo frame e il runtime di
streaming di React 19.2 rivela i confini Suspense non prima di **300 ms dalla pittura precedente**
(`$RT+300` nello script inline di `react-dom-server`, costante non configurabile). Nella base shell e
contenuto arrivavano insieme (il layout era lento quanto la pagina), quindi niente attesa, tranne sulla home
(650 ms: la base la subiva già).

**Chi lo vede:** prima apertura e ricarica, link aperti da fuori (Telegram, email), form GET nativi (ricerca
del magazzino, filtri dei documenti) e qualsiasi `page.goto`. Le navigazioni interne (link del menu) non
peggiorano: lì la soglia c'era già nella base.

**Comportamento invariato verificato:** redirect di pagina (ricerca con un solo risultato → scheda) e
`notFound()` danno lo stesso stato HTTP e lo stesso URL finale su base e work (`status.mjs`). Già nella base
le pagine di dettaglio inesistenti rispondono 200 con «404» a schermo (fuori da questo incarico).

**Cosa non ho fatto e perché:** l'unica correzione reale è togliere o spostare lo scheletro di pagina
(per esempio un indicatore di navigazione con `useLinkStatus` al posto di `loading.tsx`), cioè toccare il
confine Suspense di `(main)`, che è parte della diagnosi dell'ADR 010 (navigazioni che non si completano).
Va deciso e verificato a parte (ADR, `scripts/e2e/b1-repro`, suite completa), non in coda a questa sessione. Sulla build del branch, senza toccare lo scheletro, la riproduzione dell'ADR 010 resta verde (B1 20/20, B2 43/43).
**Va deciso prima o insieme a B1**: più la latenza scende, più la soglia di 300 ms pesa. Anche così, nel
regime di oggi i quattro passi restano molto più veloci (per esempio `/documents` 1 519 → 1 177 ms a 150 ms).

## 6. Interventi (B1–B8)

Commit sul branch (dal più vecchio), ognuno con test e messaggio che spiega il perché:

| commit | intervento |
|---|---|
| `d7f843c` | banco di misura (`e2e/perf/*`), solo stack locale dedicato |
| `99355d1` | **B2** identità per richiesta con meno giri in sequenza |
| `766c65c` | home: ordini aperti senza elenco di id nell'URL (correzione del 414) |
| `c2435df` | **B7** impronta della home completa e leggera, rifiuto e guasto distinti |
| `a929427` | **B5** pulizia dei ricevimenti fuori dal percorso bloccante + migration 096 |
| `9f7f4ad`, `ac3369d` | **B4** elenco documenti: filtri, ricerca, pagina e conteggi nel DB; ricerca per fornitore limitata |
| `8027459` | **B4** elenco ordini e magazzino: stato, ricerca, pagina e conteggi nel DB; letture complete a pagine (Analytics, «atteso») |
| `3df20e2`, `d574599` | banco: percorsi 5, 5b, 6 e strumenti di controllo |
| `b8042d1` | pulizia (avviso di lint introdotto dal branch) |

**B1 — Railway in Europa (solo piano, nulla eseguito).**
Oggi: servizio `pasticceriaos`, ambiente `production`, `multiRegionConfig: { sfo: 1 replica }`, nessun
volume, dominio `*.up.railway.app` porta 8080 (configurazione letta in sola lettura). Supabase è in
`eu-west-1` (Irlanda): ogni giro di rete attraversa l'Atlantico e il Nord America (180–340 ms nel modello di §3).
- *Regione di destinazione:* Europe West (`europe-west4-drams3a`, Paesi Bassi; elenco delle regioni nella
  documentazione Railway, «Regions» e «Config as Code › multi-region»). La più vicina a `eu-west-1`
  tra quelle offerte. Il tempo di andata e ritorno reale Amsterdam ↔ Irlanda **non è misurato** (stima
  10–30 ms).
- *Interruzione:* secondo la documentazione Railway, cambiare regione a un servizio **senza volume**
  non interrompe il servizio; questo servizio non ha volumi. Il dominio e quindi l'URL del webhook
  Telegram non cambiano.
- *Costo:* nessuna risorsa nuova (una replica spostata, non aggiunta). Da confermare sul piano del
  workspace prima di agire.
- *Passi (del titolare, non di questa sessione):* 1) Settings › Scale › Regions: `sfo` → Europe West,
  1 replica (oppure `railway scale`); 2) controllare il deployment e i log del primo avvio; 3) prova
  manuale: login, home, un ricevimento, un messaggio Telegram di prova sul canale di prova; 4) confrontare
  `http-response-time` di `/dashboard` e `/api/home/pulse` con la baseline (§3) per 24 h.
- *Rollback:* stessa impostazione, di nuovo `sfo`.
- *Interazione con questo branch:* con latenza bassa la soglia dello scheletro (§5) pesa di più. Ordine
  consigliato: rilasciare il branch, poi B1, poi decidere lo scheletro di pagina con le misure reali.
- *Commit della sorgente:* `44a8f5b`, mostrato nella configurazione del servizio, è un antenato del
  commit in produzione `ce72e58` (§7): nessuna incoerenza che cambi il piano.

**B2 — identità condivisa per richiesta.** Middleware: `org_members` e `current_account_type` in
parallelo dopo `getUser` (prima in sequenza, su ogni richiesta compresi prefetch e impronta).
`requireSession`/`requireOrgId`: `getUser` una sola volta e appartenenza + nome dell'organizzazione in
una lettura (embed sulla FK, RLS invariata); nelle Server Action e nei route handler, dove Next non
deduplica, prima `getUser` veniva ripetuto in sequenza. `requireWorkspace`: sessione e tipo di account in
parallelo, nessun dato mostrato prima di entrambi. Stato del canale: Telegram e WhatsApp insieme.
**Nessuna cache globale, nessun header di fiducia**: tutto resta per richiesta; ogni esito negativo
resta un rifiuto (9 test in `modules/identity/__tests__/session.test.ts`). Effetto: TTFB a 150 ms
1,31–1,53 s → 0,83–0,86 s sulle sei pagine sondate (n=7). Il **numero** di richieste per percorso cambia poco (tabella sotto): cambia la **profondità** della catena.

*Richieste Supabase e byte per giro di percorso, 30 ms (Auth / REST / RPC, media su 10 giri, prefetch dei
link compresi; finestra dal primo passo del percorso al primo del successivo):*

| percorso | base | work |
|---|---|---|
| 1 home | 43 / 83 / 46 · 621 KB | 43 / 88 / 47 · 639 KB |
| 2 magazzino | 52 / 95 / 54 · 513 KB | 50 / 95 / 52 · 520 KB |
| 3 documenti e ordine | 85 / 133 / 93 · 704 KB | 95 / 147 / 103 · 607 KB (+12 % richieste: i conteggi HEAD; −14 % byte) |
| 4 Analytics | 24 / 89 / 31 · 733 KB | 24 / 88 / 32 · 740 KB |
| 5 ricevimento (apri + salva) | 44 / 86 / 48 · 188 KB | 37 / 70 / 42 · 119 KB (−16 % richieste, −37 % byte) |

I byte sono dominati dalle risposte REST (catalogo, ordini con righe); nel percorso 3 di work l'elenco
documenti scarica solo la pagina mostrata.

**B3 — rendering progressivo.** Nessun confine Suspense nuovo. Effetto collaterale di B2: lo scheletro
esistente arriva prima (a 150 ms la ricerca del magazzino dà un riscontro visivo a 872 ms invece di 1 490),
con il costo della soglia di 300 ms descritto in §5. Nessuno stato vuoto falso introdotto: dove una
fonte manca la pagina lo dice (la home a livello L ora mostra gli ordini invece di «Fonte non disponibile»).

**B4 — filtri, paginazione, conteggi nel DB, nessun limite silenzioso.**
- `/documents`: stato, tipo, ricerca (numero, fornitore, tipo, senza accenti per fornitore e tipo) e pagina
  da 50 nel DB, ordinamento stabile, conteggi in HEAD `count=exact`, pagina oltre la fine → ultima pagina.
  Verificato a livello L (3 300 documenti, 312 fornitori): 2 476 attivi in 50 pagine, ricerche «Fornitore 1»
  e «2» con totali identici al controllo SQL (946 e 1 767), percorso `not.in` («fornitore») e `in`
  funzionanti. Se troppi fornitori corrispondono in entrambi i sensi la pagina lo dice
  (`documents-search-broad`) invece di rispondere 414. Differenza voluta: nel numero del documento `_` e
  `%` sono caratteri jolly (la ricerca trova di più, mai di meno); il numero è confrontato senza
  maiuscole ma con gli accenti.
- `listDocuments` (coda attività, canale) e righe/anomalie: lette a pagine fino all'ultima, `in.(…)` a
  blocchi di 100. `listDocumentsOfOrder` filtra nel DB.
- Home e Analytics: ordini aperti senza `in.(…)` nell'URL (prima 414 a livello L).
- `/orders`: stato, ricerca per fornitore (senza accenti, stessa risoluzione in id `in`/`not.in` ≤ 150 dei
  documenti, `lib/supabase/paging.ts`) e pagina da 50 nel DB. Senza filtro di stato prima gli ordini da
  gestire, poi lo storico: la pagina scorre i due gruppi (data, creazione, id decrescenti), una sola fase
  quando la pagina sta nel primo gruppo. Conteggi dei filtri in HEAD `count=exact`; pagina oltre la fine →
  ultima; con una pagina di solo storico niente «Nessun ordine da gestire» falso, lo storico si apre e dice
  «n di N». Ricerca troppo generica in entrambi i sensi → avviso `orders-search-broad`, nessun elenco.
  Limite noto: la selezione delle bozze per l'invio in blocco vale per la pagina mostrata.
- `/inventory`: conteggio delle righe mostrate in HEAD, «da fare» e «da verificare» lette tutte (a pagine),
  le scorte registrate a pagine da 50 nel DB (`?vista=tutti&pagina=N`), stessi stati di
  `stockRowState` espressi come filtri (`lib/inventory-row-filters.ts`, legati da un test). Il fornitore
  accanto ai nomi ripetuti si decide sulle righe mostrate, non su tutto il magazzino.
- `/analytics` e gli altri lettori completi (`listInventoryStockFull`, `listOrders`, `listOpenOrderLines`
  per l'«atteso», `listInventoryLevels`): letti a pagine con ordinamento stabile fino all'ultima. A livello
  L le righe d'ordine aperte sono 8 253: l'«atteso» del magazzino era troncato anche lui.
- **Verificato a livello L** (3 305 ordini, 2 213 ingredienti, 313 fornitori; `e2e/perf/scale-check.mjs`
  contro il controllo SQL): «Tutti (3305)», bozze 550, in arrivo 1 653, ricevuti 551, annullati 551; 67
  pagine, `pagina=999` → 67 (3301–3305); «Fornitore 1» 1 170 (SQL 1 170, percorso `in`), «fornitore» 3 300
  (percorso `not.in`); magazzino «2213 ingredienti · 0 da fare · 4 da verificare», «Mostra tutte le 2209
  scorte» in 45 pagine (gruppi: 4 + 2 209 + 0 = 2 213, come in SQL); Analytics «2213 ingredienti».

**B5 — manutenzione dei ricevimenti fuori dal percorso bloccante.** L'indice dei ricevimenti attendeva,
prima delle sue letture, l'annullamento dei gusci vuoti uno alla volta (2 + N giri, senza ricontrollo al
momento della scrittura). Ora: migration 096 `archive_stale_draft_receipts` (una UPDATE condizionata:
bozza, nessun documento, nessuna riga, `last_line_id` nullo, più vecchia del limite; SECURITY INVOKER,
RLS e guardia dei ruoli invariate; test SQL con 8 casi), avviata insieme alle letture e best-effort.
Senza la 096 (app rilasciata prima della migration) torna al percorso precedente, a blocchi di 100 con
scrittura condizionata. Le invalidazioni non sono state separate: vedi §8.

**B6 — navigazione e form di ricerca.** Non modificati. Il riscontro visivo dei form GET migliora come
effetto di B2/B3 (sopra). Un indicatore di navigazione esplicito fa parte della decisione di §5.

**B7 — segnale di cambiamento autorizzato con polling leggero.** L'impronta ora copre ciò che la home
mostra (piano e righe, ricevimenti e ordini aperti, ultimo prezzo, registro di magazzino e dei prodotti
finiti con conto + ultima riga, bozze) leggendo una riga o poche colonne per fonte invece della vista
degli ordini con gli aggregati (140 KB a ogni giro con 3 300 ordini); è calcolata **prima** delle letture
della home (un cambiamento arrivato in mezzo non resta invisibile); 401 solo per un rifiuto esplicito,
503 per un guasto; `HomeLive` rilegge solo al secondo rifiuto di fila e non smette mai di interrogare
(`lib/home-pulse-decision.ts`, 7 test). L'impronta passa dal middleware e dal guard come ogni route:
nessun dato senza sessione e appartenenza. **Coordinamento con Telegram:** nessun secondo sistema di
acquisizione o recupero; il canale scrive come prima e la home se ne accorge al giro successivo.

**B8 — catalogo nel browser.** Non fatto. Evidenza raccolta: la pagina del ricevimento invia l'intero
catalogo ingredienti nella select «Aggiungi riga manualmente» (56 KB di risposta con 201 ingredienti, cresce
con il catalogo). Con i volumi reali non è il collo di bottiglia misurato; resta un candidato quando il
catalogo crescerà.

## 7. Dipendenze dalle altre sessioni

Controllo in sola lettura (2026-12-05) dei file cambiati da `ce72e58` negli altri branch, incrociati con
quelli di questo branch:
- `feat/telegram-production` (da `ce72e58`, non pushato): 11 file, **nessuno in comune** (nessun
  middleware, identità, home, impronta, documenti, ricevimenti); nessuna migration nuova. Il canale scrive
  come prima; la home se ne accorge con l'impronta (che include piano, bozze e registri toccati dal canale).
  Nessuna acquisizione o recupero duplicato.
- `security/audit-2026-11` e `design/pillar-redesign`: le punte dei branch sono antenate di `ce72e58`
  (nessuna differenza da incrociare); lavoro non committato nei loro checkout non controllato.
- **Numerazione migration:** l'ultima negli altri checkout è `095`; la `096` di questo branch non
  collide oggi. Se un'altra sessione aggiunge una 096 prima del merge, rinumerare questa (file, riga in
  `CHAIN`, `!exclude` del `_down`).
- **Commit in produzione:** il deployment attivo è `ce72e58`; il commit `44a8f5b` mostrato nella sorgente
  del servizio Railway è un antenato di `ce72e58` (rilascio del 2026-12-02) e non cambia il piano.

## 8. Ipotesi verificate e scartate

| ipotesi | esito |
|---|---|
| La lentezza di produzione viene dal volume dei dati | **scartata**: volumi reali piccoli; a 0 ms le pagine stanno sotto i 170 ms; il tempo segue la profondità della catena × latenza |
| Il collo di bottiglia è il browser | **probabilmente no**: nessun long task rilevato (con il limite dell'osservatore, §2); a 0 ms ogni passo resta sotto i ~400 ms |
| Le chiamate Auth duplicate costano | **in parte**: nelle pagine Next le deduplica (2 per pagina); costano in middleware, Server Action e route handler, dove erano in sequenza → B2 |
| Le pagine oltre una certa scala si rompono | **verificata**: 414 oltre ~215 id in `in.(…)` (gateway locale; limite del gateway di produzione non verificato) e troncamento a 1000 righe → B4 (documenti, home, Analytics, ordini, magazzino) |
| Separare le invalidazioni (`revalidatePath`) del ricevimento accorcia il salvataggio | **non sostenuta**: il tempo del salvataggio è l'azione (~10 giri in sequenza) più il re-render della pagina corrente; gli altri `revalidatePath` segnano solo la cache. Non modificato. La leva vera è restituire la riga salvata senza rileggere la pagina: cambiamento più ampio, non fatto |
| Accorciare il giro di polling della home | **non sostenuta**: il tempo canale → home è dominato dall'attesa del giro; accorciarlo moltiplica il carico su Auth per ogni home aperta. Invariato (8 s) |
| La home si rilegge senza cambiamenti | **scartata**: 40 s di home aperta → solo impronte |
| Il divario di ~300 ms tra scheletro e contenuto è la soglia di React | **verificata** (`reveal.mjs`, §5) |
| Un costo fisso di connessione per richiesta in produzione | **non verificata** |
| Lettura speculativa dell'appartenenza nel middleware, contatori del layout in streaming | **non fatte**: possibili seguiti, guadagno da misurare |

## 9. Rilascio

Nessuno di questi passi è stato eseguito da questa sessione.

1. **Revisione e merge** di `perf/fluidita` su `main` (branch da `ce72e58`: se `main` è avanzato, rebase e
   di nuovo i gate). Non tocca Telegram, WhatsApp o il redesign; conserva la patch ADR 010.
2. **Migration 096 in produzione** (`supabase/migrations_v2/096_archive_stale_draft_receipts.sql`), con il
   flusso migration abituale. È additiva (una funzione nuova). L'app funziona anche **prima** della
   migration: verificato sullo stack locale togliendo la 096 (file `_down`) e ricaricando lo schema di
   PostgREST: l'RPC risponde 404, l'indice ripiega sulla PATCH condizionata e il guscio vecchio viene
   annullato; riapplicata la 096, la stessa prova passa dall'RPC (200). L'ordine app/migration non è
   quindi critico; applicarla prima del deploy evita il percorso di riserva.
3. **Deploy** dell'app (Railway da `main`). Nessuna variabile nuova, nessun webhook cambiato.
4. **Controlli dopo il deploy (24 h):** `http-response-time` di `/dashboard` e `/api/home/pulse` contro la
   baseline di §3; tasso di 5xx; log `[middleware] current_account_type failed` (deve restare raro);
   aprire `/documents`, una ricerca, un ricevimento (salva e conferma), la home con un messaggio sul
   canale di prova.
5. **B1** (§6) solo dopo, con le sue misure; poi la decisione sullo scheletro di pagina (§5).

Gate eseguiti sul branch: `npx tsc --noEmit -p .` ok; `npx vitest run` 119 file, 1 278 test ok;
`npm run lint` 0 errori, 40 avvisi (gli stessi di prima del branch; l'unico introdotto è corretto in `b8042d1`); `scripts/db/local.sh` (container
e porta propri) 47 suite SQL ok, 096 compresa; e2e completa sullo stack dedicato (`e2e/perf/run.sh local all`, build del branch): **181 superati, 4 saltati, 0 falliti**. Le spec 97, 98 e 99 (dettagli, guasti di Analytics, ricetta) accettano solo il container `supabase_db_bakeryos-e2e`: le ho abilitate sul mio stack con una sostituzione temporanea del nome, annullata dopo la corsa. I 4 saltati dipendono dal seed o dalla configurazione: A8 (organizzazione già attivata), E35 (nessun piano aperto nel seed), TP1 e TP2 (solo con Telegram in configurazione di produzione). Integrazione WhatsApp (`local.sh whatsapp`): 20 file, 447 test superati.

## 10. Rollback

- **App:** ridistribuire `ce72e58` (o fare il revert dei commit del branch). Compatibile con la 096 già
  applicata: la versione precedente non chiama la funzione.
- **Migration 096:** di solito non serve toglierla. Se necessario:
  `supabase/migrations_v2/096_archive_stale_draft_receipts_down.sql` (rimuove solo la funzione; nessun dato
  da recuperare: i gusci annullati sarebbero stati annullati anche dal codice precedente).
- **B1:** reimpostare la regione `sfo`.
- Nessun cambiamento di schema dei dati, nessuna variabile, nessun webhook: il rollback non richiede
  passi di dati.

## 11. Limiti di questa revisione

- **Locale, non produzione.** Latenza simulata con un ritardo fisso per richiesta; la produzione ha
  varianza, connessioni e CPU diverse. I numeri sono confronti tra build, non tempi attesi.
- **30 ms è un modello del dopo-B1**, non una misura.
- **Campioni piccoli** (10–15): mediane e intervalli, nessun percentile.
- **Percorso 6** misura soprattutto la fase del polling; il confronto vero è sulle sue componenti.
- **Una sola macchina, Chromium desktop**; nessuna misura su mobile o rete lenta del client.
- **Limite dell'URL del gateway di produzione** non verificato (quello locale: ~8 KB).
- **Costo di `listDocuments` a livello L** (coda attività, canale: lettura completa a pagine e blocchi)
  non misurato.
- **Costo delle letture complete a livello L** (`listOrders` per documenti e canale, `listOpenOrderLines`
  per l'«atteso»: 9 pagine con 8 253 righe aperte) non misurato.
- **Scheletro di pagina e soglia di React** (§5): regressione nota a latenza bassa, decisione rimandata
  al titolare.
- **ADR 010:** nessun confine Suspense toccato; esito della riproduzione `b1-repro` sulla build del branch (con la patch ADR 010): B1 20/20 navigazioni lista → ricetta completate, B2 spec 90 ×5 43/43, come nella tabella dell'ADR. È la variante **non strumentata** (con la correzione), che secondo il README può passare anche per tempi favorevoli: conferma l'assenza di regressioni evidenti, non sostituisce la variante `instrument`.
