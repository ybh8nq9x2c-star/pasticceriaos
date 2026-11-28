# app/ — Agent Guide

App Router Next.js 15 (React 19; `params`/`searchParams` sono Promise da `await`-are). **Server Components di default**; le scritture passano da
**Server Actions** (`modules/<x>/actions.ts`), non da route handler custom.

## Route groups = i due workspace + auth + portale

```
app/(auth)/        login, signup            → pubblico (layout dedicato)
app/onboarding/    scelta account_type      → authed, org opzionale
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

## Oggi, Banco, contesto (V7)

- `/dashboard` compone le sezioni per **contesto** (`laboratorio` / `banco` / `titolare`, cookie per org, default per
  ruolo: baker → laboratorio, owner e viewer → titolare) e **momento** (mattino < 11 ≤ servizio < 17 ≤ sera, Roma).
  Il contesto è una preferenza di vista: i permessi restano RLS + service.
- `/banco` (vendita a tap, ritiri di oggi, rimanenze) e `/banco/chiusura` (chiusura multi-prodotto, 072).

## Anti-pattern

- ❌ Pagina protetta senza guard nel layout del suo workspace.
- ❌ Scritture dirette a Supabase dal client; usa le Server Actions.
- ❌ Voci di navigazione hardcodate nelle pagine: la sorgente è
  [`../components/layout/navConfig.ts`](../components/layout/navConfig.ts).
- ❌ Toccare il gating in `middleware.ts` senza leggere i suoi commenti (RPC binding fragile).

## Validazione

`npm run typecheck && npm run build`. Per i flussi UI: e2e Playwright in `e2e/tests/`
(setup bakery, fornitore, ricezione, mobile, robustezza).
