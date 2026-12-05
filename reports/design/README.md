# Redesign della console — verifiche (dicembre 2026)

Branch `design/pillar-redesign`, base `9318c89`. Dati sintetici del seed e2e locale (`@example.test`).
Specifica visiva: [`docs/design/DESIGN_SYSTEM.md`](../../docs/design/DESIGN_SYSTEM.md). Stato e limiti:
[`docs/design/DESIGN_HANDOFF.md`](../../docs/design/DESIGN_HANDOFF.md).

**Verdetto (codice `8ccdc97`, test `40573f0`).** Catena completa su `bb4bca0`. Su `40573f0`, che cambia solo
l'avviso senza bozza e tre test, rifatti tsc, vitest, lint e suite completa. Due cose separate:
- **Completamento tecnico**:
  - residui 2, 4 e 5 chiusi nel primo giro;
  - **residuo 1 chiuso per la bozza già presente**: prima della scelta non si scrive, e lettura, ripresa e
    scarto falliti tengono la bozza;
  - **residuo 1 non chiuso del tutto**: il testo scritto dopo la scelta e non ancora confermato dal server fa
    chiedere conferma prima di ricaricare o chiudere, ma questo è provato solo su Chromium desktop. Restano
    due modi di perdere gli ultimi secondi di testo durante il salvataggio:
    - sui telefoni, dove `beforeunload` può non comparire;
    - **con un link interno** (barra, menu) cliccato entro gli 800 ms di attesa: la navigazione del sito non
      passa da `beforeunload`, e il testo non arriva al server (sonda);
  - **residuo 3 chiuso su telefono** in Ordini, Analytics e Ricevimento, con la preferenza di testo di
    Chromium; il testo a 32 px su desktop resta aperto, fuori perimetro.
- **Approvazione visiva del proprietario: non ancora data.** È il passo che manca prima della PR.

Storico: la verifica finale di `dfe9d32` aveva dato «pronto per revisione visiva» con difetti aperti
presenti anche a `9318c89` (vedi «Cosa restava aperto»). Gli zeri delle matrici valgono per i controlli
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
- Schermate in `before/` (`9318c89`) e `after/` (`bb4bca0`, matrice completa catturata subito dopo una suite
  su stack appena riseminato, senza i controlli in mezzo; prima erano di `3182f86`, `1b4921c` e ancora prima di
  `dfe9d32`): 16 coppie, stessa pagina, viewport e tema, stesse entità del seed.
  - La cattura di `bb4bca0` è delle 00:03 del 5 dicembre, cioè dopo la mezzanotte. Rispetto a quella di `3182f86`
    cambiano altezza `oggi-ricca` a 375 e 1440 (manca il compito «Chiudi il banco»: è un giorno nuovo),
    `banco-chiusura--375` («con riporto da ieri»), `produzione--375` (piani in più creati da H4p e H4q) e
    `documento--1440` (una riga in meno nel documento). Sono differenze di dati, non di layout: viste a occhio.
    A 375 la barra in basso è su una riga, con etichette a 14 px.
  - Le differenze sono di dati, non di struttura: orari e quantità.
  - In `oggi-ricca` «dopo» compare il compito «Da verificare · Chiudi il banco»: la home lo mostra solo dopo
    l'orario di chiusura (`closingTime` in `lib/today-focus.ts`, stessa logica di `9318c89`).
  - Una prima cattura da `1b4921c`, fatta dopo C7d, R1, C10 e T8, mostrava il banco già chiuso e 126
    scarti: è stata scartata e rifatta.
  - `after/report.json` resta la matrice ridotta di `8b4a25a`.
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

### Cosa restava aperto a `dfe9d32`

- ~~Esito della conferma dal sito invisibile (T8)~~, ~~H4h~~, ~~messaggio tecnico del database nella chiusura
  del banco~~, ~~bersagli piccoli non contati~~: chiusi nella sezione «Residui prima del rilascio» qui sotto.
- Preferenza dei caratteri ignorata e testo perso con una bozza già salvata: **risolti in parte**, stessa
  sezione.
- `BottomSheet` (selettore di vista): stesso schema del `Modal` prima della correzione, senza trappola né
  ritorno del fuoco. Non misurato né corretto.
- Lettore di schermo reale non provato: annunci e ruoli sono letti dal DOM, non ascoltati.

I controlli d'interazione di `94ddcf6` (40 Tab, zoom «720 px / DPR 2» senza controllo, menu e dialogo
senza prova della trappola) sono sostituiti da questa sezione: il primo dichiarava «fuoco dentro» per menu e
dialogo, ma non provava che il fuoco ci restasse.

## Residui prima del rilascio (codice `30714e8`)

Commit su `dfe9d32`, uno o più per residuo. Primo giro (`f01ee5f`…`1b4921c`): residui 2, 4 e 5 chiusi, 1 e 3
in parte. Secondo giro, solo su 1 e 3: `d320d02` (residuo 1), `588ff14` e `3182f86` (residuo 3), più `25e135a`
(solo `e2e/tests`: H4q e date dei piani). Terzo passo, dopo la revisione dell'advisor: `85eaa4c` (residuo 3,
barra in basso tra 16 e 20 px), `30714e8` (residuo 1, testo non salvato e ricarica), `bb4bca0` (solo test e
sonda); dopo l'ultima revisione dell'advisor `8ccdc97` (avviso senza bozza basato sul contenuto) e `40573f0`
(H4p, H4r, H4s).
- Riproduzioni «prima» del primo giro: build di `dfe9d32` (`~/.bakeryos-e2e/residui-prima*`).
- Riproduzioni «prima» del secondo giro: build di `1b4921c` (copia a `bd84038`, codice identico), con i test
  nuovi lanciati contro di essa prima di ricostruire (`~/.bakeryos-e2e/r1-rosso-1b4921c*`,
  `r3-rosso-1b4921c*`).
- Prove «dopo»: build di `3182f86` (`~/.bakeryos-e2e/residui-dopo-3182f86*`, cattura pulita in
  `residui-pulita-3182f86*`), stesso stack locale e stesso seed sintetico.
- Terzo passo: prove rosse sulla build di `3182f86` prima di ricostruire (`r1-h4rs-rosso-3182f86.log`,
  `r3-barra-rosso-3182f86.log`); catena finale su `bb4bca0` (`~/.bakeryos-e2e/residui-dopo-bb4bca0*`,
  `residui-pulita-bb4bca0*`, riepilogo in `dopo-bb4bca0.log`).

