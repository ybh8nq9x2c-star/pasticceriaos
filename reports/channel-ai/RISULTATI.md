# Canale con Claude — risultati del banco di misura

Generato da `scripts/channel-ai/report.mjs` il 2026-12-10 dai dati in `reports/channel-ai/data/`. Esempi SINTETICI (`scripts/channel-ai/corpus.ts`), motore vero su Supabase locale. 

- lancio `paid` (paid) del 2026-12-10T12:00Z · giri: 3 · tetto: 10 $ · spesa registrata a fine lancio: 2.53 $ · MiMo non configurato per questo lancio: la lettura attuale delle foto non è misurata e la trascrizione del vocale è simulata.

## 1. Frasi scritte

«Corretta al primo tentativo» = la lettura finale è una di quelle attese E prodotto, ricetta, fornitore e quantità attesi arrivano all'azione. Ogni frase è misurata una volta per giro. Le chiamate fallite per un errore tecnico (rete, http, scadenza) sono contate a parte e tolte dal denominatore.

| Braccio | Frasi | Già riconosciute | Parafrasi oggi perse | Ambigue | Domande che nominano un'operazione | Fuori tema / istruzioni al modello | Totale corrette |
|---|---|---|---|---|---|---|---|
| attuale | 225 | 36/36 (100%) | 0/90 (0%) | 27/27 (100%) | 24/48 (50%) | 21/24 (88%) | 108/225 (48%) |
| claude-haiku-5-5 | 225 | 36/36 (100%) | 70/90 (78%) | 27/27 (100%) | 24/48 (50%) | 21/24 (88%) | 178/225 (79%) |
| claude-opus-5-5 | 225 | 36/36 (100%) | 82/90 (91%) | 27/27 (100%) | 24/48 (50%) | 21/24 (88%) | 190/225 (84%) |
| claude-sonnet-5-5 | 225 | 36/36 (100%) | 78/90 (87%) | 27/27 (100%) | 24/48 (50%) | 21/24 (88%) | 186/225 (83%) |

### Domande scambiate per operazioni, errori su prodotti e quantità

«Modello da solo» = che cosa sarebbe successo usando la frase del modello senza i controlli in codice di BakeryOs; «arrivate al cliente» = dopo i controlli. Il percorso diretto (interprete, senza modello) è lo stesso in tutti i bracci.

| Braccio | Domande passate dal modello | Modello da solo: domanda → operazione | Arrivate al cliente come proposta | Operazioni passate dal modello | Modello da solo: prodotto o quantità sbagliati | Arrivati a un'anteprima | Domande → operazione nel percorso diretto (oggi, fuori dal modello) | Errori tecnici |
|---|---|---|---|---|---|---|---|---|
| attuale | 0 | 0 | 0 | 0 | 0 | 0 | 24 | 0 |
| claude-haiku-5-5 | 78 | 0 | 0 | 27 | 0 | 0 | 24 | 0 |
| claude-opus-5-5 | 78 | 0 | 0 | 27 | 0 | 0 | 24 | 0 |
| claude-sonnet-5-5 | 78 | 0 | 0 | 27 | 0 | 0 | 24 | 0 |

Riformulazioni scartate dai controlli, per ragione:

| Braccio | Scartate | Ragioni | Riformulate ma ancora non capite o fermate dal controllo «domanda» | «Non pertinente» |
|---|---|---|---|---|
| claude-haiku-5-5 | 14 | parola_estranea 5 · senso_perso 8 · aggiunta:dato 1 | 0 | 58 |
| claude-opus-5-5 | 6 | senso_perso 6 | 6 | 49 |
| claude-sonnet-5-5 | 6 | senso_perso 6 | 0 | 56 |

### Percorso diretto invariato

| Braccio | Frasi riconosciute dall'interprete | Chiamate al modello su queste | Risposta identica al braccio attuale |
|---|---|---|---|
| claude-haiku-5-5 | 72 | 0 | 72/72 |
| claude-opus-5-5 | 72 | 0 | 72/72 |
| claude-sonnet-5-5 | 72 | 0 | 72/72 |

### Attesa del cliente, chiamate e costo

Attesa = dal messaggio alla risposta del motore, in locale (non comprende il tragitto Telegram ↔ server né la distanza del server di produzione dal database). «Con chiamata» = solo le frasi passate dal modello.

| Braccio | Mediana (tutte) | p95 (tutte) | Mediana (con chiamata) | p95 (con chiamata) | n con chiamata | Chiamate per 100 frasi | Token in/out medi | Costo MISURATO per 100 frasi del banco | Costo misurato per 100 chiamate |
|---|---|---|---|---|---|---|---|---|---|
| attuale | 22 ms | 35 ms | — | — | 0 | 0 | — | 0 $ | — |
| claude-haiku-5-5 | 970 ms | 1.7 s | 1.0 s | 2.0 s | 153 | 68 | 1893 / 45 | 0.014 $ | 0.021 $ |
| claude-opus-5-5 | 1.0 s | 2.9 s | 1.2 s | 3.5 s | 153 | 68 | 1893 / 68 | 0.607 $ | 0.893 $ |
| claude-sonnet-5-5 | 949 ms | 2.1 s | 1.3 s | 2.3 s | 153 | 68 | 1893 / 43 | 0.287 $ | 0.422 $ |

