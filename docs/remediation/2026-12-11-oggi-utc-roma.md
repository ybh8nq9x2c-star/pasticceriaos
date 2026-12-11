# «Oggi» confrontato con una data UTC: difetto fra mezzanotte e l'una (ora di Roma)

Registrato l'11 dicembre 2026 durante la verifica di `feat/agente-unico-web`. **Non è corretto in quel ramo** e non
nasce da lì: il codice è lo stesso su `origin/main` (`046bfe1`). Va trattato come lavoro a parte.

## Che cosa succede

`modules/whatsapp/handlers/shared-orders.ts` (riga 129, file identico su `046bfe1` e sul candidato) decide se «oggi
hai già inviato un ordine» a un fornitore collegato così:

```ts
(o.submittedAt ?? o.createdAt).slice(0, 10) === ctx.today
```

`submittedAt` è un istante ISO in **UTC**; `ctx.today` è il giorno di **Roma**. Fra le 00:00 e le 01:00 di Roma
(fino alle 02:00 con l'ora legale) i primi dieci caratteri dell'istante sono ancora il giorno prima. Un ordine
inviato in quella finestra non risulta «di oggi» per tutto il resto della giornata.

Lo stesso taglio a dieci caratteri di un istante del database, confrontato o mostrato rispetto a «oggi» di Roma,
c'è in altri tre punti (letti, **non provati**): `shared-orders.ts:46` («ordine di oggi/ieri» nell'elenco),
`orders.ts:194` («risulta già inviato oggi/ieri») e `receiving.ts:190` (data del ricevimento già fatto). Lì
l'effetto atteso è un'etichetta del giorno sbagliata («ieri» per qualcosa fatto dopo mezzanotte), non un controllo
saltato.

## Impatto sul prodotto

- **Verificato**: l'avviso «Attenzione: oggi a <fornitore> hai già inviato un ordine che non ha ancora accettato»
  non compare per gli ordini inviati nella prima ora dopo mezzanotte (due d'estate). Chi lavora di notte può
  inviare un secondo ordine allo stesso fornitore senza l'avviso. L'invio resta idempotente sulla chiave della
  proposta: non nasce un doppione dello **stesso** invio, ma un secondo ordine voluto parte senza avviso.
- **Probabile, non verificato**: negli altri tre punti l'ordine o il ricevimento di dopo mezzanotte è descritto
  come «di ieri».
- Non verificato se altri moduli (fuori dalla chat) usano lo stesso schema.

## Riproduzione

Sullo stack locale, **fra le 00:00 e le 01:00 Europe/Rome**:

```bash
bash scripts/e2e/local.sh whatsapp 10-ordini-collegati
```

Esito osservato l'11 dicembre 2026 alle 00:15, **sul candidato** (il file del gestore è identico a `046bfe1`; su
`046bfe1` il collaudo non è stato rilanciato in quella finestra): 4 falliti su 10.

- Sintomo diretto: «…oggi a Caseificio Alpi hai già inviato…» assente dal riepilogo.
- Gli altri tre (un ordine atteso in meno, due volte; «Quale ordine devo annullare?» assente) sono **a cascata**
  nello stesso file: il primo caso si ferma prima di inviare il suo ordine e i successivi ne trovano uno in meno.
  Il gestore dell'annullamento (`orders.ts:228–239`) non confronta date.

Dopo le 01:00 lo stesso comando passa 10 su 10.

Nella stessa finestra sono falliti anche, senza che la causa sia stata isolata:

- `e2e/tests/86-telegram.spec.ts` · T3 (osservato alle 00:28 con il codice di `046bfe1` sullo schema 101): atteso
  «Ordine a Bianchi Latticini di oggi, …», ricevuto un riepilogo senza quella riga. Ipotesi: l'ordine del seed,
  creato dopo mezzanotte, è etichettato «di ieri» da uno dei punti sopra;
- `e2e/measure/domani-paths.spec.ts`: i percorsi che dipendono dall'ordine del seed.

## Che cosa serve (non fatto qui)

1. Confrontare e mostrare il giorno di Roma dell'istante (`romeDay(new Date(o.submittedAt))`) invece dei primi dieci
   caratteri, nei quattro punti.
2. Cercare lo stesso schema fuori da `modules/whatsapp/handlers`.
3. Un collaudo con l'orologio a 00:30 di Roma, così la finestra non dipende dall'ora in cui girano i collaudi.
4. Confermare o smentire l'ipotesi su `86·T3`.

Finché non è corretto: i collaudi da registrare non si lanciano fra le 00:00 e le 01:00.
