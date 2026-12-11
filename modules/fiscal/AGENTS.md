# modules/fiscal — IVA (105–108, 11 dicembre 2026)

Conti IVA dell'app: aliquote, scorporo, quadratura dei documenti, fattura elettronica, riepilogo mensile.
Moduli **puri e testati** (`vat.ts`, `xml.ts`, `p7m.ts`, `fatturapa.ts`, `document-vat.ts`, `monthly.ts`) più una
sola lettura (`service.ts`). Tutti i conti sono in **centesimi interi**.

## Che cosa fa, e con quale regola

| Cosa | Dove | Regola |
|---|---|---|
| Aliquote ammesse su ricette, ingredienti e righe scritte a mano | `vat.ts` (`VAT_RATES` = 4, 5, 10, 22) | Aliquote ordinaria e ridotte in vigore. Una riga letta da un documento tiene l'aliquota **com'è scritta** (0–100) con la natura N1…N7 se è senza imposta. |
| Scorporo dell'IVA dagli incassi | `vat.ts` `scorporo` | Incasso ÷ (100 + aliquota) × 100, arrotondato al centesimo; l'IVA è la differenza (imponibile + IVA = incasso, sempre). Si applica al **totale del mese per aliquota**, non scontrino per scontrino. |
| Margine della ricetta | view `v_recipe_costs` (105) + `modules/reporting/cost-status.ts` | Il prezzo di vendita è **quello in vetrina**. Ordinario: ricavo = prezzo scorporato con l'aliquota della ricetta, costi IVA esclusa. Forfettario: ricavo = prezzo, costo = ingredienti + IVA pagata (aliquota dell'ingrediente). Regime non indicato: prezzo e costi così come sono, e lo dice. **Se manca un'aliquota il margine non si calcola** (`margin_basis`), mai un'aliquota presunta. |
| IVA sugli acquisti | `document_line_items.vat_rate/vat_nature`, `document_vat_summary`, `commercial_documents.vat_check` (106) | Conta solo su **fatture e note di credito** (un DDT non è un documento IVA). Il riepilogo scritto sul documento fa fede; senza, si ricava dalle righe. |
| Riepilogo IVA scritto a mano | `modules/documents/vat.ts` `setOperatorVatSummary` + `VatSummaryEditor` nella scheda del documento | Per fatture e note di credito registrate a mano o lette da una foto: aliquota, imponibile, imposta copiati dal documento (`source = operator`), poi la quadratura. Una fattura importata da XML non si corregge a mano. È il «si corregge dal sito» che dice la chat. |
| Riepilogo IVA letto da una foto | `modules/whatsapp/reading.ts` `readVatSummary` | Due forme: riga con aliquota + imponibile + imposta (anche in tabellina), oppure piede su righe separate con **una sola** aliquota («Imponibile …» / «IVA 10% …»). Più aliquote su righe separate, o imposta senza aliquota scritta: non si abbina nulla e la fattura resta fuori dal conto (dichiarato). Provato su trascrizioni scritte a mano, **non** su foto reali. |
| Quadratura di un documento | `document-vat.ts` `checkDocumentVat` | Imposta = imponibile × aliquota (±1 centesimo), imponibile del riepilogo = somma delle righe (±1 euro), totale = imponibili + imposte (+ arrotondamento, ±1 centesimo): le stesse tolleranze dei controlli SdI 00421–00423. L'esito è `ok` / `mismatch` / `incomplete` e **non blocca mai** il salvataggio: si mostra. |
| Fattura elettronica | `fatturapa.ts` + `modules/documents/einvoice.ts` | FatturaPA ordinaria (FPR12/FPA12), anche firmata `.p7m` (si estrae il contenuto, **la firma non si verifica**). Rifiutate: semplificata, autofatture/integrazioni (TD16–TD23, TD26–TD29), valuta diversa dall'euro, fattura intestata a un'altra partita IVA, pasticceria senza partita IVA. Stesso file due volte = nessuna scrittura; stessa fattura già in archivio = l'XML entra come **correzione** e nel riepilogo conta solo quello (e una foto salvata DOPO come correzione di un XML non lo scalza: `vat_monthly` tiene l'XML). Il file non si archivia (resta lo sha256). |
| IVA sulle vendite | `sale_lines.vat_rate/vat_source/line_amount` (107) | Aliquota **della cassa** se la comunica (`pos`), altrimenti quella della ricetta collegata (`recipe`, trigger). `line_amount` è l'importo di riga IVA inclusa (la quantità è in porzioni, il prezzo è per unità della cassa). |
| Riepilogo mensile | funzione `vat_monthly` (108) + `monthly.ts` + `service.ts` | Una sola fonte per il grafico in Analisi e per l'agente (`fiscal.vat_month`). Mese = data dello scontrino (ora di Roma) e **data del documento**. Vendite stornate/annullate escluse; note di credito col segno meno; documenti superati da una correzione esclusi. |

## Limiti dichiarati (non sono dimenticanze: stanno scritti accanto alle cifre)

Il riepilogo è una **stima gestionale, non la liquidazione IVA** (`VAT_ESTIMATE_NOTE`, sempre mostrata):

- non applica indetraibilità, pro rata, né il momento di registrazione/detrazione della fattura: l'etichetta è
  «IVA sulle fatture d'acquisto», mai «detraibile» o «da versare»;
- non fa la **ventilazione dei corrispettivi**: scorpora per aliquota di riga. Dove l'aliquota viene dalla ricetta
  e non dalla cassa lo dice (lo stesso prodotto può avere aliquote diverse fra asporto e consumo sul posto);
- inversione contabile (natura N6): imposta zero sul documento, resta fuori ed è segnalata;
- conta ogni fattura presente in Documenti, anche non ancora verificata o archiviata;
- nessuno storico del regime: i mesi passati si leggono con il regime di oggi;
- liquidazione trimestrale, acconto, F24, registri e dichiarazione restano del commercialista
  (in chat: guida `none.vat_settlement`).

## Regole per chi modifica

- **Nessun valore fiscale presunto.** Aliquota mancante = dato mancante dichiarato (`*_missing`), non 10% né 22%.
- **Niente numeri di articolo nei testi per l'utente**: dal 1° gennaio 2027 il DPR 633/1972 lascia il posto al
  Testo unico IVA (D.Lgs. 10/2026) e la numerazione cambia. I riferimenti stanno nei commenti.
- I permessi su `suppliers` sono **per colonna** (063): una colonna nuova va concessa (`vat_number`, 106).
- `document_anomalies` è riscritta dal confronto con l'ordine: l'esito IVA vive in `vat_check`, non lì.
- Collaudi: `__tests__/` (aliquote, scorporo, FatturaPA, p7m, riepilogo), `modules/whatsapp/__tests__/vat-reading.test.ts`,
  `modules/whatsapp/__integration__/43-iva-regime.itest.ts`.
