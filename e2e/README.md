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
| `seed` | genera `.env.e2e.local` (URL/chiavi dello stack, segreti e password sintetiche, ignorato da git) e crea utenti, organizzazioni, collegamento marketplace e catalogo fornitore (`scripts/e2e/seed.ts`, via API con RLS reale) |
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
| `audit-desktop` | `86-telegram` | Telegram come banco di prova dello stesso motore: segreto del webhook, sola chat ammessa, «Del burro ne aspettavo dieci chili, ne sono arrivati otto» → riepilogo → tap → 8 kg nel magazzino e 2 kg di residuo sull'ordine nel sito, secondo tap senza doppio carico, testo con refusi, DDT fotografato con quantità illeggibile, divieti. **Solo stack locale**: l'API di Telegram e OpenCode sono due server finti avviati dalla spec (porte 4793/4792); senza le variabili `E2E_TELEGRAM_*` la spec si salta |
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
