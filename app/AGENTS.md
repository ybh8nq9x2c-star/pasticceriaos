# app/ — Agent Guide

App Router Next.js 15 (React 19; `params`/`searchParams` sono Promise da `await`-are). **Server Components di default**; le scritture passano da
**Server Actions** (`modules/<x>/actions.ts`), non da route handler custom.

## Route groups = i due workspace + auth + portale

```
app/(auth)/        login, signup            → pubblico (layout dedicato)
app/onboarding/    scelta account_type      → authed, org opzionale (con un invito in sospeso ripropone l'invito)
app/invite/[token] accettazione di un invito → aperta a tutti: senza sessione chiede login/registrazione (cookie httpOnly `bos_invite`, 1 h)
app/auth/callback/ scambio OAuth/magic-link → pubblico
app/(main)/        BAKERY / CUSTOMER        → layout guard: requireCustomerSession()
app/supplier/      SUPPLIER                 → layout guard: requireSupplierSession()
app/portal/[token] FORNITORE ESTERNO        → JWT nel path, NESSUNA sessione Supabase
app/api/           pos/* (dry-run, replay, reconciliation, test-connection) + webhooks/[provider]
```

**La separazione UI per ruolo è un vincolo di prodotto.** Una pagina bakery vive in
`(main)`, una supplier in `supplier/`. Non mescolare; non condividere pagine tra
workspace bypassando i guard.

## Pattern di pagina (rispettalo)

1. In cima al **layout** del workspace: `await requireCustomerSession()` /
   `requireSupplierSession()` — gira PRIMA di qualsiasi fetch dati (no data leak).
2. Page = Server Component: chiama i `service.ts` del modulo (read), passa props tipizzate.
3. Mutazioni: `<form action={someAction}>` con le action `'use server'` del modulo.
   Niente fetch client-side verso Supabase per scrivere.
4. Stati di caricamento: `loading.tsx` route-level (lo streaming PPR è disattivato su 14.2 stable).

## Portale fornitore (`app/portal/[token]`)

- Auth = **token JWT nel path**, verificato da `lib/supplier-token.ts` / `modules/portal`.
  Il `middleware.ts` fa **early-return** su `/portal*` (zero sessione Supabase).
- `next.config.mjs` forza `Cache-Control: no-store` + `noindex` su `/portal/*`: **non rimuovere.**
- Richiede env `SUPPLIER_TOKEN_SECRET` (≥32 char) e `NEXT_PUBLIC_APP_URL` per i link assoluti.
- **V7 (UX-25):** il layout usa `resolvePortalAccess` e rende l'esito esatto **sulla pagina del link**: `expired`
  (firma valida, data passata ⇒ nome ed email della pasticceria + «Chiedi un nuovo link» via `mailto:`), `revoked`
  (versione superata / fornitore disattivato, idem), `invalid` (manomesso ⇒ nessun dato), `unavailable`
  (configurazione o DB ⇒ «Riprova»). `/portal/expired` resta solo per i vecchi rimandi. Il contatto si mostra
  **solo** dopo la verifica della firma. Ordine: azioni prima delle righe, residuo per riga da `quantity_received`.

## Oggi (la home del mattino), Banco

- `/dashboard` = **«Oggi»**: tre domande in quest'ordine. «Cosa prepariamo oggi?» (piano del giorno:
  `components/today/HomePlan.tsx`), «Cosa devo fare adesso?» (`TodayFocusBlock`, regole in `lib/today-focus.ts`),
  «Quanto mi costa quello che preparo?» (`HomeCosts`, regole in `modules/reporting/plan-cost.ts`). Sopra il piano
  sta **solo** ciò che ferma la giornata (`focus.blocker`: ingredienti che non bastano per il piano aperto).
  Niente saluto, banner o griglie di indicatori: le analisi estese vanno in `/dashboard/costi` e `/dashboard/dettaglio`.
  **Telefono**: data, piano e pulsante della prima attività stanno nel primo schermo a 390×664 (sopra la barra in
  basso; e2e 87 H6). Per questo sotto `sm` il pulsante dell'attività viene prima della frase e della spiegazione.
