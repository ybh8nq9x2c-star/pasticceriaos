# Fluidità del turno: registro degli interventi

Registro unico del lavoro sul ramo `perf/turno-fluido`. Una riga per intervento; i dati grezzi restano in locale
(percorsi in fondo).

## Esito in breve (2026-12-10)

**Candidato locale: `9f2bb14`** sul ramo `perf/turno-fluido`. Nessun push, nessun deploy, nessuna migrazione.

Telefono emulato (Pixel 7 in Chromium, CPU ×4, 9/1,5 Mbit/s, 80 ms fra browser e app, 25 ms per lettura del
database), 100 gesti per lato a blocchi alternati di 25:

| Gesto | Lato | Campioni | p50 | p95 | Falliti |
|---|---|---|---|---|---|
| Tocco su Banco → vendita utilizzabile | base | 100 | 331 ms | 334 ms | 0 |
| | candidato | 100 | 332 ms | 347 ms | 0 |
| Registra vendita → saldo aggiornato | base | 100 | 396 ms | 415 ms | 0 |
| | candidato | 100 | 267 ms | 299 ms | 0 |

Aprire il Banco e registrare una vendita richiede circa 0,6 s di attesa in tutto (prima 0,73 s). L'apertura non
cambia: è ferma sui 300 ms con cui React tiene lo scheletro, che non è stato toccato.

**Giudizio sul rilascio: idoneo**, con le riserve del paragrafo «Soglie» e le prove su telefono vero ancora da fare.

## Che SHA è stato misurato

- **Misure da 100 campioni:** codice dell'app di `71e89ff` (candidato) contro `34e2afe` (base). I commit successivi
  fino a `d333164` toccano solo collaudi e strumenti di misura (`git diff 71e89ff..d333164 -- app components modules
  lib scripts` è vuoto).
- **Dopo il merge:** `origin/main` è passato a `c0d7c6b` (canale con Claude, sequenza delle righe DDT; è anche il
  commit in produzione, deploy `555e32de`). Unito in locale senza conflitti e senza file in comune: `ab03ddd`.
  `9f2bb14` aggiunge solo l'aggiornamento della spec 96. Il merge non porta migrazioni.
- **Verifica dopo il merge:** codice di `9f2bb14`, stesso profilo, 25 giri per percorso su due build indipendenti
  dello stesso codice (50 gesti). Nota: la seconda build doveva essere la base ed è risultata il candidato, perché
  `run.sh app base` copia il worktree corrente. Non è quindi un confronto con la base.

## Base e condizioni

- **Base:** `34e2afe`, `origin/main` e produzione all'inizio del lavoro (deploy `eea0c943`, `europe-west4`).
- **Ambiente di misura:** stack locale `bakeryos-nav` (porte 583xx); build di produzione servita da `next start`;
  proxy di latenza `e2e/perf/proxy.mjs` fra app e database; base su :3401, candidato su :3402.
- **Profilo telefono:** emulazione, non un telefono vero. Sessione aperta, pagine già visitate salvo «prima apertura».
- **Dati:** seed E2E più `e2e/perf/volume.sql` livello M (1.200 ingredienti, 300 ordini, 300 documenti),
  `e2e/perf/turno-fixture.sql` (6 prodotti a banco, 8 ritiri di oggi, 1.200 prenotazioni aperte) e
  `e2e/perf/supplier-orders.sql` (1.200 ordini del fornitore). Le scritture fanno crescere i dati allo stesso modo
  per i due lati, perché i blocchi si alternano.
- **Serie:** `~/.bakeryos-nav/fluida/series2.sh`. Ogni percorso ha raggiunto il numero previsto di gesti; nessun
  giro fallito, nessun timeout, nessuna ripetizione.
