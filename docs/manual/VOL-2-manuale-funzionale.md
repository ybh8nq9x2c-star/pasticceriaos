# VOLUME 2 — Manuale funzionale per area utente

> Collana: **Manuale BakeryOS** · [Indice](INDEX.md) · Ogni area: scopo → schermate → azioni → cosa succede nel sistema → collegamenti → esempio reale.

---

## Orientarsi nella console (F0)

Da desktop, la navigazione principale della pasticceria ha cinque voci.

| Voce | Dove porta |
|---|---|
| **Come va** | La prossima cosa da fare, i tre numeri di oggi e i collegamenti di approfondimento |
| **Da confermare** | Feed Attività, accesso alle cose da fare e alle bozze di oggi |
| **Banco** | Vendita a tap, ritiri e chiusura banco |
| **Setup** | Ricettario e accesso alle anagrafiche dal menu di servizio |
| **Impostazioni** | Configurazione del workspace |

Il **menu di servizio** contiene Guida e la sezione espandibile **Operativo** con Produzione, Scarica per ricetta, Vendite, Ordini, Ricevimenti, Documenti, Magazzino, Movimenti, Ingredienti, Fornitori, Analytics e Attività. Ad esempio, per aprire il wizard della cassa da Vendite scegli **Operativo → Vendite → POS**. I collegamenti salvati continuano a funzionare.

Su telefono, la barra rapida resta **Oggi · Laboratorio · Banco · Magazzino**. Apri **Altro** per Guida, Setup, Impostazioni e **Operativo**. L’icona Attività in alto apre lo stesso feed di **Da confermare**.

## 2.1 Come va — `/dashboard`

1. **Cosa devo fare adesso?** Mostra il problema più urgente tra consegne da controllare, lotti, invii, chiusura e bozze. «E N altre cose» apre **Da confermare → Cose da fare oggi**. «Tutto sotto controllo» appare con l’orario quando tutte le fonti della schermata sono state lette. Una fonte non disponibile appare con il suo nome e l’orario del tentativo.
2. **Come sta andando.** Venduti, invenduti da scarti registrati e rimasti dal registro del banco di oggi. I rimasti vanno contati al termine del turno. Una fonte illeggibile lascia il riepilogo senza cifre e segnala il guasto.
3. **Tutto il resto.** Apri il riquadro per Ordini e documenti, Scorte dettagliate e Attività. In **Da confermare → Bozze e dettaglio di oggi** ritrovi la coda di ripresa, i contesti Titolare/Laboratorio/Banco, l’agenda, i KPI, la ricerca e i primi passi. Puoi aprire anche `/dashboard/dettaglio` direttamente.

La nota WhatsApp indica le attività previste per il canale in preparazione. Le operazioni di oggi si svolgono dai percorsi web.

**Esempio.** Il mattino un lotto in scadenza ha priorità su una consegna attesa. Tocca **Vedi i lotti** per controllarlo e **e 1 altra cosa** per trovare la consegna. La sera puoi aprire **Chiudi il banco** e confrontare il registrato con il conteggio.

Al **Banco** trovi Vendita rapida, Ritiri di oggi e Chiusura. Con più prodotti a banco scegli quello da aggiungere nel selettore. I pezzi già aggiunti restano nella vendita fino alla conferma. Le rimanenze per prodotto restano consultabili in Magazzino → Banco. Nella scheda delle scorte trovi saldo e fonte, ultimi movimenti e il gesto di conteggio o rettifica. **Dettaglio e storico** apre lotti, quantità attese ed eventuali fabbisogni separati dal saldo.

## 2.2 Produzione — `/production`, `/production/new`, `/production/[id]`, `/quick`, `/template`

