# UX_REMEDIATION_REPORT — BakeryOS (pasticceriaos-web)

- **Branch:** `security/audit-2026-11` · HEAD all'avvio: `cac3812` (= `origin/main`)
- **Riferimento audit:** [`UX_AUDIT_REPORT.md`](UX_AUDIT_REPORT.md), commit `72d9e78` (copiato qui dalla cartella esterna)
- **Avvio:** 2026-11-26

---

## Sessione 0 — Inventario e allineamento (nessuna modifica di codice)

### 0.1 Copia di lavoro
`git status` pulito, nessuno stash. **Le "modifiche POS in corso" citate dal prompt non esistono più:**
sono state committate come W5 (`aa4f51e`, migration 062). Non c'è nulla da proteggere né da coordinare.

### 0.2 Stato del branch rispetto all'audit
Il branch è avanzato di **6 commit** oltre `72d9e78`, quindi i riferimenti `path:linea` dell'audit vanno
riverificati prima di ogni modifica:

| Commit | Contenuto | Effetto sui rilievi UX |
|---|---|---|
| `aa4f51e` W5 | 062: segreto POS per cassa, eventi recuperabili | toccati inbox e wizard POS (U1.3, U4) |
| `434b1f8` W6 | 063: produzione rapida, scritture atomiche, invio dopo commit, invenduto dai movimenti, portale | chiude parti di UX-05, UX-07, UX-08, UX-15, UX-17, UX-25 (sotto) |
| `ebc87fa` F-08/F-10 | 064: snapshot righe marketplace | — |
| `cac3812` W7 | Next 15.5 + React 19, Node 22, font self-hosted, ESLint 9 | firme dei componenti (`useActionState`, `params` asincroni) |

**Prima migration libera: `065`**, non `062` come indica il prompt (062 POS, 063 W6, 064 F-08 esistono già).

### 0.3 Punti della remediation di sicurezza che il prompt considera aperti
`REMEDIATION_REPORT.md` li segna **chiusi in W6 (063)**. Non vanno rifatti:

| Punto del prompt | Stato reale | Dove |
|---|---|---|
| Produzione rapida find-or-create (U3) | **fatto** | `quick_produce` (063): piano del giorno + `posted_batch_count`. Seconda rapida e rapida a piano completato testate (`daily_use.test.sql` A1–A4) |
| Scritture atomiche piano + righe, prenotazione + righe (U5) | **fatto** | `save_production_plan`, `create_customer_order` (063) |
| Invio email dopo il commit (U4/U1.2) | **fatto** | `begin_order_dispatch` / `record_order_dispatch` (063) |
| Stato `partial` nel portale (U6) | **fatto** | `PORTAL_VISIBLE_STATUSES` + messaggio nel dettaglio (063) |
| Invenduto: tutti i prodotti, dai movimenti con riporto (UX-07) | **fatto** | vista 063 + dashboard senza limite a 5 |

### 0.4 Rilievi riverificati sul codice attuale (campione con evidenza)

| Rilievo | Stato a `cac3812` | Evidenza |
|---|---|---|
| UX-19 «usali in» accanto a un lotto scaduto | **aperto** | `app/(main)/dashboard/page.tsx:364-368` (suggerimento costruito anche sugli scaduti); `app/(main)/inventory/batches/page.tsx:68` colonna «Usalo in» con badge SCADUTO |
| UX-19 allocazione FEFO su lotti scaduti | **aperto**, ora in **063** e non più in 060 | `063_daily_use_fixes.sql:129`: `is_active and quantity_remaining > 0` senza filtro sulla data. Fix = migration **065** che ridefinisce `post_production_items` |
| UX-08 «Invio non riuscito · Riprova» | **parziale** | 063 ha aggiunto `pending` → «Invio da verificare»; `failed` resta «Da inviare a mano» (`modules/ordering/status-display.ts:38`); nessun retry sul posto |
| UX-13 scansione con lotto → seconda riga | **aperto** | `modules/goods-receipts/service.ts:310`: match su prodotto **e** stesso lotto |
| UX-25 link al singolo ordine nell'email | **aperto** | `lib/order-dispatch.ts`: nessun URL del portale nel payload |
| UX-21 feed «Attività» | **aperto** | `notifications` viene solo scritta (`modules/portal/service.ts`), mai letta dalla UI |
| UX-06 ID scontrino al secondo | **aperto** | `app/(main)/sales/new/RecordSaleForm.tsx:46-48` |
| UX-17 giacenza cumulativa dei finiti | **parziale** | la rimanenza di Oggi include il riporto (063); manca una vista «quanti cannoli ho adesso» in Magazzino (`finished_goods_levels` letto solo da `modules/inventory/repository.ts`) |
| UX-04 «Tutta la riga» / residuo per riga | **aperto** | nessuna occorrenza nei componenti ricevimento |
| UX-15 bozze riprendibili (vendita, carrello, revisione import) | **aperto**; ricevimento PDF con archivio non atomico **aperto** | `modules/goods-receipts/service.ts` (import DDT) |

### 0.5 Correzioni al piano dei workstream (U1–U10)

- **U3:** togliere "produzione rapida find-or-create" (fatto). Restano preflight, fattore 1 silenzioso in
  `requirements.ts`, rimedi dal resoconto e la **065** (lotti scaduti esclusi dall'allocazione).
- **U5:** togliere le RPC atomiche di piano e prenotazione (fatte). Restano la persistenza delle bozze
  (vendita, carrello, prenotazione, revisione import, piano), la conferma su «Riparti», l'archivio PDF
  con esito proprio e la **chiave di idempotenza** per piano e prenotazione (le RPC 063 non l'hanno).
- **U6:** togliere "includere `partial`" (fatto). Restano link al singolo ordine (pannello + email),
  azioni prima delle righe, «Scatta foto / Scegli file», recupero del link scaduto e distinzione scaduto/guasto.
- **U1.2:** distinguere `failed` («Invio non riuscito · Riprova» con retry) da `manual` («Invia da te»);
  `pending` esiste già.
- **Numerazione SQL:** 065 usata da ADR 004/005 (U1); U3 (lotti scaduti) parte dalla **066**.
- **Main:** `origin/main` è già a `cac3812` (push richiesto esplicitamente dall'utente il 2026-11-26).
  Per i lavori UX vale di nuovo la regola del prompt: niente push su `main` senza revisione.

### 0.6 Decisioni riservate all'utente (non prese)
1. Firm-off sui wireframe §3 prima di U7–U10 (S3).
2. U4: rimedio per la vendita manuale non collegata. Se serve una RPC nuova, si propone prima un ADR.
3. U8: accessi primari «Oggi, Laboratorio, Banco, Magazzino» da validare con una prova di orientamento.
4. Verifica visiva su dispositivi reali e test con utenti.
5. Modalità di esecuzione: il prompt chiede **un workstream per sessione**.

---

## U1 — Quick win: componenti e copy (S1)

Branch `security/audit-2026-11`, un commit `fix(U1)`. Nessuna migration, nessuna nuova RPC. Gate:
`typecheck` ✓ · `test` 399/399 ✓ · `build` ✓. `test:sql` non serve: SQL non toccato.

| Punto | Rilievo | Esito | Cosa è cambiato |
|---|---|---|---|
| U1.1 | UX-19 | **fatto** | Dashboard: l'avviso diventa «Scaduto · verifica» con link a `#scaduti`; le ricette suggerite valgono solo per i lotti in scadenza (`upcomingBatches`). Pagina Lotti: coda «Scaduto · verifica» separata, senza «Usalo in»; la tabella FEFO mostra solo i non scaduti. |
| U1.2 | UX-08 | **parziale** | `failed` → «Invio non riuscito» (rosso), distinto da `manual` «Da inviare a mano» e da `pending` «Invio da verificare». Nel dettaglio ordine c'è un avviso per ogni esito (`dispatchNotice`). In Oggi, «Invio da completare» è un gruppo a sé, fuori da «In attesa di consegna» e dal KPI. L'esito arriva da `purchase_orders`, perché `v_open_orders` non lo espone. Nell'invio massivo `failed` non viene più ridotto a `manual`. **Riprova sul posto: serve una nuova RPC → [ADR 004](docs/adr/004-order-dispatch-retry.md), proposto.** |
| U1.3 | UX-20 | **fatto** | Tabella §6 applicata. «Scontrini della cassa», «Cassa collegata», «Dati ricevuti dalla cassa», «Indirizzo a cui la cassa invia gli scontrini». «Codice negozio / Codice esercente / Codice articolo in cassa», con il nome originale accanto. «Porzioni per ogni pezzo venduto». «Riprova importazione» vs «Collega prodotto e aggiorna la quantità». «Prodotto scalato dal banco» e avviso «Scontrino registrato… collega il prodotto». «Ricetta» al posto di «Ricetta (BOM)». «Lotti usati, a partire da quelli che scadono prima». Guida: «aggiunge al magazzino solo la quantità appena arrivata». |
| U1.4 | UX-19 | **fatto** | P0212 tradotto lato server (`receipt-errors.ts`, puro e testato): «Farina: il DDT è in pezzi e il magazzino è in kg. Correggi l'unità o scegli il prodotto.» Il prefisso della funzione SQL è sparito. La riga arriva in `fieldErrors.line`; la barra mostra «Vai alla riga», che scorre ed evidenzia la riga (`:target`). |
| U1.5 | UX-24 | **fatto** | Scuro: `ink-muted` `#7A746A` → `#958F84` (≥5,1:1 su tutte le superfici), `danger` `#E74C3C` → `#F05A4B` (≥4,9:1 anche su `surface-2` e `danger-light`). 42 testi informativi da `ink-faint` a `ink-muted`. `faint` resta solo su icone `aria-hidden`, chevron e separatori, ed è documentato nel token. |
| U1.6 | UX-11 | **fatto** | Nuova variante Tailwind `coarse:` (`pointer: coarse`). Button sm/md a 44px e lg a 48px su touch; Input 44px; Invenduto, Riprova, campanella e Attività a 44px. **Bug trovato:** le barre basse di ricevimento e import ricette erano `sticky bottom-0` sotto la tab bar fissa (z-40). Ora stanno sopra la tab bar (`56px + safe area`), come `StickyActionBar`. Tra Annulla e Conferma ora c'è `gap-4`. |
| U1.7 | UX-21 | **fatto** (meno «ultimo controllo») | Nuova pagina **Attività** `/activity`: legge `notifications`, raggruppa per giorno, ha link profondi con comando qualificato e «Segna tutto come letto». Icona con i non letti in topbar e header mobile, voce di menu nel gruppo Sistema. La campanella resta per le scorte sotto soglia («Scorte: nessuna sotto soglia»). L'avviso scadenze apre `#scaduti` quando ci sono lotti già scaduti (feed ed edge function). **«Ultimo controllo notturno»: `reconciliation_runs` non è leggibile dall'app → [ADR 005](docs/adr/005-nightly-check-visibility.md), proposto.** La pagina mostra intanto l'ultimo avviso ricevuto. |
| U1.8 | UX-03 | **fatto** | Marketplace: «Consegna segnata dal fornitore». I comandi di transizione diventano verbi (`ORDER_ACTION_LABELS`: «Segna come spedito»…). Portale: «Merce registrata dalla pasticceria» e «Registrata in parte dalla pasticceria». Workspace fornitore: «Aggiungi riferimenti del DDT o della fattura» (form senza file) vs portale «Allega file e invia». |
| U1.9 | UX-10 | **fatto** | Checklist: scelta «Ho già un ricettario / Parto dalla prima ricetta» e «Ricevi merce / Pianifica la produzione». Il riferimento esplicito all'import (testo/CSV/PDF) è nel testo del passo. La cassa è facoltativa: non pesa sul progresso, si arriva al 100% senza POS. |
| U1.10 | UX-26 | **fatto** | Catalogo fornitore: tutti gli articoli, con badge «Visibile ai clienti / Nascosto» e il comando opposto («Nascondi ai clienti» / «Rendi visibile», `setCatalogItemVisibility` con filtro org). La colonna «€/u» diventa «Prezzo» con «€ / kg» secondo l'unità. |

**Test aggiunti/aggiornati:** `status-display` (failed ≠ manual, `dispatchNotice`), `receipt-errors` (P0212),
`activity/display` (deep link, CTA, giorni), `activation` (POS facoltativo, scelte). E2E: selettori allineati
alle nuove etichette (`30`, `40`, `70`, `90`), **non eseguiti** in locale.

**Manuale:** VOL-7 (avvisi «Scaduto · verifica» e invio non riuscito, sezione Attività vs campanella), VOL-0
(«Scontrini della cassa», FEFO), VOL-2 (inbox).

**Non verificato:** revisione visiva per compito nei due temi; dispositivi touch reali (variante `coarse:`);
contrasti misurati sul rendering (sono calcoli statici sRGB, come nell'audit). Edge function
`expiry-alerts`: codice aggiornato, deploy da fare.

**Residui per gli altri workstream:** allocazione FEFO sugli scaduti → U3/066. «Riprova invio» e «Ultimo controllo» → fatti dopo l'approvazione degli ADR (sotto). Link al singolo ordine nell'email → U6. Il messaggio P0212 non riassegna
ancora il prodotto dalla barra (lo fa il picker sulla riga) → U2.

### U1 — completamento dopo l'approvazione degli ADR 004/005

L'utente ha approvato entrambi gli ADR il 2026-11-26. Commit separato `feat(U1)`, migration **065** `dispatch_retry_nightly_check`:

- **`retry_order_dispatch`** (ADR 004, opzione A). Owner/baker. `sent` + `failed` → `pending` con un
  **nuovo** `dispatch_id` e la history «Nuovo tentativo di invio». Su `pending` non rispedisce (doppio tap);
  su `delivered`, `manual` e bozza risponde P0040; viewer 42501; altra org P0044. Il service condivide con il
  primo invio `sendAndRecordDispatch`. Nel dettaglio ordine, l'avviso «Invio non riuscito» ha **Riprova invio**,
  con esito accanto al comando e la nota «parte una nuova email con lo stesso ordine».
- **`last_reconciliation_check`** (ADR 005). Ritorna solo `ran_at` e le anomalie dell'org corrente;
  `reconciliation_runs` resta illeggibile per i tenant (test 065-B2). La pagina Attività mostra
  «Ultimo controllo notturno (…): nessuna anomalia», «N anomalie» oppure «non eseguito dal …» se è più
  vecchio di 36 ore.

Gate: `typecheck` ✓ · `test` 400/400 ✓ · `test:sql` **15 suite** ✓ (nuova `dispatch_retry_nightly_check`,
più la concorrenza) · `build` ✓.
**Da fare in produzione:** applicare la **065** prima del deploy dell'app. Senza la 065 il «Riprova» risponde
con un errore e la riga del controllo notturno non compare (lettura best-effort).

---

# Integrazione benchmark Pillar (V1–V8)

Fonte: [`BENCHMARK_UX_PILLAR.md`](BENCHMARK_UX_PILLAR.md). Il benchmark stava solo nella cartella esterna e
l'ho copiato in root, come l'audit. È stato condotto al commit `0e75488`. Il prompt V1–V8 lo applica al branch
`security/audit-2026-11`.

## Sessione V0 — allineamento (nessuna modifica di codice)

### V0.1 Stato del branch e copia di lavoro

- Copia di lavoro **pulita**. Le «modifiche locali in corso su Oggi, Lotti e Ordini» viste dal benchmark sono
  confluite in **U1** (`edcce32`) e nel completamento degli ADR 004/005 (`58f9dd9`): non c'è niente da
  coordinare né da fermare (§1.3 del prompt).
- `git log 72d9e78..HEAD`: W5 `aa4f51e` · W6 `434b1f8` · F-08/F-10 `ebc87fa` · W7 `cac3812` · U0 `0e75488` ·
  U1 `edcce32` · U1/ADR `58f9dd9`.
- **Prima migration libera: `066`**, non `064` come presume il prompt: 064 (F-08) e 065 (ADR 004/005)
  esistono già. Per questo la correzione dei lotti scaduti nell'allocazione FEFO (U3) passa alla 066.

### V0.2 Dichiarazioni del benchmark su 061/062/063, verificate

| Dichiarazione | Esito | Evidenza |
|---|---|---|
| 061 sessione unica di ricevimento e residui per riga | **vero** | `open_receipt_for_order` con indice di apertura unico, `order_line_item_id` e `qty_posted`; test `partial_receipts` + `concurrency/receipts_concurrency.sh` |
| 062 associazione e recupero POS | **vero** | segreto per cassa, `verified_at`, stati received/processed/reversed/failed, replay |
| 063 seconda produzione rapida | **vero** | `quick_produce` + `posted_batch_count`, test `daily_use` A1 |
| 063 scritture atomiche piano/prenotazione | **vero** (senza chiave di idempotenza, già annotato per U5) | `save_production_plan`, `create_customer_order` |
| 063 invio dopo commit | **vero**, esteso da 065 con «Riprova invio» | `begin_order_dispatch` / `record_order_dispatch` / `retry_order_dispatch` |
| 063 parziali visibili nel portale | **vero** | `modules/portal/service.ts` include `partial` |
| 063 riporto dei finiti | **vero** | `v_finished_goods_daily_theoretical` con `opening_qty` |

### V0.3 Stato dei workstream V rispetto al codice attuale

| WS | Stato a `58f9dd9` | Già fatto (U1) | Ancora aperto (verificato) |
|---|---|---|---|
| **V1** S1 | **parziale avanzato** | scaduto vs in scadenza; esiti di invio distinti più «Riprova invio» guidato; gergo §6; P0212 vicino alla riga; contrasti; target; Attività; cassa facoltativa nel progresso | lessico invio «Email inviata» al posto di «Inviato», «Ordine salvato · invio da verificare» e «Invio non riuscito · invia a mano» (`status-display.ts:37`); etichette uniformi «Registrato / Atteso / Da verificare» su scorte e documenti (in Documenti c'è solo «Da verificare», `documents/page.tsx:61`); gruppo visivo quantità+unità+stato+azione nelle righe di magazzino e ricevimento |
| **V2** capture-first | **aperto** | — | il ricevimento ha solo PDF (`NewReceiptForms.tsx:107` `accept="application/pdf"`), scanner e manuale: **nessuna foto DDT** (nessun `capture`). La foto arriva solo dal portale fornitore. La validazione upload si fida del MIME dichiarato dal client e accetta tipo vuoto (`lib/storage.ts:29`): **niente controllo dei magic byte** e niente rifiuto dei contenuti attivi. L'esito di archiviazione fallita finisce solo nei `warnings`/note (`goods-receipts/service.ts:162`) e non è separato in UI. Manca la ricevuta di acquisizione, e manca una revisione che mostri «solo eccezioni» |
| **V3** «Quanto ho adesso?» | **aperto** | — | in Magazzino non c'è ricerca (`inventory/page.tsx:146`: solo `vista`); nessuna scheda risposta; i tre stati (zero / non inizializzato / non disponibile) non sono distinti; i finiti si leggono solo dalla vista giornaliera di Oggi (UX-17); i futuri (consegne attese, fabbisogno) non sono separati in una vista |
| **V4** provenienza | **aperto** | — | `reference_type/reference_id` esistono nel dato (`inventory/repository.ts:281`, tipi `purchase_receipt`, `purchase_order`, `production_plan`, `sale_line`, `manual`) ma **nessuna UI li rende apribili** (zero occorrenze in `app/`/`components/`). Il prezzo dell'ingrediente è una **cache senza origine** (`003_catalog.sql:67`, «ultimo prezzo pagato»). Esiste solo `last_price` dagli snapshot d'ordine (021). Nessun export CSV |
| **V5** ricevuta di passaggio | **parziale** | T5 superato nel codice (063) | il preflight di produzione mostra conteggi, non i consumi previsti per ingrediente né i lotti (`CompleteProductionButton.tsx:67`); nessuna bozza durevole per vendita, carrello, piano o import; ricevuta con «origine, residuo, effetto a valle» assente nei passaggi prenotazione→piano e ordine→consegna |
| **V6** prima ricetta con costo | **parziale** | scelte ricettario/prima ricetta e cassa facoltativa (U1.9) | traguardo ancora «ho le ricette»; il flusso non chiede solo prezzi e resa mancanti; la ricetta mostra margine in % senza la dicitura «margine stimato sugli ingredienti» né le esclusioni (`recipes/[id]/page.tsx:156-191`); contatori ancora globali |
| **V7** S3 | **bloccato** | — | serve il firm-off sui wireframe |
| **V8** LLM | **bloccato** | — | serve la decisione dell'utente, ed è comunque successivo a V3 |

### V0.4 Rapporto con il piano U1–U10

V1–V8 **sostituisce** U2–U10 come piano di lavoro. Le correzioni restano tutte, cambiano solo ordine e
perimetro:

| Vecchio U | Dove finisce |
|---|---|
| U2 ricevimento (revisione, scanner, «Tutta la riga», P0212 con riassegnazione) | **V2** |
| U3 produzione (preflight, fattore 1 silenzioso, **066** sugli scaduti) | **V5** (preflight) + **V2/V5** (066) |
| U5 bozze riprendibili, chiave di idempotenza piano/prenotazione | **V5** |
| U6 portale (link al singolo ordine nell'email, recupero link scaduto) | **V7** (fornitore dal link al singolo ordine). Il link nell'email lo anticipo in **V5** perché è un passaggio ordine→fornitore |
| U4 vendita manuale non collegata | **V5** (ricevuta vendita); serve un ADR se richiede una RPC |
| U7–U10 S3 | **V7** |

### V0.5 Dove il prompt e il codice divergono

1. **Migration 064**: il prompt la presume libera, ma è occupata. Si parte dalla 066.
2. **§1.3 modifiche locali**: non esistono più come modifiche locali, sono già committate in U1. V1 le
   **completa** invece di riprenderle.
3. **V1, «Riprova» solo dove esiste un tentativo guidato**: è già così. «Riprova invio» compare solo su
   `failed`, la 065 ne fa una RPC con esito, e «Riprova importazione» POS esiste solo su `failed`.
4. **V4, origine del prezzo**: il sistema ha solo la cache corrente più lo snapshot dell'ultimo ordine. Per
   «prezzo da fattura verificata vs inserito a mano» serve un dato nuovo (colonna di origine o storico
   prezzi), cioè una migration con cambio di semantica, e quindi un **ADR** prima di implementare.
   Fino ad allora la UI dirà «ultimo prezzo registrato (da ordine del …)» oppure «inserito a mano», senza
   suggerire uno storico.

### V0.6 Decisioni riservate all'utente

1. **Pilota OCR da foto (V2)**: la stima su documenti sintetici la preparo in V2; decidi tu se avviarlo.
2. **Pilota LLM «Chiedi all'app» (V8)**: solo dopo V3 e su intenti osservati. Serve il via libera esplicito.
3. **Materiali Pillar** (demo/trial + 12 screenshot §6): non bloccano.
4. **Firm-off S3** (coda «Da riprendere», scheda risposta, chiusura multi-prodotto) prima di V7.
5. **ADR origine del prezzo (V4)**: va approvato prima di toccare lo schema.
6. **Modalità**: il prompt chiede un workstream per sessione. Questa sessione ha già una lunga storia
   (audit di sicurezza, W0–W7, U0–U1), quindi conviene aprire V2–V6 in sessioni nuove con contesto pulito.

## V1 — Completamento S1

Branch `security/audit-2026-11`, un commit `fix(V1)`. Nessuna migration, nessuna nuova RPC, nessun ADR
necessario: l'unica lettura nuova (`listOpenOrderLines`) è una SELECT su `order_line_items` ⨝
`purchase_orders` filtrata per org e coperta da RLS. Gate: `typecheck` ✓ · `test` **429/429** ✓ · `build` ✓.
`test:sql` non serve: SQL non toccato. `lint` sui file toccati: 0 errori (un warning preesistente in
`ordering/repository.ts`, `UpdateOrderInput` inutilizzato).

| Punto | Esito | Evidenza |
|---|---|---|
| V1.1 Lessico invio | **fatto** (dichiarazione di unicità corretta il 2026-11-28, Chiusura P0, P2: non era vera, vedi sotto) | Fonte unica `DISPATCH_COPY` in `modules/ordering/status-display.ts`: `delivered` «Email inviata», `pending` «Ordine salvato · invio da verificare», `failed` «Invio non riuscito · riprova o invia a mano», `manual` «Da inviare a mano». `orderStatusBadge` restituisce la forma breve per il badge (`label`, uppercase senza a capo) e la frase intera in `detail`. La frase intera compare accanto al badge in `OrdersDesktopTable`, `OrdersMobileList` e nelle righe «Invio da completare» di Oggi, e fa da titolo agli avvisi del dettaglio ordine. Il testo degli avvisi dice sempre «l'ordine è salvato». Esiti di «Riprova invio» allineati (`retryOrderDispatchAction`). **Bug trovato:** l'invio massivo contava ancora `failed` (e `pending`) dentro `manual`, al contrario di quanto riportato in U1.2. Ora `summarizeBulkSend` ha cinque contatori distinti, `sendOrdersBulkAction` usa `dispatchState`, e il dialog d'esito ha un blocco per esito con il prossimo gesto e i link ai singoli ordini. Test: `status-display` (19 casi, compreso «"riprova" solo su failed»), `bulk-send` (7). |
| V1.2 Registrato / Atteso / Da verificare | **fatto** dove il dato lo permette (unicità delle etichette verificata solo dal 2026-11-28: `lib/__tests__/lexicon-unique.test.ts`) | Significati definiti e testati in `lib/fact-state.ts` (`lib/__tests__/fact-state.test.ts`, 18 casi). **Scorte** (Magazzino desktop e mobile, scheda ingrediente): «Registrato» = quantità dal registro; «Da verificare» se è sotto zero; «Atteso» = residuo (ordinato − ricevuto, `quantity_received` mantenuto dalla 061) degli ordini `sent/confirmed/partial`, nella stessa unità del magazzino. Gli ordini con invio `pending/failed` non sono attesi ma «Da verificare · N ordini con invio non attestato». Le righe in un'altra unità non vengono sommate: «Da verificare · N righe in un'altra unità». Se la lettura fallisce compare «Atteso non disponibile», mai un falso zero. Nella scheda ingrediente, senza livello si legge «Nessun movimento registrato» invece di «0». **Documenti** (lista e dettaglio, `DocumentFactTag`): `received` «Da verificare · da confrontare con l'ordine», `anomaly` «Da verificare · N differenze con l'ordine», `matched` «Registrato · confrontato con l'ordine», `archived` fuori dai tre stati. Filtri rinominati di conseguenza. Gergo «matching» tolto dalla UI («Confronto con l'ordine», «Rifai il confronto», «Nessuno (lo associ dopo)»). **Ricevimento:** vedi V1.3. |
| V1.3 Gruppo quantità + unità + stato + azione | **fatto** | Nuova primitiva `components/ui/QuantityFact.tsx` (`QuantityFact`, `FactTag`, `QuantityRow`, `formatQuantity`): cifre `font-mono tnum` allineate a destra, unità breve attaccata al numero, stato sempre testuale (pallino solo di rinforzo). Applicata a: Magazzino (nuova colonna «Atteso» nelle tre tabelle desktop, card mobile con quantità grande e atteso accanto; **sistemato** anche il bug per cui accanto al numero compariva l'unità estesa, es. «5 chilogrammi (kg)»), scheda ingrediente (`StockAdjustPanel`, «In magazzino»), righe di ricevimento (`ReceiptLinesPanel`: tre colonne stabili «Atteso», «Ricevuto · in bozza», «A magazzino»; la differenza diventa «Da verificare · −2 rispetto all'atteso» e sotto c'è il gesto successivo) e Lotti (residuo negli scaduti e nella tabella FEFO). L'azione resta sulla stessa riga o card (Ordina / Conta e rettifica / Salva / ⚠). |
| V1.4 Esito al punto d'azione | **fatto** (sweep parziale, vedi residui) | `stripRpcPrefix` generalizzato in `lib/errors.ts`: riconosce solo identificatori snake_case con almeno un `_`, quindi «Attenzione: …» e «magazzino: …» restano intatti, e rimette la maiuscola. Lo applicano `getErrorMessage` (AppError, Error, stringa) e il default di `mapSupabaseError`, che conserva il `pgCode`, così P0212 continua a portare sulla riga. Anche le error boundary `app/(main)/error.tsx` e `app/supplier/error.tsx` lo applicano. Copre i ~150 `RAISE` con prefisso delle migration (46 solo in `complete_purchase_receipt`). `receipt-errors.ts` ora lo riesporta. Riga di ricevimento: dopo «Salva» compare l'esito accanto al comando, «Salvato nella bozza. Entra in magazzino quando confermi il ricevimento.» (prima c'era solo l'errore); lo stesso vale dopo «Aggiungi». Test: `lib/__tests__/errors.test.ts` (6). |
| V1.5 Contrasti UX-24 | **fatto** | Rapporti sRGB statici calcolati come per U1.5, con le tinte traslucide composte su `surface-2`. Sotto 4,5:1 c'erano ancora tre coppie: (1) scuro, `ink-muted` su `neutral-light` **4,19** (badge neutri di Analisi, Movimenti, portale); (2) scuro, `ink-muted` su `primary-light/60` **4,39** e su `primary-light` **3,87** (box «Fornitore collegato», righe selezionate); (3) chiaro, `ink` su `primary` **2,80**, il numero del passo corrente nello stepper del dettaglio ordine. Correzioni: scuro `--color-text-muted` `#958F84` → `#A39D92`, ora ≥4,6:1 su tutte le superfici e tinte scure (5,1–6,9 su superfici, 4,61 su `primary-light`, 4,99 su `neutral-light`); lo stepper passa a `text-primary-fg` (6,39 chiaro, 7,57 scuro). Badge: success 4,63/8,97, warning 5,38/8,45, info 6,02/8,42, danger 4,76/5,11, neutral 5,07/6,71, primary 5,41/5,02 (chiaro/scuro). Stato testuale `-strong` su superficie piena (`FactTag`): ≥4,67 chiaro, ≥8,4 scuro. `warning`/`success` non-strong su superficie scura: 7,5–8,9, ma restano 2,6–2,9 in chiaro, dove sono usati solo per icone e barre (Toast, POS, StockBar), mai per testo. `faint` resta decorativo (2,08/1,88), come documentato in U1. |

**Verifica d'uscita del benchmark (S1)** — «durante un errore di invio e una differenza DDT l'operatore
trova cosa è salvato e il gesto successivo senza lasciare il contesto».

- **Errore di invio: soddisfatta nel codice.** Nel dettaglio ordine il titolo dell'avviso è «Invio non
  riuscito · riprova o invia a mano»; il testo dice che l'ordine è salvato e che il fornitore non ha
  ricevuto l'email, e sotto c'è **Riprova invio** con l'esito accanto al comando. Se fallisce di nuovo:
  «L'ordine resta salvato: invialo tu al fornitore», con l'email del fornitore già nell'avviso. In Oggi e in
  lista la stessa frase sta accanto al badge e la riga apre l'ordine. Nell'invio massivo ogni esito ha il suo
  blocco con gesto e link. `pending` e `manual` hanno avvisi propri con il loro gesto.
- **Differenza DDT: soddisfatta nel codice.** Sulla riga si leggono insieme l'atteso, il ricevuto (salvato
  in bozza, non a magazzino) e quanto è già registrato; la differenza ha segno e valore («Da verificare ·
  −2 rispetto all'atteso») e la frase sotto dice cosa fare (lasciare se il conteggio è giusto, altrimenti
  correggere e salvare o segnalare la discrepanza). Il salvataggio conferma l'effetto sul posto. L'unità
  incompatibile (P0212) resta quella di U1.4: messaggio da mestiere con «Vai alla riga».
- **Non ancora: la prova in prototipo con un operatore.** La verifica è statica, sul codice.

**Test e2e:** selettore del documento aggiornato in `40-faseD-ricezione.spec.ts` («Rifai il confronto»).
Gli altri selettori sono ancora validi: il nodo «Inviato» della pipeline non cambia, «Atteso» c'è ancora
nel ricevimento, «N aperte» c'è ancora nel dettaglio documento. **Non eseguiti.**

**Manuale:** VOL-7 (esiti di invio con i gesti, i tre numeri della riga di ricevimento, le tre parole),
VOL-0 (glossario «Registrato / Atteso / Da verificare» ed «Esito di invio»), VOL-2 (documenti, invio massivo).

**Non verificato:**
- revisione visiva nei due temi e a 360/768/1440 px: colonna «Atteso» nelle tabelle a 768 px, tre colonne
  della riga di ricevimento a 360 px con nomi e quantità lunghe, frase d'invio sotto il badge in tabella;
- dispositivi reali e luce di laboratorio;
- contrasti sul rendering reale: sono calcoli statici di coppia;
- la query `listOpenOrderLines` (filtro su risorsa incorporata `!inner`) contro un database: coperta da
  typecheck e build, non eseguita; il fallimento è gestito e mostra «Atteso non disponibile».

**Residui (per V2–V7):**
- l'atteso non conta gli **ordini condivisi del marketplace** finché non diventano ordine d'acquisto (alla
  consegna) → V3 («quanto ho / quanto arriva»), che deve leggere anche le righe `marketplace_orders`;
- i valori `pending/failed` esistono solo su `purchase_orders`: per i documenti e le scorte non ci sono altri
  stati da inventare;
- sweep degli «avvisi generali per errori di riga» limitato a ricevimento, ordini e invio massivo: il
  preflight di produzione (`CompleteProductionButton`) e l'import ricette mostrano ancora gli errori a
  livello di pagina → V5;
- il «✓» dei passi completati nello stepper ordine è bianco su `success` (2,87:1 in chiaro): è un glifo con
  l'etichetta del passo accanto in `success-strong`, non un testo informativo. Lasciato com'è, da rivedere in
  S3 con il redesign.

## V2 — Capture-first sul ricevimento

Branch `security/audit-2026-11`, un commit `fix(V2)`. **Nessuna migration e nessuna nuova RPC**: tutto passa
da letture/scritture già consentite (RLS per org, trigger 061 sul collegamento riga d'ordine) e il carico resta
solo `complete_purchase_receipt`. **ADR 006 proposto** (non implementato) per il limite residuo dei lotti
multipli. La 066 resta libera. L'esclusione dei lotti scaduti dal FEFO (`post_production_items`, 063 ~129) **non**
è in V2: passa a V5 insieme all'ADR 006, se approvato. Gate: `typecheck` ✓ · `test` **469/469** ✓ (+40) ·
`build` ✓ · `lint` sui file toccati: 0 errori (resta un warning preesistente, `ReceiptMode` inutilizzato in
`goods-receipts/service.ts`). `test:sql`: non serve, SQL non toccato.

| Punto | Esito | Evidenza |
|---|---|---|
| 1. Tre ingressi alla stessa bozza | **fatto** | `CaptureEntries` (`components/receipts/NewReceiptForms.tsx`) nella lista ricevimenti (compatta) e in «Nuovo» (con ordine e fornitore). Ingressi: «Scatta DDT» (`accept="image/*" capture="environment"`), «Carica PDF» (flusso `pdf-text`), «Scansiona lotto» (crea la bozza e porta allo scanner), più «Scegli file» (foto o PDF). Il file parte appena scelto. Service `acquireDocument`: prima nasce la bozza (dall'ordine con `open_receipt_for_order`, altrimenti libera), poi si archivia il file come `commercial_documents` (`delivery_note`) collegato con `source_document_id`. Il PDF senza ordine usa `importDdt`; il PDF su ordine appoggia le righe lette alle righe attese (`ddt-merge.ts`, niente righe parallele). La foto non viene letta (**niente OCR**): le righe arrivano dall'ordine, dallo scanner o a mano. Il dettaglio ricevimento ha «Scatta DDT / Scegli file» anche per le bozze nate da ordine o scanner. Portale fornitore invariato (`PortalOrderActions.tsx`). `archiveStaleDraftReceipts` non archivia più una bozza con documento ma senza righe. Server Action fino a 11 MB (`next.config.mjs`): il default di 1 MB rifiutava qualunque foto da telefono, e anche i PDF sopra 1 MB. |
| 2. Ricevuta di acquisizione e archiviazione separata | **fatto** | All'arrivo da cattura (`?acquired=photo\|pdf`) il dettaglio mostra «Documento acquisito · N righe da verificare» (N = eccezioni reali da `review.ts`), cosa è stato letto e l'esito «Archiviazione: file conservato / non riuscita». L'esito si ricava dal **dato** (`storage_path` nullo sul documento), quindi resta visibile anche a una riapertura successiva: il riquadro «Documento di consegna» mostra archiviato / non riuscito / nessuno. Con l'archiviazione fallita il ricevimento esiste e c'è **«Riallega il file»** (`attachReceiptDocument`, che qui solleva l'errore perché è il tentativo esplicito). Un file **non valido** invece è rifiutato subito (`assertValidUpload`) e non diventa un «archivio fallito». |
| 3. Revisione solo delle eccezioni | **fatto** | `modules/goods-receipts/review.ts` (puro, testato) classifica: prodotto da associare, unità incompatibile (P0212, bloccante), più/meno dell'atteso, non arrivata, lotto senza scadenza / scadenza senza lotto, discrepanza. `ReceiptLinesPanel` mostra prima «Da verificare · N», con motivo e gesto per riga, poi «Pronte · M» raccolte in un gruppo chiuso. Per riga: **«Tutta la riga»** (`fillWholeLine`, solo bozza), residuo **«Ordinato / già arrivato / in bozza / ancora da ricevere»** sommato su tutti i lotti della riga d'ordine (`orderLineResidual`, letture `order_line_items`), «Cambia prodotto» finché nulla è a magazzino (correzione diretta dell'abbinamento sbagliato, UX-04), associazione al cambio della selezione. Salvataggio **all'uscita dal campo** con «Salvataggio… / Salvato alle hh:mm / Da ritentare». **Invariante:** nessun movimento prima di «Conferma e aggiorna magazzino». «Ricevuto tutto» (che contabilizzava subito) diventa **«Segna tutto arrivato»** (`fillAllExpected`, solo bozza). La conferma prima salva le righe con modifiche in sospeso (`ReceiptDraftContext.flushAll`), e se un salvataggio fallisce si ferma («il magazzino non è cambiato»): così la conferma lavora sulla versione salvata (UX-04). Il riepilogo dell'effetto (righe che entrano, righe che restano da ricevere, righe bloccanti con «Vai alla riga») sta sempre sopra il bottone. **Il dialog «Registra carico parziale» è stato tolto**: il riepilogo ha lo stesso contenuto ed è visibile prima del tap. |
| 4. Scanner | **fatto** (limite chiuso dall'ADR 006, 068) | Client (`ScannerPanel`): ogni lettura imposta lotto, scadenza e quantità **solo** dalla lettura corrente, e «Annulla» azzera tutto. Una lettura senza lotto non eredita più il lotto precedente né uno digitato. Server (`registerScan` + `scan-target.ts`): stessa riga per prodotto+lotto; collo con lotto su riga attesa vuota → **la riga attesa prende il lotto** (niente seconda riga); lotto diverso → riga «**Nuovo lotto per la stessa consegna**» con lo **stesso `order_line_item_id`** (la RPC evade quella riga) e atteso del gruppo ridistribuito (`rebalanceGroupExpected`, totale invariato), così la riga principale non resta parziale per finta. L'esito lo dice nel pannello, con «Vai alla riga», e la riga lo mostra. **Limite** (riga principale già contabilizzata come parziale in una conferma precedente: il suo `line_status` non si ricalcolava senza un nuovo delta) **risolto dalla 068** ([ADR 006](docs/adr/006-receipt-lot-lines-per-order-line.md), stato per riga d'ordine; vedi «ADR 006 — implementazione»). |
| 5. Bozza riprendibile in Oggi | **fatto** (minimo) | Sezione «Da riprendere» in `app/(main)/dashboard/page.tsx`, sopra «Richiede attenzione»: oggetto («Ricevimento · fornitore · DDT»), «Salvato oggi alle 07:43 / ieri / gg/mm» (ora di Roma), avanzamento righe e **«Riprendi»** (≥44 px). Logica pura in `lib/resume-queue.ts` (test). L'ultimo salvataggio è `purchase_receipts.updated_at`, che ora viene aggiornato a ogni modifica di riga (`touchReceipt`). La bozza nata dalla foto compare anche senza righe. L'avviso «non contabilizzati >2h» resta com'era. Coda completa con proprietario: V7. |
| 6. Validazione upload | **fatto** | `lib/upload-validation.ts`, puro: magic byte (PDF `%PDF-`, JPEG `FF D8 FF`, PNG, WebP `RIFF…WEBP`), tipo dichiarato vuoto → rifiuto, dichiarato ≠ contenuto → rifiuto, SVG/HTML/XML rifiutati sia dal tipo sia dal contenuto (anche dopo BOM o spazi), massimo 10 MB (= bucket 031), estensione e content-type dal contenuto e non dal nome file. Usata da `lib/storage.ts` (bakery: documenti e ricevimenti) e dal **portale fornitore** (`modules/portal/service.ts`), che prima accettava qualunque tipo e usava l'estensione del client. Test: `lib/__tests__/upload-validation.test.ts` (12). |
| 7. Stima pilota OCR | **fatto** (solo documento) | [`docs/ocr-pilot-estimate.md`](docs/ocr-pilot-estimate.md): approccio (B modello visivo con output JSON validato, con fallback A OCR di testo + `parseDdtText`), costi da fonti pubbliche con data (Claude ~$0,0007–0,03 a DDT secondo il modello; Document AI OCR $0,0015 a pagina; Textract da verificare sulla pagina ufficiale), metodo di misura, rischi (privacy, EXIF/GPS nelle foto archiviate, prompt injection dal documento) e decisioni da chiedere. Quattro DDT sintetici con verità attesa in [`docs/ocr-pilot/ddt-sintetici.md`](docs/ocr-pilot/ddt-sintetici.md), compreso un caso di prompt injection. |

**Conteggio interazioni (statico, sul codice).** Si conta come nell'audit: tocco o focus su un campo (con la
digitazione), scelta da un picker; il salvataggio all'uscita dal campo non è un'interazione.

- **T3 · PDF dalla lista, un prodotto non riconosciuto, unità compatibile: 5** (era 7, obiettivo ≤5 ✓).
  1 «Carica PDF» (lista) → 2 scelta del file (parte da solo, ricevuta di acquisizione) → 3 scelta del prodotto
  sulla riga da associare (associa subito) → 4 «Segna tutto arrivato» → 5 «Conferma e aggiorna magazzino».
  Condizioni: le altre righe sono riconosciute e la consegna coincide con il DDT.
- **T2 · dal dettaglio ordine, 4 righe, 2 parziali e un lotto: 8** (era 13, obiettivo ≤8 ✓).
  1 «Ricevi merce» → 2–3 «Tutta la riga» sulle due righe complete → 4–5 quantità contata sulle due parziali →
  6–7 lotto e scadenza sulla riga col lotto → 8 «Conferma e aggiorna magazzino» (salva la riga ancora in
  modifica e contabilizza; niente dialog).
- **Foto → bozza:** «Scatta DDT» → scatto → conferma della fotocamera del sistema = 3 interazioni fino alla
  ricevuta di acquisizione. Poi le righe seguono T2 (da ordine) o lo scanner.

**Verifica d'uscita del benchmark (S2).** Foto, file e scanner arrivano alla stessa bozza durevole (in Oggi
compare «Riprendi»), e le quantità si confermano a parte, con un solo gesto che muove lo stock: **soddisfatta
nel codice**. T3 ≤5 e T2 ≤8: **soddisfatte nel conteggio statico**.

**ADR:** [006](docs/adr/006-receipt-lot-lines-per-order-line.md), allora *proposto*; **approvato il 2026-11-27 e
implementato nella 068** (stato del ricevimento per riga d'ordine). L'esclusione dei lotti scaduti dal FEFO è
stata fatta a parte in V5 (066).

**Altre note.**
- `lib/database.types.ts`: ho aggiunto a mano `purchase_receipt_lines.order_line_item_id`, colonna che esiste
  già dalla 061 ma mancava dai tipi. Il file è tenuto a mano nonostante l'intestazione «generato».
- Il «Ricevuto» in un tap dalla lista ordini (`OrderReceiveSheet` → `receiveOrderInFull`) contabilizza ancora
  direttamente, dietro il suo foglio di conferma esplicito («Conferma ricezione»). È un flusso separato e non
  l'ho toccato.
- Se una sessione d'ordine ha già un documento d'origine, un secondo DDT caricato sulla stessa sessione viene
  archiviato e letto (righe unite), ma resta collegato solo all'ordine, non al ricevimento.

**Test e2e (selettori aggiornati, non eseguiti):** `80-goods-receipts.spec.ts` GR1 («Carica PDF» al posto di
`input[name=file]` + «Importa e crea ricevimento»; attende la ricevuta di acquisizione), GR2 (niente bottone
«Associa»), GR4 (niente dialog dopo la conferma). `40-faseD-ricezione.spec.ts` D25: era già disallineato
(cercava un link `/receipts/new?order=` e «Completa ricevimento», che non esistono più); ora usa il bottone
«Ricevi merce», il salvataggio all'uscita dal campo e «Conferma e aggiorna magazzino».

**Manuale:** VOL-2 §2.1 (Da riprendere) e §2.8 (ricevimento capture-first), VOL-7 (giro «Arriva il
corriere»), VOL-0 (falsa credenza «la foto carica il magazzino»), VOL-4 §4.4 e documenti.
`modules/goods-receipts/AGENTS.md` aggiornato con i nuovi file.

**Non verificato:**
- niente è stato eseguito nel browser. Mancano: comportamento di `capture="environment"` su iOS/Android, foto
  reali da 3–8 MB attraverso la Server Action, flusso foto → bozza → ripresa da Oggi;
- revisione visiva nei due temi e a 360/768/1440 px: tre ingressi in colonna a 360 px, gruppo «Pronte»,
  riepilogo sticky sopra la tab bar;
- concorrenza: due salvataggi della stessa riga (uscita dal campo e conferma) sono deduplicati sul client, ma
  due operatori sulla stessa riga restano «ultima scrittura vince», come prima;
- la ridistribuzione dell'atteso tra lotti è coperta da test puri, non da un test SQL contro la RPC. Il caso
  di due conferme separate era il limite dell'ADR 006: chiuso dalla 068 e coperto da `receipt_lot_lines.test.sql`;
- le query nuove (documento d'origine e `order_line_items` nel dettaglio, `updated_at` in lista) sono coperte
  da typecheck e build, non eseguite contro un database;
- accuratezza e costi dell'OCR: sono stime da listino, niente è stato misurato.

### ADR 006 — implementazione

Approvato dall'utente il 2026-11-27. Branch `security/audit-2026-11`, un commit `feat(ADR-006)`.

**Migration `068_receipt_status_per_order_line.sql`** (primo numero libero: `ls supabase/migrations_v2` finiva alla
067; registrata in `CHAIN`). `create or replace function complete_purchase_receipt` v4: il corpo della 061 è copiato
alla lettera (verificato con `diff` sul corpo: cambiano solo una variabile dichiarata e il blocco dello stato), quindi
firma, transazione, ordine dei lock (ricevimento → ordine → righe d'ordine → righe → giacenze), tenant guard della 059
(P0043/P0045), unità (P0212), eccedenza (P0046, ADR 002), avanzamento ordine e idempotenza `qty_posted` non cambiano.
Unico cambio, a fine completamento:
- righe con `order_line_item_id`: ricevuto e atteso sommati **per gruppo** nell'unità della riga d'ordine; gruppo con
  ricevuto > 0 e ≥ atteso ⇒ `received` per tutte le sue righe senza discrepanza, anche senza un nuovo delta;
- stato del ricevimento: discrepanza come prima; un gruppo incompleto ⇒ `partial`; righe senza ordine (e gruppi con
  unità non convertibili) riga per riga come nella 061.

**App.** Nessuna logica compensava il limite con un messaggio o un ricalcolo dello stato. `computeReceiptStatus`
(`modules/goods-receipts/types.ts`, anteprima nella barra di conferma) dichiarava «stessa semantica della RPC»: ora
somma i gruppi come la 068, altrimenti nel caso dell'ADR l'anteprima avrebbe detto «Parziale» e la RPC «Completato»
(+4 test in `receipt-status.test.ts`). `rebalanceGroupExpected` **resta**: lo stato non dipende più da lei, ma tiene
l'atteso di ciascuna riga di lotto coerente con quello che la riga mostra (residuo per riga, «Segna tutto arrivato»).
Ne ho aggiornato solo i commenti.

**Test SQL** `supabase/tests/receipt_lot_lines.test.sql` (in `SUITE`): LOT-1 due lotti in una conferma, atteso non
ridistribuito (10 + null, ricevuti 4 + 6) ⇒ `completed`, entrambe `received`, ordine `received`; LOT-2 due conferme
separate (4 su 10 ⇒ `partial`; poi lotto B 6, atteso ridistribuito 4/6 come fa l'app) ⇒ `completed`, riga principale
`received` con `qty_posted` fermo a 4, ordine `received`, movimenti = 10 kg; LOT-3 secondo lotto 7 oltre il residuo
⇒ P0046, un solo movimento (della prima conferma), riga d'ordine ferma a 4; LOT-4 riconferma senza delta ⇒ nessun
movimento nuovo, `qty_posted` invariato, poi il resto arriva e completa a 10; LOT-5 righe senza ordine: ricevimento
libero 4/10 + riga senza atteso resta `partial` (nessuna somma), e in un ricevimento d'ordine una riga non ordinata
3/5 tiene il ricevimento `partial` con l'ordine `received`; LOT-6 isolamento: l'utente di un'altra org riceve P0043 e
il ricevimento di A resta intatto (stato, movimenti, `line_status`), poi A lo completa.

**Controllo negativo.** Sul container della suite (catena 001…068 applicata) ho eseguito, in una transazione chiusa
con `rollback`, il corpo della 061 (righe 188–448 di `061_partial_receipts_coherence.sql`) seguito dal test:
- test intero ⇒ fallisce già su `LOT-1: due lotti in una conferma ⇒ completed, ottenuto partial`;
- solo setup + caso 2 ⇒ `LOT-2a` passa e fallisce `LOT-2b: secondo lotto in una seconda conferma ⇒ completed,
  ottenuto partial` (è il caso dell'ADR);
- lo stesso script con il corpo 068 ⇒ passa.
Dopo il `rollback` la funzione nel DB è di nuovo la v4 (`obj_description` inizia con `v4 (068, ADR 006)`).

**Rollout.** `supabase/migrations_v2/PRODUCTION_ROLLOUT.md` §10: applicare **066 → 067 → 068** prima del deploy,
con GO esplicito dell'owner. La 068 non cambia firma: il codice live resta compatibile anche prima del deploy.
Manuali: `supabase/AGENTS.md` (inventario RPC), `docs/manual/VOL-5-database-sql.md`, `modules/goods-receipts/AGENTS.md`.

**Gate:** `typecheck` ✓ · `test` **604/604** ✓ (64 file) · `build` ✓ · `bash scripts/db/local.sh all` ✓ (catena 67 migration
fino alla 068, **18 suite SQL verdi** con `receipt_lot_lines: OK`, concorrenza ricevimenti OK, riconciliazione eseguita).

**Non verificato:** niente nel browser; il caso con unità diverse dentro lo stesso gruppo non è testato (l'app crea le
righe di lotto con l'unità della riga principale; la RPC in quel caso torna riga per riga). Segnalato, non toccato:
`rebalanceGroupExpected` può assegnare atteso 0 a una riga, che il vincolo `qty_expected > 0` rifiuterebbe (caso
raro: riga principale con lotto e niente ricevuto, poi un altro lotto).

## V3 — Quanto ho adesso?

Branch `security/audit-2026-11`, un commit `fix(V3)`. **Nessuna migration, nessuna vista e nessuna RPC
nuova**: tutte le letture usano tabelle e viste esistenti (`ingredient_products`, `inventory_levels`,
`inventory_movements`, `ingredient_batches`, `order_line_items`⨝`purchase_orders` della 061,
`production_plan_items`⨝`production_plans`, `recipe_ingredients`⨝`recipes`, `finished_goods_levels`,
`finished_goods_movements`, `v_finished_goods_daily_theoretical` della 063, `customer_orders` +
`customer_order_items`) con il client Supabase di sessione, filtro esplicito `organization_id` e RLS.
Quindi non servono ADR né test SQL di isolamento. La **066 resta libera** (ADR 006 ancora *proposto*). Niente LLM.
Gate: `typecheck` ✓ · `test` **498/498** ✓ (+29) · `build` ✓ · `lint` sui file toccati: 0 errori (restano
warning preesistenti in `BulkDraftOrdersButton.tsx` e `inventory/repository.ts`). `test:sql` e
`scripts/db/local.sh`: non servono, SQL non toccato.

| Punto | Esito | Evidenza |
|---|---|---|
| 1. Ricerca per prodotto o lotto | **fatto** | `components/inventory/StockSearchForm.tsx`: form GET verso `/inventory/cerca` (funziona senza JavaScript), con «Ritiri per giorno» accanto. Sta in cima a **Magazzino** (`inventory/page.tsx`, sopra i KPI), **Oggi** (`dashboard/page.tsx`, sotto il saluto) e **Vendite/Banco** (`sales/page.tsx`, sotto l'intestazione). Server-side: `searchStock` (`modules/inventory/service.ts`) valida `q` con `stockSearchSchema` (2–60 caratteri; ammessi lettere, cifre, spazi e `- . / _ '`, niente `%`, `,` o parentesi), neutralizza `%`, `_` e `\` per `ilike` (`likePattern`) e non usa `.or()`, così il testo non può cambiare la forma del filtro PostgREST. Cerca su nome ingrediente, SKU, barcode esatto, nome ricetta attiva (prodotto finito) e numero di lotto attivo; massimo 20 per tipo. Un solo risultato apre direttamente la scheda. Una lettura di ricerca fallita produce «Dato non disponibile per una parte della ricerca», non un elenco vuoto. |
| 2. Scheda risposta | **fatto** | `/inventory/scheda/[materia\|finito]/[id]`. In testa: nome, saldo grande (`QuantityFact` V1), stato e «aggiornato oggi alle 07:43 · da ricevimento del 25/11» (`lastMovementSource`, ora di Roma, riusa `savedLabel` di V2). **Materia prima:** ultimo movimento (tipo, data e ora, Δ con unità, nota), «Movimenti di …» porta a `/inventory/movements?ingredient=<uuid>` (filtro nuovo, validato con Zod, parametro non valido = lista completa), «Conta e rettifica» o «Fai il carico iniziale» secondo lo stato, lotti attivi con residuo ordinati per scadenza e **scaduti a parte in «Scaduto · verifica»** senza suggerimenti d'uso (`splitBatches`); il lotto cercato è evidenziato. **Prodotto finito:** saldo da `finished_goods_levels`, «Oggi al banco» dalla vista 063 (riporto da ieri, prodotti, venduti, scartati, rimanenza), ultimi 10 movimenti. Questo copre la parte «finiti» di UX-17: chi vende la torta fatta ieri vede il riporto, non zero. La fonte resta in **testo** (tipo + data): il link profondo al documento è V4. |
| 3. Tre stati onesti | **fatto**, puro e testato | `stockAnswer` in `modules/inventory/answer.ts`: **«Zero registrato»** (storia presente, saldo 0, mostra 0), **«Inventario ancora da inizializzare»** (nessun movimento: niente numero, anche se la proiezione dice 0), **«Dato non disponibile»** (lettura fallita, proiezione assente con movimenti, oppure saldo ≠ 0 che nessun movimento spiega: niente numero). Saldo ≠ 0 con storia = «Registrato», o «Da verificare» sotto zero (`recordedStockFact` di V1). In UI (`StockAnswerLine.tsx`) i due stati senza numero mostrano l'etichetta **al posto** della cifra. Ogni lettura secondaria (lotti, ordini, piani, vista 063) degrada da sola in «Dato non disponibile · … non si legge», senza far cadere la scheda. La scheda ingrediente esistente (`StockAdjustPanel`) ora dice «Inventario ancora da inizializzare · nessun movimento registrato». Test: 9 casi. |
| 4. Attuale e futuro separati | **fatto**, puro e testato | Blocco **«Quantità future · non sono nel saldo»**. Materia prima: **In arrivo** = `expectedStock` di V1 sul residuo per riga (`quantity_ordered − quantity_received`, 061) degli ordini `sent/confirmed/partial`; invio non attestato e righe in un'altra unità vanno in «Da verificare» e non vengono sommati. **Previsto in uso** = `plannedUse`: piani da oggi in poi in `draft`/`in_progress`, quantità × impasti × fattore unità (stessa matematica della chiusura piano 043). Le righe non convertibili si contano a parte, non «a 1» come fa ancora `v_ingredient_requirements` con `coalesce(…, 1)`. Prodotto finito (`finishedFuture`): prenotato dai clienti da oggi in poi (non ritirato né annullato) e produzione dei piani aperti (impasti × `yield_quantity`, con fallback `base_portions`, come 050/060). Nessuna struttura espone un «saldo previsto»: i test verificano che il saldo non cambi al variare di arrivi e fabbisogno, e che uno zero registrato con merce in arrivo resti zero registrato. Test: 8 casi. |
| 5. «Quante torte per sabato?» | **fatto** | `/inventory/ritiri?data=AAAA-MM-GG`: selettore giorno più scorciatoie «Oggi / Domani / Sabato gg/mm» con la data scritta; il default è il prossimo sabato, oggi compreso. Intestazione «Ritiri di sabato 29 novembre»: pezzi da consegnare e prenotazioni per stato. Per prodotto: pezzi da consegnare, ripartizione per stato (Da confermare, Confermato, In produzione, Pronto, **Ritirato**) e voce libera non collegata a ricetta marcata come tale. Le annullate sono contate a parte e restano fuori dai totali. Segue l'elenco prenotazioni con ora e righe. Dato: nuova lettura `listOrdersForDateAllStatuses` (tutti gli stati) + `summarizePickups` puro (`modules/customers/pickup-summary.ts`, 7 test, comprese le date esplicite). Ogni prodotto con ricetta apre la sua scheda finito. |
| 6. Lessico e primitiva V1 | **fatto** | Stati da `lib/fact-state.ts` (`recordedStockFact`, `expectedStock`, `expectedStockFact`, `unconfirmedExpectedFact`), quantità con `QuantityFact`/`FactTag`/`formatQuantity` di `components/ui/QuantityFact.tsx`. «Previsto in uso» e «In arrivo» usano lo stato «Atteso» con il motivo («da 2 piani non completati, il primo il 28/11»). Le etichette dei movimenti stanno ora in un solo posto (`movementTypeLabel`), usato anche dalla lista movimenti. Prima i tipi storici `sale_deduction`/`sale_reversal` comparivano lì **senza etichetta**. Le etichette cambiano in «Ricevimento / Produzione / Scarto / Rettifica manuale / Carico iniziale / Reso al fornitore»; il form «Registra movimento» resta com'era. |

**T12 · «Quanto burro ho adesso?» (conteggio statico, sul codice).** Si conta come nell'audit; la
digitazione di «burro» si misura a parte.

- **Da Oggi: 0 interazioni** per arrivare a una vista con la ricerca disponibile, perché il campo è già sulla
  pagina. Poi **1** (focus sul campo) + digitazione + Invio. Con un solo «burro» si apre la scheda; con più
  risultati ogni riga porta già la risposta, quindi la risposta si legge senza un altro tocco.
- **Da qualunque altra pagina: 1** tocco (Oggi o Magazzino nella barra in basso o nella sidebar), poi come
  sopra. Prima erano 2 route più scansione visiva, senza ricerca, e il filtro mobile iniziale poteva
  nascondere il burro.
- **Risposta leggibile con fonte e orario:** «Burro · 4,2 kg · Registrato · aggiornato oggi alle 07:43 · da
  ricevimento del 25/11». **Obiettivo ≤1: soddisfatto nel conteggio statico.**
- Equivalente per i **cannoli** (saldo cumulativo dei finiti, il gap di UX-17): stesso percorso, scheda finito
  con riporto da ieri. Prima non c'era nessun percorso UI.

**Verifica d'uscita del benchmark (PB-04/PB-06, prima versione senza LLM).** «Quanto burro ho?» restituisce
saldo registrato, unità, aggiornamento, fonte e link ai movimenti. «Quante torte per sabato?» restituisce
data esplicita, quantità e stato delle prenotazioni. Zero, dato mancante e più risultati compatibili sono
distinti. **Soddisfatta nel codice.**

**Test e2e (selettori aggiunti, non eseguiti):** `50-faseE-produzione.spec.ts` E30 (da Oggi:
`stock-search` → «Burro» → `stock-answer`/`stock-search-results` → `stock-answer-source` con fonte e orario
o con uno dei tre stati, blocco `stock-answer-future` con «In arrivo» e «Previsto in uso», link «Movimenti di
Burro» verso `?ingredient=`) ed E31 (`/inventory/ritiri`: `pickups-date`, `pickups-answer` «Ritiri di
sabato …», scorciatoia «Oggi gg/mm»). `60-faseF-mobile.spec.ts`: `/inventory/cerca?q=burro` e
`/inventory/ritiri` aggiunte al giro overflow/tap target. E26-27 cerca ancora `/produzione/i`
nei movimenti e corrisponde alla nuova etichetta «Produzione».

**Manuale:** VOL-2 §2.6 (ricerca, schede, tre stati, futuro separato, ritiri), VOL-7 §7.2 («Quanto burro
ho?» e «Quante torte per sabato?» con cosa fare per ogni stato), VOL-0 (glossario: tre stati, In arrivo /
Previsto in uso), VOL-3 (nuove route e filtro movimenti).

**Non verificato:**
- niente è stato eseguito nel browser né contro un database. Le query nuove (filtri su risorse incorporate
  `!inner` per piani, BOM e prenotazioni; `ilike` su nome, SKU e lotto; `maybeSingle` sulla vista 063) sono
  coperte da typecheck e build, non eseguite. Un fallimento a runtime degrada in «Dato non disponibile» per il
  blocco interessato, non in un falso zero;
- revisione visiva nei due temi e a 360/768/1440 px: campo + «Ritiri per giorno» in colonna a 360 px, griglia
  «Oggi al banco» a 5 colonne a 768 px, nomi lunghi nella testa della scheda;
- costo della ricerca: per ogni risultato si fa una lettura dell'ultimo movimento (fino a 40 query piccole in
  parallelo con 20 ingredienti e 20 ricette). Va bene per un laboratorio, ma non è misurato. Se pesa, serve una
  vista `security_invoker` «ultimo movimento per prodotto», cioè una migration (la prima libera è la 066, ma è
  riservata all'ADR 006 se approvato, quindi in quel caso la 067);
- `autoFocus` del campo solo nella pagina di ricerca vuota, non in Oggi e Magazzino, per non aprire la tastiera
  del telefono a ogni apertura. Nel conteggio T12 quindi il focus è 1 interazione;
- **ordini condivisi del marketplace** non consegnati: ancora fuori da «In arrivo». Le righe
  `marketplace_order_lines` puntano a `supplier_catalog_items`, non all'ingrediente della pasticceria, e
  collegarli richiede una mappatura che oggi non esiste. Resta dichiarato in `ExpectedStockFacts`, ed è un
  residuo per V4 o per una decisione di dominio;
- `v_ingredient_requirements` (021) somma ancora le righe non convertibili con fattore 1: la scheda non la usa,
  ma Oggi e Produzione sì (preesistente → V5, preflight di produzione);
- il «dato non disponibile» per un saldo ≠ 0 senza movimenti presume che ogni saldo nasca da un movimento
  (vero dalla 005 con il trigger). Un'organizzazione con dati importati prima del registro lo vedrebbe come «non
  disponibile» invece di un numero: è la scelta onesta, ma va confermata sui dati reali.

**Residui:** link profondo movimento → documento o ordine o piano (**V4**); chiusura invenduto multi-prodotto
dal banco (S3/V7); pilota «Chiedi all'app» solo sulle domande che ricerca e schede lasciano scoperte (**V8**,
bloccato dalla decisione dell'utente).

## V4 — Provenienza del numero

Branch `security/audit-2026-11`, un commit `fix(V4)`. **Nessuna migration, nessuna vista e nessuna RPC
nuova.** Sono tutte letture con il client di sessione, con filtro esplicito `organization_id` e RLS. La
**066 resta libera** (`ls supabase/migrations_v2`: l'ultima è la 065) perché è prenotata dall'ADR 006, ancora
*proposto*. L'origine «vera» del prezzo è descritta nell'**ADR 007** (proposto, schema **non**
implementato): userebbe la 067, o la 066 se l'ADR 006 viene respinto. Riferimenti riverificati sul codice
prima di toccarlo: `inventory/repository.ts` `toMovement`, `003_catalog.sql:67-68`, `021:166-235`,
`movements/page.tsx`, `recipes/[id]/page.tsx`, `analytics/page.tsx`.
Gate: `typecheck` ✓ · `test` **546/546** ✓ (+48) · `build` ✓ · `lint` sui file toccati: 0 errori, restano 3
warning già presenti (`production/[id]/page.tsx:91`, `catalog/service.ts:8`, `inventory/repository.ts:7`).
`scripts/db/local.sh` non serve perché l'SQL non è stato toccato.

**`reference_type` nel dato (verificato su tutte le migration):** `purchase_receipt` → `purchase_receipts.id`
(035/049/054/059); `purchase_order` → `purchase_orders.id` (019 deprecata, 023/053 carico marketplace, 037);
`production_plan` → `production_plans.id` (028/043/050/060/063, anche +finiti); `sale_line` →
`sale_lines.id` (042 storico materie prime, 050 finiti, anche gli storni); `manual` senza id (scarto dei
finiti, 059). Le rettifiche, i carichi iniziali e gli scarti delle materie prime hanno il riferimento `null`.
Non esiste un riferimento diretto a `commercial_documents`: il documento si raggiunge da
`purchase_receipts.source_document_id`.

| Punto | Esito | Evidenza |
|---|---|---|
| 1. Movimento → fonte | **fatto**, puro e testato | `modules/inventory/provenance.ts`: `referenceTarget(type, id, resolved) → { label, href \| null }` (`:100`) e `movementSource` (`:188`) per ricevimento (con «Documento d'origine →» se il DDT è collegato), ordine, piano, vendita (link alla testata `sales/[id]`), storno, rettifica, scarto, carico iniziale e reso. **Niente link finto:** l'`href` esiste solo se il riferimento è stato **riletto** da `repository.resolveReferences` (`:624`), con client di sessione, `.eq('organization_id')` e `.in('id')` per tipo, più fornitori, documenti e testate di vendita. Un id di un'altra org, cancellato o non leggibile diventa «Ordine · riferimento non leggibile», senza link. Una lettura fallita in blocco lascia le righe come sole etichette e mostra l'avviso «Dato non disponibile per alcune fonti». Rettifica e scarto mostrano «Motivo: …», e una rettifica senza nota dice «nessun motivo registrato». Un solo componente, `components/inventory/MovementSourceLink.tsx`, usato in: **lista movimenti** (colonna «Fonte e note» al posto delle note troncate, anche nella card mobile), **scheda ingrediente** (nuovo blocco «Ultimi movimenti»), **scheda risposta V3** (testa «da ricevimento del 25/11» ora è un link, più «Ultimo movimento» e «Ultimi movimenti» dei finiti), **resoconto di produzione** (`PlanMovementsCard`: −materie prime e +pezzi a banco scritti dal piano, ogni riga apre i movimenti dell'ingrediente o la scheda del finito). Test: 16. |
| 2. Costo → origine del prezzo | **fatto senza schema**, puro e testato, **ADR 007 proposto** | `modules/catalog/price-origin.ts` (`priceOrigin` `:85`): «Ultimo prezzo registrato da ordine del 20/11/2026 (Molino Rossi) →» quando il prezzo coincide, dopo la conversione di unità, con lo snapshot della **riga d'ordine più recente** (ordini sent/confirmed/partial/received, `catalog/repository.listLastOrderPrices`); altrimenti «Coincide con il listino … valido dal … →» (`supplier_price_list`, un fatto con data registrato); altrimenti **«Prezzo inserito a mano o di origine non registrata»**, con il fatto vicino che non coincide («l'ultimo ordine del … riportava €0,85/kg»). Se gli ordini non si leggono: «non disponibile», mai «a mano». **Scoperta che cambia la lettura:** le bozze d'ordine **copiano** il prezzo dell'anagrafica nello snapshot (`ordering/service.ts:365`, `:430`). La coincidenza con l'ordine quindi non prova l'origine, e l'etichetta lo dice con `ORDER_CAVEAT` («non è un prezzo confermato da DDT o fattura»). Nessuna etichetta dice «fattura» e nessuna suggerisce uno storico: lo verifica un test. Test: 11. |
| 3. Drill-down | **fatto** | **Analisi** (`analytics/page.tsx`): food cost «€ per porzione · prezzi correnti in anagrafica, oggi (non una media del periodo)»; «+N altre ricette» ora è un link; valore magazzino «saldo registrato × prezzo in anagrafica, oggi»; top ingredienti con il periodo dichiarato («tutti gli ordini ricevuti, senza limite di data, prezzi delle righe d'ordine, non da fattura») e il nome che apre `/ingredients/[id]#prezzo`. **Ricetta** (`recipes/[id]/page.tsx`): base del calcolo dichiarata (`recipe-cost-basis`); per ogni riga il nome porta all'ingrediente, il prezzo usato con l'unità del prezzo e la sua origine in breve. «Prezzo da inserire» e «unità non convertibile (g → pz)» non sono più confusi (prima entrambi «prezzo mancante»). **Ingrediente** (`ingredients/[id]/page.tsx`, `#prezzo`): prezzo e unità, origine completa con link all'ordine o al listino, la frase «non c'è uno storico dei prezzi dell'anagrafica», poi gli ultimi 5 movimenti con la fonte. Percorso: *Analisi → ricetta → ingrediente → origine → ordine/listino*. |
| 4. Export CSV | **fatto**, serializzatore testato | `GET /api/inventory/movements/export` (`app/api/inventory/movements/export/route.ts`): sessione obbligatoria (401), solo workspace pasticceria (403), stessi filtri della pagina (`ingredient`, `tipo`, `dal`, `al`) con lo **schema Zod stretto** `movementsFilterSchema` (parametro sconosciuto, tipo inventato, data impossibile o periodo rovesciato = 400, mai un export più largo). Client di sessione + RLS; **massimo 5.000 righe** (`MOVEMENTS_EXPORT_LIMIT`, con `X-Export-Truncated` e nome file `_PARZIALE`); `no-store`, `nosniff`. Colonne: `movimento_id, data_ora_utc` (ISO 8601), `tipo, tipo_descrizione, ingrediente_id, ingrediente, quantita, unita, riferimento_tipo, riferimento_id, note`. `lib/csv.ts`: RFC 4180 (virgolette, `""`, CRLF, BOM UTF-8). **Formula injection:** una cella di testo che inizia con `= + - @` (o TAB/CR) prende un apostrofo davanti; i numeri, anche negativi, restano numeri. La pagina ha i filtri **Tipo / Dal / Al** in URL (form GET, `lenientMovementsFilter`: un filtro non valido viene ignorato e segnalato), date e ore di Roma (confine di giorno corretto anche nei due giorni del cambio d'ora) e «Scarica CSV» con gli stessi parametri. A 100 righe il titolo dice che possono essercene altre (UX-18, «Ultimi 100» distinto dall'archivio). Test: 13 CSV + 8 filtri/date. |

### Verifica d'uscita: tre movimenti ricostruiti dalla cifra al documento o alla nota

Percorsi ricostruiti sul codice, non eseguiti nel browser (vedi «Non verificato»):

1. **Ricevimento.** Magazzino → Movimenti → Tipo «Ricevimento» → riga «Farina 00 · +25 kg · 25 nov 2026, 07:43»
   → «Fonte e note»: **«Ricevimento DDT 1234 del 25/11/2026 (Molino Rossi) →»** (apre `/receipts/[id]`, la
   sessione con le righe contate) · **«Documento d'origine →»** (apre `/documents/[id]`, il DDT) · nota della
   riga «riga: Farina 00 · lotto L77». Tocchi dalla lista: **1** per il ricevimento, **1** per il documento.
   Per un carico da ordine marketplace la fonte è «Ordine del … →» (`/orders/[id]`).
2. **Produzione.** Produzione → piano completato del 26/11 → «Movimenti registrati da questo piano»: «Burro ·
   −1,2 kg · 26/11 06:10 →» e «Cornetto · +48 pz →». Dal burro si apre `/inventory/movements?ingredient=`,
   dove la stessa riga dice **«Piano di produzione del 26/11/2026 →»** e riporta al piano. Il cerchio
   cifra → piano → cifra è chiuso nei due sensi. Le righe saltate restano dichiarate in
   `CompletionReportCard`.
3. **Rettifica.** Movimenti → Tipo «Rettifica manuale» → «Burro · −0,5 kg» → fonte **«Rettifica manuale»**
   (nessuna pagina, quindi nessun link) · **«Motivo: Rettifica inventario: conteggio reale 4 kg (prima 4.5
   kg)»**, scritto da `adjustStockToCount`. Dalla scheda «Quanto burro ho?», se questo è l'ultimo movimento,
   la testa dice «da rettifica manuale del 26/11» e il blocco «Ultimo movimento» mostra il motivo.

**Soddisfatta nel codice**, per tutti e tre i casi. Il quarto livello del benchmark («fattura verificata»)
non è raggiungibile con onestà senza ADR 007.

### ADR prodotti

- **ADR 007 — Origine del prezzo dell'ingrediente** (`docs/adr/007-price-origin.md`, **proposto**). Elenca
  i **cinque** write-path che scrivono `ingredient_products.unit_price` senza traccia: modifica manuale,
  verifica fattura (`documents/service.ts:282`, **senza conversione di unità**), 023/053, 019/037. Il
  listino invece non la scrive. Opzioni: A colonne di origine, **B registro prezzi append-only con la
  cache come proiezione e la RPC `record_ingredient_price` (raccomandata)**, C confronto con le fatture in
  sola lettura (scartata, perché resta una coincidenza), D nessuna azione. Il backfill onesto non
  ricostruisce uno storico. **La decisione spetta all'utente.**
- Nessuna nuova RPC, quindi nessun altro ADR.

**Test e2e (selettori aggiunti, non eseguiti):** `50-faseE-produzione.spec.ts`. **E32** ripercorre i tre
casi: `movements-filter`, `movement-source-link` verso `/receipts|/orders`, `plan-movements` verso i
movimenti dell'ingrediente e poi «Piano di produzione» verso `/production/`, `movement-source-note` con
«Motivo:». **E33** controlla l'export: `movements-export` con gli stessi parametri, 200 `text/csv`,
intestazione, e `tipo=qualsiasi` che risponde 400. **E34** fa il drill-down: analisi, `recipe-cost-basis`,
link `#prezzo`, `ingredient-price-origin`/`price-origin`, senza «fattura verificata». Il test esistente E30
resta compatibile. `60-faseF-mobile.spec.ts`: aggiunta `/inventory/movements?tipo=purchase_receipt`.

**Manuale:** VOL-2 §2.6 (movimenti con filtri, fonte e CSV; fonte cliccabile nelle schede), §2.10 (prezzo
e origine), §2.14 (drill-down con periodo, unità e fonte); VOL-3 (route movimenti e nuova API export);
VOL-7 §7.2 («Da dove viene questo numero?», «Perché la torta costa così?»); VOL-0 (glossario: fonte del
movimento, origine del prezzo); VOL-8 §8.2 (prezzo senza origine, scrittura della fattura senza
conversione). `modules/inventory/AGENTS.md` ha la sezione V4. I moduli `reporting` e `catalog` **non hanno un
AGENTS.md**: ho letto `modules/AGENTS.md` e il codice.

**Non verificato:**
- niente è stato eseguito nel browser né contro un database. Le query nuove sono coperte da typecheck e
  build ma non sono state eseguite: `in('id')` per tipo di riferimento, l'embed
  `purchase_orders!inner` su `order_line_items` con `.not('unit_price_snapshot','is',null)`,
  `supplier_price_list` attivo, i filtri `gte/lt created_at`. I tre casi sopra sono percorsi ricostruiti sul
  codice, con dati d'esempio;
- RLS di `sale_lines`, `purchase_receipts` e `commercial_documents` per il ruolo viewer: le leggo con il
  client di sessione, e una lettura negata produce un'etichetta senza link, non un errore. Va confermato
  sui dati;
- revisione visiva nei due temi e a 360/768/1440 px: filtri in 2 colonne a 360 px, colonna «Fonte e note»
  con etichette lunghe di DDT e fornitore, prezzo e origine sotto il nome nella tabella della ricetta;
- l'**«ultimo prezzo» di Analisi** (`v_ingredient_purchase_stats.last_price`, 021) è lo snapshot nell'unità
  della **riga d'ordine**, ma la colonna lo mostra con l'unità del prodotto. Se le due sono diverse il numero
  è sbagliato. È un problema che c'era già, non corretto qui (serve vista o conversione, quindi V6 o ADR 007);
- il prezzo «più recente» si sceglie su al massimo 5.000 righe d'ordine con prezzo per l'insieme degli
  ingredienti richiesti. Oltre quella soglia l'origine può risultare «non registrata» per un ordine molto
  vecchio;
- l'export non è in streaming: 5.000 righe stanno in memoria, ma non l'ho misurato;
- `receipts/[id]` non mostra un link al proprio documento d'origine. Lo apre la fonte del movimento, ma
  dentro la pagina del ricevimento il collegamento inverso non c'è (residuo);
- la cache prezzo viene ancora scritta dalla verifica fattura senza conversione di unità: è un difetto che
  c'era già, documentato nell'ADR 007 e non corretto, perché cambia un write-path.

**Residui:** ADR 007 da decidere (poi il primo numero di migration libero: V5 ha usato 066 e 067); collegamento inverso ricevimento → documento in
`receipts/[id]`; ultimo prezzo di Analisi nell'unità giusta; **V6** può usare `getPriceOrigins` e
`PriceOriginLine` per chiedere solo i prezzi «da inserire» o «non registrati».

### ADR 007 — implementazione

Approvato dall'utente il 2026-11-27: **opzione B**, prezzo da fattura **proposto** (l'utente applica), listino
invariato, backfill onesto. Branch `security/audit-2026-11`, un commit `feat(ADR-007)`. Dettaglio completo in
[`docs/adr/007-price-origin.md`](docs/adr/007-price-origin.md) § «Implementazione».

**Migration `069_ingredient_price_events.sql`** (primo numero libero: `ls supabase/migrations_v2` finiva alla 068;
registrata in `CHAIN`). Registro append-only `ingredient_price_events` (tipo `ingredient_price_source`, `seq` per
l'ordine totale, FK composita sull'org, RLS solo SELECT, scritture revocate anche al service role);
`ingredient_products.unit_price` diventa **proiezione** dell'ultimo evento, convertita nell'unità del prodotto dal
trigger (P0212 se non convertibile); **guard P0214** su ogni scrittura del prezzo fuori dalla proiezione, per
qualunque writer (più stretto della 058, che esenta definer e service role); cambio di unità = riproiezione
dell'ultimo evento (NULL se non convertibile). RPC `record_ingredient_price` (definer: org-check, viewer P0050, fonti
dal client `manual | invoice | import` P0216, fattura `matched` dell'org con stesso ingrediente, prezzo e unità P0215,
idempotente per riga). `receive_marketplace_order` v3 (da 053) e `receive_purchase_order` (037, deprecata) registrano
eventi `order_receipt`. Backfill `backfill_ingredient_price_events()`: un evento `unknown` per ingrediente con prezzo,
nessuno storico dagli snapshot. Un writer di sistema che crea un prodotto con prezzo (seed, service role) produce un
evento `unknown`: ogni prezzo non nullo ha un evento.

**Write-path (grep di ogni `unit_price` su `ingredient_products`, SQL, app, seed, e2e):** modifica e creazione
ingrediente (`catalog.updateIngredient` / `createIngredient` → evento `manual`); «Completa il costo» (V6, via
`updateIngredient` → `manual`, nessun evento se il prezzo non cambia); import ricette (non scrive prezzi; passa
`import` per il futuro); verifica fattura (**non scrive più**: conta la proposta); «Applica i N prezzi della fattura»
(`documents.applyInvoicePrices` → `invoice`, `source_id` = riga; chiude la scrittura senza conversione di unità di
`documents/service.ts:282`); ricezione marketplace e storica (`order_receipt`). Il listino non scrive. Seed SQL dei
test esistenti: inseriscono prodotti con prezzo da superuser → evento `unknown`, nessuna modifica necessaria. e2e:
passano dal form, quindi dalla RPC. `lib/database.types.ts`: `unit_price` tolto da `Insert`/`Update`, così un nuovo
write-path diretto non compila.

**UI.** `priceOrigin` legge l'**ultimo evento**: «Da fattura n. 345 del 12/11/2026 →» (link al documento, «Applicato
dal titolare il …»), «Inserito a mano da te il …», «Da ricezione ordine del … (Molino Rossi) →» con l'avvertenza che
non è un prezzo da fattura, «Da import …», «Di origine non registrata (prima del registro)». Chi ha registrato si
dice per ruolo, perché l'app non ha profili con nomi. Scheda ingrediente `#prezzo`: **storico prezzi** dagli eventi
(ultimi 20, nell'unità del prodotto, con l'unità registrata se diversa). Documento: `InvoicePricesPanel` con
prima/dopo per riga, righe già applicate, uguali, non convertibili o superate da una riga successiva dello stesso
ingrediente. V6: il testo di «Completa il costo» dice «inserito a mano da te». Il campo prezzo della scheda accetta
4 decimali (`step="any"`: con `0.01` il browser rifiutava un prezzo al grammo come 0,0085).

**Test.** Unit: `price-origin.test.ts` riscritto (14), `invoice-prices.test.ts` nuovo (7). SQL:
`supabase/tests/ingredient_price_events.test.sql` (in `SUITE`): seed → `unknown`; backfill (un evento, idempotente,
nessuno storico); proiezione e conversione kg→g; P0212 senza evento; guard client UPDATE/INSERT e superuser (P0214);
riproiezione al cambio di unità; registro: INSERT/UPDATE/DELETE diretti e funzione interna negati (42501); viewer
P0050 ma legge; isolamento org (lettura, scrittura P0045, fattura altrui P0215); fonti P0216/P0215; fattura
verificata con conversione e idempotenza; ricezione marketplace con evento `order_receipt` convertito, prodotto creato
con un solo evento, doppia ricezione senza duplicati. **Controllo negativo:** stessa suite con
`drop trigger trg_ingredient_price_guard` in testa (transazione chiusa con `rollback`) ⇒ fallisce su «IPE-4a client
UPDATE unit_price: lo statement doveva fallire con P0214 ma è passato»; dopo il rollback il trigger è di nuovo presente.
Il primo giro della catena ha anche trovato un errore mio (`order_line_items` non ha `created_at`), corretto.

**Rollout.** `PRODUCTION_ROLLOUT.md` §10: **066 → 067 → 068 → 069** prima del deploy, deploy dell'app subito dopo
la 069 (il codice vecchio riceverebbe P0214 cambiando un prezzo: errore visibile, nessun dato perso).

**Gate:** `npm run typecheck` ✓ · `npm run test` **614/614** ✓ (65 file) · `npm run build` ✓ · `bash scripts/db/local.sh all` ✓
(catena 68 migration fino alla 069, **19 suite SQL verdi** con `ingredient_price_events: OK`, concorrenza ricevimenti OK,
riconciliazione eseguita).

**Non verificato:** niente nel browser (pannello della fattura, storico, diciture nei due temi e a 360 px); e2e
aggiornato (E34) non eseguito. `complete_purchase_receipt` continua a non aggiornare il prezzo (come prima). Due
righe della stessa fattura per lo stesso ingrediente: si propone l'ultima (scelta mia, dichiarata nel pannello).
Arrotondamento a 4 decimali della proiezione (es. 0,85 €/kg → 0,0009 €/g): c'era già con la 053.

## V5 — Ricevuta di passaggio

Branch `security/audit-2026-11`, un commit `fix(V5)`. Assorbe il vecchio U3 (preflight, fattore 1, scaduti nel
FEFO), U4 (vendita non collegata), U5 (bozze, chiave di idempotenza) e il link al singolo ordine nell'email di U6.
Riferimenti riverificati prima di toccarli: `CompleteProductionButton.tsx:67` (solo conteggi), `requirements.ts:51`
(`?? 1`), `063_daily_use_fixes.sql:124-131` (FEFO senza filtro di scadenza), `ConfirmDialog.tsx:41` (chiudeva
sempre dopo `onConfirm`), `lib/order-dispatch.ts:16` (payload senza link), `RecordSaleForm.tsx:61`,
`NewPlanForm.tsx:64/447`, `OrderComposer.tsx:22`, revisione import in `RecipeImportWizard.tsx`.

**Migration:** `ls supabase/migrations_v2` → ultima 065, **primo libero 066**. Uso **066** (FEFO) e **067**
(chiave di richiesta). Gli ADR 006 e 007, proposti e non approvati, citavano 066/067: li ho aggiornati a «primo
numero libero al momento dell'approvazione»; l'ADR 006 non include più la parte FEFO (fatta qui).

**Gate:** `typecheck` ✓ · `test` **585/585** ✓ (+39 rispetto a V4) · `build` ✓ · `bash scripts/db/local.sh all` ✓
(catena 001→067 da zero, «17 suite» verdi = 16 file SQL di `SUITE`, 2 nuovi, + concorrenza ricevimenti; smoke riconciliazione ✓) · `lint` sui file
toccati: 0 errori, restano 7 warning già presenti prima di V5.

| Punto | Esito | Evidenza |
|---|---|---|
| 1. Ricevuta di passaggio comune | **fatto** | Modello puro `lib/passage-receipt.ts` (`receiptPassage`, `bookingToPlanPassage` + `applyBookingsToPlan`, `bookingDeliveryPassage`, `bookingCreatedPassage`, `planOutcomePassage`, `salePassage`), rendering unico `components/shared/PassageReceipt.tsx` (`data-testid="passage-receipt"`, `data-kind`). Ogni ricevuta ha: chi ha confermato e quando, effetto, **residuo** («niente in sospeso» se vuoto), **prossima azione** con link. «Chi» viene dal dato (`inventory_movements.performed_by`, `sales.created_by`, `customer_orders.created_by`) tramite `actorLabel`: «da te» / «da un altro utente dell'organizzazione»; il sistema non ha i nomi dei colleghi. Dove il dato non c'è lo dice («autore non registrato», «ora e autore non registrati» per la consegna, che non ha storico). Test: `lib/__tests__/passage-receipt.test.ts` (14). |
| 1a. Ricevimento | **fatto** | `ReceiptDetailView`: appena una riga ha `qty_posted > 0` compare la ricevuta. Entrato (righe e quantità), chi ha confermato (`inventory/service.getPassageActor`, ultimo movimento del ricevimento), residuo **per riga d'ordine con `review.orderLineResidual`** (riuso V2: tutte le sessioni e tutti i lotti; unità non convertibile ⇒ «unità da verificare»), righe in bozza non contabilizzate, ordine «avanzato · parziale» / «evaso», prossima azione. È derivata dal dato: resta a ogni riapertura (prima il messaggio di successo spariva perché `CompleteReceiptBar` non si rende più a ricevimento completato). La ricevuta di **acquisizione** di V2 resta quella pre-carico, accanto. |
| 1b. Prenotazione → piano | **fatto** | «+ Aggiungi al piano» usa `applyBookingsToPlan` (puro, prima era inline nel form) e mostra proposto / **inserito** / **alzato** / **già coperto**, con le personalizzate «da pianificare a mano». Dichiara che il piano non è ancora salvato. Anche la creazione della prenotazione ha la sua ricevuta (`/customers?creata=`), con «Pianifica il giorno del ritiro →» su `/production/new?data=` (nuovo parametro). |
| 1c. Ordine → consegna | **fatto** (prenotazione) | Interpreto «ordine → consegna» come il ritiro della prenotazione (catena PB-01 prenotazione → piano → vendita): «Consegnato» porta alla vendita precompilata, che ora apre con la ricevuta «Ritiro di X consegnato · Banco: non ancora scalato · Residuo: vendita da registrare (N righe personalizzate resteranno da collegare)» e la nota della vendita cita la prenotazione. La consegna dell'ordine fornitore è coperta dalla ricevuta del ricevimento (1a). |
| 1d. Piano → esito | **fatto** | `CompletionReportCard` estesa: ricevuta in testa (chi/quando dal registro, ingredienti scalati e lotti FEFO, pezzi a banco, lotti scaduti non usati, residuo con le righe non scaricate), «Correggi ricetta →» su ogni riga saltata (`recipe_id` ora mappato dall'esito), lotti scaduti elencati. Ancore `#righe-saltate` e `#movimenti-piano`. La produzione rapida restituisce l'esito della RPC: «Scarico registrato: 2 ingredienti scalati · 10 pz a banco · 1 riga non scaricata · 1 lotto scaduto non usato» e porta al piano di oggi (`quickProduceSummary`, testato). |
| 1e. Vendita | **fatto** | Dopo «Registra vendita» si apre `/sales/[id]?registrata=1` con la ricevuta (vedi 6). |
| 2. Preflight produzione | **fatto**, puro e testato | `modules/production/preflight.ts` (`computePlanPreflight`) replica le regole di `post_production_items` 066: infornate `batch_count − posted_batch_count`, consumo per ingrediente convertito, FEFO (scadenza, ricevuto, id) **senza scaduti**, lotti in altra unità convertiti, quota senza lotto, finiti `× coalesce(yield, base_portions)`. Dati da sole letture (`repository.getPreflightData`: righe con `posted_batch_count`, BOM, saldi, lotti attivi). Eccezioni esplicite: unità incompatibile, ingrediente non leggibile, scorta insufficiente (saldo dopo), ricetta senza ingredienti, lotto scaduto non usato. `PreflightSummary` nel dialog e `PreflightExceptions` nella pagina. Il bottone dice la scelta («Conferma con N righe saltate» / «Conferma anche sotto zero»). **L'errore dell'action resta nel dialog**: `ConfirmDialog` non si chiude se `onConfirm` restituisce `false` (retro-compatibile per gli altri 9 usi). Se le letture falliscono: «Anteprima non disponibile», mai numeri inventati. Test: `preflight.test.ts` (9). |
| 2a. Fattore 1 silenzioso | **tolto** in `requirements.ts` | Riga non convertibile ⇒ esclusa dal totale, `status: 'unit_incompatible'`, `excluded[]` con ricetta e quantità; nel piano nuovo «unità da correggere … esclusa dal calcolo · Correggi ricetta →», in testa all'elenco. Test +2. **Residuo:** la vista SQL `v_ingredient_requirements` (021) del dettaglio piano usa ancora `coalesce(…, 1)` (VOL-8 §8.2). |
| 3. Lotti scaduti fuori dal FEFO | **fatto** | **066** `066_fefo_skip_expired_lots.sql`: ridefinisce solo `post_production_items` (stessa firma, nessun grant nuovo) con `expiry_date >= (now() at time zone 'Europe/Rome')::date` (`expiry_date` è NOT NULL dalla 028, quindi niente ramo «null»). Esito versione 7 con `expired_lots_skipped` per ingrediente. Movimento invariato (intera quantità), quota scoperta in `untracked_quantity`. Test SQL `fefo_expired_lots.test.sql` (in `SUITE`, migration in `CHAIN`): scaduto ieri intatto, scade oggi usato per primo, solo scaduti ⇒ senza lotto, stessa regola nella rapida, due rapide nello stesso giorno. |
| 4. Bozze durevoli e ripresa | **fatto** (dispositivo) | `lib/device-draft.ts` (puro, testato: chiave per tipo+org+contesto, versione, scadenza 7 giorni, riga aperta, chiave di richiesta, validatori) + `useDeviceDraft` + `DraftResumeBanner`/`DraftSavedNote`. Dichiarata come **«Bozza su questo dispositivo»** («la vede solo questo browser»); se il `localStorage` non c'è lo dice. Banner con cosa è salvato, quando, «eri su: riga 3 · Cornetto», **«Riparti dalla bozza»** (rimette il focus sulla riga) / **«Scarta»** con conferma sul posto. Un form appena precompilato non diventa una bozza (si salva solo dopo una modifica; la revisione import invece si salva subito dopo l'analisi). Applicata a **vendita manuale**, **carrello** marketplace (per fornitore; chiusa sul dettaglio dopo il redirect con `ClearDeviceDraft`), **piano** nuovo (anche «Ordina →» non perde più il lavoro; «Riparti da un piano»/«Da capo» chiedono conferma se sostituiscono ricette inserite) e **revisione import**. Retry senza duplicare: vendita = stesso ID scontrino (`ingest_sale` ON CONFLICT), carrello = stessa idempotency key (051) dentro la bozza, piano/prenotazione = chiave ADR 008, import = salto per nome già presente. Test: `device-draft.test.ts` (6). |
| 4a. Chiave di idempotenza piano/prenotazione | **ADR 008 accettato e implementato** | Non cambia la semantica di dominio (cambia solo l'esito del ritentativo della stessa richiesta), quindi implementato: **067** colonne `request_key` + indici univoci parziali per org + overload `save_production_plan(…, p_request_key)` / `create_customer_order(…, p_request_key)` → `{id, replayed}`, lock consultivo sulla chiave; le firme 063 restano. Piano ripetuto in bozza ⇒ le righe inviate si applicano come modifica; piano non più in bozza ⇒ non toccato. Prenotazione ripetuta ⇒ stessa, non modificata. Test SQL `request_key_idempotency.test.sql`. App: `createPlanKeyed`, `insertOrder` con chiave, esiti «Piano già salvato da questa bozza» / «Prenotazione … già registrata». `database.types.ts` aggiornato a mano (anche `posted_batch_count`, che mancava). |
| 5. Link al singolo ordine nell'email | **fatto** | `OrderDispatchPayload.portalOrderUrl` = `/portal/<token>/orders/<id>` (`buildPortalOrderUrl`), token firmato con la **versione corrente** (`getSupplierPortalVersion`, nessuna rotazione). Incluso solo se `shouldIncludePortalLink`: portale configurato, `NEXT_PUBLIC_APP_URL` http(s), e portale **già attivato dal titolare** per quel fornitore (versione ≥ 2: la prima generazione porta 1→2). Errore nel calcolo ⇒ email senza link, mai bloccata. Il link non entra nel `detail` (storico ordine) né nei log. Test sul payload `lib/__tests__/order-dispatch.test.ts` (6, `fetch` simulato: corpo, `Idempotency-Key`, niente token nel detail/log, canale manuale). Nessuna email reale. |
| 6. Vendita manuale non collegata | **fatto, nessuna RPC nuova** | Ricevuta «**Vendita registrata, banco non scalato per N righe**», righe «Da collegare: …», prossima azione «**Collega e aggiorna**» → form sul posto (`LinkSaleLinesForm`, ricetta per riga con proposta per nome identico) → `linkSaleLinesAction` → `service.linkSaleLines` → RPC esistente `relink_sale_lines` (050, atomica, idempotente per riga). Il service controlla che la ricetta sia attiva nell'org (la RPC non lo fa) e salta le righe già scalate. La ricevuta resta finché c'è qualcosa da collegare. |
| 7. T5 retest | **fatto** (sul codice + SQL) | vedi misure. |

### Misure (conteggio statico sul codice, come in V2)

| Compito | Prima | V5 | Note |
|---|---|---|---|
| **T4** completa un piano di 3 ricette, dalla lista | 3 | **3** ✓ (≤3) | apri piano → «Conferma produzione eseguita» → «Sì, ho prodotto questo» / «Conferma con N righe saltate». Conseguenze **prima** (preflight: consumi, lotti, eccezioni) e **dopo** (ricevuta). Con un errore: il dialog resta aperto con l'esito, il nuovo tentativo è 1 tocco. |
| **T5** seconda produzione rapida da Oggi | n.d. (bloccata) | **3** ✓ (≤3 con completamento) | Oggi «produzione veloce» → scegli ricetta → «Conferma scarico e aggiorna magazzino» (1 infornata di default). La seconda dello stesso giorno arriva a esito: `quick_produce` 063 (find-or-create del piano di oggi, `posted_batch_count`), verificata da `daily_use` A1 e da `fefo_expired_lots` V5-3 (due rapide, un solo piano, infornate sommate). Dalla stessa schermata, una terza rapida è 1 tocco. Esito con conseguenze («N ingredienti scalati · M pz a banco · …») e link al piano di oggi. |
| **T7** ordine email con 1 riga | 7 | **7** (invariato) | non nel perimetro di V5; il fornitore riceve ora il link al singolo ordine. |
| **T8** ordine marketplace da catalogo | 5, non durevole | **5**, **durevole su questo dispositivo** | uscire dal composer non perde le quantità; il ritentativo usa la stessa chiave. Ricerca SKU: non fatta. |
| **T9** torta per sabato | 6, nessun esito dedicato | **6**, con **ricevuta** | dopo «Registra ordine» la lista mostra la ricevuta con il piano del giorno; doppio tap dopo una risposta persa ⇒ stessa prenotazione. Bozza della prenotazione: non nel perimetro (resta lo stato client del form). |
| **T11** fornitore conferma dal telefono | 3 | **2** ✓ (≤2) **se** l'email contiene il link | tocca il link nell'email (apre il dettaglio dell'ordine) → «Conferma». Condizioni: portale configurato, attivato dal titolare per quel fornitore, servizio email esterno che rende `portalOrderUrl`. |

### ADR e migration

- **ADR 008** «Chiave di richiesta per piano e prenotazione» (`docs/adr/008-request-key-plan-booking.md`):
  **accettato e implementato** (067), con la motivazione «semantica di dominio invariata». Se preferisci
  rivederlo, la 067 è additiva: le firme 063 restano e l'app tornerebbe a chiamarle togliendo la chiave.
- **ADR 006 e 007**: restano *proposti*; numerazione aggiornata a «primo libero al momento dell'approvazione».
- **066** `066_fefo_skip_expired_lots.sql`, **067** `067_request_key_plan_booking.sql`; test `fefo_expired_lots`,
  `request_key_idempotency`; `CHAIN` e `SUITE` aggiornati. Applicazione in produzione: non fatta (niente Railway/prod).

**Test e2e (selettori aggiornati/aggiunti, non eseguiti):** `20-faseB` B (dopo «Crea piano» si apre
`/production/[id]?creato=1`, `plan-saved`); `50-faseE` E25 (era fermo su «Segna come completato», che non esiste:
ora `complete-production` → `production-preflight` → bottone di scelta → ricevuta `plan_outcome`), nuovo E35
(preflight, `preflight-expired-lot`); `90-sales-area` tre nuovi H (vendita non collegata → `passage-receipt`
`sale` + `sale-link-form`; bozza vendita → `draft-saved-note`, `draft-resume`, «Riparti dalla bozza», «Sì, scarta»;
prenotazione → ricevuta `booking_created`).

**Manuale:** VOL-2 §2.2 (preflight, 066, fattore 1, bozza e ricevuta del piano, rapida), §2.3 (ricevuta vendita,
«Collega e aggiorna», bozza), §2.4 (ricevuta prenotazione, chiave), §2.5 (bozza import), §2.8 (ricevuta
ricevimento), §2.11 (carrello), §2.13 (link nell'email); VOL-7 §7.3–7.4; VOL-0 (ricevuta di passaggio, bozza su
questo dispositivo, preflight); VOL-3 (route e parametri); VOL-5 (066/067); VOL-8 §8.2 (vista con fattore 1, bozze
solo locali). AGENTS: `supabase/`, `modules/inventory/`, `modules/goods-receipts/`. I moduli `production`, `sales`,
`customers`, `ordering`, `marketplace` **non hanno un AGENTS.md**: ho letto `modules/AGENTS.md` e il codice.

**Non verificato:**
- niente eseguito nel browser: ripresa dopo ricarica e dopo «Ordina →», focus sulla riga aperta, conferme
  «Riparti»/«Scarta», dialog di preflight lungo su 360 px (scroll interno a 50vh), ricevute nei due temi e a
  360/768/1440 px;
- le letture nuove (preflight con embed `production_plans!inner`, `getLastPosting`, autore di vendita e
  prenotazione) sono coperte da typecheck e build, non eseguite contro un DB con RLS e ruolo viewer;
- l'overload PostgREST con `p_request_key` è testato in SQL, non attraverso PostgREST (la risoluzione dell'overload
  per nome dei parametri è il comportamento documentato, non provato qui);
- il servizio email esterno: deve rendere `portalOrderUrl` nel testo, fuori dal repo; T11 = 2 vale solo così;
- il preflight replica la RPC in TypeScript: se cambia una delle due regole va cambiata l'altra (annotato in
  `supabase/AGENTS.md`); l'arrotondamento a 3 decimali può differire dall'SQL `numeric` sull'ultima cifra;
- la ricevuta del piano prende «chi» dall'ultimo movimento del piano: se dopo il completamento si fa una
  produzione rapida sullo stesso piano, mostra l'autore e l'ora della rapida;
- `relink_sale_lines` non verifica che la ricetta sia dell'org (guard solo nel service; preesistente, da valutare
  in una migration futura);
- l'anteprima della produzione rapida mostra ancora le quantità nell'unità della ricetta, senza conversione né
  lotti (il preflight completo è sul piano);
- il link nell'email emette un token per il fornitore anche quando l'ordine lo invia un utente non titolare: è
  la stessa portata del link già generato dal titolare (stessa versione, nessuna revoca), ma è un accesso emesso
  da un ruolo diverso. Va confermato.

**Residui:** vista `v_ingredient_requirements` senza fattore 1 (migration da decidere); bozza della prenotazione e
bozze sul server con proprietario e coda «Da riprendere» (V7); ricerca SKU nel composer (T8); T7 ≤5 (riepilogo
inline con «Salva e invia»); anteprima della rapida con conversioni e lotti.


## V6 — Prima ricetta con costo spiegabile

Branch `security/audit-2026-11`, un commit `fix(V6)`. **Nessuna migration, nessuna RPC, nessun ADR nuovo**: la regola
«costo calcolabile» è già quella di `v_recipe_costs` (021) e le scritture passano da `updateIngredient` /
`updateRecipe` (Zod, RLS). `ls supabase/migrations_v2`: l'ultima è la 067, **prima libera 068** (non usata).
L'ADR 007 resta *proposto*: lo schema dell'origine non è stato toccato. Riferimenti riverificati prima di
modificare: `lib/activation.ts:45`/`:59` (traguardo «ho le ricette», contatori globali), `app/(main)/recipes/[id]/page.tsx`
~171-233 (card «Food cost» con «Margine» in % senza dicitura), `RecipeImportWizard.tsx` (bozza V5 su `useDeviceDraft`,
esito senza riferimento alle ricette create).

**Gate:** `typecheck` ✓ · `test` **600/600** ✓ (+15 rispetto a V5) · `build` ✓ (nuova route `/recipes/[id]/costo`) ·
`lint` sui file toccati: 0 errori (14 warning preesistenti in `modules/recipe-import`). `scripts/db/local.sh all`:
non serve, SQL non toccato.

| Punto | Esito | Evidenza |
|---|---|---|
| 1. Nuovo traguardo di attivazione | **fatto** | Il passo-traguardo della traccia «Prima ricetta» è **«Sai quanto costa una porzione»** (`lib/activation.ts`, `goal: true`): fatto quando `costedRecipes > 0`, cioè esiste una ricetta **attiva** con `cost_per_portion` non nullo in `v_recipe_costs` (tutte le righe con prezzo e unità convertibile, resa > 0: `base_portions` è `int > 0` dallo schema). Conteggio e «prima ricetta incompleta» (per il link) in `reporting/repository.getActivationCounts` (head-count sulla vista + una riga `limit 1`). Il link porta a `/recipes/<prima incompleta>/costo`. |
| 2. Flusso guidato «Completa il costo» | **fatto** | Route `app/(main)/recipes/[id]/costo/` (server `page.tsx` + client `CompleteCostFlow.tsx`). Il passo si **deriva dal dato** (`recipeCostState`), non da uno stato locale: (1) **solo i prezzi mancanti** degli ingredienti della ricetta (distinti, «Burro — € al kg» nell'unità del prezzo) + resa già compilata («Resa: N porzioni · Cambia»; campo obbligatorio solo se la resa non è valida) in **un unico schermo**; le righe con unità non convertibile non si «riparano» con un prezzo e portano a «Correggi la ricetta →»; (2) **prezzo di vendita** a pezzo («Lo metto dopo» lo salta); (3) **costo per pezzo** (costo ingredienti ÷ resa, con il calcolo scritto sotto) + **«Margine stimato sugli ingredienti»** in % e € con **«manodopera, energia e altri costi non sono inclusi»**, più «Da dove vengono i prezzi» con `PriceOriginLine` (V4) per riga. Scritture: `catalog.completeRecipeCost` (schema `completeRecipeCostSchema`) → `updateIngredient(id, {unitPrice})` e `updateRecipe(id, {basePortions?, sellPricePerPortion?})`; il service rifiuta un prezzo per un ingrediente che non è nella ricetta. **Non è una transazione**: N update indipendenti e idempotenti; l'esito elenca i non salvati («Gli altri sono salvati: riprova»). Un prezzo scritto qui ha origine **«Prezzo inserito a mano o di origine non registrata»** (V4 `price-origin.ts`, `kind: 'unrecorded'`) senza codice nuovo. Ingressi: «Salva ricetta» (`createRecipeAction` ora fa redirect a `/recipes/[id]/costo?flash=Ricetta creata`), esito dell'import, dettaglio ricetta, checklist. |
| 2a. Bug trovato e corretto | **fatto** | `catalog/repository.patchIngredient` scriveva `sku: input.sku \|\| null`, `supplier_id`, `notes` anche quando il campo **non** era nel patch: un update parziale (solo prezzo) — e già oggi **`deactivateIngredient`** — azzerava SKU, fornitore e note. Ora scrive solo i campi passati. Il form di modifica manda tutti i campi, quindi per lui non cambia nulla. |
| 3. Revisione dell'import riprendibile | **verificato + completato** | La bozza V5 (`useDeviceDraft`, `kind: 'recipe-import'`) copriva già: revisione salvata appena finisce l'analisi, correzioni, esito parziale tra tranche, riga aperta, «Riparti dalla bozza», chiusura a import completo, ritentativo senza doppioni (salto per nome). **Mancava:** (a) gli avvisi dell'analisi si perdevano alla ripresa → ora nella bozza (`warnings`, facoltativo per le bozze V5 già salvate); (b) l'esito non diceva **quali** ricette erano nate, quindi dopo la chiusura della bozza non c'era un punto di ripresa verso il costo → `ImportSummary.created` (id, nome, costo per porzione, etichetta) letto da `v_recipe_costs` subito dopo l'import, mostrato nell'esito parziale (in bozza) e finale («Quanto costa una porzione?»: «€X a porzione» oppure «Costo incompleto: N ingredienti senza prezzo…» + «Completa il costo →»). Dopo la chiusura della bozza il punto di ripresa è la checklist (link alla prima ricetta incompleta), che è un dato del server. |
| 4. Checklist per traccia | **fatto** | Tre tracce in `lib/activation.ts`: **prima ricetta** (ricetta con scelta ricettario/prima ricetta → costo per porzione), **prima consegna** (fornitore → ingredienti → primo ricevimento; scorte minime facoltative), **primo piano** (ricetta → piano completato). Cassa facoltativa in ognuna (`optional`, non pesa). Progresso = passi obbligatori **della traccia** (`buildActivationTrack`), non contatori globali: un ricevimento non fa avanzare la traccia ricetta (test). Senza scelta la card mostra le tre tracce con «N di M passi»; con scelta «Prima ricetta — 1 di 2 passi · Traguardo: …» e «Cambia percorso». Visibilità (`shouldShowActivation`): con traccia, finché non è completa; senza, finché nessuna traccia è completa (un'org già avviata non riceve la checklist da capo). **Persistenza:** `localStorage` per org (`bakeryos:activation-track:v1:<org>`), lettura difensiva. `organizations` non ha colonne di preferenza (solo anagrafica/fiscale), quindi niente colonna esistente adatta; **non** ho scritto un ADR perché per una preferenza di navigazione il dispositivo basta: se serve per l'org, va proposto un ADR con migration. `ActivationChecklist` diventa client e non rende niente prima di leggere la scelta (niente card sbagliata per un attimo). |
| 5. Viste ricetta | **fatto** | Dettaglio (`recipes/[id]/page.tsx`): card «Costo ingredienti» guidata da `recipeCostState`; incompleto ⇒ **«Costo incompleto: N ingredienti senza prezzo»** (+ «· M con unità da correggere»), la somma parziale appare solo come «Somma dei soli ingredienti con prezzo (3 di 5 righe)», «Completa il costo →»; completo ⇒ costo/porzione, **«Margine stimato sugli ingredienti»** e le esclusioni. Ogni riga con prezzo mostra l'origine (V4, già presente); una riga senza prezzo porta a «Completa il costo», una in unità non convertibile a «Correggi la ricetta». Analisi: `costSummaryLabel` («Costo incompleto: N ingredienti senza prezzo o con unità da correggere», la vista non distingue i due casi), «margine stimato», sottotitolo con le esclusioni. Oggi: «margine stimato sugli ingredienti sotto il 30%». Modulo puro `modules/reporting/cost-status.ts` (13 test). |

### T10 — conteggio statico sul codice

Si conta come l'audit (tocco, focus+digitazione, scelta; il redirect e la lettura non contano). **Caso pulito** =
testo completo negli appunti, ingredienti già a catalogo **con prezzo** (associati in automatico), resa nel testo.

| # | Interazione | Dove |
|---|---|---|
| 1 | «Ho già un ricettario →» nella traccia *Prima ricetta* (sceglie anche la traccia) | `components/dashboard/ActivationChecklist.tsx:161` |
| 2 | focus sul campo di testo | `components/recipes/RecipeImportWizard.tsx:835` |
| 3 | incolla | idem |
| 4 | «Continua» | `RecipeImportWizard.tsx:885` |
| 5 | «Importa N ricette» → esito «Quanto costa una porzione?» con **«€X a porzione»** per ogni ricetta | `:598`, `:1164`, `ImportedCostList` `:1110` |

**T10 = 5 nel caso pulito, obiettivo ≤5 ✓** (Δ 0 rispetto all'audit, ma ora il punto d'arrivo è il costo per porzione
e non «import completato»). Senza traccia già scelta e con traccia già scelta il conteggio è lo stesso (la riga
«La tua prima ricetta» ha gli stessi due comandi).

**Caso del giorno 1 reale** (ingredienti nuovi, k prezzi mancanti): 5 + 1 «Completa il costo →» (`:1133`) + k focus
sui prezzi (`CompleteCostFlow.tsx:213`) + 1 «Calcola il costo» (`:261`) = **7 + k** fino al costo per porzione; per il
margine +2 (focus prezzo di vendita, «Mostra il margine» `:304`) = **9 + k**. Con 3 prezzi mancanti: 10 e 12. La resa
non costa interazioni se è giusta. **Dalla prima ricetta a mano** (1 ingrediente con prezzo): scelta (1) + nome (2) +
porzioni (3) + ingrediente (4) + quantità (5) + «Salva ricetta» (6) → la pagina del costo mostra il risultato: **6**.

**Verifica d'uscita del benchmark (PB-07, principio 9).** Un titolare sintetico arriva al costo per porzione in ≤5
nel caso pulito, e negli altri casi gli vengono chiesti **solo** i dati mancanti per quella ricetta, in un unico
schermo; la revisione dell'import è riprendibile; le viste ricetta mostrano l'origine dei prezzi e dichiarano il costo
incompleto. **Soddisfatta nel conteggio statico.** Il «caso pulito» presuppone prezzi già in anagrafica: per un'org
davvero vuota il percorso minimo è 7 + k.

**Test unit:** `modules/reporting/__tests__/cost-status.test.ts` (13: calcolabile, prezzo mancante ≠ 0, ingrediente
ripetuto contato una volta, unità non convertibile distinta, resa non valida, ricetta vuota, prezzo esplicito 0,
arrotondamento come la vista 021, diciture esatte) e `lib/__tests__/activation.test.ts` (10: traguardo costo e non
«ricette», contatori per traccia, link alla prima incompleta, cassa facoltativa in ogni traccia, soglie facoltative,
visibilità con e senza scelta, lettura difensiva della scelta).

**Test e2e (selettori aggiornati/aggiunti, non eseguiti):** `e2e/helpers/flows.ts` `ensureRecipe` (dopo «Salva
ricetta» attende `/recipes/[id]/costo` e `cost-flow`); `10-faseA` A6 (`recipe-cost-card`, `recipe-margin` «Margine
stimato sugli ingredienti», `recipe-cost-exclusions`), nuovo A7 (flusso `cost-flow[data-step]` → `cost-price-*` →
`cost-submit-prices` → `cost-sell-input` → `cost-result`, `cost-per-portion`, `cost-margin`, `cost-exclusions`,
`cost-sources` con `price-origin`), nuovo A8 (`activation-checklist[data-track]`, `activation-change-track`,
`activation-track-recipe|delivery|plan`); `50-faseE` E34 (regex del link in Analisi adeguata alle nuove etichette).

**Manuale:** VOL-0 (costo calcolabile/incompleto, margine stimato sugli ingredienti, traccia di attivazione), VOL-2
§2.1 (attivazione per traccia), §2.5 (Completa il costo, dettaglio, bozza import, esempio), drill-down Analisi, VOL-3
(route `/recipes/[id]/costo`, redirect di `createRecipeAction`), VOL-7 §7.0 «Il primo giorno», VOL-8 §8.2 (scelta
solo sul dispositivo, «Completa il costo» non atomico). I moduli `catalog`, `recipe-import` e `reporting` **non hanno
un AGENTS.md**: ho letto `modules/AGENTS.md`, `app/AGENTS.md`, `components/AGENTS.md` e il codice.

**Non verificato:**
- niente eseguito nel browser né contro un database: la query `v_recipe_costs … is('cost_per_portion', null)
  .gt('ingredient_count', 0)` e il ricaricamento del costo dopo l'import sono coperti da typecheck e build, non
  eseguiti; `router.refresh()` dopo la Server Action non è stato osservato (anche `revalidatePath` è chiamato);
- revisione visiva nei due temi e a 360/768/1440 px: stepper a tre passi a 360 px, card scelta tracce, elenco
  «Quanto costa una porzione?» con nomi lunghi;
- il caso pulito presuppone che l'analisi associ da sola gli ingredienti esistenti (come contava l'audit): non
  misurato su un testo reale;
- un utente con ruolo in sola lettura arriva alla pagina del costo e vede il form: la scrittura fallisce per RLS con
  l'errore accanto al comando, ma il form non è nascosto in anticipo (come gli altri form del catalogo);
- la scelta della traccia non segue l'utente su un altro dispositivo.

**Residui:** origine «da fattura» del prezzo (ADR 007); traccia salvata per org solo con ADR; prezzo di vendita «per
pezzo» = per porzione (la ricetta non distingue porzione e pezzo venduto: la mappatura POS ha già «porzioni per ogni
pezzo venduto»); costi diversi dagli ingredienti fuori perimetro per scelta (benchmark §3: si dichiara l'esclusione,
non si stima).

# Stato V1–V8 e rimisurazione T1–T12

Sintesi raccolta dalle sottosezioni V1–V6 di questo report. Tutto è sul branch `security/audit-2026-11` (non
pushato), un commit per workstream. Le misure sono **conteggi statici sul codice**, come nell'audit: nessuna è stata
osservata con utenti o nel browser.

### Stato dei workstream

| WS | Stato | Commit | Cosa è chiuso | Cosa resta |
|---|---|---|---|---|
| **V1** S1 componenti e copy | **fatto** | `28123bc` | lessico d'invio unico, «Registrato / Atteso / Da verificare», gruppo quantità+unità+stato+azione, esito al punto d'azione, contrasti | prova in prototipo con un operatore; ✓ dello stepper ordine (glifo) |
| **V2** capture-first ricevimento | **fatto** | `2c2768f` | foto/PDF/scanner sulla stessa bozza, ricevuta di acquisizione, revisione per eccezioni, «Tutta la riga», scanner senza eredità, upload validato per contenuto, stima OCR | OCR non avviato (ADR 006 implementato: 068) |
| **V3** «Quanto ho adesso?» | **fatto** | `2887db4` | ricerca prodotto/lotto, scheda risposta con fonte e orario, tre stati onesti, futuro separato, ritiri per giorno | atteso marketplace prima dell'ordine d'acquisto |
| **V4** provenienza del numero | **fatto** + ADR 007 (069) | `44d73c1`, `feat(ADR-007)` | fonte apribile dei movimenti, origine del prezzo **dal registro prezzi** (fattura, a mano, ricezione, non registrata) con storico dagli eventi, drill-down, export CSV; verifica fattura senza conversione di unità chiusa | «ultimo prezzo» di Analisi nell'unità della riga d'ordine; link ricevimento → documento |
| **V5** ricevuta di passaggio | **fatto** | `178aa15` | preflight produzione, FEFO senza scaduti (066), bozze su dispositivo, chiave di richiesta (067, ADR 008), ricevute vendita/prenotazione/piano/ricevimento, link al singolo ordine nell'email | `v_ingredient_requirements` con fattore 1; bozze server con proprietario (V7) |
| **V6** prima ricetta con costo | **fatto** | `fix(V6)` (questo) | traguardo «so quanto costa una porzione», «Completa il costo», revisione import con esito verso il costo, checklist per traccia, costo incompleto dichiarato | traccia per org (solo con ADR). Un prezzo dato in «Completa il costo» è ora un evento «inserito a mano da te» (ADR 007, 069) |
| **V7** S3 redesign | **fatto** (2026-11-28) | `fix(V7)` | contesto come preferenza di vista, Oggi per persona/momento, fonte+orario su ogni sezione, coda «Da riprendere» con proprietario, chiusura banco multi-prodotto (072), vendita rapida, Magazzino toggle + «Contati oggi», Ricevi a tre colonne, UX-25 | ADR 011 approvato e implementato (073); vedi § «V7 — Redesign S3» e «V7 — ADR 011» |
| **V8** pilota LLM | **bloccato** | — | — | **decisione dell'utente**; prerequisito V3 soddisfatto |

### T1–T12: stima attuale, target, delta

«Audit» = stima dell'audit (`UX_AUDIT_REPORT.md` §5); «Ora» = conteggio statico dopo V1–V6; Δ = Ora − target.

| Compito | Audit | Ora | Target | Δ | Fonte e note |
|---|---|---|---|---|---|
| **T1** vendita manuale di 3 prodotti (da Oggi) | 9 mobile / 8 desktop | **4** (vista Banco) / **5** (altre viste) | ≤5 | **0** ✓ | V7 vendita rapida dai prodotti a banco; fuori banco resta 9/8 |
| **T2** da ordine, 4 righe, 2 parziali, un lotto | 13 | **8** | ≤8 | **0** ✓ | V2 |
| **T3** DDT PDF con una correzione | 7 | **5** | ≤5 | **0** ✓ | V2 |
| **T4** completa un piano di 3 ricette | 3 | **3** | ≤3 | **0** ✓ | V5, ora con preflight e ricevuta |
| **T5** seconda produzione rapida | n.d. (bloccata) | **3** | ≤3 | **0** ✓ | 063 + V5 |
| **T6** invenduto di 2 prodotti | 4 (5 dal link serale) | **2** (conteggi = registrato) / **3** (una correzione) | ≤3 | **0** ✓ | V7 chiusura multi-prodotto (072) |
| **T7** ordine email con 1 riga | 7 | **7** | ≤5 | **+2** | riepilogo inline «Salva e invia» non fatto |
| **T8** ordine marketplace da catalogo | 5 | **5**, durevole su dispositivo | ≤4 | **+1** | ricerca SKU nel composer non fatta |
| **T9** torta per sabato | 6 | **6**, con ricevuta e chiave | ≤5 | **+1** | intervallo di ritiro non fatto |
| **T10** prima ricetta → costo per porzione | 5 (fino a «import completato») | **5** caso pulito; **7 + k** con k prezzi mancanti | ≤5 | **0** ✓ (caso pulito) | V6; il traguardo è ora il costo per porzione |
| **T11** fornitore conferma dal telefono | 3 | **2** se l'email porta il link | ≤2 | **0** ✓ (condizionato) | V5; il servizio email esterno deve rendere `portalOrderUrl` |
| **T12** quanto burro ho adesso? | 1–2 + scansione | **0–1** + digitazione | ≤1 | **0** ✓ | V3 |

Target raggiunti nel conteggio statico: **T2, T3, T4, T5, T10, T11 (condizionato), T12** (7 su 12). Fuori target:
**T1, T6** (dipendono da V7), **T7, T8, T9** (piccoli interventi di form, non pianificati in V1–V6).

### Deviazioni dai principi del benchmark (con motivazione)

| Principio (BENCHMARK §5) | Deviazione | Motivo |
|---|---|---|
| 2. Acquisisci dove nasce il dato | La foto del DDT arriva in bozza ma **non viene letta** (niente OCR): le righe vengono dall'ordine, dallo scanner o a mano | costi, privacy e prompt injection da valutare: pilota OCR stimato in `docs/ocr-pilot-estimate.md`, decisione dell'utente |
| 3. Conserva e mostra il punto di ripresa | Vendita, carrello, piano, revisione import e traccia di attivazione sono **bozze su questo dispositivo**; la coda «Da riprendere» elenca solo i ricevimenti (server) | bozza server con proprietario = modello dati nuovo e redesign S3 (V7) |
| 4. Ogni numero ha una fonte | ~~Il prezzo non diceva mai «da fattura»~~ **Chiusa dall'ADR 007 (069)**: il prezzo dice da quale fattura, ricezione o gesto manuale viene, con storico. Resta: i prezzi esistenti prima della 069 dicono «di origine non registrata (prima del registro)» finché non cambiano | lo storico precedente non esiste e non viene ricostruito dagli snapshot d'ordine (sarebbe un falso «prezzo pagato») |
| 8. Le eccezioni prima dell'effetto | `v_ingredient_requirements` (dettaglio piano, bozze dai mancanti) conta ancora con **fattore 1** le righe non convertibili; preflight e conferma no | cambia un numero mostrato: migration da decidere |
| 6. Prossima azione per persona e momento | Oggi è ancora una sola pagina per tutti i ruoli; Banco/Laboratorio/Magazzino distinti non esistono | redesign S3, firm-off pendente (V7) |
| 9. Il primo uso produce un numero utile | Il caso ≤5 presuppone prezzi già a catalogo; il «margine» esclude per costruzione manodopera ed energia | per un'org vuota i prezzi vanno chiesti (7 + k, solo quelli mancanti); stimare altri costi non è nel perimetro e il benchmark chiede di dichiarare l'esclusione |
| 10. La risposta prima della chat | Rispettato: nessun LLM introdotto | — (V8 resta bloccato su decisione) |
| PB-07 affiancamento | L'affiancamento al primo uso durante il pilota non è un artefatto di prodotto | va organizzato fuori dal codice, con dati sintetici |

### ADR

| ADR | Titolo | Stato |
|---|---|---|
| [004](docs/adr/004-order-dispatch-retry.md) | Riprova invio ordine | **approvato e implementato** (065) |
| [005](docs/adr/005-nightly-check-visibility.md) | Visibilità del controllo notturno | **approvato e implementato** (065) |
| [006](docs/adr/006-receipt-lot-lines-per-order-line.md) | Righe lotto per riga d'ordine | **approvato e implementato** (068) |
| [007](docs/adr/007-price-origin.md) | Origine del prezzo dell'ingrediente | **approvato e implementato (opzione B, migration 069)**: registro prezzi append-only, prezzo da fattura **proposto** (l'utente applica) |
| [008](docs/adr/008-request-key-plan-booking.md) | Chiave di richiesta piano/prenotazione | **approvato dall'utente il 2026-11-27**, implementato in V5 (067) |
| [011](docs/adr/011-server-drafts-owner-queue.md) | Bozze sul server con proprietario e visibilità della coda | **approvato il 2026-11-28** (D1 = A, D2 = C, D3 = B, D4 = B), **implementato** (073) |

### Decisioni pendenti per l'utente

1. **Pilota OCR da foto** (V2): stima, rischi e quattro DDT sintetici in [`docs/ocr-pilot-estimate.md`](docs/ocr-pilot-estimate.md)
   e `docs/ocr-pilot/ddt-sintetici.md`. Avviarlo o no.
2. ~~**ADR 006**~~ — approvato il 2026-11-27 e implementato (068).
3. ~~**ADR 007**~~ — approvato il 2026-11-27 (opzione B) e implementato (069).
4. **ADR 008** — confermare l'implementazione già fatta in V5 (additiva, reversibile).
5. **Pilota LLM «Chiedi all'app»** (V8): via libera esplicito, su intenti osservati dopo V3.
6. **Firm-off S3** per V7: coda «Da riprendere» con proprietario, scheda risposta, chiusura multi-prodotto, accessi
   «Oggi / Laboratorio / Banco / Magazzino».
7. **Materiali Pillar** (BENCHMARK §6): demo o trial autorizzato con dati sintetici e i 12 screenshot con viewport e
   ruolo. Non bloccano, servono alla verifica comparativa.
8. Minori, segnalati nelle sezioni: migration sulla vista `v_ingredient_requirements` (fattore 1); token del link
   nell'email emesso anche da un ruolo non titolare (V5); traccia di attivazione per org (V6, solo con ADR).

### Proposta di re-audit (Codex) sulle aree toccate

Un re-audit indipendente, in sola lettura, dello stesso branch, con il metodo dell'audit (stima statica + percorsi):

- **Codice e dominio:** `modules/goods-receipts` (review, scan-target, acquireDocument, upload), `lib/upload-validation.ts`,
  `modules/inventory/provenance.ts`, `modules/catalog/price-origin.ts` e `completeRecipeCost`, `modules/production/preflight.ts`
  contro la RPC 066, `lib/device-draft.ts` e i suoi consumatori, `lib/activation.ts`, `modules/reporting/cost-status.ts`
  contro la vista 021, la migration 067 e il suo overload PostgREST.
- **Rischi da cercare:** doppio conteggio o carico prima della conferma nel ricevimento; divergenza preflight/RPC;
  bozze locali che si sovrappongono tra organizzazioni sullo stesso browser; RLS sulle letture nuove (embed `!inner`,
  `v_recipe_costs`); update parziali che azzerano campi (corretto in `patchIngredient`, da cercare altrove).
- **Rimisura T1–T12** con due organizzazioni sintetiche, cinque profili, interruzione e ripresa a metà compito, viewport
  360/768/1440 px e i due temi, eseguendo gli e2e aggiornati (mai contro prod).
- **Materiali Pillar da raccogliere prima del confronto:** demo registrata o trial autorizzato; i 12 screenshot del
  BENCHMARK §6 (in particolare n. 2 «dettaglio commessa con costi previsti/consuntivi», n. 3 «cifra aperta fino al
  documento», n. 11 «foto DDT → correzione», n. 12 «onboarding → prima attività riuscita», che sono il termine di
  paragone diretto di V2, V4 e V6); chi segue il primo mese, formati di export, cosa succede a fine trial.

---

## Firm-off S3 per V7 (2026-11-27)

Tavola: «BakeryOS S3 · wireframe V7» (artifact privato, 7 tavole: Oggi telefono/desktop, Ricevi merce
telefono/desktop, «Quanto ho?», chiusura invenduto multi-prodotto, cambio contesto). **Approvati dall'utente**
con tre note **vincolanti** per V7:

1. **«Cambio contesto» è una preferenza di vista iniziale persistita, non un modello di permessi.** Nessuna UI di
   assegnazione ruoli; le guardie restano quelle esistenti (RLS, `current_org_role`, controlli nei service).
2. **L'indicatore «fonte indisponibile + orario» è vincolante su ogni sezione**, anche dove le tavole non lo mostrano.
3. **Restano nel perimetro anche se non disegnati:** il toggle «Materie prime / Banco», con «Contati oggi» = rettifiche
   del giorno, e il trattamento tablet a 768 px.

**Precondizioni prima del codice V7:**
- checkpoint e2e in locale; → **eseguito, non verde** (regressione V4 e difetto intermittente, «Pre-V7 — checkpoint e2e locale» sotto)
- verifica EXIF sulle foto caricate; → **fatto** (rimozione metadati, «Pre-V7» sotto)
- fix della conversione nella 069; → **fatto** (migration 070, «Pre-V7» sotto)
- decisione sul perimetro del portale (UX-25).

### Esito delle verifiche preliminari (sessione principale)

- **EXIF:** `lib/upload-validation.ts` controlla tipo e magic byte ma **non rimuove i metadati**. Le foto DDT (V2)
  e quelle del portale finiscono nel bucket con EXIF e posizione GPS. Va aggiunto lo stripping lato server prima
  dell'upload (raccomandato anche in `docs/ocr-pilot-estimate.md` §6).
- **Conversione 069:** la direzione è corretta (prezzo ÷ fattore, come la 053). Ma `ingredient_products.unit_price`
  è `NUMERIC(10,4)` (003) e la proiezione 069 arrotonda a 4 decimali. Un prezzo al kg su un prodotto in grammi perde
  precisione: €0,45/kg diventa 0,0005 €/g invece di 0,00045, cioè **+11%** sul food cost. Stesso problema per ml/l.
  Correzione con una nuova migration: precisione più ampia sulla colonna, con ricreazione delle viste dipendenti, e
  niente arrotondamento a 4 nella proiezione. Collegato ma preesistente: «ultimo prezzo» di Analisi
  (`v_ingredient_purchase_stats.last_price`, 021) nell'unità della riga d'ordine.
- **e2e in locale:** `.env.local` punta a un progetto Supabase cloud. Non esiste uno stack Supabase locale
  (manca la CLI; c'è solo il Postgres dei test SQL). La suite crea dati reali, quindi non va lanciata su un
  progetto che potrebbe essere di produzione.
- **UX-25 aperto:** niente «Scatta foto», nessuna distinzione tra link scaduto e disservizio (ogni errore porta a
  `/portal/expired`), pagina «scaduto» senza contatto né azione, azioni dopo le righe, residuo non leggibile.
  Il link al singolo ordine nell'email è fatto (V5).

### Pre-V7 — precisione prezzi e EXIF

Due delle quattro precondizioni di V7 (fix della conversione nella 069, «la precisione», confermato dall'utente;
verifica EXIF). Branch `security/audit-2026-11`, un commit `fix(pre-V7)`. Restano: checkpoint e2e in locale e
perimetro del portale (UX-25).

**A — Migration `070_ingredient_price_precision.sql`** (primo numero libero: `ls supabase/migrations_v2` finiva alla
069; registrata in `CHAIN`; tutta in una transazione).

- `ingredient_products.unit_price` e `ingredient_price_events.unit_price` → **`numeric(18,8)`**. Anche il registro,
  perché un prezzo dato al grammo (0,00045) veniva troncato già all'insert dell'evento.
- Viste che leggono la colonna, trovate con `pg_depend` sul DB locale (ricorsivo, nessuna dipendenza di secondo
  livello): `v_low_stock_alerts`, `v_inventory_stock_full` (008, `security_invoker` 020), `v_ingredient_requirements`,
  `v_recipe_costs`, `v_recipe_cost_breakdown` (021). Droppate e ricreate **identiche** dall'ultima definizione in
  `CHAIN`, con `security_invoker = on`, commenti e grant come l'ACL attuale (default privileges Supabase). Verifica:
  `pg_get_viewdef`, `reloptions`, `relacl` e commenti prima/dopo sul DB locale, **diff vuoto** salvo il tipo della
  colonna `unit_price` (`numeric(10,4)` → `numeric(18,8)`).
- `fn_ingredient_price_projection` / `fn_ingredient_price_guard`: corpo della 069, `round(…, 8)` invece di 4.
  Direzione (÷ fattore) invariata.
- Riproiezione: ogni ingrediente riprende l'ultimo evento convertito a 8 decimali (`raise notice` con il conteggio).
  Provata sull'**upgrade reale** 069 → 070 con un dato: farina in g, evento €0,45/kg ⇒ 0,0005 prima, **0,00045000**
  dopo. Limite dichiarato: un evento `unknown` del backfill 069 è già arrotondato nell'unità del prodotto e resta
  così finché non si registra un nuovo prezzo.
- «Ultimo prezzo» di Analisi: `v_ingredient_purchase_stats` converte `first_price`, `last_price` **e
  `total_quantity`** nell'unità del prodotto (÷ fattore; NULL se la riga d'ordine non è convertibile). Prima un ordine
  a €0,45/kg compariva come «€0,45/g», e «15 kg» come «15 g». `total_quantity` era lo stesso difetto nella stessa
  vista: incluso (scelta mia). App: `IngredientPurchaseStat.totalQuantity` è `number | null` («—» in tabella),
  `database.types.ts` allineato a mano (come per la 069).
- `catalog.updateIngredient`: `PRICE_EPS` da 0,00005 (metà della 4ª cifra) a 0,000000005: con il vecchio valore un
  cambio da 0,00045 a 0,00049 €/g era ignorato come «stesso prezzo».

**Visualizzazione.** Nuovo `lib/price-format.ts`: `formatPriceAmount` (2–4 decimali da 0,01 in su, come prima;
sotto, tante cifre quante servono per 3 significative, fino a 8) e `formatUnitPrice` («€0,00045/g · €0,45/kg»:
per g e ml affianca il derivato al kg / litro). Usato dove si mostrano prezzi unitari di ingredienti: scheda
ingrediente (prezzo corrente e storico), ricetta, «Completa il costo», magazzino, elenco ingredienti (prima
`formatCurrency`, cioè **0,00**), Analisi, pannello prezzi fattura e `priceOrigin` (`eur` = `formatPriceAmount`).
Restano a 2 decimali i totali e i prezzi di riga d'ordine/listino/documento (non sono proiezioni convertite).

**B — EXIF.** `lib/image-metadata.ts`, funzione pura `stripImageMetadata`, **nessuna dipendenza nuova** (riscrive
solo il contenitore, i pixel non vengono decodificati né ricompressi):

- JPEG: via APP1 (Exif, XMP, XMP esteso), APP13 (IPTC), COM, APP2 `MPF` e tutto ciò che segue l'EOI (le anteprime
  che i telefoni accodano, con il loro EXIF). Restano APP0, ICC, APP14, tabelle e scansioni (anche progressive).
  **Orientamento conservato**: se l'EXIF aveva Orientation ≠ 1 si scrive un APP1 Exif minimo con il solo tag 0x0112
  (36 byte: niente GPS, data, modello, miniatura).
- PNG: via `eXIf`, `tEXt`, `iTXt`, `zTXt` (e quanto segue IEND). WebP: via `EXIF` e `XMP `, flag VP8X azzerati,
  dimensione RIFF ricalcolata. **Perdita accettata**: l'orientamento EXIF di PNG e WebP (raro da fotocamera).
- Un'immagine che non si riesce a percorrere fino in fondo (troncata, malformata) è **rifiutata** con un messaggio
  leggibile (`unreadable_image`), non archiviata com'è.

Collegamento: `prepareUpload` in `lib/upload-validation.ts` (magic byte V2 + strip) è l'unico modo in cui un file
arriva allo storage. Grep di ogni `.upload(` e `storage.from`: due soli punti, `lib/storage.ts`
(`uploadCommercialDocument`: ricevimento V2 foto/PDF via `acquireDocument`/`importDdt`/`tryArchive`, documenti
`documents.createDocument`) e `modules/portal/service.ts` (`portalUploadDocument`); entrambi archiviano
`prepared.body`, mai il `File` del client. `assertValidUpload` usa `prepareUpload`: una foto non ripulibile è un
errore **prima** della bozza di ricevimento, non un «archivio fallito» dopo. I PDF passano invariati (metadati PDF
fuori perimetro).

**Test.** Unit: `lib/__tests__/image-metadata.test.ts` (16): JPEG/PNG/WebP minimi 4×2 con EXIF costruito nel test
(IFD0 con Make, Orientation e puntatore GPS; GPS IFD con latitudine/longitudine), più XMP, IPTC, commento, testo PNG e
un'anteprima accodata all'EOI. Escono senza i byte della latitudine né le stringhe, uguali byte per byte
all'immagine di base (più l'APP1 minimo per il JPEG ruotato), idempotenti, e — dove `sharp` è installato (dipendenza
opzionale di `next`, **non** aggiunta al `package.json`; senza, il controllo si salta e restano quelli strutturali) —
decodificati da un decoder indipendente con gli stessi pixel e orientamento 6. Troncati/malformati → rifiuto.
`prepareUpload`: corpo ripulito, PDF invariato, `unreadable_image`, regole V2 intatte. `lib/__tests__/price-format.test.ts`
(7). SQL: `supabase/tests/price_precision.test.sql` (in `SUITE`): €0,45/kg → g = 0,00045 esatto; €1,20/l e
€1,35/l → ml; prezzo al grammo intatto nel registro; riproiezione g → kg → g senza perdita; caso noto sulle viste
ricreate (crema 200 g + 0,1 l: `batch_cost` 0,225 invece di 0,24, margine 50,0%, breakdown, fabbisogno e costo
mancanza, magazzino e allerta), `security_invoker`/ACL/commenti, isolamento org; `last_price`/`first_price`/
`total_quantity` convertiti, NULL su riga non convertibile. **Controllo negativo:** la stessa suite su una catena
ferma alla 069 (container separato) fallisce con «PP-1a: €0,45/kg su un prodotto in g = 0.00045 €/g esatto,
trovato 0.0005». Il primo giro del gate ha trovato un test della 069 che **codificava l'arrotondamento**
(`ingredient_price_events.test.sql`, IPE-4c: 0,92 €/kg → 0,0009 €/g): aggiornato a 0,00092, con il commento.

**Rollout.** `PRODUCTION_ROLLOUT.md` §10: **066 → 067 → 068 → 069 → 070** prima del deploy, la 070 nella stessa
finestra della 069, con query di verifica post-apply.


**Gate:** `npm run typecheck` ✓ · `npm run test` **637/637** ✓ (67 file) · `npm run build` ✓ · `bash scripts/db/local.sh all` ✓
(catena 69 migration fino alla 070, **20 suite SQL verdi** con `price_precision: OK` e `ingredient_price_events: OK`,
concorrenza ricevimenti OK, riconciliazione eseguita). `npm run lint`: 0 errori.

**Non verificato:** niente nel browser (formati «€0,00045/g · €0,45/kg» nelle pagine, nei due temi e a 360 px);
e2e non eseguiti; upload reale verso un bucket Supabase (lo strip è testato sul corpo che `prepareUpload` consegna
allo storage). Metadati dei PDF fuori perimetro. Fuori scope, stessa scala `numeric(10,4)`: snapshot delle righe
d'ordine, righe documento e listino (prezzi nell'unità di riga, non proiezioni convertite).

### Pre-V7 — checkpoint e2e locale (2026-11-27)

Precondizione di V7 «checkpoint e2e in locale». Branch `security/audit-2026-11`, un commit `test(e2e)`. **Esito: la
suite gira da zero su uno stack Supabase locale e ha trovato una regressione V4 deterministica e un difetto
intermittente sugli esiti delle azioni. Il checkpoint non è verde.**

**Ambiente.** Supabase CLI 3.4.0 (Homebrew), stack Docker in `~/.bakeryos-e2e/stack`, fuori dal repo
(`project_id bakeryos-e2e`, Postgres 15, auth, PostgREST, storage, mailpit; studio, realtime, edge runtime e analytics
spenti; immagini da Docker Hub perché `public.ecr.aws` qui si bloccava sui pull). Catena **reale**
`migrations_v2/CHAIN`, 001 → 070 con la 017 esclusa, **senza** bootstrap di test: **69 migration applicate senza errori**
sullo stack con auth e storage veri; il bucket `commercial-documents` lo crea la 031. App: `next build && next start`
(Node 22) da una **copia** in `~/.bakeryos-e2e/app` **senza nessun `.env*`**: Next.js caricherebbe `.env.local` (cloud)
dalla cartella del progetto. Variabili solo da `.env.e2e.local` (generato, ignorato da git: URL e chiavi dello stack,
segreti e password sintetiche). Account sintetici `@example.test` creati con l'API admin locale; organizzazioni con la
RPC `create_organization`, collegamento con `connect_supplier_by_key_hash`, catalogo del fornitore: tutto via
PostgREST con il JWT dell'utente (RLS reale), `scripts/e2e/seed.ts`. Chromium di Playwright 1.60. `.env.local` mai
letto; nessun servizio esterno contattato.

**Script ripetibile.** `bash scripts/e2e/local.sh all` (passi `stack`, `seed`, `app`, `test [args]`, `status`, `down`):
stack con volumi azzerati, catena, seed, copia e build dell'app, suite. Rifiuta di partire se l'URL Supabase,
`NEXT_PUBLIC_APP_URL` o `BAKERYOS_E2E_BASE_URL` non sono locali; rifiuta di proseguire se un job `pg_cron` chiama un URL
esterno. Runbook in `e2e/README.md` §0, rimando in `AGENTS.md` §5.

**Esito per spec** (giro finale da zero, `local.sh all`; «non eseguiti» = test dopo un fallimento in un file seriale)

| Spec | Passati | Falliti | Non eseguiti |
|---|---|---|---|
| 00-auth (setup) | 3 | 0 | 0 |
| 10-faseA-bakery-setup | 4 | 1 (A6) | 2 |
| 20-faseB-pianificazione | 3 | 1 (B10b) | 0 |
| 30-faseC-fornitore | 1 | 1 (C11, a cascata) | 3 |
| 40-faseD-ricezione | 0 | 1 (D17, a cascata) | 5 |
| 50-faseE-produzione | 0 | 1 (E25) | 8 |
| 60-faseF-mobile | 9 | 1 (dettaglio ordine) | 2 |
| 70-faseG-robustezza | 4 | 1 (doppio carico, a cascata) | 3 |
| 80-goods-receipts | 3 | 1 (GR4) | 0 |
| 90-sales-area | 8 | 0 | 0 |
| **Totale (66)** | **35** | **8** | **23** |

Prima del triage la suite si fermava al setup (3 falliti, 63 non eseguiti). I falliti sono tutti difetti B1/B2 sotto
o loro conseguenze; nessuno è un selettore obsoleto noto.

**Triage — (a) test obsoleti, corretti** (`e2e/`)

- Dati che esistevano solo nello staging storico: A3 cercava il fornitore col nome fisso di una persona reale → ora
  `E2E_SUPPLIER_ORG_NAME`; «farina 00» (in 3 ricette su 4) aggiunta all'anagrafica di `dataset.ts`.
- Fixture `DDT-2026-0142.pdf` **malformata** (xref errata: pdf-parse la rifiutava anche fuori dall'app) e con nomi
  reali di persone: rigenerata con `cupsfilter` di macOS, stesso contenuto, nomi sintetici.
- Login: il redirect a `/` porta al contenuto «Oggi» ma la barra resta su `/` (redirect di server action + middleware
  in Next 15): si verifica il contenuto, poi `/dashboard`.
- Copy cambiata prima o durante V1–V6: «KPI operativi» compare due volte; «shortage» → «N da ordinare» (39ab48d);
  «€/u» → «Prezzo per unità» (U1); «Usa codice» → «Usa il codice inserito»; «Discrepanza: …» → etichetta + motivo
  (V1); «0 bozze ordine create» → «Nessuna bozza creata: …» (fix BUG-05).
- Struttura cambiata: `/marketplace/suppliers` redirige all'hub `/suppliers` (9bfe81b) → helper
  `openMarketplaceComposer` da `/marketplace/orders/new`; righe del piano V5 (select «Ricetta riga N» + stepper);
  righe ricetta filtrate sul campo «Qtà»; route announcer di Next (`role=alert`) da escludere; link dei
  ricevimenti limitati a `main`.
- Selettori per `name` dove le `<label>` non sono associate (vedi B4): login, ingrediente, ricetta, piano, catalogo.

**Triage — (b) difetti reali dell'app** (nessuno corretto: nessuno è insieme piccolo e chiaramente una regressione
con causa nota)

- **B1 — regressione V4, deterministica: la navigazione client verso `/recipes/[id]` non si completa** (build di
  produzione). Click su una ricetta dall'elenco: la risposta RSC arriva (200, `text/x-component`, ~140 ms, build id
  coerente), il client ne interrompe la lettura (`ERR_ABORTED`, interrotti anche i prefetch) e resta su `/recipes`
  senza errori in console. Aprendo l'URL direttamente o in `next dev` funziona; le altre rotte provate navigano.
  **Bisezione su build di produzione:** 1926f19 (pre-V1) ✓, V3 2887db4 ✓, **V4 44d73c1 ✗**, V5 ✗, HEAD ✗. Nella
  pagina V4 il difetto sparisce togliendo per ogni riga **sia** lo span del prezzo unitario **sia** il blocco «origine
  del prezzo» (`PriceOriginLine`/«origine non disponibile»); toglierne uno solo, togliere il link `#prezzo`,
  `getPriceOrigins` o il paragrafo «Costo = …» non basta. Ipotesi carattere UTF-8 spezzato tra chunk HTTP: smentita.
  Causa non trovata. Impatto: A6/A7 e chi apre una ricetta dall'elenco (l'utente vede il click senza effetto).
- **B2 — intermittente: l'esito di una server action non arriva alla UI, ma il server l'ha eseguita.** Prenotazione
  (resta «Salvataggio…»), invio ordine marketplace (B10b), conferma produzione (E25: piano `completed` con esito nel
  DB, pagina ancora «Bozza»), conferma ricevimento fornitore (GR4: ricevimento `completed`). Nei casi di prenotazione
  osservati la POST risponde 303 in ~40 ms e il browser la interrompe (`ERR_ABORTED`). Gli stessi test passano in altri
  giri (B10b nel giro precedente, la prenotazione in quello finale). Ripetizioni non vengono create: le 7 prenotazioni
  del debug sono 7 richieste distinte, e `request_key` (ADR 008) copre il nuovo invio. Probabile stessa famiglia di
  B1; non bisezionato.
- **B3 — vendita manuale senza data** (preesistente, 4f44650 giugno): `soldAt=""` → messaggio Zod grezzo «String must
  contain at least 1 character(s) (campo: soldAt)» invece di «adesso». Fix proposto in una riga
  (`formField(formData, 'soldAt') || undefined` in `modules/sales/actions.ts`). Il test V5 lo registra come finding
  `E2E-SALE-01` e compila la data per esercitare la ricevuta.
- **B4 — accessibilità, preesistente (refactor design system 7190c4c, giugno):** 101 `<label>` in 27 file non
  associate agli input (login, signup, ingrediente, ricetta, piano, catalogo fornitore…): screen reader e
  `getByLabel` non le collegano.
- **B5 — catena:** la 034 schedula `expiry-alerts-daily` con l'URL del progetto **cloud** hardcoded
  (`net.http_post` alle 05:00). Ogni ambiente costruito dalla catena (staging, locale) chiamerebbe la function di
  produzione. Lo script lo de-schedula sullo stack locale; serve una migration che legga l'URL da una
  configurazione (non fatta: cambia il comportamento in produzione).
- Finding di audit registrati dalla suite (Low): tap target sotto i 40 px su 6 pagine mobile, card degli ordini
  marketplace mobile senza data, quantità 999999 accettata nel composer.

**Triage — (c) limiti dell'ambiente locale**

- Email: senza `ORDER_DISPATCH_WEBHOOK_URL` l'invio ordini ricade sul canale «manuale»; le email di GoTrue finiscono in
  mailpit. Nessuna email reale.
- AI per l'import ricette spenta (nessuna chiave); portale con `SUPPLIER_TOKEN_SECRET` sintetico; POS con master
  secret sintetico; cron delle scadenze de-schedulato (B5).
- Fotocamera non automatizzabile: GR2/GR4 usano l'inserimento manuale del codice (stesso path server).
- Postgres 15, come `scripts/db/local.sh`; la versione del progetto hosted non è verificata.

**Cosa resta prima di V7**

1. B1: trovare la causa nella pagina ricetta V4 (lo script di bisezione e le build intermedie sono riproducibili con
   `local.sh` + `git archive`), correggere, rilanciare `local.sh all`.
2. B2: riprodurre in modo deterministico (stesso meccanismo `ERR_ABORTED`), probabilmente con la causa di B1.
3. Decidere B3 (una riga) e B5 (migration); B4 come lavoro a parte.
4. Rieseguire la catena completa: con B1/B2 risolti le fasi D/E (ricezione, FEFO, produzione) girano per la prima volta
   (oggi 23 test non eseguiti, quasi tutti lì).

**Gate:** vedi il messaggio di commit. Stack: `bash scripts/e2e/local.sh down` lo ferma ed elimina i volumi.

## Fix pre-V7 — B1–B5 e checkpoint e2e (2026-11-27)

Obiettivo: checkpoint e2e verde come precondizione di V7, con la **causa radice di B1 spiegata**. Branch
`security/audit-2026-11`, un commit per area: `79d37f0` B3, `93bbf5e` B5 (migration 071), `b5ddb39` B4, `84f1b7b`
test e2e, più questo commit di documentazione (ADR 010, riproduzione). Nessun push.

### Due correzioni al prompt

- **Versione di Next:** il prompt chiedeva di provare «l'ultima patch 14.2.x». L'app è su **Next 15.5.29**
  (W7), che è già l'ultima patch della 15.5. Una patch di versione non c'è da provare; oltre servirebbe la 16 (ADR).
- **Ipotesi multibyte:** il checkpoint l'aveva già smentita, e l'indagine lo conferma. La sensibilità al
  contenuto ha un'altra causa (sotto).

### B1 — causa radice: ping di React perso durante il render (difetto del React incluso in Next)

Trovata con strumentazione del router di Next e di React nella **copia** dell'app, mai nel repo. Dettaglio, log e
opzioni in [`docs/adr/010-react-render-phase-ping.md`](docs/adr/010-react-render-phase-ping.md). In sintesi:

1. **Righe rinviate.** Il server Flight di React 19.2 (`next/dist/compiled`, `19.2.0-canary-0bdb9206`) rinvia gli
   elementi in righe `$L…` quando la riga supera **3200 byte**. La pagina ricetta V4 aggiunge per riga il prezzo
   unitario e l'origine del prezzo e supera la soglia. Per questo il difetto «dipendeva dal contenuto»: togliendo
   entrambi i blocchi si tornava sotto soglia.
2. **Sospensione senza listener.** Durante il render React legge una riga ancora `pending` e lancia
   `SuspenseException` senza agganciare listener; poi cede il turno.
3. **Ping sincrono dentro il render.** La riga arriva e passa a `resolved_model`. Alla ripresa
   `isThenableResolved` la considera non risolta, quindi React aggancia il ping. `ReactPromise.then` lo chiama
   **in modo sincrono, dentro il render**, con la root già `RootSuspendedWithDelay`.
4. **Ping scartato.** `pingSuspendedRoot` in quel ramo non lo registra, e il `markRootSuspended` successivo azzera
   `pingedLanes`. La transizione resta sospesa per sempre: nessun errore, la pagina resta su `/recipes`.

Perché solo da `/recipes`: da `/dashboard` il segmento che cambia sta sotto il `loading.tsx` di `(main)`, che è un
confine Suspense nuovo, quindi c'è fallback, commit e retry. Da `/recipes` a `/recipes/[id]` non c'è confine.

**Riscontri:**

- Il server risponde sempre 200, con payload identico.
- `newTree ok` nella patch del router: non è un mismatch di albero.
- Il chunk `1a` si risolve con `listeners false`.
- Log `ping 1a inRender true exitStatus 4`, seguito da `markRootSuspended … pinged 0`.

È un difetto noto ([react/react#37805](https://github.com/react/react/issues/37805),
[#37830](https://github.com/react/react/issues/37830)). Le segnalazioni lo danno corretto in React 19.3 / Next
16.4.x; non è verificato sui changelog ufficiali.

### B2 — stesso meccanismo

Anche l'esito di una server action arriva come payload Flight, applicato in una transizione. La pagina è già
visibile, quindi non c'è un confine Suspense nuovo. Il difetto è intermittente perché dipende da quando arrivano
le righe rinviate. Dimostrato sul banco deterministico (HEAD + strumentazione): la prenotazione resta su
«Salvataggio…» **5 volte su 5**, mentre le 5 prenotazioni sono nel DB. Con il backport passa **5 su 5** (43/43).

### Misure (riproduzione: `scripts/e2e/b1-repro/`)

| Build | B1: click lista → ricetta | B2: spec 90 ×5 |
|---|---|---|
| `3a36fb6` (checkpoint) | 1/12 | — |
| `79d37f0` (dopo B3) | 0/12 | — |
| `3a36fb6` + backport | **12/12** | — |
| HEAD `84f1b7b` | 20/20 | 43/43 |
| HEAD + strumentazione | 0/7 | prenotazione 0/5 |
| HEAD + strumentazione + backport | **3/3 · 20/20** | **43/43** |

**Lettura onesta.** Su HEAD il difetto non compare più, perché il commit B4 ha spostato i tempi del client in modo
favorevole. B4 tocca solo le label e nessuna di queste pagine: il payload del server è identico byte per byte.
Non è una correzione. Qualche `console.log` basta a riavere il blocco deterministico, e un telefono o una rete più
lenti cambiano i tempi allo stesso modo. **Il difetto resta latente finché non si decide l'ADR 010.**

### Decisione richiesta: ADR 010 (non applicato, come da prompt)

Una patch di Next non basta (15.5.29 è l'ultima) e la correzione tocca la piattaforma, quindi **mi fermo e
propongo**:

- **A — backport ora, prima di V7.** Una riga in `pingSuspendedRoot` nella copia di `react-dom` inclusa in Next,
  via `patch-package`. Comprende una guardia che fa fallire install e build se il pattern cambia, e un test che
  verifica la riga.
- **B — upgrade a Next 16.4.x pianificato.** Si fa insieme all'upgrade di piattaforma, in concorrenza con W7, e
  con la rimozione della patch.

Scartate perché nascondono il difetto:

- `loading.tsx` per segmento: non copre B2;
- pagine sotto i 3200 byte: soluzione fragile.

### B3, B4, B5

- **B3** (`79d37f0`): `soldAt` vuoto diventa `undefined`, e il service usa «adesso». Ha un test unitario, e lo
  spec e2e H ora lo afferma, invece di registrarlo come finding.
- **B4** (`b5ddb39`): 84 label non associate in 19 file. Il «101 in 27» del checkpoint contava anche le label che
  avvolgono il campo, già associate.
  - Ogni label ha ora `htmlFor` e un `id` stabile (`<form>-<name>`).
  - Il «Tipo di account» dell'onboarding diventa `radiogroup`.
  - Il test `lib/__tests__/form-labels.test.ts` blocca le regressioni.
  - I selettori e2e ripiegati su `name` tornano a `getByLabel`.
- **B5** (`93bbf5e`, migration **071**): il job `expiry-alerts-daily` chiama `run_expiry_alerts_job()`, che legge
  il target da `scheduled_job_targets` (url NULL = nessuna chiamata).
  - **Produzione invariata:** url e Authorization vengono estratti dal comando del job già schedulato; default =
    URL attuale.
  - `local.sh` imposta url null invece di de-schedulare.
  - Test SQL dedicato. Catena 001→071 da zero: 70 migration, 21 suite verdi.
  - Rollout in `PRODUCTION_ROLLOUT.md` §11.

### Re-checkpoint (`scripts/e2e/local.sh all`, da zero)

| | Passati | Falliti | Non eseguiti | Saltati |
|---|---|---|---|---|
| Checkpoint `3a36fb6` | 35 | 8 | 23 | — |
| HEAD `84f1b7b` | **64** | **0** | **0** | 2 |
| HEAD + backport (solo copia) | **64** | **0** | **0** | 2 |

**Fasi D/E eseguite per intero per la prima volta**: ricezione, lotti, FEFO, produzione, provenienza, export.
Arrivarci ha fatto emergere selettori scritti prima di V1–V5, corretti in `84f1b7b` (dettaglio nel messaggio di
commit). Sono cambiati i selettori, non le asserzioni. In D25 l'asserzione «nessun posting immediato» ora controlla
che l'ordine resti Inviato con «Ricevi merce» ancora disponibile, perché il passaggio «Confermato» non esiste più.

Saltati (precondizioni del seed, non difetti):

- **A8:** l'organizzazione e2e è già attivata, quindi la checklist non compare;
- **E35:** nel seed non c'è un piano in bozza con un lotto scaduto.

### Handover V7

La suite è verde e le fasi D/E girano, ma **V7 dovrebbe ripartire dopo la decisione sull'ADR 010**: con
l'opzione A, B1 e B2 sono corretti e non solo nascosti. V7 aggiunge contenuto alle pagine, cioè più righe oltre
la soglia dei 3200 byte, e quindi più occasioni per il blocco.

Restano valide le note vincolanti del firm-off S3 e il perimetro UX-25 «tutto dentro V7». In produzione vanno
applicate le migration 066 → 071 prima del deploy (`PRODUCTION_ROLLOUT.md` §10–§11).

### ADR 010 approvato (opzione A) e implementato (2026-11-27)

L'utente ha approvato l'opzione A. **Correzione:** `scripts/patches/react-render-phase-ping.mjs`, uno script del repo
senza nuove dipendenze, applicato da `postinstall`.

- **Cosa fa.** In `pingSuspendedRoot` il ping che arriva durante il render viene registrato in
  `workInProgressRootPingedLanes`. Riguarda i 10 file react-dom inclusi in Next (production, profiling, development,
  testing).
- **Guardie.**
  - versione esatta di Next;
  - un'occorrenza per file;
  - numero di file atteso.
- **Presìdi.**
  - `prebuild --check`: il build fallisce se manca la correzione;
  - test `lib/__tests__/react-render-phase-ping.test.ts`.
- **Verificato con `npm ci` pulito:** la correzione viene applicata a 10 file.
- **Trappola trovata e chiusa.** La cache di webpack valuta `node_modules` per versione, non per contenuto. Una
  cache costruita prima della patch serviva ancora il React difettoso: l'ho osservato sulla copia locale, con il
  primo giro di verifica a 40/6/20. È lo stesso rischio della cache di build di Railway.
  - `next.config.mjs` lega la versione della cache a un'impronta dei file react-dom: verificato che invalida anche
    con la cache vecchia presente;
  - `local.sh app` costruisce sempre da zero.
  - Il deploy è descritto in `PRODUCTION_ROLLOUT.md` §12.

**Esiti**, con build pulite dal repo (riproduzione `B1_REPRO` in `scripts/e2e/b1-repro/`):

| Build | B1: click lista → ricetta | B2: spec 90 |
|---|---|---|
| Repo con correzione, `local.sh all` da zero | — | suite: **64 passati · 0 falliti · 0 non eseguiti · 2 saltati** |
| Strumentata + correzione | **20/20** | **43/43** (×5) |
| Controllo: strumentata, correzione rimossa dalla copia | 0/4 | 1 fallito su 19 (×2) |

**Checkpoint pre-V7 verde**, con B1 e B2 corretti alla causa e non solo nascosti. I saltati sono A8 ed E35,
precondizioni del seed già descritte sopra. **V7 può ripartire.** Resta da pianificare l'opzione B: l'upgrade a
Next 16.4.x con la rimozione della patch, insieme all'upgrade di piattaforma.

---

## V7 — Redesign S3 (2026-11-28)

Branch `security/audit-2026-11`, non pushato. Wireframe approvati copiati in `docs/ux/s3-wireframes/` (7 tavole +
`canvas.json`). Note vincolanti del firm-off rispettate: (1) contesto = preferenza di vista, (2) fonte + orario su
ogni sezione con dati, (3) toggle «Materie prime / Banco» con «Contati oggi» e tablet 768 px. UX-25 tutto dentro.
Una migration (**072**), un ADR **proposto** (**011**, fermato lì il lavoro sul punto di dominio).

### Cosa è fatto

| Area | Esito | Evidenza |
|---|---|---|
| Cambio contesto (Ruoli) | **fatto** | `lib/work-context.ts` (puro, 4 test): Laboratorio / Banco / Titolare, cookie `bakeryos_vista_v1` = `<org>:<contesto>` (un'altra org sullo stesso browser usa il default), default per ruolo (baker → Laboratorio; owner e viewer → Titolare), momento mattino/servizio/sera (Roma, soglia serale = `close-day`). `setWorkContextAction` valida con Zod e scrive solo il cookie. `components/today/ContextSwitcher.tsx` con il testo della tavola («Cambia solo cosa vedi per primo. Cosa puoi fare dipende dal tuo ruolo…»). **Nessuna UI di ruoli, nessun permesso nuovo**: un viewer che sceglie «Banco» vede i gesti disabilitati e il server li rifiuta comunque (service + RLS/RPC) |
| Oggi per persona e momento | **fatto** | `app/(main)/dashboard/page.tsx` riscritta: stesse letture, ora con `settleSources` (nome umano per fonte). In testa «Da riprendere» e «prossima cosa» (`lib/today-plan.nextThing`, 6 test), poi le sezioni del contesto: **Laboratorio** (ricevi la consegna attesa con l'ordine precompilato, produzione da confermare, situazione, attenzione, ordini, scorte, attività); **Banco** (vendita rapida, rimanenze, agenda dei ritiri); **Titolare** desktop a tre colonne come la tavola (coda · agenda «Ora / Cosa / Stato / Azione» · segnali e attività con controllo notturno) + KPI. Agenda senza orari inventati: consegne «oggi», ritiri con la loro ora, chiusura «stasera» (`buildAgenda`). «Chiudi la giornata» porta ora alla chiusura multi-prodotto |
| Fonte + orario ovunque (nota 2) | **fatto** | `lib/source-status.ts` (puro, 4 test) + `components/ui/SourceStamp.tsx`: «Dati letti alle 07:43» oppure «Fonte non disponibile: lotti · tentativo delle 07:43 · Riprova». Applicato a ogni sezione di Oggi, Banco, Chiusura, Magazzino (materie e banco), «Contati oggi», scheda risposta, coda di Ricevi. Dove la fonte manca la sezione non mostra più «Nessun ordine» o «Tutto sotto controllo» (che sembrerebbero veri): mostra solo l'indicatore; i KPI dicono «dato non disponibile» |
| Coda «Da riprendere» con proprietario | **fatto nei limiti del dato**, resto in **ADR 011** | `lib/resume-queue.ts` esteso (4 test nuovi): proprietario dei ricevimenti da `created_by` («Aperto da te il 24/11 alle 09:00» / «da un altro utente dell'organizzazione»), le mie prima; **riga aperta** ricordata su questo dispositivo al focus di un campo (`ReceiptLinesPanel`), «Riprendi dalla riga» porta a `#receipt-line-<id>`, apre il gruppo «Pronte» se serve e mette il fuoco sulla riga; **bozze del dispositivo** (vendita, piano, carrello, import, chiusura banco) nella stessa coda, «salvata su questo dispositivo». `components/today/ResumeQueue.tsx` |
| Chiusura invenduto multi-prodotto | **fatto** (072) | `/banco/chiusura`: una riga per prodotto con rimanenza registrata > 0, «Registrati N pz (con riporto da ieri X)», «Avanzati» precompilato, «Seleziona tutti», riepilogo prima del tap («4 prodotti selezionati · 9 pezzi da scaricare come invenduto»), **una conferma**, esito **per riga** («6 scartati · Registrato», «Nessuno scarto», «Non riuscito · riprova»), «Riprova N righe» solo sulle fallite con la **stessa chiave**. Bozza su dispositivo per l'interruzione. RPC `close_counter_batch`: sottotransazione per riga, viewer escluso, `request_key` univoca per org. I prodotti non selezionati restano come riporto |
| Banco | **fatto** | `/banco`: vendita rapida a tap (`components/banco/QuickSale.tsx`, stesso write-path della vendita manuale, `external_sale_id = banco-<chiave>` stabile fino all'esito: niente doppioni al ritentativo), ritiri di oggi, rimanenze, chiusura (in testa la sera). Voce «Banco» in navigazione |
| Magazzino «Quanto ho?» | **fatto** | Toggle «Materie prime / Banco» (`?sezione=banco`); **«Contati oggi» = rettifiche del giorno** (materie: `manual_adjustment` di oggi; banco: rettifiche e scarti della chiusura); vista Banco con «Registrato» e fonte. Scheda risposta: «Non incluso nel saldo» (con «Quantità future: non sono nel saldo»), «Perché questo numero · Movimenti di …», «Conta adesso», indicatore di fonte per saldo/lotti/ordini/piani. I tre esiti V3 («zero registrato», «da inizializzare», «non disponibile») invariati |
| Ricevi | **fatto** | Telefono: «Aperta da te … · Salvato …», «DDT n. … · file archiviato ✓», «il magazzino non cambia finché non registri il carico». Desktop (≥ `lg`): tre colonne come la tavola — coda dei ricevimenti aperti con proprietario e corrente evidenziato · righe · documento e provenienza (archiviato alle …). Elenco ricevimenti con «aperto da te / da un altro utente» |
| Navigazione | **fatto** | Bottom nav della tavola: Oggi · Laboratorio (coda ricevimenti) · Banco · Magazzino · Altro. Sidebar: «Banco» aggiunta |
| UX-25 portale | **fatto** | `lib/portal-token-error.ts` + `verifySupplierToken` con errori tipizzati; `modules/portal/access.ts` (puro, 6 test): **scaduto** (firma valida ⇒ nome ed email della pasticceria, «Chiedi un nuovo link» `mailto:` precompilato), **non più attivo** (link rigenerato o fornitore disattivato), **non valido** (nessun dato), **disservizio** («Non è un problema del tuo link», «Riprova»). Il layout rende l'esito sulla pagina del link; `/portal/expired` resta per i vecchi rimandi. Ordine: **azioni prima delle righe**, **residuo per riga** «Ordinati 25 · registrati 20 · restano 5 kg» e riepilogo. Upload: **«Scatta foto»** (fotocamera, `capture=environment`) e **«Scegli file»** (PDF/immagini), nome del file scelto, stessa validazione server (`prepareUpload`: magic byte, dimensione, EXIF/GPS rimossi). Etichette accessibili ai campi. Corretta la copia «Valido 1 anno» (la durata è 30 giorni di default dal W6) |

### Misure (conteggio statico sul codice, come in V1–V6)

| Compito | Prima | Ora | Target | Note |
|---|---|---|---|---|
| **T1** vendita manuale di 3 prodotti (da Oggi) | 9 mobile / 8 desktop | **4** (vista Banco: 3 tap + «Registra vendita») · **5** dalle altre viste (+ «Banco») | ≤5 | ✓ per prodotti a banco con rimanenza registrata; un prodotto non prodotto oggi passa ancora dalla vendita manuale (9/8) |
| **T6** invenduto di 2 prodotti | 4 (5 dal link serale) | **2** se il conteggio coincide con il registrato («Conta e chiudi» + «Conferma»), **3** con una correzione, **4** con due | ≤3 | ✓ caso tipico. +1 per ogni prodotto da lasciare a banco (deseleziona) |
| Ripresa a metà ricevimento | «Riprendi» + ricerca della riga | **1** («Riprendi dalla riga», fuoco sulla riga) | — | solo sullo stesso dispositivo (ADR 011 D4) |
| T11 fornitore conferma dal telefono | 2 | **2**, azioni sopra le righe | ≤2 | invariato nei tocchi, meno scroll |
| T12 quanto burro ho | 0–1 | **0–1** | ≤1 | invariato; scheda con fonte per sezione |

Target nel conteggio statico: **T1 e T6 ora raggiunti** (9 su 12 con T2, T3, T4, T5, T10, T11, T12). Restano fuori
T7, T8, T9 (non nel perimetro V7).

### Deviazioni motivate

- **Nomi dei colleghi e bozze di altri dispositivi** (tavole Oggi: «Anna», «Marco · su un altro dispositivo»): non
  esistono nel dato. Mostrati «da te / da un altro utente dell'organizzazione» e solo le bozze di questo dispositivo.
  Decisione in **ADR 011 (proposto)**.
- **Riga aperta** ricordata sul dispositivo, non sul server (ADR 011 D4).
- **Ricevi telefono**: le tre schede «Da controllare / Con differenze / Pronte» restano come gruppi «Da verificare»
  e «Pronte» di V2 (le differenze stanno nel primo, con il motivo): stessa informazione, nessuna regola nuova.
- **Sidebar desktop**: aggiunta «Banco»; il raggruppamento della tavola («Ordini e fornitori», «Costi e ricette»)
  non è stato applicato per non spostare 13 destinazioni usate da tutti i profili. La bottom nav segue la tavola.
- **Viewer → vista Titolare** come default (la tavola non lo disegna): è consultazione; i gesti restano chiusi.
- **«Contati oggi» Banco** include gli scarti della chiusura (sono conteggi del banco); le materie prime solo le
  rettifiche.

### Collaudo e checkpoint e2e (`bash scripts/e2e/local.sh all`, da zero)

Seed esteso (`scripts/e2e/seed.ts`, solo `@example.test`): sulla pasticceria i profili **laboratorio** (baker),
**banco** (baker), **magazzino** (viewer) oltre al titolare; una **seconda pasticceria** con il suo titolare; email di
contatto della pasticceria; un **fornitore occasionale** (solo portale) con un ordine inviato e uno ricevuto in parte
(25 → 20 kg). Nuova spec `e2e/tests/95-faseH-s3.spec.ts` (14 test):

| Test | Cosa verifica |
|---|---|
| H1 | stessa persona che cambia contesto (Titolare → Banco → ricarica → Laboratorio → Titolare), ≥5 indicatori di fonte con orario |
| H2 | toggle «Materie prime / Banco», «Contati oggi» con fonte |
| H3 | chiusura multi-prodotto: **interruzione** (conteggio corretto, esco, rientro, «Riparti dalla bozza»), una conferma, un esito per riga, «Contati oggi» aggiornato |
| H4 | bozza di ricevimento «Aperta da te», riga aperta, **ripresa** da Oggi con fuoco sulla riga e lotto conservato |
| H5 | laboratorio: parte dal Laboratorio, vede la stessa bozza come «di un altro utente», senza la riga aperta del titolare |
| H6 | banco: vendita rapida a tap con una conferma (T1) |
| H7 | viewer: vista di consultazione; anche scegliendo «Banco» i gesti restano disabilitati |
| H8 | seconda pasticceria: nessuna bozza, fornitore o prodotto della prima |
| H9 ×3 | 360 / 768 / 1440 px: Oggi nei tre contesti, Banco, Chiusura, Magazzino (materie e banco), Ricevimenti senza scroll orizzontale |
| H10–H12 | portale dal telefono (360 px): link generato dal titolare, azioni sopra le righe, residuo «restano 5 kg», PNG con «Scegli file» inviata; link **scaduto** (rifirmato con il segreto locale) ⇒ contatto e `mailto:`; stessa forma con firma sbagliata ⇒ «non valido» senza dati |

C16 e «F · portale» aggiornati al nuovo comportamento (il link non valido resta sulla sua URL e dice «Link non
valido», `data-problem="invalid"`, nessun contatto): asserzioni più strette, non più lasche.

**Esito finale: 78 passati · 0 falliti · 2 saltati** (A8 ed E35, le precondizioni del seed già note). Prima di V7:
64 / 0 / 2. Il collaudo ha trovato **due difetti nel codice V7**, corretti prima del giro finale:

1. dopo la vendita rapida dell'ultimo pezzo a banco la lista si svuotava e l'esito della vendita (registrata)
   spariva: l'esito ora resta sopra l'elenco;
2. dopo «Conferma chiusura» la pagina si ricaricava e i prodotti scaricati a zero uscivano dall'elenco con il
   loro esito: l'elenco della chiusura ora è fissato all'apertura.

Gate: `typecheck` ✓ · `lint` 0 errori ✓ · `test` **673/673** ✓ · `build` ✓ · `scripts/db/local.sh all` 22 suite ✓
(nuova `counter_close_batch`) · `package-lock.json` invariato. Stack e2e fermato (`local.sh down`).

### Residui

- ADR 011 (D1–D4) da decidere; senza, la coda resta onesta ma parziale.
- Vendita rapida: solo prodotti con rimanenza registrata; prezzi non precompilati (la vendita è registrata senza
  importo, come la manuale senza prezzo).
- La raggruppatura della sidebar desktop della tavola.
- Il collaudo con persone reali (successo al primo tentativo, riimmissioni, comprensione) resta da fare: il
  checkpoint e2e misura i percorsi, non le persone.


## V7 — ADR 011: bozze sul server e riga aperta condivisa (2026-11-28)

L'utente ha approvato la raccomandazione dell'ADR 011 («Yes, the recommendation»): **D1 = A, D2 = C, D3 = B, D4 = B**.
Migration **073**, un commit sul branch, nessun push.

| Decisione | Implementazione |
|---|---|
| **D1 = A** nessun nome | invariato: «da te» / «da un altro utente dell'organizzazione»; nessun dato personale nuovo |
| **D2 = C** server solo per piano e import | tabella `work_drafts` (tipi `plan`, `recipe-import` per vincolo), scrittura **solo** via `save_work_draft` / `discard_work_draft` (SECURITY DEFINER, proprietario = `auth.uid()`, viewer escluso, nessun grant di scrittura diretta). Payload validato con Zod prima della RPC (`modules/work-drafts/schemas.ts`: piano 32 KB, import 256 KB) e ricontrollato dalla RPC (oggetto, ≤ 256 KB). `request_key` conservata. Nuovo hook `components/shared/useWorkDraft.ts` con la stessa interfaccia di `useDeviceDraft`: `NewPlanForm` e `RecipeImportWizard` cambiano solo l'origine; la pagina legge la bozza dell'utente dal server. Una vecchia bozza V5 sul dispositivo viene proposta una volta e, se ripresa, passa al server. Vendita, carrello e chiusura banco restano sul dispositivo |
| **Scadenza 7 giorni** | **filtro, non job**: la policy di lettura nasconde le scadute e `save_work_draft` cancella quelle dell'organizzazione a ogni salvataggio; `purge_expired_work_drafts()` per la manutenzione. Motivo: nessun pg_cron da configurare (niente URL né segreti, cfr. 071) e nessuna finestra in cui una bozza scaduta è ancora visibile |
| **D3 = B** coda per tutta l'org | `listOrgWorkDrafts` (RLS per org, nessuna regola per ruolo). In Oggi ricevimenti e bozze di piano/import insieme, le mie prima. Una bozza di un collega si vede con «Solo chi l'ha aperta può riprenderla» e **senza** «Riprendi»; aprendo il form il collega non la trova (la sua bozza è la sua). I ricevimenti restano lavoro condiviso: chiunque li riprende |
| **D4 = B** riga aperta sul server | `purchase_receipts.last_line_id` + `last_line_at`, scritti da `touchReceipt(receiptId, lineId)` in modifica riga, scansione, associazione e riga a mano; FK composita verso `purchase_receipt_lines (id, receipt_id)` con `on delete set null (last_line_id)`. «Riprendi dalla riga» funziona da un altro dispositivo e per un collega. **La copia `localStorage` della riga è stata tolta, non tenuta come cache**: una sola fonte. Differenza da dichiarare: è l'ultima riga **salvata**, non quella solo toccata |

**Test.** SQL `supabase/tests/work_drafts.test.sql`: il proprietario salva e aggiorna (chiave conservata); un collega
legge ma il suo salvataggio crea la propria bozza, l'UPDATE diretto è negato e lo scarto non tocca quella altrui;
un'altra org non vede nulla; viewer, tipo `sale` e payload non oggetto rifiutati; bozza scaduta invisibile e cancellata
al salvataggio successivo; `last_line_id` di un altro ricevimento rifiutato (FK), azzerato se la riga sparisce.
Unit: `modules/work-drafts/__tests__/schemas.test.ts`, `lib/__tests__/resume-queue.test.ts` (riga dal server, bozze
server con proprietario). e2e (`95-faseH-s3.spec.ts`): **H4b** bozza di piano salvata e ripresa da un **secondo
contesto browser** dello stesso utente (localStorage vuoto); **H5** il laboratorio vede la bozza come «da un altro
utente», senza «Riprendi», e vede la riga aperta del titolare con il link alla riga; **H8** la seconda pasticceria
non la vede né in coda né nel form; **H8b** il titolare la scarta e sparisce dalla coda; **H4** la riga viene dal server.

**Difetto trovato e corretto:** nel nuovo hook la prima istantanea del form veniva presa dopo la decisione sulla
bozza, quindi la prima modifica diventava il riferimento e non si salvava (H4b l'ha rilevato). Ora il riferimento è il
form all'apertura. ~~**Da verificare a parte:** `useDeviceDraft` (V5) ha lo stesso ordine di controlli~~ → **verificato e
corretto**, vedi «V5 — prima modifica della bozza» sotto.

**Misure.** Ripresa a metà ricevimento da un **altro** dispositivo o da un collega: **1** interazione («Riprendi dalla
riga», fuoco sulla riga); prima di questo ADR: non possibile. Ripresa del piano da un altro dispositivo: **2** (apri
«Nuovo piano» dalla coda, «Riparti dalla bozza»); prima: non possibile. T1–T12 invariati rispetto al § V7.

**Checkpoint** (`bash scripts/e2e/local.sh all`, da zero): **80 passati · 0 falliti · 2 saltati** (A8, E35, come prima;
78 → 80 per H4b e H8b). Gate: `typecheck` ✓ · `lint` 0 errori ✓ · `test` **677/677** ✓ · `build` ✓ ·
`scripts/db/local.sh all` **23 suite** ✓ · `package-lock.json` invariato. Stack fermato. Rollout: `PRODUCTION_ROLLOUT.md`
§14 (073 prima del deploy dell'app).


## V5 — prima modifica della bozza (verifica approvata dall'utente, 2026-11-28)

**Esito: il difetto c'era**, nel hook V5 `useDeviceDraft` come nel nuovo `useWorkDraft`.

- **Meccanismo.** Al primo render il hook non ha ancora deciso se proporre una bozza: `save` usciva **prima** di
  prendere l'istantanea del form. Quando la decisione arrivava, l'effetto del form non ripartiva, perché le sue
  dipendenze sono solo i dati. La **prima modifica** diventava così il riferimento e non veniva salvata; si salvava
  solo dalla seconda in poi.
- **Chi era esposto.** Vendita (`RecordSaleForm`) e carrello marketplace (`OrderComposer`): `save` non è nelle
  dipendenze del loro effetto. La chiusura banco ha `save` tra le dipendenze ed era già coperta. La prenotazione
  usa da `device-draft` solo la chiave di richiesta.
- **Perché l'e2e V5 della vendita passava.** Il difetto era spesso mascherato dal focus: entrare in una riga cambia
  la «riga aperta», l'effetto riparte e l'istantanea viene presa prima della modifica. Restava visibile quando il
  primo gesto non cambiava il focus di una riga, per esempio scrivendo prima le note, o toccando «+» su iOS (il
  tocco non dà il focus al pulsante). In quel caso, se si usciva dopo una sola modifica, la bozza non c'era.
- **Correzione.** Regola unica in `lib/draft-baseline.ts` (`draftSaveDecision`), usata da entrambi i hook: il
  riferimento è il form **all'apertura**, preso anche prima della decisione; finché c'è una bozza da riprendere non
  si sovrascrive nulla.
- **Test unitari.** `lib/__tests__/draft-baseline.test.ts`, 6 casi. Uno **riproduce** il difetto con la logica V5
  copiata (la prima modifica non si salva) e uno lo verifica corretto. Gli altri coprono il form non toccato,
  `saveInitial` (import), la bozza in attesa e il ritorno al valore iniziale.
- **e2e (`95-faseH-s3.spec.ts`).** Una sola modifica, ricarica, la bozza c'è e si riprende:
  - **H4c**: carrello, solo le note;
  - **H4d**: vendita, solo le note;
  - **H4e**: chiusura banco, un solo conteggio.

  Fatti girare **contro il hook V5 originale**, ripristinato temporaneamente: **H4c fallisce** («Bozza salvata» non
  compare) e, in modalità seriale, H4d e H4e non partono. Con la correzione passano tutti e tre.

**Checkpoint** (`bash scripts/e2e/local.sh all`, da zero): **83 passati · 0 falliti · 2 saltati** (A8 ed E35, come
prima; da 80 a 83 per H4c, H4d e H4e). Gate: `typecheck` ✓ · `lint` 0 errori ✓ · `test` **683/683** ✓ · `build` ✓ ·
`package-lock.json` invariato · nessun SQL toccato. Stack fermato.

## Chiusura P0 pre-merge (2026-11-28)

Risposta a `PRE_PUSH_REVIEW.md`, che aveva dato **NO-GO**. Branch `security/audit-2026-11`, un commit per P0
(`cfc98da` … `cf71b82`), più un commit di verifica. **Nessun push.**

Il prompt elencava 8 P0. La review ne conteneva altri due, che ho chiuso dentro P3:
- la copia locale della bozza veniva cancellata prima della conferma del server (rilievo 4);
- `discard_work_draft` era ancora permesso al viewer (rilievo 6).

### Per P0: correzione, test negativi, evidenza

| P0 | Commit | Correzione | Test negativi aggiunti | Evidenza |
|---|---|---|---|---|
| **P1** ruolo e tenant nei writer | `cfc98da` (074) | `assert_org_writer()` in 10 writer SECURITY DEFINER senza ruolo; piano–ricetta nello stesso tenant (trigger e ricontrollo nel completamento); guardia sulle scritture **dirette** di ricevimenti e righe. Lì ho trovato un difetto più grave di quello segnalato: `qty_posted` era scrivibile da ogni membro, quindi un doppio carico era possibile | `writer_role_tenant_guards.test.sql`: viewer su ogni writer; baker non bloccato; oggetti di altra org; ricetta o prodotto di altra org; scritture dirette su `qty_posted`, stato e ricevimenti chiusi | catena e suite verdi; e2e 83/0 sul P1 |
| **P2** lessico unico, report | `37adf4c`, `cfc98da` (F-07) | Invio e fatti letti da `DISPATCH_COPY` e `FACT_LABELS` in retry, Oggi, invio massivo, scheda V3, Magazzino, ricevimenti, documenti. Difetto corretto: in Oggi l'esito «manuale» appariva come «Invio da verificare». F-07 e V1.1/V1.2 corretti nei report | `lexicon-unique.test.ts`: in questo round confrontava solo stringhe intere e testo JSX intero, con le maiuscole esatte, e saltava ogni riga con `<th>` (copertura estesa ai template nel round 2, vedi «Chiusura P0 · round 2») | unit verdi |
| **P3** bozze ADR 011 / 075 | `3549243` (075) | Lettura fallita ≠ assenza: niente salvataggi, messaggio esplicito. Copia del dispositivo cancellata solo dopo la conferma del server. Messaggio d'errore coerente con l'esito. Chiavi del dispositivo **per utente** (v2), con le v1 «di origine non verificabile». Payload e `request_key` leggibili solo dal proprietario. Massimo 5 bozze per proprietario. Scadenza coerente. Difetto trovato dal test: una server action fallita per rete portava la pagina all'error boundary; il salvataggio delle bozze passa ora da `/api/work-drafts` | SQL §7: collega che legge il payload → 42501, slot, scaduta, cambio di ruolo. e2e **H4f** (legacy su dispositivo condiviso) e **H4g** (rete interrotta) | e2e 85/0 |
| **P4** registro prezzi | `689a557` (076) | Storico non cancellabile (`P0218`, trigger; la cascata dall'organizzazione resta). Lock per riga di fattura **prima** del replay. NaN escluso (`P0217` più vincoli). Finestra 069/070 documentata | `price_register_integrity.test.sql`; `concurrency/price_invoice_replay.sh` (R1, due sessioni) | **controprova:** con il writer 069, R1 fallisce con `duplicate key … idx_ipe_invoice_line_once` |
| **P5** chiusura banco | `36fdf45` (077) | Replay solo a contenuto identico (`P0052`); «saldo visto» confrontato sotto lock (`P0053`); lock in ordine di prodotto | `counter_close_integrity.test.sql`; `concurrency/counter_close_two_devices.sh` (D1) | **controprova:** con la 072 il secondo dispositivo scarica di nuovo |
| **P6** portale | `8f4622b` (078) | Conferma atomica `portal_confirm_order` (solo service role), con controllo delle righe cambiate; `verified_at` del POS su id, organizzazione e versione; Zod sui metadati dell'upload | `portal_confirm_atomic.test.sql` (doppia conferma, altra org o fornitore, solo service role); unit dello schema (NaN, 1e9, negativo, date) | catena e suite verdi |
| **P7** job scadenze | `76b5073` (079) | `CRON_SECRET` obbligatorio, fail-closed e a tempo costante; deduplica insert-first (`dedup_key` univoca); deploy che rifiuta senza segreto | `cron-auth.test.ts`; `notifications_dedup.test.sql` | **limite:** Deno ed edge runtime non sono disponibili in locale, quindi la funzione non è stata eseguita (scenario G10 di staging) |
| **P8** fonte e orario | `cf71b82` | Il fabbisogno del piano diventa una fonte con orario; la checklist e «Chiudi la giornata» non tacciono più con una fonte giù; Magazzino senza scorte mostra fonte e orario invece dell'error boundary | e2e **H2b** (banco, chiusura, Magazzino in vista Banco: ogni indicatore con fonte e orario) | e2e 86/0. Gli stati «fonte giù» non sono simulabili in e2e senza manomettere il DB: scenario G11 |

### Verifica di chiusura

1. **Gate per commit:** typecheck, lint (0 errori, 35 warning invariati), test (683 → **697**) e build verdi a ogni
   commit.
2. **Catena da zero:** 78 migration, **30 suite SQL** verdi con `CHAIN_TEST_BOOTSTRAP=1`, comprese 3 suite a due
   sessioni.
   **Prova di upgrade** (`scripts/db/upgrade-check.sh`): parte dalla catena di `main` (56 migration) con dati
   rappresentativi nello schema di `main`, poi applica 058 → 079.
   - Il warning atteso della 074 scatta sulla riga storica estranea.
   - I post-check sui dati sono verdi: backfill dei prezzi, proiezione, ricevimento parziale intatto, job senza URL,
     vincoli validati, saldo del banco.
   - Le 30 suite sono verdi sul DB aggiornato.
   - **Limite:** la baseline è sintetica. Lo schema e le grant realmente deployati non sono verificati: va rifatta su
     una copia dello schema live in staging (G-§1).
3. **e2e locale da zero** (`scripts/e2e/local.sh all`, build di produzione): **86 passati, 0 falliti, 0 non
   eseguiti, 2 saltati** (A8, E35: precondizioni del seed).
4. **Kit di staging:** il runbook `docs/staging/giornata-completa.md` contiene 12 scenari: due tenant e tre ruoli;
   contesa su ricevimento, banco e fattura; B1/B2 con rete lenta; portale da email a conferma; rete interrotta;
   dispositivo condiviso; isolamento; job; fonte giù; 768 px.
   Lo script `scripts/staging/b1b2-throttled.mjs` rifiuta host di produzione. È provato in locale con rete a 400 kbps
   e CPU ×4: B1 5/5, B2 5/5. Al primo giro dava B2 1/3 perché lo script scriveva prima dell'idratazione, quindi era un
   limite dello script e non un difetto dell'app.
   L'**esecuzione osservata è con l'utente**.
5. **Storico Git:** la bonifica di W0 rimuove le credenziali da HEAD, ma **non certifica la loro rotazione**. I
   fallback storici di `e2e/helpers/accounts.ts` e ogni segreto mai finito nella storia vanno trattati come
   **esposti** finché l'utente non conferma le rotazioni (azione umana). Lo stesso vale per la migrazione W5 delle
   casse `legacy_global`.

### Verdetti della review: prima e dopo

| Commit bloccato | Rilievo | Dopo |
|---|---|---|
| `72d9e78` W4 · `8e69c6b` 068 | conferma ricevimento raggiungibile dal viewer | chiuso in `cfc98da` (074, ruolo e colonne interne) |
| `434b1f8` W6 | completamento senza ruolo né tenant della ricetta; conferma del portale con effetti separati | chiuso in `cfc98da` (074) e `8f4622b` (078) |
| `8e29b8a` riepilogo W0–W6 | F-07 sovrastimata | corretta in `cfc98da` |
| `edcce32` U1 | segreto del job condizionale | chiuso in `76b5073` (fail-closed, 079); esecuzione da verificare in staging |
| `28123bc` V1 | lessico non unico | chiuso in `37adf4c` (test di unicità) |
| `178aa15` V5 | motore di completamento da blindare | chiuso in `cfc98da` (074) |
| `947d468` 069 | cascata, replay concorrente, rollout | chiuso in `689a557` (076, §17) |
| `4feb183` V7 | fonte/orario incompleti; banco 072 | chiuso in `cf71b82` e `36fdf45` (077) |
| `b12dcc2` ADR 011 | copia locale, discard del viewer, lettura estesa | chiuso in `3549243` (075) e `cfc98da` (074) |

### Residui aperti, dichiarati

- **Writer pre-branch senza ruolo** (047/048/050: ordini e vendite). Arrivano da `main`, fuori dal perimetro P0
  (F-07 «ancora aperto»).
- **Server action e rete interrotta.** Next porta la pagina all'error boundary quando una server action fallisce per
  rete. Le bozze ora passano da una route API; le **altre** server action (per esempio il fabbisogno del piano)
  hanno ancora questo comportamento, che è preesistente. Va gestito a livello di app (follow-up).
- **Cancellazione di un'organizzazione con documenti:** dipende dall'ordine dei trigger RI, per la FK NO ACTION di
  `document_line_items` → `ingredient_products`, preesistente. Emersa nei test, non toccata.
- **Non simulati in locale:**
  - lettura fallita della bozza server e stati «fonte giù», coperti dal codice;
  - esecuzione dell'edge function;
  - tablet a 768 px a vista;
  - recapito reale del deep link.

  Sono tutti nel kit di staging.

### Handover per lo spot-check Codex (solo P0)

- **Perimetro:** `git diff d89fe31..HEAD`, nove commit, migration 074 → 079.
- **Da rileggere:**
  1. **074:** ogni corpo è la versione in vigore più **una** riga (`diff` con la migration d'origine). La guardia sui
     ricevimenti va confrontata con le scritture dirette dell'app (`modules/goods-receipts/service.ts`).
  2. **075:** grant di colonna su `work_drafts`, `get_my_work_draft` e gli slot.
  3. **076/077:** lock prima del replay, saldo sotto `FOR UPDATE`, ordine dei lock e le due controprove.
  4. **078/079:** transazione unica e grant al solo service role; vincolo univoco e upsert con `ignoreDuplicates`.
  5. **App:** `components/shared/useWorkDraft.ts`, `lib/work-draft-client.ts`, `app/api/work-drafts/route.ts`
     (stessa origine, solo JSON), `lib/device-draft.ts` (chiavi v1/v2), `components/dashboard/CloseDayCard.tsx`.
- **Comandi:**
  ```bash
  bash scripts/db/local.sh all
  ```
  ```bash
  bash scripts/db/upgrade-check.sh
  ```
  ```bash
  bash scripts/e2e/local.sh all
  ```
- **Dopo lo spot-check:** il collaudo di staging (§4), poi il GO del responsabile del rilascio, poi l'ordine di
  rilascio di `PRODUCTION_ROLLOUT.md` §17 (DB → edge → app).

## Chiusura P0 · round 2 (2026-11-28)

Risposta a `P0_SPOTCHECK.md` (snapshot `f070856`, «non pronto per staging»). Branch `security/audit-2026-11`, un commit
per punto, migration **080 → 083**. **Nessun push.** Ogni `path:linea` dello spot-check è stato riletto sul codice
prima della modifica.

| Punto | Commit | Migration | Verdetto del round 1 |
|---|---|---|---|
| P1 · ruoli e writer | `eed3b16` | 080 | NON CHIUSO |
| P2 · lessico | `1c1209a` | — | NON CHIUSO |
| P3 · bozze | `c71d4a8` | 081 | NON CHIUSO |
| P4 · registro prezzi (note) | `7057887` | — | CHIUSO CON NOTE |
| P5 · chiusura banco | `d3b24d2` | 083 | NON CHIUSO |
| P6 · portale | `ae75c46` | — | NON CHIUSO |
| P7 · job scadenze | `c5a0fc8` | 082 | NON CHIUSO |
| P8 · fonte e orario | `3319a74` | — | NON CHIUSO |

L'ordine dei commit segue la numerazione delle migration (082 P7 prima di 083 P5), così la catena è valida a ogni
commit.

### P1 · ruoli e writer (`eed3b16`, 080)

| Residuo dello spot-check | Correzione | Test | Evidenza |
|---|---|---|---|
| Riga di ricevimento con `qty_posted > 0`: `product_id`, `unit`, `order_line_item_id` modificabili | Trigger `trg_receipt_line_posted_identity_guard` per **ogni** writer (`P0051`). Unica eccezione: la conferma (definer) collega null → riga d'ordine univoca, come la 068 | `posted_rows_identity_guards.test.sql` B1–B7: client e writer privilegiato respinti; modifiche legittime (più ricevuto, prodotto su riga non contabilizzata, collegamento della conferma); **controfattuale** a trigger spento: la stessa scrittura dell'owner passa | suite verde |
| Righe di piano: viewer con scritture dirette; ricetta cambiabile dopo `posted_batch_count > 0` | `trg_plan_item_client_write_guard` e `trg_plan_client_write_guard`: viewer escluso su testata e righe (`P0050`); ricetta e piano immutabili su riga contabilizzata per ogni writer, riga non eliminabile da client (`P0051`). `save_production_plan` invariato | C1–C10: viewer su insert, update e delete di righe e testata; cambio di ricetta da owner e da writer privilegiato; `save_production_plan` mantiene il contatore sulla ricetta; **controfattuale** a trigger spento | suite verde |
| «Senza org → P0043» non uniforme | `assert_org_writer`: non autenticato `P0001`, senza org `P0043`, viewer `P0050` | A0: 10 firme, 8 nomi. A1–A3: tutti i 10 writer, senza org, senza autenticazione, viewer. **Controfattuale**: con la guardia della 074 A1 fallisce subito (`complete_purchase_receipt` → `P0044`) | rieseguito |
| A11 con 4 argomenti e `42883` accettato | Firma effettiva a 3 argomenti, solo `P0050` | `writer_role_tenant_guards.test.sql` A11 | suite verde |
| Runbook «9 nomi» | «10 righe (8 nomi)»; §21.1 per la 080 | — | — |

### P2 · lessico (`1c1209a`)

| Residuo | Correzione | Test | Evidenza |
|---|---|---|---|
| L'avviso «Richiede attenzione» di Oggi unisce manuale e pendente, e costruisce il fallimento come testo | `dispatchAttention()` (puro, `lib/today-plan.ts`): un avviso **per esito**, cioè non riuscito, da verificare, a mano. Testo da `dispatchCountPhrase` (`DISPATCH_COPY`) | `today-plan.test.ts`: solo manuale → «1 da inviare a mano», mai «da verificare»; legacy null = manuale; misti separati, il fallito per primo e rosso | unit verdi |
| «Registrato» costruito in `lib/counter-close.ts` | `FACT_LABELS.recorded`. Corretti allo stesso modo altri quattro gettoni trovati dal test nuovo: `RecordWasteButton` («✓ Registrato»), `PreflightSummary`, `ReceiptLinesPanel` (due), `ReceiptViews` | il test sotto | — |
| `lexicon-unique.test.ts` più stretto della dichiarazione: solo stringhe intere, salta la riga con `<th>`, maiuscole esatte | Rilevatore a **gettoni**: etichetta delimitata da stringa o template, `${…}`, «·», «:», «✓», confini JSX, senza distinzione di maiuscole. Esclude solo il **contenuto** delle `<th>`; un apice tra lettere è un apostrofo | 3 test del rilevatore con i due controesempi dello spot-check (`` `${q} · Registrato` `` e `<th>Stato</th><td>Registrato</td>`) e la prosa che non deve scattare («Registrato a €…», «Più dell'atteso») | unit verdi |
| Frase del report «fallisce su ogni letterale duplicato» | Riga P2 del round 1 corretta con la copertura reale | — | — |

### P3 · bozze (`c71d4a8`, 081)

| Residuo | Correzione | Test | Evidenza |
|---|---|---|---|
| `discard`/`clear` cancellano una v1 distinta mai proposta né migrata | `useWorkDraft`: la v1 si tocca solo se è quella proposta (`pendingFrom === 'device'`) o ripresa e non ancora migrata | e2e **H4i**: v1 distinta accanto alla bozza del server; dopo lo scarto, confermato o no, la v1 c'è ancora e alla ricarica si propone | e2e verde |
| Il carrello inviato cancella v2 **e** v1 | `ClearDeviceDraft` chiude solo la v2 | e2e **H4j** | vedi la verifica finale |
| DELETE senza attesa: «Scarta» sparisce con la bozza ancora sul server | `discard()` restituisce `Promise<boolean>`. Il banner mostra «Scarto in corso…» e si nasconde solo a conferma; se lo scarto non è confermato, `draft-discard-failed` e la bozza resta proponibile | e2e **H4i** con DELETE interrotto | e2e verde |
| Due autosalvataggi in volo: il DB scrive l'ultimo **arrivato** | 081: `writer_id` + `seq` su `work_drafts`; `save_work_draft` risponde `stale` a un salvataggio più vecchio dello stesso scrittore e `discarded` a uno anteriore a uno scarto (lapide `work_draft_discards`, 7 giorni). Firme 5→7 e 2→4, le vecchie tolte. Zod su `writerId`/`seq` | `work_drafts_write_order.test.sql` (stale, discarded, seq = lapide, modifica dopo lo scarto, altro scrittore, confini, viewer, firme vecchie assenti); e2e **H4h**: primo POST trattenuto 4 s nel browser, arriva dopo il secondo. **Controfattuale**: con il solo confronto d'ordine tolto dal DB, H4h riprende «prima versione» invece di «seconda» | rieseguito |
| G7 senza errore di **lettura** | `docs/staging/giornata-completa.md` **G7b** (revoca temporanea di `get_my_work_draft`, poi ripristino: si propone la bozza originale) e **G7c** (due autosalvataggi su «Slow 3G», scarto a conferma) | — | da eseguire in staging |

### P4 · note (`7057887`)

- **Coordinazione di R1:** la seconda sessione partiva dopo `sleep 0.3`. Ora parte solo quando la prima risulta in
  `pg_stat_activity` con il testo del writer. *(Corretto nel round 3: il testo poteva comparire prima che A arrivasse
  allo sleep, quindi la sovrapposizione non era garantita. Vedi «P0 round 3».)*
- **Controprova rieseguita in questo round:**
  - con `record_ingredient_price` e `record_ingredient_price_event` della 069, R1 fallisce con
    `duplicate key … idx_ipe_invoice_line_once`;
  - con la 076, R1 passa (3 su 3, poi di nuovo dopo il ripristino).

### P5 · chiusura banco (`d3b24d2`, 083)

| Residuo | Correzione | Test | Evidenza |
|---|---|---|---|
| Quantità dal riepilogo e saldo atteso da una seconda query: un movimento nel mezzo e la RPC conferma un conteggio mai rivisto | Vista `v_counter_close_snapshot` (security_invoker): rimanenza del giorno e saldo nella **stessa riga**, una sola query. `getCounterBalances` tolto | `counter_close_snapshot.test.sql`: lettura, vendita di 3, conferma con il saldo della stessa lettura → `P0053`, nessuno scarico. **Controfattuale** (saldo letto dopo il movimento, come prima): la RPC registra 10 scartati su 7 e il banco va a −3. Isolamento e anon | suite verde |
| Ripresa di una bozza: quantità e chiave dalla bozza, saldo dalla nuova apertura | `CounterRow.balance` salvato nella bozza con quantità e chiave. Alla ripresa vale quello della bozza; se il banco è cambiato, o la bozza è senza saldo, la riga è **da rivedere** e la conferma non parte. Revisione con «Ho ricontrollato: il conteggio è giusto» o correggendo il conteggio | `counter-close.test.ts`: ripresa a banco cambiato → `needReview`; **controfattuale** della logica di prima (saldo nuovo con conteggio vecchio); ripresa a banco invariato; bozza senza saldo; validatore. e2e **H4e2**: conteggio salvato, nuova infornata dello stesso prodotto, ripresa → riga da rivedere e conferma bloccata, poi revisione | vedi la verifica finale |

### P6 · portale (`ae75c46`)

| Residuo | Correzione | Test | Evidenza |
|---|---|---|---|
| Punti tolti prima di verificare il formato: `12.3,45` diventava 123,45 | `parsePortalAmount`: formato italiano a gruppi di 3 (`1.234,56`, `1.234.567`) oppure punto decimale senza migliaia (`1234.56`), poi la conversione. `1.234` è ambiguo e viene rifiutato | `upload-schema.test.ts`: 9 stringhe ammesse con il valore atteso; 12 rifiutate, tra cui `12.3,45`, `1,234`, `1.234`, `1.234,567`, `+5`, `0x10` | unit verdi |
| Ramo numerico con 3 decimali | Forma canonica `^\d+(\.\d{1,2})?$` | `12.345`, `0.1 + 0.2`, `1.005`, `1e21`, NaN e ∞ rifiutati; `12`, `12.3`, `12.34`, `0`, `10_000_000` ammessi | unit verdi |

### P7 · job scadenze (`c5a0fc8`, 082)

| Residuo | Correzione | Test | Evidenza |
|---|---|---|---|
| `dedup_key` modificabile dal client (policy `notifications_mark_read` senza limite di colonna) | Grant di colonna: `authenticated` aggiorna solo `read` e non inserisce. Guardia `trg_notifications_client_guard` (`P0219`) su ogni colonna diversa da `read`, anche col grant di tabella riaperto. Job e definer esclusi | `notifications_client_guard.test.sql` a ruolo `authenticated`: «segna come letto» come `markAllActivityRead`; chiave, titolo, testo e insert respinti; guardia con grant riaperto; il job deduplica. **Controfattuale** a guardia spenta: la chiave cambia e il job inserisce un secondo «Scadenze» nello stesso giorno | suite verde |

### P8 · fonte e orario (`3319a74`)

| Residuo | Correzione | Test | Evidenza |
|---|---|---|---|
| Checklist con POS o configurazione in errore: `false` di ripiego, indicatore solo sull'attivazione | Indicatore della checklist su attivazione, cassa e configurazione. Con la cassa non letta il passo è «Stato non verificabile» (`posKnown`), mai «da fare» | `activation.test.ts` (unknown, controfattuale con la fonte letta) | unit verdi |
| «Prossima cosa» e «Da fare adesso» con riepilogo fallito: «Crea il piano», primo indicatore senza riepilogo, secondo senza indicatore | `todayPlanKnown` in `nextThing` e `getMobilePriorityTasks`. Indicatore di «Prossima cosa» con il riepilogo; con fonte giù e niente da proporre la card lo dice. «Da fare adesso» con indicatore e visibile anche vuota quando una fonte manca | unit con controfattuale; e2e **H2d**: `production_plans` revocata davvero sul DB locale, nessun `create_plan`, nessun «Crea il piano di oggi», indicatore «prossima-cosa» non ok, nei contesti laboratorio e titolare | e2e verde |
| Agenda «Niente in agenda» e Banco «Nessuna rimanenza registrata» su lettura fallita | Vuoto solo a lettura riuscita, altrimenti «Non posso dire…». Banco: rimanenze e ritiri non letti dichiarati | e2e **H2c**: `finished_goods_movements` revocata, nessun «Nessuna rimanenza…», indicatori `unavailable` su chiusura, vendita rapida e rimanenze, ritiri ok, chiusura senza form. **H2d**: niente «Niente in agenda» | e2e verde |
| «Azioni suggerite» senza indicatore | Indicatore su riepilogo, ritiri, lotti e fabbisogno | H2b (sezione `suggerite` quando presente) | — |
| H2b: minimi per pagina, nessuna associazione, Oggi e Magazzino-Materie fuori | `SourceStamp` con `data-section` ovunque. H2b verifica **per sezione** su `/banco`, `/banco/chiusura`, Magazzino Banco e **Materie**, e su **Oggi** nei tre contesti; nessun indicatore senza sezione. Guasti veri in H2c/H2d con `E2E_LOCAL_DB_CONTAINER`, passato solo da `scripts/e2e/local.sh`: senza, i test si saltano | e2e H2b, H2c, H2d | e2e verde |

### Verifica di chiusura del round 2

1. **Gate per commit:** typecheck, lint (0 errori, 35 warning invariati), test e build verdi. Unit da 697 a **751**
   (81 file). `package-lock.json` invariato: nessuna dipendenza cambiata. Il gate è girato sull'albero di lavoro al
   momento di ogni commit. P7 e P4 non toccano TypeScript.
2. **Catena da zero** (`scripts/db/local.sh all`): **82 migration**, **34 suite** verdi, comprese le 3 a due
   sessioni (C1–C3, D1, R1).
3. **Prova di upgrade** (`scripts/db/upgrade-check.sh`): catena di `main` (56 migration) con dati rappresentativi,
   poi 26 migration del branch fino alla 083. Il warning atteso della 074 compare; i post-check sono verdi, compresi
   quelli nuovi su 080–083 (guardie presenti, bozze esistenti senza ordine inventato, grant 082, saldo della vista
   083 uguale alla proiezione); 34 suite verdi sul DB aggiornato.
4. **e2e da zero** (`scripts/e2e/local.sh all`, build di produzione): **92 passati · 0 falliti · 2 saltati** (A8, E35,
   precondizioni del seed, come prima). Il numero sale da 86 a 92 per H4e2, H4h, H4i, H4j, H2c e H2d. Al primo giro
   completo H4e2 era fallito per un locator del test: `getByRole('alert')` trovava anche il route announcer di Next.
   Il comportamento era già corretto, cioè avviso «Ricontrolla prima…» e nessun esito. Il locator è stato corretto
   (`0fbbb07`) e la suite rifatta da zero. Stack e2e e container SQL fermati.

### Limiti dichiarati

- **Ordine delle bozze tra scrittori diversi.** Due schede o due dispositivi della stessa persona restano «l'ultimo
  che salva vince», come prima. L'ordine vale per lo stesso form, cioè il caso dello spot-check. Una lapide vale per
  lo scrittore che ha scartato: un POST ritardato di **un'altra** scheda aperta prima dello scarto può ricreare la
  bozza.
- **P5 e la conferma concorrente.** La 077 confronta già il saldo sotto lock: tra la lettura unica e la conferma, un
  movimento dà sempre `P0053`. Una riga che fallisce così chiede di ricaricare, e alla ripresa la riga va rivista.
- **P8, guasti simulati solo su due fonti** (`finished_goods_movements`, `production_plans`). Gli altri rami «fonte
  giù» sono coperti dal codice e dagli unit; il resto è G11 in staging.
- **P1, gergo ereditato.** Nel completamento ricevimenti restano messaggi ereditati con `qty_received` e «matching»
  (spot-check §P1 «Codici e lingua»). Non era tra i residui del round 2 e non è stato toccato.
- **Cancellazione di un piano in bozza con infornate già contabilizzate.** Un DELETE del piano da owner arriva alle
  righe per cascata, cioè come proprietario della tabella e non come client, quindi la guardia 080 non lo ferma. È un
  comportamento preesistente, emerso scrivendo la 080: va valutato a parte.
- **Grant reali del deploy (P7).** La prova parte dalle grant di default dell'immagine Supabase; quelle del progetto
  vanno riscontrate in staging (§21.3, G10).
- **Staging** non è eseguibile in locale (Deno, edge runtime): G1–G12, con G7b e G7c, restano da eseguire con
  l'utente.

### Handover per il re-spot-check Codex (solo il delta `f070856..HEAD`)

- **Perimetro:** `git diff f070856..HEAD`, dieci commit: otto `fix(Px-r2)`, una correzione di test (`0fbbb07`, H4e2) e uno `docs`. Migration 080–083,
  runbook §21.
- **Da rileggere:**
  1. **080:** `assert_org_writer` (stessa firma: i 10 writer della 074 non cambiano). L'eccezione null → riga
     d'ordine in `fn_receipt_line_posted_identity_guard`. La parte «ogni writer» di `fn_plan_client_write_guard`
     contro `save_production_plan` (063), che sostituisce le righe.
  2. **081:** confronto `stale`/`discarded` sotto lo stesso advisory lock degli slot; firme vecchie tolte;
     `components/shared/useWorkDraft.ts` (`writerId`, `order`, `usingLegacy`, `discard` asincrono);
     `components/shared/DraftResume.tsx`; `components/shared/ClearDeviceDraft.tsx`.
  3. **082:** grant di colonna + guardia; `modules/activity/service.ts` invariato.
  4. **083 + P5 app:** `app/(main)/banco/chiusura/page.tsx` (una lettura); `lib/counter-close.ts`
     (`resumeCounterRows`, `counterCloseLines`); `components/banco/CounterCloseForm.tsx`.
  5. **P6:** `modules/portal/schemas.ts` `parsePortalAmount`.
  6. **P2/P8:** `lib/__tests__/lexicon-unique.test.ts` (rilevatore e controesempi); `dispatchAttention`;
     `todayPlanKnown`, `posKnown`; `data-section` e i test H2b, H2c, H2d in `e2e/tests/95-faseH-s3.spec.ts`.
- **Comandi:**
  ```bash
  bash scripts/db/local.sh all
  ```
  ```bash
  bash scripts/db/upgrade-check.sh
  ```
  ```bash
  bash scripts/e2e/local.sh all
  ```
- **Dopo il re-spot-check:** collaudo della «giornata completa» in staging, G1–G12 con G7b e G7c; poi il GO del
  responsabile del rilascio; poi l'ordine di rilascio di `PRODUCTION_ROLLOUT.md` §17 e §21 (DB → edge → app).

## P0 round 3 (2026-11-28)

Risposta allo «Spot-check P0 · round 2» (sezione aggiunta in `P0_SPOTCHECK.md`, delta `f070856..2b2485b`). Restavano
aperti **P3** e **P8**, più la nota sul **determinismo del test P4**. Il round tocca solo questi, partendo da
`2b2485b`. **Nessun push.**

| Gruppo | Commit | Migration |
|---|---|---|
| P3 · ordine degli scarti e passaggi di flusso | `c04569c` | 084 |
| P4 · R1 deterministico (test) | `b40f783` | — |
| P8 · tre casi di Oggi e copertura | `849f61b` | — |

### P3 · ordine degli scarti (`c04569c`, 084)

| Residuo | Correzione | Test | Evidenza |
|---|---|---|---|
| Lo scarto cancellava per owner/tipo/ambito senza confrontare la sequenza: un DELETE vecchio, arrivato dopo un POST più recente dello stesso form, cancellava una versione già confermata | 084: `discard_work_draft`, sotto lo stesso lock, non cancella se la bozza corrente è dello **stesso scrittore** con sequenza più alta. Non lascia nemmeno la lapide: stesso trattamento del POST obsoleto. Con uno scrittore diverso lo scarto vale come prima. Stessa firma | `work_drafts_write_order.test.sql` §084: il salvataggio nuovo (seq 6) arriva prima dello scarto vecchio (seq 5) → `false`, la bozza sopravvive, il form continua a salvare (nessuna lapide); lo scarto attuale cancella; scarto da un altro scrittore. **Controfattuale** con la `discard_work_draft` della 081: `084-1b` fallisce | catena verde; controfattuale rieseguito |
| Titolo di H4i: cita un POST ritardato che il corpo non invia | Titolo allineato al corpo (DELETE interrotto, v1 distinta). Il verso «POST ritardato dopo lo scarto» resta coperto in SQL (081-2b) | — | — |
| Import: la nuova analisi passa alla revisione prima che lo scarto si risolva; il salvataggio può fissare il riferimento senza salvare; con il DELETE fallito il banner non si vede | `callAnalyze` **aspetta** `draft.discard()`. Se lo scarto non è confermato resta al passo d'ingresso, con il messaggio e il banner, che riceve `discardFailed` dal hook. Il passaggio alla revisione avviene con la decisione già presa, quindi il primo salvataggio riguarda la revisione nuova | e2e **H4k**: DELETE interrotto → resta al passo, banner con `draft-discard-failed`. Poi scarto confermato → «Bozza salvata», e alla ricarica il banner propone la revisione **nuova**, non la vecchia | H4k verde in isolamento; corsa completa sotto |
| Successo di un piano nuovo: `clear()` chiudeva anche una bozza del server mai usata | `useWorkDraft.consumed`: `clear()` chiude sul server solo la bozza **ripresa o salvata da quel form**. Vale per `NewPlanForm` e `RecipeImportWizard` | e2e **H4l**: bozza proposta e non ripresa, piano creato da zero → la bozza è ancora sul server e si riprende con il suo contenuto | corsa completa sotto |

### P4 · determinismo di R1 (`b40f783`)

**Prima.** Lo script aspettava di vedere in `pg_stat_activity` il testo del writer con `pg_sleep`. Il testo compare già
quando A inizia la query, quindi B poteva partire prima che A tenesse il lock, e A poteva chiudere prima che B ci
entrasse. Il verde non provava la sovrapposizione.

**Ora la sovrapposizione è imposta:**
1. A chiama il writer e solo dopo si marca con `application_name = r1_a_locked`. Da lì tiene il lock fino al commit.
2. Lo script lancia B solo dopo aver visto il marcatore.
3. A non fa commit finché non vede B con `wait_event_type = 'Lock'`. Per vederlo, A rinfresca lo snapshot con
   `pg_stat_clear_snapshot()` e fa `reset role`: da `authenticated` gli stati delle altre sessioni non sono visibili.
4. Se B non entra in attesa entro 10 s, il test è **rosso**.

**Cosa garantisce.** Un verde dice due cose: B è rimasto in attesa di un lock mentre A teneva il suo, e alla fine ha
ricevuto lo stesso evento, con una sola riga. Non dice **quale** lock (advisory, di riga o d'indice): basta che B
aspetti A.

**Evidenza.** Con la 076: 5 su 5 verdi. Con i writer della 069: 3 su 3 rossi, `duplicate key … idx_ipe_invoice_line_once`.
In una prima stesura il test era rosso anche con la 076, per lo snapshot congelato e per il ruolo: il difetto era del
test, ed è corretto.

### P8 · Oggi (`849f61b`)

| Residuo | Correzione | Test | Evidenza |
|---|---|---|---|
| «Azioni suggerite»: con ritiri domani e riepilogo fallito, `todayPlan: null` proponeva «Pianifica la produzione» | `tomorrowPickupSuggestion()`: «Pianifica» solo se l'assenza del piano è **letta**; con il riepilogo giù solo «verifica che il piano li copra» | unit (pianifica, verifica, nessun ritiro); e2e **H2d**: nessun «Pianifica la produzione» con `production_plans` revocata | unit verdi |
| «Prossima cosa»: i documenti decidono la proposta del titolare ma non erano nell'indicatore | `NEXT_THING_SOURCES` include `documents`; l'indicatore li dichiara tutti | unit: la proposta `documents` del titolare e la fonte nell'elenco | unit verdi |
| «Appena completato» senza indicatore | Indicatore `completato` (fonte: piani) | H2b, quando la sezione compare | — |
| H2b controllava solo il primo indicatore per sezione; niente `suggerite` e `completato` | H2b controlla **tutti** gli indicatori visibili (sezione e formato), più `suggerite` e `completato` quando la sezione c'è | e2e H2b | corsa completa sotto |
| H2d: contesto temporale non fissato; asserzione su «Prossima cosa» condizionata alla card | H2d nei tre contesti: «Prossima cosa» **sempre** presente con indicatore non ok (la card «non so dirti» c'è sempre quando una fonte manca); ogni sezione visibile che legge piani o riepilogo è non ok; niente «Crea il piano», «Nessun piano…», «Pianifica…». Il ramo **mattutino** è fissato negli unit, sulla matrice contesto × momento | unit + e2e | — |

**Interpretazione conservativa (dichiarata).** «Fissare il contesto temporale» in e2e vorrebbe dire fissare l'ora del
server. L'app la legge da `new Date()` e non ha un aggancio di test, e aggiungerne uno al codice di produzione è
proprio ciò che il criterio vieta. Ho quindi fissato il momento dove la logica è pura (`nextThing`: ogni contesto e
ogni momento con il riepilogo non letto). In e2e resta solo ciò che vale a ogni ora. Le simulazioni di guasto restano
due fonti reali sul DB locale (H2c, H2d) più gli unit.

### Residui noti, fuori dal round

**Testata della produzione.** Due residui preesistenti, documentati in `REMEDIATION_REPORT.md` §6 senza estendere F-07:
- l'owner può cancellare un piano in bozza e perderne le righe per cascata;
- l'operatore può portare la testata a uno stato terminale con un UPDATE diretto.

### Verifica di chiusura del round 3

1. **Gate per commit:** typecheck, lint (0 errori, 35 warning), test e build verdi. Unit da 751 a **754**.
   `package-lock.json` invariato.
2. **Catena da zero:** 83 migration, **34 suite** verdi, comprese C1–C3, D1 e R1 nella forma nuova.
3. **e2e da zero** (`scripts/e2e/local.sh all`, build di produzione): **94 passati · 0 falliti · 2 saltati** (A8,
   E35, come prima). Da 92 a 94 per H4k e H4l. H2b, H2c, H2d e H4j sono verdi nella corsa completa. Stack e2e e
   container SQL fermati.

### Handover per il re-spot-check Codex (solo P3, P8 e il test P4)

- **Perimetro:** `git diff 2b2485b..HEAD`, quattro commit (tre di correzione e uno `docs`).
- **Da rileggere:**
  1. **084** (`discard_work_draft`) e `supabase/tests/work_drafts_write_order.test.sql` §084;
  2. `components/shared/useWorkDraft.ts`: `consumed`, `discardFailed`, `clear`;
  3. `components/recipes/RecipeImportWizard.tsx`: `callAnalyze`;
  4. `supabase/tests/concurrency/price_invoice_replay.sh`;
  5. `lib/today-plan.ts`: `NEXT_THING_SOURCES`, `tomorrowPickupSuggestion`;
  6. Oggi: «Appena completato» in `app/(main)/dashboard/page.tsx`;
  7. H2b, H2d, H4k e H4l in `e2e/tests/95-faseH-s3.spec.ts`.
- **Comandi:**
  ```bash
  bash scripts/db/local.sh all
  ```
  ```bash
  bash scripts/e2e/local.sh all
  ```
- **Dopo il sì di Codex:** giornata completa in staging con l'utente (G1–G12 con G7b e G7c), poi GO, poi rollout
  §17 e §21 (DB → edge → app).

## Rilascio

### Fase A — chiusura dei due blocchi P3 dello spot-check 3 (2026-11-28)

**Partenza e perimetro.**
- Si parte da `58c3a19`. Un commit di correzione, `ceb61f2`, con test.
- **Nessuna migration nuova**: le correzioni stanno nel hook delle bozze e si appoggiano alla 081 (lapide) e alla 084
  (scarto con sequenza).
- Nessun push; `main`, origin, Railway e Supabase di produzione non sono stati toccati. La Fase B, cioè il rilascio,
  non fa parte di questo lavoro.

| Blocco | Correzione | Test | Evidenza |
|---|---|---|---|
| **Primo POST in volo alla chiusura.** In un form senza bozza ripresa, la creazione andava a buon fine mentre l'autosalvataggio era ancora in volo. `clear()` vedeva `consumed = false` e non mandava né DELETE né lapide, così restava la bozza di un lavoro già registrato | In `useWorkDraft` la bozza è «del form» dall'**invio** del primo salvataggio, non dalla risposta. Lo scarto di chiusura ha una sequenza più alta di ogni POST del form. Se il POST è già arrivato al server, la 084 lo cancella; se arriva dopo, la lapide della 081 lo respinge (`discarded`). L'esito non dipende dall'ordine delle risposte | e2e **H4m**: primo POST trattenuto 6 s nel browser, poi «Crea piano» riuscito; quando il POST arriva, nessuna bozza alla riapertura. **Controfattuale** con il hook di `58c3a19`: H4m rossa («bozza di un lavoro già registrato», 1 banner) | H4m verde nella corsa completa |
| **Chiave riusata per il piano indipendente.** Il form ereditava il `requestKey` della bozza proposta e mai ripresa, e lo mandava anche per un piano creato da zero; alla ripresa la stessa chiave ricadeva sul primo piano | Il form ha una **chiave propria**; quella della bozza si adotta solo in `resume()` | e2e **H4l** rafforzato. Bozza completa proposta e non ripresa; piano da zero → `creato=1`, id1 con le sue note. Ripresa della bozza → `creato=1`, **id2 ≠ id1**, con le note della bozza. Il primo piano non cambia e alla fine non resta nessuna bozza. **Controfattuale** con il hook di `58c3a19`: la ripresa riceve `?gia=1`, cioè ricade sul primo piano | H4l verde nella corsa completa |

**Gate, tutti da zero.**

| Gate | Esito |
|---|---|
| typecheck | verde |
| lint | 0 errori, 35 warning invariati |
| unit | 754 verdi |
| build | verde |
| `package-lock.json` | invariato |
| catena SQL (`scripts/db/local.sh all`) | 83 migration, 34 suite |
| e2e (`scripts/e2e/local.sh all`) | **95 passati · 0 falliti · 2 saltati** (A8, E35, come prima) |

Nella corsa e2e completa sono verdi H4i, H4j, H4k, H4l e H4m; il passaggio da 94 a 95 è dovuto a H4m. Stack e
container fermati.

**Limite.** I controfattuali e2e sono stati eseguiti su una build ricostruita con il solo hook di `58c3a19`. H4l in
isolamento si salta perché le ricette del seed le creano le spec precedenti; il controfattuale di H4l viene quindi
dalla suite completa, quello di H4m da una corsa singola sullo stesso stack.

### Fase B — passo 2: migration in produzione (2026-11-29)

Progetto `btxmjfjctrwlmonbnjpz` (pasticceriaos), **Postgres 17**.

**Conferme dell'utente prima del via:**
- backup alle 11:35 UTC, punto di ritorno;
- autodeploy di Railway spento;
- `CRON_SECRET` impostato.

Due campi del messaggio di conferma erano rimasti segnaposto: il metodo di backup e la fine della finestra di blocco.
Ho preso per buono il «file verificato» della conferma precedente e ho considerato la finestra di circa 45 minuti.

1. **Pre-check in sola lettura (11:37 UTC), tutti puliti:**
   - produzione ferma alla 057;
   - zero NaN nei prezzi;
   - zero righe di piano con ricetta di un'altra organizzazione;
   - zero incoerenze di tenant (`tenant_coherence.sql`) e zero ricevimenti aperti doppi;
   - 2 utenti senza organizzazione, che dalla 080 ricevono P0043.

   Baseline: 12 movimenti del banco, 14 ricevimenti, 330 notifiche, 28 ingredienti con prezzo.
2. **058** applicata con il connettore Supabase (comandi identici al file, commenti tolti).
3. **Prova generale su staging** (`psos-marketplace-staging`, PG 17). 058 → 066 sono passate; la **067** è fallita con
   `customer_orders does not exist`. Staging non è una copia di produzione: nel suo storico mancano tra le altre 029,
   032 e 034. Restano lì 058 → 066, sopra uno schema già divergente. **Decisione dell'utente:** procedere in
   produzione senza prova generale su PG 17 per 067 → 084.
4. **059 → 084 in produzione**, dalle 11:46:14 alle 11:47:21 UTC. Un file alla volta con
   `supabase db query --remote --yes -f <file del repo>`, ognuno registrato in `supabase_migrations.schema_migrations`:
   **26 su 26 senza errori**.
5. **Post-check in sola lettura, tutti come attesi:**

   | Controllo | Esito |
   |---|---|
   | migration 058 → 084 registrate | 27 |
   | conteggi | invariati (banco 12, ricevimenti 14, notifiche 330, prezzi 28) |
   | prezzi senza evento nel registro | 0 |
   | firme con `assert_org_writer` | 10 |
   | guardie 074 / 080 / 082 | 7 trigger |
   | vincoli 076 / 079 | 4, validati |
   | `payload` delle bozze leggibile dal client | no |
   | `dedup_key` aggiornabile dal client | no |
   | `read` aggiornabile dal client | sì |
   | vista 083 accessibile ad anon | no |
   | `portal_confirm_order` eseguibile da authenticated | no |
   | firme delle bozze | 4 e 7 argomenti |
   | job scadenze con URL nel comando | 0 |
   | target dei job configurati | 1 |
   | segreto del job nel Vault | presente |

   La lunghezza del segreto nel Vault non è leggibile con il ruolo della CLI: va confermata da Dashboard (§19).

### Fase B — passo 3: Edge Function `expiry-alerts` (2026-11-29)

- **Segreto presente:** `CRON_SECRET` risulta tra i Function Secrets, aggiornato alle 11:31 UTC.
- **Difetto dello script corretto:** `scripts/deploy/expiry-alerts.sh` lo dava per assente. La CLI 3.x risponde in JSON
  e lo script cercava il nome in una tabella di testo. Ora accetta entrambi i formati.
- **Deploy:** `supabase functions deploy expiry-alerts --remote=btxmjfjctrwlmonbnjpz --yes`, con il consenso
  dell'utente: funzione **ACTIVE, versione 3**.
- **Da verificare (§19 passo 4, G10):** chiamata senza `x-cron-secret` → 401; chiamata dal job → 200; seconda chiamata
  nello stesso giorno → `notified: 0`. Serve una chiave del gateway, che qui non è disponibile in chiaro, quindi le
  chiamate le esegue l'utente. Va confermato anche, da Dashboard, che il Vault `expiry_alerts_cron_secret` coincide
  con `CRON_SECRET`.

**Prossimi passi, da fare con l'utente:**
- passo 4: deploy dell'app;
- riattivazione dell'autodeploy;
- fine del blocco operativo;
- verifiche di §17 (log di build «ADR 010 … 10 file», prezzo di prova che crea un evento `manual`) e G10.

**Finestra 069/070:** il codice live di `main` ora riceve `P0214` sulle modifiche di prezzo. Il blocco dei prezzi resta
in vigore fino al deploy dell'app.

## F0 · Navigazione compatta della console

29 novembre 2026 · Primo intervento di navigazione previsto da ADR 012 e dal blueprint WhatsApp centrale.

| Superficie | Prima | Con F0 |
|---|---|---|
| Desktop pasticceria | 15 voci in Operativo, Approvvigionamento e Sistema | **Come va** `/dashboard`, **Da confermare** `/activity`, **Banco** `/banco`, **Setup** `/recipes` e **Impostazioni** `/settings`. |
| Menu di servizio | Voci estese nel primario desktop e nel drawer mobile | Guida e gruppo espandibile **Operativo** con Produzione, Vendite, Ordini, Ricevimenti, Documenti, Magazzino, Ingredienti, Fornitori, Analytics e Attività. Su mobile **Altro** include anche Setup e Impostazioni. |
| Barra rapida mobile | Oggi · Laboratorio · Banco · Magazzino, più Altro | Identiche etichette e destinazioni. L’icona Attività apre il feed di Da confermare. |
| Titoli e percorso | Etichette delle tre sezioni precedenti | `Console / Come va` su `/dashboard` e `Operativo / Vendite` anche su `/customers` e sulle sottopagine. L’alias Attività resta nel servizio, mentre il percorso di `/activity` mostra Da confermare. |

Le route usano ancora le schermate esistenti, comprese quelle dietro Operativo. Da confermare apre il feed Attività. VOL-2 spiega i percorsi per chi usa la console e VOL-3 associa i nuovi ingressi alle route. La configurazione del menu fornitore segue gli stessi ingressi di prima.

**Test di navigazione.** Il test desktop entra in Vendite dal menu di servizio e verifica il percorso anche su Ordini cliente. Il test mobile verifica barra rapida e menu Operativo e apre Produzione. E26–27 cerca «Produzione» nella cella del registro movimenti, così il test verifica il movimento contabilizzato anche a menu chiuso.

**Gate su Node 22.22.0.** Typecheck, 755 unit in 81 file e build passati. Lint con 0 errori e 35 avvisi. La build contiene la patch React di ADR 010 in 10 file. Manifest delle dipendenze e lockfile sono invariati.

**E2E da zero.** `bash scripts/e2e/local.sh all` su copia isolata, stack locale nuovo, 83 migration applicate, seed sintetico e build di produzione. **96 passati, 0 falliti, 2 saltati** (A8 ed E35). Il primo giro aveva intercettato la voce Produzione nel menu chiuso durante E26–27. Il secondo giro completo, con il selettore della tabella, ha verificato anche E26–27. App e stack di test fermati alla fine.

**Handover.** M1 parte con prenotazioni via testo e vocale dopo la conferma scritta di Meta o del BSP. Segue M2 con i promemoria e il lavoro sulla coda unificata.

## F0b · Come va in tre blocchi

29 novembre 2026 · Criteri di `DESIGN_MINIMALE.md` §5 e `ANALISI_UI_UX_PROFONDA.md` §8.

| Superficie | Prima | Dopo |
|---|---|---|
| Come va | 7–10 sezioni visibili in base al contesto, 18 letture iniziali più il fabbisogno condizionale | Una priorità con un gesto, tre quantità del registro del banco di oggi, un dettaglio chiuso. Coda, agenda, KPI, attivazione, fabbisogni e layout per contesto restano in `/dashboard/dettaglio`, anche da **Da confermare → Bozze e dettaglio di oggi**. |
| Banco | Vendita rapida, ritiri, lista rimanenze e chiusura in posizione variabile | Vendita rapida → Ritiri → Chiusura. Il saldo del banco chiude la pagina, il per-prodotto resta in Magazzino → Banco. |
| Chiusura | Dato registrato, conteggio con molti riferimenti, conferma e ricevuta per riga | Stessa conferma, saldi e campi grandi, inizio con fonte e orario, esito per riga. |
| Scheda materia / finito | Saldo, ricerca, stato, previsioni, lotti o resoconto e movimenti | Saldo e provenienza → tre ultimi movimenti → gesto o storico. Lotti, fabbisogni e origine restano in `/dettaglio`. Il deep link con `lotto` porta alla vista che evidenzia il lotto. |

Il motore puro `lib/today-focus.ts` separa i dati noti dalle letture fallite. Accorpa per problema e fa confluire nel ricevimento già aperto la consegna collegata. Priorità esplicita: lotto scaduto o di oggi, consegne attese, verifica chiusura dopo le 17 di Roma, invii, lotti successivi, bozze. La coda accorpa le bozze server e del browser. Se una lettura manca, i problemi noti restano azionabili e «Tutto sotto controllo» resta riservato a letture complete. «Invenduti» è la quantità di scarti già registrati. «Rimasti» è il saldo, da contare a fine turno. La nota WhatsApp indica il canale in preparazione.

### Checklist per superficie

Il conteggio riguarda il contenuto della pagina. Shell condivisa e autenticazione sono trasversali. Si contano pulsanti, link e disclosure operativi, come «Bottoni+link» nell’analisi. Selettori, checkbox e input sono campi del modulo. I pannelli del feed e le viste V7 già esistenti si aprono sui loro percorsi di dettaglio. Per le fonti si contano le letture server del contenuto, come nella matrice di analisi. Una risoluzione della provenienza può leggere più tabelle in base ai tipi di riferimento. La lettura delle bozze del browser completa la fonte Bozze senza query server.

| Pagina | Blocchi / azioni / fonti | Avviso e gesto | Tipografia, fonti e accessibilità |
|---|---|---|---|
| `/dashboard` | **3 / max 6 / 5**. Le fonti sono ordini, lotti, banco, ricevimenti, bozze. | Una frase e un gesto sulla priorità. Le altre sono nella coda, una per tipologia. | Atkinson, quantità a 30 px, fonte e tempo di lettura. Riprova sul guasto quando il collegamento alla coda non occupa già quel posto. |
| `/banco` | **3 / max 6 / 2**. Registro del banco e ritiri. Un prodotto attivo mostra aggiungi/togli. Il selettore di prodotto conserva le quantità per una vendita multi-prodotto. | Fonte del banco giù: vendita manuale. Ritiri illeggibili: Riprova. Rimanenze illeggibili: chiusura aperta sulla sua lettura esplicita. | Quantità principali a 30 px, gesti rapidi a ≥44 px, stamp per le tre sezioni. |
| `/banco/chiusura` | **2 / max 5 / 1**. Una lettura della 083. Selezione e conteggio sono campi del form. Il tasto «Ho ricontrollato» segue una riga alla volta. | Fonte giù: Riprova e conteggio assente. Bozza e riprova conservano il comportamento V7. | Conteggi principali a 30 px. Il timbro comune identifica lo snapshot dei dati. Gli esiti per riga restano scritti. |
| `/inventory/scheda/[kind]/[id]` | **3 / max 6 / 4**. Anagrafica, proiezione, registro, provenienza. Al massimo tre link origine, un Riprova e due gesti finali. | Un gesto di riprova per le letture della scheda. Il conteggio apre lo strumento esistente. | Saldo e delta a 30 px, data e ora per movimento, fonte riletta con gli stessi controlli di accesso. |
| `/activity?coda=oggi` · `?coda=operazioni` | **1 / max 6 / 5** e **1 / 3 / 0** rispettivamente. | Un gesto per riga. | Ramo coda usa gli stessi stati, fonti, font e focus di Come va. L’elenco Operazioni offre le destinazioni esistenti. |

**Checklist comune.** Contrasti statici riportati sotto. Corpo del contenuto a 17 px, didascalie e fonti a 15 px, cifra operativa a 30 px. Focus visibile (anche sui `summary`), riduzione del movimento, icone Lucide senza emoji e contenuto che può andare a capo. Al Banco il prodotto predefinito resta vendibile con un tap e una conferma. Per un prodotto diverso si aggiunge la scelta nel selettore. In chiusura la revisione del saldo espone un pulsante alla volta, mentre tutti i conteggi restano modificabili. Il feed completo e i dettagli V7 conservano la densità precedente come viste di approfondimento.

### Contrasto statico sRGB

Metodo V1. Per ogni canale normalizzato (c), (c/12,92) fino a 0,04045, altrimenti (((c + 0,055) / 1,055)^{2,4}). Luminanza (L = 0,2126 R + 0,7152 G + 0,0722 B). Contrasto ((L_{max}+0,05)/(L_{min}+0,05)). Colori da `app/globals.css`. Le misure si riferiscono alle coppie informative usate nel contenuto F0b. Il testo inattivo sui pulsanti disabilitati e gli indicatori decorativi hanno un trattamento distinto.

| Testo / superficie | Chiaro | Scuro |
|---|---:|---:|
| Testo / sfondo | 13,47 | 14,65 |
| Testo / card | 14,68 | 12,90 |
| Testo / intestazione crema | 13,18 | 11,27 |
| Testo secondario / sfondo | 7,01 | 8,41 |
| Testo secondario / card | 7,64 | 7,40 |
| Testo secondario / crema | 6,86 | 6,47 |
| Testo intestazione / crema | 8,15 | 10,38 |
| Link / card | 7,09 | 9,39 |
| CTA / primary | 7,09 | 10,66 |
| CTA / primary hover | 9,07 | 13,49 |
| Registrato / card | 6,26 | 10,87 |
| Esito registrato / sfondo successo | 5,68 | 8,55 |
| Da verificare / card | 6,40 | 11,01 |
| Da verificare / crema | 5,75 | 9,62 |
| Da verificare / sfondo avviso | 6,03 | 9,78 |
| Rosso / card | 4,83 | 6,79 |
| Rosso / sfondo distruttivo | 4,64 | 7,05 |
| Rosso su crema, variante `danger-hover` | 5,81 | 5,15 |

Atkinson Hyperlegible 400/700, tondo e corsivo, WOFF2 Latin di Fontsource **5.3.0** con tarball verificato tramite SHA-512 e licenza OFL inclusa. `next/font/local` serve i file a build eseguita, senza chiamate a Google Fonts. QuantityFact usa ancora le cifre tabulari monospaziate. [Fontsource, consultato il 29/11/2026](https://fontsource.org/fonts/atkinson-hyperlegible/use) · [Sorgente e licenza upstream](https://github.com/google/fonts/tree/main/ofl/atkinsonhyperlegible).

### Verifiche

- **Gate su Node 22.22.0** · typecheck, 761 unit in 82 file e build passati. Lint con 0 errori e 35 avvisi. Build con patch ADR 010 presente in 10 file. Dipendenze, lockfile e migration invariati.
- **Browser, Come va** · Atkinson caricato e usato a 375/768/1024/1440 px. Corpo 17 px, tre quantità monospaziate a 30 px e nessun overflow del contenuto. Verifica in tema chiaro e scuro. Il primo controllo visivo ha rilevato che la dichiarazione di fallback in `:root` sovrascriveva la variabile di `next/font`. Il fallback ora è risolto al punto d’uso e il test asserisce font effettivo e font caricato.
- **Copertura** · `today-focus.test.ts` esercita priorità, fusione, orario, fonti indisponibili, distinzione invio manuale e bozze locali. H2c verifica il registro banco indisponibile su Banco, Chiusura e Come va. H2d mantiene la prova in guasto sui piani nel dettaglio V7. La nuova prova revoca la lettura della vista ordini e controlla lo stato parziale di Come va. H9 mantiene le precedenti larghezze e i contesti, mentre il test F0b misura blocchi, azioni, reflow e navigazione da tastiera alle quattro larghezze della specifica.
- **E2E da zero** · `bash scripts/e2e/local.sh all` con stack isolato, 83 migration, seed sintetico e build di produzione. **98 passati, 0 falliti, 2 skip preesistenti (A8 ed E35)**. Verifica di contrasto statico e prova visiva chiaro/scuro spuntate per Come va. Contrasto statico, tre blocchi al massimo, tetto dei pulsanti/link, fonte, focus e reflow spuntati per Come va, Banco, Chiusura e scheda stock nel test alle quattro larghezze. Le viste di dettaglio mantengono i test V7. Stack e app locali fermati dopo i test.

## F0b-2 · Magazzino essenziale

30 novembre 2026 · Base `17856fe`. Criteri di `DESIGN_MINIMALE.md` §1–2 e §5, `ANALISI_UI_UX_PROFONDA.md` §4 e §6.2.

| Vista | Prima | Dopo |
|---|---|---|
| Materie prime | Circa 10 sezioni e 10 tipi di azione tra toolbar, stati, filtri ed elenchi distinti per viewport. Tre letture. | **2 blocchi, 6 tipi di azione, 3 letture**. «Quanto ho?» raccoglie ricerca e riepilogo. «Le scorte» mostra prima i saldi da verificare, poi le scorte da riordinare. Le altre si aprono su richiesta. |
| Banco | Ricerca, selettore, rimanenze e card separata per i conteggi. Due letture. | **2 blocchi, 5 tipi di azione, 2 letture**. Stesso schema di Materie, con «A banco oggi», schede prodotto e «Chiudi il banco». |

`app/(main)/inventory/page.tsx` passa da **698 a 246 righe**. La mappatura e l’ordinamento puri sono in `lib/inventory-row-state.ts` (47 righe). `components/inventory/InventorySections.tsx` contiene il dettaglio «Contati oggi». Una struttura di righe si impila su telefono e si dispone in colonne da tablet. Le destinazioni e le scritture usano route, action e RPC esistenti.

### Cosa è stato rimosso e dove si trova

| Prima | Adesso |
|---|---|
| Scarica per ricetta nella testata | **Operativo → Scarica per ricetta**, accanto a **Produzione**, apre `/production/quick`. |
| Storico movimenti a fondo pagina | **Operativo → Movimenti** e rimandi dalle schede. |
| Fascia di KPI | Una riga con totale e conteggi delle eccezioni. |
| Banner dei saldi negativi | Prime righe della lista, con «Da verificare · sotto zero». |
| Chip Critici / Attenzione / Tutti | Eccezioni visibili, dettaglio «Mostra tutte le N scorte» per i registrati. |
| Tre tabelle, barre e percentuali | Un elenco con quantità, unità e un gesto per riga. |
| Cinque stati a colori | Tre stati testuali. Il motivo indica la soglia o spiega il saldo. |
| Valore stimato | «Valore magazzino» e composizione per ingrediente in Analisi. |
| Colonna della soglia | Motivo delle righe da riordinare. |
| Scorciatoia «Ritiri per giorno» accanto alla ricerca | Rimane nella pagina di ricerca e nei percorsi del Banco. |

### Checklist di pagina

| Verifica | Materie prime | Banco |
|---|---|---|
| [x] Due blocchi e un gesto per eccezione | Ricerca e riepilogo, poi scorte. Conteggio o ordine secondo il motivo. «Aggiorna giacenza» apre la scheda con il conteggio esistente. | Ricerca e riepilogo, poi rimanenze. Ogni prodotto apre una scheda. |
| [x] Tipi di azione | Cerca, toggle, gesto di riga, apertura dei dettagli, movimento manuale, bozze per fornitore. | Cerca, toggle, scheda, chiusura, apertura di «Contati oggi». |
| [x] Limite delle fonti | Tre: `getInventoryStockFull`, `listOpenOrderLines`, `listTodayCounts('materia')`. | Due: `getTodayFinishedGoodsTheoreticalSummary`, `listTodayCounts('banco')`. |
| [x] Fonte, orario e guasti | Timbro delle scorte e timbro dei conteggi visibili. Riepilogo assente se manca il saldo. «Atteso non disponibile» se mancano gli ordini. | Timbro del registro del banco e dei conteggi visibili. Riepilogo e righe disponibili dopo una lettura riuscita. |
| [x] Contrasto e tipografia | Atkinson a 17 px, secondari a 15 px, saldi monospaziati a 30 px. Contrasto riportato sotto. | Stesse misure. |
| [x] Accessibilità | Controlli da almeno 44 px, focus anche su `summary`, regola globale sul movimento ridotto. | Stesse misure e convenzioni. |
| [x] Regole e ordine | 10 test unitari sullo stato, lo zero, i disattivati e l’ordine. | Saldi dai movimenti del banco di oggi. |

Il riepilogo conta le righe con saldo leggibile anche quando manca una fonte secondaria. Ogni timbro in errore offre «Riprova» come recupero della lettura. «Contati oggi», «Mostra tutte» e i disattivati usano lo stesso gesto di apertura. Il controllo dei prezzi e la risoluzione dei lotti restano nelle viste esistenti.

### Contrasto statico sRGB

Metodo V1. Per ogni canale normalizzato (c), linearizzazione c/12,92 fino a 0,04045, altrimenti (((c+0,055)/1,055)^2,4). Luminanza (0,2126R+0,7152G+0,0722B). Rapporto ((Lmax+0,05)/(Lmin+0,05)). Coppie dei token di `app/globals.css`, inclusi hover e focus.

| Testo o indicatore / superficie | Chiaro | Scuro |
|---|---:|---:|
| Testo / sfondo | 13,47 | 14,65 |
| Testo / superficie elenco | 14,68 | 12,90 |
| Testo secondario / sfondo | 7,01 | 8,41 |
| Testo secondario / superficie elenco | 7,64 | 7,40 |
| Testo secondario / superficie hover | 6,54 | 8,12 |
| Titolo / intestazione crema | 8,15 | 10,38 |
| Primario / crema | 6,37 | 8,20 |
| Primario / sfondo | 6,51 | 10,66 |
| Primario / superficie elenco | 7,09 | 9,39 |
| Primario / superficie hover | 6,06 | 10,30 |
| Avviso / sfondo | 5,88 | 12,51 |
| Avviso / superficie elenco | 6,40 | 11,01 |
| Successo / sfondo | 5,75 | 12,34 |
| Successo / superficie elenco | 6,26 | 10,87 |
| Testo del pulsante / primario | 7,09 | 10,66 |
| Testo del pulsante / primario hover | 9,07 | 13,49 |

### Verifica finale

- **Browser Chromium.** Materie e Banco a **360, 375, 768, 1024 e 1440 px**, in chiaro e scuro. Tutte le 20 combinazioni sono passate: nessuno scroll orizzontale, controlli visibili da almeno 44 px, ricerca a 17 px e quantità a 30 px. I test aprono i conteggi e verificano anche il focus da tastiera sul dettaglio delle scorte.
- **E2E da zero.** `bash scripts/e2e/local.sh all` su stack locale nuovo, 83 migration, seed sintetico e build di produzione: **103 passati, 0 falliti, 2 skip preesistenti (A8, E35)**. H2e ha revocato e ripristinato in locale la lettura di scorte, ordini e conteggi. H2f ha verificato il prefill della quantità con una soglia positiva. D20 controlla il carico ricevuto in Magazzino, il valore in Analisi e il movimento nello storico. App e stack fermati al termine.
- **Gate Node 22.** Typecheck, **771 test unitari in 83 file** e build verdi. Lint con **0 errori** e 35 avvisi preesistenti. Il perimetro del commit comprende UI, navigazione, test e manuali. Lockfile invariato e nessuna migration aggiunta.

### Residui

La ricerca è sopra l’elenco. Le scorte registrate e quelle disattivate hanno due dettagli distinti. L’azione in blocco mostra il numero effettivo di bozze a operazione conclusa, perché la procedura esistente raggruppa per fornitore ed esclude le righe senza fornitore. L’etichetta iniziale indica il raggruppamento. Quando il pulsante è visibile, l’azione esistente continua a usare gli alert di riordino e può includere anche saldi negativi con fornitore assegnato. I collegamenti salvati a `?vista=critici` e `?vista=attenzione` aprono la vista standard con tutte le eccezioni. `?vista=tutti` apre anche i registrati.

## F0b-3 · Dettaglio piano e ordine essenziali

30 novembre 2026 · Base `68925a2`. Criteri di `DESIGN_MINIMALE.md` §1–2 e §5 e di `ANALISI_UI_UX_PROFONDA.md` §4 e §6.

| Pagina | Prima | Dopo |
|---|---|---|
| Piano `/production/[id]` | Ricette, fabbisogno, rimanenza, note, preflight, azioni e due resoconti distribuiti in due colonne. | **3 blocchi**. «L’atto» contiene conferma con anteprima o ricevuta, «Cosa produco» elenca le ricette, «Dettaglio» parte chiuso. La conferma usa lo stesso elemento su desktop e mobile. |
| Ordine `/orders/[id]` | Avvisi, azioni, righe, residuo, lotti e storico aperti, con una seconda azione di ricezione sul parziale. | **3 blocchi**. «Il gesto» mostra l’azione per stato, «Cosa ordino» le righe e il totale, «Dettaglio» parte chiuso. La pipeline resta nell’intestazione. |

| Verifica | Piano | Ordine |
|---|---|---|
| Azioni operative | **4 tipi**. Conferma, annulla, prepara bozze o componi l’ordine, apri dettaglio. I collegamenti di provenienza restano percorsi di consultazione. | **5 tipi**. Gesto per stato, annulla, registra documento, registra lotto, apri dettaglio. Dopo un invio fallito, il ricevimento manuale resta raggiungibile sotto Dettaglio. |
| Fonti invocate dalle pagine | **3 aperto**: piano, fabbisogno, preflight. **5 completato**: piano, fabbisogno, rimanenza, movimenti, autore. **2 annullato**: piano e fabbisogno. | **2–3**. Ordine e storico sempre. Su bozza interna si legge il canale del fornitore. Su parziale o ricevuto si leggono i lotti. Le due condizioni sono disgiunte. |
| Guasti | La ricevuta distingue l’autore del registro illeggibile da un autore assente. La lettura dei due registri dei movimenti può essere parziale. Il dialog mantiene il percorso V5 in caso di anteprima indisponibile. | Storico e lotti illeggibili espongono il timbro e la riprova. Il modulo dei lotti appare solo con dati leggibili. Se manca il canale della bozza interna, il gesto di invio attende una lettura riuscita. |

### Dove si trovano i dettagli

| Contenuto | Destinazione |
|---|---|
| Fabbisogno e costo stimato | Piano → Dettaglio → Fabbisogno ingredienti. I mancanti e le bozze sono anche sintetizzati nell’atto. |
| Rimanenza teorica, movimenti e lotti usati | Piano completato → Dettaglio → Rimanenza teorica / Movimenti del piano / Lotti usati e scaduti. Il link nella ricevuta apre il dettaglio dei movimenti. |
| Residuo parziale | Sintesi per unità nel gesto, righe in Ordine → Dettaglio → Ricezione parziale. |
| Lotti e scadenze | Ordine → Dettaglio → Lotti e scadenze, con stato nel titolo. Sul parziale il modulo propone il ricevuto ancora da tracciare. |
| Storico stato | Ordine → Dettaglio → Storico stato. |
| Fornitore e note | Dettaglio. Il nome del fornitore resta titolo dell’ordine. Le note delle ricette restano sulle righe. |

L’icona delle ricette è `BookOpen`. Il flash ordine usa il toast condiviso con `role="status"`. Il flash piano e gli esiti di bozze e lotti sono testuali. La pipeline usa il segno di spunta Lucide. La ricevuta di produzione occupa il posto della card di conferma separata. Le diciture di invio provengono da `DISPATCH_COPY`.

### Contrasto statico sRGB

Metodo V1. Canali normalizzati e linearizzati con `c/12,92` fino a 0,04045 e `((c+0,055)/1,055)^2,4` oltre. Luminanza `0,2126R+0,7152G+0,0722B`. Rapporto `(Lmax+0,05)/(Lmin+0,05)`.

| Testo / superficie | Chiaro | Scuro |
|---|---:|---:|
| Testo / sfondo | 13,47 | 14,65 |
| Testo / superficie | 14,04 | 13,76 |
| Testo / card | 14,68 | 12,90 |
| Testo / esito positivo | 13,32 | 10,14 |
| Testo / avviso | 13,83 | 11,45 |
| Secondario / sfondo | 7,01 | 8,41 |
| Secondario / superficie | 7,31 | 7,90 |
| Secondario / card | 7,64 | 7,40 |
| Secondario / superficie hover | 6,54 | 8,12 |
| Canale neutro / crema con tinta al 7% | 6,00 | 5,23 |
| Secondario / esito positivo | 6,93 | 5,82 |
| Secondario / avviso | 7,20 | 6,58 |
| Titolo / crema | 8,15 | 10,38 |
| Primario / crema | 6,37 | 8,20 |
| Primario / sfondo | 6,51 | 10,66 |
| Primario / superficie | 6,78 | 10,01 |
| Primario / card | 7,09 | 9,39 |
| Primario / superficie hover | 6,06 | 10,30 |
| Primario / esito positivo | 6,43 | 7,38 |
| Primario / avviso | 6,68 | 8,34 |
| Testo pulsante / primario | 7,09 | 10,66 |
| Testo pulsante / primario hover | 9,07 | 13,49 |
| Avviso / sfondo | 5,88 | 12,51 |
| Avviso / card | 6,40 | 11,01 |
| Avviso / tinta avviso | 6,03 | 9,78 |
| Successo / superficie | 5,99 | 11,59 |
| Successo / card | 6,26 | 10,87 |
| Successo / tinta successo | 5,68 | 8,55 |
| Info / tinta info | 8,15 | 10,38 |
| Badge negativo / tinta negativa | 4,64 | 7,05 |
| Testo distruttivo / sfondo | 5,94 | 6,69 |
| Testo distruttivo / superficie | 6,19 | 6,28 |
| Testo distruttivo / card | 6,47 | 5,89 |
| Testo distruttivo / tinta negativa | 6,21 | 6,11 |

### Verifica finale

- **Browser Chromium.** Piano completato e ordine parziale su **360, 375, 768, 1024 e 1440 px**, in chiaro e scuro. Tutte le 20 combinazioni senza scroll orizzontale, con corpo a 17 px, numeri operativi a 30 px e controlli visibili di almeno 44 px. Il test del piano aperto verifica il focus su `summary` e l’apertura da tastiera. Acquisite immagini a 375 e 768 px.
- **E2E da zero.** `bash scripts/e2e/local.sh all` su stack isolato con 83 migration, seed sintetico e build di produzione. **108 passati, 0 falliti, 2 skip preesistenti (A8 ed E35)**. Passati E25, D25–27 e i cinque nuovi casi. I guasti simulati interessano fabbisogno, preflight, lotti, storico, canale e registro dell’autore. Il test del piano completato apre i movimenti dalla ricevuta e verifica il dettaglio dei lotti. App e stack fermati al termine.
- **Gate Node 22.** Typecheck, **777 test unitari in 84 file** e build verdi. Lint con **0 errori** e 35 avvisi preesistenti. I sei casi su residuo e lotti coprono il parziale, il ricevuto storico, il raggruppamento per unità, la ripartizione, la conversione e le grandezze incompatibili. Manifest e lockfile invariati.

### Residui

I piani storici privi di resoconto mostrano lo stato completato e dichiarano che manca il resoconto. Il fabbisogno completo usa la vista esistente. L’anteprima usa il calcolo V5 per le infornate da confermare. Nei parziali, il residuo raggruppa solo quantità con la stessa unità. Nei ricevuti storici senza quantità per riga, per i lotti si conserva la quantità ordinata. Il riepilogo dei lotti converte solo unità compatibili secondo le stesse regole del ricevimento e ripartisce il totale tracciato tra le righe dello stesso ingrediente.

## F0b-4 · Analisi essenziale

30 novembre 2026 · Base `0a67fd8`. Regola dei tre blocchi applicata alla consultazione di valori e tendenze.

| Prima | Dopo |
|---|---|
| 8 blocchi, incluse quattro card KPI e tre tabelle aperte. | **3 blocchi**. «Come va» mostra i tre numeri in un gruppo, «Tendenze» mostra spesa e distribuzioni, «Dettaglio» resta chiuso. |
| Barre impilate, badge e percentuali ripetevano gli stessi conteggi. | Due distribuzioni con stato e conteggio. La spesa mensile conserva il grafico con etichette, importi e numero di ordini. |
| Un errore in una delle letture portava tutta la pagina all’error boundary. | **5 chiamate** alle fonti con `settleSources`. Il timbro elenca le fonti, indica l’orario e offre «Riprova» per il dato mancante. |
| Collegamenti di approfondimento sparsi tra i pannelli. | **5 tipi di azione**. Riga ricetta, riga ingrediente, riga ordine, navigazione agli elenchi o alla prima ricetta, apertura dei dettagli. «Riprova» recupera una fonte che non ha risposto. |

### Cosa cambia posto

| Contenuto | Dove si trova |
|---|---|
| Card KPI | Tre numeri a 30 px in «Come va». Il conteggio ingredienti e le scorte da riordinare sono su una riga di testo. |
| Barre impilate `StatusBar` | Conteggi a parole in «Tendenze». I parziali sono contati a parte quando presenti perché la vista degli ordini aperti li restituisce. |
| Food cost per ricetta | Dettaglio dedicato con sei ricette, costi incompleti e margine stimato. Ogni ricetta apre il costo con la sua provenienza. |
| Tabelle ingredienti | Un pannello «Ingredienti che pesano» con due classifiche separate e timbri distinti. La prima conserva spesa, quantità acquistata, ultimo prezzo e variazione. La seconda conserva giacenza, fornitore e valore. Un ingrediente può comparire in entrambe. |
| Tabella ordini aperti | Righe impilabili con nome, data, stato, righe e importo. Gli inviati mostrano l’esito effettivo dalla fonte canonica `DISPATCH_COPY`. |
| Emoji di ricette e vuoto, glifi ▲▼✓ | Nomi delle ricette e stato vuoto in testo. La variazione usa il segno e la parola «stabile» quando i prezzi coincidono. |

«Come va» e «Tendenze» dipendono da scorte, ordini aperti e spesa degli ordini ricevuti. Nel «Dettaglio», il costo usa la fonte ricette, la classifica per spesa usa la fonte ingredienti, la classifica per valore usa le scorte e gli ordini recenti usano gli ordini aperti. Lo stato vuoto complessivo richiede tutte e cinque le letture riuscite. I totali monetari indicano quando derivano da importi o prezzi parziali.

### Contrasto statico sRGB

Metodo V1. Ogni canale normalizzato è linearizzato con `c/12,92` fino a 0,04045 e `((c+0,055)/1,055)^2,4` oltre. Luminanza `0,2126R+0,7152G+0,0722B`. Rapporto `(Lmax+0,05)/(Lmin+0,05)`. Valori ricavati dai token di `app/globals.css`.

| Testo o indicatore / superficie | Chiaro | Scuro |
|---|---:|---:|
| Titolo / crema | 8,15 | 10,38 |
| Testo / sfondo | 13,47 | 14,65 |
| Testo / card | 14,68 | 12,90 |
| Testo / riga al passaggio | 12,56 | 14,15 |
| Secondario / sfondo | 7,01 | 8,41 |
| Secondario / card | 7,64 | 7,40 |
| Secondario o prezzo stabile / riga al passaggio | 6,54 | 8,12 |
| Primario / sfondo | 6,51 | 10,66 |
| Primario / card | 7,09 | 9,39 |
| Primario / riga al passaggio e barra su traccia | 6,06 | 10,30 |
| Avviso / sfondo | 5,88 | 12,51 |
| Avviso / card | 6,40 | 11,01 |
| Avviso / riga al passaggio | 5,48 | 12,08 |
| Aumento / card | 6,47 | 5,89 |
| Aumento / riga al passaggio | 5,53 | 6,46 |
| Ribasso / card | 6,26 | 10,87 |
| Ribasso / riga al passaggio | 5,36 | 11,92 |

### Verifica finale

- **Browser Chromium.** 360, 375, 768, 1024 e 1440 px in entrambi i temi, con i tre pannelli del Dettaglio aperti. In tutte le 10 combinazioni il corpo è a 17 px, i controlli di pagina misurano almeno 44 px e la pagina rimane entro la larghezza dello schermo. Il riepilogo usa cifre a 30 px. Focus visibile e apertura da tastiera verificati.
- **Cinque guasti effettivi nello stack locale.** Revoca e ripristino separati sulle viste di scorte, ordini, spesa mensile, spesa per ingrediente e costo ricette. Verificati i timbri parziali e indisponibili, «Riprova» e la leggibilità dei valori delle altre fonti.
- **E2E da zero.** `bash scripts/e2e/local.sh all` con 83 migration applicate, seed sintetico e build di produzione. **112 passati, 0 falliti, 2 skip preesistenti (A8 ed E35)**. D20, E28–29 ed E34 verdi. Analisi passa anche nel giro mobile della Fase F. Stack e app fermati al termine.
- **Gate Node 22.** Typecheck, **777 test unitari in 84 file** e build verdi. Lint con **0 errori** e 35 avvisi preesistenti. I casi nuovi verificano la composizione nella suite browser. Manifest e lockfile invariati.

### Residui

La voce «Analytics» del menu Operativo apre la pagina «Analisi». La spesa mensile mostra i mesi restituiti dalla fonte, senza interpolare mesi vuoti. «Spesa dell’ultimo mese» espone il mese a cui è attribuita la spesa. La quota nella classifica per scorte ha per base le sole scorte a valore positivo. Il totale di magazzino continua a usare il valore netto dei saldi valorizzati. La distribuzione riporta i livelli della vista di stock, mentre la riga delle scorte da riordinare usa la regola operativa del Magazzino.

## F0b-5 · Ricetta essenziale

30 novembre 2026 · Base `82b456e`. La scheda apre con il costo e mostra come si forma.

| Prima | Dopo |
|---|---|
| 7 sezioni tra intestazione, tabella, colonne e azioni. Pagina da 307 righe. | **3 blocchi** in 230 righe. «Il costo», «Composizione» e «Dettaglio». |
| Costo in una card laterale e azioni sparse. | **6 tipi di azione**. Completa il costo o imposta il prezzo di vendita, modifica, segna prodotto, apri la riga ingrediente e la relativa provenienza, correggi l’unità, apri il dettaglio. I primi tre gesti sono accanto al costo. |
| Un guasto del calcolo ingredienti mandava la scheda all’error boundary. | **3 fonti esistenti**. Ricetta, calcolo ingredienti e registro prezzi. Il registro viene letto per gli ingredienti con un prezzo. Un guasto del calcolo mostra «Non posso dire quanto costa». Un guasto del registro lascia costo e quantità leggibili e segnala le origini mancanti sulle righe. |

### Cosa è cambiato

| Contenuto | Dove si trova |
|---|---|
| Card del costo | Primo blocco, con costo per porzione a 30 px, totale batch, margine stimato e relative esclusioni. I calcoli riusano `recipeCostState` e le diciture di `costStateLabel`. |
| Tabella degli ingredienti | Elenco impilabile con quantità, costo e link al prezzo dell’ingrediente. La provenienza usa `PriceOriginLine` compatto, compresi i link al documento o all’ordine quando disponibili. |
| Barretta di incidenza | Percentuale testuale. Con costo incompleto, l’incidenza usa il subtotale delle righe calcolabili e lo dichiara accanto al numero. |
| Emoji nell’intestazione | Nome, categoria e stato testuale Attiva o Inattiva. |
| Info ricetta e note | «Dettaglio» chiuso di default. |

I timbri `costo-ricetta` e `composizione-ricetta` espongono lo stato e l’ora delle rispettive fonti. `dettaglio-ricetta` usa l’ora della lettura della ricetta. «Riprova» ricarica la scheda in caso di errore.

### Contrasto statico sRGB

Metodo V1. Ogni canale normalizzato è linearizzato con `c/12,92` fino a 0,04045 e `((c+0,055)/1,055)^2,4` oltre. Luminanza `0,2126R+0,7152G+0,0722B`. Rapporto `(Lmax+0,05)/(Lmin+0,05)`. I valori usano i token di `app/globals.css`.

| Testo o indicatore / superficie | Chiaro | Scuro |
|---|---:|---:|
| Intestazione e ritorno / crema | 8,15 | 10,38 |
| Testo / sfondo | 13,47 | 14,65 |
| Testo / card | 14,68 | 12,90 |
| Testo / azione secondaria al passaggio | 12,56 | 14,15 |
| Secondario / sfondo | 7,01 | 8,41 |
| Secondario / card | 7,64 | 7,40 |
| Secondario e badge inattivo / superficie al passaggio | 6,54 | 8,12 |
| Primario e focus / sfondo | 6,51 | 10,66 |
| Primario e focus / card | 7,09 | 9,39 |
| Primario e focus / superficie al passaggio | 6,06 | 10,30 |
| Focus / crema | 6,37 | 8,20 |
| Testo azione primaria / primario | 7,09 | 10,66 |
| Testo azione primaria / primario al passaggio | 9,07 | 13,49 |
| Avviso o margine intermedio / card | 6,40 | 11,01 |
| Avviso / sfondo | 5,88 | 12,51 |
| Margine basso / card | 6,47 | 5,89 |
| Margine alto / card | 6,26 | 10,87 |
| Stato Attiva / tinta successo | 5,68 | 8,55 |

### Verifica finale

- **Browser Chromium.** Scheda a 360, 375, 768, 1024 e 1440 px nei due temi. Tutte le 10 combinazioni con composizione leggibile, Dettaglio aperto durante la misura, corpo a 17 px, costo a 30 px, tocchi da almeno 44 px e nessuno scroll orizzontale. Focus visibile e apertura del Dettaglio da tastiera verificati.
- **E2E da zero.** `bash scripts/e2e/local.sh all` con 83 migration applicate, dati sintetici e build di produzione. **116 passati, 0 falliti, 2 skip preesistenti (A8 ed E35)**. A6, A7, E34 e i quattro nuovi casi verdi. Le revoche di lettura della vista del calcolo e del registro sono state applicate separatamente e ripristinate a fine test. App e stack locali fermati.
- **Gate Node 22.** Typecheck, **777 test unitari in 84 file** e build verdi. Lint con **0 errori** e 35 avvisi preesistenti. Il subtotale e la sua qualifica sono verificati con una ricetta sintetica dal costo incompleto. Manifest e lockfile invariati.

### Residui

Il registro prezzi mantiene il limite esistente di 200 ingredienti per chiamata. Se gli eventi non si leggono, gli importi provengono comunque dal calcolo con i prezzi in anagrafica. Il totale parziale e le sue quote descrivono soltanto le righe con costo calcolabile.

## Chiusura F0b

F0 ha introdotto la navigazione compatta. F0b ha applicato la stessa gerarchia alle cinque tappe della consultazione e del lavoro operativo.

| Tappa | Esito | Limiti dichiarati |
|---|---|---|
| Come va | Priorità, tre quantità del banco e approfondimenti. | Le viste per contesto e il quadro esteso sono in «Tutto il resto». Le quantità del riepilogo dipendono dal registro del banco e dall’orario di lettura. |
| Magazzino | Due blocchi e un gesto per riga. | La ricerca sta sopra gli elenchi. L’ordine in blocco mostra il conteggio effettivo dopo il raggruppamento e può includere saldi negativi con fornitore. |
| Piano e ordine | Atto o gesto, contenuto e dettaglio. | I piani storici senza resoconto espongono lo stato noto. Nei ricevuti storici senza conteggio per riga, i lotti usano la quantità ordinata. |
| Analisi | Tre indicatori, tendenze e classifiche in dettaglio. | Il grafico usa i mesi disponibili. Le quote per valore considerano le sole scorte a valore positivo. |
| Ricetta | Costo prima, composizione e dettaglio. | La provenienza dipende dagli eventi disponibili. I subtotali dichiarano quante righe coprono. |

Il commit F0b-5 resta locale sul ramo `security/audit-2026-11` in attesa di revisione.

## M1T · Pilota Telegram

Il pilota riceve testo e note vocali in chat private autorizzate. Il modello estrae una prenotazione secondo il contratto `m1t-v1`. Il codice confronta i frammenti con il comando, risolve la ricetta nel catalogo pilota e verifica i valori prima di costruire il riepilogo. La conferma monouso emette il payload strutturato del dry-run nei log. Le sole operazioni sul database sono letture delle ricette attive filtrate per organizzazione. [ADR 013](docs/adr/013-telegram-transcription-pilot.md)

### Fixture sintetiche

Le date sono calcolate con orologio fissato al 1° dicembre 2025 a Roma, mentre in UTC è ancora il 30 novembre. I risultati provengono dai test con risposte JSON simulate. La tabella verifica le regole del codice su quelle risposte e lascia aperta la misurazione del modello reale. [Test di estrazione](modules/agent-capture/__tests__/capture.test.ts)

| Input | Atteso | Ottenuto | Esito |
|---|---|---|---|
| Ciao, per sabato 6 dicembre vorrei una Sacher per 8 persone | Sacher, 1 pezzo, 6 dicembre 2025, 8 porzioni | Sacher, 1 pezzo, 6 dicembre 2025, 8 porzioni | Passa |
| Vorrei una Sacher | Chiede la data | «Per quando?» | Passa |
| Vorrei una Sacher per domani | Sacher, 1 pezzo, 2 dicembre | Sacher, 1 pezzo, 2 dicembre | Passa |
| Una Sacher per sabato prossimo | Sacher, 1 pezzo, 6 dicembre | Sacher, 1 pezzo, 6 dicembre | Passa |
| Vorrei un chilo e mezzo di Cannoli per domani | Cannoli, 1,5 kg, 2 dicembre | Cannoli, 1,5 kg, 2 dicembre | Passa |
| Vorrei duekg di Cannoli per domani | Cannoli, 2 kg, 2 dicembre | Cannoli, 2 kg, 2 dicembre | Passa |
| Due pezzi di croisant per domani | Croissant, 2 pezzi, 2 dicembre | Croissant, 2 pezzi, 2 dicembre | Passa |
| Una sacher torta per domani | Torta Sacher, 1 pezzo, 2 dicembre | Torta Sacher, 1 pezzo, 2 dicembre | Passa |
| Una Torta Luna per domani | Chiede il nome del prodotto | «Non trovo questo prodotto» | Passa |
| Due panettoni e una Sacher per sabato | Chiede due messaggi anche se il modello propone solo la Sacher | «Mandami una prenotazione per messaggio» | Passa |
| Quanto burro ho? | Risposta di cortesia | «Questo bot di prova capisce solo le prenotazioni» | Passa |
| 3 Sacher per domani | Chiede l’unità anche se il modello restituisce pezzi | «Quanto, in kg o in pezzi?» | Passa |
| Una Sacher per domani pomeriggio | 2 dicembre, preferenza pomeriggio, ora vuota | 2 dicembre, preferenza pomeriggio, ora vuota | Passa |
| Una Sacher per il 5 o il 6 dicembre | Chiede una sola data | «Per quando?» | Passa |
| Una Sacher per il 5 o il 6 | Chiede una sola data | «Per quando?» | Passa |
| Una Sacher per il 5 o 6 dicembre | Chiede una sola data | «Per quando?» | Passa |
| Una Sacher per domani o dopodomani | Chiede una sola data | «Per quando?» | Passa |
| Solo una emoji | Chiede un comando testuale | «Scrivi il comando di prenotazione» | Passa |
| Una Sacher per il 2025-12-06 alle 15:30 | 6 dicembre 2025, 15:30 | 6 dicembre 2025, 15:30 | Passa |
| Una Sacher per il 31 febbraio 2026 | Rifiuta la data impossibile | «Per quando?» | Passa |
| Due kg di farina con una Sacher per domani | Chiede la quantità della Sacher | «Quanto, in kg o in pezzi?» | Passa |
| Una Sacher per domani alle 14 o 15 | Chiede l’ora o la fascia | «A che ora, o in quale fascia, vuoi ritirare?» | Passa |
| Vorrei 2 o 3 kg di Cannoli per domani | Chiede una sola quantità | «Quanto, in kg o in pezzi?» | Passa |
| Non vorrei una Sacher per domani | Riconosce la negazione | Risposta di cortesia | Passa |

### Rubrica per le note vocali del personale

Preparare almeno dieci note reali, includendo il rumore del laboratorio, gli accenti del personale, parole spezzate, quantità simili all’ascolto e almeno due comandi ambigui. Prima di inviare ogni nota, segnare nella tabella i valori attesi o il motivo di dubbio. Il bot mostra la trascrizione nella stessa chat privata, così il titolare può confrontarla con la nota. Usare l’ID di riga nella rubrica, evitando nomi e contatti dei clienti. Per una prova completa usare anche i tre pulsanti, compreso un secondo tocco sulla stessa proposta, e verificare che una correzione chieda di riscrivere il comando completo a testo.

| Nota | Condizioni | Valori attesi o ambiguità | Trascrizione leggibile (sì/no) | Proposta esatta, errata o chiarimento | Dettaglio |
|---|---|---|---|---|---|
| V01 | | | | | |
| V02 | | | | | |
| V03 | | | | | |
| V04 | | | | | |
| V05 | | | | | |
| V06 | | | | | |
| V07 | | | | | |
| V08 | | | | | |
| V09 | | | | | |
| V10 | | | | | |

Leggere separatamente il rapporto tra proposte esatte e comandi chiari, il numero di proposte inventate sui comandi ambigui e il numero di trascrizioni leggibili senza indovinare. Una domanda pertinente su un caso ambiguo è un esito positivo. Obiettivi indicativi del pilota: almeno 90% di proposte esatte sui comandi chiari, zero proposte inventate sui casi ambigui e trascrizioni decifrabili. La decisione sul passaggio a WhatsApp resta al titolare.

### Runbook di attivazione

1. Creare un bot con `/newbot` in BotFather e disabilitare l’aggiunta ai gruppi con `/setjoingroups`. Raccogliere gli ID numerici delle chat private autorizzate. Prima di collegare il webhook, si possono leggere da `message.chat.id` con `getUpdates` dopo un messaggio sintetico `/start`. [Telegram Bot API](https://core.telegram.org/bots/api#getupdates)
2. Configurare il servizio Railway con una singola replica. Impostare `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET` (generabile con `openssl rand -hex 32`), `TELEGRAM_PILOT_CHAT_IDS` (ID separati da virgola), `TELEGRAM_PILOT_ORG_ID` (UUID dell’organizzazione che possiede il catalogo) e `GEMINI_API_KEY` per testo e voce. La lettura usa `NEXT_PUBLIC_SUPABASE_URL` e `SUPABASE_SERVICE_ROLE_KEY` già previste dal client admin. I segreti vanno solo nell’ambiente. Con la sola `ANTHROPIC_API_KEY` funziona l’estrazione da testo. I modelli predefiniti sono `gemini-3.8-flash` e `claude-sonnet-5-5`, sovrascrivibili con `AGENT_CAPTURE_GEMINI_MODEL` e `AGENT_CAPTURE_ANTHROPIC_MODEL`. [Gemini](https://aistudio.google.com/docs/models/gemini-3.8-flash) · [Claude](https://platform.claude.com/docs/en/build-with-claude/structured-outputs)
3. Dopo il deploy autorizzato, impostare `PILOT_BASE_URL` al dominio HTTPS dell’app, senza slash finale. Incollare nel terminale token e segreto quando richiesti dal seguente comando Bash. Il JSON atteso contiene `ok: true`.

   ```bash
   (
     read -r -s -p 'Token bot: ' PILOT_BOT_TOKEN
     printf '\n'
     read -r -s -p 'Segreto webhook: ' PILOT_WEBHOOK_SECRET
     printf '\n'
     curl --fail-with-body --silent --show-error --config - <<EOF_CURL
   url = "https://api.telegram.org/bot${PILOT_BOT_TOKEN}/setWebhook"
   data-urlencode = "url=${PILOT_BASE_URL}/api/webhooks/telegram"
   data-urlencode = "secret_token=${PILOT_WEBHOOK_SECRET}"
   data-urlencode = "allowed_updates=[\"message\",\"callback_query\"]"
   data-urlencode = "max_connections=1"
   EOF_CURL
   )
   ```

   [Telegram · setWebhook](https://core.telegram.org/bots/api#setwebhook)

4. Controllare `getWebhookInfo`, poi provare una chat autorizzata e una privata fuori elenco. Dalla chat autorizzata inviare un testo e una nota vocale Telegram Ogg/Opus sotto 90 secondi. Controllare riepilogo, conferma monouso e un solo evento `conferma_dry_run` con ID organizzazione, ID ricetta, quantità, unità e data. Il payload include le preferenze di ritiro e le porzioni quando disponibili. Comandi, trascrizioni, audio e segreti sono esclusi dai log applicativi. Per sospendere il pilota, rimuovere il webhook con `deleteWebhook`. [Telegram · getWebhookInfo](https://core.telegram.org/bots/api#getwebhookinfo) · [Telegram · deleteWebhook](https://core.telegram.org/bots/api#deletewebhook)

### Scelte del pilota e verifica

- La revisione `m1t-v1` distingue le porzioni dalla quantità ordinata, tratta «pomeriggio» come preferenza senza ora e chiede chiarimenti su unità omesse, date alternative, nomi non univoci e orari concorrenti. La regola per «sabato prossimo» usa la prossima occorrenza strettamente futura nel calendario di Roma. I casi reali della rubrica possono guidare la revisione seguente.
- Il webhook accetta il formato Ogg/Opus delle note vocali native, verifica la durata anche nel contenitore ricevuto e limita il download a 4 MiB. L’audio viene inviato inline a Gemini in memoria. BakeryOS salva zero file audio. La trascrizione compare nella chat Telegram per il confronto manuale. [Gemini · Audio](https://aistudio.google.com/docs/audio) · [Formato Ogg/Opus](https://www.rfc-editor.org/rfc/rfc7845.html)
- Il segreto mancante o errato restituisce 403. Token mancante o configurazione pilota non valida restituiscono 503. Con webhook attivo e chiavi AI assenti il testo risponde che l’estrazione è indisponibile e la voce propone il comando a testo senza scaricare il file. L’ack precede il lavoro tramite `after()`. Dedup e stato sono in memoria, con 20 ingressi al minuto per chat e scadenza proposta di 15 minuti. Riavvii o deploy fanno decadere i pulsanti aperti e possono interrompere una lavorazione già accettata. [Next.js 15 · Self-hosting](https://nextjs.org/docs/15/app/guides/self-hosting#after)
- Zero scritture, zero migration, zero RPC, manifest e lockfile invariati. Il pilota usa l’allowlist delle chat. Verifica del mittente, plausibilità storica e mapping definitivo del payload al modello d’ordine restano in M1. Il prompt M1 in Documenti era inaccessibile per i permessi di macOS, quindi il contratto è stato ricostruito dal prompt M1T, dall’ADR 013 e dalla proposta locale di cattura.
- Gate in Node 22: typecheck, 816 test in 88 file e build verdi. Lint con 0 errori e 35 avvisi preesistenti. Le 24 fixture usano un provider simulato e la lettura del catalogo è coperta da un mock del client admin. Il bot reale, il webhook Railway e la qualità delle trascrizioni restano da collaudare con la rubrica. Dopo la misura, M1 WhatsApp resta vincolato alla conferma scritta di Meta o del BSP.

## Migration 085 · ruoli vendite/ordini e guardie piano (2026-12-02)

Fonte: `ANALISI_CLAUDE.md`, difetti **D1** e **D8**. Base `bad9aee`. Nessuna modifica al codice applicativo, nessun push.
**Esposizione oggi: nulla**, perché in produzione gli 8 membri sono tutti `owner`. La 085 va applicata prima di
invitare il primo viewer o baker.

### Cosa ho trovato leggendo, prima di scrivere

- **Scritture dirette dell'app sugli ordini.** `modules/ordering/repository.ts` aggiorna `purchase_orders` (`patchOrder`)
  e cancella e reinserisce `order_line_items` dal client; la RLS lì controlla solo l'organizzazione. Il ruolo nelle 8
  RPC era quindi aggirabile con una PATCH. Come chiedeva il prompt mi sono fermato e ho chiesto: l'utente ha scelto di
  **aggiungere alla 085 una guardia che rifiuta al solo viewer le scritture dirette** su ordini e vendite.
- **Annullamento del piano.** `cancelPlan` è un UPDATE diretto a `status = 'cancelled'`, non una RPC. L'utente ha scelto
  di **bloccare solo `completed`** e lasciare `cancelled` com'è.
- **Perché la cascata sfuggiva alla 080.** La guardia sulle righe del piano scatta solo per le scritture dirette del
  client. Le cancellazioni a cascata della FK girano con l'identità del proprietario della tabella, quindi per quel
  trigger non sono «del client» e la riga con infornate veniva cancellata insieme al piano. La correzione sta sulla
  testata: un trigger BEFORE DELETE su `production_plans`.

### Cosa fa la 085

| Punto | Correzione | Errore |
|---|---|---|
| D1 · ruolo | `assert_org_writer` come prima istruzione di `ingest_sale`, `reverse_sale`, `relink_sale_lines`, `set_order_status`, `mark_order_sent`, `create_purchase_order`, `place_marketplace_order`, `connect_supplier_by_key_hash` | `P0050` |
| D1 · tenant | `ingest_sale` e `relink_sale_lines` verificano che ogni ricetta sia dell'organizzazione, prima di ogni scrittura | `P0045` |
| D1 · scritture dirette | trigger su `purchase_orders`, `order_line_items`, `sales`, `sale_lines`: rifiuta il solo viewer | `P0050` |
| D8 · DELETE piano | negato dal client se una riga ha `posted_batch_count > 0`; le bozze senza infornate restano cancellabili | `P0051` |
| D8 · chiusura | UPDATE diretto verso `completed` negato; la RPC `complete_production_plan` resta la via | `P0051` |

I corpi delle 8 funzioni sono la versione in vigore più le sole righe di guardia. Verificato con un diff contro le
definizioni d'origine (050, 048, 047, 051, 057): **0 righe rimosse**, aggiunte solo le righe marcate «085».

### Test e controfattuali

`supabase/tests/writer_roles_sales_orders.test.sql`, la prima suite sulle vendite:
- viewer rifiutato su ognuna delle 8 funzioni e sulle scritture dirette;
- baker e owner ammessi: ordine creato e modificato, vendita registrata e stornata, riga collegata;
- ricetta di un'altra organizzazione rifiutata in vendita e collegamento, senza vendita né movimento scritti;
- piano con infornate non cancellabile, riga e movimenti intatti; bozza cancellabile; `completed` solo via RPC;
- isolamento tra organizzazioni.

Controfattuali a guardia spenta, dentro la suite (savepoint e rollback):
- senza `assert_org_writer` il viewer registra una vendita;
- senza il trigger sulla testata l'owner cancella il piano e la cascata porta via la riga con infornate;
- senza il trigger sugli ordini il viewer modifica l'ordine.

Controprova manuale sul tenant: con la versione 050 di `ingest_sale` la vendita con la ricetta di un'altra
organizzazione viene accettata e scrive 1 movimento con `recipe_id` altrui; con la 085 è rifiutata.

Il censimento nella suite 080 (`[080-A0]`) passa da 10 firme / 8 nomi a 18 / 16: è un conteggio, non un'asserzione di
comportamento.

### Residui e un difetto nuovo

- **`cancelled` da client.** L'annullamento del piano resta un UPDATE diretto: un baker può annullare un piano via API
  senza passare dall'app. Per chiuderlo servono una RPC di annullamento e una modifica a `cancelPlan`.
- **`ingest_sale_system` / `reverse_sale_system`** (cassa, service role) non sono toccate: non hanno un utente né un
  ruolo. Il tenant della ricetta lì dipende dalla mappatura prodotti della cassa.
- **Writer non toccati:** restano fuori le RPC che la 074 e la 080 avevano già coperto e quelle di sola piattaforma.
- **Difetto nuovo, non corretto (fuori perimetro):** annullare un ordine d'acquisto **in bozza** fallisce. L'app lo
  permette (`draft → cancelled`, `modules/ordering/service.ts:33`) e chiama `set_order_status`, ma il vincolo
  `purchase_orders_sent_at_status_check` (007) accetta `cancelled` solo con `sent_at` valorizzato: una bozza non ce
  l'ha, quindi l'UPDATE è rifiutato (`23514`, «Valore non valido»). L'ho incontrato scrivendo la suite (verificato
  in SQL; non riprodotto dall'interfaccia). Colpisce anche la conversione di una bozza in ordine condiviso: l'annullo
  della bozza d'origine fallisce in silenzio (`modules/marketplace/actions.ts:114-120`, errore ignorato di proposito) e
  la bozza resta in lista.

## Correzioni review-2 (2026-12-02)

Due correzioni, una migration e un commit ciascuna: D12 (086) e D7 (087). Nessun push.

### D12 · una bozza d'ordine si può annullare (migration 086)

**Prima.** Il vincolo `purchase_orders_sent_at_status_check` (007) accettava `sent_at IS NULL` solo con `status = 'draft'`.
Annullare una bozza (che non ha `sent_at`) falliva con `23514`. Due percorsi dell'app ci passavano:
- «Annulla ordine» sul dettaglio di una bozza: l'azione falliva e la pagina non mostrava nulla;
- «Crea ordine condiviso» da una bozza: l'annullo della bozza d'origine falliva e l'errore era ignorato di proposito
  (`catch {}`), quindi la bozza restava aperta in lista.

**Dopo.** `sent_at IS NULL` vale per `draft` e `cancelled`. Ciclo di vita: `draft → cancelled | sent → confirmed →
partial → received`; un ordine inviato si annulla tenendo `sent_at`. `sent_at` continua a significare «quando è stato
inviato».

**Verifica fatta prima di scrivere: nessuno presume «cancelled ⇒ inviato».** Tutti i consumatori di `sent_at`:

| Dove | Uso |
|---|---|
| `app/(main)/dashboard/dettaglio/page.tsx:269` | filtro `status === 'sent' && sentAt`: solo ordini inviati |
| `modules/ordering/repository.ts`, `modules/reporting/repository.ts` | mapping della colonna e patch all'invio |
| viste 021 / 049 | la espongono soltanto |
| RPC 047 / 063 / 074 / 085 | la valorizzano all'invio |

**Cambio di comportamento della conversione (dichiarato).** Dopo «Crea ordine condiviso», la bozza d'origine ora risulta
`cancelled`, con la nota «Convertita in ordine condiviso …» nello storico: sparisce dalle bozze aperte. Prima restava
`draft`. Il ramo che ignorava l'errore non lo ignora più (`modules/marketplace/actions.ts`): se l'annullo fallisce
(per esempio la bozza è stata inviata nel frattempo), l'ordine condiviso resta valido, l'errore va nel log del server e
il dettaglio dell'ordine mostra «la bozza d'origine non è stata annullata» con il link alla bozza
(`?bozza=<id>`, `app/(main)/marketplace/orders/[id]/page.tsx`).

**Test.**
- SQL, `purchase_order_cancel_draft.test.sql`: bozza → `cancelled` dalla RPC dell'app con `sent_at` NULL e riga di
  storico; ordine inviato → `cancelled` conserva `sent_at`; `draft → sent` e `draft → confirmed` senza `sent_at`
  rifiutati (`23514`); bozza con `sent_at` rifiutata; controfattuale con il vincolo della 007 (l'annullo fallisce);
  conversione: `place_marketplace_order` poi `set_order_status` lasciano la bozza `cancelled` con la nota.
- Unitari, `modules/marketplace/__tests__/place-order-draft-conversion.test.ts` (4): annullo riuscito, annullo fallito
  (redirect con `bozza=`, errore registrato), nessuna bozza d'origine, place fallito (bozza non toccata).
- e2e, nuovo `D28` in `e2e/tests/40-faseD-ricezione.spec.ts`: crea una bozza, «Annulla ordine», la pagina dice
  «Questo ordine è stato annullato» anche dopo il ricaricamento e non offre più invio né annullo. Il percorso non era
  coperto: per questo il conteggio e2e sale di uno.

**Non coperto da e2e:** la conversione dall'interfaccia (serve un fornitore prima solo email e poi collegato). È coperta
in SQL e dal test unitario dell'action.

**Residuo.** `handleCancel` nel dettaglio ordine (`app/(main)/orders/[id]/page.tsx:104`) ignora ancora l'esito di
`cancelOrderAction`: se l'annullo fallisce per un altro motivo (ruolo, stato cambiato) la pagina non lo dice. Non è più
il caso normale, ma resta un errore silenzioso.

### D7 · il fabbisogno non conta più le unità incompatibili con fattore 1 (migration 087)

**Prima.** `v_ingredient_requirements` (070) sommava `quantity × batch × coalesce(unit_conversion_factor(...), 1)`. Una
riga ricetta con un'unità che non si converte in quella di magazzino entrava nel totale così com'era: «200 g» di uova
tenute a pezzi diventavano «400 pz» su due infornate. Ne derivavano un «manca» falso nel dettaglio piano, una riga
sbagliata nelle bozze d'ordine dai mancanti e un «Coperto ✓» o «Mancano N» inaffidabile in dashboard. Preflight e
conferma quelle righe le escludono già: il fabbisogno prometteva un consumo che non sarebbe avvenuto.

**Dopo.** Stessa regola dello spec `modules/production/requirements.ts`:
- `total_required` somma solo le righe convertibili (0 se non ce ne sono); `estimated_shortage` e il suo costo seguono;
- tre colonne nuove in coda: `unit_incompatible`, `excluded_lines`, `excluded_recipe_ids`;
- le 16 colonne consumate restano con nome, ordine e tipo (verificato nel test); grant e `security_invoker` invariati.

| Esempio del test (2 infornate) | Prima | Dopo |
|---|---|---|
| Uova a pezzi, ricetta 200 g | serve 400 pz, manca 400 pz | totale 0, nessun mancante, `unit_incompatible`, ricetta indicata |
| Zucchero in g: 0,2 kg in una ricetta, 3 pz in un'altra | serve 403 g | serve 400 g, manca 300 g, una riga esclusa dichiarata |
| Farina in kg, ricetta 500 g | serve 1 kg, manca 0,6 kg | invariato |

**Nell'app.**
- Dettaglio piano, «Fabbisogno ingredienti»: la riga esclusa compare in testa come «unità da correggere · esclusa dal
  calcolo · Correggi la ricetta →» (link a `/recipes/<id>/edit`; con più ricette, un link per ricetta con il nome). Non
  mostra «Serve» né «manca». Con un totale parziale dice «una riga esclusa dal calcolo» e «copre le righe calcolate».
- Dashboard di dettaglio: con zero mancanti ma righe escluse non dice più «Coperto ✓»; dice «Da verificare» e manda al
  piano.
- Bozze d'ordine dai mancanti (`createDraftOrdersFromShortage`, `/orders/new?plan=`): nessuna modifica al codice. Leggono
  `estimated_shortage > 0`, quindi la riga incompatibile non c'è più.
- La lettura è tollerante: su un DB senza le colonne nuove l'app si comporta come prima.

**Scelta dichiarata sul caso misto.** Per un ingrediente con righe in parte convertibili il mancante della quota
calcolata è reale e resta nelle bozze d'ordine (nell'esempio, 300 g di zucchero). La quota esclusa non si può stimare:
la riga è marcata finché la ricetta non viene corretta.

**Test.**
- SQL, `requirements_unit_incompatible.test.sql`: formula precedente documentata (400 e 403); ingrediente solo
  incompatibile escluso e marcato; misto con la sola quota convertibile; farina invariata; bozza dai mancanti via
  `create_purchase_order` senza la riga incompatibile; isolamento tra organizzazioni; contratto delle colonne.
- Unitari, `modules/reporting/__tests__/requirement-state.test.ts` (4): stato della riga, ordinamento, «coperto» solo
  senza esclusioni, etichetta.
- e2e, nuovo test in `e2e/tests/97-f0b3-dettagli.spec.ts`: piano sintetico con una riga g → pz; il dettaglio mostra
  «unità da correggere · esclusa dal calcolo», il link alla ricetta, niente «Serve» o «manca», nessun ordine proposto.

**Verifica sullo schema dopo la catena:** nessuna funzione o vista in vigore contiene più
`unit_conversion_factor(...), 1`. VOL-8 §8.2 punto 7 è chiuso (residuo C19/D7).

### Gate (albero finale, 2026-12-02)

| Gate | Esito |
|---|---|
| `npm run typecheck` | verde |
| `npm run lint` | 0 errori, 35 avvisi (invariati) |
| `npm run test` | 826 test in 90 file (erano 818 in 88: +4 action, +4 fabbisogno) |
| `npm run build` | verde |
| `bash scripts/db/local.sh all` | catena da zero fino alla 087 (86 file applicati, la 017 è esclusa), **37 suite** verdi |
| `bash scripts/db/upgrade-check.sh` | base `b74f31c`, **30 migration di upgrade**, post-check e 37 suite verdi |
| `bash scripts/e2e/local.sh all` | **118 passati, 0 falliti, 2 saltati** |
| lockfile | invariati |

Due numeri diversi da quelli attesi, entrambi in aumento:
- **37 suite, non 35:** le due correzioni hanno ciascuna un file di test SQL nuovo.
- **118 e2e, non 116:** D28 (annullamento della bozza) e D7 (unità da correggere nel dettaglio piano). I 2 saltati sono
  gli stessi di prima (A8, E35).

### Rollout

`PRODUCTION_ROLLOUT.md` §23 (086) e §24 (087). **Entrambe prima del deploy dell'app.** Nessuna dipende dall'app: sono
sicure con la versione oggi in produzione. Nel verso opposto, l'app nuova senza la 086 mostrerebbe a ogni conversione
l'avviso «la bozza d'origine non è stata annullata»; senza la 087 si comporta come prima.

### Residui

- `handleCancel` nel dettaglio ordine ignora ancora l'esito dell'annullo (errore silenzioso se fallisce per ruolo o
  stato cambiato).
- La conversione bozza → ordine condiviso non ha un e2e dall'interfaccia (coperta in SQL e nei test unitari).
- Ingrediente con righe in parte convertibili: il totale è parziale finché la ricetta non viene corretta.
- Fuori perimetro, invariati: D0, annullamento del piano via RPC, D6+D11, D9/D10, sonda M1T-2a.

## Rilascio in batch · review-1 + review-2 in produzione (2026-12-02)

Portate in produzione le correzioni accumulate: D3, D2, D5 (review-1), 085, 086 (D12) e 087 (D7). Nessun codice nuovo:
solo rilascio. Backup di Supabase confermato dall'utente; GO espliciti per le migration, per il push su `main` e per la
prova del prezzo.

### Precondizioni

| Controllo | Esito |
|---|---|
| Commit `fix(087)` con tutti i gate verdi | `44a8f5b` (gate nella sezione «Correzioni review-2») |
| Stack e2e fermo | sì |
| Albero | pulito salvo `docs/adr/013-telegram-transcription-pilot.md`, modificato dall'utente e non incluso |
| Push del ramo | `security/audit-2026-11` da `bad9aee` a `44a8f5b`, nessun deploy |

### Migration in produzione (Supabase `btxmjfjctrwlmonbnjpz`, Postgres 17.6)

Un file alla volta con `supabase db query --remote=<ref> --yes -f <file del repo>`, ognuno registrato in
`supabase_migrations.schema_migrations`. **3 su 3 senza errori.**

| Migration | Applicata (UTC) | Versione registrata | Post-check |
|---|---|---|---|
| 085 | 10:52:11 | `20261202105220` | 8 writer su 8 con `assert_org_writer`; 18 firme in tutto; 5 trigger presenti e attivi; trigger del piano su `DELETE OR UPDATE` |
| 086 | 10:52:30 | `20261202105230` | CHECK con `('draft','cancelled')` sul ramo `sent_at IS NULL`, convalidato |
| 087 | 10:52:49 | `20261202105249` | vista a 19 colonne (16 precedenti in ordine, 3 nuove); 0 viste e 0 funzioni con fattore 1; `security_invoker=on`; grant di lettura ad `authenticated` |

Pre-check letti prima: 0 righe in violazione del nuovo CHECK; 8 membri, tutti `owner`; 1 piano in bozza con infornate
registrate (dopo la 085 non è più cancellabile dall'app); 1 riga ricetta con unità non convertibile («Crème Brûlée»,
bacca di vaniglia in g contro pz), oggi in nessun piano: nessun numero è cambiato a schermo.

**«cancelled ⇒ inviato», riverificato in produzione.** `sent_at` compare in una vista (`v_open_orders`, che la espone e
filtra per stato `draft`/`sent`/`confirmed`/`partial`) e in tre funzioni che la valorizzano all'invio
(`begin_order_dispatch`, `mark_order_sent`, `receive_marketplace_order`). Nessuna la legge come condizione.

**Primo tentativo della 085 non partito.** `--remote` senza riferimento ha risposto «progetto non collegato» prima di
connettersi: nessuna scrittura. Ripetuto con il riferimento esplicito.

### Confronto schema ↔ catena

Produzione contro la catena del repo ricostruita da zero (impronta di nomi, tipi, definizioni):

| Oggetti | Numero | Esito |
|---|---|---|
| tabelle | 44 | identiche |
| colonne (con tipo) | 656 | identiche |
| viste | 18 | identiche |
| policy (con condizioni) | 105 | identiche |
| trigger (con tipo e stato) | 38 | identici |
| vincoli CHECK | 87 | stessi nomi |
| funzioni | 73 | stesse firme; 66 con corpo identico, 2 diverse solo negli spazi, 5 diverse solo nei commenti |

Le 5 funzioni con commenti diversi sono vecchie e non toccate da questo rilascio: `fn_connection_column_guard`,
`fn_marketplace_order_immutable_cols`, `fn_marketplace_order_status_guard`, `reverse_sale_system`,
`run_nightly_reconciliation`. In produzione mancano i commenti `--` interni; tolti quelli, il codice è uguale.

### Push su `main` e deploy

| Passo | Esito |
|---|---|
| `main` | fast-forward `49b6996` → `44a8f5b`, push alle 10:54:26 UTC |
| Deploy Railway | `f048d260`, **SUCCESS** alle 10:56:40 UTC, commit `44a8f5bc47350a6672797658c46ee6608e774069` |
| Patch ADR 010 nel log di build | «applicata a 10 file» (postinstall) e «presente in 10 file» (prebuild) |
| Avvio | Next.js 15.5.29, «Ready in 926ms», nessun errore nei log di runtime |

**SHA di produzione: `44a8f5b`.** Il deploy precedente (`781e9f3f`, `49b6996`) resta disponibile per il rollback.

### Smoke post-deploy

| Prova | Come | Esito |
|---|---|---|
| App raggiungibile | HTTP senza sessione | `/login` 200; `/dashboard`, `/inventory`, `/analytics`, `/recipes`, `/orders`, `/production` rimandano al login |
| §17 prezzo | SQL con la sessione del titolare di «QA Pasticceria Alfa», RPC `record_ingredient_price` (la stessa dell'app) su «SMOKE Farina 00» | evento `manual` creato (1,21 €/kg, seq 29), poi ripristino a 1,20 (seq 30); proiezione di nuovo a 1,20; nessun `P0214` |
| 085 | cataloghi | 8 writer con la guardia, 5 trigger attivi |
| D12 | cataloghi | il CHECK accetta `cancelled` senza `sent_at` |
| D7 | cataloghi e dati | vista senza fattore 1; 132 righe di fabbisogno su 13 piani, nessuna marcata (l'unica riga ricetta incompatibile non è in alcun piano) |

**Non fatto, dichiarato:**
- **Superfici F0b dopo il login** (Come va, Magazzino, Analisi, Ricetta): non ho credenziali e non le uso. Da guardare
  con il tuo account.
- **D12 dall'interfaccia:** «Annulla ordine» su una bozza richiede una scrittura che non ha avuto il via. In produzione
  oggi non ci sono bozze (5 ordini inviati, 11 ricevuti).
- **D7 dall'interfaccia:** nessun piano contiene la riga incompatibile, quindi «unità da correggere» non compare ancora
  da nessuna parte. Coperto dall'e2e locale.
- **Prova del prezzo dall'interfaccia:** fatta in SQL sul percorso dell'app, non cliccando il form. Restano due eventi
  `manual` di prova nel registro (append-only) dell'organizzazione QA.

### D0, protezione di `main` e residui

- **D0 resta aperto:** gli avvisi di scadenza sono fermi finché `CRON_SECRET` (almeno 32 caratteri) non è impostato nei
  segreti della funzione e dove lo legge il job. È un'azione tua, con il runbook già dato.
- **D4:** `main` e il ramo sono allineati sul codice. La protezione di `main` su GitHub (PR obbligatoria) è un'azione
  tua nelle impostazioni del repository.
- **Documentazione di rilascio:** questo report, `PRODUCTION_ROLLOUT.md` §22 e §25 e VOL-5 §5.7 sono in un commit di
  sola documentazione sul ramo, **non** su `main`: un push su `main` farebbe ripartire il deploy.
- Invariati: annullamento del piano via RPC, `handleCancel` che ignora l'esito, D6+D11, D9/D10, sonda M1T-2a,
  Postgres 17 in produzione contro 15 nei test.

## Canale WhatsApp del titolare (2026-12-02)

Ramo `feat/whatsapp-channel`, non su `main`. Il titolare fa dalla chat le operazioni quotidiane già presenti nel gestionale: testo, vocali, foto di fogli, foto con didascalia. Decisione, architettura e mappa completa delle operazioni: [ADR 014](docs/adr/014-whatsapp-channel.md). Guida del modulo: [`modules/whatsapp/AGENTS.md`](modules/whatsapp/AGENTS.md). Migration `088_whatsapp_channel.sql`, rollout in `PRODUCTION_ROLLOUT.md` §26.

**Non fatto, per incarico:** nessun push su `main`, nessun deploy, nessuna scrittura sulla produzione Supabase, nessun numero reale collegato. La 088 esiste solo nella catena locale.

### Cosa è simulato e cosa è reale

| Parte | Nei collaudi | Stato reale |
|---|---|---|
| Servizi di dominio, RPC, RLS, trigger della 088 | **veri**, su Postgres locale (stack Supabase locale) | uguali a quelli della produzione, salvo la 088 non ancora applicata |
| Motore del canale, interprete, registro, proposte | **veri** | — |
| Route `/api/webhooks/whatsapp`, pagina Impostazioni | **vere**, app compilata e avviata (`next build` + `next start`) | — |
| Meta (Graph API) | **simulato**: trasporto finto nei collaudi d'integrazione, server HTTP locale nella spec Playwright | **mai chiamato**. Nessuna app Meta, nessun numero, nessun webhook sottoscritto |
| MiMo via OpenCode | **simulato**: risposte preparate, chiamate contate | **mai chiamato**. Nessuna chiave. Indirizzo dell'endpoint e forma del blocco audio non verificati |

Quindi: la qualità di trascrizione di `mimo-v2.6-flash` su vocali e foto vere **non è misurata**. È misurato che cosa fa BakeryOs con ciascun tipo di risposta (leggibile, parziale, vuota, troncata, errore).

### Stato per operazione

| Operazione | Stato reale | Collaudo | Prerequisiti mancanti |
|---|---|---|---|
| Collegamento del numero dal sito, scollegamento | pronto | integrazione 01, Playwright W3–W4, W8, SQL 088 | 088 in produzione, variabili `WHATSAPP_*` e `SUPABASE_JWT_SECRET`, app Meta |
| Webhook: challenge, firma, account e numero | pronto | unità, Playwright W1–W2 | app Meta e sottoscrizione del webhook |
| Consultazioni (piano, fabbisogno, giacenze, sotto scorta, scadenze, ordini, ricevimenti, documenti, banco, prenotazioni, riepilogo) | pronte | integrazione 02–05 | come sopra |
| Piano di produzione: crea, aggiorna righe | pronto | integrazione 02 (scritto, con refusi, dettato, fotografato) | come sopra; per vocali e foto anche OpenCode |
| Produzione già fatta, completamento del piano | pronto | integrazione 02, 05, 08 | come sopra |
| Applicare la settimana tipo (modificarla è vietato) | pronto | integrazione 02, 06 | come sopra |
| Ordine fornitore: bozza, invio, annullamento | pronto | integrazione 03, 08 | come sopra. L'invio reale usa il canale email già configurato del fornitore |
| Ricevimento su ordine, parziale e residuo, senza ordine, tutto l'ordine, apertura | pronto | integrazione 04, 05, 08 | come sopra |
| Ricevimento aperto da foto del DDT con lotti | pronto | integrazione 04 | come sopra + OpenCode |
| Documenti: archivio da foto o PDF; confronto, anomalia e archiviazione di un documento già presente | pronto | integrazione 04, 08 | come sopra + OpenCode per le foto (il PDF con testo non lo usa) |
| Magazzino: conteggio, scarto | pronto | integrazione 05 | come sopra |
| Banco: vendita, invenduto, chiusura | pronto | integrazione 05 | come sopra |
| Prenotazioni: crea, avanza di stato | pronto | integrazione 05 | come sopra |
| Importazione ricetta da testo o foto | pronto | integrazione 05, Playwright W5 | come sopra + OpenCode per le foto |
| Lettura di vocali | costruita, **non provata con audio vero** | integrazione 02, 07, Playwright W7 (MiMo simulato) | OpenCode: endpoint, chiave, formato audio verificato con `scripts/whatsapp/mimo-probe.mjs` |
| Lettura di foto | costruita, **non provata con foto vere** | integrazione 02, 04, 05, 07 (MiMo simulato) | OpenCode: endpoint e chiave |
| Impostazioni da WhatsApp | **vietato**, per decisione | integrazione 06, SQL 088, Playwright W6 | — |
| Nuovi fornitori da WhatsApp, anche indirettamente | **vietato**, per decisione | integrazione 03, 04, 06, SQL 088, Playwright W6 | — |

### Le dodici prove richieste

| # | Prova | Dove | Esito |
|---|---|---|---|
| 1 | Stesso comando scritto bene, con refusi, dettato, fotografato → stessa proposta | `02-produzione` | passa |
| 2 | Lettura incompleta: si chiede solo ciò che manca | `02` («due [inaudibile] di brioche»), `04` (lotto su 20 righe), `05` (dose della ricetta) | passa |
| 3 | Archiviare un DDT: zero movimenti di magazzino | `04` | passa |
| 4 | «Ne aspettavo 10, ne sono arrivati 8» con doppio tap: 8 kg una volta, poi solo il residuo | `04` | passa |
| 5 | «Prepara l'ordine»: bozza, zero invii | `03` | passa |
| 6 | Una proposta vecchia non sovrascrive una modifica fatta dopo dal sito | `02` (piano), `04` (ricevimento del collega), `05` (giacenza) | passa |
| 7 | Modifica delle impostazioni: fallisce anche chiamando direttamente il gestore | `06`, SQL 088 | passa |
| 8 | Fornitore sconosciuto: zero fornitori nuovi | `03`, `04`, `06` (anche percorso indiretto reale del marketplace e proposta manipolata) | passa |
| 9 | Digressioni: «Oggi 40 brioche. Ieri ne abbiamo fatte 60. Ah, prendi il latte tornando.» → solo le 40 | `02` | passa |
| 10 | Errori di database e del fornitore di trascrizione: nessun dato inventato | `07` | passa |
| 11 | Titolare di un'altra organizzazione e mittente revocato | `01` | passa |
| 12 | Chiamate MiMo effettive per tipo di messaggio | `07` (tabella nell'ADR 014) | passa: testo, domande, tap e chiarimenti scritti 0; nuovo vocale 1; nuova foto 1; riconsegne e stessi byte 0; nuova foto dopo una tagliata 1; PDF con testo 0 |

Il piano di produzione è una delle prove, non l'obiettivo: ogni dominio ha un percorso completo messaggio → proposta → conferma → effetto letto dal servizio che alimenta la pagina del sito, un caso ambiguo e un tentativo doppio.

### Difetti trovati dai collaudi e corretti prima della consegna

- «Sono arrivati 2 cartoni di burro» diventava 2 kg: ora chiede i kg.
- Dopo «Correggi» su un conteggio o uno scarto, la correzione scritta non cambiava il valore proposto.
- «Che bella giornata» era letta come «bolla» (documenti).
- «Confronta la fattura … con l'ordine» finiva sullo stato degli ordini.
- Il numero di una fattura non veniva letto dal parser dei DDT: ora si legge solo dall'etichetta esplicita.
- Due ordini allo stesso fornitore nello stesso giorno davano due pulsanti di scelta identici: ora la domanda elenca il contenuto di ciascuno e i pulsanti sono numerati.

### Controlli del repository

Tutti eseguiti sul codice finale del ramo, Node 22.

| Controllo | Esito |
|---|---|
| `npm run typecheck` | pulito |
| `npm run lint` | 0 errori, 41 avvisi (6 nel modulo nuovo: parametri non usati con prefisso `_`, come nel resto del repo) |
| `npm run test` | 920 prove in 94 file, tutte verdi (94 del canale: interprete 52, lettura 10, Meta/MiMo/pulsanti/lingua 25, registro 7) |
| `npm run build` | compilato; route `/api/webhooks/whatsapp` presente |
| `bash scripts/db/local.sh all` | catena completa fino alla 088 e 38 suite SQL verdi (`whatsapp_channel.test.sql` compresa) |
| `bash scripts/db/upgrade-check.sh` | upgrade dalla base storica e suite: verdi |
| `bash scripts/e2e/local.sh whatsapp` | 112 prove d'integrazione in 8 file, tutte verdi (motore e servizi veri su Supabase locale) |
| `bash scripts/e2e/local.sh all` | 126 passate, 2 saltate (`A8` e `E35`, per le loro condizioni sui dati del seed: non riguardano il canale). La spec `85-whatsapp` (8 prove) è dentro il giro; rieseguita da sola dopo l'ultima correzione: verde |
| `bash scripts/e2e/local.sh down` | stack e app locali fermati |

Meta e OpenCode in tutti questi giri sono simulati, come dichiarato sopra.

### Limiti dichiarati

- Interprete a regole: una frase fuori dalle forme previste resta senza effetto e il canale lo dice. Non c'è un modello che «capisce comunque».
- Limite di messaggi (20 al minuto) e dei tentativi di collegamento in memoria del processo: adatti a una sola istanza.
- Il PDF di prova dei collaudi è scritto a mano e `pdf-parse` non lo apre: in quel collaudo l'estrazione del testo è sostituita, il resto del percorso è vero. L'estrazione reale è coperta dalla spec `80-goods-receipts`.
- La spec `85-whatsapp` gira solo sullo stack locale (ha bisogno dei due server finti e dei segreti sintetici); altrove si salta.

---

## Telegram come banco di prova del canale (2026-12-02)

**Ramo:** `feat/whatsapp-channel` (locale, non pushato). **Nessun push su `main`, nessun deploy, nessuna scrittura in produzione, nessuna migration nuova, `.env.local` mai letto.**

Telegram serve solo a provare dal telefono: al lancio il canale dei clienti è WhatsApp. Il pilota Telegram esistente (ADR 013: route, segreto del webhook, client del bot) ora riceve anche foto, documenti e pressioni dei pulsanti, e li consegna allo **stesso motore** di WhatsApp: stesso interprete, stesso servizio MiMo, stesso registro delle azioni, stesse proposte e conferme, stessi divieti. `modules/whatsapp/telegram.ts` traduce soltanto il protocollo.

### Cosa è simulato e cosa è reale

| Parte | Stato |
|---|---|
| Interprete, registro, proposte, conferma col pulsante, servizi di dominio, RLS, trigger della 088 | **Reali**, su Supabase locale |
| Sito dove si vede l'effetto | **Reale** (build di produzione dell'app, in locale) |
| API di Telegram | **Simulata** in tutti i collaudi automatici e nella prova generale del banco. **Telegram vero non è mai stato chiamato**: serve il token di un bot di collaudo, che non è nel repo |
| OpenCode / MiMo | **Simulato** nei collaudi. Quello vero non è mai stato chiamato (come per WhatsApp): indirizzo e formato audio restano ipotesi |
| Invio degli ordini ai fornitori | **Simulato**: nel banco un ricevitore finto su questa macchina registra ogni invio; nessuna email parte |
| Database | **Isolato**: stack Supabase locale dedicato (`bakeryos-telegram`), distinto dalla produzione e dallo stack della suite e2e |

### Chi può usarlo e dove resta spento

- **Una chat privata, una pasticceria di prova**, dichiarate nell'ambiente (`TELEGRAM_TEST_CHAT_ID`, `TELEGRAM_TEST_ORG_ID`). Le altre chat ricevono un solo avviso; i gruppi niente.
- Il collegamento chat ↔ titolare lo crea la preparazione dell'ambiente (riga di `whatsapp_links` con identità `telegram:<chat>`), **mai un messaggio**: da Telegram «COLLEGA …» non collega nulla.
- **Spento in produzione per costruzione** (`readTelegramBenchConfig`): si accende solo con `TELEGRAM_TEST_ENGINE=1` **e** Supabase su `127.0.0.1`/`localhost` **e** nessuna variabile `RAILWAY_*`. Con il database di produzione la configurazione è sempre assente e la route si comporta come prima (pilota M1T o 503).
- I divieti restano: il JWT porta ancora `bakeryos_channel = 'whatsapp'`, quindi impostazioni e nuovi fornitori sono rifiutati dall'interprete, dal registro e dai trigger del database. I testi dicono «Da WhatsApp…» anche su Telegram: si prova ciò che leggerà il cliente.

### Le tre prove richieste

| Prova | Motore (integrazione `09-telegram`) | Route + sito (spec `86-telegram`) | Banco completo (prova generale) |
|---|---|---|---|
| «Del burro ne aspettavo dieci chili, ne sono arrivati otto» → riepilogo «Arrivati adesso: 8 kg», «Restano attesi: 2 kg»; «ok» scritto non conferma; tap → **8 kg** a magazzino, ordine 8/10 | verde | verde: nel sito `Burro 8 kg · Atteso 2 kg`, ordine «Mancano 2 kg» | verde: sito `Burro 8 kg · Atteso 2 kg` |
| Secondo tap sullo stesso pulsante → «Già fatto, non lo ripeto», nessun secondo carico; stessa consegna ripetuta → nessuna risposta | verde | verde: ancora 8 kg | verde: ancora 8 kg |
| Testo con refusi: «sono arivati gli altri 2 kili di buro» → 2 kg, e dice cosa ha letto | verde | verde: 10 kg, ordine ricevuto | verde: 10 kg |
| DDT fotografato con quantità illeggibile → chiede solo quella quantità, poi «Archivia DDT»; archiviato, **zero movimenti** | verde | verde: documento sotto «Archiviati», magazzino invariato | non eseguita: nel banco la lettura delle foto richiede OpenCode vero |

Altre prove nella suite `09-telegram`: vocale (una sola chiamata MiMo, stesso riepilogo del testo), quantità non udibile chiesta, DDT di fornitore sconosciuto, i due divieti, chat estranea, gruppo, pasticceria diversa da quella dichiarata, **parità WhatsApp ↔ Telegram** sulle stesse frasi, invio simulato al fornitore (una sola chiamata anche con doppio tap).

**Prova generale del banco** (`scripts/telegram/bench.sh` con un Telegram finto su questa macchina al posto di quello vero): abbinamento della chat con codice a 6 cifre (un codice sbagliato da un'altra chat è ignorato), avvio dello stack isolato, pasticceria di prova, sito su `:3100`, ponte `getUpdates`; poi le prove sopra, lette sul sito con un browser vero; invio di un ordine a Molino Verdi finito nel registro degli invii simulati (indirizzo `@example.test`) e non ripetuto dal secondo tap; spegnimento con cancellazione dei dati e del file generato.

### Difetti trovati e corretti (valgono per entrambi i canali)

1. **Nome del prodotto sporcato dall'unità** quando la quantità è illeggibile: da `[illeggibile] l` usciva «Latte intero l». Corretto in `reading.ts`, con prova.
2. **«Le altre 1 righe le tengo come sono»** nella domanda sulla riga illeggibile: ora «L'altra riga la tengo com'è».
3. **«Ordine a Bianchi Latticini del oggi»** (e «inviato il oggi»): ora «di oggi, mercoledì 2 dicembre». Corretto una volta in `language.ts` (`ofDate`, `onDate`) per ricevimenti, ordini e documenti.
4. **«Invia la bozza a Molino Verdi» non era capita** (il bot suggeriva solo «invia l'ordine a…»): ora vale come invio dell'ordine; anche «annulla la bozza di…». Una domanda sulla bozza non diventa un invio.
5. `scripts/telegram/bench.sh`: l'indirizzo del Telegram finto non arrivava al ponte (trovato dalla prova generale).

### Come si usa dal telefono

```bash
# .env.telegram nella radice del repo (ignorato da git):
#   TELEGRAM_BOT_TOKEN=<token di un bot DEDICATO al collaudo>
#   OPENCODE_BASE_URL=…  OPENCODE_API_KEY=…   (facoltativi: vocali e foto)
bash scripts/telegram/bench.sh pair          # una volta: abbina la tua chat
bash scripts/telegram/bench.sh up            # ambiente di prova da zero + sito su http://localhost:3100
bash scripts/telegram/bench.sh credentials   # accesso al sito di prova
bash scripts/telegram/bench.sh outbox        # invii ai fornitori simulati
bash scripts/telegram/bench.sh down
```

Nel banco il burro parte da zero: dopo la prima prova il sito mostra esattamente il carico (8 kg).

### Limiti dichiarati

- **Telegram vero mai chiamato**: manca il token. Tutto ciò che sta fra `api.telegram.org` e il ponte è provato solo contro un server finto che ne imita i metodi usati.
- **Vocali e foto dal telefono** dipendono da OpenCode vero, mai chiamato: senza chiavi il testo e i pulsanti funzionano e il bot dice che la lettura non è attiva; con le chiavi, la prima chiamata reale può rivelare differenze di formato.
- Il banco rifiuta di partire se il bot ha già un webhook attivo altrove (non lo rimuove): serve un bot dedicato.
- Quando un ordine viene «inviato» dal banco il bot risponde «email inviata»: è il testo reale del canale; l'invio è finito nel ricevitore finto.
- Il banco gira sulla macchina dello sviluppatore: il telefono parla con Telegram, il ponte locale legge da Telegram. Il sito di prova si apre da questa macchina (`localhost:3100`), non dal telefono.

### Controlli del repository (codice finale, Node 22)

| Controllo | Esito |
|---|---|
| `npm run typecheck` | pulito |
| `npm run lint` | 0 errori, 41 avvisi (numero invariato) |
| `npm run test` | 938 prove in 95 file, tutte verdi (Telegram: 15; lingua e interprete: 2 nuove; lettura: 1 nuova) |
| `npm run build` | compilato; route `/api/webhooks/telegram` e `/api/webhooks/whatsapp` presenti |
| `bash scripts/e2e/local.sh whatsapp` | 130 prove d'integrazione in 9 file, tutte verdi (le 112 di WhatsApp + 18 di `09-telegram`) |
| `bash scripts/e2e/local.sh all` | 132 passate, 2 saltate (`A8`, `E35`, come prima). Dentro: `85-whatsapp` (8) e `86-telegram` (6) |
| `bash scripts/telegram/bench.sh pair/up/outbox/status/down` | eseguiti nella prova generale con Telegram finto; stack e dati eliminati alla fine |
| `bash scripts/e2e/local.sh down` | stack e app locali fermati |

Nel primo dei due giri completi è fallita una prova estranea al canale, `H4l` (bozze del piano: una navigazione dopo «Crea piano» non è partita entro 30 secondi) e le 14 successive dello stesso file non sono state eseguite. Rieseguita l'intera suite da zero sullo stesso codice: tutta verde. È il comportamento intermittente descritto in ADR 010 (navigazione persa su build di produzione), non una regressione di questo lavoro; resta da tenere d'occhio.

Nessuna migration aggiunta: la catena SQL e le sue suite non sono cambiate rispetto al giro precedente e non sono state rieseguite.

### Collaudo reale dal telefono (2026-12-02, pomeriggio)

Dopo la consegna il titolare ha fornito il token del bot di collaudo e le chiavi OpenCode. Da qui **Telegram vero e OpenCode vero sono stati usati**, sempre e solo dal banco locale (`scripts/telegram/bench.sh`): database isolato, pasticceria di prova, invii ai fornitori simulati. Ogni esito è stato letto sul sito di prova e nel database locale.

| Prova dal telefono | Esito |
|---|---|
| Testo «Del burro ne aspettavo 10kg so o arrivati 8» (con refuso) → riepilogo 8/2 → tap | **Riuscita**: sito `Burro 8 kg · Atteso 2 kg`, ordine parziale |
| Testo «Sono arrivati gli altri due kg di burro» → tap | **Riuscita**: 10 kg, riga dell'ordine completa; ogni conferma applicata una volta |
| Foto del DDT con la quantità del latte coperta (lettura vera, `mimo-v2.6-flash`) | Primo tentativo **fallito**: il lettore contava «0 righe». Dopo la correzione **riuscita**: chiede solo la quantità del latte, «4l» → «Archivia DDT» → documento sotto «Archiviati» con 2 righe e file allegato, magazzino invariato |
| Secondo tap su «Archivia DDT» | **Riuscita**: «Già fatto», un solo documento |
| Vocale «registra tre chili di burro» (lettura vera) | **Riuscita** al primo tentativo: trascritto in 5 s; il formato audio ipotizzato (`input_audio`, `ogg`) è giusto. Frase ambigua → il bot chiede «conteggio o merce arrivata?» |
| «Arrivati 3 kg» → conferma → **secondo tap** sullo stesso pulsante | **Riuscita**: un solo movimento `+3 kg` (0 → 3), secondo tap «Già fatto», sito `Burro 3 kg · Atteso 7 kg` |

Difetti che solo la lettura vera e l'uso reale hanno fatto emergere, corretti nel motore condiviso (commit `7dd0b8a`, `17c2ff9`):

1. **Il DDT vero risultava con 0 righe.** Il servizio scrive le tabelle con `|` e ha usato un segnaposto diverso da quello chiesto (`[celeratura]`): forme mai viste dai collaudi con lettura simulata. Ora `reading.ts` le riporta alla forma nota; la trascrizione vera è diventata un caso di prova.
2. **«Archivia» scritto come messaggio a parte non era capito**, né dopo «Cosa ne faccio?» né mentre la foto era ancora in lettura. Ora una risposta scritta che nomina una sola opzione la sceglie (la scrittura resta da confermare col pulsante), e un testo arrivato durante la lettura vale come didascalia di quella foto.
3. **Per un appunto a mano il bot suggeriva «archivia» e poi non lo capiva.** Ora non lo suggerisce, e la risposta successiva vale per quel foglio senza rimandare la foto.
4. **«Foto tagliata» senza dire dove.** Fotografando dallo schermo, la lettura ha segnalato come tagliato il testo sullo sfondo. Il rifiuto resta, ma ora riporta il punto segnalato.

Controlli dopo queste correzioni: typecheck pulito · lint 0 errori · 941 prove di unità · 133 d'integrazione (9 file) · spec `85-whatsapp` e `86-telegram` verdi (17 con il setup). L'intera suite Playwright non è stata rieseguita dopo queste ultime correzioni.

Quattro punti osservati nel collaudo e **corretti dopo** su richiesta del titolare (commit `be7d5d2`, sempre nel motore condiviso):

1. **Più prodotti arrivati, proposto solo il primo.** Ora nasce un arrivo per ogni prodotto riconosciuto, ognuno con la quantità scritta accanto. Un prodotto senza quantità viene nominato e richiesto; uno assente dal gestionale viene dichiarato («Non trovo «3 kg di nocciole» tra i prodotti del gestionale: non l'ho incluso»). Vale anche per ordini e piani: «Piano di domani: Brioche 40, Bignè 30» propone le brioche e dice che i bignè non ci sono.
2. **«Cioccolato al latte» accostato a «Latte intero».** Un nome a catalogo che nel messaggio è solo una caratteristica («… AL latte») non viene più usato al posto del prodotto detto, e la sua quantità non passa a un altro prodotto.
3. **«4» senza unità rifiutato anche con l'unità leggibile.** L'unità letta sul documento resta; la domanda chiede solo il numero. «2 cartoni» continua a non essere convertito, e un numero dentro un'altra frase non vale come risposta.
4. **«Fonte tagliata» bloccava sempre.** Decisione presa qui: decide il titolare. Il bot mostra il punto segnalato e ciò che ha letto, con due pulsanti: «Usa ciò che leggo» (stessa lettura, nessuna nuova chiamata, avviso nel riepilogo, conferma col pulsante come per ogni scrittura) e «Rimando la foto». Una foto nuova chiude la domanda sulla precedente.

Controlli dopo queste quattro correzioni: typecheck pulito · lint 0 errori (41 avvisi) · 950 prove di unità · 138 d'integrazione (9 file) · `npm run build` riuscita · **suite Playwright completa su stack pulito: 132 superate, 2 saltate (A8, E35, come prima), 0 fallite**.

**Rilascio su `main` (2026-12-02, sera), su richiesta esplicita del titolare.** Il ramo `feat/whatsapp-channel` è stato portato su `main` in fast-forward: l'autodeploy di Railway pubblica il codice del canale **spento**. In produzione non è stata applicata la migration 088 e non sono state impostate le variabili `WHATSAPP_*` né `SUPABASE_JWT_SECRET`: il webhook WhatsApp risponde 503, Impostazioni mostra «nessun collegamento», e il banco Telegram resta spento perché `readTelegramBenchConfig` esige un Supabase locale e l'assenza delle variabili `RAILWAY_*`. Accendere il canale resta un incarico a parte (`PRODUCTION_ROLLOUT.md` §26).

Limiti che restano, dichiarati:

- Il riconoscimento di un prodotto estraneo è a regole: copre «quantità + unità + nome», «nome + quantità» in un elenco e «… al/alla + nome a catalogo». Un composto con «di» fra due nomi entrambi a catalogo («farina di mandorle» con «Farina» e «Mandorle») resta letto come due prodotti: il riepilogo lo mostra, ma non viene segnalato.
- Le quattro correzioni sono provate con lettura simulata; dal telefono, con la lettura vera, vanno riprovate dopo il riavvio del banco.
- Sul sito il documento archiviato porta la nota «Acquisito da WhatsApp» anche se arriva da Telegram: è coerente con l'identità unica del canale, ma va saputo.

## Persone e accessi: inviti, collegamenti individuali, isolamento (2026-12-04)

Base `d01b533` (ramo `feat/reduction-system`). Decisioni, matrice dei permessi e limiti:
[ADR 016](docs/adr/016-team-access-individual-links.md). Guida per titolare e dipendente e prova manuale:
[`docs/guide/persone-e-accessi.md`](docs/guide/persone-e-accessi.md). Durante l'incarico: nessun push, nessun
deploy, nessuna lettura o scrittura sul database di produzione, nessun messaggio o invito reale. In seguito,
su GO dell'owner, la `095` è stata applicata in produzione e il ramo portato su `main`
(`PRODUCTION_ROLLOUT.md` §33).

### I cinque punti della verifica precedente, ricontrollati sul codice

| Rilievo (su `4912c41`) | Esito | Cosa è cambiato |
|---|---|---|
| Telegram ammette una sola chat e una sola pasticceria | confermato | banco senza chat né organizzazione nell'ambiente: ogni mittente è risolto dal proprio collegamento sul canale `telegram`; nessuna whitelist |
| Il motore opera già con l'identità del membro | confermato, **non riscritto** | `runAsMember`, registro e `settle.ts` invariati |
| Un solo collegamento attivo/in attesa per utente, senza canale | confermato | `whatsapp_links.channel` esplicito; unicità per (utente, canale) e per identità del canale |
| Impostazioni: collegamento personale sì, gestione collaboratori no | confermato | sezione «Persone e accessi» (solo titolare), pagina `/invite/<token>`, RPC `team_*` |
| La riconsegna di un evento completato reinvia la risposta prima di ricontrollare l'appartenenza | **riprodotto** | `recipientGate` prima di ogni consegna (duplicati e fine turno); alla rimozione il database cancella le risposte non consegnate |

### Difetto «risposta dopo la revoca»: prova rossa e verde

Stesso collaudo, prima e dopo la correzione (`18-persone-accessi`, «risposta salvata ma non consegnata, membro
rimosso, evento riconsegnato»):

- **prima** (codice di `d01b533`): rosso, `expected 'Farina 00: 50 kg in magazzino.' not to match /50\s?kg/`
  — il dato aziendale partiva verso chi era stato rimosso;
- **dopo**: verde. Il caso è coperto a due livelli, provati separatamente: il database (la rimozione cancella la
  risposta non consegnata) e il solo motore (collegamento e risposta ripristinati ad arte, appartenenza
  assente: la risposta è trattenuta e sostituita dall'avviso).

### Collaudi eseguiti (4 dicembre 2026, Node 22, tutto su database locali)

| Gate | Comando | Esito |
|---|---|---|
| Tipi | `npx tsc --noEmit -p .` | 0 errori |
| Unità | `npx vitest run` | 116 file, 1249 test verdi |
| Lint | `npm run lint` | 0 errori, 40 avvisi (nessuno nei file nuovi) |
| Build | `npm run build` | completata |
| SQL | `bash scripts/db/local.sh all` | 46 suite verdi; `team_access_concurrency.sh` T1–T4 OK |
| Integrazione canale | `bash scripts/e2e/local.sh whatsapp` | 18 file, 411 test verdi (`18-persone-accessi`: 35) |
| E2E | `bash scripts/e2e/local.sh all 85-whatsapp 86-telegram 87-home-mattina 88-persone-accessi` | 33 verdi (3 setup, 85: 8, 86: 9, 87: 6, 88: 7) |
| Seed del banco | `scripts/telegram/seed.bench.ts` sullo stack e2e locale | 2 pasticcerie, 6 persone, credenziali in un file a permessi 600 |

I 18 casi dell'incarico sono nel file `18-persone-accessi.itest.ts`, un gruppo `describe` per caso (o coppia di
casi), con motore, servizi e database veri e trasporti finti. La concorrenza a livello di database (codice
consumato due volte, identità contesa, invito accettato due volte, due titolari che si declassano) è in
`team_access_concurrency.sh`. Il percorso nel browser (invito → accettazione → collegamento → uso →
declassamento → chiusura del collegamento → rimozione) è nella spec `88`.

### Asserzioni esistenti modificate, e perché

Nessuna asserzione è stata tolta per ottenere un verde. Sono cambiate solo quelle che descrivevano il modello
che l'incarico chiedeva di superare:

- `__tests__/telegram.test.ts`, `__tests__/access.test.ts`, gruppo Telegram di `09-telegram.itest.ts`, T2 di
  `86-telegram.spec.ts`: asserivano «una sola chat ammessa, dichiarata nell'ambiente» e il relativo avviso. Ora
  asseriscono «solo chat private collegate; le altre ricevono le istruzioni, mai un dato; i gruppi niente».
- `supabase/tests/whatsapp_channel.test.sql` (088-3b) e `06-divieti.itest.ts`: la scrittura diretta su
  `org_members` dal canale era respinta da `P0261`; ora è respinta prima, dal grant (`42501`). L'invariante
  (scrittura rifiutata, ruolo invariato) è asserita come prima.
- `11-ruoli-conferma-recupero.itest.ts`: **non modificato**. Una variante del recupero che lo avrebbe fatto
  cambiare è stata ritirata (vedi limiti nell'ADR).

### Che cosa è dimostrato, che cosa no

- **Dimostrato dai collaudi**: invito (scaduto, annullato, riusato, persona sbagliata), collegamento (codice
  errato, riusato, conteso, identità contesa), uso per persona e per pasticceria anche in contemporanea,
  attribuzione delle scritture, rifiuto del viewer anche su servizi e RPC, pulsanti e oggetti altrui rifiutati,
  revoca e rimozione su ogni percorso di consegna, ricollegamento, convivenza Telegram/WhatsApp, ultimo
  titolare, Telegram operativo spento fuori dal locale.
- **Verifica solo statica**: le righe della matrice dei permessi che riguardano profilo fiscale, link del
  portale, regime POS, eliminazioni e ripetizione dell'invio (lette in migration e codice, non ricollaudate
  qui); le query di pre-check e post-check del rollout (scritte, mai eseguite su produzione).
- **Non eseguito su servizi reali**: WhatsApp (Meta) e Telegram veri; `bench.sh up` per intero con il bot
  reale (provati la sintassi degli script e il seed a due pasticcerie); consegna di un invito a una persona
  vera; applicazione della 095 in produzione.
