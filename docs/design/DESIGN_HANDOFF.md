# Design handoff — redesign della console

**Branch** `design/pillar-redesign` da `9318c89` (= origin/main). Nessun push, merge o deploy.
**Esecutore**: Opus 5.5 (`claude-opus-5-5`). **Advisor**: lo strumento `advisor` della sessione, che non
dichiara il proprio modello: non è stato verificato che fosse Fable 5.2. Consumo di token non disponibile.

## Commit

| Commit | Contenuto |
|---|---|
| `4e209fa` | D0: cattura prima/dopo, brief e specifica in bozza |
| `e5743e2` | D1: token, tipografia, Button/Badge/Card/PageHeader, sidebar, topbar, schede, link |
| `8f3e6c0` | ignora gli output di Playwright della cattura |
| `f559602` | canale in sidebar e menu «Altro»; `telegram_link` (**revocabile**, vedi sotto) |
| `0f78e21`, `cbc3052` | D2: Oggi, Magazzino (lista, documento, ricevimento), Analisi; correzioni dopo revisione |
| `307ad4f`, `4ff51f4`, `5eb7daf`, `8b4a25a` | D3: passate meccaniche, pulsanti/campi ≥ 44 px, filtri, tabelle, autenticazione |
| `4d1baa8`, `94ddcf6` | manuali; ultimi bersagli (origine del prezzo, menu «Altro») |
| `858809d` | segnaposto a contrasto pieno; stato del canale letto una volta per richiesta (`cache`); matrice completa nella cattura |
| `9ed6dbe` | revisione visiva D3: etichetta del ricevimento a capo davvero, filtri uniformi (`aria-pressed`), chiusura banco allineata; controllo del testo che esce dal controllo |

## Decisioni

- `primary` antracite per azione/link/selezione; marchio (`accent`) solo logo e voce attiva; `todo` per «Da fare».
- Un pulsante pieno per modulo o riquadro, uno per coda (vedi `DESIGN_SYSTEM.md` §4); link in linea sottolineati, con icona no.
- Testo operativo 17 px, niente < 14 px per informazioni; bersagli ≥ 44 px su touch (`coarse:`/`fine:`).
- Nessuno spec e2e toccato (asserzioni e selettori invariati); aggiornato solo il test unitario di `access.ts` per `telegram_link`.
- **Revocabile**: `telegram_link` in `modules/whatsapp/access.ts` («Collega la chat di prova» se il banco
  Telegram è attivo, WhatsApp non configurato e lo stato è stato letto). Coperto solo da test unitari: nello
  stack e2e WhatsApp è configurato, quindi non compare mai. Per revocarlo: togliere il ramo e il caso in
  `channelCopy`.

## Revisioni dell'advisor

| # | Su | Esito | Seguito |
|---|---|---|---|
| 1 | direzione (D0–D1) | modifiche richieste | applicate in D1/D2 |
| 2 | pagine pilota (D2) | 4 punti bloccanti | applicati in `cbc3052` |
| 3 | verifica finale (D4) | matrice completa, revisione visiva D3, specifica allineata al codice | applicati in `858809d`, `9ed6dbe` e nei documenti |

## Verifiche

Vedi [`reports/design/README.md`](../../reports/design/README.md): suite completa 175/0/2 su HEAD del codice;
matrice su 175 coppie (contrasto 10 → 0, testo < 14 px 5774 → 0, bersagli 443 → 1 poi corretto, fuori bordo
24 → 0); gesti invariati sui tre percorsi della home; tastiera, zoom 200 %, movimento ridotto, dialoghi.

## Limiti e controlli non eseguiti

- `npm run build` nel repo non eseguito (caricherebbe `.env.local`); verificata la build della copia pulita.
- Grafico vendite visto solo con valori a zero (il seed non ha vendite con importo): resa con barre non vista.
- La cattura non apre menu e dialoghi: verificati a mano solo menu «Altro» e conferma di annullo.
- Lettore di schermo reale non provato; controllati solo nomi, ruoli e fuoco via DOM.
- Pagine fuori elenco (es. `/dashboard/dettaglio`, wizard d'importazione ricette, POS) hanno solo le passate
  meccaniche, senza revisione visiva.
- +2 richieste Supabase per pagina (stato del canale nel layout), in parallelo.

## Prossimo passo

Revisione umana delle schermate in `reports/design/after/`, poi PR verso `main` (il push su main deploya).
