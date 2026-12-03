# Reduction System di BakeryOS — report finale

Data: 3 dicembre 2026 · Ramo: `feat/reduction-system` · Base: `d5f68fb` (= `main` al momento dell'avvio)
Decisioni e dettaglio tecnico: [ADR 015](docs/adr/015-reduction-system.md) · Mappa delle azioni del canale: [ADR 014](docs/adr/014-whatsapp-channel.md)

> **Aggiornamento del 3 dicembre 2026, dopo la stesura.** Su richiesta esplicita dell'owner le migrazioni
> 088 → 093 sono state applicate in produzione (pre-check e post-check superati, funzioni identiche byte per byte a
> quelle collaudate in locale) e il ramo è stato portato su `main`. Dove questo report dice «non applicata in
> produzione» o «nessun push» descrive lo stato al momento della stesura; il dettaglio del rilascio è in
> `supabase/migrations_v2/PRODUCTION_ROLLOUT.md` §31. Restano vere tutte le altre affermazioni, in particolare:
> il 90% sul campo non è misurato, il canale WhatsApp è spento, il regime POS non è attivo per nessuno.

## 1. Esito in breve

- Il lavoro è in **cinque commit locali**, uno per incremento (R1–R5), ciascuno dopo i propri gate, più il commit di
  questo report. **Nessun push, nessun deploy, nessuna migrazione applicata in produzione.**
- Delle 44 attività quotidiane del campione fissato prima di cominciare, alla base se ne concludevano in chat
  **12**. Dopo R5 il registro ne permette **43** e una giornata simulata le ha svolte tutte e 43 fino all'effetto
  sul gestionale. Resta fuori **R06** (lettore dei colli, dispositivo del sito).
- **Il 90% non è dichiarato raggiunto.** Il 97,7% è un risultato *simulato* su dati sintetici; la misura sul
  campo, con persone vere, non è stata fatta (§8).
- Cinque migrazioni nuove, **089–093** (la 088 era già nel ramo base; il documento di rilascio la riporta come non applicata in produzione), tutte provate
  solo su database locali, con istruzioni di rilascio e rollback.
- Tre prerequisiti esterni mancano e bloccano solo le prove che ne dipendono: WhatsApp reale (Meta), il
  contratto reale del provider di cassa, la misura sul campo (§11).

## 2. Base verificata

| Voce | Valore |
|---|---|
| Commit di partenza | `d5f68fb`, coincidente con `main` |
| Worktree | `pasticceriaos-web-whatsapp` (l'altro worktree, `security/audit-2026-11`, non è stato toccato) |
| Runtime | Node 22 per ogni gate |
| Database delle prove | solo container locali: `bakeryos-sqltest` (catena e suite SQL), stack `bakeryos-e2e` (integrazione ed e2e). Lo stack `bakeryos-telegram` non è stato toccato |
| Dati | sintetici (`@example.test`, `@test.local`) |
| Base storica per l'upgrade | `b74f31c` (56 migrazioni) + 36 di upgrade fino alla 093 |
| Servizi reali | mai chiamati: Meta, Telegram, OpenCode/MiMo, email, casse e Supabase di produzione |

Lavoro preesistente conservato: nessun reset, nessun checkout distruttivo; i file non tracciati di altri e
`docs/adr/013-telegram-transcription-pilot.md` non sono stati modificati.

## 3. Mappa prima e dopo

| Area | Alla base (`d5f68fb`) | Dopo R5 |
|---|---|---|
| Chi usa il canale | solo il titolare | ogni membro, con la propria identità e il ruolo di adesso (owner, baker scrivono; viewer legge) |
| Azioni del registro | 36 | 43, tutte con schema chiuso, ruoli, effetti dichiarati |
| Conferma | pulsante in chat | la stessa proposta si conferma in chat **o** dal sito; chi arriva secondo trova l'esito |
| Risposta persa / riavvio | esito incerto | le azioni con chiave vengono riprese da sole con gli stessi valori: un solo effetto |
| Vendite | form manuale, vendita rapida, agente, cassa | nel regime POS solo lo scontrino della cassa; divieto nel database (`P0272`) |
| Lettura delle vendite | voce «Vendite», lista paginata | Analytics nella Console: una barra per giorno, tabella equivalente, copertura dichiarata (un giorno senza dati non è zero) |
| Magazzino | Scorte, Ordini, Ricevimenti, Documenti come voci separate | una voce «Magazzino» con cinque viste; i fatti restano distinti |
| Documenti | lo stesso DDT caricato due volte = due documenti e due carichi possibili | identità del documento (file, numero, data): un ricevimento, un carico |
| Confronto documento–ordine | righe copiate dall'ordine risultavano «verificate»; 5 g = 5 kg | confronto a tre con unità; verificato solo se dimostrato; la causa è scritta |
| Produzione | «Scarica per ricetta» come ingresso a sé; a banco sempre il previsto | «Registra produzione fatta» dentro Produzione, con i pezzi ottenuti; chiave e impronta della ricetta |
| «Ho sfornato» e piano | si sommava sempre al piano (doppio conteggio al completamento) | conta fra le infornate previste; solo l'eccedenza è in più (093) |
| Lotti | scarto e reso scalavano il registro ma non i lotti | registro e lotti nella stessa transazione; quota senza lotto dichiarata |
| Chiusura del banco | un numero solo (l'invenduto = scarto) | contati, scartati, conservati; la differenza è una rettifica di conteggio |
| «Da confermare» | elenco di cose da fare | proposte aperte in chat + eccezioni raggruppate per causa, una correzione per causa |
| Ritiro di una prenotazione | tre passaggi di stato a mano | «Maria ha ritirato»: una conferma, i passi in mezzo dichiarati |

## 4. Incrementi

| Fase | Commit | Che cosa chiude |
|---|---|---|
| R0 | (nessun commit a sé: ADR 015, campione, misure iniziali sono nel commit R1) | perimetro, base, campione di 44 attività, copertura iniziale 12/44 |
| R1 | `a9c828a` | canale per ruoli, conferma unica chat/sito, chiavi di comando, conteggio transazionale, recupero (089) |
| R2 | `55871c2` | vendite solo dalla cassa, giorni con copertura, Analytics al posto di Vendite (090) |
| R3 | `076c296` | ricevimento e documenti senza reinserimenti, Magazzino unico (091) |
| R4 | `91f809e` | produzione con ottenuto e chiave, lotti coerenti, chiusura a tre fatti (092) |
| R5 | `e94bd82` | coda per cause, tre letture, giornata completa, ritiro in un gesto, «ho sfornato» sul piano (093), manuali, questo report |

## 5. Difetti riprodotti e chiusi

Ogni riga ha una prova che fallisce senza la correzione. «Prova» indica il file; i numeri delle corse sono al §10.

| # | Fase | Difetto riprodotto | Correzione | Prova |
|---|---|---|---|---|
| 1 | R1 | Il canale agiva sempre come il titolare: un collaboratore non poteva usarlo, e non c'era una matrice dei permessi | identità e ruolo del mittente a ogni messaggio, tocco e recupero; matrice nel registro; il viewer è respinto anche dal database | `11-ruoli-conferma-recupero.itest.ts`, `reduction_commands_count.test.sql` |
| 2 | R1 | Risposta persa fra scrittura e ricevuta: l'utente non sapeva se ripetere; ripetere poteva raddoppiare | `command_keys` (089): stessa chiave = stesso esito; stessa chiave e dati diversi = `P0270`; recupero automatico per le azioni idempotenti | idem |
| 3 | R1 | Conteggio di magazzino: saldo letto e differenza scritta in due momenti (un movimento concorrente falsava la rettifica) | `record_inventory_count`: saldo sotto lock e confronto con il saldo visto (`P0271`) | idem, `07-errori-e-conteggi.itest.ts` |
| 4 | R2 | Vendita possibile da quattro strade: lo stesso pezzo poteva uscire due volte dal banco | regime POS con divieto nel database (`P0272`) per form, Banco, agente e scrittura diretta | `reduction_pos_regime_sales_days.test.sql`, `12-vendite-pos.itest.ts`, e2e `991` |
| 5 | R2 | Due casse con lo stesso numero di scontrino collidevano | identità con l'ambito della cassa | idem |
| 6 | R2 | Un giorno senza dati dalla cassa appariva come zero vendite | copertura per giorno (`no_data`, `incomplete`, `unverified`), dichiarata in grafico, tabella e risposte dell'agente | idem |
| 7 | R2 | Il ricollegamento di un prodotto di cassa non trovava i codici in maiuscolo e si fermava ai primi 25 eventi | confronto normalizzato, tutti gli eventi | `12-vendite-pos.itest.ts` (30 scontrini) |
| 8 | R3 | Scansione al ricevimento in lettura-modifica-scrittura: due scansioni simultanee ne contavano una | incremento atomico con chiave: due scansioni = due incrementi, il reinvio = nessuno | `13-ricevimento-documenti-r3.itest.ts` (collaudo 7), `reduction_receiving_documents.test.sql` |
| 9 | R3 | Lo stesso DDT (foto, PDF, sito) creava documenti e righe doppie | identità del documento; ripresa o scelta esplicita «correzione / altro documento» | idem (collaudo 6) |
| 10 | R3 | Righe copiate dall'ordine facevano risultare il documento «verificato»; 5 g contro 5 kg passavano come uguali; una consegna parziale era un'anomalia | confronto a tre con unità e con la natura della fonte; verificato solo se dimostrato | idem (collaudi 8, 9), e2e `992` D1–D2 |
| 11 | R3 | Prezzi a 2 decimali; una fattura più vecchia sovrascriveva il prezzo corrente | 8 decimali; regola temporale (`P0280`), sblocco solo esplicito dal sito | idem (collaudo 10), e2e `992` D4 |
| 12 | R3 | Il viewer poteva scrivere su documenti, righe e anomalie | policy restrittive | `reduction_receiving_documents.test.sql` |
| 13 | R4 | Produzione rapida senza chiave: un doppio invio consumava due volte | chiave di comando su `quick_produce` e `complete_production_plan` | `reduction_production_lots_closing.test.sql`, `14-produzione-banco-lotti-r4.itest.ts` (collaudo 11) |
| 14 | R4 | «Ho sfornato 92» caricava a banco 100 (il previsto) | pezzi ottenuti dichiarati; il consumo resta infornate × ricetta ed è detto come calcolo | idem, e2e `993` Q2 |
| 15 | R4 | Ricetta modificata fra riepilogo e conferma: si applicava la versione vista prima | impronta della ricetta (`P0274`) | idem |
| 16 | R4 | Reinvio del completamento = «piano già completato», senza esito | il reinvio restituisce l'esito registrato | idem |
| 17 | R4 | Scarto e reso di materia prima non scalavano i lotti | `record_stock_exit`, `inventory_movement_lots`; lotto esplicito per il reso (`P0057`, `P0054`) | idem (collaudo 12) |
| 18 | R4 | La chiusura del banco trattava l'invenduto come scarto e la differenza di conteggio come vendita o scarto | contati, scartati, conservati (`counter_counts`); scarto mai oltre il contato (`P0058`) né oltre il saldo (`P0059`) | idem, e2e `993` Q4 |
| 19 | R4 | I prodotti con saldo negativo erano esclusi dalla pagina di chiusura | visibili, con avviso | e2e `993` Q4 |
| 20 | R5 | Piano con 2 infornate, «ho sfornato» 1, «completa il piano»: 3 infornate scaricate e 60 pezzi per 2 fatte | 093: le infornate dette contano fra quelle previste; riepilogo e ricevuta lo dichiarano | `reduction_quick_produce_plan.test.sql` (con la definizione 092: «riga 2 previste / 1 registrata, trovato 3/1»), `15-giornata-completa-r5.itest.ts` D |
| 21 | R5 | Un ritiro non si poteva chiudere dalla chat: serviva lo stato «In produzione», che il canale non sa impostare | i passi in mezzo si fanno da soli lungo le transizioni ammesse, dichiarati; la conferma non si salta | `status-path.test.ts`, `15-…-r5.itest.ts` (B06 e «ritiro in un gesto») |
| 22 | R5 | «cosa manca?» letto come «cosa manda?»; «cosa devo ordinare?» rispondeva con lo stato degli ordini | lessico e regola prima degli ordini | `interpret.test.ts` |
| 23 | R5 | Foto di una ricetta intestata «Ricetta» importata come «Ricetta 1» | l'intestazione non è il nome | `reading.test.ts`, `15-…-r5.itest.ts` (T15) |
| 24 | R5 | «è» divideva la frase come una congiunzione | «è» verbo non divide | `interpret.test.ts` |
| 25 | R5 | Movimento di magazzino: unità sempre «g» (primo invio rifiutato sui prodotti in litri); dopo un errore i menu mostravano un altro tipo e nessun ingrediente | unità dell'ingrediente; un errore non cancella né cambia i campi | e2e `994` C3–C4 |
| 26 | R5 | Lo stesso lotto scaduto compariva due volte in «Da confermare» | la voce si mostra dove ha la sua correzione | `today-focus.test.ts`, e2e `994` C1 |
| 27 | R5 | Collaudo R4 della chiusura parziale instabile: leggeva gli esiti per posizione (dipendeva da id casuali) | abbinamento per chiave, come sito e chat; nessun cambio al prodotto | `14-…-r4.itest.ts` |

## 6. Copertura per operazione, canale e ruolo

Campione: `reports/reduction-system/activity-sample.json`, fissato il 3 dicembre 2026 sulla base `d5f68fb`, prima
dell'implementazione. Regola: ogni attività conta una volta; il denominatore comprende anche quelle non supportate.
Cinque esclusioni dichiarate allora (impostazioni e cassa, nuovi fornitori, inviti e ruoli, configurazione iniziale,
collegamento del numero) e una attività automatica fuori dal rapporto (P01, lo scontrino della cassa: zero gesti).

Andamento della copertura strutturale: **12 → 35 (R1) → 39 (R2) → 40 (R3) → 41 (R4) → 43 (R5)** su 44.

**Titolare** · ruolo nel canale: titolare (owner)

| Id | Attività | Sito (alla base) | In chat alla base | In chat dopo R5 | Azione del registro | Gesti nella simulazione |
|---|---|---|---|---|---|---|
| T01 | Vedere il piano di oggi | Oggi | sì | sì | `production.plan_view` | 1 messaggio, 0 tocchi |
| T02 | Comunicare o cambiare il piano del giorno | Produzione → Nuovo piano → righe → Salva | sì | sì | `production.plan_set` | 1 messaggio, 1 tocco |
| T03 | Sapere cosa manca per il piano | Produzione → piano → fabbisogno | sì | sì | `production.requirements` | 1 messaggio, 0 tocchi |
| T04 | Applicare la settimana tipo | Produzione → Settimana tipo → Applica | sì | sì | `production.apply_template` | 1 messaggio, 1 tocco |
| T05 | Stato degli ordini ai fornitori | Ordini | sì | sì | `orders.status` | 1 messaggio, 0 tocchi |
| T06 | Preparare un ordine (bozza) | Ordini → Nuovo → righe → Salva | sì | sì | `orders.draft_create` | 1 messaggio, 1 tocco |
| T07 | Inviare un ordine | Ordini → ordine → Invia | sì | sì | `orders.send` | 1 messaggio, 1 tocco |
| T08 | Ordinare a un fornitore collegato a BakeryOs | Marketplace → Nuovo ordine → righe → Invia | sì | sì | `orders.shared_place` | 1 messaggio, 1 tocco |
| T09 | Annullare un ordine | Ordini → ordine → Annulla | sì | sì | `orders.cancel` | 1 messaggio, 1 tocco |
| T10 | Riepilogo della giornata | Oggi + Banco | sì | sì | `summary.today` | 1 messaggio, 0 tocchi |
| T11 | Quanto abbiamo venduto (ieri, settimana, periodo) | Vendite (ultime 50) / Analytics | no | sì | `sales.summary` | 1 messaggio, 0 tocchi |
| T12 | Prodotti più venduti | Analytics | no | sì | `sales.top_products` | 1 messaggio, 0 tocchi |
| T13 | Perché il costo di una ricetta è cambiato | Oggi → Costi → ricetta | no | sì | `costs.recipe_change` | 1 messaggio, 0 tocchi |
| T14 | Scorte sotto soglia | Magazzino (filtro) | sì | sì | `inventory.low_stock` | 1 messaggio, 0 tocchi |
| T15 | Importare una ricetta da foto | Ricette → Importa | sì | sì | `recipes.import` | 0 messaggi, 1 foto, 1 tocco |

**Amministrazione** · ruolo nel canale: collaboratore (baker)

| Id | Attività | Sito (alla base) | In chat alla base | In chat dopo R5 | Azione del registro | Gesti nella simulazione |
|---|---|---|---|---|---|---|
| A01 | Documenti e fatture da verificare | Documenti (filtro) | no | sì | `documents.query` | 1 messaggio, 0 tocchi |
| A02 | Archiviare un DDT o una fattura (foto o PDF) | Documenti → Nuovo → file + testata + righe | no | sì | `documents.archive_source` | 0 messaggi, 1 foto, 1 tocco |
| A03 | Collegare un documento all'ordine e confrontarlo | Documento → Collega → Verifica | no | sì | `documents.match` | 1 messaggio, 1 tocco |
| A04 | Chiudere un'anomalia del confronto | Documento → anomalia → Risolvi | no | sì | `documents.resolve_anomaly` | 1 messaggio, 1 tocco |
| A05 | Applicare i prezzi di una fattura verificata | Documento → Prezzi → Applica | no | sì | `documents.apply_prices` | 1 messaggio, 1 tocco |
| A06 | Trovare gli scontrini di un giorno | Vendite (lista) | no | sì | `sales.receipts` | 1 messaggio, 0 tocchi |
| A07 | Spesa e incassi del periodo | Analytics | no | sì, con limite ¹ | `sales.summary` + `purchases.spend` | 2 messaggi, 0 tocchi |

**Ricevimento** · ruolo nel canale: collaboratore (baker)

| Id | Attività | Sito (alla base) | In chat alla base | In chat dopo R5 | Azione del registro | Gesti nella simulazione |
|---|---|---|---|---|---|---|
| R01 | Cosa deve arrivare oggi | Ricevimenti | no | sì | `receipts.query` | 1 messaggio, 0 tocchi |
| R02 | Registrare un arrivo sull'ordine (anche parziale) | Ricevimenti → ordine → quantità per riga → Conferma | no | sì | `receipts.record` | 1 messaggio, 1 tocco |
| R03 | Registrare «arrivato tutto» | Ricevimento → Segna tutto → Conferma | no | sì | `receipts.receive_all` | 1 messaggio, 1 tocco |
| R04 | Registrare un arrivo senza ordine | Ricevimenti → Nuovo → righe → Conferma | no | sì | `receipts.record_without_order` | 1 messaggio, 2 tocchi |
| R05 | Aprire il ricevimento dalla foto del DDT | Ricevimenti → Nuovo → foto | no | sì | `receipts.open_from_document` | 0 messaggi, 1 foto, 1 tocco |
| R06 | Scansionare i colli con il lettore | Ricevimento → Scanner (per collo) | no | **no** | — | — |
| R07 | Merce in scadenza | Magazzino → Lotti | no | sì | `inventory.expiring` | 1 messaggio, 0 tocchi |

**Laboratorio** · ruolo nel canale: collaboratore (baker)

| Id | Attività | Sito (alla base) | In chat alla base | In chat dopo R5 | Azione del registro | Gesti nella simulazione |
|---|---|---|---|---|---|---|
| L01 | Cosa preparo oggi | Oggi / Produzione | no | sì | `production.plan_view` | 1 messaggio, 0 tocchi |
| L02 | Registrare una produzione fatta | Scarica per ricetta → ricetta → infornate → Conferma | no | sì | `production.quick_produce` | 1 messaggio, 1 tocco |
| L03 | Registrare l'ottenuto diverso dal previsto | non disponibile | no | sì | `production.quick_produce` | 1 messaggio, 1 tocco |
| L04 | Chiudere il piano del giorno | Produzione → piano → Completa → conferma | no | sì | `production.plan_complete` | 1 messaggio, 1 tocco |
| L05 | Quanto ne abbiamo di un ingrediente | Magazzino → cerca | no | sì | `inventory.stock` | 1 messaggio, 0 tocchi |
| L06 | Conteggio di una materia prima | Magazzino → Movimento → Conta e rettifica | no | sì | `inventory.count` | 1 messaggio, 1 tocco |
| L07 | Scarto di una materia prima | Magazzino → Movimento → Scarto | no | sì | `inventory.waste` | 1 messaggio, 1 tocco |

**Banco** · ruolo nel canale: collaboratore (baker)

| Id | Attività | Sito (alla base) | In chat alla base | In chat dopo R5 | Azione del registro | Gesti nella simulazione |
|---|---|---|---|---|---|---|
| B01 | Cosa c'è al banco | Banco | no | sì | `counter.remaining` | 1 messaggio, 0 tocchi |
| B02 | Buttare un prodotto finito | Banco → Scarto | no | sì | `counter.waste` | 1 messaggio, 1 tocco |
| B03 | Chiusura di fine turno | Banco → Chiusura → quantità per riga → Conferma | no | sì | `counter.close` | 1 messaggio, 1 tocco |
| B04 | Prenotazioni e ritiri di oggi | Banco → Ritiri | no | sì | `bookings.query` | 1 messaggio, 0 tocchi |
| B05 | Prendere una prenotazione | Vendite → Ordini cliente → Nuovo | no | sì | `bookings.create` | 2 messaggi, 1 tocco |
| B06 | Segnare un ritiro consegnato | Ritiro → Consegnato (+ form vendita) | no | sì | `bookings.set_status` | 1 messaggio, 1 tocco |
| B07 | Cercare uno scontrino | Vendite (lista) | no | sì | `sales.receipts` | 1 messaggio, 0 tocchi |

**Consultazione** · ruolo nel canale: sola lettura (viewer)

| Id | Attività | Sito (alla base) | In chat alla base | In chat dopo R5 | Azione del registro | Gesti nella simulazione |
|---|---|---|---|---|---|---|
| V01 | Leggere scorte, piano e vendite senza poter scrivere | sito in sola lettura | no | sì | `inventory.stock` | 1 messaggio, 0 tocchi |

¹ A07 «Spesa e incassi del periodo»: in chat si leggono la spesa degli ordini ricevuti e il valore degli scontrini,
cioè ciò che mostra Analytics. BakeryOS non registra pagamenti in nessun canale: «incassi» veri non esistono né sul
sito né in chat. Chi non accetta questa equivalenza legga **42 su 44** (95,5%).

Per canale: WhatsApp e Telegram usano lo stesso motore e lo stesso registro; il collaudo `09-telegram` confronta le
risposte sulla stessa frase. Telegram resta un banco di prova, attivo solo su database locale. Il sito conserva
tutte le 44 attività.

## 7. Gesti eliminati

| Gesto che non serve più | Controllo automatico che lo sostituisce | Prova |
|---|---|---|
| Il titolare che riporta in BakeryOS ciò che i colleghi gli dicono | ogni persona scrive al canale con il proprio ruolo | `11-ruoli-conferma-recupero.itest.ts` |
| Riscrivere sul sito ciò che si è già detto in chat (o viceversa) | la proposta è una riga sola, confermabile da entrambe le parti | idem; e2e `85-whatsapp` |
| Ripetere un comando «per sicurezza» dopo una risposta persa | chiave di comando e recupero: un solo effetto | idem; `reduction_commands_count.test.sql` |
| Leggere il saldo, calcolare la differenza, scrivere la rettifica | «Ho contato 8 kg»: differenza calcolata sotto lock | `07-errori-e-conteggi.itest.ts` |
| Registrare a mano le vendite del banco | lo scontrino della cassa registra e scarica da solo | `12-vendite-pos.itest.ts`; e2e `991` |
| Secondo form di vendita alla consegna di una prenotazione (regime POS) | «Consegnato» chiude il ritiro e basta | e2e `991` P7 |
| Controllare a mano se uno «zero» è vero | copertura del giorno dichiarata accanto al numero | e2e `991` P4 |
| Ricopiare le righe di un DDT già fotografato o caricato | identità del documento: lo stesso file o numero riprende ciò che c'è | `13-…-r3.itest.ts` (collaudo 6) |
| Confrontare a occhio documento, ordine e ricevuto | confronto a tre con la causa scritta | idem (collaudi 8–9); e2e `992` |
| Aggiornare i prezzi ingrediente per ingrediente dopo una fattura | «Applica i prezzi della fattura …»: prima → dopo, una conferma | idem (collaudo 10) |
| Passare fra quattro voci di menu per seguire una consegna | una voce «Magazzino», l'ordine porta ai suoi ricevimenti e documenti | e2e `992` M1, D3 |
| Correggere il banco quando la resa è diversa dal previsto | pezzi ottenuti nella stessa registrazione | `14-…-r4.itest.ts`; e2e `993` Q2 |
| Ridurre i lotti a mano dopo uno scarto o un reso | registro e lotti nella stessa transazione | idem (collaudo 12) |
| Due registrazioni a fine giornata (scarto + rettifica) | chiusura con contati, scartati, conservati | idem; e2e `993` Q4 |
| Aprire uno per uno N avvisi con la stessa causa | una voce per causa; dove è dimostrato, una correzione li chiude tutti | `15-…-r5.itest.ts` B (30 scontrini → 1 voce); e2e `994` C1 |
| Ricopiare tipo, ingrediente e unità nello scarto | la correzione si apre già compilata | e2e `994` C3 |
| Riscrivere i campi dopo un errore del movimento | un errore non cancella nulla | e2e `994` C4 |
| Segnare «In produzione» e «Pronto» prima di «Consegnato» | «ha ritirato»: i passi in mezzo si fanno da soli | `15-…-r5.itest.ts` D |
| Togliere a mano dal piano le infornate già dette (o subire il doppio conteggio) | «ho sfornato» conta fra le infornate del piano | `reduction_quick_produce_plan.test.sql` |
| Aprire Oggi › Costi o Analytics per una domanda | «perché il costo … è cambiato?», «quanto abbiamo speso?», «cosa c'è da decidere?» | `15-…-r5.itest.ts` A |

## 8. Misure per persona e del 90%

Tre cose diverse, da non confondere.

| Livello | Che cosa significa | Valore |
|---|---|---|
| **Obiettivo** | il 90% delle attività quotidiane di ogni persona si conclude in chat | 90% |
| **Strutturale** | l'azione esiste nel registro ed è permessa al ruolo (`reduction-coverage.test.ts`) | 43 su 44 = 97,7% (lettura prudente senza A07: 42 su 44 = 95,5%) |
| **Simulato** | ogni attività svolta in chat dalla persona con il ruolo giusto, fino all'effetto sul gestionale, su servizi e database veri locali (`reports/reduction-system/day-simulation.json`) | 43 su 44 = 97,7% |
| **Sul campo** | persone vere in giornate vere | **non misurato** |

Risultato simulato per persona (collaudo `15-giornata-completa-r5`, corsa del 3 dicembre 2026):

| Persona | Attività del campione | Concluse in chat (simulato) | Messaggi scritti | Foto | Tocchi di conferma o scelta | Chiamate al modello |
|---|---|---|---|---|---|---|
| titolare | 15 | 15 (100%) | 14 | 1 | 7 | 1 |
| amministrazione | 7 | 7 (100%) | 7 | 1 | 4 | 1 |
| ricevimento | 7 | 6 (86%) | 5 | 1 | 5 | 1 |
| laboratorio | 7 | 7 (100%) | 7 | 0 | 5 | 0 |
| banco | 7 | 7 (100%) | 8 | 0 | 4 | 0 |
| consultazione | 1 | 1 (100%) | 1 | 0 | 0 | 0 |
| **Totale** | 44 | 43 (97.7%) | 42 | 3 | 25 | 3 |

Come leggere la tabella:

- È una giornata **sintetica**: frasi scritte da chi ha costruito il sistema, catalogo di cinque ingredienti e tre
  ricette, nessun errore di battitura imprevisto, nessuna attesa. Dice che il percorso esiste e arriva in fondo;
  non dice quanto tempo fa risparmiare né quante volte una persona vera tornerà al sito.
- Il ricevimento è all'86% (6 su 7): sotto l'obiettivo per quella persona. L'attività che manca è la scansione dei
  colli con il lettore (R06), che non ha un gesto equivalente in chat e **non è stata tolta dal denominatore**.
- Due attività chiedono due tocchi invece di uno (una scelta prima della conferma): chiudere un'anomalia quando ce
  n'è più d'una (A04) e la merce arrivata senza ordine (R04). Due attività chiedono due messaggi: la prenotazione
  senza nome (B05, il nome viene chiesto) e spesa + scontrini (A07, due domande).
- Il modello (MiMo) è stato chiamato solo per le tre foto: nessuna chiamata per il testo scritto.
- Il conteggio delle azioni del registro (43) e il numero di test **non** sono la misura del 90% e non vengono usati
  per dichiararlo.

**Che cosa serve per la misura sul campo:** WhatsApp reale collegato, almeno una pasticceria con cassa collegata,
due settimane di uso per ruolo; per ogni attività del campione: conclusa in chat sì/no, ritorni al sito, richieste
di aiuto, tempo. Il campione e la regola del denominatore sono già fissati e non vanno cambiati.

## 9. Collaudi obbligatori (§10 della specifica)

| # | Collaudo | Prova | Stato |
|---|---|---|---|
| 1 | Testo, vocale, foto: stessa proposta; chiamate al modello misurate | `02-produzione`, `07-errori-e-conteggi` (misura per ingresso), `15-…-r5` (chiamate = foto) | eseguito, con MiMo **simulato** |
| 2 | Telegram e WhatsApp simulato: stesso contratto | `09-telegram.itest.ts`; e2e `86-telegram` | eseguito |
| 3 | Conferma in chat e sul sito, doppio tocco, risposta persa, riavvio | `11-ruoli-conferma-recupero.itest.ts`; `15-…-r5` D | eseguito |
| 4 | Proposta vecchia dopo modifica, cambio ruolo, revoca | `11-…` | eseguito |
| 5 | Altra organizzazione, viewer, chiamata diretta, divieti con input manipolato | `06-divieti`, `01-identita`, `11-…`; `whatsapp_channel.test.sql` | eseguito |
| 6 | DDT già acquisito, stessa foto, secondo PDF, completamento parziale | `13-ricevimento-documenti-r3` | eseguito |
| 7 | Due scansioni simultanee; retry | `13-…`; `reduction_receiving_documents.test.sql` | eseguito |
| 8 | Ordine 10 kg, consegne 6 e 4, fattura cumulativa, g/kg | `13-…`; e2e `992` D2 | eseguito |
| 9 | Righe copiate dall'ordine, fonte tagliata, allegato fallito, aggiornamento interrotto | `13-…`; e2e `992` D1 | eseguito |
| 10 | Prezzi frazionari, variazione piccola, fattura tardiva | `13-…`; e2e `992` D4 | eseguito |
| 11 | Produzione reinviata, ricetta modificata, piano dopo la rapida, ottenuto diverso | `14-produzione-banco-lotti-r4`; `reduction_production_lots_closing.test.sql`; `reduction_quick_produce_plan.test.sql` | eseguito |
| 12 | Conteggio con movimento concorrente, scarto sopra saldo, reso di lotto | `14-…`; `reduction_commands_count.test.sql` (`P0271`); `reduction_production_lots_closing.test.sql`; `concurrency/counter_close_two_devices.sh` | eseguito |
| 13 | Due casse stesso numero, retry, eventi fuori ordine, oltre 25 da ricollegare | `12-vendite-pos`; `reduction_pos_regime_sales_days.test.sql` | eseguito |
| 14 | Acconto e saldo, ritiro successivo, rimborso senza ritorno merce, reso parziale, fattura collegata allo scontrino | — | **non eseguito**: pagamenti, acconti, resi parziali e riferimento alla prenotazione non arrivano dalla cassa; manca il contratto del provider. Provato solo: storno dell'intero scontrino e ritiro senza seconda vendita (e2e `991` P7) |
| 15 | Più di 50 scontrini, annulli, cambio giorno Europe/Rome | `12-…`; SQL 090; e2e `991` P4 | eseguito |
| 16 | Scontrino non consegnato rilevato dalla quadratura; fonte assente dichiarata | `12-…`; SQL 090; e2e `991` P4 | eseguito, con una chiusura cassa di forma **ipotizzata** |
| 17 | Regime POS: vecchi URL e `sales.record` non creano vendite | `12-…`; e2e `991` P3, P5 | eseguito |
| 18 | Navigazione desktop e mobile | e2e `991` P1, `992` M1, `993` Q1, `994` C1 | eseguito |
| 19 | Giornata per ruolo, cambio turno, rete intermittente; telefono, tablet 768 px, tastiera, grafico con tabella | `15-giornata-completa-r5`; e2e `994` C2–C5, `991` P6 | eseguito (simulato) |

## 10. Test effettivamente eseguiti

Numeri delle corse fatte in questo lavoro, per incremento. Ogni riga è la corsa di chiusura di quell'incremento.

| Gate | R1 | R2 | R3 | R4 | R5 |
|---|---|---|---|---|---|
| `tsc --noEmit` | pulito | pulito | pulito | pulito | pulito |
| Test unitari (vitest) | 990 | 1030 | 1072 | 1105 | 1152 (110 file) |
| Lint | 0 errori | 0 errori | 0 errori | 0 errori, 42 avvisi | 0 errori, 42 avvisi (gli stessi di R4) |
| Build | ok | ok | ok | ok | ok |
| Suite SQL, catena da zero | 39 | 40 | 41 | 42 | 43 |
| Suite SQL dopo l'upgrade dalla base storica | — | — | — | 42 | 43 |
| Integrazione del canale (servizi e DB veri, trasporto e MiMo simulati) | 174 | 192 | 219 | 237 | 298 (15 file) |
| e2e da zero (Playwright, stack locale) | 139 passati, 2 saltati, 1 fallito ² | 143 passati ³ | 156 passati, 2 saltati | 161 passati, 2 saltati | 167 passati, 2 saltati, 0 falliti |

² R1: H6 asseriva la vecchia regola «solo il titolare»; riallineata e rieseguita con R2.
³ R2: due spec con asserzioni errate (87-H6, 991-P5) corrette e rieseguite da sole (9 e 10 passati).

Test saltati nella corsa e2e di R5: due, gli stessi di R4, entrambi per una condizione dei dati di prova e non per un difetto: **A8** (la checklist di attivazione non compare perché l'organizzazione del seed è già attivata) ed **E35** (nessun piano aperto nel seed al momento della prova). Non sono contati fra i passati.

Non è stato eseguito nulla contro: Meta/WhatsApp reale, Telegram reale, OpenCode/MiMo reale, una cassa reale,
email reali, Supabase o Railway di produzione.

## 11. Prerequisiti mancanti e cose non verificate

| Che cosa manca | Che cosa blocca | Che cosa non blocca |
|---|---|---|
| Numero WhatsApp Business e app Meta collegati | prova del canale reale (firma, consegna, pulsanti, media veri) | tutto il motore, provato con trasporto simulato e con Telegram in locale |
| Endpoint MiMo reale nelle prove | qualità vera della trascrizione di vocali e foto | il trattamento dell'uscita (JSON validato, parti illeggibili, foto tagliata) |
| Specifiche o campioni del provider di cassa | collaudo 14; forma reale di chiusura giornaliera, sconti, resi parziali, pagamenti; attivazione del regime POS su un'attività vera | il regime POS e la quadratura sulla forma ipotizzata |
| Una pasticceria in uso reale | la misura sul campo del 90% | la misura strutturale e quella simulata |
| Incarico di rilascio | migrazioni 088–093 in produzione, deploy, push | nulla del codice |

Altre cose non verificate: prestazioni con volumi reali; accessibilità con uno screen reader vero (verificati
tastiera, fuoco visibile, bersagli da 44 px, tabella equivalente); browser diversi da Chromium.

## 12. Limiti dichiarati

Sono elencati per fase nell'ADR 015 («Limiti dichiarati di R2 / R3 / R4 / R5»). I più rilevanti per chi usa il prodotto:

- Nessun «incasso»: i pagamenti non sono fra i dati. Si parla di valore degli scontrini.
- Lo scontrino non è legato alla prenotazione che consegna.
- Il consumo degli ingredienti è un calcolo (infornate × ricetta), non una misura; le dosi non hanno storico.
- La quota di magazzino senza lotto è dichiarata, non compensata, e non entra nella coda per cause.
- Dalla chat non si fanno: impostazioni, nuovi fornitori, collegamenti di cassa, reso al fornitore, scansione dei colli.
- L'interprete è a regole: ciò che non riconosce resta senza effetto e lo dice.
- Limiti di frequenza del canale in memoria del processo (una sola istanza).
- `lib/database.types.ts` è aggiornato a mano per le RPC nuove.

## 13. Migrazione e recupero

Nessuna migrazione di questo lavoro è stata applicata in produzione da questo incarico, che non ha mai avuto accesso in scrittura alla produzione; lo stato dichiarato in `PRODUCTION_ROLLOUT.md` è «non applicata» per tutte, 088 compresa. Ordine obbligato, prima del deploy dell'app:

**088 → 089 → 090 → 091 → 092 → 093 → deploy.**

| Migrazione | Contenuto | Rilascio e rollback |
|---|---|---|
| 088 | canale WhatsApp (già nel ramo base) | `PRODUCTION_ROLLOUT.md` §26 (ha un file di rollback dedicato, escluso dalla catena) |
| 089, 090 | chiavi di comando, conteggio, ruoli del canale; regime delle vendite e giorni | §27 |
| 091 | identità dei documenti, scansioni, regola dei prezzi | §28 |
| 092 | produzione, lotti, chiusura del banco | §29 (tre funzioni ricreate: va applicata in una transazione, prima del deploy) |
| 093 | «ho sfornato» sul piano | §30 (una funzione; l'app regge anche senza) |

Ogni paragrafo ha pre-check in sola lettura, post-check e rollback. Dopo il rilascio: il regime POS resta `manual`
per ogni organizzazione finché il titolare non lo attiva, e non va attivato prima di aver verificato la cassa reale.

Recupero durante l'uso: una conferma interrotta si riprende da sola (azioni con chiave) o dichiara l'esito incerto
una volta; una proposta rimasta aperta si chiude dalla chat o da «Da confermare»; uno scontrino non registrato
resta visibile in Analytics › scontrini fermi e riparte al reinvio della cassa o dopo il collegamento del prodotto.

Per provare tutto da zero in locale (mai contro la produzione):

```bash
npm run db:local
```

```bash
bash scripts/db/upgrade-check.sh
```

```bash
bash scripts/e2e/local.sh all
```

```bash
bash scripts/e2e/local.sh whatsapp
```

## 14. Documenti, manuali, screenshot

- ADR: `docs/adr/015-reduction-system.md` (decisioni, com'è fatto per fase, limiti, misura), `docs/adr/014-whatsapp-channel.md` (mappa delle 43 azioni).
- Guide per chi modifica il codice: `modules/whatsapp/AGENTS.md`, `modules/inventory/AGENTS.md`, `supabase/AGENTS.md`.
- Manuale nell'app (`/help`, `lib/help/content.ts`): giornata, produzione, vendite, ordini cliente e ritiri, correzioni; aggiornato a ogni fase.
- Rilascio: `supabase/migrations_v2/PRODUCTION_ROLLOUT.md` §26–§30.
- Misure: `reports/reduction-system/activity-sample.json` (campione), `reports/reduction-system/day-simulation.json` (risultato simulato).
- Screenshot delle prove e2e in `e2e/artifacts/screenshots/` (cartella non versionata; si rigenerano con la suite). Per R5:
  `C1-coda-per-cause-desktop`, `C2-coda-per-cause-telefono`, `C2-coda-per-cause-tablet-768`, `C3-scarto-con-contesto`, `C5-vendite-tabella-768`.
