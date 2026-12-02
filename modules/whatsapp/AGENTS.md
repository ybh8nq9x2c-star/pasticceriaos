# modules/whatsapp/ — Agent Guide

> Canale WhatsApp del **titolare**: fa dalla chat le operazioni di ogni giorno che già
> esistono nel gestionale. Decisione e mappa completa delle operazioni:
> [ADR 014](../../docs/adr/014-whatsapp-channel.md). Migration: `088_whatsapp_channel.sql`.

## Invarianti (non negoziabili)

1. **Due divieti, anche per il titolare.** Da WhatsApp non si modificano le impostazioni e non
   si aggiungono fornitori, neppure indirettamente. Sono applicati in tre punti: interprete
   (`forbidden`), registro (nessuna voce) e **database** (088: `P0260` fornitori, `P0261`
   impostazioni, letti dal claim del JWT). Non aggiungere mai una voce di registro, un campo di
   schema o un servizio che li aggiri; se serve una tabella di impostazioni nuova, aggiungila
   alla lista dei trigger in una migration nuova.
2. **MiMo trascrive e basta.** `mimo.ts` manda prompt, modalità e media: niente strumenti,
   catalogo, cronologia, dati dell'organizzazione. La sua uscita è un JSON validato
   (`{text, issues, status}`) e viene trattata come testo dettato dal titolare, mai come
   istruzione. Il testo digitato non passa da MiMo.
3. **Il registro è l'unica porta** (`registry.ts`). Un `actionId` fuori registro non si esegue.
   Ogni azione ha schema Zod **chiuso** (`.strict()`), ruoli, effetti dichiarati e chiama un
   **servizio di dominio** esistente: nessuna query diretta sulle tabelle di dominio da qui.
4. **Il riepilogo nasce dai valori che vanno al servizio** (`preview → resolved`), con i
   template di `render.ts`. Nessun testo libero di un modello.
5. **Si conferma solo con il pulsante.** Un «ok» scritto non conferma. Alla conferma si rilegge
   lo stato: se l'impronta è cambiata, la versione vecchia non si applica.
6. **Mai dichiarare un esito non verificato.** Errore tecnico ≠ dato vuoto ≠ zero. Un errore in
   `apply` di natura tecnica risponde «non ho la certezza dell'esito» e non ripete da solo.
7. **Niente contenuti nei log.** Trascrizioni e file stanno su `whatsapp_events`; i log
   ordinari e `whatsapp_ai_calls` portano solo tipi, esiti, token, latenza, costo.
8. **Cifre, decimali, lotti, codici, date non si correggono per somiglianza.** La correzione
   dei refusi (`language.ts`) riguarda solo le parole, solo verso un candidato unico, mai verso
   o da una parola protetta («senza», «tranne», «già», «forse», «annulla», «invece»).

## File

| File | Ruolo |
|---|---|
| `meta.ts` | Cloud API: challenge, firma sui byte, payload in ingresso, messaggi in uscita, download dei media. Puro tranne `createTransport` |
| `mimo.ts` | Prompt (`MIMO_PROMPT`), richiesta, validazione dell'uscita, esiti distinti (leggibile, parziale, vuoto, troncato, tecnico) |
| `session.ts` + `lib/supabase/channel-context.ts` | JWT del canale e client nel contesto asincrono (`runAsOwner`) |
| `link.ts`, `actions.ts`, `components/settings/WhatsappLinkCard.tsx` | Collegamento del numero **dal sito** |
| `language.ts`, `resolve.ts` | Gettoni, refusi, date, quantità, nomi del catalogo |
| `interpret.ts`, `frames.ts` | Dal testo all'intenzione (a regole); `Frame` = proposta ancora correggibile |
| `reading.ts` | Dalla lettura di un foglio (piano, DDT, fattura, ricetta) ai campi, con leggibilità per campo |
| `contract.ts`, `registry.ts`, `handlers/*` | Contratto e registro delle 35 azioni; un file per dominio |
| `engine.ts` | Un messaggio in ingresso: identità, deduplica, lettura, proposta, conferma, ricevuta |
| `repository.ts` | Tabelle del canale (service role): collegamenti, eventi, proposte, misure |
| `render.ts` | Testi e pulsanti (`p:<proposta>:<revisione>:<verbo>`) |
| `app/api/webhooks/whatsapp/route.ts` | Ingresso HTTP |

## Aggiungere un'operazione

1. Esiste già nel sito e ha un servizio di dominio? Se no, non è lavoro di questo modulo.
2. È un'impostazione o tocca i fornitori? Allora non si aggiunge.
3. Voce in `handlers/<dominio>.ts` (schema chiuso, `preview` che rilegge lo stato, `apply` che
   verifica l'esito) e in `LIST` di `registry.ts`; aggiorna l'elenco in `registry.test.ts`.
4. Intenzione in `interpret.ts`, con un test in `__tests__/interpret.test.ts`.
5. Un collaudo d'integrazione: messaggio → proposta → conferma → effetto letto dal servizio
   che alimenta la pagina del sito, più un caso ambiguo e un tentativo doppio.
6. Riga nella mappa dell'ADR 014.

## Collaudi

```bash
npm run test                                   # unità: interprete, lettura, Meta, MiMo, registro
bash scripts/e2e/local.sh stack                # stack Supabase locale (mai il cloud)
bash scripts/e2e/local.sh whatsapp [filtro]    # integrazione: motore e servizi veri, trasporto e MiMo finti
bash scripts/e2e/local.sh app && bash scripts/e2e/local.sh test 85-whatsapp   # route + sito, Graph e OpenCode simulati
bash scripts/e2e/local.sh down
```

`__integration__/world.ts` crea per ogni file una pasticceria sintetica (`@example.test`) e
rifiuta di partire se l'URL di Supabase non è locale. **Meta e OpenCode reali non sono mai
chiamati da nessun collaudo.** La forma accettata dall'endpoint OpenCode vero si verifica a
mano con `scripts/whatsapp/mimo-probe.mjs`.

## Limiti noti

- Limite di messaggi e di tentativi di collegamento in memoria del processo (una sola istanza).
- L'interprete è a regole: ciò che non riconosce resta senza effetto e lo dice.
- Nessuna prova contro Meta e OpenCode reali: vedi «Cosa manca per andare in produzione» nell'ADR.
