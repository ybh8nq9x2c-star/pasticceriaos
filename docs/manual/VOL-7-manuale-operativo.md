# VOLUME 7 — Manuale d'uso operativo per il team bakery

> Collana: **Manuale BakeryOS** · [Indice](INDEX.md)
> Scritto per chi lavora in laboratorio e al banco, da telefono, con le mani sporche di farina. Nessun termine tecnico non necessario.

## 7.0 Il primo giorno (V6)

1. Apri **Oggi** e scegli **da dove parti**: *Prima ricetta*, *Prima consegna* o *Primo piano*. Conta solo quel percorso; la cassa puoi collegarla dopo, o mai.
2. *Prima ricetta*: **«Ho già un ricettario →»**, incolla il testo, **Continua**, **Importa**. L'esito dice subito per ogni ricetta «€X a porzione» oppure «Costo incompleto: N ingredienti senza prezzo».
3. **«Completa il costo →»**: scrivi solo i prezzi che mancano (quanto paghi un kg, un litro, un pezzo), controlla la resa, **Calcola il costo**; poi il prezzo a cui vendi un pezzo, **Mostra il margine**.
4. Leggi il risultato per quello che è: **costo degli ingredienti** a pezzo e **margine stimato sugli ingredienti**. Manodopera, energia e altri costi non ci sono: il margine vero è più basso.
5. I prezzi scritti a mano risultano «inseriti a mano»: quando arriva il prossimo ordine o la fattura, aggiornali dalla scheda ingrediente.

## 7.1 Al mattino (5 minuti, prima di accendere i forni)

1. Apri **Oggi**. Se c'è il blocco **"Da fare adesso"**, quelle 1–2 cose vengono prima di tutto (ordinare i mancanti, ricevere una consegna attesa, confermare/creare il piano).
2. Guarda **"Richiede attenzione"** dall'alto in basso — è già in ordine di gravità:
   - *ricevimenti non contabilizzati*: merce arrivata ma magazzino non aggiornato → apri e completa;
   - *piani da confermare*: produzione di ieri mai chiusa → confermala PRIMA di fare il piano di oggi (altrimenti gli ingredienti risultano ancora in casa);
   - *«Scaduto · verifica»*: lotti già oltre la data → controlla l'etichetta e smaltiscili, **non** usarli (nessun suggerimento ricette);
   - *lotti in scadenza*: guarda i suggerimenti "usali in…" (solo per quelli non ancora scaduti);
   - *«Invio da completare»*: ordini salvati ma senza email attestata. Ogni riga dice l'esito e il gesto:
     - **«Invio non riuscito · riprova o invia a mano»**: l'email non è partita → apri l'ordine e tocca **Riprova invio** (parte una nuova email dello stesso ordine) oppure mandalo tu;
     - **«Ordine salvato · invio da verificare»**: l'esito dell'email non è ancora arrivato → ricarica tra qualche minuto, se resta così senti il fornitore;
     - **«Da inviare a mano»**: l'invio email non è attivo → manda tu l'ordine al fornitore;
     - quando l'email è partita davvero l'ordine dice **«Email inviata»**;
   - *ordini fermi da 24h*: chiama il fornitore o rimanda.
3. Controlla **"Piano di oggi"** e la card **"Stock per il piano"**: se dice "Mancano N", tocca "Ordina i mancanti" — le bozze si compilano da sole.

## 7.2 Durante la giornata

