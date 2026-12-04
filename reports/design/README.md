# Redesign della console — verifiche (dicembre 2026)

Branch `design/pillar-redesign`, base `9318c89`. Dati sintetici del seed e2e locale (`@example.test`).
Specifica visiva: [`docs/design/DESIGN_SYSTEM.md`](../../docs/design/DESIGN_SYSTEM.md). Stato e limiti:
[`docs/design/DESIGN_HANDOFF.md`](../../docs/design/DESIGN_HANDOFF.md).

**Verdetto della verifica finale (`dfe9d32`): pronto per revisione visiva del proprietario.** Difetti aperti,
tutti presenti anche a `9318c89`: vedi «Cosa resta aperto». Gli zeri delle matrici valgono per i controlli
implementati; non sono una dichiarazione di accessibilità completa né di assenza di difetti.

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
  su `60ec49a`, `0b625ef` e `dfe9d32`** (sezione dedicata, `full/report.json` di `dfe9d32`), che non ha un «prima» corrispondente per 1024 touch.
- Schermate in `before/` (`9318c89`) e `after/` (`dfe9d32`, matrice completa): 16 coppie, stessa pagina,
  viewport e tema, stesse entità del seed. Differenze di dati, non di struttura: orari e quantità; in
  `oggi-ricca` «dopo» compare il compito «Da verificare · Chiudi il banco», che la home mostra solo dopo
  l'orario di chiusura (`closingTime` in `lib/today-focus.ts`, stessa logica di `9318c89`): la cattura
  «prima» è delle 15:20, la «dopo» delle 18:22. `after/report.json` resta la matrice ridotta di `8b4a25a`.
- `gerarchia-60ec49a/`: ordini e fornitori a 375 prima della correzione della gerarchia (azione della card
  piena, «Cerca» e «Collega» pieni), per decidere la regola confrontandoli con `after/`.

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

## Matrice completa su `60ec49a`, `0b625ef` e `dfe9d32` (solo «dopo»)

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
`60ec49a`: 360 coppie, ancora tutto a zero. Dopo le correzioni della verifica finale ricatturata su `0b625ef`:
360 coppie, tutto a zero; di nuovo su `dfe9d32`: 360 coppie, tutto a zero, sonda presa in 360
(`full/report.json` è ora questa corsa). Gli zeri valgono per i
controlli implementati: per esempio i nomi del seed sono brevi, e i titoli tagliati li ha trovati solo il
controllo mirato con nomi da 140 caratteri.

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
layout e home condividono la lettura (`cache` di React): **misurato** nella verifica finale (sotto). Il percorso 1
aspetta il rilevamento automatico della home (`HomeLive`): la differenza di tempo è il passo del polling.

## Verifica finale mirata (codice `dfe9d32`, strumenti `04acd49` e `5e1268b`)

**Build e configurazione.** Tutte le misure sono sulla copia pulita di `local.sh app`/`all`: `rsync` del
working tree senza `.git`, `e2e`, `reports` e `.env*`, `next build` da zero e `next start` su `:3000` con le
sole variabili di `.env.e2e.local`, contro lo stack locale `bakeryos-e2e` e il seed sintetico. Nessuna
credenziale cloud. Tre build:

- **prima delle correzioni**: codice `60ec49a` (HEAD `4b93c81`);
- **dopo**: `ca1e995`, poi `0b625ef` (elenco dei ricevimenti) e `dfe9d32` (troncature a 375, casella
  dell'import ricette);
- **baseline**: la stessa copia sostituita con `git archive 9318c89` (`E2E_APP_PREBUILD`).

**Strumenti.** `e2e/design/checks.spec.ts` (`DESIGN_CHECKS=1 local.sh design after|before checks.spec.ts -g "…"`; il
controllo su `DESIGN_CHECKS` è da `5e1268b`, C9 da `b3cfe85`) ed
`e2e/design/zoom.cjs` (con `node`, fuori dal runner). Risultati grezzi in `~/.bakeryos-e2e/design-checks*/`,
fuori dal repo. Dopo l'ultima correzione (`dfe9d32`): suite completa da zero **175 / 0 / 2** (una corsa),
matrice completa ricatturata (360 coppie, tutto a zero, sonda presa in 360: `full/report.json`), poi C2, C6,
C7c, C8 e C9 ripetuti sullo stato fresco della suite.

### Correzioni (difetti trovati qui, presenti anche a `9318c89` salvo dove detto)

| Difetto (riproduzione) | Prima | Dopo | Commit |
|---|---|---|---|
| Menu «Altro» a 375: Tab esce dal menu, alla chiusura il fuoco va al `body` | 24 uscite su 31 Tab (baseline 25) | 0 uscite; il fuoco torna ad «Altro» | `ca1e995` |
| Dialogo di conferma (`Modal`, `aria-modal`): Tab va alla pagina sotto il velo, fuoco non restituito | 28 su 31 (baseline 28) | 0; il fuoco torna ad «Annulla» | `ca1e995` |
| Scheletro di caricamento muto per i lettori di schermo | 0 `role=status`, 0 `aria-busy` | «Caricamento della pagina…» annunciato, `aria-busy` | `ca1e995` |
| Chiusura banco, rete giù durante la conferma: la pagina d'errore generica «Impossibile caricare i dati · Failed to fetch» sostituisce il modulo | modulo perso | il modulo resta con il conteggio scritto (38) e dice che la chiusura potrebbe non essere registrata | `ca1e995` |
| Nome lungo con parola senza spazi: titolo dell'ingrediente tagliato a 375 (si perdono anche le righe intere) | 2 elementi fuori bordo (baseline 3) | 0 | `ca1e995` |
| Filtro fornitore di `/receipts` più largo dello schermo con un nome lungo | 3 fuori bordo (baseline 3) | 0 | `ca1e995` |
| Casella «bozza» degli ordini al telefono: etichetta larga 40 px, angoli destri sul link della riga | 2 angoli su 4 | 4 su 4 | `ca1e995` |
| Ordini al telefono: sei pulsanti pieni uguali, uno per card, sotto «Nuovo ordine» | 7 pieni nella pagina | 1 | `ca1e995` |
| «Cerca» del magazzino e «Collega» dei fornitori pieni accanto all'azione della pagina | 2 pieni nel primo schermo | 1 | `ca1e995` |
| **Introdotto dal redesign**: testo a 14 px, la riga dei dettagli dell'elenco ricevimenti (`truncate` di `9318c89`) si tronca a 375 | 1 troncata (baseline 0) | a capo | `0b625ef` |
| **Introdotto o aggravato dal redesign**: con i nomi normali del seed (C9, 23 pagine × 375 e 1440) a 375 si troncano il fornitore negli ordini e nei fornitori, l'email del fornitore (a `9318c89` no), le note del piano, gli ingredienti del nuovo piano, il cliente nelle prenotazioni, il titolo della barra mobile «Ricette e anagrafiche». Il fornitore negli ordini e nei fornitori era troncato anche a `9318c89`; gli altri non sono stati misurati sul baseline | 13 troncature in 7 pagine | 0 su 46 coppie (23 pagine × 375 e 1440); i nomi vanno a capo, l'etichetta di stato resta intera | `dfe9d32` |
| Casella «Importa <ricetta>» dell'import: 16 px senza etichetta, fuori dalla matrice (stato non catturato) | 16×16 | 20 px in una label da 44 | `dfe9d32` |

Il titolo e il filtro non lasciavano scorrimento orizzontale (`overflow` 0): li ha trovati il controllo
«elemento oltre il bordo», non la matrice, che usa i nomi brevi del seed.

### Controlli ripetuti sulle ultime modifiche (su `ca1e995`)

| Controllo | Metodo | Esito |
|---|---|---|
| Tastiera | 7 pagine × 1024 e 1440, fino a 80 Tab per pagina: anello (outline ≥ 2 px o `box-shadow`), dentro lo schermo, non coperto (`elementFromPoint`) | 0 senza anello, 0 fuori schermo, 0 coperti su 14 coppie. Le pagine lunghe arrivano al limite degli 80 Tab: è controllato l'inizio della pagina, non tutto. Il controllo dell'anello accetta qualunque `box-shadow`, anche uno già presente a riposo |
| Menu «Altro» e conferma a 375 | aperti da tastiera; Esc subito e posizione del fuoco; poi 25 Tab e 6 Maiusc+Tab | vedi tabella sopra; Esc chiude, chiudi 44×44. La conferma in scuro non era stata misurata su `ca1e995`; su `dfe9d32` chiaro e scuro: 0 uscite, Esc chiude, il fuoco torna al comando |
| Movimento ridotto | 5 pagine con `reduce`, controllo con `no-preference` | 0 elementi in movimento con `reduce`; 22–59 senza preferenza (il controllo li vede) |
| **Zoom reale 200 %** | preferenza di zoom del profilo Chromium (`partition.default_zoom_level`), finestra 1440×900, Chrome completo in headless; **controllo**: stesso avvio senza preferenza | zoom: `innerWidth` 720, `outerWidth` 1440, DPR 2; controllo: 1440, 1440, DPR 1. Su 7 pagine: 0 scorrimento, 0 fuori bordo, 0 testo fuori dal controllo, 0 troncati. È lo zoom del browser (Cmd/Ctrl +), non un viewport ridotto |
| Caratteri del browser a 32 px | `webkit.webprefs.default_font_size` | **non rispettati**: radice 32 px, testo del corpo resta 17 px (token in px, anche a `9318c89`). Con la radice raddoppiata, spaziature in rem: 30 etichette dei giorni di Analisi sforano di 2 px, 5 controlli del ricevimento (baseline: 5 nel ricevimento, 51 fuori bordo negli ordini). Limite aperto, non corretto |
| Ricevimento | 375 touch, 1024, 1024 touch, 1440 | «Conferma e aggiorna magazzino» con il testo dentro e nello schermo (375: 208×92, va a capo); coda laterale solo a 1440; 0 fuori bordo |
| Chiusura banco 375 | spunta riga, «Seleziona tutti», conteggio | senza spunta «Contati» disabilitato, con spunta abilitato; tutti tolti / messi; «5 da scartare · 0 restano a banco»; campi allineati |

### Caselle: area cliccabile reale

Per ogni casella visibile (fino a 6 per pagina; `/banco/chiusura`, `/ingredients`, `/orders`, a 375 touch e
1440): i quattro angoli del quadrato da 44 px centrato sulla casella devono colpire la casella o la sua
etichetta (`elementFromPoint`), e un tocco reale sull'angolo in alto a sinistra deve cambiarne lo stato.

- Disegno 20×20 ovunque; etichette 44×44, «Seleziona tutti» del banco 343×48 a 375 (riga intera).
- 4 angoli su 4 e tocco riuscito per tutte, dopo `ca1e995` anche la bozza degli ordini (48×168); stesso esito
  ripetuto su `dfe9d32`.
- Un'eccezione: «Cioccolato fondente» in `/ingredients` a 375, 2 angoli su 4 perché la riga è sotto la
  barra di navigazione fissa in quella posizione di scorrimento. Non è l'area della casella.
- `/documents/new` e il ricevimento non hanno caselle visibili con i dati del seed: non provati. La casella
  dell'import ricette (`dfe9d32`) non è nel controllo: lo stato con le ricette proposte non è catturato.

### Stati

| Stato | Come | Esito |
|---|---|---|
| Caricamento | navigazione client verso `/inventory` con la risposta RSC ritardata 3 s | scheletro, nessuno zero finto; dopo `ca1e995` anche annunciato |
| Dati parziali | `revoke select` su `ingredient_price_events` (dettaglio ingrediente) e su `finished_goods_movements` (`/banco`), poi `grant` | ingrediente: nome e modulo presenti, «Origine del prezzo non disponibile» e «Storico non disponibile» dichiarati; banco: «Fonte non disponibile» su vendita rapida e chiusura, nessuna rimanenza finta. Recupero: dopo il `grant` e il ricaricamento tutte le sezioni `ok`. «Riprova» non compare su quelle due sezioni per chi può scrivere (`banco/page.tsx`, scelta di `9318c89`): il recupero è ricaricare |
| Testo lungo | nome di ingrediente e fornitore portati a 140 caratteri con una parola senza spazi; 9 pagine a 375 e 1440 | dopo `dfe9d32` nessun fuori bordo, scorrimento o troncatura: 0 su 18 coppie, nomi interi dove compaiono, 0 bersagli piccoli secondo la regola della matrice. A parte, 17 link «Modifica» isolati di 57×17 in `/ingredients` a 375 (e «← Ricevimenti» 109×21): la matrice esenta i link in linea e non li conta; stesso numero a `9318c89` (dimensioni non confrontate); non corretti né verificati contro l'eccezione di spaziatura di WCAG 2.5.8: vedi «Cosa resta aperto» |
| Errore e recupero di un'azione | chiusura del banco: 1) POST dell'azione interrotto; 2) `revoke execute` su `close_counter_batch`; 3) `grant` e stesso gesto | 1) vedi correzioni; 2) modulo e conteggi restano, avviso «permission denied for function close_counter_batch Il banco non è cambiato.»: **messaggio tecnico del database mostrato all'utente** (mappatura degli errori dell'azione, non toccata); 3) registrato «39 scartati» |
| Invito valido e accettazione | titolare di «Squadra E2E» crea un invito sola lettura a un indirizzo `@example.test` nuovo; pagina anonima a 375 e 1440; registrazione; accettazione; account e righe cancellati alla fine | pagine pulite (0 fuori bordo, 0 bersagli piccoli); il ruolo è spiegato prima di accettare; dopo, `/dashboard` di «Pasticceria Squadra E2E» |
| Portale valido | link generato per «Molino Esterno E2E», elenco e ordine da anonimo a 375 e 1440 | 0 fuori bordo, 0 troncati, 0 bersagli piccoli |

