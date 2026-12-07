# Turno del forno e del laboratorio — stato del lavoro

Branch `proto/cosa-produrre-domani` nel worktree `pasticceriaos-web-domani`, partito da `origin/main` =
`7e26e27` (verificato il 2026-12-07: nessun commit successivo). Un commit locale per intervento; niente push.
Il branch segue `origin/main`: **mai un push senza argomenti**.

## Decisioni
- Si resta in questo worktree e branch: isolato e uguale a origin/main; niente secondo worktree (disco).
- Misure «prima» prese sull'app dello stack `bakeryos-agente` (:3400) che serve ancora `7e26e27`, PRIMA di
  ricostruirla: `e2e/measure/turno-paths.spec.ts` (describe «prima»), dati `e2e/helpers/turno-fixtures.ts`,
  uscita in `reports/turno/before-telefono.json` e `before-*.png`.
- Migrazioni solo in `supabase/migrations_v2/` + `CHAIN`, provate solo sullo stack locale; mai sul progetto
  Supabase di produzione.
- Punto 3: la bozza condivisa riusa `whatsapp_proposals` (ha già proprietario, organizzazione, revisione,
  scadenza ed esito); manca solo `link_id` facoltativo per le bozze nate nell'app (da decidere con l'audit di
  ogni query su `link_id`). Ripresa in chat con una frase («riprendi»), non con un deep link (nessun nome del bot
  nel codice).
- Punto 2: niente schema nuovo se basta una ripartizione derivata (prodotto, destinato, libero) letta da UNA
  funzione; mai scegliere il cliente a cui mancano i pezzi: «N da assegnare» alla prima fascia non coperta.
- Lessico (punto 1): «dose» è la dose di ricetta (`batch_count`) in app e chat; «infornata» resta al carico del
  forno (punto 5), come nel testo dell'incarico. Chi scrive può ancora dire «infornate»: il parser le legge come
  dosi. Restano con «infornata» i testi del servizio di produzione (riepilogo della sfornata, costi, aiuto) e il
  modulo «Produzione fatta»: da allineare nel punto 4D.

## Misure «prima» (sintesi, dettaglio nel json)
- P1a ricetta senza ingredienti → «gli ingredienti bastano» (errore).
- P1b 10 + 10 brioche → «per 20 brioche… restano 800 g» (2 dosi invece di 1: errore).
- P1c dettaglio del piano → dosi e porzioni, mai «3 crostate».
- P1d piano di oggi sullo stesso burro → la prima risposta dice «mancano 250 g», il piano di oggi solo più in basso.
- P2a ritiri in chat → elenco, conti a mente, domanda riscritta (3 dati), poi piano a 4 dosi.
- P2b ritiri nell'app → Banco solo oggi; Ritiri per giorno somma tutto il giorno (82), nessuna fascia.
- P3 app → Telegram → impossibile riprendere: 5 dati riscritti.
- P4a «2 crostate» → 3 tocchi (Modifica quantità → 2 crostate → Salva piano).
- P4c DDT 14 righe → letto una volta; pulsanti Merce arrivata / Archivia / Confronta ordine; nell'app nessuna pratica.
- P4d «Ne sono uscite 54 invece di 60» → «Di quale prodotto?»: nulla registrato.
- P5 «per le 7:30» → «Non ho capito cosa fare».

## Fatto e verificato
- Punto 1 — risposta «gli ingredienti bastano» affidabile (stesso calcolo in chat, app e piano salvato):
  - pezzi sommati per ricetta PRIMA di arrotondare alle dosi (10 + 10 brioche = 1 dose, 300 g, restano 1,1 kg);
    dosi esplicite conservate («una dose e 10 pezzi» = 2 dosi), anche sommate a un piano esistente; la stessa
    regola (`wholeBatches`) vale per il piano creato da chat (`production.plan_set`), che sommava le dosi già
    arrotondate di ogni riga;
  - ricetta senza ingredienti: copertura indeterminata, parte nota calcolata, ricetta nominata e collegamento
    diretto `/recipes/<id>/edit` (app) o «Completa la ricetta … » (chat); con una mancanza certa le dice entrambe;
  - altri piani aperti divisi fra PRIMA e DOPO il giorno simulato: quelli di prima tolgono dal saldo e, se
    cambiano la risposta, lo dice la prima riga con le quantità («mancano 850 g di burro, contando i 600 g che
    userà prima il piano di oggi … (senza quel piano ne mancherebbero 250 g)»); quelli di dopo rimasti scoperti
    sono detti subito sotto; il piano del giorno simulato non entra mai (uno per giorno, UNIQUE);
  - lotti con scadenza prima del giorno simulato: quantità detta accanto al saldo (nella prima risposta se crea
    una mancanza); il limite «Conto i saldi registrati» è nel calcolo; merce in arrivo sempre a parte;
  - pezzi, porzioni e dosi distinti con UNA frase (`doseOutputText`): «3 dosi → 3 crostate (24 porzioni)» in
    simulazione, calcolo, ricevuta della chat, dettaglio del piano (numero grande = 3 crostate), Oggi e nuovo
    piano (prima «24 pz (8/inf.)»).
  - Prove: `simulation.test.ts` 31 (13 nuove, rosse prima del codice), `plan-check.test.ts` +4 (chat: 10 + 10,
    `plan_set`, ricetta incompleta, piano di oggi), suite unitaria 1905/1905.

  - Misure «dopo» (stessi dati, app ricostruita, `after-telefono.json`): P1a giusto (2 tocchi: risposta,
    «Completa la ricetta Crostata» → modifica ricetta), P1b giusto (1 tocco, piano Brioche 1, ricevuta «1 dose →
    20 brioche»), P1c giusto (calcolo, ricevuta e dettaglio con «3 dosi → 3 crostate (24 porzioni)»), P1d giusto
    (prima riga con 850 g e 600 g); 0 chiamate AI, 0 campi riscritti. Schermate `after-P1a-*.png`, `after-P1c-*.png`.

## Prossimo passo
- Punto 2 (ritiri di domattina): collegamenti esistenti fra prenotazioni, piano, produzione e banco; regressioni
  rosse per fasce, «12 pezzi restano da pianificare», «Simula una dose in più», 8 pezzi al banco.
