# ADR 010 — Navigazioni ed esiti di azione che non si completano: ping di React perso durante il render

**Data:** 2026-11-27 · **Stato:** **approvato dall'utente il 2026-11-27 (opzione A)**; implementato nello stesso giorno
(`scripts/patches/react-render-phase-ping.mjs`). Opzione B da pianificare · **Area:** piattaforma (Next.js / React inclusi in Next) · **Origine:** checkpoint e2e pre-V7, difetti B1 e B2
(`UX_REMEDIATION_REPORT.md`, «Fix pre-V7»)

## Contesto

Sintomi, su build di produzione (`next build && next start`), riproducibili anche con Chromium completo:

- **B1**, deterministico dalla V4: il click su una ricetta in `/recipes` resta senza effetto (la risposta RSC
  arriva, 200, la pagina resta su `/recipes`, nessun errore).
- **B2**, intermittente: dopo una server action il DB è corretto ma la UI non vede l'esito (prenotazione
  bloccata su «Salvataggio…», conferma produzione, invio ordine, conferma ricevimento).

### Causa radice (verificata con strumentazione del router e di React nella copia locale dell'app)

Concatenazione di quattro fatti, nessuno dei quali è un errore del codice dell'app:

1. **Il server Flight di React 19.2 (incluso in Next 15.5.29) rinvia gli elementi** in righe separate
   (`"$L<id>"`) quando la riga corrente supera **3200 byte** (`deferTask`, soglia fissa in
   `react-server-dom-webpack-server`). La pagina ricetta V4 aggiunge per riga il prezzo unitario e l'origine
   del prezzo: la riga della pagina supera la soglia e righe/colonne della tabella diventano righe pigre.
   Ecco perché il difetto «dipendeva dal contenuto» (togliere quei due blocchi rientrava sotto la soglia) e
   perché l'ipotesi del carattere UTF-8 spezzato era sbagliata.
2. **Durante il render React incontra una riga pigra non ancora arrivata** (`readChunk` → `pending`):
   `resolveLazy` lancia `SuspenseException` («SuspendedOnImmediate») **senza** agganciare un listener, cede
   il turno e conta di riprovare al giro dopo.
3. Nel frattempo la riga arriva e il chunk passa a **`resolved_model`** (dati arrivati, non ancora
   inizializzati). Alla ripresa `isThenableResolved` considera risolti solo `fulfilled`/`rejected`: React
   svolge lo stack e aggancia il ping (`attachPingListener` → `chunk.then(ping)`). `ReactPromise.then`
   inizializza il chunk **e chiama il ping in modo sincrono, dentro il render**.
