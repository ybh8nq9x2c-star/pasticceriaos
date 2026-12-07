# «Cosa riesco a produrre domani?» — prototipo integrato (rapporto breve)

**Esito.** Sullo stack locale sintetico (`bakeryos-agente`, app su `:3400` costruita da questo worktree) la domanda
«Per domani riesco a fare 60 brioche e 3 crostate?» si chiude in chat, nell'app o passando dall'una all'altra. La
prima risposta dice «Per 60 brioche e 3 crostate mancano 250 g di burro», spiega il conto e propone 2 crostate. Il
piano giusto (Brioche 3 dosi, Crostata 2 dosi) si ritrova in Oggi senza riscrivere giorno, ricette o quantità.
Zero chiamate AI a runtime. Branch `proto/cosa-produrre-domani` da `5086711`, modifiche **non committate**; niente
push, deploy, migrazioni, ordini o messaggi reali.

## Percorsi

1. **Telegram**: domanda → cifra decisiva, «Tenendo 60 brioche … ci stanno 2 crostate», arrivo del burro a parte,
   limiti → [Modifica quantità] [Vedi il calcolo] [Apri nell'app] → [2 crostate] → [Salva piano] → ricevuta con
   «Apri il piano di domani: <link>».
2. **App da Oggi**: card «Domani» → «Cosa riesco a produrre?» → Verifica → `/production/simula?q=…` →
   «Usa 2 crostate» → «Salva piano» → ricevuta → Oggi: «Piano in bozza: Brioche 3 dosi · Crostata 2 dosi».
3. **Dal piano**: «Verifica cosa manca» nel dettaglio di un piano in bozza (e nella card Domani): giorno e righe
   già scelti (`?piano=<id>`), salvataggio sullo stesso piano.
4. **Chat → app**: [Apri nell'app] → login se serve (la query ora sopravvive al rimando) → la stessa simulazione,
   stessa revisione → «−» sulle crostate → «Salva piano». Un pulsante rimasto in chat risponde «Questa simulazione
   è stata cambiata nell'app: il pulsante di prima non vale più» e mostra la versione di adesso.
5. **Varianti** (in chat e nell'app): resa assente → solo «Quante brioche ottieni da una dose?» (giorno, crostate e 60 restano; la
   ricetta resta senza resa) · bozza già presente → «Sostituiscono / Si aggiungono» · mancanza residua → «Salva
   così» e passo facoltativo «Prepara ordine in bozza» (nessun ordine creato) · sola lettura → stessa simulazione,
   nessun salvataggio · doppio tocco → un piano, poi «Già fatto, non lo ripeto».

Simulare, salvare il piano, preparare un ordine in bozza e inviarlo restano quattro decisioni distinte: il
prototipo arriva al piano salvato.

## Prima / dopo — misure locali (profilo telefono, stessi dati sintetici)

| Compito | Esito (piano giusto) | Tempo macchina | Tocchi | Dati scritti / riscritti | Cambi di canale obbligati | Conti a mente | Chiamate AI |
|---|---|---|---|---|---|---|---|
| T1 chat → piano | sì → sì | 0.4 s → 0.4 s | 1 → 3 | 10/4 → 5/0 | 0 → 0 | 2 → 0 | 0 → 0 |
| T2 app → piano in Oggi | sì → sì | 3.4 s → 2.5 s | 13 → 4 | 1/0 → 5/0 | 0 → 0 | 2 → 0 | 0 → 0 |
| T3 chat → app → piano | sì → sì | 3.4 s → 1.6 s | 13 → 5 | 6/3 → 5/0 | 1 → 0 | 2 → 0 | 0 → 0 |
| T4 resa delle brioche assente | no → sì | 0.1 s → 0.3 s | 0 → 3 | 6/0 → 6/0 | 0 → 0 | 1 → 0 | 0 → 0 |
| T5 piano di domani già presente | non confermato¹ → sì | 0.1 s → 0.2 s | 0 → 4 | 10/4 → 5/0 | 0 → 0 | 0 → 0 | 0 → 0 |

- **Tempo** = collaudo automatico fino al piano verificato nel database, non il tempo di una persona.
- **Dati scritti / riscritti**: giorno, ricette e quantità scritti; «riscritti» = già detti e scritti di nuovo.
  In T2 «prima» si scriveva solo la data (ricette da menù, quantità a tocchi: 13 tocchi); «dopo» una frase porta 5 dati.
- **Conti a mente** «prima»: 1,65 − 1,4 = 0,25 kg; (1,4 − 0,9) / 0,25 = 2 crostate; 60 / 20 = 3 infornate.
- **T4 prima**: il bot chiedeva le infornate e, a «3», ripeteva la domanda; crostate e data perse, nessun piano.
- ¹ **T5 prima**: la misura si ferma al riepilogo, senza confermare (per questo 0 tocchi). Quello che mostra: la
  risposta ignorava la bozza di domani e il riepilogo l'avrebbe sostituita senza chiedere se aggiungere o sostituire.
- **T3 dopo**: il cambio di canale c'è ma è scelto (pulsante), non obbligato; nessun dato riscritto.
- **Errori di quantità** sul piano finale: 0 prima e dopo nei percorsi che arrivano al piano (prima il rischio
  stava nei conti a mente, dopo i conti li fa BakeryOS).
- **Verifiche di comportamento «dopo»** (fuori dal confronto): V1 pulsante vecchio della chat dopo una correzione
  nell'app · V2 doppio tocco · V3 mancanza residua e passo facoltativo verso «Genera bozze per fornitore» (visibile,
  non toccato) · V4 sola lettura · V5 dal piano · V6 link da sloggati, simulazione scaduta, altra pasticceria
  (pagina non trovata) · V7 resa assente nell'app · V8 bozza già presente nell'app · V9 pagina superata da una
  correzione in chat · V10 saldo cambiato fra risposta e conferma, in chat e nell'app (nessun piano, risposta
  aggiornata).