Il caso della conferma con la rete giù, sul baseline, non è stato riprodotto: la corsa su HEAD aveva già
chiuso il banco e la copia a `9318c89` non aveva prodotti da chiudere. L'attribuzione al baseline viene dal
codice: `send()` di `CounterCloseForm` e `app/(main)/error.tsx` sono gli stessi di `9318c89`, salvo classi.

### Gerarchia dei pulsanti pieni

Contati i pulsanti con lo sfondo `primary` su 22 pagine a 1440 e 375 (`C8`, su `dfe9d32` con lo stato fresco della
suite: nelle corse precedenti C8 girava dopo la chiusura del banco e su `/banco/chiusura` non trovava
«Conferma chiusura»). Dopo le correzioni:

- ogni pagina ha al massimo un pieno nel primo schermo;
- unica eccezione, Da confermare a 1440: due, uno per coda, come prevede §4 (due code);
- moduli più in basso (Impostazioni: 4 moduli, 4 pieni) e pieni disabilitati del ricevimento a parte.

La regola «uno per modulo o card» non bastava negli elenchi di card ripetute: §4 ora dice che lì l'azione
della card è contornata.

### Richieste della home

Stesso metodo della misura precedente: `local.sh measure after`, percorso 0, cinque aperture.

- `0b625ef`: **22** richieste Supabase sia al telefono sia al desktop.
- Valori precedenti nel report: 22 a `9318c89`, 24 a `94ddcf6`. Quelle due corse non sono salvate in
  `home-paths/`. I file `after-*.json` tracciati vengono da un'altra corsa, del 2 dicembre alle 21:02, con 21
  richieste e senza commit registrato. La corsa di `0b625ef` è in `home-paths/0b625ef-*.json`.