### 1 · Bozza già salvata (`f01ee5f`, `d320d02`, `30714e8`, `8ccdc97`; test `25e135a`, `bb4bca0`, `40573f0`) — chiuso per la bozza già presente; avviso sul testo non salvato provato solo su Chromium

**Prima** (`1b4921c`): con una bozza già sul server il form restava modificabile. Quello che si scriveva
prima di scegliere era avvisato ma non salvato (salvarlo avrebbe sostituito la bozza), e ricaricando si
perdeva.

**Dopo** (`d320d02`): finché la bozza non è ripresa o scartata il form non si modifica: niente di scritto da
perdere. Il banner spiega la scelta: «Prima di scrivere, scegli: «Riparti dalla bozza» continua il lavoro
salvato; «Scarta» la elimina e parti da capo…».
- Il form (piano di produzione e import ricette) è un `fieldset` disabilitato in tre casi:
  - finché il hook non ha controllato se c'è una bozza;
  - con una bozza in attesa di scelta;
  - con la lettura della bozza fallita, finché non si sceglie esplicitamente di continuare senza.
- «Scarta» sblocca solo quando il server conferma la cancellazione.
- Un solo sistema di bozze (quello di ADR 011); nessuna migration.

**Riproduzione C10** (utente del seed, bozza del piano già sul server):

| Scenario | Prima (`1b4921c`) | Dopo (`3182f86`, ripetuto su `bb4bca0`) |
|---|---|---|
| A · apro, provo a scrivere senza scegliere, ricarico | campo modificabile, testo scritto, avviso, 0 POST; **dopo la ricarica il testo è perso** | campo disabilitato, scelta spiegata: il tentativo di scrittura non entra; 0 POST; bozza intatta; dopo la ricarica stessa situazione |
| B · poi «Riparti dalla bozza» | chiedeva conferma per sostituire il testo scritto | nessun testo da sostituire: riprende subito; campo = bozza |
| C · poi «Scarta», esco e rientro | il testo scritto diventava la bozza | niente era stato scritto; dopo lo scarto confermato form vuoto e libero, nessuna bozza |
| D · riprendo, poi modifico | salvato | salvato (invariato) |

**Errori e recupero**:
- **Scarto fallito** (H4o, DELETE risposto 500): la bozza resta sul server, il banner dice «Scarto non
  riuscito… Riprova tra poco», il form resta bloccato; «Riparti» funziona e la modifica dopo si salva.
- **Lettura fallita** (H4p, permesso su `get_my_work_draft` revocato nel DB locale): la pagina resta bloccata
  e mostra un avviso (`role="alert"`) con due scelte, «Riprova a leggere la bozza» (ricarica) e «Continua senza
  bozza».
  - Continuando senza bozza, sotto il form resta l'avviso «quello che scrivi qui non viene salvato. Registra
    prima di chiudere o ricaricare la pagina». Da `30714e8`, se si è scritto qualcosa, chiudere o ricaricare fa
    anche chiedere conferma al browser. Confermando l'uscita il testo si perde, per scelta esplicita.
  - 0 POST: la bozza non letta non si sovrascrive, e registrare un piano non la cancella.
  - Tornata la lettura, la bozza è ancora lì.
- **Ripresa**: applica la bozza già letta, senza rete; non ha un caso di errore suo. Il salvataggio che segue
  ha i suoi stati (in corso, salvata, non salvata).

**Testo non ancora salvato e ricarica** (terzo passo, `30714e8`). Sonda chiesta dall'advisor: bozza vecchia
scartata, testo nuovo scritto, autosalvataggio fermo nel browser, ricarica mentre è in volo.
- **Prima** (`3182f86`, e già così a `9318c89`: stessa attesa di 800 ms, nessun `beforeunload` nel codice): la
  pagina riaperta era vuota e modificabile (`data-draft-state = none`), senza dialogo, nessuna bozza sul server.
  **Testo perso in silenzio.** H4r rosso su quella build: nessun dialogo `beforeunload`
  (`r1-h4rs-rosso-3182f86.log`).
- **Causa**: tra la scrittura e la conferma del server (attesa di 800 ms più il POST) niente tratteneva
  l'uscita.
- **Correzione**: `useWorkDraft` tiene un flag «non confermato» e, solo finché è attivo, registra
  `beforeunload`, quindi il browser chiede conferma prima di uscire. Il flag si accende quando:
  - un salvataggio è in attesa o in volo;
  - l'ultimo salvataggio non è riuscito;
  - dopo «Continua senza bozza» il form è cambiato.

  Si spegne alla conferma del server, alla registrazione (`clear`) e allo smontaggio. Con la bozza in attesa
  di scelta non si accende, perché non si può scrivere. Nessun secondo sistema di bozze: nessuna copia locale
  e nessun invio all'uscita (quest'ultimo correrebbe contro la lettura della pagina che si riapre).
- **Dopo** (`bb4bca0`):
  - **H4r**, POST fermo nel browser: la ricarica chiesta dalla pagina fa comparire il dialogo `beforeunload`.
    Restando, il testo c'è ancora e, lasciato andare il POST, si salva. A salvataggio confermato si ricarica
    senza domanda, e la pagina propone la bozza nuova, bloccata.
  - **H4p** (da `40573f0`), dopo «Continua senza bozza»: una sola modifica, poi la ricarica chiesta dalla
    pagina fa comparire il dialogo; restando, il campo ha ancora la modifica. Da `8ccdc97` il flag guarda il
    contenuto (`isMeaningful`) e non il primo stato visto, che per l'import sarebbe già la prima revisione.
  - **H4s**, POST arrivato al server ma risposta in ritardo: la pagina avvisa (dialogo asserito); uscendo lo
    stesso, la pagina riaperta propone la bozza
    nuova, bloccata. Ripresa, il campo ha il testo nuovo, che è anche la bozza sul server. Era già così su `3182f86`
    (H4s verde lì): nessun doppio effetto.
- **Navigazione interna** (sonda, non nella suite): testo scritto e link «Oggi» cliccato subito, prima degli
  800 ms. Sul server nessuna bozza, e nessun avviso: **perdita silenziosa ancora possibile**. Correggerla
  vorrebbe dire salvare allo smontaggio del form, cosa non fatta in questo giro. È un limite aperto.