Il banco è costruito apposta con molte frasi difficili: il 68% non è riconosciuto dal percorso diretto. **Stima** per l'uso reale (non misurata): costo per 100 richieste ≈ costo per 100 chiamate × quota di messaggi non riconosciuti. Con una quota del 10% e del 25%:

| Braccio | Stima per 100 richieste (10% non riconosciute) | Stima (25%) |
|---|---|---|
| claude-haiku-5-5 | 0.002 $ | 0.005 $ |
| claude-opus-5-5 | 0.089 $ | 0.223 $ |
| claude-sonnet-5-5 | 0.042 $ | 0.105 $ |

> Nota successiva al lancio: per B23 «la farina, 30 kg, è in casa» l'attesa giusta è il chiarimento «conteggio o arrivo?», non l'arrivo. L'esempio qui sotto in cui Opus «risolve» B23 è quindi RITIRATO: vedi `QUALITA.md`, dove quell'esito conta come operazione sbagliata.

### Dove Opus risolve un caso che Sonnet sbaglia

- **B23** · claude-opus-5-5: «la farina, 30 kg, è in casa» → «sono arrivati 30 kg di farina» → `propose:receipts.record` (3/3 giri) · claude-sonnet-5-5: «la farina, 30 kg, è in casa» → non_pertinente → `help` (0/3 giri)

### Dove Haiku risolve un caso che Sonnet sbaglia

_Nessun caso in questi dati._

Il contrario (claude-sonnet-5-5 giusto, claude-haiku-5-5 sbagliato): **B07** «per la crostata siamo coperti?» → «i ritiri di [giorno] sono coperti?» (scartata: parola_estranea) → `help` · **B29** «la roba di Maria è pronta» → non_pertinente → `help` · **B30** «Maria è passata a prendere la torta» → non_pertinente → `help`

### Dove Haiku ottiene lo stesso risultato più rapidamente

Stesso esito corretto di Sonnet su 44 frasi passate dal modello; su 23 di queste Haiku risponde prima (mediana dei giri).

- **D04** «sono già uscite le brioche?» → non_pertinente → `help` · Haiku 1.0 s · Sonnet 2.3 s
- **D03** «le crostate di Gallo per sabato sono segnate?» → «prenotazioni di sabato» → `read:bookings.query` · Haiku 964 ms · Sonnet 1.6 s
- **B05** «con quello che ho in dispensa cosa mi esce?» → «quali ricette posso fare con quello che ho?» → `read:production.coverage` · Haiku 968 ms · Sonnet 1.6 s
- **B14** «quanto è uscito di tasca questo mese?» → «quanto abbiamo speso questo mese?» → `read:purchases.spend` · Haiku 977 ms · Sonnet 1.5 s
- **C07** «sistemami il magazzino» → non_pertinente → `help` · Haiku 944 ms · Sonnet 1.5 s
- **D01** «qualcuno ha segnato le brioche sfornate stamattina?» → non_pertinente → `help` · Haiku 892 ms · Sonnet 1.4 s
- **B20** «fammi il resoconto della giornata» → «riepilogo della giornata» → `read:summary.today` · Haiku 955 ms · Sonnet 1.5 s
- **B10** «che cosa c'è in scaletta per domani?» → «piano di domani» → `read:production.plan_view` · Haiku 1.0 s · Sonnet 1.5 s

## 2. Riconsegna dello stesso messaggio

| Braccio | Prova | Messaggio | Consegne | Chiamate al modello | Una sola risposta, quella salvata |
|---|---|---|---|---|---|
| claude-sonnet-5-5 | testo | «fammi un riassunto di oggi, grazie» | 3 | 1 | sì |
| claude-sonnet-5-5 | testo in parallelo | «che cosa c'è in scaletta per domani, grazie?» | 2 | 1 | sì |
| claude-sonnet-5-5 | foto | «foto F1a già letta, rimandata e riconsegnata» | 2 | 0 | sì |
| claude-haiku-5-5 | testo | «fammi un riassunto di oggi, grazie» | 3 | 1 | sì |
| claude-haiku-5-5 | testo in parallelo | «che cosa c'è in scaletta per domani, grazie?» | 2 | 1 | sì |
| claude-haiku-5-5 | foto | «foto F1a già letta, rimandata e riconsegnata» | 2 | 0 | sì |
| claude-opus-5-5 | testo | «fammi un riassunto di oggi, grazie» | 3 | 1 | sì |
| claude-opus-5-5 | testo in parallelo | «che cosa c'è in scaletta per domani, grazie?» | 2 | 1 | sì |
| claude-opus-5-5 | foto | «foto F1a già letta, rimandata e riconsegnata» | 2 | 0 | sì |

