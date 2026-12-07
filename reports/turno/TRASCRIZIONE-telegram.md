# Conversazioni Telegram riprodotte (stack locale, bot finto)

Estratte da `before-telefono.json` e `after-telefono.json` (`e2e/measure/turno-paths.spec.ts`, progetto «telefono»): `>` è ciò che scrive o tocca la persona, `<` la risposta del bot; i pulsanti sono fra parentesi quadre. Dati sintetici @example.test, nessun messaggio reale. I collegamenti puntano all'app locale (:3400) e gli identificativi cambiano a ogni corsa.
Conversazioni equivalenti, con ruoli veri e controlli sul database, si rieseguono con `bash scripts/e2e/local.sh whatsapp 23-copertura 24-bozza 25-turno 26-ddt 27-forno 28-turno-intero` (stack locale).

Per rigenerare i json e questa trascrizione serve uno stack locale isolato: su questa macchina lo stack predefinito è stato rimosso, quindi vanno esportate le variabili `BAKERYOS_E2E_HOME`, `E2E_PROJECT_ID`, `E2E_API_PORT`, `E2E_PORT` ed `E2E_ENV_FILE` (nomi, i valori sono della macchina). Poi `bash scripts/e2e/local.sh all` (stack, seed, app dal worktree) e `bash scripts/e2e/local.sh measure after turno-paths.spec.ts --project=telefono`, che riscrive `after-telefono.json` e le schermate `after-*.png`; il «prima» si misura con `measure before` sull'app di `7e26e27`. Ogni conversazione qui sotto è l'elenco `transcript` di un compito, con gli identificativi sostituiti da `<id>`.

## Prima (7e26e27)

### P1a-ricetta-incompleta — errore

```text
> Per domani riesco a fare 60 brioche e 3 crostate?
< Per 60 brioche e 3 crostate gli ingredienti bastano; di burro restano 500 g
In arrivo: 2 kg di burro, consegna attesa domani, martedì 8 dicembre da Fornitore domani E2E (ordine inviato, non ancora ricevuto): non lo conto finché non lo ricevi.
Conto gli ingredienti: forno, personale e orari non li verifico.
   [Salva piano] [Modifica quantità] [Apri nell'app]
```

### P1b-dieci-piu-dieci — errore

```text
> Per domani riesco a fare 10 brioche per il bar e 10 brioche per l'hotel?
< Per 20 brioche gli ingredienti bastano; di burro restano 800 g
In arrivo: 2 kg di burro, consegna attesa domani, martedì 8 dicembre da Fornitore domani E2E (ordine inviato, non ancora ricevuto): non lo conto finché non lo ricevi.
Conto gli ingredienti: forno, personale e orari non li verifico.
   [Salva piano] [Modifica quantità] [Apri nell'app]
```

### P1d-altri-piani — errore

```text
> Per domani riesco a fare 60 brioche e 3 crostate?
< Per 60 brioche e 3 crostate mancano 250 g di burro
Tenendo 60 brioche, con il saldo attuale di burro ci stanno 2 crostate.
In arrivo: 2 kg di burro, consegna attesa domani, martedì 8 dicembre da Fornitore domani E2E (ordine inviato, non ancora ricevuto): non lo conto finché non lo ricevi.
Altri piani aperti (oggi, lunedì 7 dicembre) useranno 600 g di burro: non li ho tolti dal saldo; se li togli, ne mancano 850 g.
Altri piani aperti (oggi, lunedì 7 dicembre) useranno 1 kg di farina 00: non li ho tolti dal saldo.
Altri piani aperti (oggi, lunedì 7 dicembre) useranno 160 g di zucchero: non li ho tolti dal saldo.
Conto gli ingredienti: forno, personale e orari non li verifico.
   [Modifica quantità] [Vedi il calcolo] [Apri nell'app]
```

### P2a-ritiri-chat — giusto

```text
> Ho coperto tutti i ritiri di domani mattina?
< Ritiri di domani, martedì 8 dicembre (5):
• Bar Centrale (prova) alle 07:30: 30 Brioche · confermato
• Hotel Roma (prova) alle 08:00: 24 Brioche · confermato
• Sig.ra Bianchi (prova) alle 08:30: 12 Brioche · confermato
• Sig. Verdi (prova) alle 09:00: 6 Brioche · da confermare
• Caffè Sole (prova) alle 11:00: 10 Brioche · confermato
> Che ritiri ho domani?
< Ritiri di domani, martedì 8 dicembre (5):
• Bar Centrale (prova) alle 07:30: 30 Brioche · confermato
• Hotel Roma (prova) alle 08:00: 24 Brioche · confermato
• Sig.ra Bianchi (prova) alle 08:30: 12 Brioche · confermato
• Sig. Verdi (prova) alle 09:00: 6 Brioche · da confermare
• Caffè Sole (prova) alle 11:00: 10 Brioche · confermato
> Per domani riesco a fare 80 brioche?
< Per domani, martedì 8 dicembre c'è già una bozza: Brioche 3 dosi. Le quantità che mi hai detto sostituiscono quelle del piano o si aggiungono?
   [Sostituiscono] [Si aggiungono]
> [Sostituiscono]
< Per 80 brioche gli ingredienti bastano; di burro restano 200 g
In arrivo: 2 kg di burro, consegna attesa domani, martedì 8 dicembre da Fornitore domani E2E (ordine inviato, non ancora ricevuto): non lo conto finché non lo ricevi.
Conto gli ingredienti: forno, personale e orari non li verifico.
   [Salva piano] [Modifica quantità] [Apri nell'app]
> [Salva piano]
< Piano di domani, martedì 8 dicembre salvato in bozza:
• Brioche · 4 dosi
Apri il piano di domani: http://localhost:3400/production/<id>
```

### P3-app-telegram — giusto

