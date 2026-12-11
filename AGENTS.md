# BakeryOs — Agent Guide (root)

> Piattaforma B2B per **pasticcerie (customer/bakery)** e **fornitori (supplier)**:
> stesso prodotto, stesso codebase, due workspace distinti per ruolo.
> Dominio centrale = **magazzino / inventory**. Deploy GitHub → Railway. DB Supabase/Postgres.
>
> Questo file è la mappa d'ingresso. Ogni cartella critica ha un suo `AGENTS.md`
> più specifico — **leggi quello del modulo che tocchi prima di modificare.**

## 0. Regole assolute (non negoziabili)

1. **Ricognizione prima del codice.** Leggi il modulo + il suo AGENTS.md prima di scrivere.
2. **Una sola fonte di verità per lo stock**: la tabella `inventory_movements` (ledger
   append-only). `inventory_levels` è una *proiezione* aggiornata SOLO da trigger DB.
   Mai scrivere `current_quantity` dall'app. Vedi [`modules/inventory/AGENTS.md`](modules/inventory/AGENTS.md).
3. **Non duplicare logica di dominio.** Ogni dominio ha già un modulo (`modules/<x>`).
   Riusa service/repository esistenti; non creare write-path paralleli.
4. **Non rompere la business logic esistente** (transizioni stato, RLS, idempotenza).
5. Ogni modifica si chiude con: **`npm run typecheck` + `npm run test` + `npm run build`** (§5).
6. **Runtime Node 22** obbligatorio (§4). **Sincronizza `package-lock.json`** a ogni
   cambio dipendenze (§4) — è già stato causa di build rotte su Railway.
7. Se trovi un problema strutturale: **spiegalo, poi proponi un fix conservativo**. Niente refactor impliciti.

## 1. Stack

| Layer | Tecnologia |
|------|-----------|
| Framework | Next.js 15.5 + React 19 (App Router, Server Components, **Server Actions**) |
| Auth & DB | Supabase (Postgres + **RLS** + SSR cookies) |
| Linguaggio | TypeScript 5 (`strict`) |
| Validazione | Zod (negli `schemas.ts` di ogni modulo) |
| Styling | Tailwind CSS 3 — design system in `components/ui` |
| Test | Vitest (unit, `modules/**/__tests__`) + Playwright (e2e, `e2e/`) |
| Deploy | Railway (Node server, autodeploy da `main`) |

## 2. Due workspace, un codebase

`account_type` dell'organizzazione (`customer` | `supplier`) decide tutto. Difesa a 3 livelli:

```
middleware.ts          → gate veloce (redirect prima del render). FAIL-OPEN sul solo
                         workspace-gating se la RPC current_account_type fallisce.
modules/identity/
  workspace.ts         → requireCustomerSession() / requireSupplierSession()
                         = guard AUTORITATIVI in cima a ogni layout. FAIL-CLOSED.
RLS (Postgres)         → confine dati definitivo: filtro per organization_id.
```

Mappa route ↔ workspace:

| Workspace | Route group / prefix | Layout guard |
|----------|----------------------|--------------|
| Bakery / customer | `app/(main)/*` | `requireCustomerSession()` |
| Supplier | `app/supplier/*` | `requireSupplierSession()` |
| Auth | `app/(auth)/*`, `app/onboarding`, `app/auth/callback` | pubblico / semi-auth |
| **Portale fornitore esterno** | `app/portal/[token]/*` | **token JWT nel path, NESSUNA sessione Supabase** |

**Invariante UI**: separazione per ruolo. La navigazione è centralizzata in
[`components/layout/navConfig.ts`](components/layout/navConfig.ts) (`CUSTOMER_NAV` / `SUPPLIER_NAV`).
Non hardcodare voci di menu altrove.

⚠️ **`middleware.ts`**: la chiamata `supabase.rpc(...)` non va mai staccata
dall'istanza (usa `this.rest`): una chiamata "unbound" crasha in prod con
`Cannot read properties of undefined (reading 'rest')` → 500. Vedi i commenti nel file.

⚠️ **`/api/webhooks/*` è FUORI dal middleware** per eccezione DICHIARATA in
[`lib/server-routes.ts`](lib/server-routes.ts) (unico elenco; il `matcher` è testato contro di esso).
L'autenticazione è l'HMAC **per config POS** nel route handler (062,
[ADR 003](docs/adr/003-pos-webhook-binding.md)). Se il middleware li intercetta, la cassa riceve un
307 verso `/login` e gli scontrini si perdono.

⚠️ **Guard di colonna (migration 058)**: sulle scritture dirette del client
(`current_user` = `authenticated`) le parti di `supplier_customer_connections` e
`marketplace_orders` sono immutabili, una connessione si può solo revocare e
`inventory_levels` accetta solo `min_threshold`. Un nuovo write-path che deve cambiare
queste colonne va scritto come **RPC SECURITY DEFINER**, non come UPDATE da PostgREST.

