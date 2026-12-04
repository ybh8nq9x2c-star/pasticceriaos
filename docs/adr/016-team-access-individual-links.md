# ADR 016 — Persone e accessi: inviti, collegamenti individuali per canale, isolamento

Stato: adottato il 4 dicembre 2026. Estende ADR 014 (canale WhatsApp) e ADR 015 §2 («ogni mittente
agisce con la propria identità e il proprio ruolo»). Migration: `095_team_access_channel_links.sql`.
Base del lavoro: `d01b533` (ramo `feat/reduction-system`). **La 095 non è applicata in produzione**:
rilascio e migrazione richiedono un incarico separato (vedi `PRODUCTION_ROLLOUT.md` §33).

## Contesto

Il motore del canale operava già con l'identità del membro (ADR 015), ma mancava tutto ciò che sta
attorno: il titolare non poteva invitare nessuno dal sito, i collegamenti avevano un vincolo «uno per
utente» senza canale, il banco Telegram ammetteva una sola chat e una sola pasticceria dichiarate
nell'ambiente, e la riconsegna di un evento già elaborato reinviava la risposta memorizzata senza
ricontrollare che il destinatario fosse ancora autorizzato.

## Decisioni

1. **Una pasticceria, più persone, ognuna con il proprio account.** Nessuna credenziale condivisa e
   nessun secondo sistema di credenziali: l'autenticazione è quella di BakeryOs (Supabase Auth).
   I dati operativi sono della pasticceria; le azioni sono della persona (`performed_by`,
   `created_by`, `audit_logs.user_id` portano il suo identificativo, non quello del titolare).
2. **Ruoli invariati**: `owner` (titolare), `baker` (collaboratore), `viewer` (sola lettura).
   Nessun permesso per reparto. La matrice è sotto.
3. **Invito = link monouso legato all'email.** Il titolare crea l'invito da Impostazioni →
   «Persone e accessi» scegliendo email e ruolo (`baker` o `viewer`; un secondo titolare non si
   invita: si promuove un membro già entrato). Il token è casuale (32 byte), nel database resta solo
   il suo SHA-256, vale 7 giorni e una sola volta. Lo accetta **soltanto** la persona che accede con
   un account la cui email verificata coincide con quella dell'invito. **BakeryOs non spedisce
   l'invito**: il link compare una volta al titolare, che lo consegna con un mezzo suo. Il titolare
   non conosce password, non inserisce codici, non collega numeri altrui.
4. **Un account, una pasticceria.** Il limite esisteva di fatto (`current_organization_id()` legge
   una sola appartenenza); ora è un vincolo esplicito (`P0329`): chi appartiene già a una pasticceria
   non ne accetta un'altra e riceve un messaggio chiaro. Il supporto multi-organizzazione non viene
   introdotto.
