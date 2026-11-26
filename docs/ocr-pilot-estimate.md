# Pilota OCR da foto del DDT: stima (solo documento)

**Data:** 2026-11-26 · **Stato:** stima per una decisione dell'utente. Niente è implementato.
**Origine:** remediation UX V2 (PB-02 di `BENCHMARK_UX_PILLAR.md`: «un pilota OCR viene dopo il salvataggio durevole del documento»).

## 1. Punto di partenza (V2)

Con V2 la foto del DDT si salva come `commercial_documents` collegato al ricevimento, e le righe si compilano a
mano, dall'ordine o con lo scanner. Il pilota aggiungerebbe una lettura che **propone** le righe dalla foto.
Le righe proposte finirebbero nella stessa revisione delle eccezioni (`modules/goods-receipts/review.ts`) e il
carico resterebbe dietro «Conferma e aggiorna magazzino». Il pilota non tocca né il ledger né la RPC.

## 2. Approccio proposto

Leggere e interpretare restano due passi separati, e il secondo esiste già:

1. **Lettura.** Dalla foto archiviata si estrae un testo (approccio A) oppure delle righe strutturate
   (approccio B).
2. **Interpretazione.** Il testo passa per `parseDdtText` (`ddt-parser.ts`, lo stesso del PDF) o per uno
   schema JSON validato con Zod. Il matching sul catalogo (`prepareDdtLines`) e il merge con l'ordine
   (`ddt-merge.ts`) restano quelli di oggi.

| | A · OCR di testo + parser esistente | B · Modello visivo con output strutturato |
|---|---|---|
| Fornitore d'esempio | Google Document AI, Enterprise Document OCR | Claude Messages API: immagine e `output_config.format` con schema JSON |
| Uscita | testo grezzo → `parseDdtText` | righe `{descrizione, quantità, unità, lotto, scadenza}` già strutturate |
| Pro | costo minimo; riusa parser e test esistenti | regge impaginazioni diverse, lotti e scadenze stampati in colonna, foto storte |
| Contro | il parser è a regole: righe su due linee e tabelle fuori standard si perdono | costo più alto; serve la difesa da prompt injection (§5) |

**Proposta:** pilota B con fallback A. Si misurano tutti e due sugli stessi DDT sintetici (§4) e si sceglie sui
numeri.

Esecuzione: **asincrona** dopo l'acquisizione. La ricevuta dice «Documento acquisito · lettura in corso» e le
righe proposte arrivano come righe `pending` o `matched`, con l'origine «dalla foto». Se la lettura fallisce
non si perde niente: la bozza e la foto esistono già.

## 3. Costo per documento (fonti pubbliche, accesso 26/11/2026)

Ipotesi su un DDT tipico da pasticceria: 1 pagina, 10–25 righe. La foto viene ridimensionata a 1568 px sul
lato lungo. Il prompt con lo schema pesa ~800 token e l'uscita JSON ~1.000 token.

