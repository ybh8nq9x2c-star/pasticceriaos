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
- (in corso) punto 1.

## Prossimo passo
- Punto 1: regressioni rosse in `modules/production/__tests__/simulation.test.ts`, poi il nucleo
  (`simulation.ts`): pezzi sommati prima delle dosi, ricette incomplete, altri piani prima/dopo il giorno,
  unità (pezzi, porzioni, dosi) in simulazione, dettaglio, riepilogo e ricevuta.
