# Workspace fornitore: registro del rilascio

Ramo `feat/fornitore-rilascio`, worktree `pasticceriaos-web-fornitore`.
Base iniziale `046bfe1`; l'11 dicembre riportato sopra `origin/main` `fc23529` (agente unico, 101 in produzione,
deploy Railway 8675e4a3). Conflitto solo nel `CHAIN`: 101 poi 102.
La migrazione 101 è già presa dal ramo non rilasciato `feat/agente-unico-web` (canale web, nessuna
tabella del marketplace): questo ramo usa la 102. Stack locale: `bakeryos-ddtfoto` (51321–51324),
riusato col sì dell'utente; immagini Docker inutilizzate rimosse col suo sì.
Log completi: fuori dal repository, nello scratchpad della sessione.

## Differenze dall'analisi di partenza (046bfe1 contro il codice)

- Prezzo: l'ordine fotografa già il prezzo sul server (`place_marketplace_order`, guardia 064). Manca
  la modifica dal catalogo e il carrello aperto non vede il prezzo cambiato: l'RPC usava in silenzio il nuovo.
- DDT: il fornitore registrato invia solo riferimenti, senza file. Lo storage permette a ogni
  organizzazione di scrivere solo nella propria cartella. L'ordine del cliente non mostra documenti.
- Clienti: i collegamenti revocati spariscono dall'elenco, ma `mo_select` lascia leggere i loro ordini.
- Home: i conteggi vengono da una lettura senza pagine (oltre 1000 ordini sbagliano); una transizione
  ripetuta da due dispositivi non dice lo stato reale.

## 1. Prezzi del catalogo

