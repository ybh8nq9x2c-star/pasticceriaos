# Design handoff — redesign della console

**Branch** `design/pillar-redesign` da `9318c89` (= origin/main); **HEAD del codice `dfe9d32`**. Nessun push,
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

## Decisioni

- `primary` antracite per azione/link/selezione; marchio (`accent`) solo logo e voce attiva.
- Un pulsante pieno per modulo, uno per coda (`DESIGN_SYSTEM.md` §4); link in linea sottolineati.
- Testo operativo 17 px, niente < 14 px per informazioni; bersagli ≥ 44 px su touch (la matrice esenta i link
  in linea, anche quelli isolati: vedi i limiti).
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
- **Matrice completa** su 360 coppie a `60ec49a`, `0b625ef` e `dfe9d32`: tutto a zero.
- **Verifica finale mirata** su `ca1e995`, `0b625ef` e `dfe9d32`, con le stesse riproduzioni sulla copia a `9318c89`:
  - tastiera, menu e dialoghi, movimento ridotto;
  - zoom reale 200 % con profilo di controllo;
  - area delle caselle e stati (caricamento, parziale, testo lungo, errore e recupero, invito, portale);
  - gerarchia dei pieni, testo troncato con i nomi del seed (C9) e richieste della home;
  - H4h e T8.
- Gli zeri valgono per i controlli implementati: non è una dichiarazione di accessibilità completa.
- **Suite**: su `ca1e995`, `0b625ef` e `dfe9d32` 175/0/2; una corsa ciascuna.
- **Gate** (ripetuti su `dfe9d32`): tsc pulito, vitest 1249/1249, lint 0 errori e 40 avvisi.

## Limiti e controlli non eseguiti

- **Difetti aperti, presenti anche a `9318c89`**, documentati con la riproduzione:
  - T8: l'esito della conferma dal sito resta a schermo meno di 70 ms;
  - H4h: `freshPlan` non aspetta il banner della bozza;
  - messaggio tecnico del database nella chiusura del banco;
  - preferenza dei caratteri del browser ignorata (token in px);
  - bersagli piccoli non contati: 17 link «Modifica» isolati di 57×17 in `/ingredients` a 375, esentati dalla
    matrice come link in linea (stesso numero a `9318c89`; eccezione di spaziatura di WCAG 2.5.8 non verificata).
- `BottomSheet` senza trappola del fuoco; lettore di schermo reale non provato.
- `npm run build` nel repo non eseguito (`.env.local`); build verificata sulla copia pulita.
- Grafico vendite visto solo a zero (il seed non ha importi).
- Revisione a occhio solo sulle pagine elencate nel report.
- `/dashboard/dettaglio`, import ricette e POS hanno solo le passate meccaniche.

## Verdetto

**Pronto per revisione visiva del proprietario.** I difetti introdotti o aggravati dal redesign trovati nella
verifica finale sono della stessa famiglia, testo troncato a 375 col corpo a 17 px: dettagli dell'elenco
ricevimenti (`0b625ef`) e fornitori, email, note del piano, ingredienti, clienti e titolo della barra mobile
(`dfe9d32`; C9 da 13 troncature in 7 pagine a 0 su 46 coppie). I difetti aperti sopra sono
presenti anche a `9318c89` (riproduzione sulla copia di base; il messaggio del database dal codice
invariato dell'azione) e non toccano l'aspetto da rivedere.

## Prossimo passo

Revisione umana delle schermate in `reports/design/after/` (da `dfe9d32`, accanto a `before/` di `9318c89`). Da decidere: l'azione delle card
ripetute (ordini al telefono) e «Cerca»/«Collega» passati a contornati, con la regola aggiunta in §4:
  confronto in `reports/design/gerarchia-60ec49a/` e `after/` (`ordini`, `fornitori` a 375). Poi PR verso `main` (il push su main deploya).
T8 (esito della conferma dal sito) e la pulizia di H4h vanno trattati a parte.
