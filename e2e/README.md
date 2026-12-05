# e2e — runbook Playwright

Suite E2E "giornata operativa" pasticceria ↔ fornitore. È **stateful**: crea
ingredienti, ricette, ordini, ricevimenti e movimenti di magazzino **reali**
nell'ambiente su cui gira.

> ⛔ **Mai contro la produzione.** Solo `localhost` o uno staging dedicato con
> account di test. Non esiste un URL predefinito: senza `BAKERYOS_E2E_BASE_URL`
> la config si ferma subito (W0).

## 0. Percorso consigliato: stack Supabase locale (`scripts/e2e/local.sh`)

Un comando, da zero, tutto sulla macchina (Docker), nessun progetto cloud:

```bash
bash scripts/e2e/local.sh all
```

| Passo | Cosa fa |
|---|---|
| `stack` | stack Supabase **nuovo** (volumi azzerati) in `~/.bakeryos-e2e/stack`: auth, PostgREST, storage, mailpit; catena **reale** `migrations_v2/CHAIN` (001→071, 017 esclusa) **senza** il bootstrap di test; job pg_cron senza target esterni (071: `scheduled_job_targets.url = null`); verifica del bucket `commercial-documents` |
| `seed` | genera `.env.e2e.local` (URL/chiavi dello stack, segreti e password sintetiche, ignorato da git) e crea utenti, organizzazioni, collegamento marketplace (anche della pasticceria Telegram) e catalogo fornitore (`scripts/e2e/seed.ts`, via API con RLS reale) |
| `app` | copia l'app in `~/.bakeryos-e2e/app` **senza nessun `.env*`** e fa `next build && next start` su `:3000` con le sole variabili di `.env.e2e.local` |
| `test [args]` | Playwright contro `http://localhost:3000` (es. `test tests/40-faseD-ricezione.spec.ts`) |
| `status` / `down` | stato; ferma app e stack (volumi eliminati) |

Ogni passo **rifiuta di partire** se `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_APP_URL` o
`BAKERYOS_E2E_BASE_URL` non sono `localhost`/`127.0.0.1`. `.env.local` non viene mai letto: Next.js lo
caricherebbe dalla cartella del progetto, per questo l'app gira da una copia.
Email: l'invio ordini senza `ORDER_DISPATCH_WEBHOOK_URL` ricade sul canale «manuale» (nessuna email);
le email di GoTrue finiscono in mailpit (`http://127.0.0.1:54324`). Requisiti: Docker, Supabase CLI
(`brew install supabase/tap/supabase`), Node 22 (`brew install node@22`). Le immagini si scaricano da
Docker Hub (`SUPABASE_INTERNAL_IMAGE_REGISTRY=docker.io`, sovrascrivibile).

## 1. Prerequisiti