- Le corse non erano sullo stesso stato del DB, quindi il numero è coerente con la lettura condivisa ma da
  solo non la prova. Il confronto che la prova è quello qui sotto, nella stessa sessione sulle due build.

Conteggio per pagina dal log del gateway locale (`R3`, account della home, cinque aperture, mediana):

| | `/dashboard` totali | `/dashboard` `channel_link_status` | `/inventory` totali | `/inventory` `channel_link_status` |
|---|---|---|---|---|
| `9318c89` | 21 | 2 | 9 | 0 |
| `60ec49a` | 21 | 2 | 11 | 2 |

- **Verificato**: sulla home layout e pagina condividono la lettura dello stato del canale. Con `cache` le
  letture restano 2 (Telegram e WhatsApp); senza sarebbero 4.
- **Non è un'ottimizzazione delle altre pagine**: ogni pagina diversa dalla home ha ancora 2 richieste in più
  rispetto a `9318c89`, cioè la riga del canale nel layout.

### H4h e T8: riproduzioni comparabili

Stessa riproduzione sulle due build (`R1`, `R2`), stessi passi del test, nessuna asserzione o attesa cambiata.

**H4h** (`95-faseH-s3`, il primo autosalvataggio del piano entro 5 s). Sequenza esatta di `freshPlan`:
`goto`, poi subito `count()` del banner, poi `route`, `fill` e attesa di 5 s.

| Braccio | `60ec49a` | `9318c89` |
|---|---|---|
| A · una bozza del piano già sul server | **12 falliti su 12**: `count()` dà 0 in 12/12, il banner compare dopo, nessun POST | **12 su 12**, stesso meccanismo |
| B · nessuna bozza | 0 su 12 | 0 su 12 |
| C · bozza scartata dall'interfaccia come nella pulizia di H4g, contesto chiuso subito | 0 su 6 | 0 su 6 |

- **Meccanismo**: `count()` non aspetta, e alla risposta di `goto` la pagina non è ancora idratata (15/15).
  Se una bozza del piano di quell'utente è rimasta sul server, `freshPlan` non la vede e non la scarta. La
  bozza in sospeso blocca l'autosalvataggio (`decided` falso in `useWorkDraft`), e l'asserzione fallisce
  sempre.
