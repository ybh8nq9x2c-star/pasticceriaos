# 022 · Carichi, versioni delle ricette e consumi di produzione

## Come si registra un turno

1. **Ricevimento.** Controlla il peso netto di ciò che è arrivato. Usa «Ricevuto tutto» soltanto per una consegna completa o per tutto il residuo dell’ordine. Una bozza con quantità già modificate richiede il controllo riga per riga. Se compare un possibile doppione, confronta il documento e il carico precedente. Conferma la seconda consegna solo se la merce è effettivamente arrivata due volte.
2. **Ricette.** La scheda e gli ingredienti vengono salvati insieme. Una versione senza ingredienti, con quantità non valide o con unità incompatibili blocca lo scarico. La transazione annulla anche le altre righe della stessa conferma e il carico dei prodotti finiti.
3. **Piano.** La nuova riga conserva la ricetta iniziale. Se le dosi o la resa cambiano, apri il piano e indica quale versione hai usato. Il confronto riguarda solo le infornate ancora da registrare. La produzione rapida si ferma se la ricetta è cambiata e ci sono dosi residue in quel piano.
4. **Consumi effettivi.** Nella produzione rapida sul sito, nella chiusura del piano e nei semilavorati puoi indicare quanto hai pesato. Inserisci il totale per tutte le dosi che stai registrando, nell’unità mostrata. Lascia vuoti i campi per cui disponi solo della stima da ricetta. Se hai pesato proprio le quantità previste puoi confermarle esplicitamente. Per mezza dose dimezza le quantità e indica a parte la resa effettiva. Le dosi del piano restano intere.
5. **Sostituzioni e lotti.** Puoi scegliere una materia prima compatibile e scrivere quanto ne hai usato. Un lotto esplicito deve coprire l’intera riga ed essere ancora valido. In automatico si usano i residui disponibili a partire dalla prima scadenza, anche su più lotti. Per i semilavorati interni servono lotti sufficienti. Le materie prime possono scendere sotto zero. La pagina dei lotti indica la quota che resta senza copertura.
6. **Fine turno.** In Magazzino apri «Controlla i lotti». Verifica le registrazioni in sospeso, confronta la giacenza con i residui e conta anche le confezioni scadute. Il conteggio per lotto corregge solo la ripartizione delle materie prime e registra il motivo. Per un errore sul totale verifica i movimenti e usa il conteggio di magazzino. Registra gli scarti con la procedura dedicata.

## Come leggere le differenze

In Magazzino apri «Confronta i consumi» e seleziona 7, 30, 90 giorni o due date fino a un massimo di 366 giorni. Vale la data di registrazione nel fuso di Roma. Il confronto si aggiorna alla lettura. Non sono previsti invii periodici.

| Esempio | Previsto | Scaricato | Effetto sul confronto |
|---|---:|---:|---|
| Farina, peso lasciato vuoto | 600 g | 600 g | Solo stima, esclusa dallo scarto |
| Farina, mezza dose pesata | 600 g | 300 g | −300 g |
| Farina sostituita con semola | 600 g | 0 g | −600 g di farina |
| Semola usata al suo posto | 0 g | 350 g | +350 g di semola |

Per la farina lo scarico totale è 900 g. Sulle due righe confrontabili erano previsti 1.200 g e sono stati dichiarati 300 g. Lo scarto netto è −900 g. La somma degli scarti assoluti tiene visibili anche due errori di segno opposto che si compensano. Per confrontare il saldo con la merce fisica serve comunque una pesata indipendente.

## Criteri e limiti

- La ricerca dei doppioni confronta articoli del catalogo, unità convertite e quantità. Per i carichi liberi considera la stessa giornata. Per DDT e marketplace con fornitore noto considera anche i tre giorni precedenti e successivi. Fra ordini distinti verifica anche numero e data del DDT. Su uno stesso ordine resta il controllo del residuo. Codici di catalogo diversi per la stessa merce possono sfuggire al confronto.
- Le pesate e le sostituzioni si inseriscono sul sito. La chat resta disponibile per la ricetta standard. Il numero di pezzi ottenuti da solo non modifica la quantità degli ingredienti. La sostituzione di un semilavorato interno richiede l’aggiornamento della ricetta.
- Lo storico separa la versione usata e le singole righe dichiarate dalle stime. Le varianti con dosi diverse, sostituzioni o ricetta precedente richiedono una verifica della scheda del lotto. Un lotto esplicito esaurito, scaduto, insufficiente o estraneo al prodotto blocca tutta la registrazione.
- Le nuove funzionalità non ricostruiscono le ricette dei vecchi piani, non inventano pesate e non spostano i prelievi passati fra lotti. Sui piani già aperti senza versione salvata si usa la ricetta disponibile al momento della conferma. Gli scarichi senza lotto sono visibili per gli ultimi 30 giorni.

## Rilascio e verifiche

Applicare in ordine le migrazioni da 125 a 128 indicate in `supabase/migrations_v2/CHAIN` prima di distribuire il codice dell’applicazione. Le firme precedenti delegano allo stesso motore di produzione. Le nuove funzioni ricevono una chiave di richiesta e rifiutano il riuso della chiave con dati diversi. I saldi restano proiezioni del registro dei movimenti.

Le prove di regressione sono in `supabase/tests/SUITE`. I casi principali sono `recipe_creation`, `receipt_cross_channel`, `lot_reconciliation` e `production_usage`. Usare un database isolato per il collaudo.