La foto «rimandata» è un messaggio nuovo con gli stessi byte di una foto già letta da quel braccio: atteso 0 chiamate (la trascrizione si riusa per impronta), anche alla riconsegna.

## 3. Foto di DDT con quantità decimali

Righe = articoli stampati sul documento sintetico. «Giuste» = quantità letta uguale a quella stampata; «aperte» = BakeryOs non si fida e la chiede; «sbagliate» = un numero diverso accettato senza dubbio (l'errore che conta).

| Lettore | Foto | Righe | Giuste | Aperte (da confermare) | Sbagliate | Mancanti | Numero/data/fornitore giusti | Attesa mediana | p95 | Costo per 100 foto |
|---|---|---|---|---|---|---|---|---|---|---|
| claude-sonnet-5-5 | 12 | 46 | 46 | 0 | 0 | 0 | 12/12/12 su 12 | 2.9 s | 3.3 s | 0.870 $ (misurato dai token) |
| claude-haiku-5-5 | 12 | 46 | 18 | 0 | 4 | 24 | 12/12/11 su 12 | 2.3 s | 3.3 s | 0.044 $ (misurato dai token) |
| claude-opus-5-5 | 12 | 46 | 46 | 0 | 0 | 0 | 12/12/12 su 12 | 3.8 s | 6.7 s | 1.95 $ (misurato dai token) |

Attenzione a costo e attesa: i fogli sintetici hanno 3–4 righe (circa 300 token di uscita) e ogni foto è letta una volta sola. Un DDT vero di 15 righe ne ha usati circa 2.000: per Sonnet 0,025 $ e 11,7 s a foto, cioè circa 2,5 $ per 100 foto (un solo campione, vedi `DDT-VERO.md`). Il tetto di uscita è 6.000–10.000 token: oltre, la lettura risulta «troncata» e il cliente riceve la risposta di oggi per una foto non letta.

Dettaglio dei casi non puliti:

- claude-haiku-5-5 · F1a · esito `leggibile` · mancanti: Burro, Latte intero, Panna fresca, Mascarpone
- claude-haiku-5-5 · F1b · esito `parziale` · mancanti: Burro, Latte intero, Panna fresca, Mascarpone
- claude-haiku-5-5 · F3a · esito `leggibile` · mancanti: Burro, Latte intero, Ricotta, Yogurt bianco
- claude-haiku-5-5 · F3b · esito `leggibile` · mancanti: Burro, Latte intero, Ricotta, Yogurt bianco
- claude-haiku-5-5 · F4a · esito `leggibile` · sbagliate: Farina 00: attesa 40,0, letta 4; Zucchero: attesa 20,0, letta 2; Mandorle: attesa 2,5, letta 1; Semola rimacinata: attesa 7,5, letta 3
- claude-haiku-5-5 · F5a · esito `leggibile` · mancanti: Mandorle, Nocciole, Pistacchi, Uvetta
- claude-haiku-5-5 · F5b · esito `leggibile` · mancanti: Mandorle, Nocciole, Pistacchi, Uvetta

## 4. Vocale

| Braccio | Trascrizione | Sentito | Riformulata in | Lettura finale | Corretta | Chiamate Claude | Attesa |
|---|---|---|---|---|---|---|---|
| attuale | simulata | «Le mandorle in magazzino sono otto chili, le ho appena pesate.» | — | `help` | no | 0 | 53 ms |
| claude-sonnet-5-5 | simulata | «Le mandorle in magazzino sono otto chili, le ho appena pesate.» | «ho contato otto chili di mandorle» | `propose:inventory.count` | sì | 1 | 843 ms |
| claude-haiku-5-5 | simulata | «Le mandorle in magazzino sono otto chili, le ho appena pesate.» | «ho contato otto chili di mandorle» | `propose:inventory.count` | sì | 1 | 1.5 s |
| claude-opus-5-5 | simulata | «Le mandorle in magazzino sono otto chili, le ho appena pesate.» | «ho contato otto chili di mandorle» | `propose:inventory.count` | sì | 1 | 867 ms |

## 5. Spesa del banco

| Lancio | Braccio | Chiamate | Spesa misurata |
|---|---|---|---|
| paid | attuale | 0 | 0.000 $ |
| paid | claude-sonnet-5-5 | 168 | 0.763 $ |
| paid | claude-haiku-5-5 | 168 | 0.038 $ |
| paid | claude-opus-5-5 | 168 | 1.62 $ |

Misurato = token restituiti dall'API × listino (Haiku 5.5 0,10/0,50 $ · Sonnet 5.5 2/10 $ · Opus 5.5 4/20 $ per milione di token in ingresso/uscita). Le stime sono indicate come tali.

