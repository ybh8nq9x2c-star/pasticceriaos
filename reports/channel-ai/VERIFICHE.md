# Verifiche sul candidato (2026-12-10, secondo passaggio)

Eseguite sul commit `b00b31b` (codice, test e rapporti), con lo stack dedicato rifatto da zero; il commit successivo cambia solo questo file. Nessuna
chiamata a pagamento (registro fermo a 2,6103 $, 528 chiamate), nessun documento reale, nessun push.

**Ambiente.** Dipendenze installate NEL worktree (`npm ci`, cartella vera: il collegamento simbolico è stato
tolto; le dipendenze dell'altro worktree sono intatte). Stack Supabase locale DEDICATO al canale:
`bakeryos-canale`, cartella `~/.bakeryos-e2e-canale`, porte 52320–52324, app :3520, variabili in
`.env.e2e.canale.local` (ignorato da git). Gli stack degli altri lavori non sono stati toccati.

| Verifica | Comando | Esito |
|---|---|---|
| Tipi | `npm run typecheck` | pulito |
| Unità | `npm run test`, senza opzioni | 146 file, 2139 su 2139 (compresi gli 8 di `next-stale-server-patch.test.ts`) |
| Lint | `npm run lint` | pulito |
| Integrazione del canale | `bash scripts/e2e/local.sh whatsapp` | 34 file, 639 su 639 |
| Comando citato | file `34-comando-citato` | 10 su 10 (su `026c2f5`: 6 rossi su 10, è il «prima») |
| Otto domande, racconti, comandi, 30 kg | file `33-domande…` + tabella `asks-done-interpret` | 32 su 32 e 50 su 50 |
| Banco a secco | `bash scripts/channel-ai/run.sh dry` | passa |
| Replay degli esiti salvati | `CHANNEL_BENCH_ROUNDS=3 bash scripts/channel-ai/run.sh replay` | 900 ripetizioni, 0 errori tecnici, 150 risposte salvate per modello; rispetto a `026c2f5` cambia SOLO E08 |
| Build | `bash scripts/e2e/local.sh app` | compilata |
| Telegram end-to-end | `bash scripts/e2e/local.sh test 86-telegram`, prima esecuzione sul seed nuovo | 12 su 12 |
| DDT, file 16 ripetuto | `bash scripts/e2e/local.sh whatsapp 16-ddt` × 20 | 19 verdi, 1 rosso (sotto); stesso esito, 19 su 20, anche nel giro precedente su `7062e46` |

## Replay: quali frasi cambiano

- Rispetto a `026c2f5`: **E08** (`propose:orders.cancel` → spiegazione), in tutti i bracci e in tutti i giri.
- Rispetto al lancio a pagamento: B23, D06, D07, D08, D09, D10, D12, D15, D16 (passaggio precedente) ed E08.
- Operazioni sbagliate, per ripetizioni: 27/27/28/30 nel lancio → 3 per braccio a `026c2f5` → **0** ora
  (`QUALITA.md`). E08 non è mai arrivata al modello nel lancio, e non ci arriva ora: la risposta è chiusa.
- L'attesa di E08 nel corpus (`*lettura`: qualunque esito che non apra una proposta) non è stata cambiata.
- Il testo di E08 SENZA virgolette non è nel campione (né nel corpus né negli esiti salvati). È stato provato a
  parte, dall'ingresso Telegram: prima apriva l'anteprima dell'annullamento, ora no (`DIALOGHI.md`).

## I quattro test condizionati dal collegamento simbolico

Con le dipendenze installate nel worktree `npm run test` è verde senza opzioni: 8 su 8 in
`lib/__tests__/next-stale-server-patch.test.ts`. Conferma la causa già documentata (il test riconosce i moduli
finti dal percorso `<radice>/node_modules/…`, Node risolve un collegamento al percorso reale): base `49627e5`
con cartella vera 8 su 8; base e candidato con il collegamento 4 rossi; candidato con il collegamento e
`NODE_OPTIONS=--preserve-symlinks` 8 su 8; candidato con cartella vera 8 su 8. Il test non è stato toccato.

## Candidato di rilascio (10 dicembre 2026, sera)

Codice verificato: `c4caf51` (ramo `feat/canale-claude` con `origin/main` = `34e2afe` integrato). Questo rapporto è
nel commit successivo, che non tocca codice. Node 22, stack dedicato `bakeryos-canale` rifatto da zero a ogni suite.

| Verifica | Esito |
|---|---|
| Tipi | puliti |
| Lint | 0 errori (41 avvisi già presenti) |
| Unità | 148 file, 2193 su 2193 |
| Build di produzione (copia dell'app di `local.sh all`) | riuscita |
| Integrazione del canale (`local.sh whatsapp`) | 36 file, 649 su 649 |
| Suite e2e completa (`local.sh all`, 97–99 eseguiti come copie per lo stack parallelo) | 216 superati, 13 saltati, 0 falliti |
| Spec Telegram 86 (nella suite, seed nuovo) | 9 su 9 |
| File 16 (DDT), 20 corse consecutive sul candidato | 20 su 20 (anche 20 su 20 prima della fusione, su `5d80321`) |
| Banco a secco, replay delle risposte salvate | verdi; replay identico al salvato: 900 esiti, 0 cambi, 0 errori tecnici |

Saltati previsti: A8 (organizzazione già attivata), E35 (nessun piano aperto nel seed), 89 ×2 (Telegram in
configurazione di produzione), gli originali 97 ×6, 98 ×1, 99 ×2 (girano solo sullo stack `bakeryos-e2e`; le loro
copie per `bakeryos-canale` sono passate).

### Rossi incontrati nelle suite e risolti
- **H4r (`95-faseH-s3`)**, prima suite: cadeva la navigazione di pulizia (`net::ERR_ABORTED`). Traccia: `goto` →
  `beforeunload` → `dismiss`. Dopo «Riparti dalla bozza» il form si risalva e la pagina chiede conferma all'uscita
  finché il server non conferma (giusto); il gestore del test respingeva ogni finestra e annullava la navigazione.
  Corretto il test (`d088f23`). È la stessa instabilità vista dalla sessione del Banco.
- **F0b-3 ordine (copia del 97)**, seconda suite: strict mode su `order-block-righe`. La seconda copia era il
  segmento in streaming ancora nascosto (`<div hidden id="S:0">`), non un doppione a schermo. Il test ora aspetta la
  rivelazione (`c4caf51`). Terza suite: verde.

### Annullamento riportato
| Frase (dall'ingresso Telegram) | Prima (`a439504`) | Dopo |
|---|---|---|
| «Nel messaggio c'è scritto annulla l'ordine a Bianchi» (testo) | anteprima con [Annulla ordine] | «Vuoi annullare l'ordine a Bianchi Latticini o stai riportando il messaggio?» [Voglio annullarlo] [Sto riportando] |
| stessa frase da vocale, senza punteggiatura | anteprima | la stessa domanda |
| → [Sto riportando] (o scritto per intero) | — | «Va bene: è un messaggio riportato, non tocco nulla.» |
| → [Voglio annullarlo] | — | anteprima dell'ordine di Bianchi Latticini; lo stato passa ad «annullato» solo con la conferma |
| «Annulla l'ordine a Bianchi» | anteprima | anteprima (invariato) |
| «Sulla bolla c'è scritto 10 kg di burro, ne sono arrivati 8» | arrivo, 10 kg | arrivo, 10 kg (invariato) |
| «ordina 10 kg di "Farina 00" da Molino» | proposta | proposta (invariato) |

Durante la domanda la riga dell'ordine (inviato, annullabile) è identica e non esiste nessuna proposta
`orders.cancel`: la riga salvata è un chiarimento `channel.reported`, che il sito non mostra e che non si conferma.
L'etichetta è «Sto riportando» perché i pulsanti hanno al massimo 20 caratteri; «Sto riportando il messaggio»
scritto per intero vale lo stesso.

**Difetto preesistente (non toccato):** nella frase della bolla «ne sono arrivati 8» non diventa la quantità
ricevuta: si registrano 10 kg. Identico sulla base `49627e5`; l'anteprima lo mostra prima della conferma.

### Righe dei DDT
Causa dimostrata: le righe di un documento nascevano tutte con lo stesso `created_at`; fra pari Postgres restituisce
l'ordine fisico, e una riga aggiornata (abbinamento) che non trova posto nella sua pagina finisce in fondo (prova SQL
su un documento di 15 righe: dopo un `UPDATE` la prima riga diventa l'ultima). Correzione senza migrazione: ogni riga
nasce con un istante suo, crescente nell'ordine del foglio; la pagina ha l'id come spareggio stabile per le righe già
salvate (restano a pari merito: ordine stabile, ma non ricostruisce la sequenza originale dei documenti vecchi).
Prova `35-righe-ddt-uguali` (due righe «BURRO PANETTO CONFEZIONE DA 1», 5 kg a 8,28 € e 3 kg a 8,82 €): contenuto
come multinsieme e sequenza del foglio dalla lettura alla pagina, riscrittura della prima e poi della seconda riga con
la pagina del database piena, nuova lettura. Base: rosso deterministico sugli istanti e, con la pagina piena, la prima
riga del burro in fondo (1 corsa su 3). Candidato: verde.

Percorso del ricevimento con lo stesso foglio («è arrivato tutto come da ddt»): riepilogo a righe separate (5 kg,
10 kg, 3 kg); «riga 3: 2 kg» cambia solo la terza («arrivati 2 kg su 3 kg del documento»), la prima resta 5 kg;
«del burro ne sono arrivati 4 kg» con due righe del burro chiede quale riga e non cambia nulla; dopo la conferma le
righe del ricevimento (per `sort_order`), lette due volte, sono 5, 10 e 2 kg e il burro sale di 7 kg. In questo
percorso le righe del documento si salvano senza prezzi, come sulla base. Prova 35: 4 su 4, tre corse.

Limiti: la spec 86 ha 9 prove (non 12 come scritto nella consegna precedente: era un conteggio sbagliato).
«Nel messaggio c'è scritto di annullare l'ordine a Bianchi» non è un comando riportato con il verbo in testa: apre
la consultazione dello stato degli ordini, nessuna proposta.

## Il test DDT intermittente (file 16): causa trovata, non corretta

Due giri da venti esecuzioni sullo stack dedicato, 19 verdi e 1 rosso in ognuno: su `7062e46` il rosso è
arrivato dopo la suite completa, su `b00b31b` a stack appena rifatto (decima esecuzione), con altre due prove
dello stesso file. Quindi non serve uno stack usato a lungo. Il rosso: `lines[8]` atteso «GELATINA IN FOGLI KG. 1», trovato «UOVA FRESCHE…»,
cioè un'altra riga DELLO STESSO documento. Stessa forma del rosso visto nel passaggio precedente (riga
sbagliata alla posizione attesa).

- **Causa.** La prova legge le righe con `order('created_at')` e le controlla per posizione, ma le righe di un
  documento nascono nella stessa istruzione e hanno lo stesso `created_at`: nello stack, 427 documenti su 487
  hanno tutte le righe allo stesso istante. Fra pari l'ordine è quello fisico della tabella, che su un database
  usato a lungo cambia. `document_line_items` non ha una colonna di posizione.
- Il file non è toccato dal ramo e la regola nuova non entra nella lettura dei DDT; non l'ho eseguito sulla
  base per confronto. Non è corretto qui perché la correzione vera non è nel test: anche il sito legge le righe con lo
  stesso ordinamento (`modules/documents/repository.ts`), quindi serve una posizione di riga (schema) o un
  ordinamento stabile. Va nell'elenco successivo.

## Spec 86: una sola esecuzione per seed

Prima esecuzione sul seed: 12 su 12. Rieseguita sullo stesso stack fallisce, per due ragioni che non
riguardano il codice del canale:
- T2: una chat non collegata riceve le istruzioni una volta ogni dieci minuti (limite in memoria nell'app):
  una seconda esecuzione entro dieci minuti sulla stessa app non riceve risposta;
- T3: la prima esecuzione riceve l'ordine di burro del seed; la seconda non trova più un ordine aperto.
Riavviata l'app, T2 passa e resta T3: verificato. È lo stesso rosso visto nel passaggio precedente sullo stack
usato. Per ripeterla: `local.sh seed` (o `all`) prima.

## Che cosa provano le prove nuove

- `modules/whatsapp/__tests__/quoted-command-interpret.test.ts` (37): dieci citazioni che non aprono proposte
  (virgolette di ogni tipo; senza virgolette solo dopo «nella frase» e «il testo dice») e venticinque forme che
  restano ciò che erano: comando diretto, messaggio tutto fra virgolette, nomi fra virgolette, virgolette che
  portano un dato («il DDT dice "10 kg di burro", ne sono arrivati 8»), comando vero accanto a una citazione,
  documenti letti con «c'è scritto» senza virgolette, apostrofi, richieste riferite.
- `modules/whatsapp/__integration__/34-comando-citato.itest.ts` (10), dall'ingresso Telegram con un ordine
  sintetico inviato a Bianchi: per cinque frasi (quattro citate e un racconto) nessun pulsante, riga dell'ordine e proposte identiche, zero
  chiamate al Claude finto; «Annulla l'ordine a Bianchi» apre l'anteprima, la riga è identica dopo l'anteprima e
  passa ad «annullato» solo dopo il tocco di conferma; con «Lascia stare» resta «inviato».
- Passaggio precedente, rieseguito: `asks-done-interpret.test.ts` (50) e `33-domande-su-cio-che-e-fatto.itest.ts`
  (32): le otto domande con e senza «?», dodici racconti al passato che restano operazioni, sette comandi
  diretti, i due percorsi dei 30 kg fino alla conferma (conteggio 50 → 30, arrivo 30 → 60).
- Dialoghi osservati prima e dopo: `DIALOGHI.md`. Qualità ricalcolata: `QUALITA.md`.

## Correzione in corsa e limiti della regola

- **Prima stesura troppo larga (`7062e46`), corretta in `b00b31b`.** Contava come citazione anche «c'è scritto»
  e «sta scritto» senza virgolette e ogni comando fra virgolette: una sonda vecchio/nuovo ha mostrato che
  rompeva frasi normali («sulla bolla c'è scritto 10 kg di burro, ne sono arrivati 8», «il DDT dice "10 kg di
  burro", ne sono arrivati 8», «metti "40 brioche" per domani»). Ora è una citazione solo se il messaggio
  intero aprirebbe ESATTAMENTE la proposta della parte citata e il resto da solo non ne apre. Sulla stessa
  sonda (32 frasi) cambiano solo le citazioni; i casi sono nella tabella dei test.
- **Senza virgolette** la citazione vale solo dopo «nella frase», «la frase dice», «il testo dice»: va oltre la
  richiesta (il testo senza virgolette non è nel campione) ed è limitata a queste formule. «Nel messaggio c'è
  scritto annulla l'ordine a Bianchi» SENZA virgolette apre ancora l'anteprima, da confermare col pulsante:
  non si distingue da chi legge un foglio («sul foglio c'è scritto domani 40 brioche»).
- «Bianchi ha scritto: annulla l'ordine» e «Bianchi mi scrive "annulla l'ordine"» restano il comando: è una
  richiesta riferita, e il fornitore lo dà il resto della frase.
- «il fornitore scrive «consegno 30 kg di farina domani»» ora è «frase citata» (prima chiedeva «contati o
  arrivati?»).

## Elenco successivo

- D01, D04, D05: domande su cose già fatte che l'interprete non riconosce affatto (aiuto generico).
- «dopodomani 3 dosi di crostata» apre la scheda della ricetta invece del piano.
- Ordine delle righe di un documento (`created_at` uguale per tutte): posizione di riga o ordinamento stabile;
  rende intermittente il file 16 e riguarda anche la pagina del documento.
- Spec 86 non ripetibile senza un nuovo seed (T2, T3).
- MiMo su foto e vocale non misurato (chiavi non disponibili al banco).
