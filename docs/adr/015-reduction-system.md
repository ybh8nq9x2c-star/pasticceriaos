# ADR 015 — Reduction System: l'agente al centro, una sola vendita, una sola area Magazzino

Stato: adottato il 3 dicembre 2026 (decisioni del proprietario). Aggiorna ADR 012/014 dove indicato.
Base del lavoro: `d5f68fb` (ramo `feat/reduction-system`). Rilascio, migrazioni di produzione e
collegamenti a servizi reali restano fuori da questo ADR: richiedono un incarico separato.

## Decisioni

1. **Il 90% del lavoro digitale quotidiano si conclude in chat.** WhatsApp è il canale del prodotto;
   Telegram resta il banco di prova dello stesso motore (`modules/whatsapp`), solo su database locale.
2. **La riduzione vale per tutte le persone** (titolare, ricevimento, laboratorio, banco,
   amministrazione). Il canale non è più riservato al titolare: ogni mittente agisce con la **propria**
   identità e il **proprio** ruolo (`owner`, `baker`, `viewer`). Aggiorna ADR 014 §«ruoli».
3. **Console di lettura e recupero.** Il sito resta completo, ma le operazioni ordinarie che l'agente
   copre si chiudono in chat. Una proposta aperta in chat si conferma anche dal sito: è la stessa riga
   di `whatsapp_proposals`, quindi il pulsante in chat risulta consumato.
4. **Una sola area «Magazzino»** per scorte, ordini d'acquisto, ricevimenti e documenti: si uniscono
   accessi e contesto, i fatti di dominio restano distinti.
5. **Le vendite ordinarie vengono solo dagli scontrini dettagliati della cassa** (regime POS, per
   organizzazione). Nel regime POS nessuna vendita manuale: né dal Banco, né da un form, né dall'agente,
   né da una chiamata diretta alla RPC.
6. **«Vendite» esce dalla navigazione.** Storico scontrini e lettura economica entrano in Analytics.
7. **Analytics entra nella Console al posto di Setup.** Ricette e anagrafiche restano nel menu di servizio.
8. **«Scarica per ricetta» si ritira come ingresso autonomo.** Il consumo delle materie prime resta
   legato alla produzione (flusso Produzione e agente). Lo scontrino scarica i finiti, mai le materie prime.
9. **Fedeltà dei dati come condizione di accettazione.** Ogni informazione si acquisisce una volta e
   conserva fonte, momento, natura e stato di verifica. Un dato mancante non è zero; una stima non è
   una misura.

## Cosa NON cambia

- I due divieti del canale (ADR 014): nessuna impostazione e nessun nuovo fornitore dalla chat, neppure
  indirettamente. Restano applicati in interprete, registro e database (088: P0260, P0261).
- MiMo trascrive e basta. Interpretazione ed effetti stanno nel codice e nel registro esplicito.
- Ledger append-only, proiezioni da trigger, RLS, schemi Zod all'ingresso, conferma solo con il pulsante.
- Telegram operativo solo su database locale isolato.

## Regole di riduzione (valgono per ogni operazione)

| Caso | Gesti richiesti |
|---|---|
| Consultazione chiara | Risposta diretta con fonte e orario. Zero conferme |
| Scontrino POS valido | Registrazione automatica. Zero conferme in BakeryOS |
| Scrittura umana ordinaria | Un riepilogo con i valori che il servizio applicherà, un solo gesto finale |
| Campo mancante | Si chiede solo quel campo; il resto del lavoro resta |
| Più righe dello stesso fatto | Una proposta, una conferma |
| Risposta persa | Recupero dell'esito con la stessa identità; mai un secondo effetto |
| Anomalie con la stessa causa | Un gruppo, una correzione |

## Conseguenze tecniche

- **Ruoli nel registro**: ogni azione dichiara i ruoli ammessi; la matrice è testata. Il JWT del canale
  è firmato per l'utente del mittente, quindi RLS e `assert_org_writer` valgono per lui, non per il titolare.
- **Idempotenza dell'effetto**: un'azione può dichiarare `idempotent: true` quando il servizio di dominio
  riconosce la chiave della proposta e conserva l'esito (`command_keys`, 089: stessa chiave e stesso
  contenuto → esito di allora; stessa chiave e contenuto diverso → `P0270`). Solo queste azioni vengono
  **riprese** da sole dopo un'interruzione fra scrittura e ricevuta, con gli stessi valori salvati nella
  proposta (`payload.applying`); le altre dichiarano l'esito incerto una volta e non ripetono nulla.
  Il primo servizio con questo contratto è il conteggio (`record_inventory_count`): saldo sotto lock,
  confronto con il saldo visto (`P0271`), movimento solo se la differenza non è zero.
- **Una conferma per chat e sito** (`modules/whatsapp/settle.ts`): la proposta è una riga sola; il sito la
  mostra in «Da confermare» a chi l'ha aperta e la conferma con la stessa presa in carico atomica e la
  stessa chiave. Chi arriva secondo trova l'esito. I permessi sono sempre quelli del momento della conferma
  o del recupero, mai quelli del momento della proposta.
- **Regime vendite** (`organizations.sales_regime`: `manual` | `pos`): impostazione del sito, mai della
  chat. Si attiva per organizzazione dopo il collaudo della sua cassa; durante il passaggio il regime
  attivo è dichiarato in Analytics e nelle risposte dell'agente.
- **Aggregati di vendita nel database** (giorno operativo `Europe/Rome`), separati dalla lista paginata.
  Un giorno senza flusso POS affidabile è «incompleto», non zero.

## R2 — vendite solo dalla cassa: com'è fatto (migrazione 090)