- **Letture**: tutte in parallelo e indipendenti (`dashboard/read-today-focus.ts`, `settleSources`). I costi sono in
  `<Suspense>`: piano e attività non aspettano le analisi. Una lettura fallita è «non disponibile» + «Riprova»,
  mai «nessun piano» o un importo a zero. Il giorno di lavoro è quello di **Roma** (`romeToday`), non del server.
- **Home aperta = home aggiornata**: `components/today/HomeLive.tsx` confronta ogni 8 s (a scheda visibile) l'impronta
  di `GET /api/home/pulse` (`reporting.getHomePulse`: un hash, nessun dato) e chiama `router.refresh()` se cambia.
  È così che il piano confermato in chat compare senza ricaricare. Chi aggiunge un dato alla home lo aggiunge
  anche all'impronta (`reporting/repository.getTodayPulseRows`).
- **Costi**: voce unica «Costo ingredienti previsto». `batchCost` della vista è una somma parziale se manca un prezzo:
  non si mostra né si somma mai; la riga dice quale prezzo manca e porta a `/recipes/[id]/costo?da=oggi`. Subtotale
  «di N ricette su M»; totale del piano solo con tutte le righe valorizzate. Un andamento («aumentato di …») si
  mostra solo con storico confrontabile (`modules/reporting/cost-trend.ts`), con periodo e motivo.
- **Canale**: `ChannelChip` mostra ciò che è vero in questo ambiente (`modules/whatsapp/access.ts`): Telegram in
  produzione collegato («Scrivi su Telegram», link `t.me` del bot) o da collegare («Collega Telegram», WhatsApp non
  configurato, stato **letto**) — ADR 017; banco di prova Telegram collegato («Chat di prova: Telegram»), «Collega la
  chat di prova» (banco attivo, WhatsApp non configurato, stato del collegamento **letto**), WhatsApp collegato,
  «Collega WhatsApp» (ogni membro, ADR 015), oppure nulla.
  Stesse parole (`channelCopy`) nella home (`variant="chip"`), nel piede della sidebar e nel menu «Altro» del telefono
  (`variant="nav"`, letto dal layout `(main)` dentro l'`allSettled` del chrome; mai su fornitore e portale). Se la
  lettura fallisce non si mostra nulla. Non è mai un requisito della home.
- Banco: «Venduti», «Scarti registrati» e «Rimanenza teorica» sono tre fatti diversi e si chiamano così.
- `/banco` (vendita a tap, ritiri di oggi, rimanenze) e `/banco/chiusura` (chiusura multi-prodotto, 072).
- **Pezzi liberi al Banco (O-01):** la tessera della vendita rapida dice «A banco · Per i ritiri · Liberi ora».
  Liberi ora = rimanenza del registro − ritiri di oggi ancora aperti (regole e frasi in
  `modules/sales/counter-availability.ts`, puro e testato). «Pronto» e «Consegnato» non muovono il banco: scende solo
  con la vendita, quindi i consegnati non si sottraggono (sarebbe un doppio conteggio) e, se oggi i consegnati
  superano i venduti, la tessera lo dice. Le dosi da sfornare non contano: quello è `free` di `pickup-coverage.ts`,
  che serve a pianificare. La vendita passa da `recordCounterSaleAction` → `sales/counter-service.ts`: il server
  rilegge banco e ritiri, oltre i liberi risponde con l'avviso («Annulla» / «Vendi comunque», che vale solo per i
  numeri visti e finisce nella nota della vendita); una chiave già registrata è un ritentativo, senza avviso.
  Regime POS: stessi numeri in sola lettura (`banco-pos-free`), nessuna vendita. E2e: `995-banco-pezzi-liberi`.

## Anti-pattern

- ❌ Pagina protetta senza guard nel layout del suo workspace.
- ❌ Scritture dirette a Supabase dal client; usa le Server Actions.
- ❌ Voci di navigazione hardcodate nelle pagine: la sorgente è
  [`../components/layout/navConfig.ts`](../components/layout/navConfig.ts).
- ❌ Toccare il gating in `middleware.ts` senza leggere i suoi commenti (RPC binding fragile).

## Validazione

`npm run typecheck && npm run build`. Per i flussi UI: e2e Playwright in `e2e/tests/`
(setup bakery, fornitore, ricezione, mobile, robustezza).
