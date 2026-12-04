# Design handoff — redesign della console

**Branch** `design/pillar-redesign` da `9318c89` (= origin/main); **HEAD del codice `0b625ef`**. Nessun push,
merge o deploy. **Esecutore** Opus 5.5 (`claude-opus-5-5`); **advisor**: lo strumento `advisor` della
sessione, che non dichiara il modello (non verificato che fosse Fable 5.2). Consumo di token per sessione non
disponibile; nessun risparmio dichiarato.

## Commit

- D0 `4e209fa` · D1 `e5743e2`, `8f3e6c0` · canale `f559602` · D2 `0f78e21`, `cbc3052`
- D3 `307ad4f`, `4ff51f4`, `5eb7daf`, `8b4a25a` · manuali e bersagli `4d1baa8`, `94ddcf6`
- Revisione 3: `858809d` (segnaposto, `cache` del canale, matrice completa), `9ed6dbe` (ricevimento, filtri,
  chiusura banco), `b9026c0` (chrome 44 px su touch), `06a6e86`, `60ec49a` (ricevimento a 1024)
- Verifica finale: `ca1e995` (fuoco nei pannelli, caricamento annunciato, rete giù nella chiusura banco, nomi
  lunghi, gerarchia dei pieni), `0b625ef` (elenco ricevimenti a capo), strumenti `04acd49`

## Decisioni

- `primary` antracite per azione/link/selezione; marchio (`accent`) solo logo e voce attiva.
- Un pulsante pieno per modulo, uno per coda (`DESIGN_SYSTEM.md` §4); link in linea sottolineati.
- Testo operativo 17 px, niente < 14 px per informazioni; bersagli ≥ 44 px su touch.
- Spec e2e invariati (`git diff 9318c89 -- e2e/tests e2e/helpers` vuoto); aggiornato solo il test unitario di
  `access.ts`, per il nuovo caso `telegram_link`.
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
- **Matrice completa** su 360 coppie a `60ec49a` e di nuovo a `0b625ef`: tutto a zero.
- **Verifica finale mirata** su `ca1e995`/`0b625ef`, con le stesse riproduzioni sulla copia a `9318c89`:
  - tastiera, menu e dialoghi, movimento ridotto;
  - zoom reale 200 % con profilo di controllo;
  - area delle caselle e stati (caricamento, parziale, testo lungo, errore e recupero, invito, portale);
  - gerarchia dei pieni e richieste della home;
  - H4h e T8.
- Gli zeri valgono per i controlli implementati: non è una dichiarazione di accessibilità completa.
- **Suite**: su `ca1e995` 175/0/2; su `0b625ef` 175/0/2; una corsa ciascuna.
- **Gate**: tsc pulito, vitest 1249/1249, lint 0 errori.

## Limiti e controlli non eseguiti

- **Difetti aperti, presenti anche a `9318c89`**, documentati con la riproduzione:
  - T8: l'esito della conferma dal sito resta a schermo meno di 70 ms;
  - H4h: `freshPlan` non aspetta il banner della bozza;
  - messaggio tecnico del database nella chiusura del banco;
  - preferenza dei caratteri del browser ignorata (token in px);
  - nomi dei fornitori troncati negli elenchi a 375.
- `BottomSheet` senza trappola del fuoco; lettore di schermo reale non provato.
- `npm run build` nel repo non eseguito (`.env.local`); build verificata sulla copia pulita.
- Grafico vendite visto solo a zero (il seed non ha importi).
- Revisione a occhio solo sulle pagine elencate nel report.
- `/dashboard/dettaglio`, import ricette e POS hanno solo le passate meccaniche.

## Verdetto

**Pronto per revisione visiva del proprietario.** L'unico difetto introdotto dal redesign trovato nella verifica
finale (dettagli dell'elenco ricevimenti troncati a 375) è corretto in `0b625ef`. I difetti aperti sopra sono
presenti anche a `9318c89` (riproduzione sulla copia di base; il messaggio del database dal codice
invariato dell'azione) e non toccano l'aspetto da rivedere.

## Prossimo passo

Revisione umana delle schermate in `reports/design/after/`, poi PR verso `main` (il push su main deploya).
T8 (esito della conferma dal sito) e la pulizia di H4h vanno trattati a parte.
