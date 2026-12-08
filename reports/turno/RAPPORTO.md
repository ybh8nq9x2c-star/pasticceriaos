# Rapporto — il turno del forno e del laboratorio

**Esito.** I cinque interventi sono fatti e verificati sullo stack locale isolato, in commit locali su
`proto/cosa-produrre-domani` partiti da `origin/main` = `7e26e27`; nessun push, deploy, migrazione in produzione o
messaggio reale. La prova del turno intero è giusta: il banco vede 72 brioche prenotate entro le 9, il titolare
simula la dose in più e controlla ingredienti e forno, il laboratorio registra 70 pezzi, il banco riapre gli stessi
ritiri e legge «Ne mancano 2» — 15 tocchi, 6 campi digitati, 0 riscritti, 0 conti a mente, 0 domande su quale
versione del piano valga, 0 chiamate AI. Sugli stessi dati sintetici: prima 7 compiti su 11 sbagliati o non
completati; dopo 21 compiti, 19 giusti e 2 che lasciano una decisione alla persona, nessun errore e nessun percorso
interrotto.

**Per il rilascio** servono, in quest'ordine, le migrazioni 098 e 099 e poi il codice
(`supabase/migrations_v2/PRODUCTION_ROLLOUT.md` §37 e §38, ciascuna con il suo `_down`).

## Candidato unico per `main` (8 dicembre)
`proto/cosa-produrre-domani`: il codice verificato è `cd2a626`; sopra c'è soltanto il commit di questo aggiornamento
(solo `reports/turno/`), che è lo SHA candidato. Parte da `eb68c38` e unisce `31c4a97` del ramo
`fix/arrivo-senza-ordine` (base comune `5dc7a50`) nel merge `452f5d6`. I conflitti in `modules/whatsapp/interpret.ts`,
nei test e nell'`AGENTS.md` del modulo sono risolti tenendo le garanzie di entrambi i rami: da `31c4a97` «senza ordine»
a domanda chiusa (ricevimento senza ordine, mai bozza d'ordine né carico sull'ordine aperto) e la riga del sito seguita
sotto la domanda; da `ce39488` e `1d887ac` la guardia sulle risposte alla domanda dell'arrivo e la quantità alla volta.
Sopra il merge, tre commit per la prova di accettazione:
- `41ecd32`: una quantità alla volta con il residuo vero nell'esempio, le quattro risposte sull'ordine, la domanda
  esplicita senza ordine, la domanda del prodotto, la trappola del prodotto sconosciuto;
- `342701f`: le richieste per conto loro sotto la domanda del prodotto, il nome ambiguo, ordine e fornitore fissati
  nella domanda, le domande sull'ordine chiuse insieme;
- `cd2a626`: un prodotto sconosciuto in qualunque frase chiude la domanda sull'ordine, e «è arrivato il pistacchio» si
  dichiara.

Rispetto a `origin/main` = `7e26e27` (riletto con `git fetch`) il ramo è 0 commit indietro e 29 avanti: il
passaggio su `main` è un avanzamento veloce. Nessun push, deploy o migrazione in produzione. Per il rilascio resta la
sequenza: migrazione 098 (§37) → migrazione 099 (§38) → push su `main`.

### Prova di accettazione: burro, 10 kg ordinati, 6 ricevuti, ne arrivano 7
La prova usa il motore vero con il trasporto finto dei collaudi: servizi, RPC, RLS e trigger veri, sullo stack locale
isolato `bakeryos-domani`, con dati sintetici `@example.test`. È il test «prova di accettazione, nell'ordine del turno»
di `31-arrivo-senza-ordine-chat.itest.ts`; i 6 kg sono ricevuti dal sito con un parziale vero. Il dialogo osservato,
nell'ordine dei punti:

**Prova · «sono arrivati 7 kg di burro»**

> Ordine a Bianchi Latticini di oggi, martedì 8 dicembre
> Ordinati: 10 kg · già arrivati: 6 kg · restano attesi: 4 kg
> Burro · Ricevuti 7 kg, 3 kg oltre il residuo dell'ordine.
> Così la conferma verrebbe rifiutata e non entrerebbe nulla: non la preparo.
> Correggi la quantità, oppure registra la merce in più in un ricevimento senza ordine.
> Quanto registro su quest'ordine? Al massimo 4 kg.

**Prova · «4 kg sull'ordine e il resto senza ordine»**

> Una quantità alla volta: quanto registro su quest'ordine (ad esempio «4 kg»)? La merce in più scrivimela a parte, ad esempio «3 kg senza ordine».

**Prova · «sull'ordine 4 kg»**

> *Arrivo di Burro*
> Ordine a Bianchi Latticini di oggi, martedì 8 dicembre
> Ordinati: 10 kg · già arrivati: 6 kg
> Arrivati adesso: 4 kg
> Con questo arrivo la riga è completa.

**Prova · a domanda chiusa: «registra la merce in più in un ricevimento senza ordine»**

> Quale prodotto è arrivato senza ordine? Scrivimi il nome com'è nel catalogo e la quantità.

**Prova · vecchio pulsante «4 kg» (A)**

> Questo pulsante appartiene a un riepilogo superato: usa quelli dell'ultimo messaggio.

**Prova · vecchio pulsante «4 kg» (B)**

> Questo pulsante appartiene a un riepilogo superato: usa quelli dell'ultimo messaggio.

**Prova · «3 kg di pistacchio»**

> Non trovo «3 kg di pistacchio» tra i prodotti del gestionale. Se ha un altro nome riscrivimelo; se è nuovo va prima creato dal sito.

**Prova · «3 kg di burro»**

> *Arrivo senza ordine · Burro*
> Arrivati: 3 kg · fornitore Bianchi Latticini
> Magazzino: prima 22 kg, dopo 25 kg
> È un'entrata di merce, non un conteggio.

**Prova · conferma «Registra 4 kg» (doppio tocco)**

> Sto già eseguendo questa operazione: tra un momento ti mando l'esito.

> Burro: 4 kg caricati a magazzino.
> Ordine a Bianchi Latticini: arrivati 10 kg di 10 kg · riga completa.
> Adesso in magazzino: 26 kg.

**Prova · conferma «Carica 3 kg» del riepilogo preparato prima del carico (doppio tocco)**

