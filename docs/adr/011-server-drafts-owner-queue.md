# ADR 011 — Bozze sul server con proprietario e visibilità della coda «Da riprendere»

**Data:** 2026-11-28 · **Stato:** **proposto** (non implementato: decisione riservata all'utente) · **Area:** dominio
trasversale (vendite, produzione, marketplace, import ricette, ricevimenti), identità, SQL
**Origine:** V7 redesign S3 — benchmark §S3 «Coda "Da riprendere" con proprietario»; tavole approvate «Oggi
telefono» e «Oggi desktop» (`docs/ux/s3-wireframes/Main.dc.html`, `Oggi-desktop.dc.html`).

## Contesto

Le tavole approvate mostrano una coda «Da riprendere» con tre informazioni che **oggi il sistema non ha**:

| Tavola | Cosa disegna | Cosa esiste nel codice |
|---|---|---|
| Oggi telefono | «Aperto da **Anna** alle 07:12» | `purchase_receipts.created_by` (uuid): si sa *se* l'ha aperto chi guarda, non *chi* è. Nessun nome dei membri dell'organizzazione è memorizzato (né profili, né `display_name`): V5 lo dice già («da te» / «da un altro utente dell'organizzazione») |
| Oggi telefono | «Riga aperta: **Farina 00** · 3 di 8 righe controllate» | le righe di ricevimento non registrano chi/quando le ha toccate (`purchase_receipt_lines` non ha `updated_at` né `edited_by`) |
| Oggi desktop | «Piano di domani · bozza · Marco · 06:50 · **su un altro dispositivo** (telefono di Marco)» | vendita, piano, carrello e revisione import sono **bozze su questo dispositivo** (`lib/device-draft.ts`, V5): un collega o un altro telefono non le vede, per costruzione |

Mostrare «Anna», «Marco» o «su un altro dispositivo» oggi significherebbe **inventare una fonte** (principio di
onestà dei dati del progetto). V7 quindi implementa la coda con quello che esiste e si ferma su questo punto.

## Cosa fa V7 (già implementato, senza questo ADR)

- **Ricevimenti** (bozze sul server): proprietario «da te» / «da un altro utente dell'organizzazione»
  (`created_by` contro la sessione), orario di apertura e di ultimo salvataggio, le mie prima.
  La visibilità resta quella di oggi: RLS per organizzazione, **tutta l'organizzazione vede tutti i
  ricevimenti aperti** (nessun cambio di permessi).
- **Riga aperta**: ricordata **su questo dispositivo** (`localStorage`, chiave per org + ricevimento) quando
  l'operatore entra in un campo della riga; «Riprendi dalla riga» porta a `#receipt-line-<id>`. Detto come tale
  («su questo dispositivo»).
- **Bozze del dispositivo** (vendita, piano, carrello, import, chiusura banco): elencate nella stessa coda,
  con «Salvata su questo dispositivo». Le bozze di un altro dispositivo non compaiono.

## Decisioni richieste

### D1 — Nomi dei membri

- **A. Nessun nome** (stato attuale): «da te» / «da un altro utente». Zero dati personali in più.
- **B. Nome visualizzato per membro** (`org_members.display_name text`, scritto dal titolare o dalla persona
  stessa), esposto alle sole persone della stessa organizzazione tramite una vista/RPC `org_member_labels()`
  con RLS per org. Dati personali minimi (un'etichetta, non l'email), da dichiarare nell'informativa.
- **C. Email** come etichetta: sconsigliata (espone indirizzi a tutta l'organizzazione).

### D2 — Bozze sul server per vendita / piano / carrello / import

- **A. Restano sul dispositivo** (V5). Coda onesta ma parziale; un cambio di telefono perde la bozza.
- **B. Tabella `work_drafts`** (`organization_id`, `owner_id`, `kind`, `scope`, `payload jsonb` validato dallo
  schema Zod del form, `open_row text`, `request_key uuid`, `updated_at`, `device_label text` facoltativo),
  scritta da RPC `save_work_draft` / `discard_work_draft` SECURITY DEFINER, append-only **no** (è una bozza, non
  un fatto): sovrascrivibile dal solo proprietario. Il registro dei fatti (vendite, piani) resta separato e
  invariato: la bozza non muove mai magazzino né banco. Scadenza (es. 7 giorni come oggi) con pulizia notturna.
- **C. Ibrido**: sul server solo i tipi lunghi (piano, import), sul dispositivo quelli brevi (vendita, carrello).

### D3 — Chi vede la coda di chi

- **A. Solo le mie** bozze nella coda di Oggi; quelle degli altri in una lista «Bozze dei colleghi» separata.
- **B. Tutte quelle dell'organizzazione**, le mie prima (come V7 fa già per i ricevimenti).
- **C. Per ruolo**: il titolare vede tutte, laboratorio e banco solo le proprie e i ricevimenti.
  Nota: V7 non introduce visibilità per ruolo (nota vincolante 1: il contesto è una preferenza di vista).
  Una regola per ruolo andrebbe scritta in RLS, non in UI.

### D4 — Riga aperta sul server

- **A. Sul dispositivo** (V7).
- **B. `purchase_receipts.last_line_id` + `last_line_at`** aggiornati da `touchReceipt` (stessa scrittura di
  oggi): la riga aperta segue la bozza su un altro telefono. Richiede una migration additiva.

## Raccomandazione (non applicata)

D1 = B solo se serve davvero il nome (altrimenti A); D2 = C; D3 = B (coerente con i ricevimenti di oggi e
senza nuove regole di permesso); D4 = B insieme a D2. Ogni scelta B/C richiede una migration nuova con test
SQL in `supabase/tests/SUITE` e l'aggiornamento di `PRODUCTION_ROLLOUT.md`.

## Conseguenze se resta tutto «A»

La coda dice il vero ma resta parziale: un collega non vede la vendita in bozza sul mio telefono, e la riga
aperta si ritrova solo sullo stesso dispositivo. Il report V7 lo dichiara come deviazione dalla tavola.