Artefatti: `before-telefono.json`, `after-telefono.json`, screenshot `before-*` / `after-*` in questa cartella,
conversazioni in [`TRASCRIZIONE-telegram.md`](TRASCRIZIONE-telegram.md).

## Che cosa è reale e che cosa è simulato

- **Reale (servizi locali)**: app Next.js costruita da questo worktree (build di produzione con sole variabili
  sintetiche), Supabase locale con RLS e RPC, motore del canale e interprete a regole, servizi di dominio
  (`production`, `ordering`), proposte condivise `whatsapp_proposals`, webhook Telegram dell'app.
- **Simulato**: API di Telegram (server finto `:4793` che registra i messaggi), OpenCode/MiMo (finto `:4792`, conta
  le chiamate: 0), dati (fixture `e2e/helpers/domani-fixtures.ts`), persone (collaudo automatico).
- **WhatsApp**: stesso motore e stessi messaggi. Verificato con test unitari sul corpo Graph: un solo messaggio
  interattivo, tre pulsanti interi entro 20 caratteri, anche per il calcolo. Non provato su WhatsApp reale.

## Ripresa fra canali: che cosa c'è e contratto minimo

- **C'è**: la simulazione nata in chat è una riga `whatsapp_proposals` (id, revisione, stato, bozza, `sim`,
  `origin`, scadenza 30 minuti). `/production/simula?proposta=<id>` la apre solo a chi l'ha creata, nella sua
  pasticceria (altrimenti «non trovata»). Ogni correzione nella pagina è una revisione nuova; il salvataggio passa
  dalla presa in carico atomica condivisa, quindi chi arriva secondo trova l'esito già scritto.
- **Manca**: una simulazione nata nell'app non si riprende in chat, perché `whatsapp_proposals.link_id` è
  obbligatorio (088). **Comportamento della demo**: lo stato vive nell'indirizzo (`?data=&r=&m=&y=`); il
  salvataggio porta una chiave di richiesta (un piano solo) e l'impronta dei dati visti (se cambiano, non scrive e
  ricarica). In chat non compare.
- **Contratto minimo** (nessuna migrazione fatta): una simulazione condivisa per persona e pasticceria,
  `{id, organization_id, owner_id, kind: 'plan_check', payload: CheckPayload, revision, fingerprint,
  origin: 'chat'|'site', expires_at, applied_plan_id}`, scritta solo dal proprietario via RPC e letta dai due canali.
  Due operazioni: `revise(id, revision, payload) → revision + 1 | changed` e
  `save(id, revision, requestKey) → applied | changed | closed`. Strade possibili: un kind nuovo in `work_drafts`
  (oggi `plan`, `recipe-import`) oppure `link_id` facoltativo per le proposte nate nel sito. In chat, «riprendi la
  simulazione» mostrerebbe l'ultima aperta.