- **Scopo**: pianificare cosa produrre e — momento contabile — **confermare** la produzione fatta: −materie prime, +prodotti finiti.
- **Schermate**: lista piani (stati con badge, promemoria "da confermare" per piani passati); **nuovo piano** (server-first P0-1: ricette/suggerimenti/ordini-cliente di oggi precaricati; fabbisogno LIVE via server action con debounce, errori visibili con Riprova; "Riparti da un piano" precompila dall'ultimo; "+ Aggiungi al piano" copre gli ordini cliente della data); **produzione veloce** (`/quick`: registra a posteriori senza pianificare); **template settimanale** (`/template`: griglia per giorno, applicata al volo).
- **Dettaglio piano**. In **L’atto** trovi l’anteprima dei consumi e **Conferma produzione eseguita**. Il pulsante apre il dialog con la scelta. Se gli ingredienti mancano puoi preparare le bozze per fornitore. A piano completato, **L’atto** mostra il resoconto con effetti, autore e righe saltate. **Cosa produco** elenca ricette, infornate e porzioni. Aprendo **Dettaglio** trovi fabbisogno con costo stimato, note e, dopo la conferma, rimanenze, movimenti e lotti usati o saltati.
- **Cosa succede alla conferma**: RPC `complete_production_plan` v4 (050) in UNA transazione: per ogni ingrediente della BOM movimento `production_usage` negativo **convertito all'unità di magazzino** (043; non convertibile ⇒ skip dichiarato); per ogni ricetta movimento `production_output` positivo (`batch_count × yield`); stato piano `completed`. Idempotente: un piano completato non si ricompleta.
- **Regole di dominio**: è l'UNICO punto che tocca entrambi i ledger. Nessun auto-completamento: i piani passati restano "da confermare" finché un umano non conferma.
- **V5 — prima del sì (preflight)**: il dialog di «Conferma produzione eseguita» mostra, con le stesse regole della RPC (`modules/production/preflight.ts`), il consumo **per ingrediente con unità** e il saldo dopo, i **lotti FEFO** che verranno usati, la quota senza lotto e le righe da decidere: unità non convertibile («non verrà scaricata · Correggi ricetta →»), scorta insufficiente («andrà a −X»), **lotto scaduto non usato**. Il bottone dice la scelta: «Sì, ho prodotto questo», «Conferma con N righe saltate» o «Conferma anche sotto zero». Un errore resta nel dialog, accanto al comando. Le infornate già registrate dalla produzione rapida sono indicate e non si riscaricano.
- **V5 — lotti scaduti (066)**: l'allocazione FEFO salta i lotti con scadenza prima di oggi (giorno di Roma; scade oggi = ancora usabile). Il movimento resta l'intera quantità: la quota non coperta da lotti validi è «senza lotto». L'esito elenca i lotti scaduti non usati.
- **V5 — fabbisogno senza fattore 1 silenzioso**: nel piano nuovo una riga ricetta in un'unità non convertibile non viene più contata come se lo fosse: l'ingrediente mostra «unità da correggere», la riga è esclusa dal calcolo (come alla conferma) e c'è «Correggi ricetta →». Resta da allineare la vista SQL `v_ingredient_requirements` del dettaglio piano (VOL-8).
- **V5 — bozza e ritentativo**: il piano nuovo si salva come **bozza su questo dispositivo** (punto di ripresa con la riga aperta, «Riparti dalla bozza» / «Scarta» con conferma); «Riparti da un piano» e «Da capo» chiedono conferma se sostituiscono ricette già inserite; «+ Aggiungi al piano» mostra la **ricevuta di passaggio** prenotazioni → piano (proposto / inserito / alzato / già coperto, personalizzate da pianificare a mano). Il salvataggio porta una chiave di richiesta (ADR 008, migration 067): un ritentativo non crea un secondo piano né urta la data «già occupata».
- **V5 — esito**: dopo la conferma, in testa a `CompletionReportCard` c'è la ricevuta di passaggio (chi ha confermato e quando dal registro, cosa è stato scalato e messo a banco, residuo, prossima azione: «Correggi la ricetta…», «Rivedi i lotti scaduti» o «Vedi i movimenti del piano»). La produzione rapida dice cosa è cambiato («2 ingredienti scalati · 10 pz a banco · …») e porta al piano di oggi.
- **Collegamenti**: ordini cliente (fabbisogno), magazzino (copertura), ordini fornitore (bozze dai mancanti), rimanenze teoriche (produced).
- **Esempio**: martedì sera il capo-laboratorio apre `/production/new`: il form è già precompilato col piano dell'ultimo martedì; vede "2 ordini cliente con ritiro domani" e li aggiunge; il fabbisogno segna burro in rosso → "Ordina →" prefillato; salva. Mercoledì a fine turno scegli **Conferma produzione eseguita** → il magazzino ingredienti scende, i finiti salgono.

## 2.3 Vendite (area commerciale unica) — `/sales`, `/sales/new`, `/sales/[id]`, `/sales/pos`, `/sales/inbox`

- **Scopo**: tutto il commerciale in un posto: scontrini (POS+manuali), prenotazioni, salute della cassa. Apri **Operativo → Vendite** nel menu di servizio. Le tab interne sono Panoramica · Ordini cliente · POS.
- **Hub `/sales`**: KPI di oggi (n. vendite, incasso, "da risolvere"), **PosStatusCard** (stato onesto: Non collegato / In collaudo / N da collegare / N falliti / Attivo + UNA CTA contestuale da `derivePosCta`, pura e testata), prossimi ritiri, vendite recenti con storno.
- **Vendita manuale `/sales/new`**: righe dinamiche, ricetta opzionale per riga (senza → registrata ma non dedotta), ID scontrino prefillato, CTA sticky. Scrive via `ingestSale('manual')` → RPC `ingest_sale` (atomica, idempotente su org+source+externalSaleId) → `sale_deduction` sui finiti per le righe risolte.
- **Dettaglio `/sales/[id]`**: per ogni riga il prodotto POS e la **ricetta da cui è stato dedotto** (rende ovvio un mapping sbagliato); stati riga `deducted/unlinked/no_bom/unit_mismatch`; link diretto "Collega «SKU»" al wizard con highlight.
- **Wizard POS `/sales/pos`** (6 step con stato reale, mai spunte finte): 1 provider (MiPOS) · 2 webhook URL copiabile + verifica secret server · 3 **store/merchant self-service** (`savePosConfig`, guardia "store già collegato ad altra org") · 4 prova dry-run senza scritture + scontrino reale · 5 mappatura prodotti (suggerimento fuzzy preselezionato, porzioni/unità, aggiunta manuale — superficie UNICA di mapping) · 6 "Tracking attivo" quando `readyForLive`. "Ricontrolla stato" aggiorna dopo passi esterni. `/settings/pos` redirige qui (highlight preservato).
- **Scontrini della cassa `/sales/inbox`** (ex Inbox POS): ogni scontrino con stato (`Ricevuto/Elaborato/Non importato/Stornato`), righe non collegate, errore leggibile, «Dati ricevuti dalla cassa» ispezionabili, **Riprova importazione** (replay idempotente) / **Collega prodotto e aggiorna la quantità** (relink post-mapping), banner riconciliazione ultimi 7 giorni (giorni con mismatch POS↔sistema).
- **Regole**: la vendita scala SOLO finiti; unlinked = registrata senza scarico; storno = movimenti inversi; duplicati impossibili per UNIQUE.
- **V5 — ricevuta della vendita**: dopo «Registra vendita» si apre `/sales/[id]?registrata=1` con la ricevuta di passaggio: «Vendita registrata · banco aggiornato» oppure **«Vendita registrata, banco non scalato per N righe»**, chi l'ha registrata, i prodotti scalati, le righe da collegare e il comando **«Collega e aggiorna»**: si sceglie la ricetta per riga e il banco scala la quantità venduta (RPC esistente `relink_sale_lines`, nessuna RPC nuova; il service verifica che la ricetta sia attiva nell'org). Finché resta qualcosa da collegare la ricevuta resta visibile.
- **V5 — bozza della vendita manuale**: il form si salva come bozza su questo dispositivo (righe, scontrino, riga aperta). Se l'invio fallisce si riprova con **lo stesso ID scontrino**: `ingest_sale` restituisce la vendita esistente, niente doppio scarico. Arrivando da «Consegnato» la testata mostra la ricevuta del passaggio prenotazione → consegna («banco non ancora scalato: serve la vendita»).
- **Esempio**: arriva un void da MiPOS per lo scontrino 4512 → evento `reversal` → storno automatico, i 2 cannoncini tornano nel ledger finiti; in inbox la riga è "Stornato" con link alla vendita.