```text
> Per domani riesco a fare 60 brioche e 2 crostate?
< Per 60 brioche e 2 crostate gli ingredienti bastano, ma di burro non resta nulla: servono 1,4 kg e ne hai 1,4 kg
In arrivo: 2 kg di burro, consegna attesa domani, martedì 8 dicembre da Fornitore domani E2E (ordine inviato, non ancora ricevuto): non lo conto finché non lo ricevi.
Conto gli ingredienti: forno, personale e orari non li verifico.
   [Salva piano] [Modifica quantità] [Apri nell'app]
> [Salva piano]
< Piano di domani, martedì 8 dicembre salvato in bozza:
• Brioche · 3 dosi
• Crostata · 2 dosi
Apri il piano di domani: http://localhost:3400/production/<id>
```

### P4a-usa-2-crostate — giusto

```text
> Per domani riesco a fare 60 brioche e 3 crostate?
< Per 60 brioche e 3 crostate mancano 250 g di burro
Tenendo 60 brioche, con il saldo attuale di burro ci stanno 2 crostate.
In arrivo: 2 kg di burro, consegna attesa domani, martedì 8 dicembre da Fornitore domani E2E (ordine inviato, non ancora ricevuto): non lo conto finché non lo ricevi.
Conto gli ingredienti: forno, personale e orari non li verifico.
   [Modifica quantità] [Vedi il calcolo] [Apri nell'app]
> [Modifica quantità]
< Che quantità cambio? Scrivimi solo quella nuova, ad esempio «2 crostate»: giorno e altre righe restano come sono. Tenendo 60 brioche, con il saldo attuale di burro ci stanno 2 crostate.
   [2 crostate]
> [2 crostate]
< Per 60 brioche e 2 crostate gli ingredienti bastano, ma di burro non resta nulla: servono 1,4 kg e ne hai 1,4 kg
In arrivo: 2 kg di burro, consegna attesa domani, martedì 8 dicembre da Fornitore domani E2E (ordine inviato, non ancora ricevuto): non lo conto finché non lo ricevi.
Conto gli ingredienti: forno, personale e orari non li verifico.
   [Salva piano] [Modifica quantità] [Apri nell'app]
> [Salva piano]
< Piano di domani, martedì 8 dicembre salvato in bozza:
• Brioche · 3 dosi
• Crostata · 2 dosi
Apri il piano di domani: http://localhost:3400/production/<id>
```

### P4c-ddt-differenze — non completato

```text
> [foto del DDT]
< Ho ricevuto la foto e la sto leggendo: ti rispondo qui tra poco. Leggerla non esegue nessuna operazione: magazzino, documenti e prezzi cambiano solo dopo il tuo tap di conferma sul riepilogo.
< Ho riconosciuto il DDT n. DDT-2026-1407 di Ingrosso Turno E2E, del 07/12/2026. Ci sono 14 righe da verificare.
Da completare: in 1 riga la quantità non si legge. Te lo chiedo prima di salvare.
Cosa vuoi fare? Puoi anche scrivermi «apri ricevimento» o «aggiungi i prodotti».
In un punto non è chiaro a quale riga appartiene una quantità (riga 11, descrizione): controlla il riepilogo.
   [Merce arrivata] [Archivia DDT] [Confronta ordine]
> [Confronta ordine]
< Riga 6 «Panna fresca»: la quantità non si legge, l'unità sì (kg). Scrivimi solo il numero, ad esempio «5». Le altre 13 righe le tengo come sono.
> 4 kg
< Confrontare DDT n. DDT-2026-1407 · Ingrosso Turno E2E
Data documento: oggi, lunedì 7 dicembre · 14 righe
• Burro: 5 kg
• Farina 00: 25 kg
• Zucchero: 10 kg
• Uova: 6 kg
• Latte intero: 12 l
• Panna fresca: 4 kg
• Lievito di birra: 1 kg
• Sale fino: 2 kg
…e altre 6 righe
Confronto con l'ordine del domenica 6 dicembre: ti dico ordinato, ricevuto e documentato.
Nessun movimento di magazzino: salvo solo il documento.
In un punto non è chiaro a quale riga appartiene una quantità (riga 11, descrizione): controlla il riepilogo.
   [Confronta DDT] [Correggi] [Annulla]
> [Confronta DDT]
< DDT n. DDT-2026-1407 di Ingrosso Turno E2E salvato: 14 righe, file allegato.
DDT n. DDT-2026-1407: 1 differenza da guardare.
• Differenza quantità: Mandorle pelate: consegnato in totale più dell'ordinato.
· Burro: sui DDT 5 kg, a magazzino risultano ricevuti 0 kg. Registra l'arrivo e il confronto si aggiorna.
· Farina 00: sui DDT 25 kg, a magazzino risultano ricevuti 0 kg. Registra l'arrivo e il confronto si aggiorna.
· Zucchero: sui DDT 10 kg, a magazzino risultano ricevuti 0 kg. Registra l'arrivo e il confronto si aggiorna.
· Uova: sui DDT 6 kg, a magazzino risultano ricevuti 0 kg. Registra l'arrivo e il confronto si aggiorna.
Nessun movimento di magazzino.
```

### P4d-sfornata — non completato

```text
> Ne sono uscite 54 invece di 60
< Di quale prodotto? Riscrivimelo con il nome, ad esempio «ho sfornato 92 brioche su 100 previste».
```

### P5-forno — non completato

```text
> Riesco a consegnare le brioche di domani per le 7:30?
< Non ho capito cosa fare. Da qui puoi, ad esempio:
• «domani 40 brioche e 2 infornate di crostata»
• «ho sfornato 24 cornetti»
• «quanto burro mi resta?»
• «che ricette posso fare con quello che ho?» · «che cosa mi manca per la crostata?»
• «prepara l'ordine per Bianchi, 10 kg di burro»
• «sono arrivati 8 kg di burro»
• «ho contato 8 kg di mandorle»
• una foto del DDT, un vocale, una ricetta da importare
```

## Dopo

### P1a-ricetta-incompleta — giusto