⚠️ **Prezzo dell'ingrediente (069, ADR 007)**: `ingredient_products.unit_price` è la **proiezione** del
registro append-only `ingredient_price_events`. Nessun writer (client, definer, service role) lo scrive
direttamente (guard P0214): si registra un prezzo con `record_ingredient_price` (app:
`catalog.recordIngredientPrice` / `updateIngredient`), o dentro una RPC con `record_ingredient_price_event`.
Scala `numeric(18,8)` dalla 070: €0,45/kg su un prodotto in g = 0,00045 €/g. I prezzi unitari in UI si
formattano con `lib/price-format.ts` (`formatUnitPrice`), mai con `formatCurrency` (2 decimali).

⚠️ **Misure per intero**: ricette, saldi, movimenti, lotti, ordini e ricevimenti hanno 4 decimali
(`NUMERIC(10,4)`, `numeric(12,4)`), e la conversione g → kg ne aggiunge 3. In UI si scrivono con
`formatQuantityFull` (`lib/units.ts`, fino a 7 decimali; `<QuantityFact>` lo usa già), mai a 3 decimali:
0,0004 kg non è «0». `formatQuantity` (3 decimali) resta per pezzi, porzioni, conteggi e percentuali; gli
ordini proposti restano al millesimo (`orderQuantityFor`). I calcoli lato client che preparano una scrittura
arrotondano come il database, a 4 decimali (`lib/stock-adjust.ts` per «Rettifica stock»). Nemmeno i modelli
che preparano la pagina arrotondano al millesimo (scheda delle scorte in `modules/inventory/answer.ts`,
`orderLineResidual` del ricevimento, residuo del portale in `modules/portal/residual.ts`): il formato pieno su
un valore già arrotondato non serve. Una riga d'ordine è chiusa quando ne manca al massimo 0,0001, come nella
chiusura dell'ordine del database (`c_eps`, 074).

⚠️ **Upload (pre-V7)**: ogni file verso lo storage passa da `prepareUpload` (`lib/upload-validation.ts`):
magic byte + **rimozione dei metadati** dalle foto (EXIF/GPS, XMP, IPTC, testo; `lib/image-metadata.ts`).
Si archivia `prepared.body`, mai il `File` del client. Chiamanti: `lib/storage.ts`, `modules/portal/service.ts`.

## 3. Anatomia di un modulo (`modules/<dominio>/`)

Pattern uniforme — **rispettalo, non inventarne altri.** Dettaglio in [`modules/AGENTS.md`](modules/AGENTS.md).

```
schemas.ts     Zod: input boundary. Ogni service .parse() qui.
types.ts       Tipi di dominio (camelCase) esposti alla UI.
repository.ts  SOLO query Supabase tipizzate (RLS-enforced). Zero logica.
service.ts     Business logic: requireOrgId() → validazione → repo / RPC.
actions.ts     'use server'. FormData → service → revalidatePath/redirect. Thin.
```

Moduli presenti: `catalog`, `customers`, `documents`, `goods-receipts`,
`identity`, `inventory`, `marketplace`, `ordering`, `portal`, `production`, `reporting`, `work-drafts`
(bozze sul server di piano e import, ADR 011: scrittura solo via RPC dal proprietario, lettura per org, scadenza 7 giorni).
`whatsapp` è il canale di ogni persona della pasticceria ([ADR 014](docs/adr/014-whatsapp-channel.md), persone e
collegamenti in [ADR 016](docs/adr/016-team-access-individual-links.md)): non ha query proprie sul dominio,
esegue solo le azioni del suo registro attraverso i servizi degli altri moduli. Prima di toccarlo:
[`modules/whatsapp/AGENTS.md`](modules/whatsapp/AGENTS.md).

## 4. Vincoli di runtime e deploy (Railway)

- **Node 22.x obbligatorio** (W7). Pinnato in `package.json` → `engines.node: "22.x"`
  e in `.nvmrc` (letto anche dalla CI via `node-version-file`). Minimo storico: il
  Goods Receipt Engine usa `File` (global Web API, da Node 20) e `pdf-parse`; su
  Node 18 → `File is not defined` a runtime. Cambiando versione, aggiorna i due pin insieme.
- **`pdf-parse` non va bundlato**: è in `next.config.mjs` →
  `serverExternalPackages` (Next 15; in Next 14 era `experimental.serverComponentsExternalPackages`).
  Non rimuoverlo. L'import usa il path interno
  `pdf-parse/lib/pdf-parse.js` (il wrapper ha side-effect che rompono webpack).
- **`package-lock.json` SEMPRE sincronizzato** col `package.json`. Railway fa `npm ci`:
  un lockfile fuori sync rompe il deploy (già successo). Dopo ogni `npm install <pkg>`
  committa anche il lockfile.
