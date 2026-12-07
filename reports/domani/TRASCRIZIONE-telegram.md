# Conversazioni Telegram riprodotte (stack locale, bot finto)

Generato da `e2e/measure/domani-paths.spec.ts` (modalità «dopo»): `>` è ciò che scrive o tocca il titolare, `<` la risposta del bot; i pulsanti sono fra parentesi quadre. Dati sintetici, nessun messaggio reale.

## T1-chat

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

## T3-chat-app

```text
> Per domani riesco a fare 60 brioche e 3 crostate?
< Per 60 brioche e 3 crostate mancano 250 g di burro
Tenendo 60 brioche, con il saldo attuale di burro ci stanno 2 crostate.
In arrivo: 2 kg di burro, consegna attesa domani, martedì 8 dicembre da Fornitore domani E2E (ordine inviato, non ancora ricevuto): non lo conto finché non lo ricevi.
Conto gli ingredienti: forno, personale e orari non li verifico.
   [Modifica quantità] [Vedi il calcolo] [Apri nell'app]
> [Apri nell'app]
< Apri la simulazione nell'app, con le stesse quantità: http://localhost:3400/production/simula?proposta=<id>
Se cambi una quantità lì, i pulsanti di questa chat non valgono più: conta l'ultima versione.
```

## T4-resa

```text
> Per domani riesco a fare 60 brioche e 3 crostate?
< Quante brioche ottieni da una dose?
> 20
< Per 60 brioche e 3 crostate mancano 250 g di burro
Tenendo 60 brioche, con il saldo attuale di burro ci stanno 2 crostate.
In arrivo: 2 kg di burro, consegna attesa domani, martedì 8 dicembre da Fornitore domani E2E (ordine inviato, non ancora ricevuto): non lo conto finché non lo ricevi.
Resa di Brioche solo per questa simulazione: 20 per dose. La ricetta non cambia.
Conto gli ingredienti: forno, personale e orari non li verifico.
   [Modifica quantità] [Vedi il calcolo] [Apri nell'app]
> [Modifica quantità]
< Che quantità cambio? Scrivimi solo quella nuova, ad esempio «2 crostate»: giorno e altre righe restano come sono. Tenendo 60 brioche, con il saldo attuale di burro ci stanno 2 crostate.
   [2 crostate]
> [2 crostate]
< Per 60 brioche e 2 crostate gli ingredienti bastano, ma di burro non resta nulla: servono 1,4 kg e ne hai 1,4 kg
In arrivo: 2 kg di burro, consegna attesa domani, martedì 8 dicembre da Fornitore domani E2E (ordine inviato, non ancora ricevuto): non lo conto finché non lo ricevi.
Resa di Brioche solo per questa simulazione: 20 per dose. La ricetta non cambia.
Conto gli ingredienti: forno, personale e orari non li verifico.
   [Salva piano] [Modifica quantità] [Apri nell'app]
> [Salva piano]
< Piano di domani, martedì 8 dicembre salvato in bozza:
• Brioche · 3 dosi
• Crostata · 2 dosi
Apri il piano di domani: http://localhost:3400/production/<id>
```

## T5-piano-esistente