5. **`org_members` si scrive solo dalle RPC `team_*`.** Policy e grant di scrittura diretta sono
   rimossi. Le RPC valgono solo per il titolare, solo sulla propria pasticceria, mai dal canale
   (`P0261`). Ultimo titolare protetto: nessuno agisce su sé stesso (`P0327`) e la pasticceria non
   resta mai senza titolare (`P0326`), anche con due richieste contemporanee (lock sulla riga
   dell'organizzazione).
6. **Il collegamento è di una persona su un canale.** `whatsapp_links.channel` è esplicito
   (`whatsapp` | `telegram`): al più un collegamento aperto per persona **e canale**; un'identità
   del canale appartiene al più a una persona. Nasce dalla sessione autenticata della persona e si
   completa dal suo canale con un codice a 8 cifre (hash nel database, 10 minuti, monouso, consumo
   atomico, appartenenza ricontrollata, tentativi limitati). Organizzazione e ruolo non vengono mai
   dal testo del messaggio. Su WhatsApp l'identità è quella del webhook firmato; su Telegram è l'id
   della chat **privata** certificato dal protocollo, mai username o numero dichiarati.
7. **Ricollegamento e revoca.** Ricollegarsi (o cambiare telefono) chiude il collegamento di prima,
   revoca le sue proposte aperte e non trasferisce nulla alla nuova identità. Il titolare può
   chiudere il collegamento di un membro senza impersonarlo; il membro può ricollegarsi da sé.
8. **Rimozione di un membro: il database chiude tutto da solo** (trigger): collegamenti attivi
   chiusi (`member_removed`), proposte aperte revocate, conferme rimaste a metà chiuse come «esito
   non verificato», risposte non ancora consegnate cancellate.
9. **Prima di consegnare un contenuto si ricontrolla il destinatario** (`recipientGate`): vale per
   la risposta appena preparata e per la riconsegna di una risposta memorizzata. Se il destinatario
   non è più collegato o non è più membro, parte solo un avviso senza dati.
10. **Telegram resta un banco di prova locale**, ora multi-persona e multi-pasticceria: nessuna chat
    e nessuna organizzazione nell'ambiente, nessuna whitelist, ogni mittente risolto dal proprio
    collegamento. Le protezioni «solo locale, mai Railway, mai il database di produzione» sono
    invariate.
11. **Tracciabilità senza segreti.** Inviti, accettazioni, cambi di ruolo, rimozioni, aperture e
    chiusure di collegamento scrivono `audit_logs` (`team.*`, `channel.link_*`) con attore, soggetto
    e ruolo. Mai token, codici, numeri interi o testo dei messaggi.

## Matrice dei permessi effettivi

Legenda: ✅ consentito · ❌ rifiutato · «DB» = il rifiuto è nel database (RLS, grant o RPC), non solo
nell'interfaccia.

| Cosa | owner (titolare) | baker (collaboratore) | viewer (sola lettura) |
|---|---|---|---|
| **Leggere** i dati della propria pasticceria (sito e canale: scorte, ordini, ricevimenti, documenti, produzione, vendite) | ✅ | ✅ | ✅ |
| Leggere dati di **un'altra** pasticceria | ❌ DB | ❌ DB | ❌ DB |
| **Scritture operative** dal sito (magazzino, ordini, ricevimenti, produzione, banco, ricette, anagrafiche, prezzi) | ✅ | ✅ | ❌ DB |
| **Scritture operative dal canale** (le azioni `WRITERS` del registro) | ✅ | ✅ | ❌ registro + DB |
| Confermare **la propria** proposta, in chat o dal sito | ✅ | ✅ | ❌ |
| Confermare la proposta di **un collega** o di un'altra pasticceria | ❌ | ❌ | ❌ |
| Collegare / scollegare **il proprio** numero o la propria chat | ✅ | ✅ | ✅ |
| Persone e accessi: vedere il team, invitare, cambiare ruoli, rimuovere, chiudere il collegamento di un membro | ✅ (solo dal sito, solo la propria pasticceria, mai su sé stesso) | ❌ DB | ❌ DB |
| Dati dell'organizzazione e profilo fiscale | ✅ | ❌ DB | ❌ DB |
| Link del portale di un fornitore (generare / ruotare) | ✅ | ❌ DB | ❌ DB |
| Passaggio al regime POS delle vendite | ✅ | ❌ DB | ❌ DB |
| Eliminare fornitori, prodotti, ricette, piani e ordini in bozza | ✅ | ❌ DB | ❌ DB |
| Ripetere l'invio di un ordine al fornitore | ✅ | ✅ | ❌ DB |
| **Dal canale, per chiunque**: modificare impostazioni, creare fornitori, gestire persone | ❌ DB (`P0260`, `P0261`) | ❌ DB | ❌ DB |

Che cosa è dimostrato e che cosa è solo letto nel codice:

- **Dimostrato da collaudi di questo incarico** (integrazione `18-persone-accessi`, suite SQL
  `team_access_channel_links`, e2e `88-persone-accessi`): letture per pasticceria, scrittura del
  collaboratore attribuita a lui, viewer respinto anche chiamando servizio e RPC, proposte non
  confermabili da altri, gestione persone solo del titolare e solo nella propria pasticceria,
  ultimo titolare, collegamento per canale.
- **Dimostrato da collaudi preesistenti**: divieti del canale (`06-divieti`), ruoli alla conferma e
  al recupero (`11-ruoli-conferma-recupero`), guardie di ruolo sulle RPC (`074`, `080`).
- **Verifica solo statica** (letto nelle migration e nel codice, non ricollaudato qui): profilo
  fiscale e dati dell'organizzazione (`organizations_update`, 009), link del portale (063), regime
  POS (090), eliminazioni riservate al titolare (009), ripetizione dell'invio (065).

## Limiti dichiarati

- **Un messaggio già consegnato non si ritira.** La revoca vale da quel momento in poi: non esistono
  revoche retroattive. Fra il controllo del destinatario e l'invio resta una finestra di millisecondi.
- **La revoca non annulla operazioni già registrate.** Una conferma rimasta a metà quando la persona
  viene rimossa è chiusa come «esito non verificato»: la scrittura può essere avvenuta e si
  controlla dal sito. Se la persona viene solo declassata, il recupero riprova con il ruolo di
  adesso, viene rifiutato e risponde «non risulta registrata»: non può verificare se la prima
  scrittura era arrivata (comportamento preesistente, asserito in `11-ruoli-conferma-recupero`).
- **Letture memorizzate e declassamento.** Tutte le letture sono dei tre ruoli: una risposta di
  lettura non consegnata resta consegnabile a chi nel frattempo è diventato sola lettura.
- **L'invito non viaggia per email da BakeryOs** e il token è nel percorso del link: chi riceve il
  link e possiede l'account con quell'email entra; chi lo intercetta senza quell'account no.
- **Dopo la conferma dell'email** di un account nuovo l'invito viene riproposto solo sullo stesso
  dispositivo (cookie di un'ora); altrimenti si riapre il link.
- **Nessuna uscita volontaria** dal team: rimuove il titolare. Nessun trasferimento di proprietà in
  un passo: si promuove un membro a titolare, poi il nuovo titolare può declassare il precedente.
- **Un account = una pasticceria.** Chi deve passare a un'altra pasticceria va prima rimosso.
- **Tentativi di collegamento limitati per mittente**, non globalmente.
- Il ramo «email non verificata» dell'invito è provato solo nella suite SQL (lo stack locale non
  rilascia sessioni a un'email non confermata).
- Nessuna prova contro WhatsApp (Meta) o Telegram reali in questo incarico.

## Collaudi

- SQL: `supabase/tests/team_access_channel_links.test.sql`,
  `supabase/tests/concurrency/team_access_concurrency.sh`.
- Integrazione: `modules/whatsapp/__integration__/18-persone-accessi.itest.ts` (i 18 casi
  dell'incarico più la tracciabilità), `09-telegram.itest.ts` (più mittenti e più pasticcerie).
- E2E: `e2e/tests/88-persone-accessi.spec.ts`.
- Guida per titolare e dipendente, e prova manuale a due persone e due pasticcerie:
  [`docs/guide/persone-e-accessi.md`](../guide/persone-e-accessi.md).
