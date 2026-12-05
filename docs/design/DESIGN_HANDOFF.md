# Design handoff — redesign della console

**Branch** `design/pillar-redesign` da `9318c89` (= origin/main); **HEAD del codice `8ccdc97`**, test `40573f0`, poi
documenti. Catena completa su `bb4bca0`; su `40573f0` rifatti tsc, vitest, lint e suite. Nessun push, merge o deploy. **Esecutore** Opus 5.5 (`claude-opus-5-5`); **advisor**: lo strumento `advisor` della
sessione, che non dichiara il modello (non verificato che fosse Fable 5.2). Consumo di token per sessione non
disponibile; nessun risparmio dichiarato.

## Commit

- D0 `4e209fa` · D1 `e5743e2`, `8f3e6c0` · canale `f559602` · D2 `0f78e21`, `cbc3052`
- D3 `307ad4f`, `4ff51f4`, `5eb7daf`, `8b4a25a` · manuali e bersagli `4d1baa8`, `94ddcf6`
- Revisione 3: `858809d` (segnaposto, `cache` del canale, matrice completa), `9ed6dbe` (ricevimento, filtri,
  chiusura banco), `b9026c0` (chrome 44 px su touch), `06a6e86`, `60ec49a` (ricevimento a 1024)
- Verifica finale: `ca1e995` (fuoco nei pannelli, caricamento annunciato, rete giù nella chiusura banco, nomi
  lunghi, gerarchia dei pieni), `0b625ef` (elenco ricevimenti a capo), `dfe9d32` (nomi normali a capo a 375, casella dell'import ricette
  a 44 px), strumenti `04acd49` e `b3cfe85` (C9)
- Residui prima del rilascio:
  - 1 bozza già salvata `f01ee5f`;
  - 2 errore del DB nella chiusura banco `a465ecc`;
  - 3 dimensione del testo del browser `7463dc2`, `fe68c0f`, `1b4921c`;
  - 4 link isolati a 44 px su touch e regola della matrice `c4227c1`;
  - 5 T8 con fixture propria **e correzione del prodotto** in `ChannelProposals` (la carta confermata non sparisce
    più dopo la conferma dal sito) `e61191e`: il nome del commit, `test(telegram)`, dice solo la prima parte.
- Secondo giro sui residui 1 e 3:
  - 1 il form resta bloccato finché la bozza non è ripresa o scartata `d320d02`; H4q e date dei piani senza
    collisioni nel commit `test(design)` che segue `3182f86`;
  - 3 testo al 200 % su telefono, variante `bigtext:`, barra in basso che cresce `588ff14`, sezioni aperte e
    barra delle azioni `3182f86`.
- Terzo passo, dopo la revisione dell'advisor:
  - 3 barra in basso tra 16 e 20 px (`tabwrap:`, etichette di nuovo a 14 px a 16 px) `85eaa4c`;
  - 1 testo non ancora salvato: la pagina chiede prima di uscire (`beforeunload`) `30714e8`;
  - test e sonda `bb4bca0`: H4r, H4s, area bloccata senza controlli attivi, data del piano, emulazione touch
    e profili della barra in `bigtext.cjs`;
  - 1 senza bozza, l'avviso guarda il contenuto `8ccdc97`; test H4p, H4r e H4s con il dialogo asserito
    `40573f0`.

## Decisioni

- `primary` antracite per azione/link/selezione; marchio (`accent`) solo logo e voce attiva.
- Un pulsante pieno per modulo, uno per coda (`DESIGN_SYSTEM.md` §4); link in linea sottolineati.
- Testo operativo 17 px (in rem: segue la dimensione del testo del browser), niente < 14 px per informazioni;
  bersagli ≥ 44 px su touch, link isolati compresi (la matrice esenta solo i link dentro una frase).
- Testo del browser molto grande: variante `bigtext:` (`@media (max-width: 19.5em)`), mai attiva a 16 px su
  schermi da 320 px in su. La barra in basso ha una soglia sua, `tabwrap:` (`22.25em`): a 16 px su 320 px va su
  due righe. Etichette senza tetto (14 px a 16 px), altezza in `--tabbar-h` (`DESIGN_SYSTEM.md` §2).
- Bozza già salvata: si sceglie prima di scrivere (form disabilitato), un solo sistema di bozze. Con testo non
  ancora confermato dal server, `beforeunload` (registrato solo in quel momento).
- Spec e2e cambiati solo per i residui. Primo giro: 0 `expect` rimossi e 19 aggiunti. Secondo giro: `d320d02`
  25 righe con `expect` tolte (asserivano il comportamento vecchio della bozza, ora irraggiungibile) e 47
  aggiunte; `25e135a` 0 e 7. Terzo passo: `bb4bca0` 0 e 24; `40573f0` 0 e 4. Nessun timeout o retry esistente toccato.
  Dettaglio nel report.
  Test unitari: `access.ts` (caso `telegram_link`) e `systemErrorKind`.
- **Revocabile**: `telegram_link` in `modules/whatsapp/access.ts` («Collega la chat di prova»), coperto solo da
  test unitari. Per revocarlo: togliere il ramo e il caso in `channelCopy`.