```text
> Per domani riesco a fare 60 brioche e 3 crostate?
< Per domani, martedì 8 dicembre c'è già una bozza: Brioche 1 dose. Le quantità che mi hai detto sostituiscono quelle del piano o si aggiungono?
   [Sostituiscono] [Si aggiungono]
> [Sostituiscono]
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

## V1-pulsante-vecchio

```text
> Per domani riesco a fare 60 brioche e 3 crostate?
< Per 60 brioche e 3 crostate mancano 250 g di burro
Tenendo 60 brioche, con il saldo attuale di burro ci stanno 2 crostate.
In arrivo: 2 kg di burro, consegna attesa domani, martedì 8 dicembre da Fornitore domani E2E (ordine inviato, non ancora ricevuto): non lo conto finché non lo ricevi.
Conto gli ingredienti: forno, personale e orari non li verifico.
   [Modifica quantità] [Vedi il calcolo] [Apri nell'app]
> [Vedi il calcolo]
< Calcolo per domani, martedì 8 dicembre:
• Brioche: 60 pezzi = 3 dosi da 20
• Crostata: 3 pezzi = 3 dosi da 1
Burro: 3 dosi × 300 g + 3 dosi × 250 g = 1,65 kg; in magazzino 1,4 kg → mancano 250 g
Farina 00: 3 dosi × 500 g + 3 dosi × 400 g = 2,7 kg; in magazzino 50 kg: basta
Zucchero: 3 dosi × 80 g + 3 dosi × 200 g = 840 g; in magazzino 20 kg: basta
In arrivo: 2 kg di burro, consegna attesa domani, martedì 8 dicembre da Fornitore domani E2E (ordine inviato, non ancora ricevuto): non lo conto finché non lo ricevi.
Conto gli ingredienti: forno, personale e orari non li verifico.
   [Salva così] [Modifica quantità] [Apri nell'app]
> [Apri nell'app]
< Apri la simulazione nell'app, con le stesse quantità: http://localhost:3400/production/simula?proposta=<id>
Se cambi una quantità lì, i pulsanti di questa chat non valgono più: conta l'ultima versione.
> [Salva così]
< Questa simulazione è stata cambiata nell'app: il pulsante di prima non vale più. Ecco la versione di adesso:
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

## V2-doppio-tocco

```text
> Per domani riesco a fare 60 brioche e 2 crostate?
< Per 60 brioche e 2 crostate gli ingredienti bastano, ma di burro non resta nulla: servono 1,4 kg e ne hai 1,4 kg
In arrivo: 2 kg di burro, consegna attesa domani, martedì 8 dicembre da Fornitore domani E2E (ordine inviato, non ancora ricevuto): non lo conto finché non lo ricevi.
Conto gli ingredienti: forno, personale e orari non li verifico.
   [Salva piano] [Modifica quantità] [Apri nell'app]
> [Salva piano]
< Già fatto, non lo ripeto. La ricevuta era:
Piano di domani, martedì 8 dicembre salvato in bozza:
• Brioche · 3 dosi
• Crostata · 2 dosi
Apri il piano di domani: http://localhost:3400/production/<id>
```

## V4-sola-lettura

```text
> Per domani riesco a fare 60 brioche e 3 crostate?
< Per 60 brioche e 3 crostate mancano 250 g di burro.
Tenendo 60 brioche, con il saldo attuale di burro ci stanno 2 crostate.
In arrivo: 2 kg di burro, consegna attesa domani, martedì 8 dicembre da Fornitore domani E2E (ordine inviato, non ancora ricevuto): non lo conto finché non lo ricevi.
Conto gli ingredienti: forno, personale e orari non li verifico.
Il tuo profilo è in sola lettura: posso simulare, il piano lo salva il titolare o chi produce.
```

## V9-pagina-superata

```text
> Per domani riesco a fare 60 brioche e 3 crostate?
< Per 60 brioche e 3 crostate mancano 250 g di burro
Tenendo 60 brioche, con il saldo attuale di burro ci stanno 2 crostate.
In arrivo: 2 kg di burro, consegna attesa domani, martedì 8 dicembre da Fornitore domani E2E (ordine inviato, non ancora ricevuto): non lo conto finché non lo ricevi.
Conto gli ingredienti: forno, personale e orari non li verifico.
   [Modifica quantità] [Vedi il calcolo] [Apri nell'app]
> [Apri nell'app]
< Apri la simulazione nell'app, con le stesse quantità: http://localhost:3400/production/simula?proposta=<id>
Se cambi una quantità lì, i pulsanti di questa chat non valgono più: conta l'ultima versione.
> [Modifica quantità]
< Che quantità cambio? Scrivimi solo quella nuova, ad esempio «2 crostate»: giorno e altre righe restano come sono. Tenendo 60 brioche, con il saldo attuale di burro ci stanno 2 crostate.
   [2 crostate]
> [2 crostate]
< Per 60 brioche e 2 crostate gli ingredienti bastano, ma di burro non resta nulla: servono 1,4 kg e ne hai 1,4 kg
In arrivo: 2 kg di burro, consegna attesa domani, martedì 8 dicembre da Fornitore domani E2E (ordine inviato, non ancora ricevuto): non lo conto finché non lo ricevi.
Conto gli ingredienti: forno, personale e orari non li verifico.
   [Salva piano] [Modifica quantità] [Apri nell'app]
> [Salva piano]
< Già fatto, non lo ripeto. La ricevuta era:
Piano di domani, martedì 8 dicembre salvato in bozza:
• Brioche · 3 dosi
• Crostata · 2 dosi
Apri il piano di domani: http://localhost:3400/production/<id>
```

## V10-rilettura

```text
> Per domani riesco a fare 60 brioche e 2 crostate?
< Per 60 brioche e 2 crostate gli ingredienti bastano, ma di burro non resta nulla: servono 1,4 kg e ne hai 1,4 kg
In arrivo: 2 kg di burro, consegna attesa domani, martedì 8 dicembre da Fornitore domani E2E (ordine inviato, non ancora ricevuto): non lo conto finché non lo ricevi.
Conto gli ingredienti: forno, personale e orari non li verifico.
   [Salva piano] [Modifica quantità] [Apri nell'app]
> [Salva piano]
< Dopo il mio riepilogo qualcosa è cambiato nel gestionale: non ho applicato la versione vecchia. Questa è quella aggiornata:
< Per 60 brioche e 2 crostate mancano 400 g di burro
Tenendo 60 brioche, con il saldo attuale di burro crostate non ci stanno.
In arrivo: 2 kg di burro, consegna attesa domani, martedì 8 dicembre da Fornitore domani E2E (ordine inviato, non ancora ricevuto): non lo conto finché non lo ricevi.
Conto gli ingredienti: forno, personale e orari non li verifico.
   [Modifica quantità] [Vedi il calcolo] [Apri nell'app]
```
