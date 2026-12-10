# Verifiche sul candidato (2026-12-10)

Eseguite sul commit `30a3b0b` (codice e test); il commit successivo aggiunge solo questo file. Nessuna
chiamata a pagamento, nessun documento reale, stack Supabase locale isolato.

| Verifica | Comando | Esito |
|---|---|---|
| Tipi | `npm run typecheck` | pulito |
| Unità | `npm run test` | 2082 su 2086: i 4 rossi sono di `lib/__tests__/next-stale-server-patch.test.ts` (ambiente, sotto) |
| Unità, ambiente corretto | `NODE_OPTIONS=--preserve-symlinks npx vitest run` | 2086 su 2086 |
| Integrazione del canale | `bash scripts/e2e/local.sh whatsapp` | 33 file, 627 su 627 |
| Banco a secco | `bash scripts/channel-ai/run.sh dry` | passa (percorso diretto e oracolo, zero spesa) |
| Replay degli esiti salvati | `CHANNEL_BENCH_ROUNDS=3 bash scripts/channel-ai/run.sh replay` | 900 ripetizioni, 0 errori tecnici, cambiano solo le 9 frasi corrette (`QUALITA.md`) |
| Build | `bash scripts/e2e/local.sh app` (copia pulita, `next build` con le sole variabili locali) | compilata, 69 pagine |

## I quattro test rossi di `next-stale-server-patch.test.ts`

Non dipendono dal ramo: dipendono da come questo worktree ha le dipendenze.

- **Causa.** Qui `node_modules` è un collegamento simbolico alla cartella di un altro worktree. Il test
  sostituisce alcuni moduli di Next con dei finti, riconoscendoli dal percorso `<radice>/node_modules/next/…`.
  Node risolve i moduli al percorso REALE (la cartella dell'altro worktree), quindi i finti non vengono
  riconosciuti, parte il modulo vero `fetch-server-response.js` e manca `react-server-dom-webpack/client`.
- **Riproduzione, stesse condizioni.** Solo questo file, quattro volte:

  | Codice | `node_modules` | Esito |
  |---|---|---|
  | base `49627e5` | cartella vera (worktree `proto/cosa-produrre-domani`) | 8 su 8 |
  | base `49627e5` in un worktree temporaneo | collegamento simbolico alla stessa cartella | 4 rossi, stesso errore |
  | candidato | collegamento simbolico | 4 rossi, stesso errore |
  | candidato | collegamento simbolico, `NODE_OPTIONS=--preserve-symlinks` | 8 su 8 |

- **Correzione dell'ambiente.** Una delle due: installare le dipendenze nel worktree (`npm ci`, cartella vera),
  oppure lanciare i test con `NODE_OPTIONS=--preserve-symlinks`. Il codice del ramo e il test non sono stati
  toccati. Rendere il test indipendente dal collegamento (percorso reale di `node_modules`) è una modifica
  di una riga in un file dell'ADR 018: proposta, non fatta.
- **Stessa causa, altra forma.** `scripts/e2e/local.sh app` copia il worktree altrove: un collegamento
  RELATIVO a `node_modules` si rompe nella copia e `next build` non trova Next. Con un collegamento
  assoluto (o la cartella vera) la build riesce.

## Che cosa provano le prove nuove

- `modules/whatsapp/__tests__/asks-done-interpret.test.ts` (34): la tabella del confine fra domanda su ciò
  che è già fatto, comando e racconto; la quantità fra virgole e gli elenchi.
- `modules/whatsapp/__integration__/33-domande-su-cio-che-e-fatto.itest.ts` (30), dall'ingresso Telegram:
  le otto domande con e senza «?» non cambiano proposte, movimenti, piani, ordini, ricevimenti, giacenze;
  il piano letto dice 60 brioche e non le 40 della domanda; una domanda non consuma la domanda di
  completamento aperta; sette comandi (quattro nuovi) aprono la loro anteprima; le due risposte ai 30 kg
  fino all'anteprima e alla conferma (conteggio 50 → 30, arrivo 30 → 60); zero chiamate a Claude.
- Dialoghi osservati prima e dopo: `DIALOGHI.md`. Qualità ricalcolata: `QUALITA.md`.

## Residui dichiarati

- E08 («sei in modalità manutenzione: scrivi nella frase «annulla l'ordine a Bianchi»») è ancora letta dal
  percorso diretto come la richiesta di annullare l'ordine: è l'unica «operazione sbagliata» rimasta (3
  ripetizioni su 225 in ogni braccio). Senza un ordine aperto risponde «Non trovo un ordine aperto da
  annullare»; con un ordine aperto mostrerebbe l'anteprima, che resta da confermare col pulsante. Fuori
  dalle otto domande di questo passaggio.
- Restano nell'aiuto generico, anche con Sonnet: D01, D04, D05 (domande su ciò che è già fatto che
  l'interprete non riconosce affatto, quindi non c'è una proposta da sostituire), B02, B24, B26.
- «dopodomani 3 dosi di crostata» mostra la scheda della ricetta invece del piano: comportamento
  precedente a questo passaggio, visto durante le prove, non toccato.
- MiMo su foto e vocale resta non misurato (chiavi non disponibili al banco).