- **Prima serie scartata** (`series.sh`): tre difetti dello strumento, non dell'app. La vendita si fermava al
  17º giro perché la spec 999 lasciava un prodotto di prova con 18 pezzi e il percorso lo esauriva; il ricevimento
  partiva con zero righe per una variabile vuota; il percorso fornitore aspettava un indirizzo che l'accesso non
  produce. Di quella serie restano **i 100 campioni della ricerca sulla base e i 25 della prima apertura sulla
  base**, completi e senza errori. I campioni del menu (un giro interrotto) sono stati scartati e rifatti.

## Tabella base/candidato (telefono emulato, 25 ms, 80 ms)

p95 solo con 100 campioni; sotto, minimo–massimo. «Riscontro» è il p95 (o il massimo) del primo segnale a schermo.

| Gesto | Lato | n | p50 | p75 | p95 | Riscontro | Falliti | Soglia |
|---|---|---|---|---|---|---|---|---|
| Oggi → Banco, tessera toccabile | base | 100 | 331 | 332 | 334 | 3 | 0 | sì |
| | candidato | 100 | 332 | 333 | 347 | 3 | 0 | sì (p75 ≤ 600, p95 ≤ 1.000) |
| Tocco tessera (+1 pezzo) | base | 100 | 6 | 7 | 12 | 5 | 0 | sì |
| | candidato | 100 | 6 | 7 | 13 | 5 | 0 | sì |
| Registra vendita → esito e saldo | base | 100 | 396 | 398 | 415 | 7 | 0 | sì |
| | candidato | 100 | 267 | 281 | 299 | 7 | 0 | sì (p95 ≤ 1.500) |
| Ricerca: invio → risultati | base | 100 | 463 | 472 | 485 | 182 | 0 | riscontro no |
| | candidato | 100 | 167 | 176 | 226 | 4 | 0 | sì (p95 ≤ 1.000) |
| Ricerca: apri scheda | base | 100 | 146 | 149 | 164 | 160 | 0 | riscontro no |
| | candidato | 100 | 146 | 148 | 154 | 148 | 0 | riscontro no (148 > 100) |
| Ricerca: indietro ai risultati | base | 100 | 21 | 23 | 28 | 18 | 0 | sì |
| | candidato | 100 | 19 | 20 | 27 | 16 | 0 | sì |
| Fornitore: home → ordini | base | 100 | 1.447 | 1.495 | 1.653 | 29 | 0 | no (p75 e p95) |
| | candidato | 100 | 338 | 354 | 420 | 27 | 0 | sì |
| Fornitore: filtro «In attesa» | base | 100 | 508 | 536 | 653 | 643 | 0 | riscontro no |
| | candidato | 100 | 230 | 235 | 256 | 255 | 0 | riscontro no (255 > 100) |
| Fornitore: apri dettaglio | base | 100 | 174 | 183 | 248 | 245 | 0 | riscontro no |
| | candidato | 100 | 163 | 165 | 177 | 172 | 0 | riscontro no (172 > 100) |
| DDT 14 righe: apri | base | 100 | 453 | 463 | 479 | 142 | 0 | riscontro no |
| | candidato | 100 | 453 | 465 | 490 | 157 | 0 | riscontro no (157 > 100) |
| DDT 14 righe: salva riga | base | 100 | 420 | 429 | 447 | 9 | 0 | sì |
| | candidato | 100 | 393 | 407 | 438 | 10 | 0 | sì |
| DDT 14 righe: conferma finale | base | 100 | 247 | 249 | 279 | 5 | 0 | sì |
| | candidato | 100 | 248 | 262 | 278 | 6 | 0 | sì (p95 ≤ 1.500) |
| Menu, quattro voci (25 giri l'una) | base | 100 | 330–332 | 331–333 | 325–361 (min–max) | 6 | 0 | sì |
| | candidato | 100 | 331–332 | 331–333 | 327–363 (min–max) | 5 | 0 | sì |
| Prima apertura, quattro pagine (25 l'una) | base | 100 | 289–305 | 304–327 | 265–660 (min–max) | — | 0 | — |
| | candidato | 100 | 281–286 | 282–292 | 264–331 (min–max) | — | 0 | — |

### Ricevimento, a parte

La conferma finale non cambia: 247 → 248 ms di mediana, 279 → 278 ms di p95 su 100 campioni. Lo scarto visto
negli 8 giri esplorativi (247 → 262) era rumore di un fotogramma. Il salvataggio della riga guadagna circa 30 ms
perché l'identità si verifica una volta per richiesta.

| DDT | Gesto | Lato | n | p50 | p75 | min–max | Falliti |
|---|---|---|---|---|---|---|---|
| 1 riga | salva riga | base | 20 | 408 | 424 | 383–532 | 0 |
| | | candidato | 20 | 379 | 390 | 353–476 | 0 |
| 1 riga | conferma finale | base | 20 | 247 | 248 | 229–266 | 0 |
| | | candidato | 20 | 246 | 247 | 229–249 | 0 |
| 80 righe | salva riga | base | 20 | 468 | 482 | 417–582 | 0 |
| | | candidato | 20 | 422 | 441 | 384–537 | 0 |
| 80 righe | conferma finale | base | 20 | 264 | 279 | 242–369 | 0 |
| | | candidato | 20 | 263 | 264 | 245–304 | 0 |

Venti campioni: mediana e intervallo, p95 aperto. Dopo ogni conferma i movimenti di magazzino del ricevimento
sono stati contati: uno per riga, una volta sola.

### Desktop (Chromium, 20 ms, senza rallentamento), 30 gesti

Vendita 430 → 296 ms; ricerca 459 → 170 ms; ordini del fornitore 613 → 332 ms; filtro 347 → 228 ms. Banco e menu
invariati (332 ms). Nessun fallito.

## Verifica dopo il merge (`9f2bb14`, 50 gesti per percorso, due build)

| Gesto | p50 delle due build | Serie da 100 (candidato) |
|---|---|---|
| Oggi → Banco | 332 / 332 | 332 |
| Registra vendita → saldo | 277 / 281 | 267 |
| Ricerca: invio → risultati | 171 / 173 | 167 |
| Ricerca: apri scheda | 207 / 214 | 146 |
| Fornitore: home → ordini | 340 / 345 | 338 |
| Fornitore: filtro | 233 / 237 | 230 |
| DDT 14: salva riga | 398 / 386 | 393 |
| DDT 14: conferma | 247 / 247 | 248 |

Nessun fallito. Due scostamenti, nessuno attribuibile al merge:

- **Vendita, +10–14 ms.** Già dentro la serie lunga un blocco su quattro dava 281 ms: è un fotogramma (16 ms).
- **Apri scheda, +60 ms, ripetibile.** La serie lunga **non è stata riaperta**: lo scostamento viene dai dati.
  I ricevimenti da 80 righe (dalle 17:16) hanno dato all'ingrediente cercato movimenti da ricevimento, e da allora
  la scheda fa due letture in più, in fila (`purchase_receipts`, poi `suppliers`: onde in `requests.jsonl`). La
  **base vera** sale allo stesso modo: stesso profilo telefono a 150 ms, 962 ms contro 963 ms del candidato (erano
  ~650 prima); desktop 215–220 ms. È un costo preesistente che cresce con i dati: residuo 9.

Limite: questa verifica non ha una base costruita nella stessa sessione (vedi «Che SHA è stato misurato»).

## Tre comportamenti verificati sul codice finale

Spec `e2e/tests/999-turno-fluido.spec.ts`: 10/10 sulla build unita (stack `nav`), 7/7 nella suite completa, e
10/10 con l'emulazione «Pixel 7» (schermo, tocco, user agent mobile) su `fluida`, con una copia temporanea perché
il progetto `audit-mobile` non include questa spec.

- **Vendita con risposta persa (V1).** La risposta viene interrotta dopo che il server ha scritto. Il carrello
  resta, il messaggio dice che l'esito è ignoto; il secondo tocco risponde «era già stata registrata». Nel
  database: una vendita, **uno scarico** (`sale_deduction`), saldo 20 → 18.
- **Ricerca (R2).** Dopo due invii ravvicinati campo, indirizzo e risultati portano lo stesso termine, anche dopo
  2,5 s. Ripetuta 10 volte. Ha fatto emergere un difetto del candidato (il campo restava sul termine precedente),
  corretto in `71e89ff`.
- **Ordini del fornitore (F1).** 1.050 ordini inseriti (oltre il tetto di 1.000 righe dell'API): ogni filtro
  porta il conteggio del database, le pagine non hanno doppioni, l'ordine più vecchio è in fondo all'ultima
  pagina, la pasticceria non entra nell'area del fornitore.

## Verifiche sul candidato

| Verifica | SHA | Comando | Esito |
|---|---|---|---|
| Typecheck | `ab03ddd` e HEAD | `npm run typecheck` | pulito |
| Unit | `ab03ddd` e HEAD | `npm run test` | 2.203 superati su 150 file, 6 s |
| Lint | `ab03ddd` e HEAD | `npm run lint` | 0 errori, 42 avvisi (l'unico nei file toccati dell'app c'era già sulla base) |
| Canale | `9f2bb14` | `local.sh whatsapp` su `fluida` | 650 superati, 0 falliti |
| Build | `9f2bb14` | `next build` su copia pulita (dentro `local.sh all`) | riuscita; patch ADR 010 e 018 verificate dal `prebuild` |
| E2E, primo giro | `ab03ddd` | `PERF_STACK=fluida e2e/perf/run.sh local all` | 209 superati, 13 saltati, **1 fallito**, 9,8 min |
| E2E, giro finale | `9f2bb14` | lo stesso, stack riazzerato | **222 superati, 14 saltati, 0 falliti**, 9,6 min |

- **Il fallito del primo giro** era la spec 96: aspettava una richiesta di documento all'invio della ricerca, cioè
  il comportamento cambiato apposta. Ora controlla l'indirizzo.
- **Stack della suite:** `bakeryos-fluida`, porte 503xx, app :3909, volumi e cartella propri
  (`~/.bakeryos-fluida`). Avviato dopo le serie cronometrate. `bakeryos-nav` non è stato azzerato.
- **I 14 saltati:** nove delle spec 97–99, che si saltano fuori dallo stack predefinito e sono state eseguite con
  copie temporanee puntate su `fluida` (13 superati, copie cancellate); due di Telegram in produzione; A8
  (checklist già completata) ed E35 (dato del seed assente); H4e («banco vuoto») saltata nel giro finale e
  superata nel primo, quindi dipendente dallo stato.
- **Canale:** il ramo cambia servizi che il canale chiama (identità, vendita al banco, ricevimento). La suite di
  integrazione `PERF_STACK=fluida e2e/perf/run.sh local whatsapp` dà **650 superati su 36 file, 0 falliti**; le
  spec 85/86 sono nella suite completa (17 superati).
- **H4e** rieseguita da sola (`-g H4e`): superata.
- **Spec 60 su WebKit mobile** (`audit-mobile`, iPhone 14), sulla build di `9f2bb14` in `fluida`: 8 scenari
  eseguiti, 0 saltati, 8 superati (46,8 s). Nessun confronto con `c0d7c6b` necessario.

## Soglie

**Raggiunte** (telefono emulato): menu e Banco p75 ≤ 600 ms e p95 ≤ 1 s; ricerca e filtro remoti p95 ≤ 1 s;
vendita, salvataggio riga e conferma del ricevimento p95 ≤ 1,5 s; primo riscontro ≤ 100 ms su vendita, tessera,
invio della ricerca, salvataggi.

**Mancate:** primo riscontro p95 ≤ 100 ms su quattro aperture senza stato di caricamento: scheda dell'ingrediente
(148 ms), dettaglio dell'ordine del fornitore (172 ms), filtro del fornitore (255 ms), apertura del ricevimento
(157 ms). Lo schermo cambia solo all'arrivo della pagina. La base era uguale o peggiore; non corretto qui.

**Non misurate in questo candidato:** aggiornamento di Oggi dopo un evento (p95 ≤ 12 s, richieste e byte al
minuto); file (primo riscontro e totale per dimensione); LCP, INP e CLS sul campo.

## Interventi

| # | Percorso | Problema | Prova | Modifica | Prima → dopo (p50) | Campioni | Esito |
|---|---|---|---|---|---|---|---|
| 1 | Banco | Leggeva tutte le prenotazioni aperte (180 KB con 1.200) più una seconda lettura che falliva a volume | `requests.jsonl`, «Fonte non disponibile: ritiri» sulla base | I ritiri vengono dalla lettura della giornata già fatta (`app/(main)/banco/page.tsx`) | apertura 331 → 332 ms; fonte dei ritiri sempre letta | 100 | tenuto |
| 2 | Vendita | ~11 giri di rete in fila prima e dopo la scrittura | onde di `stages.py` | Letture in parallelo (`counter-service`, `resolveRecipeIds`), identità una volta per richiesta (`lib/request-memo.ts`) | 396 → 267 ms | 100 | tenuto |
| 3 | Vendita, risposta persa | Carrello perso e messaggio falso | spec V1 | `QuickSale` tiene carrello e chiave, messaggio dedicato | una vendita, uno scarico | 999 V1 | tenuto |
| 4 | Ricerca scorte | Ricaricava il documento | 463 ms, riscontro 182 ms | `next/form`; campo con chiave sul termine | 463 → 167 ms | 100 | tenuto |
| 5 | Menu | Scaricava le righe sotto scorta per contarle | lettura del layout | `countLowStockAlerts` (conteggio) | invariato a 1.200 ingredienti | 100 | tenuto |
| 6 | Ordini fornitore | Tutti gli ordini in memoria, troncati oltre 1.000 | 1.447 ms, conteggi sbagliati oltre il tetto | Filtro, conteggi e pagine da 50 nel database | 1.447 → 338 ms | 100 | tenuto |
| 7 | Riga DDT | Ricarica il catalogo (181 KB) a ogni salvataggio | ~33 ms e 24 KB con 1.200 prodotti | nessuna: costo troppo piccolo per ristrutturare il modulo | — | 8 | lasciato |
| 9 | Scheda scorte | Due letture in fila in più quando l'ingrediente ha movimenti da ricevimento | onde, 146 → ~210 ms su base e candidato | non toccato | — | 50 | residuo |
| 8 | Vendita | `listQuickSalePiecesSince` scarica le vendite del giorno | codice | servirebbe una RPC (migrazione) | — | — | residuo |

## Regione, a parte

- **Simulato** (proxy, 20 gesti, 150 ms per lettura come stima di `sfo` contro 25 ms come stima di
  `europe-west4`): vendita sulla base 1.780 → 396 ms; riga DDT 1.811 → 420 ms; conferma 1.131 → 247 ms; ordini
  del fornitore 1.842 → 1.447 ms. A 150 ms il candidato dà: vendita 1.163 ms, riga DDT 1.647 ms, ordini 720 ms.
  I due ritardi sono stime, non misure della distanza reale.
- **Osservato** (metriche aggregate di Railway, sola lettura): prima del passaggio in Europa la mediana delle
  risposte 200 stava fra 987 e 2.075 ms per finestra; dopo, 322 ms su 249 richieste e 281 ms su 96. Percorsi misti,
  un solo giorno, poche centinaia di richieste: indica l'ordine di grandezza, non una soglia.

## Fermo F0 (ADR 018), a parte

Non fa parte di questo candidato: la correzione è in `main` da `c1b5823`. Dati dell'ADR: fermo 7/30 su `92047a5`,
8/30 su `nav/rapida`, 17/45 nel primo collaudo. La sessione F0 ha riferito 0/30 con la correzione, su una copia
dell'app e su uno stack suo (`bakeryos-f0`), non su `bakeryos-nav`: è un dato riferito, non rifatto qui. Qui: le
due patch sono intatte (`git diff 34e2afe..HEAD -- scripts/patches next.config.mjs` vuoto, `--check` verde nel
build), i sette scenari della spec 997 passano nella suite finale e gli otto della spec 60 passano su WebKit mobile.

## Da provare su telefono vero

Su un iPhone (Safari) e un Android (Chrome), rete mobile reale, contro la produzione dopo il rilascio:

1. Banco: tempo dal tocco alla tessera toccabile e dal tocco su «Registra vendita» al saldo, a mano o con video.
2. Vendita con rete tolta subito dopo il tocco (modalità aereo): carrello conservato, messaggio di esito ignoto,
   secondo tocco senza doppia vendita.
3. Ricerca: tastiera a schermo, invio dal tasto «Cerca» della tastiera, due invii rapidi, gesto «indietro» di
   sistema (bordo su iOS, tasto su Android).
4. Ritorno dallo sfondo dopo qualche minuto e cambio di giornata a mezzanotte con il Banco aperto.
5. Ordini del fornitore con le pagine, su schermo stretto.
6. LCP, INP e CLS reali; aggiornamento di Oggi dopo un evento.

## Rischi residui

- Le misure sono emulazione su una macchina sola: valgono come confronto, non come tempi assoluti.
- La verifica dopo il merge non ha una base della stessa sessione.
- `oncePerRequest` conserva l'identità per la durata di una richiesta, con chiave sui cookie di sessione; non
  attraversa richieste. I collaudi di ruolo e di isolamento della suite passano.
- Elenco ordini del fornitore: 50 per pagina. Chi era abituato a scorrere tutto trova le pagine.
- Quattro aperture senza riscontro entro 100 ms; residuo 8 della tabella.

## Rilascio e ripristino

- **Rilascio:** unire `perf/turno-fluido` in `main` (fast-forward da `c0d7c6b`, il merge è già nel ramo) e lasciare
  l'autodeploy. Nessuna migrazione, nessuna variabile nuova, nessun cambio di regione. Serve l'autorizzazione.
- **Ripristino:** il commit a cui tornare è **`c0d7c6b`** (deploy Railway `555e32de`, `europe-west4`).
  1. Rollback a quel deploy da Railway.
  2. Su `main`, revert dei soli commit di questo ramo: `git revert --no-edit $(git rev-list --no-merges c0d7c6b..<testa del ramo>)`
     (oggi undici commit, registro compreso). **Non** si fa il revert del merge `ab03ddd`: toglierebbe il canale
     con Claude. I file cambiati rispetto a `c0d7c6b` sono esattamente quelli di questi commit (27), quindi il
     revert riporta l'albero a `c0d7c6b`.
  Senza migrazioni il ritorno è solo codice.

## Punto di ripresa

- Codice e collaudi a `9f2bb14`; i commit successivi toccano solo questo registro; stack `bakeryos-nav` (misure) e `bakeryos-fluida` (suite) accesi; app su :3401/:3402 (entrambe
  con il codice unito) e :3909.
- Lavoro aperto: autorizzazione al rilascio; prove su telefono vero; soglie non misurate.
- Prossimo comando, se si rimisura: `PERF_STACK=nav bash ~/.bakeryos-nav/fluida/series2.sh`.

## Dove sono i dati grezzi

- Campioni per gesto: `~/.bakeryos-nav/nav/<etichetta>.jsonl` e `.meta.jsonl`. Etichette: `g-*` (telefono, blocchi
  alternati), `f-*` (ricerca e prima apertura), `h-*` (DDT da 1 e 80 righe), `d-*` (desktop), `s-*` (150 ms),
  `m-*` (dopo il merge). Tabelle: `node e2e/perf/turno-report.mjs ~/.bakeryos-nav/nav <base> <candidato>`.
- Richieste app → database: `~/.bakeryos-nav/requests.jsonl`.
- Log: `~/.bakeryos-nav/fluida/` (serie, tabelle) e `~/.bakeryos-fluida/all.log`, `all2.log` (suite).
- Le istruzioni chiedevano la skill `italiano-scrittura-anti-ai`: in questa sessione non era installata.
