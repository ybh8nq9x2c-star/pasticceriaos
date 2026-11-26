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
- **Numerazione SQL:** 065 e successive.
- **Main:** `origin/main` è già a `cac3812` (push richiesto esplicitamente dall'utente il 2026-11-26).
  Per i lavori UX vale di nuovo la regola del prompt: niente push su `main` senza revisione.

### 0.6 Decisioni riservate all'utente (non prese)
1. Firm-off sui wireframe §3 prima di U7–U10 (S3).
2. U4: rimedio per la vendita manuale non collegata. Se serve una RPC nuova, si propone prima un ADR.
3. U8: accessi primari «Oggi, Laboratorio, Banco, Magazzino» da validare con una prova di orientamento.
4. Verifica visiva su dispositivi reali e test con utenti.
5. Modalità di esecuzione: il prompt chiede **un workstream per sessione**.