4. `pingSuspendedRoot`, con la root già `RootSuspendedWithDelay` e dentro il render, **non registra** il ping
   (`0 === (executionContext & 2) && prepareFreshStack(...)` non fa nulla, e il ramo che aggiorna
   `workInProgressRootPingedLanes` è nell'altra alternativa); il `markRootSuspended` successivo azzera
   `root.pingedLanes`. La lane della transizione resta sospesa **per sempre**: nessuno la rischedula.

Log della copia strumentata (giro deterministico B1, estratto):

```
[RSC] readChunk suspends pending 1a
[R]   SuspendedOnImmediate -> yield 1a
[RSC] resolved 1a listeners false -> resolved_model
[R]   resume reason7 1a resolved false
[R]   ping 1a inRender true exitStatus 4
[R]   markRootSuspended … pinged 0 attemptedAll true
```

Perché solo da `/recipes`: navigando da `/dashboard` il segmento che cambia è figlio di `(main)`, che ha un
`loading.tsx` (un confine Suspense nuovo → React mostra il fallback, fa il commit e riprova con i listener di
retry). Da `/recipes` a `/recipes/[id]` il segmento che cambia non ha confine: la sospensione è «di shell» e
dipende solo dal ping perso. B2 è lo stesso meccanismo sulla transizione che applica il risultato di una
server action (lì il confine non c'è mai: la pagina è già visibile), intermittente perché dipende da quando
arrivano le righe rinviate rispetto al turno ceduto.

È un difetto noto di React: [react/react#37805](https://github.com/react/react/issues/37805),
[react/react#37830](https://github.com/react/react/issues/37830) (stesso scenario: Next 15.5, navigazione nella
stessa rotta). Secondo le segnalazioni la correzione è in React 19.3 e nelle Next 16.4.x; **Next 15.5.29 è già
l'ultima patch della 15.5** e include ancora React `19.2.0-canary-0bdb9206`. Le versioni esatte che contengono la
correzione non sono verificate sui changelog ufficiali.

Nota: il `react@19.3.1` in `package.json` **non** è quello usato dall'App Router: Next usa sempre la sua copia
in `next/dist/compiled/react*`.

## Opzioni

**A. Backport della correzione nella copia di React inclusa in Next (raccomandata come misura immediata).**
Una riga in `pingSuspendedRoot` (registrare in `workInProgressRootPingedLanes` il ping che arriva durante il
render invece di scartarlo), applicata a `next/dist/compiled/react-dom{,-experimental}/cjs/react-dom-client.production.js`
e alla build di profiling, con `patch-package` (o uno script `postinstall` equivalente) e una guardia che fa
fallire install/build se il pattern non viene trovato (cambio di versione di Next ⇒ patch da rivedere, mai
applicata in silenzio).
- Pro: correzione della causa, non del sintomo; superficie minima; reversibile; misurata (vedi sotto).
- Contro: patch su codice del framework da mantenere fino all'upgrade; va tolta quando Next include il fix.

**B. Upgrade a Next 16.4.x (React 19.3).** Corregge alla fonte. È un cambio di piattaforma major (App Router,
caching, config, Node): compete con W7 e richiede il suo ciclo di verifica. Da pianificare comunque; non è un
fix pre-V7.

**C. Confini Suspense (`loading.tsx`) sui segmenti.** Aggira B1 sulle navigazioni coperte ma **non** B2
(gli esiti delle server action non attraversano un confine nuovo) e lascia esposto ogni nuovo segmento:
nasconde il difetto, non lo corregge. **Scartata.**

**D. Rendere le pagine più piccole della soglia di 3200 byte.** Fragile e arbitraria (dipende dai dati).
**Scartata.**

## Misure (stack locale, `local.sh`, build di produzione; riproduzione in `scripts/e2e/b1-repro/`)

| Build della copia | B1: click lista → ricetta | B2: spec 90 ×5 (prenotazione, vendita) |
|---|---|---|
| `3a36fb6` (checkpoint) | 1/12 | — |
| `79d37f0` (B3) | 0/12 | — |
| `3a36fb6` + backport | **12/12** | — |
| HEAD `84f1b7b` | 20/20 | 43/43 |
| HEAD + strumentazione | 0/7 | prenotazione 0/5 (le 5 prenotazioni sono nel DB) |
| HEAD + strumentazione + backport | **3/3 e 20/20** | **43/43** |

Suite completa da zero (`local.sh all`) su HEAD, con e senza backport: 64 passati, 0 falliti, 0 non eseguiti,
2 saltati per precondizioni del seed.

**Lettura:** su HEAD il difetto non si vede più perché il commit B4 (label dei form, nessun legame con React) ha
spostato i tempi del client in modo favorevole: il payload del server è identico byte per byte (19.982 byte,
stessi riferimenti ai chunk). Basta un cambiamento di tempi qualsiasi (qui: qualche `console.log`) per riavere il
blocco deterministico, e su un telefono lento o una rete lenta i tempi sono diversi da quelli del laboratorio. Il
difetto è **latente**, non corretto: senza una decisione su questo ADR la suite verde non lo esclude.
Con il backport l'evento che causa il blocco avviene ancora (`ping … inRender true`) ma viene registrato: la
navigazione e l'esito dell'azione arrivano.

Test di regressione: un test per tempi (ripetere la navigazione in e2e) non prova nulla in modo affidabile. Con
l'opzione A il presidio è (1) la guardia sul pattern della patch e (2) un test che verifica che la copia di
`react-dom` inclusa in Next contenga la riga corretta; la riproduzione deterministica resta in
`scripts/e2e/b1-repro/`.

## Decisione

**Opzione A, approvata dall'utente il 2026-11-27.** Opzione B resta da pianificare con l'upgrade di piattaforma.

### Implementazione

- **Patch.** `scripts/patches/react-render-phase-ping.mjs` è uno script del repo, scelto al posto di `patch-package` per
  non aggiungere una dipendenza.
  - Corregge `pingSuspendedRoot` nei **10 file** di `next/dist/compiled/react-dom{,-experimental}/cjs`
    (production, profiling, development, unstable_testing).
  - Durante il render il ping viene registrato in `workInProgressRootPingedLanes`. Fuori dal render resta il
    `prepareFreshStack` di prima.
  - Ogni riga corretta porta il marcatore `/* bakeryos ADR-010: ping in render registrato */`.
- **Applicazione.** Avviene in `postinstall`, quindi a ogni `npm ci` / `npm install`, compreso il build Nixpacks su
  Railway.
  - Lo script è idempotente.
  - **Guardie:** versione di Next esatta (`15.5.29`); ogni file deve contenere il codice difettoso o il marcatore una
    sola volta; il numero di file deve essere quello atteso. In ogni altro caso esce con errore e non salta niente in
    silenzio.
- **Presìdi.**
  - `prebuild` esegue `--check`: `npm run build` fallisce se la correzione manca, per esempio con
    `npm ci --ignore-scripts`.
  - `lib/__tests__/react-render-phase-ping.test.ts` verifica la trasformazione e controlla `node_modules`.
- **Cache webpack.** La cache valuta `node_modules` per *versione* del pacchetto, non per contenuto: con la
  stessa Next 15.5.29 una cache costruita prima della patch avrebbe servito il React difettoso. È stato osservato
  sulla copia locale: `node_modules` corretto, bundle con il codice vecchio.
  - `next.config.mjs` aggiunge a `config.cache.version` un'impronta sha256 dei file react-dom inclusi in Next.
  - Verificato: con la cache vecchia presente, la build successiva ricompila e i bundle cambiano.
  - `scripts/e2e/local.sh app` costruisce comunque sempre da zero.
- **Riproduzione.** `--revert <copia>` ripristina il codice difettoso **solo su una copia** e rifiuta il repo. Lo usa
  `scripts/e2e/b1-repro` (`B1_REPRO=instrument+unfixed`) per dimostrare che è questa riga a correggere B1/B2.
- **Rimozione.** Quando Next viene aggiornato, la guardia di versione fa fallire l'install. A quel punto: se la nuova
  versione include la correzione di React, si toglie lo script con i suoi agganci `postinstall` e `prebuild` e il
  test; altrimenti si aggiornano i pattern.