```text
> Per domani riesco a fare 60 brioche e 3 crostate?
< Per 60 brioche e 3 crostate non posso dire se gli ingredienti bastano: la ricetta Crostata non ha ingredienti registrati
Per la parte nota, 60 brioche, gli ingredienti bastano; di burro restano 500 g.
Completa la ricetta Crostata: http://localhost:3400/recipes/<id>/edit
Ritiri di domani, martedì 8 dicembre: 82 brioche prenotate; con 60 ne mancano 22 dai ritiri delle 08:30 in poi.
In arrivo: 2 kg di burro, consegna attesa domani, martedì 8 dicembre da Fornitore domani E2E (ordine inviato, non ancora ricevuto): non lo conto finché non lo ricevi.
Ho già tolto dal saldo di farina 00 i 10 kg che userà prima il piano di oggi, lunedì 7 dicembre.
Ho già tolto dal saldo di zucchero i 8 kg che userà prima il piano di oggi, lunedì 7 dicembre.
Conto gli ingredienti: forno, personale e orari non li verifico.
   [Salva piano] [Modifica quantità] [Apri nell'app]
> [Apri nell'app]
< Apri la simulazione nell'app, con le stesse quantità: http://localhost:3400/production/simula?proposta=<id>
Se cambi una quantità lì, i pulsanti di questa chat non valgono più: conta l'ultima versione.
```

### P1b-dieci-piu-dieci — giusto

```text
> Per domani riesco a fare 10 brioche per il bar e 10 brioche per l'hotel?
< Per 20 brioche gli ingredienti bastano; di burro restano 1,1 kg
Ritiri di domani, martedì 8 dicembre: 82 brioche prenotate; con 20 ne mancano 62 dai ritiri delle 07:30 in poi.
In arrivo: 2 kg di burro, consegna attesa domani, martedì 8 dicembre da Fornitore domani E2E (ordine inviato, non ancora ricevuto): non lo conto finché non lo ricevi.
Ho già tolto dal saldo di farina 00 i 10 kg che userà prima il piano di oggi, lunedì 7 dicembre.
Ho già tolto dal saldo di zucchero i 8 kg che userà prima il piano di oggi, lunedì 7 dicembre.
Conto gli ingredienti: forno, personale e orari non li verifico.
   [Salva piano] [Modifica quantità] [Apri nell'app]
> [Salva piano]
< Piano di domani, martedì 8 dicembre salvato in bozza:
• Brioche · 1 dose → 20 brioche
Ritiri di domani, martedì 8 dicembre: 82 brioche prenotate; con 20 ne mancano 62 dai ritiri delle 07:30 in poi.
Le prenotazioni restano come sono: pronte e ritirate si segnano al banco.
Apri il piano di domani: http://localhost:3400/production/<id>
```

### P1c-unita — giusto

```text
> Per domani riesco a fare 60 brioche e 3 crostate?
< Per 60 brioche e 3 crostate mancano 250 g di burro
Ritiri di domani, martedì 8 dicembre: 82 brioche prenotate; con 60 ne mancano 22 dai ritiri delle 08:30 in poi.
Tenendo 60 brioche, con il saldo attuale di burro ci stanno 2 crostate.
In arrivo: 2 kg di burro, consegna attesa domani, martedì 8 dicembre da Fornitore domani E2E (ordine inviato, non ancora ricevuto): non lo conto finché non lo ricevi.
Ho già tolto dal saldo di farina 00 i 10 kg che userà prima il piano di oggi, lunedì 7 dicembre.
Ho già tolto dal saldo di zucchero i 8 kg che userà prima il piano di oggi, lunedì 7 dicembre.
Conto gli ingredienti: forno, personale e orari non li verifico.
   [Usa 2 crostate] [Vedi il calcolo] [Apri nell'app]
> [Vedi il calcolo]
< Calcolo per domani, martedì 8 dicembre:
• Brioche: 60 brioche = 3 dosi da 20
• Crostata: 3 crostate = 3 dosi da 1 (24 porzioni)
Burro: 3 dosi × 300 g + 3 dosi × 250 g = 1,65 kg; in magazzino 1,4 kg → mancano 250 g
Farina 00: 3 dosi × 500 g + 3 dosi × 400 g = 2,7 kg; in magazzino 50 kg, meno 10 kg per il piano di oggi, lunedì 7 dicembre: basta
Zucchero: 3 dosi × 80 g + 3 dosi × 200 g = 840 g; in magazzino 20 kg, meno 8 kg per il piano di oggi, lunedì 7 dicembre: basta
In arrivo: 2 kg di burro, consegna attesa domani, martedì 8 dicembre da Fornitore domani E2E (ordine inviato, non ancora ricevuto): non lo conto finché non lo ricevi.
Conto i saldi registrati: i lotti scaduti sono indicati a parte.
Ho già tolto dal saldo di farina 00 i 10 kg che userà prima il piano di oggi, lunedì 7 dicembre.
Ho già tolto dal saldo di zucchero i 8 kg che userà prima il piano di oggi, lunedì 7 dicembre.
Conto gli ingredienti: forno, personale e orari non li verifico.
Restano da coprire 250 g di burro.
   [Salva in bozza] [Modifica quantità] [Apri nell'app]
> [Salva in bozza]
< Piano di domani, martedì 8 dicembre salvato in bozza:
• Brioche · 3 dosi → 60 brioche
• Crostata · 3 dosi → 3 crostate (24 porzioni)
Restano da coprire 250 g di burro: il magazzino non si muove e nessun ordine è stato preparato. Se vuoi, dal piano prepari un ordine in bozza; inviarlo è un passo a parte.
Ritiri di domani, martedì 8 dicembre: 82 brioche prenotate; con 60 ne mancano 22 dai ritiri delle 08:30 in poi.
Le prenotazioni restano come sono: pronte e ritirate si segnano al banco.
Apri il piano di domani: http://localhost:3400/production/<id>
```

### P1d-altri-piani — giusto