## 2.4 Ordini cliente — `/customers`, `/customers/new` (tab dell'area Vendite)

- **Scopo**: prenotazioni con ritiro (torte su ordinazione) che **alimentano il fabbisogno di produzione**.
- **Schermate**: lista raggruppata per data ritiro ("★ Oggi"), filtro In corso/Storico, badge canonici, avanzamento stato 1-tap (`pending→confirmed→in_production→ready→delivered`); form nuovo ordine (cliente, data/ora ritiro, righe con ricetta opzionale, acconto/totale — [NewCustomerOrderForm](../../app/(main)/customers/new/NewCustomerOrderForm.tsx)).
- **Cosa succede**: insert ordine+righe (`modules/customers`; ⚠️ non atomico, vedi VOL-8), transizioni validate nel service (`CUSTOMER_ORDER_TRANSITIONS`). **Nessun movimento di stock**: se ne occupa la produzione (fabbisogno) e — manualmente — la vendita al ritiro.
- **Limiti noti**: niente pagina dettaglio; transizioni senza history (quindi chi/quando ha segnato «consegnato» non è registrato: la ricevuta lo dichiara).
- **V5**: dopo «Registra ordine» la lista mostra la **ricevuta della prenotazione** (`/customers?creata=…`): ritiro, righe con ricetta proposte al piano di quel giorno, personalizzate da pianificare a mano, «Pianifica il giorno del ritiro →» (`/production/new?data=…`). La registrazione porta una chiave di richiesta (ADR 008): un secondo tap dopo una risposta persa restituisce la stessa prenotazione («già registrata»), senza doppioni.
- **Esempio**: sabato la cliente ordina una Sacher per venerdì: il banconista la registra in 40 secondi; giovedì sera il capo-laboratorio, creando il piano di venerdì, vede "1 ordine cliente con ritiro" e lo aggiunge al piano con un tap.

## 2.5 Ricette — `/recipes`, `/recipes/new`, `/recipes/[id]`, `/recipes/[id]/costo`, `/recipes/[id]/edit`, `/recipes/import`