> Sto già eseguendo questa operazione: tra un momento ti mando l'esito.

> Dopo il mio riepilogo qualcosa è cambiato nel gestionale: non ho applicato la versione vecchia. Questa è quella aggiornata:

> *Arrivo senza ordine · Burro*
> Arrivati: 3 kg · fornitore Bianchi Latticini
> Magazzino: prima 26 kg, dopo 29 kg
> È un'entrata di merce, non un conteggio.

**Prova · conferma «Carica 3 kg (aggiornato)» (doppio tocco)**

> Sto già eseguendo questa operazione: tra un momento ti mando l'esito.

> Burro: 3 kg caricati a magazzino (senza ordine).
> Adesso in magazzino: 29 kg.

**Prova · conferma «Registra 4 kg» ripetuta**

> Già fatto, non lo ripeto. La ricevuta era:
> Burro: 4 kg caricati a magazzino.
> Ordine a Bianchi Latticini: arrivati 10 kg di 10 kg · riga completa.
> Adesso in magazzino: 26 kg.

**Prova · conferma «Carica 3 kg (riepilogo vecchio)» ripetuta**

> Già fatto, non lo ripeto. La ricevuta era:
> Burro: 3 kg caricati a magazzino (senza ordine).
> Adesso in magazzino: 29 kg.

**Prova · conferma «Carica 3 kg (aggiornato)» ripetuta**

> Già fatto, non lo ripeto. La ricevuta era:
> Burro: 3 kg caricati a magazzino (senza ordine).
> Adesso in magazzino: 29 kg.

Fino alle conferme restano uguali giacenza, ricevuto sull'ordine (6 kg), stato dell'ordine, movimenti e ricevimenti.
Il collaudo lo controlla dopo la domanda, dopo ciascuna delle due risposte, dopo i vecchi pulsanti e dopo il riepilogo
senza ordine. Le proposte confermabili sono 0 fino al riepilogo sull'ordine, poi 1, poi 2.

Nell'ordine del turno il riepilogo senza ordine è preparato prima del carico sull'ordine (giacenza prima 22 kg, dopo
25 kg). Alla sua conferma la versione vecchia non si applica: compare quella aggiornata (prima 26 kg, dopo 29 kg) con un
pulsante nuovo, quindi serve **un tocco in più**. È la stessa proposta, e dopo il vecchio pulsante risponde «Già fatto»
con la stessa ricevuta. Ripetute più tardi, le tre conferme rispondono «Già fatto, non lo ripeto. La ricevuta era: …» e
non fanno movimenti.

