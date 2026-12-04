# Design Brief — BakeryOS Console

Stato: bozza D0 (4 dicembre 2026), ramo `design/pillar-redesign` da `9318c89`. Specifica visiva corrente:
[`DESIGN_SYSTEM.md`](DESIGN_SYSTEM.md). Stato del lavoro: [`DESIGN_HANDOFF.md`](DESIGN_HANDOFF.md).

## Obiettivo

Una console ordinata, leggibile e coerente per proprietario e dipendenti di una pasticceria. L'agente resta
centrale (obiettivo: 90% del lavoro digitale ordinario da WhatsApp, Telegram come banco locale, ADR 015);
il sito serve a capire la situazione, consultare documenti, magazzino e analytics, risolvere eccezioni,
verificare e correggere, gestire persone e configurazione. Il redesign semplifica il lavoro senza toccare
sicurezza, provenienza e correttezza dei dati.

## Riferimento: pillar.it (osservato il 4/12/2026, landing pubblica, 1440 px)

| Osservato | Valore |
|---|---|
| Superfici | pagina bianca e grigio zinco molto chiaro (`#F4F4F5`), riquadri bianchi |
| Testo | antracite `#1F2227`; secondario grigio `#6B7180` |
| Bordi | 1 px `#E4E4E7`, raggi 8–12 px; ombre quasi assenti |
| Azione principale | pulsante pieno antracite, testo bianco, raggio 8–10 px; una sola azione per zona |
| Accento | viola usato poco (sopratitoli, suggerimenti dell'assistente), mai per le azioni |
| Anteprima app | sidebar bianca a voci piccole, voce attiva su fondo grigio chiaro; riquadri con etichetta piccola + numero grande; grafici monocromi con area grigia; verde/rosso solo sui numeri e sulle barre |
| Assistente | riquadro di chat con riepiloghi numerici e risposte con fonte implicita |

**Dedotto** (non verificabile dalla landing): l'app autenticata usa la stessa gerarchia calma, il colore porta
dati e stati e non decorazione. **Non osservato**: comportamento dell'app autenticata, permessi, accessibilità,
temi scuri. La landing non è prova del comportamento dell'app.

**Non si porta**: logo, testi, illustrazioni, font (Space Grotesk), viola dell'identità, titoli pubblicitari
maiuscoli da 72 px, animazioni promozionali, vuoti da landing, funzioni finanziarie.

## Invarianti (da ADR 015/016 e dal codice)

- Agente centrale; conferme condivise fra chat e sito (stessa riga di `whatsapp_proposals`).
- Isolamento fra persone e organizzazioni; permessi attuali; nessuna UI di ruoli nuova.
- Vendite ordinarie solo dal POS nel regime `pos`; nessuna vendita manuale come scorciatoia; nessuna voce
  «Scarica per ricetta»; nessuna voce «Vendite» in navigazione (storico in Analytics).
- Magazzino = accesso unico a scorte, ordini, ricevimenti, documenti e movimenti (`WarehouseTabs`).
- Analytics nella Console; operazioni e URL esistenti raggiungibili; percorsi mobile degli operatori.
- Fonte e orario su ogni sezione con dati (`SourceStamp`); distinzione fra registrato, atteso, da verificare,
  calcolo, proposta, lettura parziale, fonte indisponibile, esito incerto. Un errore non diventa zero.

## Perimetro

A struttura comune · B pagine pilota (Oggi; Magazzino con dettaglio documento/ricevimento; Analytics) ·
C estensione (Da confermare, Banco e chiusura, produzione, ordini, ricette, ingredienti, fornitori,
Impostazioni, Persone e accessi, invito e autenticazione) · controllo di non regressione su workspace
fornitore e portale. Nessuna migration, nessun cambio di regole contabili o di autorizzazione.

## Direzione scelta

_(da fissare dopo la revisione iniziale dell'advisor)_
