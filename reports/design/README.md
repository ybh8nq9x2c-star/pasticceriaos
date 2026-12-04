# Redesign della console — verifiche (dicembre 2026)

Branch `design/pillar-redesign`, base `9318c89`. Dati sintetici del seed e2e locale (`@example.test`).
Specifica visiva: [`docs/design/DESIGN_SYSTEM.md`](../../docs/design/DESIGN_SYSTEM.md). Stato e limiti:
[`docs/design/DESIGN_HANDOFF.md`](../../docs/design/DESIGN_HANDOFF.md).

## Come sono state prese le misure

- **Stessi dati, quasi lo stesso stato**: suite completa da zero (`local.sh all`) → `design after` sull'app
  corrente → `measure after` → stessa copia ricostruita a `9318c89` (`E2E_APP_PREBUILD`) → `design before`
  → `measure before` → app corrente. Tra le due catture è passato `measure after`, che sullo stesso DB
  prepara un piano dalla chat (percorso 1) e scrive un campo (percorso 3): le schermate «prima» possono
  differire da quelle «dopo» per questi dati, non per la struttura delle pagine. Che questo non sposti i
  conteggi della matrice non è stato verificato a parte.
- **Stesso metodo** per prima e dopo (`e2e/design/capture.spec.ts`): controlli eseguiti prima della
  schermata, nessun `fullPage` (azzera l'emulazione touch). Il primo «prima» del D0 usava `fullPage` e
  misurava male i bersagli: è stato rifatto e non va citato.
- La matrice prima → dopo qui sotto confronta `9318c89` con `8b4a25a` (175 coppie pagina × viewport × tema;
  `before/report.json`, `after/report.json`). Le correzioni successive sono misurate dalla **matrice completa
  su `60ec49a`** (sezione dedicata, `full/report.json`), che non ha un «prima» corrispondente per 1024 touch.
- Schermate in `before/` e `after/`: 14 coppie, stessa pagina, viewport e tema. Le «dopo» sono di `8b4a25a`
  salvo `ricevimento--375-light` e `banco-chiusura--375-light`, di `06a6e86` (prese su un DB più avanti
  nello stato della suite: stesse entità del seed, orari diversi).

## Matrice prima → dopo (controlli automatici)

Viewport 375/768/1024/1440 (375 e 768 con touch), «d» = tema scuro. Contrasto calcolato sul colore
effettivo con le trasparenze degli antenati; la sonda `#B0B0B0` su bianco deve risultare presa in ogni
schermata (prova che il controllo sa fallire).

| Pagina | Famiglia | Viewport (d = scuro) | Contrasto < 4,5:1 | Testo < 14 px | Bersagli < 44 px (touch) | Fuori bordo | Sonda contrasto |
|---|---|---|---|---|---|---|---|
| oggi | B1 Oggi | 375 375d 768 768d 1024 1024d 1440 1440d | 0 → 0 | 66 → 0 | 8 → 0 | 0 → 0 | presa |
| oggi-ricca | B1 Oggi | 375 768 1024 1440 375d 1440d | 0 → 0 | 63 → 0 | 6 → 0 | 0 → 0 | presa |
| documenti | B2 Magazzino | 375 768 1024 1440 375d 1440d | 0 → 0 | 395 → 0 | 9 → 0 | 0 → 0 | presa |
| documento | B2 Magazzino | 375 375d 768 768d 1024 1024d 1440 1440d | 0 → 0 | 296 → 0 | 20 → 0 | 0 → 0 | presa |
| magazzino | B2 Magazzino | 375 375d 768 768d 1024 1024d 1440 1440d | 0 → 0 | 72 → 0 | 8 → 0 | 0 → 0 | presa |
| magazzino-banco | B2 Magazzino | 375 1440 1440d | 0 → 0 | 48 → 0 | 2 → 0 | 0 → 0 | presa |
| movimento | B2 Magazzino | 375 1440 1440d | 0 → 0 | 93 → 0 | 6 → 0 | 0 → 0 | presa |
| ordine | B2 Magazzino | 375 1440 1440d | 0 → 0 | 48 → 0 | 2 → 0 | 0 → 0 | presa |
| ordini | B2 Magazzino | 375 768 1024 1440 375d 1440d | 0 → 0 | 555 → 0 | 11 → 0 | 21 → 0 | presa |
| ricevimenti | B2 Magazzino | 375 768 1024 1440 375d 1440d | 0 → 0 | 247 → 0 | 27 → 0 | 0 → 0 | presa |
| ricevimento | B2 Magazzino | 375 375d 768 768d 1024 1024d 1440 1440d | 0 → 0 | 452 → 0 | 16 → 0 | 2 → 0 | presa |
| analytics | B3 Analytics | 375 375d 768 768d 1024 1024d 1440 1440d | 0 → 0 | 72 → 0 | 68 → 0 | 0 → 0 | presa |
| vendite | C Analytics | 375 1440 1440d | 0 → 0 | 48 → 0 | 2 → 0 | 0 → 0 | presa |
| login | C Autenticazione | 375 768 1024 1440 375d 1440d | 0 → 0 | 48 → 0 | 6 → 0 | 0 → 0 | presa |
| banco | C Banco | 375 768 1024 1440 375d 1440d | 0 → 0 | 63 → 0 | 6 → 0 | 0 → 0 | presa |
| banco-chiusura | C Banco | 375 1440 1440d | 0 → 0 | 48 → 0 | 2 → 0 | 0 → 0 | presa |
| attivita | C Da confermare | 375 1440 1440d | 0 → 0 | 78 → 0 | 2 → 0 | 0 → 0 | presa |
| da-confermare | C Da confermare | 375 768 1024 1440 375d 1440d | 0 → 0 | 63 → 0 | 10 → 0 | 0 → 0 | presa |
| fornitori | C Fornitori | 375 1440 1440d | 0 → 0 | 145 → 0 | 6 → 0 | 0 → 0 | presa |
| guida | C Guida | 375 1440 1440d | 0 → 0 | 156 → 0 | 2 → 0 | 0 → 0 | presa |
| impostazioni | C Impostazioni | 375 768 1024 1440 375d 1440d | 6 → 0 | 537 → 0 | 63 → 0 | 0 → 0 | presa |
| ingrediente | C Ingredienti | 375 1440 1440d | 4 → 0 | 252 → 0 | 26 → 1 | 1 → 0 | presa |
| ingredienti | C Ingredienti | 375 768 1024 1440 375d 1440d | 0 → 0 | 741 → 0 | 69 → 0 | 0 → 0 | presa |
| invito-non-valido | C Invito | 375 1440 1440d | 0 → 0 | 3 → 0 | 0 → 0 | 0 → 0 | presa |
| nuovo-ordine | C Ordini | 375 1440 1440d | 0 → 0 | 72 → 0 | 7 → 0 | 0 → 0 | presa |
| prenotazioni | C Ordini clienti | 375 1440 1440d | 0 → 0 | 84 → 0 | 6 → 0 | 0 → 0 | presa |
| produzione | C Produzione | 375 768 1024 1440 375d 1440d | 0 → 0 | 201 → 0 | 15 → 0 | 0 → 0 | presa |
| ricetta | C Ricette | 375 1440 1440d | 0 → 0 | 48 → 0 | 2 → 0 | 0 → 0 | presa |
| ricette | C Ricette | 375 768 1024 1440 375d 1440d | 0 → 0 | 165 → 0 | 12 → 0 | 0 → 0 | presa |
| fornitore-home | Fornitore | 375 1440 1440d | 0 → 0 | 195 → 0 | 4 → 0 | 0 → 0 | presa |
| fornitore-ordini | Fornitore | 375 1440 1440d | 0 → 0 | 93 → 0 | 6 → 0 | 0 → 0 | presa |
| portale-non-valido | Portale | 375 1440 1440d | 0 → 0 | 6 → 0 | 0 → 0 | 0 → 0 | presa |
| analytics-fonte-giu | Stato fonte non disponibile | 375 1440 1440d | 0 → 0 | 48 → 0 | 2 → 0 | 0 → 0 | presa |
| magazzino-fonte-giu | Stato fonte non disponibile | 375 1440 1440d | 0 → 0 | 48 → 0 | 2 → 0 | 0 → 0 | presa |
| oggi-fonte-giu | Stato fonte non disponibile | 375 1440 1440d | 0 → 0 | 45 → 0 | 2 → 0 | 0 → 0 | presa |
| magazzino-sola-lettura | Stato sola lettura | 375 1440 1440d | 0 → 0 | 45 → 0 | 2 → 0 | 0 → 0 | presa |
| oggi-sola-lettura | Stato sola lettura | 375 1440 1440d | 0 → 0 | 45 → 0 | 2 → 0 | 0 → 0 | presa |
| analytics-altra-org | Stato vuoto | 375 1440 1440d | 0 → 0 | 45 → 0 | 2 → 0 | 0 → 0 | presa |
| oggi-altra-org | Stato vuoto | 375 1440 1440d | 0 → 0 | 45 → 0 | 2 → 0 | 0 → 0 | presa |
| **Totale** | | 175 coppie | 10 → 0 | 5774 → 0 | 443 → 1 | 24 → 0 | |

L'ultimo bersaglio < 44 px («Da ricezione ordine del …», scheda ingrediente a 375) è corretto in
`4d1baa8`; ricatturata la sola pagina: 0 bersagli < 44 px, 0 fuori bordo, 0 contrasti a 375/1440/1440d.

## Matrice completa su `60ec49a` (solo «dopo»)

`DESIGN_MATRIX=full bash scripts/e2e/local.sh design after`: 40 pagine e stati, ognuno a 375, 768, 1024 e 1440
nei due temi, più 1024 con touch (tablet orizzontale) in chiaro. Oltre ai controlli della matrice sopra, conta
il **testo che esce dal proprio controllo** (pulsante, link, etichetta), misurato sui nodi di testo: il
controllo «fuori bordo» guarda gli elementi e non aveva visto l'etichetta tagliata del ricevimento.

| Viewport | Coppie | Contrasto < 4,5:1 | Testo < 14 px | Bersagli < 44 px (touch) | Fuori bordo | Testo fuori dal controllo | Sonda |
|---|---|---|---|---|---|---|---|
| 375 (touch) | 80 | 0 | 0 | 0 | 0 | 0 | presa in tutte |
| 768 (touch) | 80 | 0 | 0 | 0 | 0 | 0 | presa in tutte |
| 1024 | 80 | 0 | 0 | — | 0 | 0 | presa in tutte |
| 1440 | 80 | 0 | 0 | — | 0 | 0 | presa in tutte |
| 1024 touch | 40 | 0 | 0 | 0 | 0 | 0 | presa in tutte |
| **Totale** | **360** | **0** | **0** | **0** | **0** | **0** | |

Corsa per corsa: su `858809d` 1024 touch dava **494 bersagli < 44 px**, tutti nel chrome (voci della sidebar
40 px, logo 22 px, «Operativo», «Nuovo ordine») → corretti in `b9026c0`. Su `b9026c0` il nuovo controllo
dava testo fuori dal controllo in: etichetta «Conferma e aggiorna magazzino» a 375 (corretta in `9ed6dbe`),
campi «Ricevuto»/«Scadenza» e nomi troncati nella coda del ricevimento a 1024 (corretti in `06a6e86`), più
falsi positivi sul testo `.sr-only` (esclusi dal controllo). Su `06a6e86` tutto a zero. La revisione a occhio a 1024 ha poi trovato «Aggiungi riga manualmente» stretto e
fuori dal riquadro nel ricevimento (colonna centrale ~280 px: la misura sui nodi di testo non lo coglie
perché il campo è un `input`) → `60ec49a`: coda laterale solo da 1400 px. Ricatturata la matrice completa su
`60ec49a`: 360 coppie, ancora tutto a zero.

## Revisione visiva (schermate guardate)

Guardate a occhio, oltre ai controlli automatici: Oggi, Magazzino, documento, ricevimento, Analisi (D2);
banco 1440, chiusura del banco 375, Da confermare 1440, ordini 768, ricetta 1440, ingrediente 375, nuovo
ordine 375, fornitori 1440, prenotazioni 1440, produzione 375, ricevimento 375 (D3); dopo le correzioni:
ricevimento 375, 1024 e 1440, chiusura del banco 375, documenti 1440, fornitori 1024 touch (sidebar a icone 44 px). Corretti dopo la
revisione: etichetta del ricevimento tagliata, casella di riga 44 px e campi disallineati nella chiusura del
banco, pillole attive piene e «Cerca» pieno accanto all'azione della pagina (ordini, documenti), ricevimento a 1024
su tre colonne troppo strette, «Scheda →» spezzato nei fornitori. Le altre
pagine della matrice (portale, fornitore, invito, registrazione, guida, attività, movimento, vendite,
impostazioni) hanno solo i controlli automatici.

## Contrasto dei token

| Coppia | Chiaro | Scuro | Soglia |
|---|---|---|---|
| Testo su fondo | 14.98:1 | 15.99:1 | 4.5:1 |
| Testo su riquadro | 16.35:1 | 14.38:1 | 4.5:1 |
| Secondario su fondo | 5.80:1 | 8.12:1 | 4.5:1 |
| Secondario su riquadro | 6.33:1 | 7.30:1 | 4.5:1 |
| Secondario su surface-offset | 5.49:1 | 6.57:1 | 4.5:1 |
| Testo su selezionato (primary-light) | 13.81:1 | 11.92:1 | 4.5:1 |
| Pulsante pieno (primary-fg su primary) | 16.35:1 | 15.99:1 | 4.5:1 |
| Pulsante danger (danger-fg su danger) | 6.57:1 | 8.21:1 | 4.5:1 |
| Pulsante success (fg su success) | 5.10:1 | 9.62:1 | 4.5:1 |
| Errore su riquadro (danger) | 6.57:1 | 7.38:1 | 4.5:1 |
| Errore su danger-light (danger-hover) | 7.86:1 | 9.64:1 | 4.5:1 |
| Da verificare su warning-light | 6.33:1 | 9.66:1 | 4.5:1 |
| Da verificare su riquadro | 6.79:1 | 10.78:1 | 4.5:1 |
| Registrato su success-light | 5.83:1 | 9.36:1 | 4.5:1 |
| Atteso su info-light | 7.85:1 | 9.15:1 | 4.5:1 |
| Anello di focus su fondo | 4.73:1 | 7.91:1 | 3.0:1 |
| Marchio (accent) su riquadro — solo grafica | 5.65:1 | 7.79:1 | 3.0:1 |

`ink-faint` (`#A1A5AB` / `#4A4E55`) è solo decorativo (icone `aria-hidden`, separatori): non è in tabella
perché non porta testo.

## Gesti e tempi dei percorsi della home

`local.sh measure after` eseguito **due volte con lo stesso percorso** (il modo `before` dello spec segue
un percorso diverso, quindi non si usa per confrontare build): sulla copia a `9318c89` e su `94ddcf6`, stesso
stato del DB, tre giri per percorso. File in `home-paths/`.

| Percorso | Profilo | Tocchi 9318c89 → 94ddcf6 | Campi scritti | Tempo mediano (ms) |
|---|---|---|---|---|
| 0 · apertura della home | telefono | — | — | contenuto 103 → 98 · richieste Supabase 22 → 24 |
| 1 · piano dalla chat al sito | telefono | 0 → 0 | 0 → 0 | 7529 → 7976 |
| 2 · attività dalla home alla soluzione | telefono | 2 → 2 | 0 → 0 | 399 → 394 |
| 3 · dal costo incompleto all’ingrediente | telefono | 2 → 2 | 1 → 1 | 465 → 460 |
| 0 · apertura della home | desktop | — | — | contenuto 93 → 101 · richieste Supabase 22 → 24 |
| 1 · piano dalla chat al sito | desktop | 0 → 0 | 0 → 0 | 7499 → 7505 |
| 2 · attività dalla home alla soluzione | desktop | 2 → 2 | 0 → 0 | 395 → 417 |
| 3 · dal costo incompleto all’ingrediente | desktop | 2 → 2 | 1 → 1 | 436 → 432 |

Le 2 richieste in più all'apertura di ogni pagina sono la lettura dello stato del canale nel layout
(riga in sidebar e nel menu «Altro»): partono in parallelo con gli altri conteggi del chrome. Da `858809d`
layout e home dovrebbero condividere la lettura (`cache` di React): atteso, non misurato. Il percorso 1
aspetta il rilevamento automatico della home (`HomeLive`): la differenza di tempo è il passo del polling.

## Controlli d'interazione (script Playwright sull'app locale, `94ddcf6`)

Non rieseguiti dopo i commit di codice successivi (`858809d` … `60ec49a`): quelli cambiano classi di
bersagli, filtri, ricevimento e chiusura banco, non il fuoco né i dialoghi.

| Controllo | Esito |
|---|---|
| Tastiera: 40 Tab su /dashboard, /inventory, /analytics a 1440 | 115 fuochi, tutti con anello ≥ 2 px (`focus`) |
| Zoom 200 % (finestra 1440 → layout 720 px, DPR 2) su 6 pagine | 0 scorrimento orizzontale, 0 elementi fuori bordo |
| Movimento ridotto (`reducedMotion: reduce`) su /dashboard | 0 transizioni/animazioni > 10 ms su 45 elementi |
| Menu «Altro» a 375 (chiaro e scuro) | etichettato, fuoco dentro, Esc chiude, chiudi 44×44, riga del canale 44 px |
| Dialogo di conferma «Annulla ricevimento» a 375 | `aria-modal`, etichettato, fuoco dentro, Esc chiude, chiudi 44×44 |
| Sidebar desktop in una finestra normale | sticky, alta quanto il viewport |

## Suite e controlli del repository

| Comando | Esito |
|---|---|
| `bash scripts/e2e/local.sh all` (base, prima del lavoro) | 175 passati, 0 falliti, 2 saltati |
| `bash scripts/e2e/local.sh all` su `cbc3052` (dopo il D2) | 175 / 0 / 2 |
| `bash scripts/e2e/local.sh all` su `8b4a25a` | 175 / 0 / 2 |
| `bash scripts/e2e/local.sh all` su `94ddcf6` | 175 / 0 / 2 |
| `bash scripts/e2e/local.sh all` su `06a6e86`, 1ª corsa | 173 / **1** / 2, 1 non eseguito: T8 di `86-telegram` (esito della scheda dopo la conferma dal sito; la proposta risulta applicata). Intermittente già prima di questo branch; `ChannelProposals.tsx` non è stato toccato |
| `local.sh all 86-telegram` su `06a6e86` | 12 / 0 |
| `local.sh all` su `06a6e86`, 2ª corsa | 157 / **1** / 2, 17 non eseguiti: H4h di `95-faseH-s3` (il primo autosalvataggio non parte entro 5 s). `NewPlanForm.tsx` ha solo cambi di classi; causa non riprodotta né provata sul baseline |
| `local.sh all 95-faseH-s3` su `06a6e86` | 11 / **1** / 3: H6 (vendita rapida) non trova la tessera; probabile dipendenza dallo stato lasciato dagli spec precedenti (passa nella suite completa), non verificata sul baseline |
| `local.sh all` su `06a6e86`, 3ª corsa | **175 / 0 / 2** |
| `bash scripts/e2e/local.sh all` su `60ec49a` (HEAD del codice) | **175 / 0 / 2** |
| `npx tsc --noEmit -p .` | pulito |
| `npx vitest run` | 116 file, 1249 test passati |
| `npm run lint` | 0 errori, 40 avvisi (gli stessi di prima) |
| Build | `next build` della copia pulita in `local.sh app` (senza `.env*`), riuscita |

`npm run build` **non** è stato eseguito nel repository: Next caricherebbe `.env.local`, che punta al cloud
e non va usato. La build verificata è quella della copia pulita.