Movimenti nuovi sul burro (`inventory_movements`, con il ricevimento e la riga d'ordine collegati):

| Quantità | Giacenza prima → dopo | Tipo | Ricevimento | Ordine e riga d'ordine |
|---|---|---|---|---|
| 4 kg | 22 → 26 kg | `purchase_receipt` | completato: è il ricevimento dell'ordine nato dal parziale sul sito | ordine a Bianchi Latticini, riga del burro |
| 3 kg | 26 → 29 kg | `purchase_receipt` | completato, senza ordine | nessuno |

Dati finali rispetto all'inizio della prova:
- ordine ricevuto, riga a 10 kg su 10;
- giacenza +7 kg (22 → 29);
- due movimenti nuovi, da 4 e da 3 kg, e solo il primo è collegato all'ordine;
- il carico sull'ordine usa il ricevimento già aperto dal sito, quindi nessun ricevimento nuovo dell'ordine;
- un ricevimento senza ordine in più;
- nessuna bozza d'ordine.

Le altre parti del punto 3 e le varianti, nella 31 e nella 30:
- **A domanda aperta** la riga del sito tiene il burro e chiede «Quanti kg di Burro registro senza ordine?», con il nome
  scritto come nel catalogo. Il vecchio pulsante «4 kg» risponde «Questo pulsante appartiene a un riepilogo superato:
  usa quelli dell'ultimo messaggio.».
- **Prodotto mancante:** «Quale prodotto è arrivato senza ordine? Scrivimi il nome com'è nel catalogo e la quantità.».
  Con la quantità già detta: «Quale prodotto è arrivato senza ordine (2 kg)? Scrivimi il nome com'è nel catalogo.». Una
  richiesta per conto suo, come «quanto burro ho?», non è la risposta: si serve da sola e la domanda resta.
- **Prodotto ambiguo** (due cioccolati a catalogo): ««cioccolato»: quale ingrediente intendi?» con le due scelte. Vale a
  domanda chiusa e sotto la domanda del prodotto, sempre senza ordine e con la quantità detta.
- **Prodotto sconosciuto:** dopo uno di questi messaggi, né «3 kg» né il vecchio pulsante caricano sull'ordine:
  - «registra il pistacchio senza ordine»;
  - «3 kg di pistacchio»;
  - «da ordinare: 3 kg di pistacchio»;
  - «è arrivato il pistacchio», che ora risponde «Non trovo «pistacchio» tra i prodotti del gestionale…»;
  - un messaggio non capito.

  Con due domande sull'ordine aperte (farina e burro) si chiudono entrambe. «4 kg da Molino» sotto la domanda
  sull'ordine a Bianchi non prepara nulla.
- **Le quattro risposte del punto 2** (nella 30), ciascuna sullo stesso arrivo di 7 kg, mostrano «Arrivo di Burro»,
  «Ordine a Bianchi Latticini…», «Ordinati: 10 kg · già arrivati: 6 kg», «Arrivati adesso: 4 kg» e «Registra 4 kg». Il
  solo testo non muove la giacenza.
- **La stessa prova nell'ordine naturale**, su un nuovo ordine e con ogni riepilogo confermato appena mostrato: nessun
  tocco in più e gli stessi due movimenti (4 kg sull'ordine, 3 kg senza ordine).

### Verifiche su `cd2a626`
Tutte sullo stack isolato `bakeryos-domani`, con l'app ricostruita dal candidato:
- typecheck pulito;
- unitaria 143 file / 2034 test;
- lint 0 errori (41 avvisi, tutti preesistenti e nessuno nei file toccati);
- build dell'app riuscita, dentro `local.sh all`;
- canale su stack riazzerato: 31 file / 580 test, con i collaudi 30 (7) e 31 (9) e i DDT 13 e 16 verdi al primo giro;
- e2e completa con `local.sh all` (stack da zero, seed, build dal worktree, Playwright) e le copie temporanee di 97–99,
  poi tolte: 205 superati, 13 saltati, 0 falliti in 8,5 minuti. Sono verdi H4e di `95-faseH-s3`, H6 di
  `87-home-mattina`, F0 di ADR 018 (8 prove da desktop e 8 da telefono) e `998-ricevimento-residuo`. Le 13 saltate
  sono le stesse della corsa su `ce39488`.

Nessun fallimento DDT da conservare: la 13 e la 16 sono passate al primo giro, sullo stack riazzerato poco prima. Il
worktree è rimasto fermo durante le verifiche: HEAD `cd2a626` all'inizio e alla fine, nessuna copia temporanea rimasta,
stato pulito tranne `supabase/.temp/`.

## Candidato precedente (7 dicembre, sera)
Superato dal candidato unico qui sopra; resta per la storia delle correzioni.

`proto/cosa-produrre-domani`: il codice è in `ce39488` (le due correzioni dell'agente, sopra `e8acebb` e il rapporto
`aa27384`) e in `1d887ac` (8 dicembre: la risposta composta alla domanda dell'arrivo, sopra due commit di soli
`reports/`); sopra ci sono due commit che toccano soltanto `reports/` (il secondo è questo aggiornamento). Rispetto a
`origin/main` = `7e26e27` (riletto con `git fetch`) il ramo è 0 commit indietro e 23 avanti, quindi il passaggio su
`main` è un avanzamento veloce. Il push su `main` fa partire Railway: non è stato fatto.

**Agente, arrivo oltre il residuo (`receipts.record`, `ce39488`).** Prova in chat dal motore vero con il trasporto
finto dei collaudi WhatsApp (servizi, RPC e RLS veri, stack locale, dati sintetici): ordine di 20 kg di farina, 12
già ricevuti dal sito con un parziale vero. «sono arrivati 10 kg di farina», risposta osservata:

> Ordine a Molino Verdi di oggi, lunedì 7 dicembre
> Ordinati: 20 kg · già arrivati: 12 kg · restano attesi: 8 kg
> Farina 00 · Ricevuti 10 kg, 2 kg oltre il residuo dell'ordine.
> Così la conferma verrebbe rifiutata e non entrerebbe nulla: non la preparo.
> Correggi la quantità, oppure registra la merce in più in un ricevimento senza ordine.
> Quanto registro su quest'ordine? Al massimo 8 kg.

Un solo pulsante, «8 kg» (la risposta pronta alla domanda), nessun «Registra»: zero proposte confermabili, in chat e
nella coda del sito; movimenti, ricevuto sull'ordine (12), giacenza, ricevimenti e loro righe identici. «8 kg» (la
domanda di sempre del quadro dell'arrivo, sullo stesso ordine) → «Arrivati adesso: 8 kg», «Con questo arrivo la riga
è completa.», pulsante «Registra 8 kg»; due tocchi insieme → un solo movimento (+8 kg), riga 20 su 20, ordine
ricevuto. Le quantità del messaggio oltre il residuo sono per intero, con la frase e la tolleranza (0,0001) del
riquadro del sito; il resto della chat resta al millesimo.

Residuo cambiato fra il riepilogo e la conferma (un collega riceve 2 kg dal sito, attesi 6): il tocco su «Registra
8 kg» non applica nulla e risponde con due messaggi:

> Dopo il mio riepilogo qualcosa è cambiato nel gestionale: non ho applicato la versione vecchia.

> Ordine a Molino Verdi di oggi, lunedì 7 dicembre
> Ordinati: 20 kg · già arrivati: 14 kg · restano attesi: 6 kg
> Farina 00 · Ricevuti 8 kg, 2 kg oltre il residuo dell'ordine.
> Così la conferma verrebbe rifiutata e non entrerebbe nulla: non la preparo.
> Correggi la quantità, oppure registra la merce in più in un ricevimento senza ordine.
> Quanto registro su quest'ordine? Al massimo 6 kg.

Lo stesso controllo è dentro `apply`, prima di scrivere la riga del ricevimento (chiamata diretta del registro, senza
riesame): «Nel frattempo il residuo dell'ordine è cambiato: Farina 00 · Ricevuti 8 kg, 2 kg oltre il residuo
dell'ordine. Non ho caricato nulla: riscrivimi l'arrivo con la quantità giusta.», nessuna riga scritta e nessun
movimento. Il rifiuto del database (P0046) resta l'ultima difesa. Provati anche: a riga completa «sono arrivati 2 kg
di farina» → «Carica senza ordine»; con due ordini aperti la domanda resta sull'ordine scelto. Da `1d887ac`, una
risposta con una parte sull'ordine e il resto fuori: «8 kg sull'ordine e il resto senza ordine» → «Una quantità alla
volta: quanto registro su quest'ordine (ad esempio «8 kg»)? La merce in più scrivimela a parte, ad esempio «2 kg
senza ordine».», nessuna proposta e nessun effetto; poi «8 kg» → «Registra 8 kg», un movimento, riga completa.

Oltre le due correzioni, `ce39488` cambia tre cose collegate, da tenere o togliere:
- la risposta alla domanda sulla quantità dell'arrivo (campo `arrival_amount`) non prende più un messaggio che nomina
  un altro ingrediente, o che è una lettura, un'azione vietata o un'altra scrittura (ad esempio «da ordinare: 5 kg di
  burro»): quel messaggio viene letto da capo. La guardia vale anche per le domande che c'erano già («Quanto è
  arrivato?», «Non converto … sono arrivati?», l'unità di misura). È nata da tre errori della suite 09: la nuova
  domanda si prendeva i messaggi successivi;
- «2 kg senza ordine» scritto sotto la domanda registra la merce in più in un ricevimento senza ordine (l'ordine
  resta a 12); se il messaggio ha più di una quantità la domanda viene ripetuta. È un ingresso nuovo verso
  `receipts.record_without_order`, in più rispetto al percorso che c'era già. Fino a `1d887ac` una risposta con una
  parte sull'ordine e il resto fuori («8 kg sull'ordine e il resto senza ordine») diventava 8 kg senza ordine; ora si
  richiede una quantità alla volta. Dal candidato unico, a domanda chiusa «2 kg senza ordine» chiede quale prodotto è
  arrivato senza ordine (sezione sopra);
- il valore del pulsante usa `answerQty`, senza separatore delle migliaia, perché «12.000 kg» si rileggeva 12. Il
  testo della domanda invece scrive la quantità per intero con il separatore da 10.000 in su («Al massimo
  12.000 kg»), e quella cifra copiata a mano si rilegge ancora 12.

**Agente, copertura delle ricette (`production.coverage`, `ce39488`).** Senza ricette coperte la prima frase viene
dagli stati già calcolati. Risposte osservate dal motore con il trasporto finto dei collaudi WhatsApp; quella della
pasticceria B è identica anche dalla route vera del webhook Telegram con il Telegram finto locale (prova 21).

Tutte le ricette valutabili e scoperte (pasticceria D: farina, burro e zucchero contati a 0,1 kg):

> Secondo le giacenze registrate, per nessuna delle 3 ricette attive ci sono gli ingredienti di una dose intera.
> Non bastano per: Brioche (mancano Farina 00, Burro), Cornetti vuoti (mancano Farina 00, Burro), Crostata (mancano
> Farina 00, Zucchero).
> Guardo solo i saldi registrati in magazzino: non tolgo i lotti scaduti né gli ingredienti già impegnati dai
> piani di produzione aperti.
> Per il dettaglio di una ricetta scrivimi, ad esempio, «che cosa mi manca per brioche?».

Alcune scoperte e una incerta (pasticceria B: 0,5 kg di farina, burro scarso, zucchero mai registrato):

> Secondo le giacenze registrate gli ingredienti non bastano per una dose intera di 2 ricette su 3 attive; per
> l'altra non posso dirlo, mancano dei dati.
> Non bastano per: Brioche (mancano Farina 00, Burro), Cornetti vuoti (mancano Burro, Farina 00).
> Non riesco a valutare: Crostata (manca il saldo di Zucchero).
> Guardo solo i saldi registrati in magazzino: non tolgo i lotti scaduti né gli ingredienti già impegnati dai
> piani di produzione aperti.
> Per il dettaglio di una ricetta scrivimi, ad esempio, «che cosa mi manca per brioche?».

Tutte incerte (pasticceria E: nessun saldo mai registrato):

> Non posso dirti quali ricette puoi fare: per tutte e 3 le ricette attive mancano dei dati per valutarle.
> Non riesco a valutare: Brioche (mancano i saldi di Burro, Farina 00), Cornetti vuoti (mancano i saldi di Burro,
> Farina 00), Crostata (mancano i saldi di Farina 00, Zucchero).
> Guardo solo i saldi registrati in magazzino: non tolgo i lotti scaduti né gli ingredienti già impegnati dai
> piani di produzione aperti.
> Per il dettaglio di una ricetta scrivimi, ad esempio, «che cosa mi manca per brioche?».

La spiegazione non cambia: con ricette coperte che usano le stesse scorte la risposta dice se insieme ci stanno, e
ogni risposta dichiara che non toglie i lotti scaduti né gli impegni dei piani aperti (`COVERAGE_BASIS`).

**Telegram, prova 21 sul candidato.** La sequenza «Quanto farina ho?» → «Con gli ingredienti che ho che ricette
posso fare?» passa dalla route vera del webhook (`app/api/webhooks/telegram/route.ts`, Telegram finto locale,
dati sintetici). Seconda risposta osservata, scritta dalla prova nel suo registro:

> Secondo le giacenze registrate hai gli ingredienti per almeno una dose intera di 3 ricette su 3 attive:
> • Brioche (fino a 24 dosi)
> • Cornetti vuoti (fino a 40 dosi)
> • Crostata (fino a 100 dosi)
> Le valuto una per volta: Brioche, Cornetti vuoti, Crostata usano le stesse scorte (Farina 00, Burro). Per una
> dose di ciascuna le scorte in comune bastano.
> Guardo solo i saldi registrati in magazzino: non tolgo i lotti scaduti né gli ingredienti già impegnati dai
> piani di produzione aperti.

Nessuna ricetta fattibile (pasticceria B), stessa sequenza: osservata su `e8acebb`, la prima frase diceva «per
nessuna delle 3 ricette attive ci sono gli ingredienti di una dose intera» anche con la crostata incerta, e
l'elenco «Crostata (saldo mai registrato: Zucchero)». Su `ce39488` la stessa sequenza dalla route vera dà la
risposta della pasticceria B riportata sopra.

In entrambi i casi nessun pulsante, nessuna proposta, nessun movimento; mai il menu «Non ho capito cosa fare».

**Quale revisione serve il webhook.** Metadati di Railway in sola lettura (servizi, deploy, domini; nessuna
variabile, nessun token): un solo servizio di produzione (`pasticceriaos`, ambiente `production`, un dominio
`*.up.railway.app`). Lo serve `7e26e27` (deploy `8332b62f`) dalle 10:53 UTC del 7 dicembre, e la copertura delle
ricette (`70408e6`) c'è. Le finestre precedenti: `5086711` (deploy `11aba9b8`) dalle 20:12 UTC del 6 dicembre, con la
copertura; `c1b5823` (19:25–20:12 UTC del 6) e `92047a5` (dal 5 alle 19:25 UTC del 6), senza: lì la domanda riceveva
il menu generico (così il messaggio di `70408e6`). Dove punti il webhook del bot provato (`getWebhookInfo` chiede il
token) e quando è stata vista la vecchia risposta non si leggono da questi dati: **la causa della vecchia risposta
resta aperta.** Ipotesi, non verificate: la domanda è stata fatta prima delle 20:12 UTC del 6 dicembre; oppure il bot
provato non è servito dal servizio di produzione (un altro bot, o il banco di prova locale `TELEGRAM_TEST_ENGINE` su
un albero più vecchio).

**DDT, riepilogo prima della conferma.** Il riquadro sopra «Conferma e aggiorna magazzino» ora legge il residuo
effettivo dell'ordine (ordinato − già arrivato in tutte le sessioni, `review.orderLineResidual`) e la quantità di
questa consegna (bozza non ancora a magazzino, tutti i lotti), mai l'atteso salvato sulla riga.
- 10 kg consegnati con 8 ancora da ricevere, dopo un parziale vero di 12 su 20 sullo stesso ricevimento: «Così la
  conferma viene rifiutata e non entra nulla: una riga va oltre il residuo dell'ordine.» e «Farina 00 · Ricevuti
  10 kg, 2 kg oltre il residuo dell'ordine.», con «Vai alla riga» e cosa fare; non più «tutto come atteso». Lo
  stesso su un ricevimento nuovo aperto dopo un parziale chiuso (atteso 8 dalla riga d'ordine).
- 8 kg su 8: nessuna frase oltre il residuo, «Alla conferma entrano 1 riga · tutto come atteso»; la conferma chiude
  la riga d'ordine (20 su 20, ordine ricevuto) con un movimento in più.
- Conferma rifiutata (P0046): movimenti di magazzino, ricevuto sull'ordine, caricato sulla riga, giacenza e stati
  identici a quelli dopo il parziale. Il pulsante resta attivo: decide la persona.
- Prove: `modules/goods-receipts/__tests__/over-residual.test.ts` (12), `29-ricevimento-oltre-residuo.itest.ts`
  (servizi, RPC e RLS veri), `e2e/tests/998-ricevimento-residuo.spec.ts` (la frase sulla pagina prima del tocco,
  il rifiuto senza effetti, poi 8 su 8) e la misura P4c-ddt-oltre-ordine («Mandorle pelate · Ricevuti 2,5 kg,
  0,5 kg oltre il residuo dell'ordine.», schermata `after-P4c-ddt-oltre-ordine-riepilogo.png`).

**Ordine di rilascio:** migrazione 098 (§37), migrazione 099 (§38), poi il codice con il push su `main`.
Nessuna delle due è in produzione: l'elenco delle migrazioni del progetto Supabase di produzione, letto in sola
lettura, finisce a `097`.

**Da segnalare a parte.**
- H4e (`95-faseH-s3`, chiusura del banco): nella corsa completa sul candidato `e8acebb` è passato (2,4 s). Nelle tre
  corse precedenti dello stesso ramo si era saltato due volte, senza mai fallire. La precondizione
  (`ensureBancoStock`) salta il test se la select delle ricette ha meno di 2 opzioni (anche a pagina non ancora
  pronta) o se dopo la produzione rapida il banco risulta ancora vuoto; quale dei due sia accaduto non è stato
  riprodotto. Il ramo non tocca la chiusura del banco, la produzione rapida né la pagina Produzione; il 6 dicembre,
  prima del ramo, era passato 7 volte su 7. Sul candidato `ce39488` è passato di nuovo (1,6 s). Da rendere
  deterministico a parte.
- Testi SQL residui, visibili solo quando una scrittura è rifiutata e modificabili solo con una migrazione nuova:
  «infornate» per la dose nelle funzioni delle migrazioni 063 e 074 («Le infornate devono essere almeno 1.»,
  «Alcune infornate sono già state registrate a magazzino (produzione rapida): non puoi scendere sotto quella
  quantità.»), 080 («Questa riga ha già infornate registrate a magazzino: la ricetta non si cambia più.» e «…: non
  si elimina.»), 085 («Questo piano ha infornate già registrate a magazzino: non si elimina. Annullalo, i movimenti
  restano.»), 092 («Per % non ci sono infornate da registrare adesso: …») e 093 (P0042); e il rifiuto P0046 della
  074, che dopo il riquadro corretto resta l'ultimo testo della persona: «Eccedenza sulla riga "Mandorle pelate":
  ricevuti 0.5000 kg oltre il residuo dell'ordine. Correggi la quantità (o registra la merce extra in un
  ricevimento senza ordine) — ADR 002.» (punto decimale, quattro decimali, rimando interno all'ADR).

## Cosa cambia nel lavoro
- **1 · «Gli ingredienti bastano» affidabile.** Pezzi sommati prima di arrotondare alle dosi (10 + 10 brioche =
  1 dose); una ricetta senza ingredienti è detta, con il collegamento per completarla; i piani di oggi tolgono dal
  saldo già nella prima riga; dosi, pezzi e porzioni in una frase («3 dosi → 3 crostate (24 porzioni)»). Stesso
  calcolo in chat, app e piano salvato.
- **2 · «Ho coperto tutti i ritiri di domani mattina?»** Una sola ripartizione derivata
  (`modules/production/pickup-coverage.ts`) letta da chat, app e simulazione: fasce in ordine di orario, stati
  distinti in una riga, «Simula 1 dose in più» con i ritiri coperti nella ricevuta (non «una»: i pulsanti di
  WhatsApp si tagliano a 20 caratteri). Le prenotazioni non si toccano.
- **3 · L'agente nelle pagine, la bozza fra app e Telegram.** «Chiedi all'agente» su Oggi, piano, Banco e
  ricevimento (stesso motore della chat, sola lettura). La simulazione dell'app continua in chat con «riprendi» e
  torna nell'app con «Apri nell'app», anche dopo il login; revisione condivisa, proprietario e ruolo riletti a ogni
  passo (migrazione 098).
- **4 · Meno lavoro durante il turno.** «Usa 2 crostate» in un tocco (A); «Salva in bozza» con ciò che resta da
  coprire accanto al pulsante (B); la foto di un DDT in Telegram apre nell'app la stessa pratica sulla prima
  differenza, «Le altre 12 righe arrivate come sul DDT», nessun movimento prima della conferma (C); «Ne sono uscite
  54 invece di 60» si registra dal piano di oggi con un tocco (D).
- **5 · «Riesco a consegnare per le 7:30?»** Calcolo a ritroso dal ritiro, in Europe/Rome, su dati espliciti
  (migrazione 099: infornate che il forno cuoce insieme, pezzi per infornata, preparazione, riposo o lievitazione,
  cottura, occupazioni già pianificate): orario limite di avvio, infornate e giri di forno, sovrapposizioni, «no» con
  la prima alternativa calcolabile, «il giorno prima del ritiro» quando serve. Ingredienti e orario su righe
  distinte. Un tempo mancante si chiede: vale solo per la simulazione e si salva per i lavori futuri solo con «Salva
  per il futuro» e conferma. La simulazione non prenota il forno e non promette la consegna.
- **Lessico unico.** «Dose» è la dose di ricetta in app e chat (Produzione fatta «Dosi fatte», conferma del piano,
  costi, modello settimanale, aiuto, riepiloghi della chat); «infornata» è solo il carico del forno del punto 5. Chi
  scrive «infornate» viene ancora capito. Una prova (`lib/__tests__/lexicon-dose.test.ts`) impedisce che la parola
  torni nei testi fuori dal forno.

## Misure prima e dopo (stessi dati sintetici)
Tempi di macchina: corse automatiche sullo stack locale (Playwright con il telefono 390×664, bot Telegram finto).
**Nessuna osservazione sul campo**: i tempi delle persone vanno raccolti a parte. «AI» conta le chiamate al
modello: in P4c l'unica è la lettura della foto, che l'app poi riusa. I compiti senza «prima» non erano possibili
nell'app di partenza o sono casi aggiunti (rifiuti, decisioni).

| Compito | Esito | Tempo al record verificato (ms) | Tocchi | Campi digitati | Riscritti | Chiarimenti | Cambi di canale | Conti a mente | Errori di quantità | AI |
|---|---|---|---|---|---|---|---|---|---|---|
| P1a-ricetta-incompleta | errore → giusto | 203 → 740 | 0 → 2 | 5 | 0 | 0 | 0 | 0 | 1 → 0 | 0 |
| P1b-dieci-piu-dieci | errore → giusto | 52 → 183 | 0 → 1 | 5 | 0 | 0 | 0 | 0 | 1 → 0 | 0 |
| P1c-unita | non completato → giusto | 974 → 1.132 | 0 → 3 | 0 → 5 | 0 | 0 | 0 | 0 | 0 | 0 |
| P1d-altri-piani | errore → giusto | 47 → 46 | 0 | 5 | 0 | 0 | 0 | 0 | 1 → 0 | 0 |
| P2a-ritiri-chat | giusto → giusto | 270 → 268 | 2 → 3 | 6 → 2 | 3 → 0 | 2 → 0 | 0 | 2 → 0 | 0 | 0 |
| P2b-ritiri-app | giusto → giusto | 1.114 → 1.601 | 9 → 6 | 0 | 0 | 0 | 0 | 2 → 0 | 0 | 0 |
| P2c-ritiri-accettazione | giusto | 297 | 2 | 2 | 0 | 0 | 0 | 0 | 0 | 0 |
| P3-app-telegram | giusto → giusto | 571 → 1.369 | 2 → 3 | 10 → 6 | 5 → 0 | 0 | 1 | 0 | 0 | 0 |
| P3b-link-dopo-login | giusto | 1.267 | 2 | 7 | 0 | 0 | 0 | 0 | 0 | 0 |
| P3c-agente-pagine | giusto | 2.745 | 4 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| P4a-usa-2-crostate | giusto → giusto | 223 → 249 | 3 → 2 | 5 | 0 | 0 | 0 | 0 | 0 | 0 |
| P4b-salva-in-bozza | giusto | 254 | 2 | 5 | 0 | 0 | 0 | 0 | 0 | 0 |
| P4c-ddt-differenze | non completato → giusto | 1.902 → 4.284 | 4 → 10 | 1 → 3 | 0 | 1 → 0 | 0 → 1 | 0 | 0 | 1 |
| P4c-ddt-oltre-ordine | decisione umana | 2.666 | 8 | 3 | 0 | 0 | 1 | 0 | 0 | 1 |
| P4d-sfornata | non completato → giusto | 135 → 206 | 0 → 1 | 2 | 0 | 0 | 0 | 0 | 0 | 0 |
| P4d-sfornata-ritiri | giusto | 182 | 1 | 2 | 0 | 0 | 0 | 0 | 0 | 0 |
| P5-forno | non completato → giusto | 33 → 160 | 0 | 3 | 0 | 0 | 0 | 1 → 0 | 0 | 0 |
| P5-forno-dato-mancante | giusto | 252 | 2 | 4 | 0 | 1 | 0 | 0 | 0 | 0 |
| P5-forno-giorno-prima | giusto | 110 | 0 | 4 | 0 | 0 | 0 | 0 | 0 | 0 |
| P5-forno-orario-superato | decisione umana | 134 | 0 | 3 | 0 | 0 | 0 | 0 | 0 | 0 |
| TURNO-intero | giusto | 1.382 | 15 | 6 | 0 | 0 | 0 | 0 | 0 | 0 |

Note alla tabella: una cella «a → b» è prima → dopo, un solo numero vale per entrambi o solo per il «dopo». Per
«errore» e «non completato» il tempo arriva all'ultima risposta, non a un record verificato: per questo alcuni
«prima» sembrano più rapidi. I tocchi in più di P1 e P4c sono i passi che prima mancavano (aprire la ricetta da
completare, salvare, rivedere e confermare il ricevimento). I cambi di canale contati sono quelli del percorso
voluto (P3 dall'app a Telegram, P4c da Telegram all'app); nessuno è imposto da un vicolo cieco. P5-forno-giorno-prima
mostra le due coperture distinte: «Orario: sì» mentre gli ingredienti non bastano (il piano del giorno prima
impegna 900 g di burro). TURNO-intero non ha un «prima»: con `7e26e27` il turno si fermava già ai ritiri (elenco e
conti a mente, P2a), alla sfornata («Di quale prodotto?», P4d) e al forno («Non ho capito cosa fare», P5).

## Casi che falliscono o lasciano la decisione alla persona
- **P4c-ddt-oltre-ordine** — 2,5 kg di mandorle sul DDT con 2 kg ordinati: il carico è rifiutato alla conferma
  (P0046), 1 ricevimento, 0 movimenti; la persona decide se correggere o ricevere senza ordine. Dal candidato il
  riquadro sopra il pulsante lo dice prima del tocco: «Mandorle pelate · Ricevuti 2,5 kg, 0,5 kg oltre il residuo
  dell'ordine.» (schermata `after-P4c-ddt-oltre-ordine-riepilogo.png`), non più «tutto come atteso».
- **P5-forno-orario-superato** — «no», l'avvio mancato e la prima alternativa iniziando adesso; nessuna promessa e
  nessuna occupazione scritta.
- **P2a** dopo — con 2 dosi in più mancano 100 g di burro: «Salva in bozza» o no lo decide il titolare.
- **P5-forno-dato-mancante** — un chiarimento voluto (il riposo), salvato solo alla conferma.
- Rifiuti per ruolo (prove 23–28): il viewer non vede pulsanti di scrittura; con il ruolo cambiato «riprendi» è
  rifiutato e il salvataggio segna «failed», la pagina offre una copia.
- Errore nascosto del «prima»: P2a era classificato «giusto» (Brioche 4) ma il ritiro delle 11:00 restava scoperto
  di 2; il json non è stato ritoccato.

## Prove (solo stack locale)
- Unitaria 143 file / 2003 test sul candidato (in più `over-residual.test.ts`, 12 test); typecheck pulito; lint 0
  errori (41 avvisi, tutti preesistenti); `next build` riuscita.
- Catena SQL da zero: 50 suite verdi, fra cui `oven_schedule.test.sql` e `app_drafts_without_link.test.sql`; le
  migrazioni 098 e 099 provate anche con il loro `_down` e di nuovo su.
- Canale (motore reale, servizi e RLS veri, Telegram finto): 29 file / 562 test sul candidato (prima 28 / 559; in più
  la 29 sul ricevimento oltre il residuo e, nella 21, il caso senza ricette fattibili); le prove 23–28 coprono i
  cinque punti e il turno intero con ruoli veri (banco = viewer, titolare, laboratorio = baker). 0 chiamate AI nei
  percorsi di testo.
- e2e completa (`local.sh all`: stack azzerato, app costruita dal worktree), tre corse: 203 superati e 14 saltati,
  204 e 13, poi 203 e 14 dopo l'allineamento del lessico; 0 falliti in tutte. I superati comprendono 13 test delle
  copie temporanee di 97–99, che sullo stack parallelo si saltano da soli (9 saltati) e sono state eseguite, verdi,
  poi tolte: chi rilancia `local.sh all` su uno stack parallelo ottiene 190–191 superati. Saltati come prima A8,
  E35, TP1 e TP2. H4e (chiusura del banco) si è saltato nella prima e nella terza corsa ed è passato nella seconda:
  la sua precondizione salta se la select delle ricette ha meno di 2 opzioni o se il banco resta vuoto, e
  il ramo non tocca né la chiusura del banco né la produzione rapida né la pagina Produzione (quale delle due
  condizioni l'abbia fatto saltare non è stato riprodotto: vedi «Da segnalare a parte»). Il 6 dicembre, prima
  del ramo, era passato in 7 corse su 7: da tenere d'occhio. Regressione F0 (ADR 018): 8 prove da telefono e 8 da
  desktop verdi in tutte le corse; H6 di `87-home-mattina` verde.
- Misure: 21 compiti «dopo» superati sull'app ricostruita dopo l'allineamento del lessico (53 s di corsa), 11
  «prima» sull'app di `7e26e27`; P4c-ddt-oltre-ordine rimisurato sull'app del candidato: registra il riquadro prima
  del tocco, e i suoi 2.666 ms (prima 2.168) comprendono la lettura del riquadro e una schermata in più.
- Candidato `e8acebb`: e2e completa (`local.sh all`) 205 superati / 13 saltati / 0 falliti, con la nuova 998 e le
  copie temporanee di 97–99 (verdi, poi tolte); saltati A8, E35, TP1 e TP2 come prima; H4e passato (vedi «Da
  segnalare a parte»); F0 (ADR 018) 8 prove da telefono e 8 da desktop verdi. Catena SQL da zero: 50 suite.
- Candidato `ce39488` (le due correzioni dell'agente): unitaria 143 file / 2010 test (in più i tre casi della
  copertura e la risposta alla domanda dell'arrivo, con il pulsante in kg con decimali e migliaia, pz, bustine,
  fogli, litri); typecheck pulito; lint 0 errori (41 avvisi preesistenti, nessuno nei file toccati); `next build`
  riuscita; canale 30 file / 569 test (in più la 30, cinque test; nella 21 la sezione 4a; nella 09 il burro oltre il
  residuo); e2e completa (`local.sh all`) 205 superati / 13 saltati / 0 falliti, con la 998 e le copie temporanee di
  97–99 (verdi, poi tolte); saltati A8, E35, TP1 e TP2 come prima; H4e passato; F0 (ADR 018) 8 prove da telefono e 8
  da desktop verdi; H6 verde. `supabase/` identica a `e8acebb` (`git diff e8acebb..ce39488 -- supabase/` vuoto): la
  catena SQL da zero (50 suite) vale invariata.
- Correzione `1d887ac` (risposta composta): unitaria 143 file / 2011 test (in più cinque frasi composte e due che
  restano senza ordine); typecheck pulito; lint 0 errori (41 avvisi preesistenti); `next build` riuscita; canale 30
  file / 570 test su stack riazzerato (nella 30 il caso composto: sei test); prima, sullo stack usato anche
  dall'altra sessione, erano fallite la 16 (DDT: ordine delle righe con lo stesso `created_at`, errori diversi a ogni
  giro) e la 13 (DDT: fra le scelte d'ordine mancava «Burro 2 kg e altre 1»; causa non accertata, verde da sola);
  nessuna delle due contiene «senza ordine». e2e completa non rilanciata: la modifica tocca solo la risposta alla
  domanda dell'arrivo nell'interprete; l'ultima e2e completa è su `ce39488`. `supabase/` invariata.

## Consegne
- Commit, uno per intervento: `116bb10` misure «prima» · `064aac2` punto 1 · `38a398b` punto 2 · `a5f1102` punto 3
  (098) · `082a332`, `40588ce` punto 4 A B D · `7287fd3`, `8df3366` punto 4C · `9617a6e`, `68f5788` punto 5 (099) ·
  `b55611f` turno intero · `ce5f640`, `da16bec` misure finali e rapporto · `e9c30a8` lessico «dose» · `067c5a2` prova
  21 su Telegram con la risposta osservata e il caso senza ricette fattibili · `e8acebb` riepilogo DDT sul residuo
  effettivo dell'ordine · `aa27384` rapporto del candidato · `ce39488` le due correzioni dell'agente (arrivo oltre il
  residuo, copertura con i dati mancanti nella prima frase) · `16267a5`, `5dc7a50` rapporto del candidato · `1d887ac`
  risposta composta alla domanda dell'arrivo · `531b8c9`, `eb68c38` rapporto · `452f5d6` unione di
  `fix/arrivo-senza-ordine` (`31c4a97`) · `41ecd32`, `342701f`, `cd2a626` prova di accettazione dell'arrivo oltre il
  residuo · l'ultimo, solo `reports/`, con questo aggiornamento.
- Schermate da telefono degli stati decisivi: `reports/turno/after-*.png` (turno intero: banco prima, sfornata,
  banco dopo; ricetta incompleta; copertura della mattina e dose in più; bozza ripresa in chat e dopo il login;
  agente nelle pagine; DDT: prima differenza, foto, prima della conferma, rifiuto); «prima» in `before-*.png`. Il
  punto 5 vive in chat: il suo stato decisivo è nella trascrizione.
- Conversazioni Telegram riproducibili: `reports/turno/TRASCRIZIONE-telegram.md` (estratta dai json delle misure,
  con le istruzioni per rigenerarli) e `bash scripts/e2e/local.sh whatsapp 23-copertura 24-bozza 25-turno 26-ddt
  27-forno 28-turno-intero` (6 file, 59 test, rieseguito sull'albero finale).
- Misure: `reports/turno/before-telefono.json`, `after-telefono.json`; decisioni e dettaglio: `STATO.md`.

## Da sapere prima del rilascio
- 098 e 099 prima del codice; nessuna delle due è applicata in produzione (elenco delle migrazioni del progetto di
  produzione letto in sola lettura il 7 dicembre: finisce a `097`).
- `7e26e27`, oggi in produzione, ha rotto H6 di `87-home-mattina`: sul telefono la card di domani spinge le attività
  fuori dal primo schermo. È corretto qui.
- I dati del forno si dichiarano solo dalla chat («Salva per il futuro»); le occupazioni non hanno ancora una via
  dall'app.

## Limiti e seguiti
- Forno: una ricetta e un forno alla volta; preparazione e riposo contati una volta per tutte le infornate; personale
  non verificato; nessuna interfaccia per i dati del laboratorio e per le occupazioni.
- Semilavorati: il gestionale possiede ricette di soli ingredienti a magazzino, giacenze e lotti, il banco dei
  prodotti finiti e le dosi sfornate; non ha sottoricette, stati di fase né orari di preparazione, quindi non può
  provare che un semilavorato sia pronto. La preparazione si conta intera e la risposta lo dice.
- La simulazione dice ancora «Conto gli ingredienti: forno, personale e orari non li verifico.»: vero per la
  simulazione, ma ora il forno si può chiedere; da collegare con un rimando.
- 4C: la prima differenza segue l'ordine alfabetico del ricevimento; servono ordine e data; un dubbio di lettura non
  attribuibile a una riga toglie il tocco «come sul DDT»; i percorsi «tutto arrivato» a un tocco caricano ancora il
  residuo dell'ordine anche su una pratica.
- La prova del turno nell'app usa un solo account sintetico (seed); i ruoli veri sono nella prova 28. L'orologio
  dello stack è quello vero: il laboratorio registra la sfornata oggi sul piano di domani, il giorno del turno
  (nel laboratorio vero avverrebbe la mattina stessa).
- Lessico: restano con «infornate» per la dose i messaggi d'errore scritti nelle funzioni SQL (migrazioni 063, 074,
  080, 085, 092 e 093: per esempio «Alcune infornate sono già state registrate a magazzino»). Compaiono solo quando
  una scrittura è rifiutata; cambiarli chiede una migrazione nuova.
- Decisioni reversibili prese per stare nei limiti esistenti: su Banco «Prossimi ritiri» prende il posto del
  collegamento diretto ai ritiri (che resta nel pannello: tetto di 6 gesti della pagina); con un adattamento
  proposto «Modifica quantità» passa al secondo livello per lasciare «Usa 2 crostate» fra i tre pulsanti.
- Riepilogo del ricevimento: legge le righe salvate (la conferma salva prima le modifiche in sospeso e il database
  resta l'ultima guardia) e solo le righe collegate a una riga d'ordine (una riga non collegata dello stesso prodotto
  la abbina il database). In chat l'arrivo oltre il residuo (`receipts.record`) non prepara più la conferma (da
  `ce39488`). La frase del sito sul ricevimento senza ordine resta nel messaggio: l'ha deciso l'utente (7 dicembre,
  sera).
- Chat, arrivo e «senza ordine» nel candidato unico. Limiti noti:
  - nell'ordine del turno la conferma del riepilogo senza ordine chiede un tocco in più, sulla versione aggiornata;
  - sotto la domanda sull'ordine, un messaggio non capito la chiude, e la quantità va riscritta insieme all'arrivo;
    fa lo stesso una parola di contorno accanto alla quantità che non è nell'elenco (`BESIDE_QUANTITY`);
  - una parola della consegna fuori dall'elenco (`DELIVERY_WORDS`) si legge come prodotto sconosciuto: «è arrivato
    il fattorino» risponde «Non trovo «fattorino»…»;
  - sotto la domanda del prodotto, «è il burro» non è la risposta (basta il nome) e riceve il messaggio sul filo della
    conversazione;
  - un nome ambiguo con una confezione, come «2 cartoni di cioccolato», non si sceglie: il messaggio si serve da solo;
  - un prodotto sconosciuto senza quantità dentro una consultazione che nomina anche un prodotto noto («quanto
    pistacchio e burro ho?») non chiude la domanda sull'ordine;
  - senza il pulsante del residuo l'esempio della quantità alla volta non ha numeri;
  - la domanda scrive il nome com'è nel catalogo: «Quanti kg di Burro…»;
  - il testo della domanda scrive «12.000 kg» da 10.000 in su, e quella cifra copiata a mano si rilegge 12 (il pulsante
    no).
- Forma da ritoccare: per un giorno oltre domani la risposta dice «per le 7:30 del mercoledì 9 dicembre» (meglio
  «di mercoledì 9 dicembre»). Le voci C09 e C10 dell'inventario delle azioni (punto 2) sono entrate nel commit
  del punto 3 (`a5f1102`).