## Revisioni dell'advisor

1. Direzione: modifiche richieste → applicate in D1/D2.
2. Pagine pilota: 4 punti bloccanti → applicati in `cbc3052`.
3. Verifica finale: matrice completa, revisione visiva D3, specifica allineata al codice → applicati nei
   commit «Revisione 3» sopra e nei documenti.
4. Residui 1 e 3, secondo giro:
   - prove rosse sulla build vecchia prima di ricostruire, e commit del residuo 1 prima del 3;
   - stati interattivi e click di prova;
   - barra a 16 px invariata;
   - registrare senza bozza non tocca la bozza non letta.
   Tutto applicato.
5. Residui 1 e 3, revisione finale:
   - emulazione touch;
   - data del piano asserita;
   - barra tra 16 e 20 px;
   - zero controlli attivi nell'area bloccata;
   - sonda «POST in volo + ricarica», che ha trovato la perdita silenziosa: corretta in `30714e8`;
   - gate e catena completa sul HEAD finale;
   - avviso dichiarato solo su Chromium.
   Tutto applicato.

## Verifiche

[`reports/design/README.md`](../../reports/design/README.md):
- **Matrice prima → dopo** su 175 coppie: contrasto 10 → 0, testo < 14 px 5774 → 0, bersagli 443 → 1,
  fuori bordo 24 → 0.
- **Matrice completa** su 360 coppie a `60ec49a`, `0b625ef` e `dfe9d32`: tutto a zero.
- **Verifica finale mirata** su `ca1e995`, `0b625ef` e `dfe9d32`, con le stesse riproduzioni sulla copia a `9318c89`:
  - tastiera, menu e dialoghi, movimento ridotto;
  - zoom reale 200 % con profilo di controllo;
  - area delle caselle e stati (caricamento, parziale, testo lungo, errore e recupero, invito, portale);
  - gerarchia dei pieni, testo troncato con i nomi del seed (C9) e richieste della home;
  - H4h e T8.
- Gli zeri valgono per i controlli implementati: non è una dichiarazione di accessibilità completa.
- **Suite**: su `ca1e995`, `0b625ef` e `dfe9d32` 175/0/2; su `e61191e`, `fe68c0f` e `1b4921c` 177/0/2; su
  `588ff14` 178/0/2; su `3182f86` due corse con un rosso ciascuna (H4p, poi H4q per un errore nel test appena
  scritto), spiegate nel report; su `25e135a` 179/0/2; **su `bb4bca0` (versione finale) 181/0/2 e, in cattura
  pulita, 175/1/2 (C1 di `994-coda-per-cause-r5`, corsa a cavallo della mezzanotte: vedi il report)**; su
  `40573f0` (alle 00:16) 168/2/2 con 11 non eseguiti, cioè T3 di `86-telegram` e C1 di `994`, entrambi
  dipendenti dalla data, e H4p, H4r e H4s verdi. Dopo l'una, i due spec: 18/0 alle 01:02 su stack nuovo, quindi i rossi cadono solo nella finestra 00:00–01:00, in cui data locale e UTC non coincidono. Una corsa per riga.
- **Gate su `bb4bca0`** (su `40573f0` rifatti tsc pulito, vitest 1253/1253, lint 0 errori e 40 avvisi):
  - tsc pulito;
  - vitest 1253/1253;
  - lint 0 errori e 40 avvisi;
  - `db/local.sh all` 46 suite SQL;
  - `local.sh whatsapp` 411/411;
  - build della copia pulita al posto di `npm run build`.
- **Residui 1 e 3, secondo giro** (dettaglio nel report, «Residui prima del rilascio»):
  - prove nuove rosse sulla build `1b4921c` prima di ricostruire: H4k, H4l, H4n, H4o, H4p; `bigtext.cjs` con
    18 asserzioni fallite;
  - su `3182f86`: verdi, `bigtext.cjs` 0 asserzioni fallite e 0 stati non provati;
  - C10, R1, C7d, R2, C6, C2, C7c, C8, C9: 9/9;
  - `zoom.cjs` a 375 con testo a 32 px: tagli 9 → 0, fuori schermo 6 → 0;
  - T8 due volte: verde e verde;
  - matrice pulita su 360 coppie: tutto a zero.
- **Terzo passo** (catena su `bb4bca0`, dettaglio nel report):
  - H4r rosso sulla build `3182f86` (nessun avviso); su `bb4bca0` verdi H4r, H4s, H4k e H4n con l'area
    bloccata;
  - `bigtext.cjs` con i profili della barra: 8 asserzioni fallite su `3182f86`, 0 su `bb4bca0`;
  - controlli 9/9; `zoom.cjs` uguale a `3182f86`; T8 verde e verde; matrice 360 coppie, tutto a zero (anche in cattura pulita).

## Limiti e controlli non eseguiti