- Node 22 (`.nvmrc` nella root dell'app).
- Un ambiente target **non di produzione** raggiungibile:
  - locale: `npm run build && npm start` (o `npm run dev`) nella root dell'app,
    con un `.env.local` che punta a un progetto Supabase di **test**;
  - oppure uno staging con il proprio progetto Supabase.
- Due account di test sull'ambiente target, già con organizzazione:
  - una **pasticceria** (`account_type = customer`, home `/dashboard`);
  - un **fornitore** (`account_type = supplier`, home `/supplier`).
- La suite ha un proprio `package.json`: non tocca i `node_modules` dell'app.

## 2. Variabili d'ambiente (tutte obbligatorie)

| Variabile | Contenuto |
|---|---|
| `BAKERYOS_E2E_BASE_URL` | URL dell'ambiente target, es. `http://localhost:3000` o l'URL dello staging. **Mai prod.** |
| `E2E_BAKERY_EMAIL` | email dell'account pasticceria di test |
| `E2E_BAKERY_PASSWORD` | password dell'account pasticceria di test |
| `E2E_SUPPLIER_EMAIL` | email dell'account fornitore di test |
| `E2E_SUPPLIER_PASSWORD` | password dell'account fornitore di test |

Le credenziali **non** stanno nel repo (`e2e/helpers/accounts.ts` fa fail-fast se
ne manca una). Passale da shell, da un secret store o da un file locale
ignorato da git (`.env.*` e `*.secrets` sono in `.gitignore`), per esempio:

```bash
set -a; source ~/bakeryos-e2e.secrets; set +a
```

## 3. Esecuzione

```bash
cd e2e
npm ci
npx playwright install chromium
```

```bash
npm run test:list    # elenca i test: verifica config ed env senza aprire il browser
```

```bash
npm test             # tutta la suite (setup → desktop → mobile)
```

```bash
npm run report       # apre l'ultimo report HTML
```

Gli script girano con `--config=../playwright.config.ts` e
`NODE_PATH=./node_modules`, perché la config sta nella root dell'app ma
`@playwright/test` è installato solo qui.

Per un solo file: `npm test -- tests/90-sales-area.spec.ts`.

## 4. Cosa gira

| Progetto | File | Contenuto |
|---|---|---|
| `setup` | `00-auth.setup.ts` | login dei due account, salva gli auth state in `e2e/.auth/` (ignorato da git) |
| `audit-desktop` | `10`–`50`, `70` | giornata operativa: setup pasticceria, pianificazione, fornitore, ricezione, produzione, robustezza |
| `audit-desktop` | `80-goods-receipts` | import DDT, riga non riconosciuta, discrepanza, ricevimento libero lato fornitore |
| `audit-desktop` | `85-whatsapp` | canale WhatsApp (ADR 014): challenge e firma del webhook, collegamento da Impostazioni, messaggio → conferma → ricetta nel sito, divieti, vocale, scollegamento. **Solo stack locale**: Graph e OpenCode sono due server finti avviati dalla spec (porte 4791/4792); senza le variabili `E2E_WHATSAPP_*` la spec si salta |
| `audit-desktop` | `86-telegram` | Telegram come banco di prova dello stesso motore: segreto del webhook, chat non collegata senza dati, «Del burro ne aspettavo dieci chili, ne sono arrivati otto» → riepilogo → tap → 8 kg nel magazzino e 2 kg di residuo sull'ordine nel sito, secondo tap senza doppio carico, testo con refusi, DDT fotografato con quantità illeggibile, divieti, e (T7) ordine a un fornitore **collegato a BakeryOs**: riepilogo con voci e prezzi del suo catalogo → tap → ordine in attesa sul sito del fornitore, secondo tap senza doppio ordine, annullo dalla chat; (T9) DDT fotografato → «merce arrivata» → due scelte (collegamento incerto, unità non convertibile) → **una** conferma → prodotto nuovo con 40 kg nel magazzino e, nella pagina del ricevimento, ciò che riporta il documento, la provenienza e la riga rimasta aperta. **Solo stack locale**: l'API di Telegram e OpenCode sono due server finti avviati dalla spec (porte 4793/4792); senza le variabili `E2E_TELEGRAM_*` la spec si salta |
| `audit-desktop` | `88-persone-accessi` | Persone e accessi (ADR 016), sette prove in serie: il titolare crea un invito (link visibile una sola volta); un altro account e chi non ha sessione non vedono nulla; la persona invitata accede con il **proprio** account, l'onboarding le ripropone l'invito, accetta, il link non si riusa; non vede la gestione del team, collega la **propria** chat Telegram con un codice e legge i dati; il titolare la vede con ruolo e collegamento, la declassa (la chat rifiuta la scrittura), le chiude il collegamento (si ricollega da sé), la rimuove (nessun dato in chat, niente pasticceria nel sito, il vecchio invito non la fa rientrare); un invito annullato non si accetta. **Solo stack locale**: pasticceria dedicata del seed («Pasticceria Squadra E2E»), l'invito è il link mostrato al titolare (nessuna email), Telegram e OpenCode simulati (porte 4793/4792); senza le variabili `E2E_TEAM_*` la spec si salta |
| `audit-desktop` | `87-home-mattina` | La home del mattino («Oggi»), sei prove: piano comunicato in chat che compare sulla home **già aperta** senza ricaricare, e consegna duplicata che non lo raddoppia; vocale con ieri e oggi → nel piano solo oggi; foto con quantità illeggibile → chiarimento, nulla nei dati; costo ingredienti previsto (36 € per tre infornate da 12 €, «Manca il prezzo del burro», subtotale dichiarato, dettaglio e andamento con storico confrontabile, ritorno a Oggi); fonte non disponibile o analisi lenta (vista rallentata di 3 s) con piano e attività utilizzabili; telefono, tastiera, permessi e isolamento. **Solo stack locale** (fixture in `helpers/home-fixtures.ts`, chat simulata in `helpers/telegram-sim.ts`); altrove si salta |
| `audit-desktop` | `90-sales-area` | hub vendite, ordini cliente, wizard POS, inbox, redirect legacy |
| `audit-mobile` | `60-faseF-mobile` | flussi chiave su iPhone 14 |

`workers: 1` e `retries: 0` sono voluti: un retry duplicherebbe dati reali.
I file girano in ordine e i successivi usano i dati creati dai precedenti.
Su un ambiente già usato la suite è tollerante (`ensure*` riusa ciò che esiste),
ma per risultati puliti conviene un DB di staging azzerato.

## 5. Output

- `artifacts/html-report/`, `artifacts/test-results/`: report e trace dei fallimenti.
- `artifacts/screenshots/`, `artifacts/*.jsonl`: screenshot e finding dell'audit.
- `artifacts/DDT-2026-0142.pdf`: DDT di esempio usato da `80-goods-receipts`
  (versionato; non cancellarlo). Dati sintetici; rigenerato con `cupsfilter -o media=A4 ddt.txt > DDT-2026-0142.pdf`
  (macOS) da un testo monospazio con le stesse righe: la versione precedente era un PDF malformato.

Tutto tranne il DDT è ignorato da git (`e2e/.gitignore`).

## 6. Misure dei percorsi della home (`scripts/e2e/local.sh measure before|after`)

Non fa parte della suite. `e2e/measure/home-paths.spec.ts` percorre tre percorsi sugli stessi dati
(`helpers/home-fixtures.ts`), su due profili (telefono 390 px, desktop 1440 px), tre giri ciascuno:
piano dalla chat al sito, attività dalla home alla soluzione, costo incompleto → prezzo dell'ingrediente.
Per ogni tocco registra la **risposta visiva** (prima modifica del DOM dopo il tocco) e l'**esito**
(la condizione attesa; per i passi `server: true` è la conferma del server). Conta anche le richieste
verso Supabase all'apertura della home (log del gateway locale). I risultati vanno in
`reports/home-paths/<before|after>-<profilo>.json`. I tempi sono di uno stack locale senza rete:
servono al confronto prima/dopo, non come valori assoluti.

Tre cose da sapere prima di toccarla:

- **L'istante dell'esito lo segna la pagina** (un `MutationObserver` annota quando l'elemento atteso, o un
  suo contenitore, entra nel documento). Le attese di Playwright (`expect`, `waitFor`) riprovano a gradini
  (20/50/100/500 ms) e arrotondano per eccesso: usate come cronometro davano 850 ms dove il contenuto
  arrivava a 330.
- **Il «prima» si rimisura sull'app di partenza**, non si riusa un file vecchio: `E2E_APP_PREBUILD=<script>
  scripts/e2e/local.sh app` con uno script che riporta la copia dell'app al commit di base, poi
  `measure before`, poi di nuovo `local.sh app` per tornare all'app corrente.
- Ogni passaggio fra aree diverse di `(main)` mostra lo scheletro di `app/(main)/loading.tsx` e React lo
  tiene almeno ~300 ms anche se la risposta arriva in 100: è il pavimento di quelle navigazioni, prima e dopo.

## 7. Schermate del redesign (`scripts/e2e/local.sh design before|after`)

Non fa parte della suite. `e2e/design/capture.spec.ts` apre ~40 pagine e stati (dati, vuoto, sola lettura,
fonte non disponibile simulata revocando una vista a `authenticated`, fornitore, portale, accesso) a
375/768/1024/1440 px in chiaro e scuro (matrice ridotta per pagina); 375 e 768 con touch. `DESIGN_MATRIX=full`
porta ogni pagina a tutte e quattro le viewport nei due temi, più 1024 con touch (tablet orizzontale). Scrive le schermate e `report.json` in
`~/.bakeryos-e2e/design/<before|after>/`. Per ogni schermata il report ha: contrasto < 4,5:1 (con una sonda
`#B0B0B0` che **deve** risultare presa), testo < 14 px, bersagli < 44 px su touch, elementi oltre il bordo destro e testo che esce dal proprio controllo
(pulsante, link, etichetta; misurato sui nodi di testo, escluso `.sr-only`).
`DESIGN_ONLY=oggi,analytics` limita le pagine. Confronto: `node e2e/design/compare.mjs <before>/report.json
<after>/report.json` (tabella Markdown).

- I controlli girano **prima** della schermata e la schermata **non** usa `fullPage`: in Chromium `fullPage`
  azzera l'emulazione touch (`pointer: coarse` → `fine`) e le misure dei bersagli mentirebbero. Si allunga
  il viewport all'altezza della pagina; per questo la sidebar sticky (`h-screen`) può sembrare più corta
  della pagina nelle schermate desktop: è un effetto della cattura.
- Il «prima» si ricattura come per le misure (§6): `E2E_APP_PREBUILD` con uno script che riporta la copia
  al commit di base, sullo stesso stato del DB del «dopo».
- **Verifiche mirate** (`e2e/design/checks.spec.ts`, solo con `DESIGN_CHECKS=1`, così `design after` da solo
  resta la matrice): `DESIGN_CHECKS=1 bash scripts/e2e/local.sh design after checks.spec.ts -g "C2|R1"`.
  Tastiera, menu e dialoghi, movimento ridotto, ricevimento e chiusura banco, area delle caselle, stati
  (caricamento, parziale, testo lungo, errore e recupero, invito, portale), pulsanti pieni, riproduzioni di
  H4h e T8, richieste della home. Modificano il DB locale (revoke/grant, nomi, chiusura del banco, un account
  d'invito) e ripristinano nel `finally`; i risultati in `<modo>/checks/checks.json`.
- **Zoom reale del browser** (`e2e/design/zoom.cjs`, fuori dal runner, che inietta `deviceScaleFactor`):
  `cd e2e && NODE_PATH=$PWD/node_modules node design/zoom.cjs <storageState.json> <uscita>`. Zoom 200 % e
  caratteri 32 px da preferenze del profilo Chromium, con un profilo di controllo senza preferenze: senza il
  controllo, `innerWidth` 720 e DPR 2 non provano che lo zoom sia stato applicato.
