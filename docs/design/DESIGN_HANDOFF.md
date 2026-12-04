# Design handoff — redesign della console

**Branch** `design/pillar-redesign` da `9318c89` (= origin/main); **HEAD del codice `1b4921c`**. Nessun push,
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
  - 5 T8 con fixture propria ed esito visibile `e61191e`.

## Decisioni

- `primary` antracite per azione/link/selezione; marchio (`accent`) solo logo e voce attiva.
- Un pulsante pieno per modulo, uno per coda (`DESIGN_SYSTEM.md` §4); link in linea sottolineati.
- Testo operativo 17 px (in rem: segue la dimensione del testo del browser), niente < 14 px per informazioni;
  bersagli ≥ 44 px su touch, link isolati compresi (la matrice esenta solo i link dentro una frase).
- Spec e2e cambiati solo per i residui (diff su `e2e/tests` e `e2e/helpers` rispetto a `9318c89`):
  - 0 `expect` rimossi, 19 aggiunti;
  - nessun timeout o retry esistente toccato;
  - attesa di `data-draft-state` in `freshPlan`;
  - fixture di T8.
  Test unitari: `access.ts` (caso `telegram_link`) e `systemErrorKind`.
- **Revocabile**: `telegram_link` in `modules/whatsapp/access.ts` («Collega la chat di prova»), coperto solo da
  test unitari. Per revocarlo: togliere il ramo e il caso in `channelCopy`.

## Revisioni dell'advisor

1. Direzione: modifiche richieste → applicate in D1/D2.
2. Pagine pilota: 4 punti bloccanti → applicati in `cbc3052`.
3. Verifica finale: matrice completa, revisione visiva D3, specifica allineata al codice → applicati nei
   commit «Revisione 3» sopra e nei documenti.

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
- **Suite**: su `ca1e995`, `0b625ef` e `dfe9d32` 175/0/2; su `e61191e`, `fe68c0f` e `1b4921c` 177/0/2; una corsa
  ciascuna.
- **Gate su `1b4921c`**:
  - tsc pulito;
  - vitest 1253/1253;
  - lint 0 errori e 40 avvisi;
  - `db/local.sh all` 46 suite SQL;
  - `local.sh whatsapp` 411/411;
  - build della copia pulita.
- **Residui** (sezione dedicata del report, riproduzione prima e dopo):
  - C10 bozza;
  - R1 (H4h);
  - C7d;
  - `zoom.cjs` (testo 20/24/32 px e zoom 200 %);
  - matrice con la regola nuova: bersagli 114 → 0, sonda 200/200;
  - T8 due volte sullo stesso DB: verde e verde;
  - R2: esito mai sparito, 6/6.

## Limiti e controlli non eseguiti

- **Aperti dopo i residui** (dettaglio in «Residui prima del rilascio», nel report):
  - testo scritto in una pagina con una bozza già salvata, prima di scegliere: ora avvisato, ma perso alla
    ricarica;
  - traduzione degli errori di sistema solo nella chiusura del banco (le altre azioni possono ancora
    mostrare un testo di Postgres);
  - con il testo al 200 % su telefono: schede degli ordini, analytics e ricevimento con tagli o elementi
    fuori schermo (a 24 px nessuno);
  - etichette della barra in basso ferme a 14 px, non crescono (eccezione dichiarata);
  - titolo della barra in alto troncato a 375 col testo grande (anche prima);
  - import ricette senza test della nuova gestione della bozza;
  - link a 44 px solo su touch (col mouse restano alti come il testo);
  - H4l rosso una volta, causa sconosciuta;
  - bozze del dispositivo (`useDeviceDraft`) con lo stesso schema, non verificate;
  - fixture di T8 senza gestione delle proposte `applying`;
  - ridimensionamento del testo di iOS/Android non provato.
- `BottomSheet` senza trappola del fuoco; lettore di schermo reale non provato.
- `npm run build` nel repo non eseguito (`.env.local`); build verificata sulla copia pulita.
- Grafico vendite visto solo a zero (il seed non ha importi).
- Revisione a occhio solo sulle pagine elencate nel report.
- `/dashboard/dettaglio`, import ricette e POS hanno solo le passate meccaniche.
- Telegram live: incarico separato, non toccato.

## Verdetto

**Rilasciabile dopo la revisione visiva del proprietario, che resta il passo che manca.**
- I residui 2, 4 e 5 sono risolti; l'1 e il 3 **in parte**. Ciascuno ha riproduzione prima e dopo, sullo
  stesso stack e lo stesso seed.
  - 1: il testo scritto prima di scegliere ora è avvisato, ma si perde alla ricarica.
  - 3: il testo cresce e a 24 px regge, ma a 32 px su telefono restano tagli e controlli fuori schermo, non
    provati al tocco.
- Tutti i gate del repository sono verdi su `1b4921c`, con la build della copia pulita al posto di
  `npm run build`.
- A 16 px l'aspetto non cambia (token rem = px/16), salvo i link isolati più alti su touch.
- Secondo me i limiti sopra non bloccano il rilascio, ma vanno decisi e tracciati:
  - la bozza salvata non viene mai sovrascritta, e chi scrive prima di scegliere ora è avvisato;
  - con il testo al 200 % su telefono prima il testo non cresceva affatto;
  - restano casi da sistemare, nessuno con dati sbagliati.
- Nessun push, merge o deploy: la PR verso `main` va aperta solo dopo il sì del proprietario, perché il
  push su `main` deploya.

## Prossimo passo

Revisione umana delle schermate in `reports/design/after/` (da `1b4921c`, accanto a `before/` di `9318c89`). Da decidere: l'azione delle card
ripetute (ordini al telefono) e «Cerca»/«Collega» passati a contornati, con la regola aggiunta in §4:
  confronto in `reports/design/gerarchia-60ec49a/` e `after/` (`ordini`, `fornitori` a 375). Poi PR verso `main` (il push su main deploya).
Telegram live resta un incarico separato.