## Script di prova sul campo (15 minuti, dati di prova)

**Titolare** (telefono):
1. In Telegram scrive «Per domani riesco a fare 60 brioche e 3 crostate?». Chiedere: perché mancano 250 g? (parole sue)
2. Tocca «Vedi il calcolo», poi «Apri nell'app»; nell'app porta le crostate a 2.
3. Torna in chat e tocca «Salva così». Chiedere: che cosa si aspettava?
4. Salva dall'app, apre Oggi e dice a voce che cosa c'è domani.

**Persona del laboratorio** (telefono o tablet in laboratorio):
1. Da Oggi scrive la domanda; poi, dal piano di domani, usa «Verifica cosa manca».
2. Con la resa delle brioche tolta (variante della fixture) risponde alla domanda sulla resa.
3. Con 3 crostate tocca «Salva così» e spiega che cosa succede a magazzino e ordini.

Per entrambi: tempo dalla domanda al piano visto in Oggi, tocchi, dati riscritti, esitazioni oltre 5 secondi,
domande all'osservatore, errori di quantità sul piano finale. **Le osservazioni sul campo vanno in una tabella a
parte**, con l'osservatore: le misure qui sopra sono locali e automatiche, e nessuna osservazione è stata raccolta.

## Note e limiti

- La copertura degli ingredienti non prova forno, personale e orari: ogni risposta lo dice.
- Dati di prova incoerenti già nel prodotto: Crostata ha 8 porzioni e resa 1 pezzo; il vecchio modulo del piano
  mostra «24 pz (8/inf.)».
- Stato lasciato sullo stack `bakeryos-agente` (solo dati sintetici): le altre ricette della pasticceria Telegram
  disattivate dalla fixture, un piano in bozza per domani (Brioche 3, Crostata 2), l'app su `:3400` che serve il
  prototipo e non più `5086711`. Una spec che si aspetta quelle ricette attive va preceduta dalla sua fixture.
- `middleware.ts`: il rimando al login conserva ora la query per tutte le pagine (filtrata da `safeNextPath`, solo
  percorsi interni).
- Registro del canale: 52 azioni (+ `production.plan_check`, `production.simulate`).
- La pagina «non trovata» arriva in streaming: stato HTTP 200 con la pagina 404, come già nel resto di `(main)`.

## Verifiche

- `npm run typecheck`: pulito. `npm run test`: 1894/1894 (136 file; nuovi `simulation.test.ts` 20 e `plan-check.test.ts` 18:
  instradamento della domanda, resa chiesta da sola, correzione di una riga, gestore con servizio finto, limiti dei
  pulsanti Telegram/WhatsApp). `npm run lint`: 0 errori (41 avvisi, nessuno nei file toccati).
- Build di produzione: `next build` della copia dell'app con `scripts/e2e/local.sh app` (sole variabili sintetiche).
- Suite d'integrazione del canale (`scripts/e2e/local.sh whatsapp`, motore e servizi reali sullo stack agente):
  500/500 (22 file).
- Misure e2e su `bakeryos-agente`: 5/5 «prima» (su `5086711`, artefatti definitivi) e 15/15 «dopo» (T1–T5, V1–V10);
  nessuno screenshot finale preso a pagina ancora in caricamento.
- Riprodurre: `scripts/e2e/local.sh measure after domani-paths.spec.ts --project=telefono` con lo stack agente attivo.

## File principali

`modules/production/simulation.ts` (calcolo puro e frasi), `modules/whatsapp/handlers/simulation.ts` (azioni),
`modules/whatsapp/site-simulation*.ts` (lato sito), `app/(main)/production/simula/*` (pagina),
`components/today/TomorrowCard.tsx` (Oggi), interprete, frame, motore, render e registro del canale, `middleware.ts`;
test `modules/production/__tests__/simulation.test.ts`, `modules/whatsapp/__tests__/plan-check.test.ts`, misure
`e2e/measure/domani-paths.spec.ts` con `e2e/helpers/domani-fixtures.ts`.
