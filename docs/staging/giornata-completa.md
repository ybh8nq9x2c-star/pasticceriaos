# Staging — «giornata completa» con due tenant (Chiusura P0, verifica di chiusura 4)

Questo è il collaudo che sblocca il push, insieme allo spot-check Codex sui P0. **Lo esegue l'utente**, con me in
osservazione. Qui sono preparati ambiente, dati e script. **Mai contro produzione**: gli script rifiutano un host che
non sia locale o di staging dichiarato.

## 0. Prerequisiti (azioni umane)

- Un **progetto Supabase di staging** separato, con Postgres ≥ 15: la FK composita della 073 lo richiede.
- Un **servizio Railway di staging**, che deploya dal branch `security/audit-2026-11`.
- **Egress di staging verso la produzione bloccato** fin dalla creazione: subito dopo la catena,
  `update public.scheduled_job_targets set url = null` (071), oppure l'URL della funzione **di staging**.
- **Recapito email di test** per l'invio ordini: `ORDER_DISPATCH_WEBHOOK_URL` punta a una casella di test (inbox
  sandbox del provider), mai a fornitori reali.
- **Segreti di staging nuovi**, non quelli di produzione: `SUPPLIER_TOKEN_SECRET`, `POS_WEBHOOK_MASTER_SECRET`,
  `CRON_SECRET` di almeno 32 caratteri, uguale al Vault `expiry_alerts_cron_secret`.

## 1. Schema

1. Catena da zero: `DATABASE_URL=<staging> bash scripts/db/chain.sh apply`, cioè 001 → 079.
2. In alternativa, come prova di upgrade su una copia di staging dello schema live: applicare la catena di `main` e
   poi `PRODUCTION_ROLLOUT.md` §10–§20 nell'ordine. La stessa prova, sui dati sintetici, è automatizzata in
   `bash scripts/db/upgrade-check.sh`.
3. Edge Function: `SUPABASE_PROJECT_REF=<staging> bash scripts/deploy/expiry-alerts.sh`. Rifiuta se manca
   `CRON_SECRET`.
4. Nel log del build Railway devono comparire `✓ ADR 010: correzione del ping React applicata a 10 file` e
   `… presente in 10 file`.

## 2. Dati: due tenant, tre ruoli

Con il seed sintetico (`scripts/e2e/seed.ts`, solo `@example.test`, adattando `.env` allo staging) o a mano:

- **Pasticceria A:** owner, baker (operatore) e viewer.
- **Pasticceria B:** owner.
- **Fornitore:** uno collegato ad A, con catalogo, e uno solo email con il link al portale.

## 3. Scenari, da spuntare durante il collaudo

| # | Scenario | Atteso |
|---|---|---|
| G1 | Owner e baker di A aprono **lo stesso ricevimento** da due telefoni, modificano righe diverse, poi uno conferma | Una sola conferma contabilizza; l'altro vede lo stato aggiornato; nessun doppio carico (W4/061/068) |
| G2 | Il viewer di A prova a ricevere, produrre, chiudere il banco, scartare una bozza | Nessun gesto disponibile in UI; chiamando le RPC → `P0050` (074) |
| G3 | **Banco:** due dispositivi chiudono lo stesso prodotto quasi insieme | Uno scarica; l'altro: «Il banco di questo prodotto è cambiato dal conteggio» (077) |
| G4 | **Fattura:** due schede applicano lo stesso prezzo da fattura | Un solo evento nel registro prezzi (076) |
| G5 | **B1/B2 su build di produzione con rete lenta:** `STAGING_URL=… STAGING_EMAIL=… STAGING_PASSWORD=… node scripts/staging/b1b2-throttled.mjs 20 slow`, poi `… 20 fast3g` | `b1.stall = 0`, `b2.stall = 0` (ADR 010) |
| G6 | **Portale da email a conferma:** invio ordine al fornitore solo email, apertura del link dall'email di test, conferma, poi doppio tap | Deep link all'ordine; una conferma, uno storico, una notifica; il secondo tap → «Ordine già confermato» (078) |
| G7 | Bozza del piano: rete staccata (modalità aereo) durante il salvataggio, poi riattivata | Nota «Bozza non salvata: connessione…», la pagina resta; la copia del dispositivo resta finché il server non conferma (P3) |
| G7b | Bozza del piano, errore di **lettura** (distinto da G7): A-owner salva una bozza con una nota riconoscibile; con l'owner del progetto di staging `revoke execute on function public.get_my_work_draft(text, text) from authenticated`; A-owner apre «Nuovo piano», scrive qualcosa; poi `grant execute … to authenticated` e ricarica | Con la lettura giù: nessun banner di ripresa, messaggio «La bozza salvata sul server non si è potuta leggere…», nessun «Bozza salvata». Dopo il grant: si propone la bozza **originale**, con la nota di prima (nessuna sovrascrittura) (P3) |
| G7c | Due autosalvataggi in volo: DevTools «Slow 3G», due modifiche alle note del piano a 1 s di distanza, attendere l'esito e ricaricare; poi «Scarta» → «Sì, scarta» e ricaricare | Si propone la **seconda** modifica, non la prima arrivata in ritardo. Lo scarto mostra «Scarto in corso…» e il banner sparisce solo a conferma; dopo il ricaricamento nessuna bozza (P3 round 2, 081) |
| G8 | Stesso telefono, logout di A-owner e login di A-baker | Le bozze del dispositivo dell'owner non si propongono al baker; le vecchie v1 si propongono «di origine non verificabile» (P3) |
| G9 | B non vede nulla di A: coda, bozze, fornitori, ordini, portale | Isolamento (RLS, 075) |
| G10 | Job scadenze: chiamata senza `x-cron-secret`, poi dal job, poi una seconda volta nello stesso giorno | 401 · 200 con `notified` · `notified: 0` (P7) |
| G11 | Fonte giù: sospendere per un minuto l'accesso a una tabella (es. revoca temporanea sul ruolo di staging) e aprire Oggi e Magazzino | «Fonte non disponibile: … · tentativo delle HH:MM» con Riprova, nessun vuoto che sembri vero (P8) |
| G12 | Tablet 768 px: Oggi, Ricevi, Magazzino, chiusura banco | Nessuno scroll orizzontale; cambio di layout verificato a vista (aperto dal firm-off) |

## 4. Esito

Annotare per ogni scenario data, ora, chi ha eseguito ed esito, con eventuali screenshot. Il **GO esplicito del
responsabile del rilascio** segue questo collaudo e lo spot-check Codex (handover in `UX_REMEDIATION_REPORT.md`,
«Chiusura P0»).