Decisione. «Cambia prezzo» su ogni articolo (tabella e scheda da telefono) cambia SOLO il prezzo, con
scrittura condizionata al prezzo visto: doppio tocco o risposta persa danno «era già questo», la modifica
di un collega produce un conflitto col prezzo attuale e non viene sovrascritta. Vuoto = prezzo non indicato
(null: la riga d'ordine resta senza valore, il carico non registra un prezzo); 0 = prezzo zero, valore vero
(il carico registra un evento a 0). Parser stretto (`lib/price-input.ts`): «1.234,56» è un errore, non 1,234.
Formato con `formatUnitPrice`. L'ordine già inviato conserva lo snapshot (064, invariato). Carrello aperto:
migrazione **102**: ogni riga porta `expected_unit_price`; dopo l'inserimento l'RPC confronta lo snapshot
scritto dal trigger 064 (nessuna finestra) e, se diverso, P0307 e rollback (nessun ordine, chiave
d'idempotenza libera). Il carrello si ricarica, mostra «era …», il nuovo totale e le quantità restano.
Righe senza la chiave (app precedente, canale) non sono controllate.
Prova: spec `93-fornitore-rilascio` P1–P5 (A→B coi due workspace; carrello aperto; doppio salvataggio,
rete giù, risposta persa, collega; telefono 375 px con prezzo assente/zero e valore ambiguo; altro
fornitore e cliente col proprio JWT: PATCH = 0 righe). Esito: 5/5 verdi (stack locale, build di produzione).
Limite: la conversione bozza → ordine condiviso e il canale non mandano il prezzo visto.

## 2. DDT originale

Decisione. Dal dettaglio ordine il fornitore invia file + numero + data (`SupplierDocumentUpload`, campi
controllati, file tenuto in memoria, «Riprova l'invio»). Validazione e pulizia metadati con `prepareUpload`.
Lo storage lascia scrivere ogni organizzazione solo nella propria cartella e il cliente apre i file col
proprio client: il file va nella cartella del CLIENTE col client admin, solo dopo i controlli sotto RLS con la
sessione del fornitore (stesso schema del portale), percorso derivato dall'impronta. Un invio = un documento:
impronta del file nell'org del cliente (indice 091); un nuovo tentativo ritrova il documento e completa le
righe; oggetto già nello storage = ok. La pasticceria vede «Documenti del fornitore» sull'ordine con
«Apri l'originale» e la scheda del documento; al carico i documenti si legano al ricevimento creato
(solo collegamento). Nessun movimento all'invio. Portale a token non toccato.
Prova: spec 93 D1–D4 (PDF sintetico, stessi byte dai due percorsi, stesso id; risposta interrotta dopo il
salvataggio e riprova = 1 documento; SVG travestito rifiutato; oggetto già nello storage senza documento →
1 documento; storico con soli riferimenti; pasticceria B e fornitore T: niente). Esito: 4/4 verdi.
Limite: nessuna notifica al cliente (le notifiche verso un'altra organizzazione sono chiuse al client, 082).

## 3. Scheda della pasticceria

Decisione. «Clienti bakery» è un elenco di link (uno per pasticceria, revocate comprese: il collegamento
attivo vince sul revocato) con gli ordini aperti contati su tutte le pagine. La scheda
`/supplier/customers/[id]` (404 se l'id non è un uuid o se non c'è collegamento con questo fornitore) mostra:
ordini da consegnare (i 50 più vecchi, conteggio esatto), ultimo ordine, storico a pagine da 20 con
conteggio esatto sul database (oltre le 1000 righe del Data API), documenti inviati con il file originale.
Dall'ordine aperto dalla scheda si torna alla scheda (`?da=`, solo indirizzi interni ammessi). Collegamento
revocato: storico consultabile (`mo_select` e 022 lo permettono già), la scheda lo dice.
Prova: spec 93 C1–C4 (due pasticcerie di S e una di T; conteggi contro il database; file aperto con hash
uguale; andata e ritorno; id di T, id inesistente, testo qualsiasi e accesso di T = 404; B senza ordini;
revocata con storico; 1030 ordini, pagine senza doppioni fino all'ultima). Esito: 4/4 verdi.
Nota: sotto `/supplier` c'è `loading.tsx`, quindi la pagina «non trovata» arriva in streaming con stato HTTP
200 (come nel resto dell'area): la prova controlla che non ci sia nessun dato, non il codice.
Limite e decisione commerciale aperta: dopo la revoca il fornitore può ancora far avanzare gli ordini già
aperti (regola del database invariata). Va deciso se vietarlo.

## 4. Ordini da evadere nella home

Decisione. In cima alla home quattro code, una per stato aperto (`SUPPLIER_QUEUES`): da accettare,
da preparare, da spedire, da consegnare. Ogni ordine aperto sta in una sola coda; conteggio esatto
(head count), elenco dei 5 più vecchi (non esiste una data di consegna: si ordina per invio), «Tutti →»
porta a `/supplier/orders?stato=<coda>`. Su telefono ogni riga dice pasticceria, riferimento, stato e
prossimo comando. KPI, classifiche e analisi restano sotto. I KPI ora leggono tutte le pagine.
Cambio di stato: aggiornamento condizionato allo stato letto (`.eq('status', from)`); stesso comando
ripetuto = esito «era già …», nessun secondo passaggio in cronologia; ordine mosso da altri (collega,
pasticceria che annulla) = messaggio con lo stato vero e pagina ricaricata. Pulsanti bloccati durante
l'invio; rete caduta = messaggio, il secondo tentativo è sicuro. Revalidate di home, ordini, ordine e scheda.
Prova: spec 93 H1–H2 (ordine dalla pasticceria fino al carico: code, conteggi e cronologia a ogni passo,
DDT legato al ricevimento, magazzino fermo fino al carico; doppio tocco; due operatori; collega indietro di
due passi; annullo della pasticceria; rete caduta). Esito: 2/2 verdi. Spec 93 intera: 15/15 (desktop).

## Verifica finale

Percorso congiunto (`e2e/measure/fornitore-path.spec.ts`, build di produzione, sessioni separate fornitore e
pasticceria, fornitore T come terza organizzazione): prezzo 1,20 → 1,35, ordine a 1,35, code dalla home,
DDT con un primo invio a rete staccata e poi riuscito, consegna, carico della pasticceria, scheda e ritorno.
Telefono (iPhone 14, tocchi veri, doppio tocco su «Accetta») e desktop (solo tastiera su prezzo e ritorno):
2/2 verdi. T non vede code, scheda né documento.

Tempi sulla build di produzione locale, fornitore con 1031 ordini (1030 storici della pasticceria B), mediana
di 3 per le letture, ms; telefono / desktop:

| Passo | Telefono | Desktop |
|---|---|---|
| Salvataggio prezzo (tocco o Invio → «in vigore») | 74 | 30 |
| Apertura code (home caricata con l'ordine) | 369 | 359 |
| Apertura scheda cliente (dall'elenco) | 474 | 458 |
| Cambio di stato (tocco → esito) | 929 | 901 |
| Invio DDT, PDF di 4 MB (tocco → «Inviato») | 320 | 220 |
| Invio fattura, PDF di 9,5 MB (tocco → elencata) | 333 | 313 |
| DDT visibile alla pasticceria dalla fine dell'invio | 54 | 82 |

Stessi byte dall'altra parte anche per i file da 4 e 9,5 MB (limite: 10 MB al client, `bodySizeLimit` 11 MB).
Il DDT è visibile appena l'invio finisce: il tempo è quello di caricare la pagina. Il cambio di stato è il
passo più lento (circa 0,9 s): la risposta porta la pagina dell'ordine già aggiornata. Misure su loopback:
in produzione si aggiungono la rete del telefono (decisiva per i file grandi) e la latenza verso Supabase.
La home legge i 5 ordini recenti come una pagina sola; i KPI leggono tutte le pagine.

Migrazione 102 (transazione annullata alla fine, su 2102 ordini esistenti): corpo 085 (down) con l'app nuova
che manda la chiave = ordine creato, chiave ignorata; 102 sopra i dati esistenti = ordini invariati; app
senza la chiave = ordine creato; prezzo visto uguale = ordine creato; prezzo visto diverso = P0307, zero ordini.

Da provare su un telefono fisico: scelta del file dalla fotocamera e dall'archivio (iOS e Android), PDF
grandi su rete mobile, tastiera numerica sul prezzo (virgola), doppio tocco reale, ritorno con il gesto
«indietro» dalla scheda, apertura dell'originale nel visore del telefono.

Controlli completi (Node 22): typecheck pulito; vitest 2232/2232; lint 0 errori (42 avvisi, nessuno nuovo:
i 2 nei file toccati sono di un'azione preesistente); `chain.sh check` coerente (100 migration, 7 escluse);
build di produzione `next build` dello stack verde. Suite E2E intera da stack azzerato (desktop + telefono):
193 verdi, 15 saltate, 4 rosse + 29 non eseguite tutte per `EADDRINUSE 127.0.0.1:4792` (porta del finto
OpenCode occupata; processo non identificato, porta libera subito dopo); 85–88 rieseguiti sullo stesso seed:
33/33 verdi. Saltate, tutte fuori dal fornitore e condizionate dall'ambiente: 97–99 (si saltano da sole su
stack parallelo), 89 (Telegram reale), A8, E35, H4e/H4e2. Test SQL sul database dello stack: 47/48; rosso solo
`scheduled_job_target` perché lo stack E2E azzera di proposito gli URL dei job (nessuna chiamata in uscita);
la concorrenza richiede un DB effimero ed è saltata.

Canale (vitest d'integrazione, `local.sh whatsapp`): 41 file, 696/696 verdi. Copre i servizi toccati
(documenti a righe separate, collegamento dei documenti al carico, annullo dal canale con il nuovo esito).
Gara fra operatori: unit `change-status-race` (aggiornamento a zero righe forzato: «era già» o stato vero,
nessun audit) e H2 con i due clic nello stesso istante (un passaggio solo, nessun errore). Verifica in
lettura sulla produzione: il corpo di `place_marketplace_order` è identico alla 085 e a `102_down`
(md5 c88a99c7…, 4703 caratteri, senza `expected_unit_price`). Controllo 102 ripetibile:
`scripts/db/check-102-upgrade.sql`.

Suite E2E intera sul codice finale, da stack azzerato (desktop + telefono): **228 verdi, 0 rosse, 13 saltate**
(97–99 su stack parallelo, 89 Telegram reale, A8 ed E35 condizionati dallo stack). Spec 93: 15/15.

Dopo il riallineamento su `fc23529` (codice finale del rilascio): typecheck pulito, unit 2254/2254, lint 0 errori,
`CHAIN` coerente (101 migration); suite E2E intera da stack azzerato con 101 e 102: **244 verdi, 0 rosse, 13
saltate** (le stesse); canale `local.sh whatsapp`: 774/774 (saltata solo la matrice di parità, che gira a richiesta).
Il `EADDRINUSE :4792` del primo giro si spiega: la porta è condivisa con l'ascolto simulato della prova del
microfono di un'altra sessione.

## Rilascio e ripristino

Autorizzazione: «Sì, rilascia» dell'utente, 11 dicembre 2026. Runbook: `PRODUCTION_ROLLOUT.md` §43.

1. Numerazione: questo ramo usa la 102, il ramo non rilasciato `feat/agente-unico-web` la 101. Chi arriva
   secondo su main fa il rebase e lascia nel `CHAIN` 101 prima di 102: le due non toccano gli stessi oggetti.
   Se la 101 non è rilasciata, la 102 va da sola (la catena non richiede i numeri contigui).
2. Prima la migrazione: `102_marketplace_seen_price.sql` sulla produzione. È solo `create or replace` della
   funzione, nessun dato toccato; con l'app attuale (046bfe1) non cambia nulla, perché l'app non manda la
   chiave. Verifica in lettura: `prosrc like '%expected_unit_price%'` = vero.
3. Poi il codice: merge su main del ramo, deploy Railway automatico. Verifica: `/supplier` mostra le code;
   un prezzo cambiato in catalogo risulta nel carrello aperto come «Prezzo cambiato».
4. Prova da telefono (elenco sopra) e un DDT vero dal fornitore fino al carico.

Ripristino:
- Codice: rideploy del deploy precedente (8675e4a3, fc23529). La 102 può restare: senza la chiave non
  controlla nulla. I documenti già inviati dal fornitore restano nella cartella del cliente e visibili nei
  suoi Documenti.
- Migrazione (facoltativa): `102_marketplace_seen_price_down.sql` rimette il corpo 085, sicuro anche con il
  codice nuovo (la chiave viene ignorata, si perde solo il controllo del prezzo visto).
