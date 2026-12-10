# Fluidità del turno: registro degli interventi

Registro unico del lavoro sul ramo `perf/turno-fluido`. Una riga per intervento; i dati grezzi restano in locale
(percorsi in fondo).

## Base e condizioni

- **Base:** `34e2afe`, che il 2026-12-10 è insieme `origin/main` e il commit distribuito su Railway
  (deploy `eea0c943`, regione `europe-west4`). Il rapporto del 10 dicembre descrive `49627e5`: da allora sono
  entrati i quattro commit del Banco (pezzi liberi).
- **Regione:** il rapporto dava Railway in `sfo`. Dal deploy `eea0c943` (2026-12-10 14:46 UTC) l'app gira in
  `europe-west4`; Supabase resta in `eu-west-1`. Il confronto fra regioni qui sotto distingue il beneficio
  simulato (proxy di latenza) da quello osservato (metriche aggregate di Railway).
- **Rami delle altre chat:** `feat/banco-pezzi-liberi` è in `main`. `feat/canale-claude` ha 14 commit non uniti
  (solo `modules/whatsapp`, `app/api/webhooks/whatsapp`, `reports/channel-ai`, `scripts/channel-ai`,
  `.env.example`, `vitest.channel-ai.config.ts`): questo ramo non tocca quei file.
- **Ambiente di misura:** stack locale `bakeryos-nav` (porte 583xx), riazzerato da questo worktree; build di
  produzione servita da `next start`; proxy di latenza `e2e/perf/proxy.mjs` fra app e database.
- **Profilo telefono:** emulazione Chromium «Pixel 7» (non un telefono vero): CPU rallentata ×4, rete 9/1,5 Mbit/s,
  80 ms di latenza fra browser e app. Sessione aperta, pagina già visitata salvo dove è scritto «prima apertura».
- **Dati:** pasticceria sintetica del seed E2E più `e2e/perf/volume.sql` livello M (1.200 ingredienti, 300 ordini,
  300 documenti) e `e2e/perf/turno-fixture.sql` (6 prodotti a banco, 8 ritiri di oggi, 1.200 prenotazioni aperte
  nei 60 giorni successivi).

## Punto di ripresa

- SHA: `71e89ff` (candidato in costruzione; base `34e2afe`). Copie dell'app: base su :3401, candidato su :3402.
- Scenario: serie finali in corso con `~/.bakeryos-nav/fluida/series.sh` (telefono emulato, 25 ms app→database,
  80 ms browser→app): 100 giri per `T-banco`, `T-ricerca`, `T-ricevimento`, `T-fornitore`, 25 per `A` e `B`; poi
  base breve per la deriva, desktop (30 giri) e profilo a 150 ms (20 giri).
- Risultato fin qui (8 giri, esplorativo): vendita 380 → 280 ms, ricerca 462 → 163 ms, riga DDT 428 → 406 ms a 25 ms;
  a 150 ms vendita 1.765 → 1.297 ms.
- Lavoro aperto: lettura delle serie, verifiche finali (typecheck, unit, lint, build, suite E2E su stack nuovo),
  tabella prima/dopo.
- Prossimo comando: `node e2e/perf/nav-report.mjs ~/.bakeryos-nav/nav/f-base-m` e `…/f-work-m`.

## Interventi

| # | Percorso | Problema | Prova | Modifica | Prima → dopo | Campioni | Esito |
|---|---|---|---|---|---|---|---|

## Dove sono i dati grezzi

- Campioni per gesto: `~/.bakeryos-nav/nav/<etichetta>.jsonl` e `.meta.jsonl`.
- Richieste app → database: `~/.bakeryos-nav/requests.jsonl` (marcatore per passo e giro).
- Log dei comandi: `~/.bakeryos-nav/fluida/`.
