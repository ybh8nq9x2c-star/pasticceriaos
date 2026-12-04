# Design handoff — redesign della console

**Branch** `design/pillar-redesign` da `9318c89` (= origin/main); **HEAD del codice `3182f86`** (più un commit di
soli test e uno di documenti). Nessun push,
merge o deploy. **Esecutore** Opus 5.5 (`claude-opus-5-5`); **advisor**: lo strumento `advisor` della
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

## Decisioni

- `primary` antracite per azione/link/selezione; marchio (`accent`) solo logo e voce attiva.
- Un pulsante pieno per modulo, uno per coda (`DESIGN_SYSTEM.md` §4); link in linea sottolineati.
- Testo operativo 17 px (in rem: segue la dimensione del testo del browser), niente < 14 px per informazioni;
  bersagli ≥ 44 px su touch, link isolati compresi (la matrice esenta solo i link dentro una frase).
- Testo del browser molto grande: variante `bigtext:` (`@media (max-width: 19.5em)`), mai attiva a 16 px su
  schermi da 320 px in su; barra in basso senza tetto alle etichette, altezza in `--tabbar-h` (`DESIGN_SYSTEM.md`
  §2).
- Bozza già salvata: si sceglie prima di scrivere (form disabilitato), un solo sistema di bozze.
- Spec e2e cambiati solo per i residui: primo giro 0 `expect` rimossi e 19 aggiunti; secondo giro, in
  H4k/H4l/H4n/H4o/H4p/H4q, 25 righe con `expect` tolte (asserivano il comportamento vecchio della bozza, ora
  irraggiungibile) e 47 aggiunte. Nessun timeout o retry esistente toccato. Dettaglio nel report.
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
  scritto), spiegate nel report; **su `25e135a` (versione finale) 179/0/2**. Una corsa per riga.
- **Gate su `3182f86`** (il codice di `25e135a`, che cambia solo `e2e/tests`):
  - tsc pulito;
  - vitest 1253/1253;
  - lint 0 errori e 40 avvisi;
  - `db/local.sh all` 46 suite SQL;
  - `local.sh whatsapp` 411/411;
  - build della copia pulita al posto di `npm run build`, anche su `25e135a`.
- **Residui 1 e 3, secondo giro** (dettaglio nel report, «Residui prima del rilascio»):
  - prove nuove rosse sulla build `1b4921c` prima di ricostruire: H4k, H4l, H4n, H4o, H4p; `bigtext.cjs` con
    18 asserzioni fallite;
  - su `3182f86`: verdi, `bigtext.cjs` 0 asserzioni fallite e 0 stati non provati;
  - C10, R1, C7d, R2, C6, C2, C7c, C8, C9: 9/9;
  - `zoom.cjs` a 375 con testo a 32 px: tagli 9 → 0, fuori schermo 6 → 0;
  - T8 due volte: verde e verde;
  - matrice pulita su 360 coppie: tutto a zero.

## Limiti e controlli non eseguiti

- **Aperti** (dettaglio nel report):
  - col testo a 32 px **su desktop (1440)**: etichette del grafico di analytics e quattro voci del ricevimento
    tagliate, tra cui «Conferma e aggiorna magazzino» (6 px); usabilità non verificata;
  - traduzione degli errori di sistema solo nella chiusura del banco;
  - link a 44 px solo su touch;
  - bozze del dispositivo (`useDeviceDraft`) non toccate;
  - H4l e H4p: un rosso ciascuno in passato, causa probabile la data del piano doppia (ora esclusa dai test),
    non provata;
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
  - **Residuo 1 chiuso**: con una bozza già salvata non si può scrivere prima di scegliere, quindi non c'è
    testo da perdere. Scarto e lettura falliti tengono la bozza e offrono un recupero. Continuando senza bozza
    l'avviso dice che quello che si scrive non viene salvato. La chiave della bozza non crea doppioni (H4q).
  - **Residuo 3 chiuso su telefono**: a 24 e 32 px su 375 in Ordini, Analytics e Ricevimento nessun controllo
    tagliato, fuori schermo o coperto, comprese conferme, annullamenti e il messaggio d'errore. Le etichette
    della barra crescono e la barra non copre la pagina. A 16 px l'aspetto non cambia.
  - **Resta aperto** il testo a 32 px su desktop, fuori dal perimetro chiesto.
- **Approvazione visiva del proprietario: no, non ancora data.** È il passo che manca: le schermate in
  `reports/design/after/` (da `3182f86`) e il testo grande a 375 in `~/.bakeryos-e2e/residui-dopo-3182f86/bigtext/`
  (fuori dal repo) non sono state viste da lui.
- Nessun push, merge o deploy: la PR verso `main` va aperta solo dopo il sì del proprietario, perché il push su
  `main` deploya.

## Prossimo passo

Revisione umana delle schermate in `reports/design/after/` (da `3182f86`, accanto a `before/` di `9318c89`) e del
testo grande a 375 (`bigtext.cjs`, schermate fuori dal repo). Da decidere: l'azione delle card
ripetute (ordini al telefono) e «Cerca»/«Collega» passati a contornati, con la regola aggiunta in §4:
  confronto in `reports/design/gerarchia-60ec49a/` e `after/` (`ordini`, `fornitori` a 375). Poi PR verso `main` (il push su main deploya).
Telegram live resta un incarico separato.
