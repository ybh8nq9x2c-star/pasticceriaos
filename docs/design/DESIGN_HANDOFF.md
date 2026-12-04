# Design handoff — redesign della console

**Branch** `design/pillar-redesign` da `9318c89` (= origin/main); **HEAD del codice `60ec49a`**. Nessun push,
merge o deploy. **Esecutore** Opus 5.5 (`claude-opus-5-5`); **advisor**: lo strumento `advisor` della
sessione, che non dichiara il modello (non verificato che fosse Fable 5.2). Consumo di token per sessione non
disponibile; nessun risparmio dichiarato.

## Commit

- D0 `4e209fa` · D1 `e5743e2`, `8f3e6c0` · canale `f559602` · D2 `0f78e21`, `cbc3052`
- D3 `307ad4f`, `4ff51f4`, `5eb7daf`, `8b4a25a` · manuali e bersagli `4d1baa8`, `94ddcf6`
- Revisione 3: `858809d` (segnaposto, `cache` del canale, matrice completa), `9ed6dbe` (ricevimento, filtri,
  chiusura banco), `b9026c0` (chrome 44 px su touch), `06a6e86`, `60ec49a` (ricevimento a 1024)

## Decisioni

- `primary` antracite per azione/link/selezione; marchio (`accent`) solo logo e voce attiva.
- Un pulsante pieno per modulo, uno per coda (`DESIGN_SYSTEM.md` §4); link in linea sottolineati.
- Testo operativo 17 px, niente < 14 px per informazioni; bersagli ≥ 44 px su touch.
- Spec e2e invariati; aggiornato solo il test unitario di `access.ts`.
- **Revocabile**: `telegram_link` in `modules/whatsapp/access.ts` («Collega la chat di prova»), coperto solo da
  test unitari. Per revocarlo: togliere il ramo e il caso in `channelCopy`.

## Revisioni dell'advisor

1. Direzione: modifiche richieste → applicate in D1/D2.
2. Pagine pilota: 4 punti bloccanti → applicati in `cbc3052`.
3. Verifica finale: matrice completa, revisione visiva D3, specifica allineata al codice → applicati nei
   commit «Revisione 3» sopra e nei documenti.

## Verifiche

[`reports/design/README.md`](../../reports/design/README.md): matrice prima → dopo su 175 coppie (contrasto
10 → 0, testo < 14 px 5774 → 0, bersagli 443 → 1, fuori bordo 24 → 0); matrice completa a `60ec49a` su 360
coppie, tutta a zero (bersaglio residuo compreso); gesti e controlli d'interazione su `94ddcf6`, non rieseguiti.
Suite: su `06a6e86` due corse su tre con un rosso intermittente ciascuna (T8 `86-telegram` in un componente non
toccato, già intermittente; H4h `95` in un modulo con soli cambi di classi, causa non provata), la terza 175/0/2; su `60ec49a` 175/0/2.
tsc pulito, vitest 1249/1249, lint 0 errori.

## Limiti e controlli non eseguiti

- `npm run build` nel repo non eseguito (`.env.local`); build verificata sulla copia pulita.
- Grafico vendite visto solo a zero (il seed non ha importi).
- Menu e dialoghi verificati a mano solo per «Altro» e conferma di annullo; lettore di schermo reale non provato.
- Stati non catturati: caricamento, dati parziali, testo lungo, errore e recupero.
- Portale e invito validi non catturati (solo link non validi, accesso, registrazione).
- Revisione a occhio solo sulle pagine elencate nel report; `/dashboard/dettaglio`, import ricette e POS hanno
  solo le passate meccaniche.
- Richieste Supabase per pagina (+2 a `8b4a25a`) non rimisurate dopo `cache`.

## Prossimo passo

Revisione umana delle schermate in `reports/design/after/`, poi PR verso `main` (il push su main deploya).