- **Aperti** (dettaglio nel report):
  - col testo a 32 px **su desktop (1440)**: etichette del grafico di analytics e quattro voci del ricevimento
    tagliate, tra cui «Conferma e aggiorna magazzino» (6 px); usabilità non verificata;
  - traduzione degli errori di sistema solo nella chiusura del banco;
  - link a 44 px solo su touch;
  - bozze del dispositivo (`useDeviceDraft`) non toccate;
  - H4l e H4p: un rosso ciascuno in passato, **causa non spiegata**: la data doppia è solo un'ipotesi e non
    copre il sintomo di H4l. Ripetuti 15 volte ciascuno: tutti verdi;
  - link interno cliccato entro 800 ms dalla scrittura: testo perso senza avviso (sonda);
  - avviso sul testo non salvato (`beforeunload`) provato solo su Chromium desktop, con la ricarica chiesta
    dalla pagina. Non provati il pulsante del browser, la chiusura della scheda e i telefoni (Safari su iOS può
    non mostrarlo): lì restano a rischio gli ultimi secondi di testo;
  - barra del fornitore e pagine intere a 17–20 px non provate (solo la barra su `/orders`); a 16 px su 320 px
    la barra va su due righe (aspetto cambiato, dichiarato);
  - C1 di `994-coda-per-cause-r5` e T3 di `86-telegram` rossi tra le 00:00 e le 01:00, verdi alle 23:40 e alle
    01:02: confine del giorno UTC/ora locale, causa non indagata (fuori perimetro);
  - H4g fallisce se si lancia il gruppo H4 senza H4e (corsa del test con la bozza lasciata da H4b), e H6 col file
    95 da solo: test non cambiati;
  - fixture di T8 senza gestione delle proposte `applying`;
  - ridimensionamento del testo di iOS/Android non provato: `bigtext:` provato solo con la preferenza di
    Chromium;
  - col testo a 32 px su telefono le due barre occupano circa il 28 % dello schermo; a 24 px il contatore copre
    l'icona di Magazzino;
  - prova del bordo in alto e delle sezioni aperte aggiunte dopo la corsa rossa su `1b4921c`.
- `BottomSheet` senza trappola del fuoco; lettore di schermo reale non provato.
- `npm run build` nel repo non eseguito (`.env.local`); build verificata sulla copia pulita.
- Grafico vendite visto solo a zero (il seed non ha importi).
- Revisione a occhio solo sulle pagine elencate nel report.
- `/dashboard/dettaglio`, import ricette e POS hanno solo le passate meccaniche.
- Telegram live: incarico separato, non toccato.

## Verdetto

- **Completamento tecnico: sì**, per i controlli implementati e con i limiti sopra.
  - Residui 2, 4, 5: chiusi nel primo giro.
  - **Residuo 1 chiuso per la bozza già presente, non del tutto**: con una bozza già salvata non si può scrivere prima di scegliere: nell'area del form
    nessun controllo è attivo. Scarto e lettura falliti tengono la bozza e offrono un recupero. Il testo
    scritto dopo la scelta, finché il server non lo conferma, non si perde più in silenzio: la pagina chiede
    prima di uscire (H4r). Questo vale anche dopo «Continua senza bozza». Un salvataggio arrivato al server
    con la risposta in ritardo ricompare come bozza (H4s). La chiave non crea doppioni (H4q). **Resta aperto**:
    l'avviso è provato solo su Chromium desktop. Restano possibili perdite degli ultimi secondi di testo durante
    il salvataggio: sui telefoni, dove `beforeunload` può non comparire, e con un link interno cliccato entro
    800 ms (sonda: nessun avviso, niente sul server).
  - **Residuo 3 chiuso su telefono**: a 24 e 32 px su 375 in Ordini, Analytics e Ricevimento nessun controllo
    tagliato, fuori schermo o coperto, comprese conferme, annullamenti e il messaggio d'errore. Le etichette
    della barra crescono e la barra non copre la pagina. Tra 16 e 20 px la barra va a capo invece di tagliare.
    A 16 px, da 360 px in su, l'aspetto non cambia.
  - **Resta aperto** il testo a 32 px su desktop, fuori dal perimetro chiesto.
- **Approvazione visiva del proprietario: no, non ancora data.** È il passo che manca. Non le ha ancora viste:
  - le schermate in `reports/design/after/` (da `bb4bca0`);
  - il testo grande e la barra in `~/.bakeryos-e2e/residui-dopo-bb4bca0/bigtext/` (fuori dal repo).
- Nessun push, merge o deploy: la PR verso `main` va aperta solo dopo il sì del proprietario, perché il push su
  `main` deploya.

## Prossimo passo

Revisione umana delle schermate in `reports/design/after/` (da `bb4bca0`, accanto a `before/` di `9318c89`) e del
testo grande a 375 (`bigtext.cjs`, schermate fuori dal repo). Da decidere: l'azione delle card
ripetute (ordini al telefono) e «Cerca»/«Collega» passati a contornati, con la regola aggiunta in §4:
  confronto in `reports/design/gerarchia-60ec49a/` e `after/` (`ordini`, `fornitori` a 375). Poi PR verso `main` (il push su main deploya).
Telegram live resta un incarico separato.