- **Arriva il corriere** → Ricevimenti → **«Scatta DDT»** (foto del documento), **«Carica PDF»** o **«Scansiona lotto»**: tutti e tre aprono la **stessa bozza**, che si salva subito (dall'ordine con «Ricevi merce»). Leggi la ricevuta: «Documento acquisito · N righe da verificare» e l'esito di archiviazione; se dice *non riuscita*, il ricevimento c'è comunque: **«Riallega il file»**. Scansiona i colli: lotto e scadenza vengono solo dall'etichetta letta (mai dal collo prima); un secondo lotto della stessa riga compare come «Nuovo lotto per la stessa consegna». Lavora **solo le righe «Da verificare»**: «Tutta la riga» se è arrivato tutto, altrimenti scrivi il contato (si salva uscendo dal campo: «Salvato alle …»), associa i prodotti non riconosciuti, aggiungi la scadenza ai lotti. Il residuo sotto la riga dice cosa resta da ricevere. Poi **«Conferma e aggiorna magazzino»**: è l'unico tap che muove lo stock e salva prima le righe ancora aperte. *Interrotto? La bozza è in Oggi → «Da riprendere» → «Riprendi». Mai lasciarla aperta a fine giornata: finché non confermi, il magazzino non sa che la merce esiste.*
  Ogni riga mostra tre numeri: **Atteso** (dall'ordine), **Ricevuto · in bozza** (quello che hai contato, salvato ma non ancora a magazzino) e **A magazzino** (diventa «Registrato» solo dopo la conferma). Se il contato è diverso dall'atteso la riga dice **«Da verificare · −2 rispetto all'atteso»** e, lì sotto, cosa fare: se il conteggio è giusto lascia così, altrimenti correggi e salva o segnala la discrepanza.
- **Le tre parole delle scorte e dei documenti** sono sempre le stesse: **Registrato** = è nel registro (scorta dai movimenti, documento già confrontato con l'ordine); **Atteso** = ordinato e non ancora arrivato (non si usa in produzione); **Da verificare** = c'è qualcosa da guardare prima di fidarsi (scorta sotto zero, documento da confrontare o con differenze, ordine con invio non attestato).
- **«Quanto burro ho?»** → scrivi «burro» nel campo **Cerca** in cima a Oggi, Magazzino o Vendite e premi Invio. Leggi la risposta: «Burro · 4,2 kg · Registrato · aggiornato oggi alle 07:43 · da ricevimento del 25/11». Se dice:
  - **Zero registrato** → i movimenti dicono che è finito: ordina o conta e rettifica;
  - **Inventario ancora da inizializzare** → non è mai stato caricato niente: fai il carico iniziale (non è uno zero vero);
  - **Dato non disponibile** → il sistema ora non lo sa leggere: riprova tra poco, non fidarti di un numero a memoria.
  Sotto, **In arrivo** (ordini aperti) e **Previsto in uso** (piani di produzione futuri) sono numeri a parte: **non** sono nel saldo. I lotti scaduti stanno in «Scaduto · verifica»: non usarli. «Movimenti di Burro» apre solo i suoi movimenti.
- **«Da dove viene questo numero?»** (V4) → in **Movimenti** ogni riga ha la sua fonte: tocca *Ricevimento DDT … →* per aprire il ricevimento (e da lì il documento), *Piano di produzione … →* per il piano, *Vendita … →* per lo scontrino. Una **Rettifica** o uno **Scarto** non hanno una pagina: leggi il **Motivo**. Se vedi «riferimento non leggibile», il dato c'è ma non si apre: non è un errore tuo, segnalalo. Per filtrare usa **Tipo / Dal / Al**; **«Scarica CSV»** ti dà le stesse righe per il commercialista o un foglio di calcolo.
- **«Perché la torta costa così?»** → Analisi → Food cost → la ricetta: ogni ingrediente mostra il prezzo usato e **da dove viene**. «Da fattura n. … del …» è il prezzo di una fattura verificata che hai applicato. «Inserito a mano da … il …» l'ha scritto qualcuno nell'app. «Da ricezione ordine del …» è quello della riga d'ordine, non confermato in fattura. «Di origine non registrata (prima del registro)» vuol dire che il prezzo c'era già prima che l'app registrasse l'origine: controllalo sull'ultima fattura. Nella scheda dell'ingrediente trovi lo **storico prezzi**.
- **Arriva una fattura** → Documenti → la fattura → verifica con l'ordine. Se è verificata, sotto compare **«Prezzi della fattura»**: guarda il prima/dopo e premi **«Applica i N prezzi della fattura»**. Finché non applichi, i costi delle ricette non cambiano.
- **«Quante torte per sabato?»** → **Ritiri per giorno** (accanto al campo Cerca) → la data è scritta per esteso; cambiala col calendario o con «Oggi / Domani / Sabato». Leggi i pezzi da consegnare per prodotto e lo stato di ogni prenotazione (le «Da confermare» vanno chiamate).
- **Finisce un'infornata fuori piano** → Produzione → **Produzione veloce**: ricetta + infornate, fine. Gli ingredienti scendono e i finiti salgono comunque.
- **Vendita fuori cassa** (consegna, evento) → Vendite → **Registra vendita**.
- **Prenotazione al telefono** → Vendite → tab **Ordini cliente** → "+": cliente, data ritiro, cosa. Comparirà da sola nel piano del giorno giusto.
- **La card POS non è verde?** Fai quello che dice il bottone. È UNO solo apposta: "Completa la mappatura" (prodotti nuovi in cassa), "Riprova gli eventi falliti" (inbox), "Collega il POS".

## 7.3 In produzione

- Pianifica la sera prima da **"Riparti da un piano"** (l'ultimo simile è già pronto) e aggiungi gli ordini cliente proposti.
- Il **fabbisogno si aggiorna da solo** mentre componi: righe rosse = non ti basta → "Ordina" lì.
- A produzione FINITA: **"Conferma produzione eseguita"**. Questo è il momento in cui il sistema scala la farina e conta i cannoncini. Se non confermi: magazzino ingredienti gonfio, banco teorico vuoto, e domani l'app te lo ricorda.
- **Prima del sì leggi il riquadro** (V5): quanto scala per ogni ingrediente, quali lotti usa (prima quelli che scadono prima), e le righe da decidere. «Lotto scaduto non usato» = quel lotto resta in magazzino: se è da buttare, registra lo scarto. «Non verrà scaricata · Correggi ricetta» = unità sbagliata nella ricetta: correggila prima, oppure conferma sapendo che quella riga salta. Il bottone dice cosa stai scegliendo.
- Dopo la conferma la **ricevuta** dice chi ha confermato, cosa è sceso e salito e cosa resta da fare.
- Squilla il telefono a metà piano? Il piano nuovo è una **bozza su questo dispositivo**: quando torni compare «Riparti dalla bozza» con la riga dove eri. Vale anche se apri «Ordina →» dal fabbisogno. Un collega su un altro telefono **non** la vede.

## 7.4 In vendita / al banco

- Con il POS collegato **non devi fare niente**: gli scontrini entrano da soli, anche resi e annulli.
- Prodotto nuovo in cassa? Comparirà come **"da collegare"**: 10 secondi sul wizard (la ricetta giusta è già suggerita), poi "Riprova" sull'evento e anche le vendite già passate si sistemano.
- Ordine cliente ritirato → segna **Consegnato**: si apre la vendita già compilata con la ricevuta «banco non ancora scalato». **Registra la vendita**, altrimenti la torta non scala dal banco.
- Dopo «Registra vendita» la ricevuta dice se il banco è sceso. Se legge **«banco non scalato per N righe»**: scegli la ricetta per ogni riga e premi **«Collega e aggiorna»**, sulla stessa pagina.
- Connessione caduta mentre registri? Premi di nuovo: lo stesso scontrino (o la stessa prenotazione, lo stesso piano, lo stesso carrello) non viene registrato due volte.

## 7.5 A fine giornata (2 minuti)

1. Oggi → **"Rimanenze teoriche"**: dice quanti pezzi *dovrebbero* essere rimasti.
2. Conta il banco e per ciò che butti: **"Registra invenduto"** — la quantità è già precompilata, scegli il motivo, conferma.
3. Se una rimanenza è **negativa** non è un bug: hai venduto più di quanto risulta prodotto → o manca una produzione veloce da registrare, o un prodotto in cassa è mappato sulla ricetta sbagliata (aprilo dallo scontrino: c'è scritto da quale ricetta ha scalato).
4. Ricevimenti: la lista "In corso" deve essere **vuota**.

## 7.6 Come leggere gli alert (i colori dicono sempre la stessa cosa)

| Colore | Significato | Reazione |
|---|---|---|
| Rosso | anomalia/critico (esaurito, sotto zero, in perdita, fallito) | oggi |
| Ambra | serve un'azione (da confermare, da collegare, parziale, in scadenza) | in giornata |
| Blu | informazione presa in carico | nessuna fretta |
| Verde | fatto/ok | — |
| Grigio | bozza/chiuso/annullato | — |

Gli avvisi (conferme e segnalazioni dei fornitori dal portale, documenti allegati, scadenze lotti, controlli notturni) si leggono in **Attività** (icona accanto alla campanella, o menu → Attività). La **campanella** indica solo le scorte sotto soglia. In cima ad Attività c'è l'esito dell'**ultimo controllo notturno**: se dice «non eseguito dal …», il silenzio NON significa che i numeri tornano.

Una **notifica "Riconciliazione magazzino"** significa che il controllo notturno ha trovato numeri che non tornano: non toccare niente "per sistemare", apri i movimenti dell'ingrediente indicato e — se non ti spieghi il numero — chiedi supporto. *Silenzio notturno = controlli passati.*

## 7.7 Correggere errori SENZA corrompere il sistema

| Errore commesso | Correzione giusta | Perché |
|---|---|---|
| Quantità ricevuta sbagliata (in più) | rettifica dall'ingrediente (delta −, motivo "Correzione") | il ricevimento non si riapre: la storia resta vera |
| Quantità ricevuta in meno | riapri il ricevimento se ancora aperto, o correggi `qty` e ricompleta: posta SOLO la differenza | l'engine è fatto apposta |
| Scontrino sbagliato/di prova | **Storna** dalla lista vendite | i finiti tornano su, la vendita resta in storia come "Stornata" |
| Prodotto mappato sulla ricetta sbagliata | correggi la mappatura nel wizard; per lo scontrino già passato: storna e reinserisci (o accetta la riga com'è) | il relink aggiunge collegamenti, non li sposta |
| Produzione confermata con numeri sbagliati | rettifiche: ingredienti dall'anagrafica, finiti con "invenduto"/produzione veloce | il piano completato non si ricompleta |
| Conteggio fisico diverso dal sistema | scheda ingrediente → **Conteggio** → il numero vero | genera il movimento giusto da solo |

## 7.8 Cosa NON fare mai

- **Non** usare "Acquisto ricevuto" dal movimento manuale per una consegna vera: c'è Ricevimenti (lotti, ordini, documenti passano da lì).
- **Non** registrare l'invenduto dei dolci come scarico ingredienti: sono due magazzini diversi (il bottone giusto è sulla dashboard).
- **Non** aggirare un errore rosso ritentando a raffica: gli errori del sistema (unità incompatibile, transizione non consentita) proteggono i numeri — leggi il messaggio, dice cosa fare.
- **Non** creare un ingrediente doppione se l'avviso "esiste già" compare: frammenta le giacenze per sempre.
- **Non** condividere il link del portale fornitore fuori dal fornitore: chi ha il link vede i suoi ordini (si può revocare dalla scheda fornitore).
- **Non** "sistemare" i numeri con rettifiche senza motivo scritto: la nota è obbligatoria apposta.

---
*Prossimo: [VOLUME 8 — Rischi, limiti, debito](VOL-8-rischi-debito.md)*