```text
> Per domani riesco a fare 60 brioche e 3 crostate?
< Per 60 brioche e 3 crostate mancano 850 g di burro, contando i 600 g che userà prima il piano di oggi, lunedì 7 dicembre (senza quel piano ne mancherebbero 250 g)
Ritiri di domani, martedì 8 dicembre: 82 brioche prenotate; con 60 ne mancano 22 dai ritiri delle 08:30 in poi.
Tenendo 60 brioche, con il saldo di burro che resta dopo il piano di oggi, lunedì 7 dicembre crostate non ci stanno.
In arrivo: 2 kg di burro, consegna attesa domani, martedì 8 dicembre da Fornitore domani E2E (ordine inviato, non ancora ricevuto): non lo conto finché non lo ricevi.
Ho già tolto dal saldo di farina 00 i 1 kg che userà prima il piano di oggi, lunedì 7 dicembre.
Ho già tolto dal saldo di zucchero i 160 g che userà prima il piano di oggi, lunedì 7 dicembre.
Conto gli ingredienti: forno, personale e orari non li verifico.
   [Modifica quantità] [Vedi il calcolo] [Apri nell'app]
```

### P2a-ritiri-chat — giusto

```text
> Ho coperto tutti i ritiri di domani mattina?
< Ritiri di domani, martedì 8 dicembre, fino alle 12: non tutti coperti dal piano.
Brioche: 82 prenotate, 60 nel piano (3 dosi da 20). Restano da pianificare 22 brioche.
• 07:30 Bar Centrale (prova) 30 · coperto
• 08:00 Hotel Roma (prova) 24 · coperto
• 08:30 Sig.ra Bianchi (prova) 12 · ne mancano 6
• 09:00 Sig. Verdi (prova) 6, da confermare · ne mancano 6
• 11:00 Caffè Sole (prova) 10 · ne mancano 10
Pianificate 60 · prodotte 0 · destinate ai ritiri 82 (6 da confermare) · pronte 0 · ritirate 0.
Non contata: 1 prenotazione annullata (Sig. Neri (prova), 20).
Un piano salvato non rende pronte le prenotazioni: si segnano pronte al banco. I ritiri parziali non si registrano.
Gli stessi ritiri nell'app: http://localhost:3400/inventory/ritiri?data=2026-12-08&fino=12:00
   [Simula 2 dosi in più]
> [Simula 2 dosi in più]
< Per 100 brioche mancano 100 g di burro
Ritiri di domani, martedì 8 dicembre: 82 brioche prenotate, coperte; con 100 ne restano 18 che puoi destinare al banco.
Con il saldo attuale di burro ci stanno 80 brioche.
In arrivo: 2 kg di burro, consegna attesa domani, martedì 8 dicembre da Fornitore domani E2E (ordine inviato, non ancora ricevuto): non lo conto finché non lo ricevi.
Conto gli ingredienti: forno, personale e orari non li verifico.
   [Usa 80 brioche] [Vedi il calcolo] [Apri nell'app]
> [Vedi il calcolo]
< Calcolo per domani, martedì 8 dicembre:
• Brioche: 100 brioche = 5 dosi da 20 (nel piano: 3 dosi)
Burro: 5 dosi × 300 g = 1,5 kg; in magazzino 1,4 kg → mancano 100 g
Farina 00: 5 dosi × 500 g = 2,5 kg; in magazzino 50 kg: basta
Zucchero: 5 dosi × 80 g = 400 g; in magazzino 20 kg: basta
In arrivo: 2 kg di burro, consegna attesa domani, martedì 8 dicembre da Fornitore domani E2E (ordine inviato, non ancora ricevuto): non lo conto finché non lo ricevi.
Conto i saldi registrati: i lotti scaduti sono indicati a parte.
Conto gli ingredienti: forno, personale e orari non li verifico.
Restano da coprire 100 g di burro.
   [Salva in bozza] [Modifica quantità] [Apri nell'app]
> [Salva in bozza]
< Piano di domani, martedì 8 dicembre salvato in bozza:
• Brioche · 5 dosi → 100 brioche
Restano da coprire 100 g di burro: il magazzino non si muove e nessun ordine è stato preparato. Se vuoi, dal piano prepari un ordine in bozza; inviarlo è un passo a parte.
Ritiri di domani, martedì 8 dicembre: 82 brioche prenotate, coperte; con 100 ne restano 18 che puoi destinare al banco.
Le prenotazioni restano come sono: pronte e ritirate si segnano al banco.
Apri il piano di domani: http://localhost:3400/production/<id>
```

### P2c-ritiri-accettazione — giusto

```text
> Ho coperto tutti i ritiri di domani mattina?
< Ritiri di domani, martedì 8 dicembre, fino alle 12: non tutti coperti dal piano.
Brioche: 72 prenotate, 60 nel piano (3 dosi da 20). Restano da pianificare 12 brioche.
• 07:30 Bar Centrale (prova) 30 · coperto
• 08:00 Hotel Roma (prova) 24 · coperto
• 08:30 Sig.ra Bianchi (prova) 12 · ne mancano 6
• 09:00 Sig. Verdi (prova) 6, da confermare · ne mancano 6
Pianificate 60 · prodotte 0 · destinate ai ritiri 72 (6 da confermare) · pronte 0 · ritirate 0.
Non contata: 1 prenotazione annullata (Sig. Neri (prova), 20).
Un piano salvato non rende pronte le prenotazioni: si segnano pronte al banco. I ritiri parziali non si registrano.
Gli stessi ritiri nell'app: http://localhost:3400/inventory/ritiri?data=2026-12-08&fino=12:00
   [Simula 1 dose in più]
> [Simula 1 dose in più]
< Per 80 brioche gli ingredienti bastano; di burro restano 200 g
Ritiri di domani, martedì 8 dicembre: 72 brioche prenotate, coperte; con 80 ne restano 8 che puoi destinare al banco.
In arrivo: 2 kg di burro, consegna attesa domani, martedì 8 dicembre da Fornitore domani E2E (ordine inviato, non ancora ricevuto): non lo conto finché non lo ricevi.
Conto gli ingredienti: forno, personale e orari non li verifico.
   [Salva piano] [Modifica quantità] [Apri nell'app]
> [Salva piano]
< Piano di domani, martedì 8 dicembre salvato in bozza:
• Brioche · 4 dosi → 80 brioche
Ritiri di domani, martedì 8 dicembre: 72 brioche prenotate, coperte; con 80 ne restano 8 che puoi destinare al banco.
Le prenotazioni restano come sono: pronte e ritirate si segnano al banco.
Apri il piano di domani: http://localhost:3400/production/<id>
```

