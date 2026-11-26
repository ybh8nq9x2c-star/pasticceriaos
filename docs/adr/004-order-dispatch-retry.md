# ADR 004 — «Riprova» sull'invio ordine fallito

**Data:** 2026-11-26 · **Stato:** **approvato** dall'utente il 2026-11-26, **implementato** (migration 065, opzione A) · **Area:** ordering
**Origine:** remediation UX U1.2 (`UX_REMEDIATION_REPORT.md`), finding UX-08 di `UX_AUDIT_REPORT.md`

## Contesto

- La 063 rende l'invio onesto: `begin_order_dispatch` porta l'ordine da `draft` a `sent` con un `dispatch_id`
  ed esito `pending`. L'app spedisce l'email con quell'id (`Idempotency-Key`) e `record_order_dispatch`
  chiude l'esito (`delivered` / `manual` / `failed`) **solo se l'esito è ancora `pending`**.
- U1.2 distingue in UI «Invio non riuscito» (`failed`) da «Da inviare a mano» (`manual`) e da
  «Invio da verificare» (`pending`). Il prompt chiede anche un **«Riprova» sul posto** nel dettaglio ordine.
- Oggi non si può fare senza una nuova RPC. Su un ordine `sent` `begin_order_dispatch` risponde
  `should_dispatch=false`, cioè «nessuna seconda email». `record_order_dispatch` ignora gli esiti diversi da `pending`.
  Il client non può aggiornare `dispatch_outcome` direttamente (058: guard di colonna).

## Proposta

RPC `retry_order_dispatch(p_order_id uuid)`, SECURITY DEFINER, ruolo owner/baker, in una nuova migration (**065+**):

1. `FOR UPDATE` sull'ordine. La riga deve appartenere a `current_organization_id()`, altrimenti P0044.
2. Consentita solo se `status = 'sent'` e `dispatch_outcome = 'failed'`. Su `pending`: nessuna azione,
   perché c'è un invio in corso o interrotto. Su `delivered`/`manual`: P0040. Il manuale resta «invialo tu».
3. Assegna un **nuovo** `dispatch_id`, mette `dispatch_outcome = 'pending'`, scrive la history
   (`sent → sent`, «Nuovo tentativo di invio») e ritorna `(dispatch_id, should_dispatch=true)`.
4. Il service riusa il percorso esistente: email con il nuovo id, poi `record_order_dispatch`.

UI: pulsante «Riprova invio» nell'avviso «Invio non riuscito», con esito accanto al comando.

## Rischio da decidere

`failed` può essere un **falso negativo**: timeout del servizio email dopo un recapito avvenuto. Un nuovo
`dispatch_id` cambia l'Idempotency-Key, quindi il fornitore potrebbe ricevere **due email**.

- **A (consigliata).** Nuovo id. Il testo del pulsante e dell'email dice «nuovo invio dello stesso ordine
  (n. …)». È il comportamento più prevedibile per chi ripete l'invio.
- **B.** Si riusa il `dispatch_id` precedente. Così deduplica il servizio email, ma solo se rispetta la
  chiave e solo entro la sua finestra di validità: non lo verifichiamo da qui.

## Non incluso

Retry automatici in background, invio su altri canali.
