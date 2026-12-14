# 024 · Analisi per la pasticceria

14 dicembre 2026 · Implementazione locale sul ramo `feat/analytics-gestione`

## Come leggere la pagina

Le quattro viste condividono l’indirizzo `/analytics`. I parametri `periodo`, `dal` e `al` si riferiscono a scontrini e costi. Le scorte sono quelle di oggi. La data `produci` riguarda il laboratorio e può andare da oggi a 31 giorni avanti. Il giorno civile segue il fuso Europe/Rome. I vecchi collegamenti a `/sales` e al dettaglio di un giorno restano validi.

| Vista | Quale decisione aiuta a prendere |
|---|---|
| Sintesi | Controllare i ricavi, i lotti in scadenza oggi e le prime necessità del laboratorio. |
| Conti | Capire quali costi assorbono i ricavi, quali dati mancano e quali scontrini, ricette e acquisti verificare. |
| Magazzino | Trovare i lotti che potrebbero restare inutilizzati prima della scadenza. |
| Produzione | Confrontare venduto, media storica, ritiri e piano residuo. Aprire la singola ricetta per vedere le giornate escluse. |

Il titolare vede il risultato economico. Chi lavora al banco o in laboratorio conserva le letture operative. Ogni sezione riporta la fonte e l’ora di lettura. Una fonte indisponibile si distingue da un importo nullo e da uno zero confermato.

## Chiusura economica

In **Impostazioni → Costi mensili** il titolare registra le spese di competenza, in euro e al netto dell’IVA recuperabile. Il costo del personale è un totale aziendale. Un campo vuoto tiene in sospeso il risultato. Per una spesa assente si scrive zero. Una bolletta di 610 € dal primo novembre al 31 dicembre si divide in 300 € e 310 €. Il calcolatore mostra le quote e lascia la registrazione al titolare.

Ogni modifica mensile conserva una versione. Una seconda scheda aperta sulla vecchia versione deve ricaricare il mese prima di correggerlo. Un invio ripetuto con valori identici conserva la versione esistente. L’interfaccia mostra le ultime dodici versioni. Il database conserva anche le precedenti.

- Si parte dagli scontrini validi, esclusi gli annulli. Importi di riga e totale devono coincidere. Nel regime ordinario si scorpora l’IVA per mese e aliquota. Per le righe prive del regime registrato serve quello dichiarato per il mese. Le aliquote ricavate dalle ricette sono segnalate.
- Il food cost è il costo delle materie prime dei prodotti venduti diviso per i ricavi netti. Con ricavi nulli o pari a zero la percentuale resta vuota. Gli scarti sono separati. Acquisti e giacenze residue hanno un prospetto distinto.
- Per le nuove vendite in pezzi sono conservati il regime e il costo stimato alla registrazione. Il calcolo usa ingredienti, prezzi, conversioni e resa di ricetta. Nel forfettario comprende l’IVA sugli acquisti quando le aliquote sono disponibili. Si conserva anche la stima degli scarti registrati. I prezzi nuovi non ricalcolano questi costi.
- Se mancano dati, il titolare può indicare il totale mensile delle materie prime del venduto e quello degli scarti. Ogni totale sostituisce la corrispondente stima. I valori mensili sono ripartiti per giorno sottraendo progressivi arrotondati al centesimo.
- Il risultato gestionale sottrae ai ricavi le materie prime del venduto, gli scarti, il personale, l’elettricità e le altre spese operative. Sono esclusi ammortamenti, interessi e imposte. La copertura riguarda gli scontrini presenti nel sistema. Le vendite manuali o senza verifica di cassa sono segnalate. Le giornate prive di dati POS, le discordanze e gli importi mancanti impediscono di presentare il totale come completo.

## Scorte e laboratori

Il saldo di magazzino valorizza le giacenze ai prezzi correnti. Le fasce evidenziano anche i prodotti scaduti e quelli privi di data. Il valore esposto a scadenza fa già parte del saldo. Per le preparazioni può essere disponibile un costo per lotto diverso dal prezzo corrente. I valori privi di copertura, i prezzi mancanti e le incongruenze restano visibili. Il saldo dei prodotti finiti a banco è separato.

Gli impieghi stimati rispettano i piani ancora da produrre e l’ordine di scadenza. Le finestre di oggi, tre e sette giorni sono cumulative. Un lotto già scaduto non copre il fabbisogno.

In **Banco → Chiusura → Disponibilità dei prodotti** il titolare o il responsabile di laboratorio conferma i turni e registra gli esaurimenti con gli eventuali reintegri. Può anche indicare l’assortimento futuro. Le correzioni sono conservate e lasciano invariato il magazzino.

L’analisi confronta lo stesso giorno della settimana, distingue le vendite spontanee dai ritiri ed esclude le osservazioni non affidabili. La media ponderata richiede almeno otto osservazioni. La proposta richiede almeno venti giornate valide e quattro prove finali escluse dalla scelta dei parametri. La verifica considera anche ciò che si sapeva alla data di previsione. La schermata mostra errore assoluto medio e scarto medio.

Per ogni proposta si aggiungono le prenotazioni alla previsione delle vendite spontanee, poi si sottraggono disponibilità ammissibili e piano residuo. Le dosi tengono conto della resa e delle frazioni già in piano. Verificare nel simulatore la disponibilità degli ingredienti, il forno e gli orari dei ritiri.

## Accesso degli agenti

Web e Telegram privato usano lo stesso servizio della pagina. Le tre azioni `analytics.stock_value`, `analytics.period_result` e `analytics.production_need` sono di sola lettura. La richiesta non conferma operazioni sospese e non prepara modifiche. I dati economici sono riservati al titolare. La cronologia delle spese e il salvataggio dei costi rimangono accessibili solo dal sito. Le altre funzioni operative delle chat conservano i propri permessi.

Domande di prova sono «Quanto rischio di buttare oggi?», «Food cost del mese scorso» e «Quanti cornetti vuoti aggiungo per domani?».

## Rilascio e limiti

1. Prima di attivare il codice applicare in sequenza le migrazioni `134_analytics_demand.sql` e `135_analytics_costs.sql` dopo la 132, come indicato in `supabase/migrations_v2/CHAIN`. I tipi sono generati dal database locale.
2. Verificare per pasticceria la copertura degli scontrini e delle chiusure, il regime IVA, i costi per mese e i lotti senza data o prezzo. Le conversioni delle vendite storiche ambigue rimangono escluse. I documenti di spesa richiedono ancora l’imputazione mensile manuale.
3. Il costo automatico è una stima da ricetta. La completa attribuzione delle vendite ai singoli lotti di produzione, il riporto automatico dei prodotti finiti ai giorni successivi e la chiusura contabile certificata restano fuori da questa versione.
4. Durante il pilota confrontare scarti per cento pezzi, esaurimenti, ritiri scoperti ed errore di previsione su giornate comparabili. Il metodo ponderato resta visibile per confronto. Per abilitarlo anche nella scelta delle dosi dopo la validazione, inserire solo gli UUID verificati nella variabile server `BAKERYOS_DEMAND_VALIDATED_ORGS`, separati da virgola. Senza questa configurazione si usa un riferimento semplice se idoneo. In assenza dei requisiti la proposta resta sospesa. Nessuna modifica automatica al piano.
5. Il collaudo locale usa dati sintetici e trasporti delle chat simulati. I risultati operativi richiedono osservazioni reali. Il pilota e la pubblicazione in produzione sono ancora da eseguire.