### P3-app-telegram — giusto

```text
> riprendi
< Riprendo la simulazione per domani, martedì 8 dicembre, aperta nell'app: l'ho rifatta con saldo, piano e arrivi di adesso.
< Per 60 brioche e 2 crostate gli ingredienti bastano, ma di burro non resta nulla: servono 1,4 kg e ne hai 1,4 kg
Ritiri di domani, martedì 8 dicembre: 82 brioche prenotate; con 60 ne mancano 22 dai ritiri delle 08:30 in poi.
In arrivo: 2 kg di burro, consegna attesa domani, martedì 8 dicembre da Fornitore domani E2E (ordine inviato, non ancora ricevuto): non lo conto finché non lo ricevi.
Conto gli ingredienti: forno, personale e orari non li verifico.
   [Salva piano] [Modifica quantità] [Apri nell'app]
> [Salva piano]
< Piano di domani, martedì 8 dicembre salvato in bozza:
• Brioche · 3 dosi → 60 brioche
• Crostata · 2 dosi → 2 crostate (16 porzioni)
Ritiri di domani, martedì 8 dicembre: 82 brioche prenotate; con 60 ne mancano 22 dai ritiri delle 08:30 in poi.
Le prenotazioni restano come sono: pronte e ritirate si segnano al banco.
Apri il piano di domani: http://localhost:3400/production/<id>
```

### P3b-link-dopo-login — giusto

```text
> Per domani riesco a fare 60 brioche e 3 crostate?
< Per 60 brioche e 3 crostate mancano 250 g di burro
Ritiri di domani, martedì 8 dicembre: 82 brioche prenotate; con 60 ne mancano 22 dai ritiri delle 08:30 in poi.
Tenendo 60 brioche, con il saldo attuale di burro ci stanno 2 crostate.
In arrivo: 2 kg di burro, consegna attesa domani, martedì 8 dicembre da Fornitore domani E2E (ordine inviato, non ancora ricevuto): non lo conto finché non lo ricevi.
Conto gli ingredienti: forno, personale e orari non li verifico.
   [Usa 2 crostate] [Vedi il calcolo] [Apri nell'app]
> [Apri nell'app]
< Apri la simulazione nell'app, con le stesse quantità: http://localhost:3400/production/simula?proposta=<id>
Se cambi una quantità lì, i pulsanti di questa chat non valgono più: conta l'ultima versione.
```

### P4a-usa-2-crostate — giusto

```text
> Per domani riesco a fare 60 brioche e 3 crostate?
< Per 60 brioche e 3 crostate mancano 250 g di burro
Ritiri di domani, martedì 8 dicembre: 82 brioche prenotate; con 60 ne mancano 22 dai ritiri delle 08:30 in poi.
Tenendo 60 brioche, con il saldo attuale di burro ci stanno 2 crostate.
In arrivo: 2 kg di burro, consegna attesa domani, martedì 8 dicembre da Fornitore domani E2E (ordine inviato, non ancora ricevuto): non lo conto finché non lo ricevi.
Conto gli ingredienti: forno, personale e orari non li verifico.
   [Usa 2 crostate] [Vedi il calcolo] [Apri nell'app]
> [Usa 2 crostate]
< Per 60 brioche e 2 crostate gli ingredienti bastano, ma di burro non resta nulla: servono 1,4 kg e ne hai 1,4 kg
Ritiri di domani, martedì 8 dicembre: 82 brioche prenotate; con 60 ne mancano 22 dai ritiri delle 08:30 in poi.
In arrivo: 2 kg di burro, consegna attesa domani, martedì 8 dicembre da Fornitore domani E2E (ordine inviato, non ancora ricevuto): non lo conto finché non lo ricevi.
Conto gli ingredienti: forno, personale e orari non li verifico.
   [Salva piano] [Modifica quantità] [Apri nell'app]
> [Salva piano]
< Piano di domani, martedì 8 dicembre salvato in bozza:
• Brioche · 3 dosi → 60 brioche
• Crostata · 2 dosi → 2 crostate (16 porzioni)
Ritiri di domani, martedì 8 dicembre: 82 brioche prenotate; con 60 ne mancano 22 dai ritiri delle 08:30 in poi.
Le prenotazioni restano come sono: pronte e ritirate si segnano al banco.
Apri il piano di domani: http://localhost:3400/production/<id>
```

### P4b-salva-in-bozza — giusto

