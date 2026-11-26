# ADR 005 — «Ultimo controllo notturno» visibile in Attività

**Data:** 2026-11-26 · **Stato:** **approvato** dall'utente il 2026-11-26, **implementato** (migration 065) · **Area:** activity / reconciliation
**Origine:** remediation UX U1.7, finding UX-21 di `UX_AUDIT_REPORT.md`

## Contesto

- U1.7 aggiunge la pagina **Attività** (`/activity`), che legge il feed `notifications` (032) con RLS per
  organizzazione: conferme e segnalazioni dal portale, documenti, scadenze lotti, anomalie notturne.
- La riconciliazione notturna (055) registra **ogni** esecuzione in `reconciliation_runs`, anche quelle a
  zero anomalie, ma notifica solo in caso di anomalie. Il manuale dice «silenzio notturno = controlli
  passati». In UI però il silenzio non si distingue da «il controllo non è girato».
- `reconciliation_runs` ha la RLS attiva **senza policy**: è telemetria di piattaforma e contiene i conteggi di
  tutte le organizzazioni (`findings` jsonb per org). Darle una policy di lettura esporrebbe dati di altri tenant.

## Proposta

Nuova migration (**065+**) con RPC `last_reconciliation_check()`, SECURITY DEFINER, `stable`, grant ad `authenticated`.
Ritorna **solo**:

- `ran_at` dell'ultima esecuzione;
- `org_anomalies`: somma dei conteggi della **sola** organizzazione corrente estratti da `findings`;
  0 se l'org non compare.

Niente accesso al jsonb completo, niente dati di altre org. La pagina Attività mostra:
«Ultimo controllo notturno: stanotte alle 03:30 · nessuna anomalia» oppure «… · N anomalie (vedi avviso)».
Se `ran_at` è più vecchio di 36 ore: «Controllo notturno non eseguito da …».

## Alternative scartate

- Policy di lettura su `reconciliation_runs`: espone i conteggi delle altre organizzazioni.
- Una notifica «tutto ok» ogni notte: è rumore nel feed, e il manuale la esclude volutamente.