- **Scopo**: anagrafica prodotti finiti: BOM, porzioni, prezzo di vendita → base di produzione, food cost e mappature POS.
- **Schermate**: lista (server), dettaglio (BOM, costi — server), edit (form client con props server), **import assistito** (`/recipes/import`, modulo `recipe-import`): testo/CSV/PDF, parsing deterministico + AI opzionale (Gemini/Claude, solo preview: niente si salva senza conferma; senza API key la feature è spenta e l'import resta deterministico), softening errori, mapping colonne, dedupe.
- **Cosa succede**: CRUD via `catalog` service; la BOM è ciò che `complete_production_plan` esplode. Nuova ricetta server-first (P0-1).
- **Esempio**: il titolare incolla il ricettario Excel esportato in CSV → 34 ricette riconosciute, 3 righe ambigue evidenziate → conferma → tutte disponibili per piano e food cost.
- **V5 — revisione import**: la revisione delle ricette lette (porzioni, unità, associazioni, esito parziale) si salva come bozza su questo dispositivo appena l'analisi finisce; «Riparti dalla bozza» riporta alla revisione con l'ultima ricetta toccata. Ritentare non duplica: l'import salta le ricette già presenti per nome. **V6:** la bozza conserva anche gli avvisi dell'analisi e le ricette già importate nelle tranche precedenti, con il loro stato di costo.
- **V6 — «Completa il costo» (`/recipes/[id]/costo`)**: tre passi derivati dal dato. (1) **Solo i prezzi che mancano** degli ingredienti di quella ricetta, in un unico schermo («Burro — € al kg»), con la resa già scritta («Resa: 12 porzioni · Cambia») e le righe in unità non convertibile segnalate con «Correggi la ricetta →»; (2) il **prezzo di vendita** a pezzo («Lo metto dopo» per saltarlo); (3) **costo per pezzo** (costo ingredienti della ricetta ÷ resa) e **margine stimato sugli ingredienti** in % e in €, con la nota «manodopera, energia e altri costi non sono inclusi», più «Da dove vengono i prezzi» con l'origine V4 di ogni riga. Un prezzo scritto qui è un evento del registro prezzi e risulta «Inserito a mano da te il …» (ADR 007). Scritture: `catalog.completeRecipeCost` → `updateIngredient` (→ RPC `record_ingredient_price`, `manual`) / `updateRecipe`. Non è una transazione: ogni prezzo è una riga indipendente e l'esito elenca quelli non salvati, che si ritentano. Ci si arriva: dopo **«Salva ricetta»** (la nuova ricetta apre il suo costo), dall'**esito dell'import** («Quanto costa una porzione?»: per ogni ricetta creata «€X a porzione» oppure «Costo incompleto: N ingredienti senza prezzo» e «Completa il costo →»), dal **dettaglio ricetta** e dalla checklist di Oggi.
- **Dettaglio ricetta**. **Il costo** apre la scheda con il costo per porzione, il totale batch e il margine stimato sugli ingredienti. Il costo incompleto indica quali dati servono e offre **Completa il costo**. Quando alcune righe hanno un costo calcolabile, il **Totale batch (parziale)** mostra il subtotale e quante righe copre. **Composizione** spiega quantità, costo, incidenza e provenienza di ogni prezzo. Le righe aprono il prezzo dell’ingrediente e indicano come completare o correggere i dati mancanti. In **Dettaglio** trovi porzioni base, numero di ingredienti, stato e note. **Modifica ricetta** e **Segna prodotto** restano accanto al costo.
- **Fonti della ricetta**. Se il calcolo dei costi non si legge, la scheda resta aperta con **Riprova** al posto del numero. Se manca il registro prezzi, quantità e costi restano visibili e le righe interessate dichiarano l’origine del prezzo non disponibile.
- **Esempio V6**: il titolare incolla il ricettario, importa 10 ricette; l'esito dice «Torta della nonna · Costo incompleto: 2 ingredienti senza prezzo» → «Completa il costo» → scrive burro €9,50/kg e mascarpone €7,20/kg → «Calcola il costo» → prezzo di vendita €3,50 → «€0,82 a porzione · margine stimato sugli ingredienti 76,6%».

## 2.6 Magazzino — `/inventory` (+ `/cerca`, `/scheda/[materia|finito]/[id]`, `/ritiri`, `/movements`, `/movement`, `/batches`)

- **Quanto ho?** raccoglie la ricerca e il riepilogo. **Le scorte** mostra prima i saldi da controllare, poi gli ingredienti da riordinare. Il selettore **Materie prime / Banco** sta sopra i due blocchi.
- **I tre stati delle righe**. **Da verificare** segnala un saldo sotto zero e apre **Conta e rettifica**. **Da fare** segnala un saldo sotto una soglia positiva e apre **Ordina**, con la quantità suggerita per arrivare al doppio della soglia. **Registrato** apre la scheda da **Aggiorna giacenza**. Con soglia zero, un saldo zero è **Registrato · zero registrato**.
- **Mostra tutte le N scorte** apre le righe registrate. Gli ingredienti disattivati con un’eccezione restano in cima e portano la dicitura **Disattivato**. Gli altri con giacenza sono nel dettaglio **Disattivati con giacenza**. **Atteso** indica le quantità in arrivo dagli ordini d’acquisto e compare su una riga separata dal saldo.
- **Banco** mostra il riepilogo dei prodotti, le rimanenze di oggi e l’accesso a **Chiudi il banco**. Ogni rimanenza apre la scheda del prodotto con **Apri scheda**.
- **Contati oggi** apre le rettifiche del giorno e, in Banco, gli scarti registrati con la chiusura. I timbri accanto agli elenchi riportano fonte e ora di lettura. Se una fonte è giù, appare **Riprova** accanto all’indicazione del dato mancante.
- **+ Registra movimento** apre il modulo dei movimenti manuali. **Prepara le bozze per fornitore** appare quando ci sono ingredienti da riordinare. In **Operativo** trovi **Movimenti** e **Scarica per ricetta**. **Ritiri per giorno** è disponibile dalla pagina di ricerca e dai percorsi del Banco.
- **«Quanto ho adesso?» (V3)**: il campo **Cerca** sta in cima a Magazzino, Oggi e Vendite (form GET, funziona senza JavaScript). Cerca per nome di ingrediente, codice/SKU, barcode esatto, nome di ricetta (prodotto finito) o numero di lotto (`/inventory/cerca?q=`), validato con Zod e letto con il client di sessione (RLS). Ogni risultato porta già la risposta: quantità + unità + stato e «aggiornato oggi alle 07:43 · da ricevimento del 25/11». Un solo risultato apre direttamente la scheda.
- **Scheda risposta materia prima** (`/inventory/scheda/materia/[id]`): saldo registrato in grande, ultimo movimento (tipo, data e ora, quantità, nota), link «Movimenti di …» (lista filtrata `/inventory/movements?ingredient=`), lotti attivi per scadenza con gli scaduti separati in «Scaduto · verifica», e un blocco **«Quantità future · non sono nel saldo»** con **In arrivo** (residuo per riga degli ordini `sent/confirmed/partial`, 061; invio non attestato e unità diverse come «Da verificare») e **Previsto in uso** (fabbisogno dei piani da oggi in poi in bozza o in corso, convertito nell'unità di magazzino; righe non convertibili contate a parte, non sommate). Questi numeri non vengono mai sommati al saldo.
- **Scheda prodotto finito** (`/inventory/scheda/finito/[id]`): saldo da `finished_goods_levels`, «Oggi al banco» dalla vista 063 (riporto da ieri, prodotti, venduti, scartati, rimanenza), quantità future (prenotato dai clienti; da produrre nei piani aperti) e ultimi 10 movimenti.
- **Fonte cliccabile (V4)**: nella testa della scheda «da ricevimento del 25/11» è un link alla sua origine; «Ultimo movimento» e «Ultimi movimenti» usano la stessa fonte della lista movimenti.
- **Tre stati onesti** (`modules/inventory/answer.ts`): **Zero registrato** (c'è una storia e il saldo è 0, si mostra 0), **Inventario ancora da inizializzare** (nessun movimento mai: nessun numero), **Dato non disponibile** (lettura fallita, proiezione mancante, o saldo che nessun movimento spiega: nessun numero).
- **«Quante torte per…?»** (`/inventory/ritiri?data=AAAA-MM-GG`): data esplicita con selettore e scorciatoie «Oggi / Domani / Sabato gg/mm» (predefinito: il prossimo sabato), pezzi da consegnare per prodotto divisi per stato (Da confermare, Confermato, In produzione, Pronto, Ritirato), prenotazioni annullate contate a parte, elenco delle prenotazioni con ora e righe.
- **Movimenti `/movements`**: il ledger leggibile — **card-stack mobile** (P0-4) e tabella desktop. Sola lettura. **V4:** filtri in URL **Tipo / Dal / Al** (più `?ingredient=`), validati con Zod; un filtro non valido viene ignorato e segnalato. Data e ora di Roma. Ogni riga ha la colonna **«Fonte e note»** (`MovementSourceLink`, modulo puro `modules/inventory/provenance.ts`): *Ricevimento DDT 1234 del 25/11/2026 (Molino Rossi) →* (sessione di ricevimento, più «Documento d'origine →» se il DDT è collegato), *Ordine del … →* (carico da ordine marketplace), *Piano di produzione del … →*, *Vendita del … · Cannolo →* (testata della vendita); **Rettifica manuale / Scarto / Carico iniziale / Reso** non hanno una pagina e mostrano il **motivo** registrato. Il link compare solo se il riferimento è stato riletto nella tua organizzazione: altrimenti resta l'etichetta («riferimento non leggibile»), mai un link finto. Con 100 righe il titolo dice che possono essercene altre. **«Scarica CSV»** esporta la stessa vista filtrata (fino a 5.000 righe: `GET /api/inventory/movements/export`, vedi VOL-3 §3.4).
- **Movimento manuale `/movement`**: form server-first per `purchase_receipt` (fuori ciclo), `waste` materie prime, `manual_adjustment` (nota obbligatoria), `initial_stock`.
- **Lotti `/batches`**: tracciabilità HACCP dai ricevimenti; in scadenza prima, ricette suggerite per lo smaltimento (FEFO come suggerimento).
- **Rettifica dalla scheda ingrediente** (`StockAdjustPanel`): modalità delta ("+2 kg") o conteggio ("adesso ho X"), motivi preset, conferma esplicita → movimento tracciato con before/after.
- **Regole**: nessuna scrittura diretta ai livelli; ogni correzione è un movimento; drift sorvegliato ogni notte (055).
- **Esempio**: inventario del lunedì: la farina risulta 1,2 kg ma sul bancale ce ne sono 4 → scheda ingrediente → "Conteggio" → 4 → conferma → movimento `manual_adjustment +2,8 kg · Conteggio fisico`, storia intatta.

## 2.7 Ordini fornitore (acquisti) — `/orders`, `/orders/new`, `/orders/[id]`

- **Scopo**: ordinare materie prime a fornitori (tipicamente via email) con **verità sugli esiti**.
- **Schermate**: lista con secchi onesti e `OrdersMobileList`; nuovo ordine (prefill da `?ingredient&qty` degli alert); dettaglio con gesto, righe e riepilogo del ricevimento.
- **Dettaglio ordine**. **Il gesto** mostra l’azione per lo stato corrente: **Invia ordine**, **Crea ordine condiviso**, **Riprova invio**, **Ricevi merce** o **Ricevi il resto**. Negli ordini parziali qui vedi la quantità mancante per unità. **Cosa ordino** mostra righe, prezzi e totale. Aprendo **Dettaglio** trovi residuo per riga, **Lotti e scadenze**, **Storico stato** e note. Nei lotti puoi registrare la quantità ricevuta ancora da tracciare. Dopo un invio fallito, il ricevimento resta accessibile da **Dettaglio** se hai inviato l’ordine a mano.
- **Fonti**. Piano e ordine riportano fonte e ora sulle sezioni con dati. In caso di lettura fallita, **Riprova** compare accanto al dato mancante.
- **Esiti di invio (V1)**: badge e avvisi usano `DISPATCH_COPY`: «Email inviata», «Ordine salvato · invio da verificare», «Invio non riuscito · riprova o invia a mano», «Da inviare a mano». L'invio massivo riepiloga gli stessi quattro esiti separati, ciascuno con i suoi ordini.
- **Cosa succede**: creazione atomica via RPC `create_purchase_order` (048); invio via `mark_order_sent` con `dispatch_outcome` (sent_ok/sent_failed…, 047) — se l'email fallisce l'ordine NON finge di essere inviato; stati `partial/received` scritti SOLO dal receipt engine (049).
- **Esempio**: alert burro sotto soglia → "Ordina subito" → bozza con 2×soglia → invia → alla consegna apri **Ricevi merce** e conferma il ricevimento → stock aggiornato, ordine `received`.

## 2.8 Ricezione merce — `/receipts`, `/receipts/new`, `/receipts/[id]` (speculare in `/supplier/receipts`)

- **Scopo**: l'**unico ingresso a magazzino**: DDT, scanner, conferme. Engine unico bakery+supplier (`ReceiptViews` con `mode`).
- **Schermate** (V2, capture-first): indice con i **tre ingressi alla stessa bozza** («Scatta DDT» foto con fotocamera, «Carica PDF», «Scansiona lotto», più «Scegli file»), tab stato e filtro fornitore; nuovo: gli stessi ingressi con scelta di ordine/fornitore, più il ricevimento da ordine/libero con N° DDT e note; dettaglio: **ricevuta di acquisizione** («Documento acquisito · N righe da verificare») con **esito di archiviazione separato** e «Riallega il file» se l'archivio è fallito; riquadro *Documento di consegna* (archiviato / non riuscito / nessuno, con «Scatta DDT»/«Scegli file»); ScannerPanel (GS1, lotto e scadenza solo dalla lettura corrente); righe divise in **«Da verificare»** (prodotto da associare, unità incompatibile, meno/più dell'atteso, non arrivata, lotto o scadenza mancanti, discrepanza) e **«Pronte»** raccolte; per riga «Tutta la riga», residuo «ordinato / già arrivato / in bozza / ancora da ricevere», «Nuovo lotto per la stessa consegna», salvataggio all'uscita dal campo con esito (Salvataggio… / Salvato alle hh:mm / Da ritentare), cambio prodotto finché nulla è a magazzino; `CompleteReceiptBar` sticky con riepilogo dell'effetto, «Segna tutto arrivato» (solo bozza) e **«Conferma e aggiorna magazzino»**, che salva le righe in sospeso e poi è l'unico gesto che muove lo stock.
- **Cosa succede al completamento**: RPC `complete_purchase_receipt` (049+054): per riga, delta = `qty_received − qty_posted` → movimento `purchase_receipt` **nell'unità del prodotto** (conversione metrica con nota "convertito da…", incompatibile ⇒ errore P0212 e rollback); lotto HACCP se c'è scadenza; avanzamento ordine col cap all'ordinato; stato receipt derivato (completed/partial/discrepancy). Ricompletare posta solo il nuovo delta.
- **Import DDT**: testo estratto dal PDF → parser tollerante (header, righe qty+unità, SKU, lotti; warnings espliciti) → documento SEMPRE archiviato → righe matchate a soglia; match con **unità non convertibile decade a pending con avviso** (mai "25 kg"→"25 g").
- **Esempio**: arriva il corriere: l'addetto fotografa il DDT con «Scatta DDT» (o apre «Ricevi merce» dall'ordine), scansiona i colli GS1: un collo con lotto si aggancia alla riga attesa, un secondo lotto diventa «Nuovo lotto per la stessa consegna» sulla stessa riga d'ordine; un codice ignoto → riga da associare → scelta dal catalogo e barcode imparato; «Tutta la riga» sulle righe complete, quantità contata sulle altre; «Conferma e aggiorna magazzino» → contabilizzato, lotti creati, ordine `partial`/`received`.
- **V5 — ricevuta di passaggio**: appena qualcosa è a magazzino, il dettaglio ricevimento mostra in testa cosa è entrato (righe e quantità), chi ha confermato e quando (dal registro movimenti), il **residuo per riga d'ordine** (`review.orderLineResidual`, tutte le sessioni), le righe in bozza non ancora contabilizzate, l'ordine avanzato («parziale: il resto resta atteso» / «evaso») e la prossima azione. Resta visibile anche riaprendo il ricevimento: è calcolata dal dato.

## 2.9 Documenti — `/documents`, `/documents/new`, `/documents/[id]`

- **Scopo**: DDT/fatture/conferme verificati contro gli ordini; prezzi ingredienti aggiornati dalle fatture verificate.
- **Schermate**: lista con filtri di stato (`received/matched/anomaly/archived`, in UI «Da verificare · da confrontare», «Da verificare · differenze», «Registrati», «Archiviati») e conteggi; upload; dettaglio con righe e `MatchPanel` (associazione ordine + esecuzione verifica + risoluzione anomalie una a una).
- **Cosa succede**: matching a 3 livelli (id riga → ingrediente → nome normalizzato), varianze quantità/prezzo con epsilon, `extra_item`, `total_mismatch`; re-match idempotente (reset anomalie precedenti); ultima anomalia risolta ⇒ `matched`; fattura `matched` ⇒ i prezzi **non** cambiano da soli (ADR 007, 069): il documento mostra **«Prezzi della fattura»** con prima/dopo per riga nell'unità dell'ingrediente e **«Applica i N prezzi della fattura»**; applicare registra un evento `invoice` per riga (RPC `record_ingredient_price`, conversione di unità nel DB, idempotente). Righe già applicate, uguali, non convertibili o superate da una riga successiva dello stesso ingrediente sono mostrate ma non applicate. Auto-associazione del PO specchio per i documenti nati dal marketplace.
- **Esempio**: fattura del molino con la farina a 1,32 €/kg contro 1,25 ordinato → anomalia `price_mismatch` con atteso/reale → il titolare la risolve annotando l'aumento → documento «Registrato», food cost aggiornato al prezzo vero.

## 2.10 Ingredienti — `/ingredients`, `/ingredients/new`, `/ingredients/[id]`

- **Scopo**: anagrafica materie prime (nome, unità canonica, SKU, prezzo cache, fornitore preferenziale, barcode).
- **Schermate**: lista con filtro "senza fornitore" e **assegnazione massiva** (senza fornitore = fuori dal riordino automatico, con barra sticky mobile); nuovo con **anti-doppione** ("Esiste già… usa questo") server-first; scheda con edit + rettifica stock + disattivazione (soft-delete).
- **Collegamenti**: barcode imparati dai ricevimenti; prezzo aggiornato da fatture verificate; unità canonica = riferimento delle conversioni.
- **Prezzo e origine (V4 → ADR 007, `#prezzo`)**: prezzo corrente con la sua unità e **da dove viene**, letto dall'ultimo evento del registro prezzi (`modules/catalog/price-origin.ts`): «Da fattura n. 345 del 12/11/2026 →» (apre il documento; «Applicato dal titolare il …»), «Inserito a mano da te il …», «Da ricezione ordine del 20/11/2026 (Molino Rossi) →» (con l'avvertenza: non è un prezzo da fattura), «Da import …», **«Di origine non registrata (prima del registro)»** per i prezzi presenti prima della 069. Sotto, lo **Storico prezzi** (ultimi 20 eventi, nell'unità dell'ingrediente): esiste solo da quando c'è il registro, nessuna riga ricostruita. Cambiare il prezzo nel form registra un evento «inserito a mano» (un prezzo registrato non si cancella; cambiare l'unità riconverte l'ultimo prezzo, o lo azzera se non è convertibile). Sotto, **Ultimi movimenti** con la loro fonte e «Tutti i movimenti →».
- **Esempio**: dopo un import DDT sono nati 3 ingredienti nuovi senza fornitore → lista → filtro → selezione multipla → "Assegna fornitore" → rientrano nel riordino.

## 2.11 Marketplace (lato bakery) — `/marketplace/suppliers`, `/marketplace/orders*`

- **Scopo**: ordinare da fornitori **connessi** su BakeryOS: catalogo vivo, ordine condiviso, stati tracciati, ricezione integrata.
- **Schermate**: fornitori connessi + riscatto chiave (`PSOS-…`); composizione ordine dal catalogo (`OrderComposer`, idempotency key per mount, submit disabilitato in pending); lista ordini (data/righe/totale/badge canonici); dettaglio condiviso (`OrderDetail`): righe snapshot, azioni di transizione lato-corrette, storico stato, upload/verifica documenti, **"Registra a magazzino"** a `delivered` (idempotente).
- **Cosa succede**: `place_marketplace_order` (051) = header+righe+submit in una transazione, retry con stessa key = successo; trigger DB validano transizione E parte (P0200–P0203) e scrivono history; `receive_marketplace_order` (023+053) crea PO specchio UNIQUE + carico con unità compatibili.
- **Esempio**: la pasticceria compone 25 kg farina + 10 l panna dal listino del molino connesso → "Invia" → il molino lo vede submitted, lo porta a delivered → "Registra a magazzino": +25.000 g e +10 l, PO specchio archiviato, documenti verificabili.
- **V5 — carrello**: il composer dell'ordine condiviso salva quantità, note e prodotto aperto come bozza su questo dispositivo (una per fornitore collegato). La chiave d'idempotenza (051) vive nella bozza: un ritentativo dopo una risposta persa restituisce lo stesso ordine. La bozza si chiude sul dettaglio dopo l'invio riuscito (`?inviato=`).

## 2.12 Supplier workspace — `/supplier/*`

- **Scopo**: il gestionale del fornitore: coda ordini in entrata, catalogo/listino, chiavi di connessione, spedizioni, analytics clienti.
- **Schermate**: dashboard (KPI pipeline; "Da fare adesso" mobile quando ci sono submitted; ordini recenti; top clienti/prodotti); ordini con filtri stato (draft esclusi **anche da RLS**, 052); dettaglio con transizioni supplier-side; catalogo CRUD (nome, unità, prezzo — snapshot alla vendita); chiavi (mostrate UNA volta, revocabili); receipts (stesso engine, `mode='supplier'`); clienti connessi; analytics (022).
- **Esempio**: il molino al mattino: "3 ordini da confermare" → li accetta → prepara → spedito → consegnato; il suo cliente riceve e carica a magazzino da sé.

## 2.13 Portale fornitore (token) — `/portal/[token]/*`

- **Scopo**: far confermare/documentare gli ordini a fornitori **senza account**, da telefono, senza password.
- **Schermate**: redirect a lista ordini del supplier del token; dettaglio con righe e `PortalOrderActions`: **conferma** (48px), **segnala problema** (testo), **upload DDT/fattura** (entra nella coda documenti della bakery); pagina `expired` per token scaduti/revocati.
- **Sicurezza**: JWT HS256 firmato con `SUPPLIER_TOKEN_SECRET`, `portal_token_version` per revoca; ogni query filtra supplier+org via service-role. Superficie SEPARATA dal marketplace.
- **Esempio**: il piccolo produttore di uova riceve l'email, tocca il link, vede l'ordine, "Confermo", carica la foto del DDT: la pasticceria trova tutto già in `/documents`.
- **V5 — link al singolo ordine nell'email**: il payload dell'invio (`lib/order-dispatch.ts`) porta `portalOrderUrl` = `/portal/<token>/orders/<id>`, firmato con la **versione corrente** del link del fornitore (nessuna rotazione, nessuna revoca). Entra solo se il portale è configurato (`SUPPLIER_TOKEN_SECRET`, `NEXT_PUBLIC_APP_URL`) e il titolare ha già attivato il portale per quel fornitore (almeno un link generato). Il link non finisce mai nello storico dell'ordine né nei log. Il servizio email esterno deve inserirlo nel testo: fuori dal repo.

## 2.14 Analisi — `/analytics`

- **Come va** mostra valore del magazzino, numero e importo degli ordini in corso e spesa dell’ultimo mese presente nei dati. La didascalia indica il mese. La riga degli ingredienti segnala le scorte da riordinare.
- **Tendenze** mostra la spesa mensile degli ordini ricevuti, con importo e numero di ordini per mese. Le distribuzioni riportano i conteggi delle scorte e degli ordini per stato, compresi i parziali quando presenti.
- **Dettaglio**, chiuso all’apertura, contiene il costo per porzione, gli ingredienti per spesa e per valore in scorta e gli ordini aperti recenti. Le righe aprono la ricetta, il prezzo dell’ingrediente o l’ordine.
- **Dati mancanti**. Ogni blocco con dati indica fonte e ora. Se una lettura fallisce, la sezione indica il dato mancante e offre **Riprova**. Le altre fonti restano consultabili. Se solo alcune scorte hanno un prezzo, il valore le indica come totale parziale.
- **Basi di calcolo**. Il valore del magazzino usa saldo registrato × prezzo attuale. La spesa per ingrediente considera tutti gli ordini ricevuti ai prezzi salvati sulle righe d’ordine. Nella ricetta, ogni riga indica prezzo per unità e provenienza. Prezzo mancante e unità non convertibile sono distinti. Il **margine stimato** riguarda gli ingredienti. Manodopera, energia e altri costi restano esclusi.
- **Limite noto**: le domande "commerciali" (best seller, incasso vs POS) arriveranno con dati POS reali (VOL-8).

## 2.15 Impostazioni — `/settings`

- **Scopo**: profilo organizzazione + profilo fiscale (P.IVA con checksum offline, dati manuali, idoneità fatturazione). Il POS è stato promosso all'area Vendite (qui resta il link).
- **Limite noto**: nessuna gestione membri/ruoli da UI (i ruoli esistono nel dominio: `viewer` bloccato sulle scritture nei service).

## 2.16 Lotti & scadenze (vista trasversale)

Cron giornaliero `expiry-alerts` (05:00 UTC, edge function + pg_cron 034): lotti con scadenza ≤3gg ⇒ notifica in-app per org (dedup giornaliera) + email Resend se configurata (altrimenti lo dichiara). Dashboard: blocco scadenze con ricette suggerite. Le azioni di smaltimento restano manuali (waste finiti per l'invenduto; waste materie prime da `/inventory/movement`).

## 2.17 Notifiche & riconciliazione (vista trasversale)

`notifications` alimentate da: scadenze (034) e **riconciliazione notturna** (055: drift raw/finiti, unità incoerenti, multi-org — notifica SOLO se ≠0, log sempre in `reconciliation_runs`). Silenzio = controlli passati (e il log lo prova).

---

## MATRICE 5 — Schermata → frequenza d'uso → criticità operativa → priorità UX

| Schermata | Frequenza | Criticità (se sbaglia) | Stato UX | Priorità residua |
|---|---|---|---|---|
| Dashboard Oggi | ×N/giorno | media | ottima (task-first, degraded-mode) | — |
| Produzione: conferma piano | 1–2/giorno | **massima** (doppio ledger) | buona (CTA sticky, idempotente) | — |
| Ricezione: dettaglio+scanner | 1–5/giorno | **massima** (stock in) | ottima | auto-archivio draft (P1) |
| Vendite hub / inbox POS | continua | alta | ottima (CTA contestuale) | pilota reale |
| Wizard POS | una tantum | alta (setup) | buona | secret per-org (P1) |
| Ordini fornitore | 2–5/sett | alta | buona | bozza aggregata per fornitore (P1) |
| Ordini cliente | quotidiana | media | sufficiente | dettaglio+history, ritiro→vendita (P1) |
| Magazzino giacenze/rettifica | quotidiana | alta | ottima | — |
| Movimenti | consultazione | bassa | buona (mobile P0-4) | — |
| Documenti | 2–5/sett | media | sufficiente | auto-match all'upload (P1) |
| Ricette / import | settimanale | media | buona | — |
| Ingredienti | settimanale | media | buona | merge in Magazzino (P2) |
| Marketplace / Supplier | dipende dal fornitore | alta | buona | — |
| Portale token | per ordine | media | buona | audit dedicato (P2) |
| Analytics | settimanale | bassa | buona | KPI vendite post-POS |
| Impostazioni | rara | bassa | sufficiente | membri/ruoli (P2) |

---
*Prossimo: [VOLUME 3 — Catalogo route](VOL-3-catalogo-route.md)*