```text
> Per domani riesco a fare 60 brioche e 3 crostate?
< Per 60 brioche e 3 crostate mancano 250 g di burro
Ritiri di domani, martedì 8 dicembre: 82 brioche prenotate; con 60 ne mancano 22 dai ritiri delle 08:30 in poi.
Tenendo 60 brioche, con il saldo attuale di burro ci stanno 2 crostate.
In arrivo: 2 kg di burro, consegna attesa domani, martedì 8 dicembre da Fornitore domani E2E (ordine inviato, non ancora ricevuto): non lo conto finché non lo ricevi.
Conto gli ingredienti: forno, personale e orari non li verifico.
   [Usa 2 crostate] [Vedi il calcolo] [Apri nell'app]
> [Vedi il calcolo]
< Calcolo per domani, martedì 8 dicembre:
• Brioche: 60 brioche = 3 dosi da 20
• Crostata: 3 crostate = 3 dosi da 1 (24 porzioni)
Burro: 3 dosi × 300 g + 3 dosi × 250 g = 1,65 kg; in magazzino 1,4 kg → mancano 250 g
Farina 00: 3 dosi × 500 g + 3 dosi × 400 g = 2,7 kg; in magazzino 50 kg: basta
Zucchero: 3 dosi × 80 g + 3 dosi × 200 g = 840 g; in magazzino 20 kg: basta
In arrivo: 2 kg di burro, consegna attesa domani, martedì 8 dicembre da Fornitore domani E2E (ordine inviato, non ancora ricevuto): non lo conto finché non lo ricevi.
Conto i saldi registrati: i lotti scaduti sono indicati a parte.
Conto gli ingredienti: forno, personale e orari non li verifico.
Restano da coprire 250 g di burro.
   [Salva in bozza] [Modifica quantità] [Apri nell'app]
> [Salva in bozza]
< Piano di domani, martedì 8 dicembre salvato in bozza:
• Brioche · 3 dosi → 60 brioche
• Crostata · 3 dosi → 3 crostate (24 porzioni)
Restano da coprire 250 g di burro: il magazzino non si muove e nessun ordine è stato preparato. Se vuoi, dal piano prepari un ordine in bozza; inviarlo è un passo a parte.
Ritiri di domani, martedì 8 dicembre: 82 brioche prenotate; con 60 ne mancano 22 dai ritiri delle 08:30 in poi.
Le prenotazioni restano come sono: pronte e ritirate si segnano al banco.
Apri il piano di domani: http://localhost:3400/production/<id>
```

### P4c-ddt-differenze — giusto

```text
> [foto del DDT]
< Ho ricevuto la foto e la sto leggendo: ti rispondo qui tra poco. Leggerla non esegue nessuna operazione: magazzino, documenti e prezzi cambiano solo dopo il tuo tap di conferma sul riepilogo.
< Ho riconosciuto il DDT n. DDT-2026-1407 di Ingrosso Turno E2E, del 07/12/2026. Ci sono 14 righe da verificare.
Da completare: in 1 riga la quantità non si legge. Te lo chiedo prima di salvare.
Cosa vuoi fare? Puoi anche scrivermi «apri ricevimento» o «aggiungi i prodotti».
In un punto non è chiaro a quale riga appartiene una quantità (riga 11, descrizione): controlla il riepilogo.
   [Merce arrivata] [Archivia DDT] [Confronta ordine]
> apri ricevimento
< Aprire il ricevimento da DDT n. DDT-2026-1407 · Ingrosso Turno E2E
Ordine del domenica 6 dicembre · DDT di 14 righe: 12 come l'ordine, 2 da guardare.
• Mandorle pelate: la lettura non è sicura che 2,5 kg sia di questa riga: verifica la quantità; sul DDT 2,5 kg, ordinati 2 kg
• Panna fresca: la quantità sul DDT non si legge: scrivi quella arrivata
Allego la foto del DDT; per ogni riga resta ciò che riporta il documento.
Nessun carico a magazzino: la foto del DDT non è merce arrivata. Le differenze le controlli nell'app, con la foto; ciò che è arrivato lo confermi tu.
In un punto non è chiaro a quale riga appartiene una quantità (riga 11, descrizione): controlla il riepilogo.
   [Apri ricevimento] [Correggi] [Annulla]
> [Apri ricevimento]
< Ricevimento aperto per Ingrosso Turno E2E: 14 righe, foto del DDT allegata.
Nessun movimento di magazzino: la foto del DDT non è merce arrivata.
Da guardare (2): Mandorle pelate — la lettura non è sicura che 2,5 kg sia di questa riga: verifica la quantità; sul DDT 2,5 kg, ordinati 2 kg · Panna fresca — la quantità sul DDT non si legge: scrivi quella arrivata.
Come sul DDT (12): nell'app le confermi con un tocco, dopo averle controllate.
Apri la prima differenza: http://localhost:3400/receipts/<id>?differenze=1
```

### P4c-ddt-oltre-ordine — decisione umana

```text
> [foto del DDT] «apri il ricevimento»
< Ho ricevuto la foto e la sto leggendo: ti rispondo qui tra poco. Leggerla non esegue nessuna operazione: magazzino, documenti e prezzi cambiano solo dopo il tuo tap di conferma sul riepilogo.
< Aprire il ricevimento da DDT n. DDT-2026-1407 · Ingrosso Turno E2E
Ordine del domenica 6 dicembre · DDT di 14 righe: 12 come l'ordine, 2 da guardare.
• Mandorle pelate: la lettura non è sicura che 2,5 kg sia di questa riga: verifica la quantità; sul DDT 2,5 kg, ordinati 2 kg
• Panna fresca: la quantità sul DDT non si legge: scrivi quella arrivata
Allego la foto del DDT; per ogni riga resta ciò che riporta il documento.
Nessun carico a magazzino: la foto del DDT non è merce arrivata. Le differenze le controlli nell'app, con la foto; ciò che è arrivato lo confermi tu.
In un punto non è chiaro a quale riga appartiene una quantità (riga 11, descrizione): controlla il riepilogo.
   [Apri ricevimento] [Correggi] [Annulla]
> [Apri ricevimento]
< Ricevimento aperto per Ingrosso Turno E2E: 14 righe, foto del DDT allegata.
Nessun movimento di magazzino: la foto del DDT non è merce arrivata.
Da guardare (2): Mandorle pelate — la lettura non è sicura che 2,5 kg sia di questa riga: verifica la quantità; sul DDT 2,5 kg, ordinati 2 kg · Panna fresca — la quantità sul DDT non si legge: scrivi quella arrivata.
Come sul DDT (12): nell'app le confermi con un tocco, dopo averle controllate.
Apri la prima differenza: http://localhost:3400/receipts/<id>?differenze=1
```

### P4d-sfornata — giusto