**Token immagine (Claude).** Le pagine vision di Claude calcolano ⌈larghezza/28⌉ × ⌈altezza/28⌉ token
visivi, con un tetto di 1.568 token sul livello standard e di 4.784 sul livello ad alta risoluzione. La
formula più vecchia, larghezza × altezza / 750, dà valori simili. Una foto 1568 × 1176 arriva al tetto:
**~1.568 token**. [Vision](https://platform.claude.com/docs/en/build-with-claude/vision) ·
[Vision coordinates](https://platform.claude.com/docs/en/build-with-claude/vision-coordinates)

**Prezzi per milione di token.** Listino Anthropic in cache al 2026-11-03, da riverificare sulla
[pagina prezzi](https://platform.claude.com/docs/en/about-claude/pricing) prima di decidere:

| Modello | Input $/MTok | Output $/MTok | ~2.400 in + ~1.000 out = **$ / DDT** |
|---|---|---|---|
| Claude Haiku 5.5 | 0,10 | 0,50 | **≈ 0,0007** |
| Claude Sonnet 5.5 | 2,00 | 10,00 | **≈ 0,015** |
| Claude Opus 5.5 | 4,00 | 20,00 | **≈ 0,030** |

Con l'alta risoluzione (fino a 4.784 token immagine) i costi salgono di circa +$0,0003 (Haiku), +$0,006
(Sonnet) e +$0,013 (Opus). La Batch API costa il 50% in meno, ma va bene solo se la lettura può aspettare
minuti, cosa poco adatta a chi ha il corriere davanti.

**OCR dedicato (approccio A).**

| Servizio | Prezzo | $ / DDT di 1 pagina | Fonte |
|---|---|---|---|
| Google Document AI, Enterprise Document OCR | $1,50 / 1.000 pagine (fino a 5 M/mese) | **0,0015** | [Document AI pricing](https://cloud.google.com/document-ai/pricing) |
| AWS Textract, AnalyzeExpense | **da verificare**: le fonti secondarie dicono $1,50 o $8 / 1.000 pagine e la pagina ufficiale non è stata letta | 0,0015–0,008 | [Textract pricing](https://aws.amazon.com/textract/pricing/) |

**Ordine di grandezza.** Una pasticceria riceve 3–6 DDT al giorno, cioè ~150 al mese. A quel volume si
spendono **<$0,25/mese** con Haiku o con l'OCR, **~$2,30/mese** con Sonnet e **~$4,50/mese** con Opus.
Il costo vero è l'errore di lettura che l'operatore deve correggere, non la lettura in sé.

## 4. Misura dell'accuratezza su DDT sintetici

Set: **quattro DDT sintetici** in [`docs/ocr-pilot/ddt-sintetici.md`](ocr-pilot/ddt-sintetici.md). Ognuno ha
il testo del documento e la **verità attesa** riga per riga. Fornitori e prodotti sono inventati e non
contengono dati reali. Ogni DDT va stampato, fotografato in tre condizioni (luce buona, luce di
laboratorio, foto storta di 15° con un'ombra) e caricato nel pilota.

Metriche per foto, confrontate con la verità attesa:

- **righe trovate**: recall e precisione delle righe; una riga in più è un errore come una riga mancante;
- **campi corretti per riga**: quantità esatta, unità esatta, lotto esatto (stringa normalizzata), scadenza
  esatta, descrizione abbinata al prodotto giusto del catalogo di prova;
- **eccezioni create**: quante righe finiscono in «Da verificare»; l'obiettivo è che ogni campo letto male
  diventi un'eccezione, non una riga pulita sbagliata;
- **costo e latenza** per foto, letti da `usage` o dalla fattura del servizio OCR.

Soglia proposta per andare avanti: **quantità e unità corrette ≥ 95% delle righe in luce buona, nessuna riga
pulita sbagliata**. Lotto e scadenza ≥ 90%. Sotto soglia la foto resta solo un allegato, come in V2.

Script di misura (da scrivere solo dopo il via): legge le foto, chiama il lettore, confronta con la verità e
scrive un CSV `ddt,condizione,campo,atteso,letto,ok`. Gira in locale con chiavi di test, **mai contro prod**.

## 5. Rischi

- **Privacy.** Il DDT contiene ragioni sociali, indirizzi e a volte nomi di autisti o firme. Mandare la foto
  a un servizio esterno significa trattare dati personali: servono la nomina del fornitore come
  responsabile del trattamento e la verifica della conservazione (lato Anthropic, conservazione standard e
  ZDR solo dove concessa; lato Google/AWS, regione UE). Anche i **metadati EXIF** della foto, posizione GPS
  compresa, oggi vengono archiviati così come sono: prima del pilota vanno rimossi (ricodifica lato
  client o server).
- **Prompt injection dal documento.** Il testo stampato sul DDT è dato, non istruzioni. Difese: system
  prompt che lo dichiara; uscita **solo** come JSON validato da schema (`output_config.format` + Zod
  lato server); nessuno strumento a disposizione del modello; i valori letti passano dalla stessa
  validazione dell'input manuale (`addLineSchema`); niente viene mai confermato in automatico, perché il
  carico resta un gesto dell'operatore. Un DDT di prova con un'istruzione nascosta fa parte del set (DDT-04).
- **Errore silenzioso.** Una quantità letta male che sembra plausibile è il rischio operativo principale.
  Per questo le righe dalla foto si confrontano sempre con l'atteso dell'ordine, e quelle senza ordine
  nascono come «da verificare».
- **Dipendenza e costi variabili.** I prezzi cambiano: la scelta del lettore va dietro un'interfaccia
  (`readDdtImage(file) → ParsedDdt`), così si può cambiare servizio.

## 6. Decisione da chiedere all'utente

1. **Avviare il pilota?** Se sì: con quale approccio (B con fallback A come proposto, oppure solo A) e su
   quale servizio.
2. **Base giuridica e fornitore** per l'invio delle foto a un servizio esterno (responsabile del
   trattamento, regione dei dati).
3. **Rimozione degli EXIF** dalle foto già da ora, a prescindere dal pilota. È consigliata e richiede una
   piccola modifica in `lib/storage.ts`.
4. **Soglia di accettazione** (§4) e chi fotografa il set sintetico.