- **Autodeploy**: ogni push su `main` deploya. Vedi `README.md` per la checklist
  completa delle env var Railway (Supabase keys, `SUPPLIER_TOKEN_SECRET`,
  `SUPABASE_SERVICE_ROLE_KEY`, `NEXT_PUBLIC_APP_URL`, …).

## 5. Come validare una modifica (obbligatorio, in quest'ordine)

```bash
cd pasticceriaos-web
npm run typecheck     # tsc --noEmit (strict). Deve passare pulito.
npm run test          # vitest run — unit su modules/**/__tests__
npm run build         # next build (ESLint è ignorato in build → gira `npm run lint` a parte)
npm run lint          # eslint . (flat config eslint.config.mjs): 0 errori richiesti
# e2e (opzionale, MAI contro prod): bash scripts/e2e/local.sh all  (stack Supabase locale, runbook in e2e/README.md §0)
```

Navigazioni che «non partono» o esiti di azione che non arrivano in UI su build di produzione, con il server che
risponde bene: prima di cercare nel codice leggi [`docs/adr/010-react-render-phase-ping.md`](docs/adr/010-react-render-phase-ping.md)
(ping di React perso durante il render, Next 15.5) e usa la riproduzione in `scripts/e2e/b1-repro/`.
URL nuovo ma pagina vecchia dopo due tocchi rapidi (per esempio Produzione → Magazzino su telefono): leggi
[`docs/adr/018-next-stale-server-patch.md`](docs/adr/018-next-stale-server-patch.md) (risposta superata del router di
Next 15.5 applicata sopra la navigazione successiva; spec `60-`/`997-f0-risposta-superata`).

Se la modifica tocca SQL/RPC: l'unico modo di applicarla è una nuova migration in
`supabase/migrations_v2/` (vedi [`supabase/AGENTS.md`](supabase/AGENTS.md)). Niente edit retroattivi.

## 6. File critici da non rompere

| File | Perché |
|------|--------|
| `middleware.ts` | Gating workspace + RPC binding fragile + esclusione portale |
| `modules/identity/workspace.ts` | Guard autoritativi customer/supplier |
| `modules/fiscal/` (105–108) | IVA: aliquote, scorporo, margine per regime, quadratura dei documenti, fattura elettronica XML, riepilogo mensile. Stima gestionale, mai la liquidazione; nessuna aliquota presunta. Regole e limiti in `modules/fiscal/AGENTS.md` |
| `modules/identity/team.ts` + RPC `team_*` (095) | Persone e accessi: `org_members` e `org_invites` si scrivono **solo** da queste RPC (solo titolare, propria pasticceria, mai dal canale). Nel codice applicativo niente `insert/update/delete` diretti (il service role resta a seed e collaudi). Un account = una pasticceria (`P0329`). [ADR 016](docs/adr/016-team-access-individual-links.md) |
| `lib/database.types.ts` | Tipi generati dal DB: rigenera, non editare a mano |
| `lib/supabase/{server,middleware,admin}.ts` | Client SSR/admin. `admin` = service role, solo server |
| `next.config.mjs` | externals pdf-parse, header no-store sul portale, impronta della cache webpack sulle patch ADR 010/018 |
| `scripts/patches/*` | Correzioni al codice di Next/React incluso ([ADR 010](docs/adr/010-react-render-phase-ping.md), [ADR 018](docs/adr/018-next-stale-server-patch.md)): `postinstall` le applica, `prebuild` le verifica, guardia sulla versione esatta di Next. A ogni aggiornamento di Next vanno riviste o tolte |
| `package.json` `engines` + `.nvmrc` + `package-lock.json` | Pin Node 22 + integrità deploy |
| `supabase/migrations_v2/*` | Schema + RPC + RLS. Append-only, mai riscrivere |

## 7. Rischi noti (vedi AGENTS.md dei moduli per il dettaglio)

- **Due write-path ATTIVI verso `inventory_movements`** in ricezione
  (`receive_marketplace_order`, `complete_purchase_receipt`) + uno storico
  (`receive_purchase_order`, 019: DEPRECATA, execute revocato). Sono il punto più
  delicato per il doppio conteggio: vedi [`modules/inventory/AGENTS.md`](modules/inventory/AGENTS.md)
  e [`modules/goods-receipts/AGENTS.md`](modules/goods-receipts/AGENTS.md).
- **Sicurezza:** finding aperti in [`SECURITY_REPORT.md`](SECURITY_REPORT.md) e stato in
  [`REMEDIATION_REPORT.md`](REMEDIATION_REPORT.md). Next 15.5 dal W7 (optimizer immagini
  comunque spento: l'app non usa `next/image`). Segreto POS ora per-config (062): la cassa pre-062 va migrata
  generando la firma dedicata dal wizard. Ledger e proiezioni non sono più scrivibili dal
  client (059): gesti manuali via `record_inventory_movement` / `record_finished_goods_waste`.
- Documenti di analisi nella cartella padre potenzialmente disallineati dal codice.
