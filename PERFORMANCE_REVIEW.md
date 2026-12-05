# PERFORMANCE_REVIEW — BakeryOS · Prestazioni

**Data:** 2026-12-05 · **Branch:** `perf/fluidita` (worktree `pasticceriaos-web-perf`), da `ce72e58`
(= `origin/main` = il commit in produzione su Railway, deployment `0fc44153`, regione `sfo`).
**Codice verificato:** `248293d` (gate di §9 e misure del percorso 4 legati a questo commit, percorsi 1–3 alla build di `9d0cf6d` con lo stesso codice per quei percorsi). Dopo `248293d` cambiano solo un collaudo repository→DB (avvisi del riepilogo diversi da zero, verde con e senza la 097) e questo file. **Stato:** non pushato, non mergiato, non deployato. Nessuna modifica a produzione (regioni, variabili,
webhook, migration). Produzione consultata solo in lettura e solo come metriche e configurazione aggregate.

---

## 1. In sintesi

| | |
|---|---|
| **Cosa cambia** | meno giri di rete **in sequenza** prima di ogni pagina (B2), elenchi di documenti, ordini e scorte filtrati e paginati nel DB (B4), impronta della home completa e più leggera (B7), pulizia dei ricevimenti fuori dal percorso bloccante (B5) |
| **Con latenza vicina a quella di oggi** (150 ms simulati per richiesta Supabase) | percorsi 1–4 rimisurati (13 passi; 4 su `248293d`, 1–3 su `9d0cf6d`, stesso codice per quei percorsi): **più veloce in tutti**, da −3 % (menu → Magazzino dal magazzino) a −42 % (Analytics); percorsi 5 e 5b (3 passi, misura precedente su `9f7f4ad`/`ac3369d`): più veloci, −14…−24 % (tabelle §4); impronta della home −28 % (misura precedente) |
| **Con latenza bassa** (30 ms, modello della situazione dopo B1) | percorsi 1–4 rimisurati (come sopra): più veloce in 9 passi, **più lento in 4**: invio della ricerca del magazzino +147, `/documents` +134, filtro +160 ms (caricamenti di documento completi, §5, regressione nota e spiegata) e `/orders` +73 ms (base molto variabile, §4); apertura del ricevimento +149 ms nella misura precedente |
| **Correttezza** | casi prima rotti ora funzionano: oltre ~200 documenti `/documents` andava in errore (414); home e Analytics con molti ordini mostravano «Fonte non disponibile» (414); documenti, ordini, scorte, Analytics, riepilogo della giornata e «atteso» troncavano a 1000 righe senza dirlo (1001 ordini da €10 → «1000 ordini, €10.000»); omonimi su pagine diverse del magazzino senza fornitore |
| **Da fare prima del rilascio** | applicare le migration 096 e 097, entrambe additive (§9; l'app funziona anche senza); decidere lo scheletro di pagina (§5) prima o insieme a B1 |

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
- **Build misurate (ogni numero è legato al commit della build che l'ha prodotto):**

  | percorsi | build *work* | dove |
  |---|---|---|
  | 1–3 a 0, 30 e 150 ms | `9d0cf6d` (per questi percorsi stesso codice di `248293d`) | §4, tabelle principali |
  | 4 a 0, 30 e 150 ms | **`248293d`** (HEAD del codice) | §4, tabelle principali |
  | 5, 5b, 6 | `9f7f4ad` (5, 6) e la build con `ac3369d` (5b) — **misure precedenti, non rimisurate**: non valgono come misure di HEAD | §4, sottosezioni marcate |

  `8027459` (ordini e magazzino nel DB) e i commit successivi **toccano** il codice dei percorsi 1–4
  (home: ordini aperti; magazzino; `/orders`; Analytics): per questo i percorsi 1–4 sono stati rimisurati
  con lo stesso metodo, gli stessi dati (seed e2e + livello M con 150 documenti, ricaricati) e le stesse latenze. Le
  versioni precedenti delle tabelle (build `9f7f4ad`) restano nella storia del file (`345ed20`).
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

Tempi in ms, mediana [min–max], n=10. *Utilizzabile* salvo dove indicato. *base* = `ce72e58`.
**Percorsi 1–4 rimisurati il 2026-12-05** con lo stesso metodo e le stesse latenze, sul seed e2e + livello M
(201 ingredienti, 302 ordini, 150 documenti) ricaricato da zero, senza pasticcerie dei collaudi nel DB:
- percorsi 1–3: *work* = build di `9d0cf6d`, corse 17:18–17:30 CET. Per questi percorsi è lo stesso codice
  di `248293d`, che cambia solo la lettura limitata degli ordini recenti, chiamata solo da Analytics;
- percorso 4: *work* = build di **`248293d`**, corse 17:32–17:36 CET, su un secondo caricamento identico dei dati.

Fonte: `~/.bakeryos-perf/flows/{base,work}-b4r-d{0,30,150}.json` (1–3) e `{base,work}-b4r4-d*.json` (4).

**Prima corsa scartata** (non nelle tabelle): con 300 documenti nel livello M ricaricato la base non apre
`/documents` (il 414 noto, oltre ~200 documenti), il percorso 3 della base falliva; riportati i documenti a
150 come nelle misure precedenti. **Corse a 150 ms rifatte**: un'altra sessione ha caricato la macchina
fra le 17:13 e le 17:17 durante le prime corse a 150 ms.

**Analytics più lenta dopo `7b9ad6e`, corretta in `248293d`:** con la build di `9d0cf6d` il percorso 4 di
*work* a 150 ms era 1 074 / 1 061 / 1 374 ms (menu / 7 giorni / 30 giorni), circa un giro di rete più della
build `9f7f4ad` (931 / 912 / 1 225): i 5 ordini recenti leggevano gli esiti dell'invio in sequenza dopo la
vista. Ora in parallelo: 928 / 907 / 1 228.

### 150 ms per richiesta (≈ oggi)

| Percorso · passo | base | work | Δ |
|---|---:|---:|---:|
| 1 home · apertura diretta /dashboard | 1372 [1335–1681] | 1196 [1173–1218] | -176 (-13 %) |
| 1 home · menu → Magazzino | 1649 [1567–1661] | 1223 [1192–1242] | -426 (-26 %) |
| 1 home · menu → Oggi (ritorno) | 1361 [1343–1365] | 1047 [1042–1077] | -314 (-23 %) |
| 2 stock · menu → Magazzino | 1243 [1217–1588] | 1208 [1161–1214] | -35 (-3 %) |
| 2 stock · invio ricerca | 1515 [1495–1530] | 1180 [1160–1197] | -335 (-22 %) |
| 2 stock · apri scheda | 1668 [1645–1694] | 1376 [1357–1415] | -292 (-18 %) |
| 3 docs · apri /documents | 1538 [1526–1560] | 1186 [1145–1200] | -352 (-23 %) |
| 3 docs · filtro tipo=fattura | 1561 [1539–1583] | 1213 [1195–1250] | -348 (-22 %) |
| 3 docs · apri /orders | 1597 [1578–1887] | 1189 [897–1202] | -408 (-26 %) |
| 3 docs · apri dettaglio ordine | 1876 [1843–1897] | 1388 [1351–1412] | -488 (-26 %) |
| 4 analytics · menu → Analisi | 1601 [1555–1887] | 928 [913–944] | -673 (-42 %) |
| 4 analytics · periodo → 7 giorni | 1394 [1378–1397] | 907 [892–920] | -487 (-35 %) |
| 4 analytics · periodo → 30 giorni | 1860 [1841–1878] | 1228 [1213–1230] | -632 (-34 %) |

*Percorsi 5 e 5b — **misure precedenti** (build `9f7f4ad`, 5b con `ac3369d`), non rimisurate e non attribuibili a HEAD:*

| Percorso · passo | base | work | Δ |
|---|---:|---:|---:|
| 5 receipt · apri ricevimento | 1539 [1528–1556] | 1177 [1158–1211] | -362 (-24 %) |
| 5 receipt · salva riga all’uscita dal campo (conferma server) | 3257 [3220–3283] | 2802 [2799–2840] | -455 (-14 %) |
| 5b confirm · conferma (esito server) | 1842 [1828–1857] | 1531 [1489–1539] | -311 (-17 %) |

### 30 ms per richiesta (≈ dopo B1, stima)

| Percorso · passo | base | work | Δ |
|---|---:|---:|---:|
| 1 home · apertura diretta /dashboard | 632 [323–663] | 562 [525–585] | -70 (-11 %) |
| 1 home · menu → Magazzino | 480 [389–510] | 409 [407–413] | -71 (-15 %) |
| 1 home · menu → Oggi (ritorno) | 380 [363–381] | 362 [360–377] | -18 (-5 %) |
| 2 stock · menu → Magazzino | 476 [386–615] | 408 [393–410] | -68 (-14 %) |
| 2 stock · invio ricerca | 395 [364–420] | 542 [525–561] | +147 (+37 %) |
| 2 stock · apri scheda | 425 [407–444] | 360 [342–374] | -65 (-15 %) |
| 3 docs · apri /documents | 412 [401–422] | 546 [519–558] | +134 (+33 %) |
| 3 docs · filtro tipo=fattura | 426 [401–449] | 586 [565–597] | +160 (+38 %) |
| 3 docs · apri /orders | 465 [435–746] | 538 [257–571] | +73 (+16 %) |
| 3 docs · apri dettaglio ordine | 514 [497–520] | 356 [339–402] | -158 (-31 %) |
| 4 analytics · menu → Analisi | 483 [417–508] | 375 [365–380] | -108 (-22 %) |
| 4 analytics · periodo → 7 giorni | 397 [376–412] | 290 [260–294] | -107 (-27 %) |
| 4 analytics · periodo → 30 giorni | 512 [479–529] | 346 [325–363] | -166 (-32 %) |

*Percorsi 5 e 5b — **misure precedenti** (build `9f7f4ad`, 5b con `ac3369d`), non rimisurate e non attribuibili a HEAD:*

| Percorso · passo | base | work | Δ |
|---|---:|---:|---:|
| 5 receipt · apri ricevimento | 398 [371–415] | 547 [519–556] | +149 (37 %) |
| 5 receipt · salva riga all’uscita dal campo (conferma server) | 837 [795–862] | 734 [713–747] | -103 (-12 %) |

5b (conferma) non misurato a 30 ms.

### 0 ms (solo costo locale)

| Percorso · passo | base | work | Δ |
|---|---:|---:|---:|
| 1 home · apertura diretta /dashboard | 89 [83–140] | 387 [93–405] | +298 (+335 %) |
| 1 home · menu → Magazzino | 401 [395–431] | 408 [395–413] | +7 (+2 %) |
| 1 home · menu → Oggi (ritorno) | 360 [353–365] | 360 [352–376] | 0 (0 %) |
| 2 stock · menu → Magazzino | 396 [392–415] | 396 [393–398] | 0 (0 %) |
| 2 stock · invio ricerca | 90 [74–103] | 389 [71–390] | +299 (+332 %) |
| 2 stock · apri scheda | 97 [93–109] | 90 [74–111] | -7 (-7 %) |
| 3 docs · apri /documents | 113 [85–441] | 365 [358–405] | +252 (+223 %) |
| 3 docs · filtro tipo=fattura | 414 [114–451] | 411 [410–412] | -3 (-1 %) |
| 3 docs · apri /orders | 160 [149–453] | 90 [89–388] | -70 (-44 %) |
| 3 docs · apri dettaglio ordine | 128 [123–148] | 101 [95–118] | -27 (-21 %) |
| 4 analytics · menu → Analisi | 368 [364–381] | 379 [364–387] | +11 (+3 %) |
| 4 analytics · periodo → 7 giorni | 136 [104–136] | 116 [73–120] | -20 (-15 %) |
| 4 analytics · periodo → 30 giorni | 113 [96–131] | 112 [96–113] | -1 (-1 %) |

*Percorsi 5 e 5b — **misure precedenti** (build `9f7f4ad`, 5b con `ac3369d`), non rimisurate e non attribuibili a HEAD:*

| Percorso · passo | base | work | Δ |
|---|---:|---:|---:|
| 5 receipt · apri ricevimento | 89 [82–113] | 92 [75–376] | +3 (3 %) |
| 5 receipt · salva riga all’uscita dal campo (conferma server) | 111 [96–121] | 103 [86–121] | -8 (-7 %) |
| 5b confirm · conferma (esito server) | 90 [71–100] | 101 [72–122] | +11 (12 %) |

A 30 ms `/orders` della base varia molto fra le misure (720 ms nella misura precedente, 465 ora; minimo 435): il +73 ms va letto con quella varianza.

A 0 ms le differenze dei percorsi 1–4 stanno entro ±30 ms tranne i caricamenti di documento completo (apertura diretta della home, invio della ricerca del magazzino, `/documents`: +252…+299 ms): è la soglia di React di §5, che qui pesa da sola. `/orders` a 0 ms è più veloce (−70 ms: una pagina da 50 invece di tutti gli ordini).

### Altra superficie: canale → home già aperta (percorso 6)

*Misura precedente (build `9f7f4ad`), non rimisurata dopo `8027459`: non vale come misura di HEAD.*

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
a 30 ms (rimisura su `9d0cf6d`, §4) ricerca del magazzino +147 ms, `/documents` +134 ms, filtro per tipo
+160 ms; apertura del ricevimento +149 ms (misura precedente su `9f7f4ad`). Anche `/orders` a 30 ms (+73 ms)
va letto qui: i tempi di *work* sono bimodali (257–571 ms), cioè in alcuni giri il contenuto arriva prima
della pittura dello scheletro e la soglia non scatta, negli altri sì; la base varia a sua volta (435–746).
A 150 ms lo stesso effetto c'è ma è coperto dal guadagno (ogni passo resta più veloce).

**Perché (misurato con `reveal.mjs` sulla build `9f7f4ad`, misura precedente; 30 ms, tempi dall'inizio della navigazione, mediana di 6):**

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
regime di oggi i passi restano molto più veloci (per esempio `/documents` 1 538 → 1 186 ms a 150 ms, §4).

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
| `7b9ad6e` | **B4 (residui)** riepiloghi di Analytics e della giornata nel DB sull'intero insieme (migration 097); ordini aperti ed esiti dell'invio a pagine; conteggio assente = errore |
| `ac44250` | **B4 (residui)** `/inventory`: fornitore sempre visibile (omonimi su pagine diverse) |
| `547c2e1` | **B4 (residui)** collaudi repository→DB oltre le 1000 righe, `scale-check.mjs` con asserzioni |
| `9d0cf6d` | e2e `86-telegram`: la riga del magazzino ha il fornitore fra nome e quantità |
| `248293d` | **B4 (residui)** Analytics: ordini recenti ed esiti dell'invio in parallelo (toglie il giro in più introdotto da `7b9ad6e`) |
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
resta un rifiuto (9 test in `modules/identity/__tests__/session.test.ts`). Effetto (build `9f7f4ad`,
misura precedente): TTFB a 150 ms 1,31–1,53 s → 0,83–0,86 s sulle sei pagine sondate (n=7). Il **numero** di richieste per percorso cambia poco (tabella sotto): cambia la **profondità** della catena.

*Richieste Supabase e byte per giro di percorso, 30 ms (Auth / REST / RPC, media su 10 giri, prefetch dei
link compresi; finestra dal primo passo del percorso al primo del successivo). **Build `9f7f4ad`, misura
precedente, non riconteggiata**: dopo `7b9ad6e` Analytics fa due RPC (097) e una lettura limitata a 5 ordini
più i loro esiti al posto delle letture complete di scorte e ordini aperti; il registro del proxy delle
rimisure non è stato conservato, quindi la colonna work non vale per HEAD:*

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
esistente arriva prima (build `9f7f4ad`: a 150 ms la ricerca del magazzino dà un riscontro visivo a 872 ms invece di 1 490),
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
  `stockRowState` espressi come filtri (`lib/inventory-row-filters.ts`, legati da un test unitario e da un
  collaudo repository→DB che fallisce se una stringa di filtro cambia). Il fornitore si mostra **sempre**
  quando l'anagrafica lo ha (`ac44250`): prima si mostrava solo per i nomi ripetuti fra le righe caricate,
  e due omonimi divisi dal confine di pagina restavano indistinguibili. Il nome è unico per pasticceria e
  sensibile alle maiuscole (`ingredient_products_name_org_key`): gli omonimi possibili sono varianti come
  «Burro» / «burro».
- `/analytics` e riepilogo della giornata (`7b9ad6e`): fino a `345ed20` `listOpenOrders` leggeva
  `v_open_orders` e gli esiti dell'invio **senza pagine**: con 1001 ordini da €10 il riepilogo diceva
  **1000 ordini e €10.000** (SQL: 1001 e €10.010; riprodotto sul codice di `345ed20`, vedi «Prove»).
  Ora i riepiloghi sono **aggregati nel DB** sull'intero insieme (migration 097, due funzioni perché scorte
  e ordini restino fonti indipendenti), con importi noti, ordini senza importo e scorte senza prezzo
  tenuti distinti; gli elenchi che devono restituire tutto restano completi, a pagine.
- Gli altri lettori completi (`listInventoryStockFull`, `listOrders`, `listOpenOrderLines` per l'«atteso»,
  `listInventoryLevels`, `listOpenOrders` senza limite): letti a pagine con ordinamento stabile (chiave
  univoca in coda) fino all'ultima. A livello L le righe d'ordine aperte sono 8 253: l'«atteso» del
  magazzino era troncato anche lui.

*Che tipo di lettura fa ogni superficie (dopo `547c2e1`):*

| superficie | numeri | elenco |
|---|---|---|
| Analytics, «Come va» e dettaglio | **aggregati nel DB** (097): ordini aperti (conteggio, importi noti, senza importo, per stato); scorte (righe, senza prezzo, valore noto e positivo, da riordinare, per stato, primi 5 per valore) | ordini recenti: **lettura limitata** (5) + esiti con `in.(…)` di ≤ 5 id |
| Riepilogo della giornata (dettaglio, contatore del canale) | ordini: aggregato 097; avvisi: due **conteggi esatti** su `v_low_stock_alerts` (stessa fonte di prima) | — |
| Home (`read-today-focus`), dettaglio della giornata | — | ordini aperti: **lettura completa a pagine** (contratto «tutti» invariato), esiti a pagine per stato |
| `/inventory` | conteggi esatti in HEAD | eccezioni e disattivate: **complete a pagine**; registrate: **pagina da 50 nel DB** |
| `/orders`, `/documents` | conteggi esatti in HEAD | **pagina da 50 nel DB**, stato e ricerca prima della pagina |
| «Atteso» del magazzino, coda attività, canale | — | **letture complete a pagine** |

Senza la 097 (app rilasciata prima della migration) gli stessi aggregati si calcolano dalle letture
complete a pagine (PGRST202): verificato sullo stack locale togliendo la 097 e ricaricando lo schema
(stessi 20 collaudi verdi), poi riapplicandola.

*Prove (rosse sul codice precedente, verdi ora):*
- **Riproduzione su `345ed20`** (copia di lavoro temporanea, poi rimossa; stack locale, pasticceria
  sintetica): 1001 bozze da €10 → SQL `1001`, `10010.00`; `getDashboardSummary` → `openOrdersCount` **1000**,
  `openOrdersTotalValue` **10000**; `getOpenOrders` → 1000 righe.
- **`legacy.itest.ts`** (solo API già esistenti, file identico sui due codici): su `345ed20` **7 rossi** —
  1001 ordini (1000 invece di 1001), ordine senza importo (1000 invece di 1002), esiti dell'invio oltre
  1000 (1000 invece di 1005), seconda pagina di `v_open_orders` o degli esiti in errore → l'app restituiva
  i primi 1000 invece di un errore, conteggio di `/inventory` assente → 0 invece di un errore (più un
  collaudo che chiamava una funzione nuova, poi spostato in `scale.itest.ts`). Verdi su HEAD.
- **Spec `96-f0b2-omonimi`** con la pagina di `345ed20` (stessa build, solo quella pagina sostituita, stesso
  selettore per il fornitore): rossa, il «burro» in cima alla pagina 2 non mostra «Caseificio Secondo».
  Verde con `ac44250`.
- **Stringhe di filtro di `/inventory`**: tre alterazioni (`lt.0`→`lte.0` nelle eccezioni,
  `min_threshold.lte.0`→`lt.0` nelle registrate, `neq.0`→`gt.0` nelle mostrate) fanno fallire 1–2
  collaudi repository→DB ciascuna; il test unitario esistente (`inventory-row-state-filters.test.ts`, che
  confronta `stockBucket` e `stockRowState` in TS) resta e non vedrebbe queste alterazioni da solo.
- **Senza la 097**: 20 collaudi repository→DB verdi sul percorso di riserva (PGRST202).
- **Verificato a livello L, su `248293d`** — confronti con SQL sullo stesso DB:
  - `e2e/perf/scale-check.mjs` (ora **asserisce** ed esce con 1 a ogni differenza; seed e2e + livello L di
    `volume.sql`: 2 013 ingredienti, 3 010 ordini, 304 fornitori): `/orders` «Tutti (3010)», bozze 502, in
    arrivo 1 506, ricevuti 501, annullati 501, 61 pagine, `pagina=999` → 61 (3001–3010), in arrivo
    `pagina=999` → 31 (1501–1506), ricerca senza risultati → elenco vuoto e avviso; `/inventory` «2013
    ingredienti · 0 da fare · 4 da verificare», «Mostra tutte le 2009 scorte», 41 pagine, `pagina=999` →
    9 righe; Analytics «Ordini in corso 2008 · €158.691,50 totali» e «2013 ingredienti». Tutto = SQL.
  - Collaudi repository→DB (`e2e/perf/run.sh itest`, 21): pasticceria sintetica a livello L (3 305 ordini
    aperti con importi e senza, 2 213 ingredienti con prezzi mancanti, zero e positivi, saldi negativi,
    attivi e disattivati): conteggi, importi noti, senza importo, stati, scorte, valore noto e positivo,
    da riordinare, avvisi = SQL e = letture complete; `/inventory` tutte le pagine, l'ultima e oltre la fine
    = gruppi di `stockRowState` sulle righe complete; `/orders` stato + ricerca prima della pagina =
    SQL. Più 999/1000/1001, esiti oltre 1000, omonimi, viewer, altra pasticceria, pasticceria vuota
    (zeri veri), guasti di lettura e di conteggio (errore, mai zero).
  - Versione precedente (su `8027459`, livello L con 3 305 ordini e 2 213 ingredienti, controlli stampati e
    confrontati a mano): nella storia del file (`345ed20`).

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
- **Numerazione migration:** l'ultima negli altri checkout (file tracciati e non) è `095`; la `096` e la
  `097` di questo branch non collidono oggi (ricontrollato su `248293d`). Se un'altra sessione aggiunge
  una 096 o 097 prima del merge, rinumerare queste (file, righe in `CHAIN`, `!exclude` dei `_down`,
  riga in `supabase/AGENTS.md`, commento in testa a `lib/database.generated.ts`).
- **File in comune con `feat/telegram-production` (`dec9159`) dopo i residui B4:** nessuno fra quelli cambiati da Telegram; questo branch però cambia anche `e2e/tests/86-telegram.spec.ts` (`9d0cf6d`), una spec del canale da tenere all'integrazione
  (il branch Telegram cambia 11 file: `modules/whatsapp/{engine,render,repository,site}.ts`, AGENTS e due
  collaudi del canale, ADR 017, `scripts/telegram/rollback-reinject.mjs`, `PRODUCTION_ROLLOUT.md`).
  Dipendenza **indiretta** da ricontrollare all'integrazione: il contatore del canale
  (`modules/whatsapp/handlers/counter.ts`) usa `getDashboardSummary`, che ora legge gli ordini dalla 097
  (o dalle letture complete senza la 097) e gli avvisi con due conteggi esatti; il collaudo
  `07-errori-e-conteggi.itest.ts`, cambiato dal branch Telegram, va rigirato sul codice integrato.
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
   **Migration 097** (`097_reporting_overview.sql`): additiva (due funzioni SQL nuove, STABLE, SECURITY
   INVOKER, `authenticated` sì e `anon` no; nessuna tabella, nessun dato). Stesso discorso: senza la 097
   l'app calcola gli stessi aggregati dalle letture complete a pagine (PGRST202, verificato sullo stack
   locale con il file `_down` e lo schema ricaricato). Applicarla prima del deploy evita le letture complete
   su Analytics e sul riepilogo. Ordine consigliato: 096 e 097 (qualsiasi ordine fra loro), poi l'app.
3. **Deploy** dell'app (Railway da `main`). Nessuna variabile nuova, nessun webhook cambiato.
4. **Controlli dopo il deploy (24 h):** `http-response-time` di `/dashboard` e `/api/home/pulse` contro la
   baseline di §3; tasso di 5xx; log `[middleware] current_account_type failed` (deve restare raro);
   aprire `/documents`, una ricerca, un ricevimento (salva e conferma), la home con un messaggio sul
   canale di prova.
5. **B1** (§6) solo dopo, con le sue misure; poi la decisione sullo scheletro di pagina (§5).

**Gate sul codice finale, `248293d`** (2026-12-05, Node 22.22, stack locale dedicato):
- `npx tsc --noEmit -p .` ok; `npx vitest run` **122 file, 1 421 test** ok; `npm run lint` 0 errori,
  40 avvisi (gli stessi di prima del branch; nessuno nei file toccati dai residui B4 salvo
  `UpdateOrderInput`, preesistente in `modules/ordering/repository.ts`).
- Build di produzione (`next build`, copia pulita) dentro `e2e/perf/run.sh local all`: ok.
- e2e completa (`e2e/perf/run.sh local all`, stack da zero, build di `248293d`): **182 superati, 4
  saltati, 0 falliti**. Le spec 97, 98 e 99 accettano solo il container `supabase_db_bakeryos-e2e`: le ho
  abilitate sul mio stack con una sostituzione temporanea del nome, annullata dopo la corsa. Saltati:
  A8 (organizzazione già attivata nel seed), E35 (nessun piano aperto nel seed), TP1 e TP2 (solo con
  Telegram in configurazione di produzione). Una corsa precedente (su `547c2e1`) aveva T3 di
  `86-telegram` rosso: causa il fornitore ora visibile fra nome e quantità, espressione corretta in
  `9d0cf6d` senza allentare i controlli.
- Collaudi repository→DB (`e2e/perf/run.sh itest`): **21/21**. `scale-check.mjs` a livello L: tutte le
  asserzioni superate.
- Integrazione WhatsApp/Telegram (`local.sh whatsapp`, 20 file, 447 test): 447/447 in 3 corse su 5;
  nelle altre 2 fallisce `16-ddt-colonne-completezza` («quantità illeggibile su una riga di 15»):
  **instabile e preesistente**, il collaudo ordina le 15 righe del DDT solo per `created_at`, uguale per
  le righe inserite insieme, e legge `lines[5]`. Non tocca codice di questo branch; da correggere nel
  collaudo (ordinamento per posizione o id), non fatto qui.
- SQL: `scripts/db/local.sh` (container e porta propri) su `547c2e1`: catena coerente, **48 suite SQL**
  verdi compresa la 097. Nessun file SQL né tipo generato cambia fra `547c2e1` e `248293d`.
- I gate precedenti (1 278 test, 47 suite, 181 e2e) erano di `936d7ff` e non valgono per HEAD.

## 10. Rollback

- **App:** ridistribuire `ce72e58` (o fare il revert dei commit del branch). Compatibile con la 096 già
  applicata: la versione precedente non chiama la funzione.
- **Migration 096:** di solito non serve toglierla. Se necessario:
  `supabase/migrations_v2/096_archive_stale_draft_receipts_down.sql` (rimuove solo la funzione; nessun dato
  da recuperare: i gusci annullati sarebbero stati annullati anche dal codice precedente).
- **Migration 097:** di solito non serve toglierla (la versione precedente dell'app non la chiama). Se
  necessario: `097_reporting_overview_down.sql` (rimuove le due funzioni; l'app ricade sulle letture complete).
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
- **Percorsi 5, 5b e 6 non rimisurati dopo `8027459`**: i loro numeri sono della build `9f7f4ad` / `ac3369d`
  e non valgono come misure di HEAD (§2).
- **Costo degli aggregati 097 a livello L** non misurato con il banco; i collaudi a livello L verificano i
  numeri (contro SQL), non i tempi.
- **Piano generico di PostgREST su `v_inventory_stock_full`** (osservato sullo stack locale, preesistente,
  non toccato): con molte pasticcerie piccole e una grande la stima per pasticceria scende e il piano
  generico delle query preparate sceglie un ciclo annidato sui fornitori che valuta la policy RLS riga per
  riga (109 ms contro 3 ms del piano specifico, 1 527 righe). In produzione le pasticcerie sono poche;
  non misurato lì.
- **ADR 010:** nessun confine Suspense toccato; esito della riproduzione `b1-repro` sulla build del branch (con la patch ADR 010): B1 20/20 navigazioni lista → ricetta completate, B2 spec 90 ×5 43/43, come nella tabella dell'ADR. È la variante **non strumentata** (con la correzione), che secondo il README può passare anche per tempi favorevoli: conferma l'assenza di regressioni evidenti, non sostituisce la variante `instrument`.