```text
> Ne sono uscite 54 invece di 60
< Sfornata di oggi: Brioche, 3 dosi del piano
• Brioche · 3 dosi · ottenuti 54 su 60 previsti: a banco carico 54
Gli ingredienti li scalo per le dosi intere, come da ricetta (è un calcolo): la resa diversa non cambia il consumo. Se hai fatto meno dosi, correggi il numero.
Il piano di oggi prevede 3 dosi di Brioche: queste le conto fra quelle, non in più. Il piano per questa ricetta sarà fatto.
Nessun ritiro di brioche prenotato per oggi: i 54 pezzi vanno tutti a banco.
   [Registra 3 dosi] [Annulla]
> [Registra 3 dosi]
< Produzione registrata:
• Brioche · 3 dosi — Scarico registrato: 3 ingredienti scalati · 54 pz a banco · ottenuti 54 su 60 previsti (ingredienti scalati per le infornate intere, come da ricetta) · contate fra le 3 del piano: il piano per questa ricetta è fatto.
Piano di oggi, Oggi e Banco leggono questa registrazione: nessuna prenotazione è cambiata.
Apri il piano di oggi: http://localhost:3400/production/<id>
Apri il banco: http://localhost:3400/banco
```

### P4d-sfornata-ritiri — giusto

```text
> Ne sono uscite 54 invece di 60
< Sfornata di oggi: Brioche, 3 dosi del piano
• Brioche · 3 dosi · ottenuti 54 su 60 previsti: a banco carico 54
Gli ingredienti li scalo per le dosi intere, come da ricetta (è un calcolo): la resa diversa non cambia il consumo. Se hai fatto meno dosi, correggi il numero.
Il piano di oggi prevede 3 dosi di Brioche: queste le conto fra quelle, non in più. Il piano per questa ricetta sarà fatto.
Ritiri di oggi, lunedì 7 dicembre: 72 brioche prenotate; con 54 ne mancano 18 dai ritiri delle 08:30 in poi.
Le prenotazioni restano come sono: i 18 pezzi che mancano li assegni tu, nessun cliente viene tolto da solo.
   [Registra 3 dosi] [Annulla]
> [Registra 3 dosi]
< Produzione registrata:
• Brioche · 3 dosi — Scarico registrato: 3 ingredienti scalati · 54 pz a banco · ottenuti 54 su 60 previsti (ingredienti scalati per le infornate intere, come da ricetta) · contate fra le 3 del piano: il piano per questa ricetta è fatto.
Piano di oggi, Oggi e Banco leggono questa registrazione: nessuna prenotazione è cambiata.
Apri il piano di oggi: http://localhost:3400/production/<id>
Apri il banco: http://localhost:3400/banco
```

### P5-forno — giusto

```text
> Riesco a consegnare le brioche di domani per le 7:30?
< Brioche per le 7:30 di domani, martedì 8 dicembre: 60 pezzi, dal piano di domani, martedì 8 dicembre (3 dosi).
Ingredienti: per 60 brioche gli ingredienti bastano; di burro restano 500 g.
Orario: sì, se inizi la preparazione entro le 3:09 di domani, martedì 8 dicembre.
• 3 infornate da 20 pezzi; il forno ne cuoce 2 insieme: 2 giri di forno da 18 min, 5:54–6:12 e 6:12–6:30.
• A ritroso: cottura dalle 5:54, riposo o lievitazione 2 h dalle 3:54, preparazione 45 min dalle 3:09.
• Forno già occupato dalle 6:30 alle 7:15 (Pane (prova)).
• Le infornate finiscono alle 6:30, prima dell'occupazione: l'avvio anticipa di 1 h.
Semilavorati: il gestionale non registra se sono già pronti, conto la preparazione intera.
È una simulazione: non prenoto il forno e non prometto la consegna al cliente.
```

### P5-forno-dato-mancante — giusto

```text
> Riesco a consegnare le brioche di domani per le 7:30?
< Per rispondere mi manca un dato: riposo o lievitazione. Quanto dura il riposo o la lievitazione di brioche prima di infornare? Scrivimi i minuti (0 se non c'è). Vale solo per questa simulazione: dopo ti chiedo se salvarlo per i prossimi lavori.
> 2 ore
< Brioche per le 7:30 di domani, martedì 8 dicembre: 60 pezzi, dal piano di domani, martedì 8 dicembre (3 dosi).
Ingredienti: per 60 brioche gli ingredienti bastano; di burro restano 500 g.
Orario: sì, se inizi la preparazione entro le 4:09 di domani, martedì 8 dicembre.
• 3 infornate da 20 pezzi; il forno ne cuoce 2 insieme: 2 giri di forno da 18 min, 6:54–7:12 e 7:12–7:30.
• A ritroso: cottura dalle 6:54, riposo o lievitazione 2 h dalle 4:54, preparazione 45 min dalle 4:09.
• Detto ora, solo per questa simulazione: riposo o lievitazione 2 h.
Semilavorati: il gestionale non registra se sono già pronti, conto la preparazione intera.
È una simulazione: non prenoto il forno e non prometto la consegna al cliente.
   [Salva per il futuro]
> [Salva per il futuro]
< Salvo per Brioche, per i prossimi lavori
• riposo o lievitazione 2 h (finora: non dichiarato)
Vale per le prossime domande sul forno. Non prenoto il forno e non cambio piani né prenotazioni.
   [Salva] [Correggi] [Annulla]
> [Salva]
< Salvato per Brioche: riposo o lievitazione 2 h.
Dalla prossima domanda sul forno lo uso senza chiedertelo.
```

### P5-forno-giorno-prima — giusto

```text
> Riesco a consegnare 60 brioche dopodomani per le 7:30?
< Brioche per le 7:30 del mercoledì 9 dicembre: 60 pezzi, come mi hai scritto.
Ingredienti: per 60 brioche mancano 400 g di burro, contando i 900 g che userà prima il piano di domani, martedì 8 dicembre (senza quel piano basterebbe).
Orario: sì, se inizi la preparazione entro le 20:09 di domani, martedì 8 dicembre: il giorno prima del ritiro.
• 3 infornate da 20 pezzi; il forno ne cuoce 2 insieme: 2 giri di forno da 18 min, 6:54–7:12 e 7:12–7:30.
• A ritroso: cottura dalle 6:54, riposo o lievitazione 10 h dalle 20:54 di domani, martedì 8 dicembre, preparazione 45 min dalle 20:09 di domani, martedì 8 dicembre.
Semilavorati: il gestionale non registra se sono già pronti, conto la preparazione intera.
È una simulazione: non prenoto il forno e non prometto la consegna al cliente.
```

