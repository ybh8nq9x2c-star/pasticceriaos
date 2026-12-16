# 022 · Preventivi, ritiri e incassi

## Dal preventivo alla consegna

1. In **Ordini cliente → Preventivi → Nuovo preventivo**, inserisci cliente, giorno e ora del ritiro, articoli e prezzi. Puoi specificare la scritta sulla torta e allegare una foto di riferimento. Se devi calcolare il prezzo al pezzo, usa la stima con ingredienti, manodopera, extra e margine sul ricavo. I costi della stima restano sul dispositivo.
2. Salva la bozza. Puoi correggerla, copiare il testo da inviare, condividerlo dal dispositivo o scegliere «Salva come PDF» nella stampa del browser. Dopo la risposta del cliente registra tu l’accettazione o il rifiuto. Una bozza rifiutata si chiude senza impegnare il laboratorio.
3. L’accettazione crea una sola prenotazione confermata. La scheda mostra la copertura del piano e le scorte da verificare. Puoi stampare la scheda di lavorazione senza contatti e importi.
4. Registra gli importi quando li ricevi. Per un ordine da 120 € con 40 € di acconto richiesto, il cliente deve ancora 120 €. Se versa 15 €, restano 25 € di acconto richiesto e 105 € complessivi da incassare. Se ne versa altri 25 €, il saldo diventa 80 €.
5. Segna il passaggio in produzione, poi «Pronto». Dal Banco o dalla prenotazione apri **Consegna e vendita**. Se esci prima della conferma il ritiro resta pronto. Alla conferma registri la consegna e una vendita di 120 €. Spunta l’incasso del saldo di 80 € solo se il cliente ha pagato. Se il cliente ha già versato 120 €, la vendita scarica i prodotti una volta sola e gli incassi restano invariati. In regime POS batti lo scontrino in cassa e registra l’incasso nella prenotazione. Il sito disabilita la seconda vendita manuale.
6. Per i ritiri ancora da saldare, anche se già consegnati, apri **Da incassare**. Dopo un annullamento verifica quanto va restituito. Registra il rimborso quando restituisci il denaro.

Per un ordine già concordato puoi partire da **Nuovo ordine cliente**. Se conosci tutti i prezzi, puoi registrare subito anche l’acconto ricevuto. Altrimenti completa le voci mancanti nella scheda prima di registrare il primo incasso. I prezzi già concordati restano fissi. Le registrazioni descrivono pagamenti avvenuti fuori dall’app. La condivisione e la conferma del cliente sono a cura dell’operatore.

## Produzione

Per i ritiri aperti di oggi, anche da confermare, Banco e Produzione indicano i pezzi riservati in ordine di orario. Con 10 pezzi disponibili e 12 richiesti, ne hai 10 riservati, zero liberi e 2 da preparare. Con 10 disponibili e 2 richiesti, ne puoi vendere 8. La vendita libera oltre questa soglia richiede conferma. Le prenotazioni annullate liberano i pezzi. Quelle di domani entrano nel piano di domani. Gli articoli senza ricetta richiedono un controllo separato.

All’accettazione di un preventivo, oppure con **Aggiorna piano** sulla prenotazione, il sistema confronta il fabbisogno del giorno con i pezzi già prodotti e le dosi ancora da produrre. Per le ricette interessate con resa in pezzi aggiunge solo le dosi mancanti al piano in bozza. Le righe per il banco restano al loro posto. Le scorte cambiano quando il laboratorio registra la produzione.

Se mancano ricette, collega quelle adatte dalla scheda e aggiorna il piano. Se il piano è chiuso o la resa non è in pezzi, verifica il lavoro in Produzione. Per una torta da 30 persone controlla le porzioni per singola torta. Dopo un annullamento rivedi le dosi in bozza. Potrebbero servire per il banco o per altri ritiri, quindi il sistema le conserva.

## Telegram e chat del sito

Le due chat usano le stesse operazioni delle schede. Puoi provare questa sequenza, confermando ciascuna scrittura e sostituendo 12 con il numero ricevuto.

- «Preventivo per Maria Rossi, 40 brioche per domani alle 17, totale 120 euro, acconto richiesto 40 euro»
- «Accetta preventivo 12»
- «Registra acconto di 40 euro per Maria Rossi»
- «Quanto devo incassare domani dai ritiri?»
- «Aggiorna il piano per la prenotazione di Maria»
- «Registra saldo di Maria Rossi»

Per saltare il preventivo, «Prenota 40 brioche per Maria Rossi, domani alle 17, totale 120 euro, acconto ricevuto 40 euro». La chat chiede di scegliere in caso di omonimia. Per preventivi con più di otto righe, foto, stampa e completamento dei prezzi usa la scheda del sito.

Con «Maria Rossi ha ritirato» puoi confermare in chat consegna e vendita insieme quando la prenotazione è pronta e ogni articolo ha prezzo e ricetta. In chat l’incasso resta un gesto separato. Per registrare anche il saldo nella stessa conferma usa il sito. Con la cassa collegata la chat registra soltanto il ritiro.

## Dati e rilascio

- Applica prima `123_customer_quotes.sql`, poi `124_pickup_sale.sql`, prima di pubblicare il codice. La 123 crea anche il contenitore privato `customer-quotes` su Supabase. L’accesso alle foto richiede un ruolo di scrittura. Il caricamento accetta JPEG, PNG o WebP fino a 5 MiB e rimuove i metadati.
- Le operazioni usano una chiave per riconoscere i tentativi ripetuti. Il numero di revisione protegge le bozze. Le scritture sugli importi bloccano la prenotazione e verificano i valori confermati. L’acconto iniziale in `deposit_paid` si somma una sola volta ai movimenti in `customer_payments`, al netto dei rimborsi.
- Applica la 146 prima di pubblicare il flusso unificato. In regime manuale `register_pickup_sale` salva insieme la consegna, la vendita e l’eventuale saldo confermato. I ritiri storici già consegnati senza vendita restano recuperabili. `customer_order_sales` conserva anche gli storni. Dopo uno storno riapri la prenotazione e controlla gli incassi prima di registrare l’eventuale vendita sostitutiva. Storno e rimborso hanno effetti distinti.
- I casi di prova sono in `supabase/tests/customer_quotes.test.sql`, `supabase/tests/pickup_sale.test.sql`, `modules/whatsapp/__integration__/51-preventivi.itest.ts` ed `e2e/tests/9995-preventivi.spec.ts`.