- **Area bloccata**: in H4k e H4n, con la bozza in attesa, nell'area del form ci sono zero `input`, `select`,
  `textarea`, `button`, `contenteditable` o elementi con ruolo interattivo attivi; la controprova a form
  sbloccato trova il campo delle note. Un grep su `NewPlanForm.tsx` e `RecipeImportWizard.tsx` non trova
  gestori di trascinamento, `contentEditable` o `onClick` su elementi che non siano pulsanti dentro le due aree.

**POST in volo, ricarica, chiave idempotente**:
- Con la scelta in sospeso non parte nessun autosalvataggio: H4n, 0 POST dopo 2 s (debounce 800 ms).
- Ricaricando prima di scegliere la bozza resta quella, ancora proposta, e la pagina resta bloccata (H4n).
- Un autosalvataggio ritardato non sovrascrive quello più recente: H4h, e R1 nei controlli.
- Piano creato con il primo autosalvataggio ancora in volo: nessuna bozza residua (H4m).
- Chiave:
  - la bozza ripresa crea il suo piano; un piano da zero dopo ha la chiave propria e crea un altro piano,
    senza toccare il primo (H4l);
  - **H4q, nuovo**: la richiesta di «Crea piano» di una bozza ripresa arriva due volte al server con la
    stessa chiave → un solo piano nel DB, stesso id, nessuna bozza residua.

**Prove che falliscono sul difetto** (sulla build `1b4921c`, prima di ricostruire, un test per corsa perché
il gruppo è seriale): H4k, H4l, H4n, H4o rossi su `toBeDisabled` (campo o «Crea piano» ancora modificabili);
H4p rosso su `data-draft-state = unavailable` (la lettura fallita non era distinta). H4q è stato scritto dopo
la correzione e non è stato provato sulla build vecchia: prova la chiave, che non è cambiata. H4r rosso sulla
build `3182f86` (nessun avviso); H4s verde anche lì. L'asserzione «zero controlli attivi» è stata aggiunta dopo
e non è stata lanciata su `1b4921c`, dove i `toBeDisabled` degli stessi test fallivano già.

**Test e2e cambiati** (righe con `expect` nel diff di `e2e/tests`, commenti esclusi, per commit: `d320d02` 25
tolte e 47 aggiunte; `25e135a` 0 e 7; `bb4bca0` 0 e 24; `40573f0` 0 e 4. Il report precedente dava «25 e 47» per tutto il
secondo giro: quel conto era il solo `d320d02`):
- H4n e H4o riscritti; H4p, H4q, H4r e H4s nuovi; in H4k e H4n l'asserzione sull'area bloccata.
- H4k (import ricette): tolta l'attesa del messaggio «La bozza precedente sul server non si è potuta
  scartare». Quel percorso (scrivere una revisione nuova sopra una bozza in attesa) non è più raggiungibile
  dall'interfaccia; ora il test prova che lo scarto fallito lascia la bozza e il campo bloccato.
- H4l: tolto lo scenario «piano da zero con una bozza in attesa», che ora non si può fare (il pulsante è
  disabilitato, ed è asserito); restano bozza ripresa → suo piano e piano da zero → piano nuovo.
- Le altre righe tolte asserivano il comportamento vecchio (testo scritto con la scelta in sospeso, «Sostituire
  quello che hai scritto…»). Nessun timeout o retry esistente cambiato.
- `uniqueDate` sceglie una data del 2027 senza piani nel DB locale: vedi «H4p e le date dei piani» sotto.

**H4p, H4l e le date dei piani**: nella prima suite su `3182f86` H4p è fallito una volta al `waitForURL` dopo
«Crea piano» (14 test dopo non eseguiti). Nelle suite su `588ff14`, sulla cattura pulita di `3182f86` e in due
giri del gruppo H4g–H4q è passato.
- **Causa non spiegata.** Le schermate di quella corsa sono state sovrascritte dalla successiva.
- Ipotesi, non provata: la data doppia. `production_plans` è unico su (organizzazione, data) e i test
  sceglievano una data del 2027 a caso. Il rosso passato di H4l mostrava però un altro sintomo, la data del
  piano tornata a oggi, quindi l'ipotesi non lo copre.
- Cosa è cambiato:
  - la data è scelta tra quelle senza piani (`uniqueDate`);
  - `fillPlan` controlla che la data scritta resti;
  - H4l controlla che la bozza ripresa abbia la sua data.
- H4p e H4l ripetuti 15 volte ciascuno (`--repeat-each=15`) sulla build `3182f86`: tutti verdi (`rep-H4p.log`,
  `rep-H4l.log`). Questo non spiega i due rossi.

- **Limite**: le bozze del dispositivo (`useDeviceDraft`: vendita, carrello, chiusura banco) hanno un
  meccanismo diverso e non sono state toccate.

### 2 · Errore del database nella chiusura del banco (`a465ecc`)

- **Riproduzione** (C7d, permesso revocato sulla funzione nel DB locale).
  - Prima a schermo: «permission denied for function close_counter_batch Il banco non è cambiato.»
  - Dopo: «Chiusura non registrata per un problema tecnico del gestionale. I conteggi restano qui: riprova
    tra qualche minuto e, se si ripete, avvisa chi gestisce BakeryOs. Il banco non è cambiato.»; la
    riprova registra 39 scartati. Rete interrotta: «Nessuna risposta dal server: la chiusura potrebbe non
    essere stata registrata…», senza «Il banco non è cambiato».
- **Causa**: un errore non tradotto passava dal ramo di default di `mapSupabaseError` con il testo di
  Postgres.
  - Gli errori per riga erano già tradotti (092); restava quello dell'intera chiamata.
  - Il suffisso «Il banco non è cambiato.» seguiva anche l'errore di rete, quando non è certo (introdotto in
    `ca1e995`).
- **Correzione**: `systemErrorKind` lascia come sono i messaggi già pensati per l'utente: P0, 23505,
  23503, 23514, Zod e AppError. Gli errori di sistema sono di due tipi:
  - **con codice** (rifiutato): «Chiusura non registrata per un problema tecnico… riprova tra qualche
    minuto e, se si ripete, avvisa chi gestisce BakeryOs», più «Il banco non è cambiato»;
  - **senza codice** (esito non noto): «la chiusura potrebbe non essere stata registrata… controlla il
    Banco prima di riprovare», senza dire che il banco non è cambiato.
  - In entrambi i casi il log del server riceve `[closeCounter] errore di sistema { code, message ≤300 }`.