- **Attribuzione**: difetto del test, uguale nel baseline.
- **Incertezza**: che nella corsa rossa ci fosse una bozza rimasta è **dedotto** dal meccanismo, non osservato
  (quella corsa non registrava lo stato delle bozze), e quale passo l'avrebbe lasciata non è identificato.
  Sono candidati gli altri test che usano lo stesso `count()` non atteso e quelli che creano bozze del piano.
- **Non corretto qui**: la correzione è nel test, attendere in modo deterministico la decisione sulla bozza.

**T8** (`86-telegram`, «conteggio salvato» nella scheda dopo la conferma dal sito). Un `MutationObserver`
registra quando l'esito compare e quando sparisce.

| | `60ec49a` | `9318c89` |
|---|---|---|
| Esito comparso dopo il clic | 118–149 ms | 100–452 ms |
| Esito visibile per | **53–67 ms**, poi la scheda sparisce | **49–60 ms**, poi la scheda sparisce |
| Asserzione di T8 soddisfatta | 1 su 6 | 4 su 6 |

- **Meccanismo**: la conferma applicata fa `router.refresh()` e `revalidatePath`. La proposta esce dalla coda
  e la scheda, con dentro l'esito, si smonta.
- **Difetto di prodotto, uguale nel baseline**: chi conferma dal sito non vede la conferma, che resta a
  schermo per meno di un decimo di secondo. `ChannelProposals.tsx` e `site-actions.ts` non sono stati
  toccati.
- T8 passa quando Playwright legge in quella finestra. La differenza 1/6 contro 4/6, su sei giri, non
  permette di dire che una build passi più spesso.
- **Non corretto qui**: è logica del canale, non del redesign.

### Cosa resta aperto (non corretto)

- Esito della conferma dal sito invisibile (T8, sopra): difetto di prodotto, anche a `9318c89`.
- H4h: la pulizia di `freshPlan` non aspetta il banner. Rosso deterministico quando resta una bozza.
- Messaggio tecnico del database mostrato nella chiusura del banco quando la funzione fallisce.
- Preferenza dei caratteri del browser ignorata: token in px.
- Bersagli piccoli non contati dalla matrice: 17 link «Modifica» isolati di 57×17 in `/ingredients` a 375
  (fuori da una frase, quindi non coperti dall'esenzione dei link in linea) e «← Ricevimenti» 109×21. La
  matrice li esenta come link in linea; stesso numero a `9318c89`. Eccezione di spaziatura non verificata.
- `BottomSheet` (selettore di vista): stesso schema del `Modal` prima della correzione, senza trappola né
  ritorno del fuoco. Non misurato né corretto.
- Lettore di schermo reale non provato: annunci e ruoli sono letti dal DOM, non ascoltati.

I controlli d'interazione di `94ddcf6` (40 Tab, zoom «720 px / DPR 2» senza controllo, menu e dialogo
senza prova della trappola) sono sostituiti da questa sezione: il primo dichiarava «fuoco dentro» per menu e
dialogo, ma non provava che il fuoco ci restasse.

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
| `bash scripts/e2e/local.sh all` su `60ec49a` | **175 / 0 / 2** |
| `bash scripts/e2e/local.sh all` su `ca1e995` (correzioni della verifica finale) | **175 / 0 / 2** |
| `bash scripts/e2e/local.sh all` su `0b625ef` | **175 / 0 / 2** |
| `bash scripts/e2e/local.sh all` su `dfe9d32` (HEAD del codice) | **175 / 0 / 2** |

Ogni riga è **una** corsa. H4h e T8 non sono «risolti» dalle corse verdi: sono spiegati nella verifica finale
(H4h: rosso deterministico quando una bozza del piano resta sul server; T8: esito visibile meno di 70 ms),
con la stessa riproduzione sul baseline.
| `npx tsc --noEmit -p .` (su `ca1e995`, `0b625ef`, `dfe9d32`) | pulito |
| `npx vitest run` (ripetuto su `dfe9d32`) | 116 file, 1249 test passati |
| `npm run lint` (ripetuto su `dfe9d32`) | 0 errori, 40 avvisi (gli stessi di prima) |
| Build | `next build` della copia pulita in `local.sh app`/`all` (senza `.env*`), riuscita a `0b625ef` e a `dfe9d32` |

`npm run build` **non** è stato eseguito nel repository: Next caricherebbe `.env.local`, che punta al cloud
e non va usato. La build verificata è quella della copia pulita.
