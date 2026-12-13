# 021 · Allergeni ed etichette di laboratorio

## Come lavora l’operatore

1. **Ingredienti → scheda del prodotto → Allergeni e composizione.** Il laboratorio trascrive la composizione e il riferimento alla scheda del fornitore. Per ogni voce distingue presenza e possibile traccia. «Non indicato» descrive quanto riporta la fonte. La conferma è obbligatoria anche quando nessuna voce è selezionata.
2. **Ricette → Verifica di laboratorio.** Si registrano i giorni alla scadenza del prodotto finito e le possibili tracce aggiuntive dovute alla lavorazione. La durata del semilavorato resta quella impostata nella sezione dedicata. L’anteprima mostra anche le basi annidate e rimanda alle schede mancanti.
3. **Produzione.** Nessun passaggio aggiuntivo. Ogni carico di una base e ogni uscita di prodotto finito generano una scheda di lotto. Per i prodotti finiti il codice inizia con L, per le basi si usa il codice SL già assegnato. Il comando «Stampa etichetta» apre la stampa del browser per il solo lotto selezionato. In Produzione si possono consultare gli ultimi 50 lotti o cercare un codice completo.
4. **Banco → Allergeni e lotti di oggi.** Confrontare il codice del vassoio con la scheda. Se ci sono più lotti dello stesso prodotto il gestionale li distingue. In fase di vendita mostra le schede dei prodotti del carrello. Il saldo dei pezzi non identifica il lotto venduto. Per una preparazione di un giorno precedente cercare il codice in Produzione.

## Telegram e chat del sito

Le due chat usano le stesse funzioni. In Produzione, «Chiedi all’agente» propone la consultazione delle basi disponibili e dei lotti di oggi. Chi può registrare la produzione ha anche il pulsante «Registra semilavorato». Nella pagina della ricetta o dell’ingrediente l’agente apre la scheda corrispondente al codice interno del prodotto.

| Messaggio | Risposta |
|---|---|
| «Quanta crema pasticcera ho?» | Quantità utilizzabile oggi, prima scadenza, resa per dose, ultimo lotto e costo se disponibile. Il pulsante «Allergeni del lotto» riguarda l’ultimo lotto indicato, anche quando il frigo ne contiene diversi. |
| «Ho preparato 2 dosi di crema pasticcera, ottenuti 8 kg» | Un riepilogo con gli ingredienti da scaricare e la quantità da caricare. Solo «Registra lotto» conferma. «Correggi» permette di cambiare il totale o le dosi prima della conferma. |
| «Che allergeni ha la brioche?» | Anteprima dalle schede attuali, comprese le basi. Il laboratorio può consultare anche la fonte di una materia prima con «Che allergeni ha il latte intero?». |
| «Allergeni e lotti di oggi» | Elenco dei lotti prodotti oggi, ciascuno con il suo codice e le proprie verifiche. La chat segnala se mostra solo una parte dei risultati. |
| «Stampa etichetta lotto» seguito dal codice completo | Composizione del lotto e collegamento alla sua pagina di stampa quando la verifica lo consente. Al momento della stampa il gestionale ripete il controllo. |

Dopo la conferma di un carico l’agente consulta il lotto restituito dall’operazione. Le domande brevi come «E le tracce?» conservano i riferimenti della consultazione precedente nella stessa chat. Il codice non si corregge per somiglianza. Se il lotto non corrisponde alla ricetta indicata, il controllo resta valido anche alla domanda successiva.

Le schede fornitore e le verifiche di laboratorio si confermano dal sito. Anche la configurazione iniziale di resa, unità e scadenza della base resta nella ricetta. Le chat consultano questi dati e registrano il lavoro svolto. La stampa richiede un gesto esplicito sul sito.

## Origine dei dati e limiti

Le 14 categorie dell’allegato II del [regolamento (UE) 1169/2011](https://eur-lex.europa.eu/legal-content/IT/TXT/PDF/?uri=CELEX%3A02011R1169-20250401) sono il riferimento per la selezione. Cereali e frutta a guscio sono distinti per tipo. Il laboratorio verifica le eccezioni, le soglie applicabili e il rischio di contaminazione. Il software non ricava gli allergeni dal nome del prodotto, da note o da documenti importati. Se un allergene è presente in un ingrediente e segnalato come traccia in un altro, nel riepilogo prevale la presenza.

La stampa è un’etichetta interna per il laboratorio. La composizione segue le schede delle materie prime. Il sistema non converte volumi e pezzi in pesi per ricostruire l’ordine ponderale, non calcola la quantità degli ingredienti caratterizzanti e non genera una dichiarazione nutrizionale. Prima di destinare un’etichetta alla vendita occorre valutare le indicazioni applicabili al formato e alla modalità di vendita. Per i prodotti non preimballati in Italia si veda anche l’[art. 19 del d.lgs. 231/2017](https://www.gazzettaufficiale.it/eli/gu/2018/02/08/32/sg/pdf#page=9).

Per le materie prime vale la dichiarazione confermata sul prodotto al momento della produzione. Se si utilizzano contemporaneamente materie prime con composizioni diverse, occorrono articoli distinti. Per le basi conta invece la dichiarazione storica di ciascun lotto prelevato. Se più ricette di una stessa operazione prelevano più lotti della stessa base, il registro aggregato non permette di attribuire ogni prelievo alla singola ricetta. Le schede interessate mostrano l’incertezza e la stampa è bloccata.

## Controlli

- Il titolare e il laboratorio confermano le schede. Il ruolo di consultazione può leggerle. Le tabelle hanno RLS per organizzazione. Le funzioni interne non sono esposte ai client.
- Una variazione di nome, codice, unità o fornitore dell’ingrediente oppure della ricetta verificata richiede una nuova conferma. La revisione e l’impronta del contesto impediscono di salvare da un modulo superato.
- Una scheda mancante o incompleta non ferma la produzione. Rimane esclusa la stampa di quel lotto, anche dopo aver completato le schede correnti. Per i lotti anteriori alla migrazione non si ricostruiscono dichiarazioni a posteriori.
- La stampa rilegge il lotto dal server e verifica la scadenza nella giornata italiana. Non si può stampare un lotto scaduto, senza data o con dati incompleti.
- La migrazione 122 segue la 121 e precede il rilascio del codice. Il motore conserva gli scarichi della 121 e lega ciascuna nuova scheda al movimento restituito dalla scrittura o al carico del semilavorato, nella stessa transazione.

## Prove ripetibili con dati locali

- `modules/whatsapp/__integration__/50-laboratorio.itest.ts` per Telegram e per il sito con `CHANNEL_UNDER_TEST=web`. Verifica anche le correzioni, la doppia conferma, il cambio di resa e la separazione fra pasticcerie.
- `modules/production/__tests__/allergens.test.ts` per classificazione, completezza e scadenza.
- `supabase/tests/allergen_lots.test.sql` per ruoli, separazione delle pasticcerie, modifiche concorrenti, reinvii, schede storiche e lotti di crema con dichiarazioni diverse.
- `e2e/tests/9994-allergeni.spec.ts` per il percorso su telefono dalla scheda del latte alla stampa del lotto di cornetti e alla ricerca per codice.
- `e2e/tests/9992-turno-rapido.spec.ts` per i nove gesti del turno ordinario.
