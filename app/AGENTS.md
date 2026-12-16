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

- `/dashboard` = **«Oggi»**. Il piano di produzione mostra la prima ricetta utile sul telefono e fino a tre
  sul desktop. La ricetta di un ritiro a rischio ha precedenza fra quelle ancora da registrare.
  `TodayFocusBlock` mostra la prima attività, poi espande la stessa lista ordinata sul posto, incluse le
  bozze del dispositivo. Il blocco ingredienti compare solo sopra il piano. I dettagli dei costi e del
  passaggio di turno si aprono su richiesta. A 390×664 la prima azione deve restare sopra la barra (e2e 87).
- `/activity?coda=oggi` = **«Da confermare»**. Le decisioni aperte, le domande, le vendite dei ritiri e
  le cause sono distinte. Il numero in navigazione conta solo le proposte personali confermabili qui.
  `&vista=ricevute` carica lo storico a richiesta, `&proposta=…` isola la proposta indicata dalla chat.
  Gli avvisi non letti hanno il loro conteggio su `/activity`.
- **Letture**: tutte in parallelo e indipendenti (`dashboard/read-today-focus.ts`, `settleSources`). I costi sono in
  `<Suspense>`: piano e attività non aspettano le analisi. Una lettura fallita è «non disponibile» + «Riprova»,
  mai «nessun piano» o un importo a zero. Il giorno di lavoro è quello di **Roma** (`romeToday`), non del server.
- **Home aperta = home aggiornata**: `components/today/HomeLive.tsx` confronta ogni 8 s (a scheda visibile) l'impronta
  di `GET /api/home/pulse` (`reporting/pulse-service.getHomePulse`) e chiama `router.refresh()` se cambia.
  La risposta contiene solo un hash. Comprende anche il piano di domani, il ruolo e le proposte personali.
  Banco usa la stessa impronta. La coda aperta usa `?coda=oggi` e `getDecisionPulseRows`, che include
  anche documenti, anomalie di cassa e vendite arretrate. Chi aggiunge un dato alla home lo aggiunge
  anche all'impronta (`reporting/repository.getTodayPulseRows`).
- **Stato del turno**. `reporting/shift-service.readShift` e `reporting/shift` servono Oggi e le risposte
  dell’agente. Leggere la resa zero da `production_usage_history.declared_output`. Se la misura manca,
  indicare che va verificata. Le dosi registrate e il piano chiuso sono due informazioni distinte.
  Il primo ritiro scoperto compare anche su Banco. Gli avvisi si aggiornano a pagina aperta.
- **Costi**: voce unica «Costo ingredienti previsto». `batchCost` della vista è una somma parziale se manca un prezzo:
  non si mostra né si somma mai; la riga dice quale prezzo manca e porta a `/recipes/[id]/costo?da=oggi`. Subtotale
  «di N ricette su M»; totale del piano solo con tutte le righe valorizzate. Un andamento («aumentato di …») si
  mostra solo con storico confrontabile (`modules/reporting/cost-trend.ts`), con periodo e motivo.
- **Domani e agente** (ADR 019): la scheda «Domani» non ha moduli. «Chiedi all'agente» apre la conversazione con lo
  stesso agente di Telegram (`components/agent/AgentChat.tsx`, `modules/whatsapp/web.ts`), con il giorno della scheda
  come contesto verificato dal server. Il codice e i dati della chat si caricano solo all'apertura del pannello.
- **Canale**: `ChannelChip` mostra ciò che è vero in questo ambiente (`modules/whatsapp/access.ts`): Telegram in
  produzione già collegato (nessuna scorciatoia, bot in Impostazioni) o da collegare («Collega Telegram», WhatsApp non
  configurato, stato **letto**) — ADR 017; banco di prova Telegram collegato («Chat di prova: Telegram»), «Collega la
  chat di prova» (banco attivo, WhatsApp non configurato, stato del collegamento **letto**), WhatsApp collegato,
  «Collega WhatsApp» (ogni membro, ADR 015), oppure nulla.
  Stesse parole (`channelCopy`) nella home (`variant="chip"`), nel piede della sidebar e nel menu «Altro» del telefono
  (`variant="nav"`, letto dal layout `(main)` dentro l'`allSettled` del chrome; mai su fornitore e portale). Se la
  lettura fallisce non si mostra nulla. Non è mai un requisito della home.
- Banco: «Venduti», «Scarti registrati» e «Rimanenza teorica» sono tre fatti diversi e si chiamano così.
- `/banco` (vendita a tap, ritiri di oggi, rimanenze) e `/banco/chiusura` (chiusura multi-prodotto, 072).
- **Pezzi liberi al Banco (O-01):** la tessera della vendita rapida dice «A banco · Per i ritiri · Liberi ora».
  I due dati certi sono il saldo del registro e i ritiri di oggi ancora aperti; liberi = saldo − aperti (regole e
  frasi in `modules/sales/counter-availability.ts`, puro e testato). «Riservati X su Y» distingue i pezzi già
  coperti dal fabbisogno. La produzione usa lo stesso calcolo per le dosi da aggiungere oggi. «Pronto» lascia
  i pezzi a banco. Dalla 146 in modalità manuale la conferma registra insieme consegna, vendita ed eventuale
  saldo esplicito. Col POS la consegna libera i pezzi e lo scontrino li scarica.
  `sales/repository.listQuickSalePiecesSince` separa le vendite dei ritiri consegnati oggi dalle altre vendite
  manuali, comprese quelle in chat. Per il POS restano i totali, che da soli non identificano il ritiro.
  Se le consegne superano le vendite compatibili, mostrare l’intervallo dei pezzi liberi e chiedere conferma
  oltre il valore prudente. Mai togliere due volte la vendita di un ritiro. Tenere separati i pezzi già a
  banco dalle dosi pianificate. In regime manuale si riprende la vendita da `/sales/new?ordine=…`.
  La vendita passa da `recordCounterSaleAction` → `sales/counter-service.ts`: chiave già registrata = ritentativo;
  poi la giornata, che è quella di **Roma** (`counterDay()`), la stessa per pagina, registro, ritiri, vendite
  rapide e controllo — se la pagina ne mostrava un'altra (rimasta aperta a mezzanotte) non si scrive e la pagina
  si rilegge; poi banco e ritiri riletti: oltre i liberi risponde con l'avviso («Annulla» / «Vendi comunque»).
  «Vendi comunque» vale solo per l'avviso mostrato (impronta di giornata, carrello e testo: numeri, fascia,
  cliente) e finisce nella nota della vendita. Regime POS: stessi numeri in sola lettura (`banco-pos-free`).
  Misura: righe di log `banco.liberi`; gli «avvisi senza successiva conferma» da soli non dimostrano che
  l'operatore abbia cambiato decisione. E2e: `995-banco-pezzi-liberi`.

## Anti-pattern

- ❌ Pagina protetta senza guard nel layout del suo workspace.
- ❌ Scritture dirette a Supabase dal client; usa le Server Actions.
- ❌ Voci di navigazione hardcodate nelle pagine: la sorgente è
  [`../components/layout/navConfig.ts`](../components/layout/navConfig.ts).
- ❌ Toccare il gating in `middleware.ts` senza leggere i suoi commenti (RPC binding fragile).

## Validazione

`npm run typecheck && npm run build`. Per i flussi UI: e2e Playwright in `e2e/tests/`
(setup bakery, fornitore, ricezione, mobile, robustezza).
