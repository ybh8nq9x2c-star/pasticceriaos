# ADR 008 — Chiave di richiesta per piano di produzione e prenotazione cliente

**Data:** 2026-11-26 · **Stato:** **approvato dall'utente il 2026-11-27**; implementato in V5 (migration 067), perché non cambia la
semantica di dominio (vedi «Perché si implementa subito») · **Area:** production / customers / SQL
**Origine:** remediation UX V5, finding UX-15 di `UX_AUDIT_REPORT.md` («ritentare un piano può incontrare la
data già occupata», «operazioni ripetibili con la stessa ricevuta»)

## Contesto

- `save_production_plan` e `create_customer_order` (063) scrivono testata e righe in una transazione, ma
  **non hanno una chiave di idempotenza**.
- Se la risposta si perde dopo il commit (rete del laboratorio, telefono che va in standby, doppio tap),
  l'operatore ritenta:
  - **piano**: il secondo tentativo urta `UNIQUE(organization_id, plan_date)` (006) e riceve un errore di
    data già occupata, anche se il piano è stato salvato proprio dal primo tentativo;
  - **prenotazione**: il secondo tentativo crea **una seconda prenotazione** identica (nessun vincolo la
    ferma), quindi una seconda torta nel fabbisogno del piano.
- V5 introduce le bozze per dispositivo (`localStorage`) e il «Riprova» con la stessa ricevuta: servono una
  chiave stabile per bozza e una risposta che dica se il salvataggio era già avvenuto.

## Decisione

1. Colonna `request_key uuid` (nullable) su `production_plans` e `customer_orders`, con indice univoco
   parziale `(organization_id, request_key) where request_key is not null`.
2. Nuove firme (overload, stesso nome, un parametro in più `p_request_key uuid`) che restituiscono
   `jsonb {"id": uuid, "replayed": boolean}`:
   - `save_production_plan(p_plan_id, p_plan_date, p_notes, p_items, p_request_key)`:
     - chiave nulla ⇒ comportamento identico alla 063 (`replayed = false`);
     - chiave nuova ⇒ crea il piano come la 063 e registra la chiave;
     - chiave già vista nell'org ⇒ **nessun nuovo piano**: se il piano è ancora in bozza, i dati inviati
       vengono applicati come una modifica di quel piano (stesse regole 063, P0047 compreso: è quello che
       farebbe l'operatore aprendolo); se non è più in bozza, non viene toccato. In entrambi i casi
       `replayed = true` e l'app porta al piano esistente;
   - `create_customer_order(…, p_request_key)`: chiave già vista ⇒ restituisce la prenotazione esistente,
     **senza modificarla** (può essere già avanzata o consegnata), `replayed = true`.
3. Le chiamate concorrenti con la stessa chiave sono serializzate con `pg_advisory_xact_lock` sulla chiave;
   l'indice univoco resta la difesa finale.
4. Le firme 063 restano (compatibilità con un deploy in corso); l'app nuova usa solo le firme con chiave.
5. La chiave nasce sul client (una per bozza, `crypto.randomUUID()`), resta nella bozza del dispositivo e si
   azzera dopo un esito positivo.

## Perché si implementa subito

La semantica di dominio non cambia: un piano per giorno, una prenotazione per richiesta, stessi controlli di
org, ruolo e infornate postate. Cambia solo l'esito del **ritentativo della stessa richiesta**, che prima era
un errore (piano) o un duplicato (prenotazione). Nessun movimento di magazzino passa da queste RPC.

## Alternative scartate

- **Impronta del payload** (hash) per distinguere «stessa richiesta» da «richiesta diversa con la stessa
  chiave»: più complessa, e per il piano la modifica di una bozza è comunque il comportamento atteso.
- **Deduplica lato app** (cercare un piano nella stessa data o una prenotazione «uguale»): fragile, e due
  prenotazioni identiche possono essere legittime (due clienti con lo stesso nome).
- **Nessuna azione**: lascia UX-15 aperto proprio sul percorso di ripresa che V5 introduce.

## Conseguenze

- `lib/database.types.ts` (tenuto a mano) va aggiornato con le due colonne.
- Test SQL `supabase/tests/request_key_idempotency.test.sql`: replay del piano (nessun secondo piano, stesso
  id, righe aggiornate se in bozza), replay su piano completato (non toccato), replay della prenotazione
  (nessuna seconda prenotazione), chiave di un'altra org che non collide.
- Fuori perimetro: vendita manuale (già idempotente su org + sorgente + id scontrino, 050), ordine
  marketplace (chiave già presente, 051).
