# «Oggi» confrontato con una data UTC: difetto fra mezzanotte e l'una (ora di Roma)

Registrato l'11 dicembre 2026 durante la verifica di `feat/agente-unico-web`. **Non è corretto in quel ramo** e non
nasce da lì: il codice è lo stesso su `origin/main` (`046bfe1`). Va trattato come lavoro a parte.

## Che cosa succede

`modules/whatsapp/handlers/shared-orders.ts` (riga 129 su `046bfe1`) decide se «oggi hai già inviato un ordine» a un
fornitore collegato così:

```ts
(o.submittedAt ?? o.createdAt).slice(0, 10) === ctx.today
```

`submittedAt` è un istante ISO in **UTC**; `ctx.today` è il giorno di **Roma**. Fra le 00:00 e le 01:00 di Roma
(fino alle 02:00 con l'ora legale) i primi dieci caratteri dell'istante sono ancora il giorno prima. Un ordine
inviato in quella finestra non risulta «di oggi» per tutto il resto della giornata.

## Impatto sul prodotto

- L'avviso «Attenzione: oggi a <fornitore> hai già inviato un ordine che non ha ancora accettato» **non compare**
  per gli ordini inviati nella prima ora dopo mezzanotte (due d'estate). Chi lavora di notte può inviare un secondo
  ordine allo stesso fornitore senza l'avviso.
- La domanda «Quale ordine devo annullare?» può non partire quando gli ordini aperti del giorno sono due e uno è
  stato inviato in quella finestra (stesso confronto).
- Nessuna scrittura sbagliata: è un avviso mancato. L'invio resta idempotente sulla chiave della proposta.

## Riproduzione

Sullo stack locale, **fra le 00:00 e le 01:00 Europe/Rome**:

```bash
bash scripts/e2e/local.sh whatsapp 10-ordini-collegati
```

Esito osservato l'11 dicembre 2026 alle 00:15 su `046bfe1` e sul candidato: 4 falliti su 10
(«…hai già inviato…» assente; «Quale ordine devo annullare?» assente; due casi con un ordine atteso in meno).
Dopo le 01:00 lo stesso comando passa 10 su 10.

Nella stessa finestra sono falliti anche, senza che la causa sia stata isolata in questo incarico:

- `e2e/tests/86-telegram.spec.ts` · T3: atteso «Ordine a Bianchi Latticini di oggi, …», ricevuto il riepilogo senza
  l'ordine di oggi (l'ordine del seed è datato con l'istante della preparazione; resta da trovare il confronto che
  lo esclude);
- `e2e/measure/domani-paths.spec.ts`: i percorsi che dipendono dall'ordine del seed.

## Che cosa serve (non fatto qui)

1. Confrontare il giorno di Roma dell'istante (`romeDay(new Date(o.submittedAt))`) invece dei primi dieci caratteri.
2. Cercare lo stesso schema negli altri gestori (`.slice(0, 10) === ctx.today` e simili su istanti del database).
3. Un collaudo con l'orologio a 00:30 di Roma, così la finestra non dipende dall'ora in cui girano i collaudi.
4. Isolare la causa di `86·T3` nella finestra (stesso schema o data del seed).

Finché non è corretto: i collaudi da registrare non si lanciano fra le 00:00 e le 01:00.