- **Prova**:
  - 4 test unitari in `lib/__tests__/errors.test.ts`;
  - C7d;
  - log dell'app durante i controlli: una riga `[closeCounter] errore di sistema { code: '42501', message:
    'permission denied for function close_counter_batch' }`;
  - nel log, 0 righe con indirizzi email, `Bearer`, `eyJ` o `token`.
- **Limite**: la correzione copre solo la chiusura del banco. Le altre azioni usano ancora
  `getErrorMessage` e possono mostrare un testo di Postgres su un errore di sistema; per estenderla serve un
  intervento più ampio, non fatto qui. Nessuna migration.

### 3 · Dimensione del testo del browser (`7463dc2`, `fe68c0f`, `1b4921c`, `588ff14`, `3182f86`, `85eaa4c`) — chiuso su telefono

**Primo giro** (`7463dc2`…`1b4921c`): il testo segue la preferenza del browser.

- **Riproduzione** (`zoom.cjs`, profili Chromium reali con `default_font_size` 20/24/32 e zoom 200 % a
  parte, a 1440 e a 375). Prima:
  - la radice seguiva la preferenza, il corpo restava a 17 px;
  - testo non scalato: dashboard 69–78 nodi, analytics fino a 419;
  - a 32 px: analytics con 30 controlli tagliati.
- **Causa**: token `fontSize` e corpo in px.
- **Difetti fatti emergere dal primo passo** (`7463dc2`, misurati su `e61191e`): con il testo che finalmente
  cresce, alcuni layout non reggevano.
  - a 24 px su 375: le etichette della barra in basso si sovrapponevano in ogni pagina;
  - a 32 px: le schede della home uscivano a destra (traccia `auto` della griglia);
  - nel ricevimento: il segnale di discrepanza fuori schermo, «Conferma e aggiorna magazzino» tagliata di
    4 px, le etichette «Ricevuto (pz)» e «Scadenza» tagliate di 30–42 px a 1440.
  Le correzioni di `fe68c0f` e `1b4921c` sono qui sotto.
- **Correzione**:
  - token e corpo in rem, identici a 16 px: 17 px restano 17 px;
  - in px restano solo avatar e wordmark (decorativi, dentro un cerchio o un logo) e i breakpoint;
  - regola in `DESIGN_SYSTEM.md`;
  - etichette della barra in basso ferme a 14 px (eccezione tolta nel secondo giro, sotto);
  - home `grid-cols-1`;
  - righe del ricevimento a colonne dalla larghezza della riga (`auto-fit`, minimo 7rem; a 16 px le stesse
    colonne di prima);
  - conferma del ricevimento `grow basis-40`.
- **Identico a 16 px**: ogni token rem è il vecchio valore px diviso 16, dimensione e interlinea (verificato
  token per token sul diff di `tailwind.config.ts` e `globals.css`). Il profilo di controllo dà corpo
  17 px e zero problemi a 1440 e a 375. La schermata `ricevimento--375` è uguale a quella di `dfe9d32` salvo
  orari e «← Ricevimenti», più alto (44 px su touch, residuo 4).
  - Confronto pixel per pixel delle 360 schermate tra le matrici pulite di `dfe9d32` e `1b4921c`, entrambe
    catturate subito dopo la suite. Separa solo in parte i dati dal layout (orari e quantità cambiano).
    - **126 schermate identiche.**
    - Altezza cambiata solo dove ci sono i link a 44 px su touch: ingredienti 1024t, ordini 768/1024t,
      ricevimento e ingrediente a 375. Più +1–2 px sul ricevimento col mouse.
    - Il resto differisce per lo 0,03–10 % dei pixel. Visto a occhio `ingredienti--1440` (6 %): tabella e
      «Modifica» identici; cambia solo la barra laterale disegnata fino in fondo alla schermata.
    - Le corse con i controlli in mezzo non sono confrontabili: 52 schermate identiche su 360.
- **Prova del primo giro** (`zoom.cjs` su `1b4921c`, 7 pagine per profilo; la colonna «dopo» qui è `1b4921c`, i
  valori di `3182f86` sono nella tabella del secondo giro):

| Profilo | Corpo prima → dopo | Testo che non segue (per pagina) prima → dopo | Tagli | Fuori schermo | Campi bassi |
|---|---|---|---|---|---|
| controllo 1440 e 375 | 17 → 17 px | 0 → 0 | 0 → 0 | 0 → 0 | 0 |
| caratteri 20 px, 1440 | 17 → 21,25 px | 28–419 → 1 (il marchio) | 0 → 0 | 0 → 0 | 0 |
| caratteri 24 px, 1440 | 17 → 25,5 px | 28–419 → 1 | 1 → 0 | 0 → 0 | 0 |
| caratteri 32 px, 1440 | 17 → 34 px | 28–422 → 1 | 35 → 34 | 0 → 0 | 0 |
| caratteri 24 px, 375 | 17 → 25,5 px | 12–403 → 5 (la barra) | 0 → 0 | 0 → 0 | 0 |
| caratteri 32 px, 375 | 17 → 34 px | 11–406 → 5 | 0 → 9 | 3 → 6 | 0 |

- **Zoom della pagina** (200 %), verificato a parte con un profilo vero: finestra interna 720, DPR 2; zero
  tagli, fuori schermo, troncature e campi bassi su 7 pagine, prima e dopo.
**Secondo giro** (`588ff14`, `3182f86`): controlli tagliati o fuori schermo a 32 px su telefono ed etichette della
barra ferme a 14 px.

- **Prova nuova, separata dallo zoom**: `e2e/design/bigtext.cjs`. Profili Chromium reali con il testo a 16
  (controllo), 24 e 32 px su 375×812; lo zoom 200 % resta in `zoom.cjs`, profilo a parte. Ogni misura è
  un'asserzione e l'uscita è 1 se una fallisce.
  - Pagine: Ordini, Analytics, il primo ricevimento.
  - Misure:
    - nessun elemento fuori dal bordo destro o tagliato da quello in alto;
    - nessun controllo col testo tagliato;
    - ogni controllo visibile in pagina, intestazione e barra in basso supera il click di prova di
      Playwright: fallisce se è coperto, fuori schermo o irraggiungibile;
    - etichette della barra ≥ 0,74 × radice, intere;
    - in fondo alla pagina nulla sotto la barra;
    - a 16 px barra su una riga da 56 px e `--tabbar-h` = 56 px (da `bb4bca0`: da 360 px in su, con le
      etichette a 14 px).
  - Stati, senza scrivere nel DB:
    - ordini con una bozza selezionata (barra delle azioni);
    - foglio «Ricevuto» aperto e chiuso con «Annulla»;
    - ricevimento: dialogo «Annullare il ricevimento?» aperto e chiuso senza confermare;
    - un errore vero: quantità «-5» rifiutata dal server, «La quantità non può essere negativa», con «Vai alla
      riga»;
    - poi le sezioni chiuse (`<details>`) aperte cliccando il sommario, e misura ripetuta.
- **Prima** (`1b4921c`, prova lanciata sulla build vecchia prima di ricostruire): **18 asserzioni fallite**,
  `~/.bakeryos-e2e/r3-rosso-1b4921c.log`. Il messaggio di `588ff14` dice 28: era una corsa precedente con
  misure sbagliate (scorrimento non istantaneo, contenuto dei `<details>` chiusi contato come visibile),
  corrette prima della corsa valida.
  - etichette della barra a 14 px con radice 24 o 32 px: 8;
  - ordini a 32 px: «Cerca per fornitore» e il campo fuori di 41 px, il badge «Email/manuale» di 50 px; 4
    schede col testo tagliato (fino a 63 px); con una bozza selezionata anche «Deseleziona» fuori;
  - foglio «Ricevuto»: «Conferma ricezione» tagliata di 16 px;
  - analytics: «Non collegato» fuori; il link «Croissant classico» nei prodotti più venduti coperto dalla
    colonna della quantità, quindi non cliccabile;
  - ricevimento: «Avvia fotocamera» e «Crea prodotto» fuori; nel dialogo «Chiudi finestra» fuori di 22 px e
    «Annulla ricevimento» tagliata di 16 px.
- **Su `588ff14`**, con la prova estesa alle sezioni aperte: 3 asserzioni fallite
  (`r3-dettagli-rosso-588ff14.log`):
  - righe di analytics tagliate di 10–14 px;
  - righe dello storico ordini alte 793 px, nome schiacciato a poche lettere per riga, coperte dalla barra
    delle azioni;
  - **anche a 16 px**, con lo storico aperto e una bozza selezionata, la barra delle azioni copriva le ultime
    righe. È un difetto di prima, non del testo grande.
- **Causa**:
  - pulsanti e badge `whitespace-nowrap`;
  - righe titolo + stato senza a capo;
  - `min-w-[12rem]` più largo dello schermo;
  - tracce di griglia `auto` che si allargano sulla parola più lunga;
  - barra in basso a colonne fisse con le etichette bloccate a 14 px per non sovrapporsi;
  - barra in alto alta 52 px con pulsanti in rem;
  - 56 px scritti a mano in ogni barra appiccicata.
- **Correzione**: variante `bigtext:` = `@media (max-width: 19.5em)`. In una media query `em` è il testo
  del browser: scatta a 375 px dal testo di 20 px in su, a 16 px mai su schermi da 320 px in su. Così
  l'aspetto normale non cambia.
  - Button: sotto `bigtext:` va a capo, cresce in altezza (minimo 44 px), non supera il contenitore; l'icona
    va su una riga sua se serve.
  - Badge e badge del canale: vanno a capo.
  - Schede degli ordini, storico, barra delle azioni, titolo dei dialoghi, prodotti più venduti: vanno a capo
    o in colonna.
  - Ricerca degli ordini ed errore del ricevimento: `min-w-[min(12rem,100%)]`.
  - Righe di analytics: `grid-cols-[minmax(0,1fr)]`.
  - **Barra in basso**:
    - tolto il tetto: etichette in rem, 14 px a 16 px come prima, poi crescono (su `3182f86` erano `text-sm`,
      15 px a 16 px: corretto in `85eaa4c`, sotto);
    - a 16 px colonne uguali, una riga da 56 px, come prima (da 360 px in su: vedi il terzo passo);
    - col testo grande, voci intere con l'icona accanto, su più righe da 44 px: a 24 px due righe (88 px), a
      32 px tre (132 px);
    - l'altezza vera è in `--tabbar-h` (56 px di partenza in `globals.css`, aggiornata da `MobileChrome` con
      un `ResizeObserver`), usata dalle barre appiccicate, dalla barra delle azioni e dal fondo delle pagine.
  - **Barra delle azioni**: un segnaposto alto quanto la barra, sotto lg, tiene raggiungibili le ultime righe.
    È a ogni dimensione del testo, perché il difetto c'era anche a 16 px.
  - **Barra in alto**: sotto `bigtext:` cresce con i pulsanti invece di tagliarne i contatori. Il titolo
    duplicato della barra, che a 32 px già non si vedeva, resta solo per i lettori di schermo: il nome della
    pagina è il titolo nel contenuto.
- **Dopo** (`3182f86`): `bigtext.cjs` **0 asserzioni fallite, 0 stati non provati**, sia nella catena completa
  sia sulla build ricostruita. `zoom.cjs` (7 pagine per profilo):

| Profilo | Tagli `1b4921c` → `3182f86` | Fuori schermo | Testo che non segue la preferenza | Troncature con ellissi |
|---|---|---|---|---|
| controllo 1440 e 375 | 0 → 0 | 0 → 0 | 0 → 0 | 0 → 0 |
| zoom 200 % (profilo a parte) | 0 → 0 | 0 → 0 | 0 → 0 | 0 → 0 |
| caratteri 24 px, 375 | 0 → 0 | 0 → 0 | 5 per pagina (la barra) → 0 | ricevimento 2 → 2 |
| caratteri 32 px, 375 | 9 → 0 | 6 → 0 | 5 per pagina → 0 | ricevimento 2 → 2 |
| caratteri 32 px, 1440 | 34 → 34 | 0 → 0 | 1 (il marchio) → 1 | 2 per pagina → 2 |

- **A 16 px**:
  - controllo di `bigtext.cjs` e di `zoom.cjs` a zero;
  - matrice completa pulita su 360 coppie: contrasto, testo < 14 px, bersagli e overflow tutti a 0, come a
    `1b4921c`;
  - le 16 schermate di `after/` hanno le stesse dimensioni di quelle di `1b4921c`, salvo `produzione--375`
    (+191 px: due piani in più creati da H4p e H4q prima della cattura) e `documento--1440` (+89 px: una riga
    in più nel documento del seed). Viste a occhio: stesso layout.
**Terzo passo** (`85eaa4c`, dopo la revisione dell'advisor): la barra in basso tra 16 e 20 px.
- **Riproduzione**: `bigtext.cjs` con otto profili della sola barra, su `/orders`: testo a 16, 17, 18, 19 e 20 px
  e schermi da 320 a 412 px, cioè sopra la soglia di `bigtext:`. Sulla build `3182f86`: **8 asserzioni
  fallite**, «Produzione» e «Magazzino» tagliate in tutti gli otto, anche a 16 px su 320 e 360
  (`r3-barra-rosso-3182f86.log`). Su `3182f86` le etichette a 16 px erano inoltre a 15 px (`text-sm`)
  invece di 14: l'aspetto di base era cambiato.
- **Causa**: cinque colonne uguali con etichette che crescono, e la soglia di `bigtext:` (19.5em) troppo bassa
  per la barra.
- **Correzione**: variante `tabwrap:` = `@media (max-width: 22.25em)`, solo per la barra: 356 px a 16 px, 375 px
  da 17 px in su. Sotto la soglia le voci sono larghe quanto la loro etichetta, con l'icona accanto, e vanno a
  capo. Le etichette tornano `text-xs` (14 px a 16 px), senza tetto.
- **Dopo** (build `85eaa4c` e catena su `bb4bca0`): `bigtext.cjs` **0 asserzioni fallite**, profili della barra
  compresi. Da 360 px in su, a 16 px, la barra è una riga da 56 px con etichette a 14 px (asserito).
- **Aspetto che cambia, dichiarato**: a 16 px su 320 px la barra va su due righe, guardato a occhio, etichette
  intere. Anche a 17–19 px su 360–390 px va su due righe.
- **Emulazione touch**: da questo passo `bigtext.cjs` apre i profili con `hasTouch`, asserisce
  `pointer: coarse` e usa il tap di prova invece del click. Sulla build `3182f86`: 0 asserzioni fallite
  (`r3-touch-3182f86.log`).
- **Non provato**: la barra del fornitore. Le pagine intere a 17–20 px non sono provate, solo la barra su
  `/orders`.

- **Limiti aperti**:
  - **a 1440 col testo a 32 px**: etichette del grafico di analytics (30) e quattro voci del ricevimento
    tagliate. La più grave è «Conferma e aggiorna magazzino», tagliata di 6 px; le altre sono «Oppure
    inserisci il codice manualmente» e le etichette «Ricevuto (pz)» e «Scadenza». Fuori dal perimetro
    (telefono): **non verificato** se restano usabili;
  - troncature con ellissi volute (nome della riga del ricevimento, briciole a 1440);
  - a 24 px il contatore «4» copre l'icona di Magazzino nella barra (l'etichetta resta intera; visto di nuovo
    sulla build `85eaa4c`);
  - con il testo a 32 px barra in alto (≈ 96 px) e barra in basso (132 px) occupano circa il 28 % di 812 px;
    con una bozza selezionata la barra delle azioni ne prende altri ≈ 300;
  - ridimensionamento del testo di iOS/Android non provato: `bigtext:` dipende dalla dimensione del testo del
    browser, provata solo con la preferenza di Chromium;
  - la prova del bordo in alto è stata aggiunta dopo la corsa rossa su `1b4921c` (i contatori tagliati erano
    visti nella schermata), quella delle sezioni aperte dopo `588ff14`: nessuna delle due è stata provata
    sulla build `1b4921c`.

### 4 · Link «Modifica» e bersagli piccoli (`c4227c1`)

- **Perché il controllo li escludeva**: la matrice esentava ogni `<a>` con `display: inline` come «link
  dentro una frase» (eccezione di WCAG 2.5.8). Un link solo nella sua cella è inline ma non è in una frase.
- **Verifica nuova**: l'esenzione vale solo se il blocco che contiene il link ha altro testo. Una sonda
  inserita in ogni pagina touch prova che il controllo vede il caso reale: un link isolato deve risultare
  piccolo, un link in frase esente.
- **Prima** (`dfe9d32`, regola nuova): sonda presa 200/200 ed esente 200/200; **114 bersagli piccoli in 19
  coppie**:
  - «Modifica» 85 (17 per pagina);
  - «Scheda →» 12, «A»/nome fornitore in Ordini 6, «Apri →» 6, «← Ricevimenti» 5.
- **Correzione**: `inline-flex items-center coarse:min-h-[44px]` su quei link. 44 px su dispositivi touch,
  come il resto del chrome (UX-11); col mouse l'aspetto non cambia.
- **Prova**: matrice completa, 360 coppie. Bersagli piccoli **114 → 0**; sonda presa 200/200 ed esente
  200/200, quindi `coarse:` si applica nelle viste touch della matrice. Contrasto, testo < 14 px e overflow
  restano 0 → 0. In C7c, link in linea isolati 17 → 0 su `/ingredients` e 1 → 0 sul ricevimento.
- **Restringimento dichiarato**: la richiesta diceva 44 px. Lo sono su touch; col mouse i link
  restano dell'altezza del testo, come il resto del chrome (UX-11).
  - Col mouse `inline-flex` sposta di 2 px quello che segue «← Ricevimenti» (C8 a 1440: «Aggiungi» da
    @1476 a @1478).
  - Oltre ai 17 «Modifica» sono stati corretti gli altri link isolati che la regola nuova ha trovato:
    «Scheda →», «Apri →», «← Ricevimenti» e il nome del fornitore in Ordini. Il perimetro è più largo della
    richiesta e lo dichiaro.

### 5 · T8 riproducibile e correzione di `ChannelProposals` (`e61191e`)

Il commit si chiama `test(telegram)` ma contiene **due cose**: la stabilizzazione del test T8 e una
**correzione del prodotto** in `components/today/ChannelProposals.tsx`. Senza la seconda, chi confermava dal
sito un conteggio proposto dal canale vedeva l'esito per circa 50 ms, poi la carta spariva. Il nome del
commit non è stato cambiato (nessuna riscrittura della storia).

- **Riproduzione**: due giri di T8 sullo stesso DB, prima.
  - 1º giro passato, perché R2 aveva lasciato Farina 00 a 3x kg.
  - 2º giro rosso alla riga 340: `farina30 toHaveCount(0)`, ricevuto 1.
  - R2: l'esito «conteggio salvato» restava visibile 51–57 ms.
- **Cause**:
  - (a) T8 dipendeva dalla scorta di Farina 00 lasciata da altri test e dalle proposte ancora aperte;
  - (b) difetto di prodotto: dopo la conferma dal sito `router.refresh()` rileggeva le proposte aperte e la
    carta, con dentro l'esito, si smontava.
- **Correzione**:
  - `telegramCountFixture` riporta Farina 00 alla scorta del seed (0 kg, senza lotti) con un movimento
    tracciato, e fa scadere le proposte aperte rimaste da giri precedenti;
  - **prodotto**: `ChannelProposals` tiene la carta confermata con il suo esito, invece di smontarla al
    `router.refresh()`; `data-open` dice quante sono aperte all'ultima lettura;
  - T8 asserisce `data-open = 0` e poi di nuovo l'esito;
  - nessuna asserzione tolta, nessun retry, nessun timeout cambiato.
- **Prova** (su `1b4921c`):
  - T8 due volte di fila sullo stesso DB, senza reseed: **passato e passato** (prima: passato, poi rosso);
  - R2, 6 conferme: esito comparso dopo 104–132 ms e **mai sparito**; asserzione di T8 soddisfatta 6/6
    (prima 4/6, visibile 48–59 ms);
  - nella suite completa T8 è passato.
- **Limite**: la fixture non gestisce proposte in stato `applying` (non ne restano nei giri osservati).
  Telegram live è un incarico separato.

### Test e2e: cosa è cambiato

- **Primo giro**, rispetto a `9318c89` e `dfe9d32` (`e2e/tests`, `e2e/helpers`, contate sul diff):
  - 0 `expect` rimossi, 19 aggiunti;
  - nessun timeout o retry esistente modificato;
  - aggiunta l'attesa di `data-draft-state` in `freshPlan`;
  - fixture di T8.
- **Secondo giro**, righe con `expect` nel diff, commenti esclusi: `d320d02` 25 tolte e 47 aggiunte;
  `25e135a` 0 tolte e 7 aggiunte. Tutte in H4k, H4l, H4n, H4o, H4p, H4q.
  - Le tolte asserivano il comportamento vecchio della bozza, che non è più raggiungibile (dettaglio nel
    residuo 1).
  - `uniqueDate` non sceglie più date già usate.
  - Nessun timeout o retry esistente cambiato. I timeout nel diff sono di asserzioni nuove e usano i 15 s e
    30 s già usati dal file.
- **Terzo passo** (`bb4bca0`): 0 righe con `expect` tolte e 24 aggiunte; `40573f0` 0 tolte e 4 aggiunte (H4p
  e H4s con il dialogo; in H4r la controprova «nessuna domanda» usa lo stesso modo di ricaricare).
  - H4r e H4s nuovi.
  - Area bloccata senza controlli attivi in H4k e H4n, con controprova.
  - Data che resta in `fillPlan` e in H4l.
  - Nessun timeout o retry esistente cambiato.
- **Strumenti di verifica**, non della suite:
  - `e2e/design/bigtext.cjs`, nuovo; da `bb4bca0` con emulazione touch e profili della barra;
  - `e2e/design/checks.spec.ts`: R1 e C10 registrano se il campo è bloccato.

### Limiti e prove mancanti

- **Bozze del dispositivo** (`useDeviceDraft`: vendita, carrello, chiusura banco): stesso schema `decided`,
  non verificato né corretto qui.
- **Altre azioni con messaggi di Postgres**: vedi il residuo 2.
- **Data del piano duplicata**: «Esiste già un record con questi dati» resta generico.
- **Ridimensionamento del testo del sistema operativo** su telefono (iOS/Android) non provato: solo la
  preferenza di Chromium.
- **H4l e H4p**: un rosso ciascuno, **causa non spiegata**. La data doppia è un'ipotesi e non copre il sintomo
  di H4l. Ripetuti 15 volte ciascuno: tutti verdi.
- **Link interni entro 800 ms**: il testo appena scritto non arriva al server e non c'è avviso (sonda sul
  residuo 1). Perdita silenziosa ancora possibile.
- **Avviso sul testo non salvato** (`beforeunload`): provato solo su Chromium desktop, con la ricarica chiesta
  dalla pagina (`location.reload()`). Non provati: il pulsante di ricarica del browser, la chiusura della
  scheda e i browser dei telefoni, dove `beforeunload` può non comparire (Safari su iOS in particolare). Lì
  resta possibile perdere gli ultimi secondi di testo. Confermando l'uscita il testo si perde, per scelta.
- **C1 di `994-coda-per-cause-r5` dopo la mezzanotte**: rosso due volte il 5 dicembre dopo le 00:00 (cattura pulita
  e corsa su stack nuovo): in home compare un compito «scadenza» che il test vuole solo nella coda per cause. Lo
  stesso build `bb4bca0` era verde alle 23:40. Dipende quindi dall'ora o dalla data, non da questi commit (barra e
  bozza del piano). Anche T3 di `86-telegram` è rosso alle 00:16. Rifatti alle 01:02 su stack nuovo, i due spec
  passano (18/0). I rossi cadono quindi nella finestra 00:00–01:00, quando la data locale (CET) e quella UTC non
  coincidono. Causa **non indagata** (home, scadenze e canale fuori perimetro); da verificare a parte se il
  difetto è nel prodotto o nei test.
- **H4g con il filtro `-g`**: lanciando solo il gruppo H4 senza H4e, H4g fallisce. H4b lascia una bozza del
  piano sul server, e H4g la scarta e ricarica senza aspettare la conferma: è una corsa del test. Nella prova
  non è comparso nessun dialogo. Nella suite completa H4e la pulisce prima. Il test non è stato cambiato
  (fuori perimetro).
- **Fixture T8**: non gestisce proposte in stato `applying`, e parte solo con `homeFixturesAvailable` e
  `E2E_TELEGRAM_ORG_ID` (stack locale).
- **Import ricette**: blocco del form provato da H4k (scarto non confermato, poi revisione nuova salvata); la
  lettura fallita (H4p) e la chiave (H4q) sono provate solo sul piano.
- **`zoom.cjs`** misura 7 pagine della pasticceria. Che restino in px solo marchio, avatar e barra è
  verificato con un grep sul codice (`app`, `components`, `lib`), non sulle pagine.
- **Perimetro allargato, dichiarato**:
  - `ChannelProposals`: correzione del prodotto dentro il commit `test(telegram)` del residuo 5;
  - per il residuo 3 sono cambiati componenti condivisi, perciò tutte le pagine: `Button`, `Badge`, `Modal`,
    barra in alto e in basso, barre appiccicate, barra delle azioni;
  - sotto `bigtext:` le stesse regole valgono anche nelle pagine non provate da `bigtext.cjs`;
  - la barra delle azioni copriva le ultime righe anche a 16 px: corretta a ogni dimensione;
  - per il residuo 4, gli altri quattro link isolati.
- **Testo al 200 % a 1440**: grafico di analytics e quattro voci del ricevimento tagliati (residuo 3).
- **Logo e iniziali dell'avatar in px**; i punti di rottura restano in px.
- **C8 su `/banco`**: le differenze rispetto a `dfe9d32` dipendono dallo stato. C7d ora chiude il banco
  prima di C8, e infatti «Conferma chiusura» e «Registra vendita» mancano.
- **Lettore di schermo reale e `BottomSheet`**: come prima.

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
| `bash scripts/e2e/local.sh all` su `dfe9d32` | **175 / 0 / 2** |
| `bash scripts/e2e/local.sh all` su `e61191e` (cinque residui) | **177 / 0 / 2** (+H4n, H4o) |
| `bash scripts/e2e/local.sh all` su `fe68c0f` | **177 / 0 / 2** |
| `bash scripts/e2e/local.sh all` su `1b4921c` | **177 / 0 / 2** |
| `bash scripts/e2e/local.sh all` su `588ff14` | **178 / 0 / 2** (+H4p) |
| `bash scripts/e2e/local.sh all` su `3182f86`, 1ª corsa | 164 / **1** / 2, 14 non eseguiti: H4p al `waitForURL` dopo «Crea piano» (causa probabile: data del piano doppia, residuo 1) |
| `bash scripts/e2e/local.sh all` su `3182f86`, cattura pulita (con H4q appena scritto, query sbagliata) | 165 / **1** / 2, 13 non eseguiti: H4q, nome della tabella errato nel test (`production_plan`) |
| gruppo H4g–H4q di `95-faseH-s3` su `3182f86` con test corretti, due giri | 14 / 0 e 14 / 0 |
| `bash scripts/e2e/local.sh all` su `25e135a` (codice = `3182f86`) | **179 / 0 / 2** (+H4q) |
| `local.sh test 95-faseH-s3 -g "H4r\|H4s"` sulla build `3182f86` (prova rossa del terzo passo) | H4r **rosso** (nessun `beforeunload`); H4s, da solo, verde |
| `local.sh all 95-faseH-s3` con la correzione (prima del commit) | 11 / **1** / 3: H6 non trova la tessera della vendita rapida, come su `06a6e86` (stato) |
| gruppo `H4[a-z]` con la correzione, due giri sullo stesso stack | H4g **rosso** due volte: corsa del test, vedi «Limiti»; H4g da solo verde 2/2 |
| gruppo `H4[h-s]` con la correzione | 10 / 0 / 5 (saltati: mancano i dati su quello stack) |
| `bash scripts/e2e/local.sh all` su `bb4bca0` (versione finale) | **181 / 0 / 2** (+H4r, H4s) |
| `local.sh all` su `bb4bca0`, cattura pulita (corsa a cavallo della mezzanotte) | 175 / **1** / 2, 5 non eseguiti: C1 di `994-coda-per-cause-r5` (compito «scadenza» in home 1 invece di 0); rifatto su stack nuovo alle 00:1x: di nuovo rosso (`r994-dopo-mezzanotte.log`). Lo stesso build era verde nella prima suite delle 23:40 |
| `bash scripts/e2e/local.sh all` su `40573f0` (versione finale, ore 00:16) | 168 / **2** / 2, 11 non eseguiti: T3 di `86-telegram` (attende «Ordine a Bianchi Latticini di oggi») e C1 di `994-coda-per-cause-r5`, entrambi dipendenti dalla data. H4p, H4r, H4s verdi |
| `local.sh all 86-telegram 994-coda-per-cause-r5` su `40573f0` dopo l'una | **18 / 0** (ore 01:02, stack nuovo): i due rossi compaiono solo tra le 00:00 e le 01:00, quando la data locale (CET) e quella UTC non coincidono |

Ogni riga è **una** corsa. H4h e T8 non sono «risolti» dalle corse verdi: sono spiegati nella verifica finale
(H4h: rosso deterministico quando una bozza del piano resta sul server; T8: esito visibile meno di 70 ms),
con la stessa riproduzione sul baseline.
| `npx tsc --noEmit -p .` (su `ca1e995`, `0b625ef`, `dfe9d32`, `e61191e`, `fe68c0f`, `1b4921c`, `588ff14`, `3182f86`, `bb4bca0`, `40573f0`) | pulito |
| `npx vitest run` (su `588ff14`, `3182f86`, `bb4bca0`, `40573f0`) | 116 file, 1253 test passati |
| `npm run lint` (su `588ff14`, `3182f86`, `bb4bca0`, `40573f0`) | 0 errori, 40 avvisi (gli stessi di `dfe9d32`) |
| `bash scripts/db/local.sh all` (su `e61191e`, `fe68c0f`, `1b4921c`, `588ff14`, `3182f86`, `bb4bca0`) | exit 0: 46 suite SQL verdi, riconciliazione notturna eseguita |
| `bash scripts/e2e/local.sh whatsapp` (su `e61191e`, `fe68c0f`, `1b4921c`, `588ff14`, `3182f86`, `bb4bca0`) | exit 0: 18 file, 411 test |
| Controlli su `3182f86` e su `bb4bca0`: R1, C10, C7d, R2, C6, C2, C7c, C8, C9 | 9 passati; log dell'app: una riga `[closeCounter] errore di sistema` (42501, l'errore provocato da C7d), 0 email o token |
| `zoom.cjs` su `bb4bca0` | uguale a `3182f86`: a 375 con 24 e 32 px 0 tagli e 0 fuori schermo; a 1440 con 32 px 34 tagli (limite dichiarato) |
| `bigtext.cjs` su `3182f86` e su `bb4bca0` | 0 asserzioni fallite, 0 stati non provati (su `bb4bca0` con touch e profili della barra) |
| T8 due volte sullo stesso DB su `3182f86` e su `bb4bca0` | passato e passato |
| Matrice completa su `3182f86` e su `bb4bca0` (dopo i controlli e in cattura pulita) | 360 coppie: contrasto, testo < 14 px, bersagli, overflow, fuori schermo e tagli a 0 su `bb4bca0` |
| Build | `next build` della copia pulita in `local.sh app`/`all` (senza `.env*`), riuscita a `0b625ef`, `dfe9d32`, `e61191e`, `fe68c0f`, `1b4921c`, `588ff14`, `3182f86`, `25e135a`, `bb4bca0` |

`npm run build` **non** è stato eseguito nel repository: Next caricherebbe `.env.local`, che punta al cloud
e non va usato. La build verificata è quella della copia pulita.