### P5-forno-orario-superato — decisione umana

```text
> Riesco a consegnare 30 brioche per le 18:45?
< Brioche per le 18:45 di oggi, lunedì 7 dicembre: 30 pezzi, come mi hai scritto.
Ingredienti: per 30 brioche gli ingredienti bastano; di burro restano 800 g.
Orario: no. Per le 18:45 la preparazione doveva iniziare entro le 15:42 di oggi, lunedì 7 dicembre.
Prima alternativa calcolabile: iniziando adesso, l'ultima infornata esce alle 19:47 di oggi, lunedì 7 dicembre.
• 2 infornate da 20 pezzi, l'ultima da 10; il forno ne cuoce 2 insieme: 1 giro di forno da 18 min, 18:27–18:45.
• A ritroso: cottura dalle 18:27, riposo o lievitazione 2 h dalle 16:27, preparazione 45 min dalle 15:42.
Semilavorati: il gestionale non registra se sono già pronti, conto la preparazione intera.
È una simulazione: non prenoto il forno e non prometto la consegna al cliente.
```

### TURNO-intero — giusto

```text
> Ho coperto tutti i ritiri di domani mattina?
< Ritiri di domani, martedì 8 dicembre, fino alle 12: non tutti coperti dal piano.
Brioche: 72 prenotate, 60 nel piano (3 dosi da 20). Restano da pianificare 12 brioche.
• 07:30 Bar Centrale (prova) 30 · coperto
• 08:00 Hotel Roma (prova) 24 · coperto
• 08:30 Sig.ra Bianchi (prova) 12 · ne mancano 6
• 09:00 Sig. Verdi (prova) 6, da confermare · ne mancano 6
Pianificate 60 · prodotte 0 · destinate ai ritiri 72 (6 da confermare) · pronte 0 · ritirate 0.
Non contata: 1 prenotazione annullata (Sig. Neri (prova), 20).
Un piano salvato non rende pronte le prenotazioni: si segnano pronte al banco. I ritiri parziali non si registrano.
Gli stessi ritiri nell'app: http://localhost:3400/inventory/ritiri?data=2026-12-08&fino=12:00
   [Simula 1 dose in più]
> [Simula 1 dose in più]
< Per 80 brioche gli ingredienti bastano; di burro restano 200 g
Ritiri di domani, martedì 8 dicembre: 72 brioche prenotate, coperte; con 80 ne restano 8 che puoi destinare al banco.
In arrivo: 2 kg di burro, consegna attesa domani, martedì 8 dicembre da Fornitore domani E2E (ordine inviato, non ancora ricevuto): non lo conto finché non lo ricevi.
Conto gli ingredienti: forno, personale e orari non li verifico.
   [Salva piano] [Modifica quantità] [Apri nell'app]
> [Salva piano]
< Piano di domani, martedì 8 dicembre salvato in bozza:
• Brioche · 4 dosi → 80 brioche
Ritiri di domani, martedì 8 dicembre: 72 brioche prenotate, coperte; con 80 ne restano 8 che puoi destinare al banco.
Le prenotazioni restano come sono: pronte e ritirate si segnano al banco.
Apri il piano di domani: http://localhost:3400/production/<id>
> Riesco a consegnare le brioche di domani per le 7:30?
< Brioche per le 7:30 di domani, martedì 8 dicembre: 80 pezzi, dal piano di domani, martedì 8 dicembre (4 dosi).
Ingredienti: per 80 brioche gli ingredienti bastano; di burro restano 200 g.
Orario: sì, se inizi la preparazione entro le 3:09 di domani, martedì 8 dicembre.
• 4 infornate da 20 pezzi; il forno ne cuoce 2 insieme: 2 giri di forno da 18 min, 5:54–6:12 e 6:12–6:30.
• A ritroso: cottura dalle 5:54, riposo o lievitazione 2 h dalle 3:54, preparazione 45 min dalle 3:09.
• Forno già occupato dalle 6:30 alle 7:15 (Pane (prova)).
• Le infornate finiscono alle 6:30, prima dell'occupazione: l'avvio anticipa di 1 h.
Semilavorati: il gestionale non registra se sono già pronti, conto la preparazione intera.
È una simulazione: non prenoto il forno e non prometto la consegna al cliente.
```

Nell'app, fra un messaggio e l'altro (dalle note della misura; schermate `after-TURNO-intero-banco-ritiri-prima.png`, `after-TURNO-intero-laboratorio-sfornata.png`, `after-TURNO-intero-banco-ritiri-dopo.png`):

- Banco, prima: Copertura dal piano Mattina, fino alle 12 Tutto il giorno Ritiri di domani, martedì 8 dicembre, fino alle 12: non tutti coperti dal piano. Brioche: 72 prenotate, 60 nel piano (3 dosi da 20). Restano da pianificare 12 brioche. 07:30 Bar Centrale (prova) 30 coperto 08:00 Hotel Roma (prova) 24 coperto 08:30 Sig.ra Bianchi (prova) 12 ne mancano 6 09:00 Sig. Verdi (prova) 6 (da confermare) ne mancano 6 Piani…
- Laboratorio: piano completed, dosi 4 su 4, a banco +70 (movimenti del piano: 70)
- Banco, dopo: Copertura dal piano Mattina, fino alle 12 Tutto il giorno Ritiri di domani, martedì 8 dicembre, fino alle 12: non tutti coperti dal piano. Brioche: 72 prenotate, 80 nel piano (4 dosi da 20), 70 già sfornate. Ne mancano 2. 07:30 Bar Centrale (prova) 30 coperto 08:00 Hotel Roma (prova) 24 coperto 08:30 Sig.ra Bianchi (prova) 12 coperto 09:00 Sig. Verdi (prova) 6 (da confermare) ne mancano 2 Pianificate 80…