**Regime.** `organizations.sales_regime` nasce `manual`. Lo cambia il titolare dal sito
(`set_sales_regime`, scheda «Regime delle vendite» in `/sales/pos`): il regime `pos` è rifiutato senza
una cassa collegata e verificata (`P0273`), quindi nessun percorso viene spento prima che la fonte
esista. Nel regime `pos` il trigger `sales_regime_guard` respinge ogni vendita con fonte diversa da
`pos:%` (`P0272`): vale per il form, il Banco, l'agente e una scrittura diretta. Di conseguenza:

| Superficie | Regime manuale | Regime POS |
|---|---|---|
| Banco · vendita rapida, «Vendita manuale» | presenti | assenti: «Vendite dalla cassa» (scontrini di oggi) |
| `/sales/new` | form | pagina che spiega e rimanda; nessun comando |
| Prenotazione «Consegnato» | apre la vendita precompilata | chiude il ritiro e basta |
| Agente «Venduto 5 brioche» (`sales.record`) | riepilogo e conferma | nessuna proposta: spiega e mostra ciò che la cassa ha mandato |
| Proposta di vendita aperta prima del cambio | — | alla conferma non si applica |

**Identità dello scontrino.** `sales` è unica su `(organization_id, source, external_store_id,
external_sale_id)`: due casse con lo stesso numero sono due vendite; il reinvio non ne crea una terza;
lo storno cerca la vendita nel suo negozio. Un campo che manca non viene sostituito: senza data, senza
righe o senza quantità lo scontrino resta acquisito in `pos_events` come non registrato (visibile,
recuperabile dalla cassa); senza totale la vendita si registra con importo mancante, dichiarato.

**Quadratura.** `pos_day_closures` conserva la chiusura giornaliera dichiarata dalla cassa (numero di
scontrini e, se c'è, totale) per negozio e giorno: è il riferimento esterno che rivela gli scontrini mai
arrivati. `sales_daily(dal, al)` restituisce una riga per giorno di calendario `Europe/Rome` con la
copertura:

| Copertura | Significato | Nel grafico |
|---|---|---|
| `complete` | la chiusura coincide con gli scontrini ricevuti (anche a zero: zero vero) | `=` |
| `incomplete` | scontrini arrivati ma non registrati, o la chiusura ne dichiara di più | `!` |
| `unverified` | scontrini ricevuti, nessuna chiusura con cui confrontarli | `≈` |
| `open` | oggi | `…` |
| `no_data` | regime POS, giorno passato, nulla dalla cassa: **non è zero**, non ha barra | `?` |
| `manual` | giorno fuori dal regime POS: vendite inserite a mano | `M` |

**Analytics** (`components/analytics/SalesSection.tsx`, `modules/sales/{analytics,coverage,period}.ts`):
una barra per giorno del periodo (7 giorni, 30 giorni, mese, mese scorso, date scelte), la tabella
equivalente, i totali dell'intero periodo con le avvertenze accanto, il confronto con il periodo
precedente della stessa lunghezza (non calcolato se uno dei due ha giorni senza dati o incompleti), i
prodotti più venduti per quantità, e — aprendo un giorno — gli scontrini che lo compongono, 50 per
pagina. I totali vengono sempre da `sales_daily`, mai dalla pagina degli scontrini. Periodo, giorno e
pagina vivono nell'indirizzo. `/sales` porta qui conservando giorno e periodo; `/sales/<id>`,
`/sales/inbox` e `/sales/pos` restano dove sono e accendono «Analytics» nella Console.

**Parole.** Il valore mostrato è quello degli scontrini (lordo, annullati, netto): non si chiama
«incasso», perché i pagamenti non sono fra i dati ricevuti. Quantità (pezzi o porzioni) e importi stanno
in colonne separate; i prodotti più venduti sono ordinati per quantità, senza importo per prodotto (il
prezzo di cassa è per unità di cassa, la quantità registrata può essere in porzioni).

**Agente.** Tre letture nuove, per i tre ruoli: `sales.summary`, `sales.top_products`, `sales.receipts`
(`modules/whatsapp/handlers/sales.ts`). Usano le stesse funzioni di Analytics e dicono periodo, fonte,
orario di lettura, copertura e avvertenze. Una domanda sul passato («Quanto abbiamo venduto ieri?») è
una lettura; «Ieri abbiamo venduto 60 brioche» resta un racconto che non registra nulla.

**Limiti dichiarati di R2.**
- Il contratto reale del provider (campi, sedi, chiusura giornaliera, recupero dello storico, sconti,
  resi parziali, pagamenti) non è stato verificato su specifiche o campioni del provider: l'adattatore
  `mipos` legge i nomi di campo che già tollerava. Finché non lo è, il regime POS non va attivato su
  un'attività reale. La forma dell'evento di chiusura (`day_closure` / `z_report`) è un'ipotesi.
- Pagamenti, acconti e saldi non arrivano: nessun «incasso». Sconti e resi parziali non hanno un modello
  proprio: l'annullo è dell'intero scontrino.
- Il collegamento stabile fra prenotazione e scontrino non c'è: «Consegnato» non apre più una vendita,
  ma lo scontrino della torta non è legato alla sua prenotazione. Serve un riferimento sullo scontrino
  (dato del provider); un abbinamento a mano sarebbe un gesto in più.
- Il recupero dello storico dalla cassa a pagine (pull) non esiste: la cassa spinge gli eventi e li
  ripete; il recupero è il reinvio. Gli scontrini mancanti si vedono, non si richiedono da soli.

## Misura del 90%

Campione di attività quotidiane per ruolo in `reports/reduction-system/activity-sample.json`, definito
prima dell'implementazione. Le esclusioni sono dichiarate lì; un'attività difficile non esce dal
denominatore. Il rapporto distingue: capacità nel registro, prova d'integrazione, misura sul campo.
