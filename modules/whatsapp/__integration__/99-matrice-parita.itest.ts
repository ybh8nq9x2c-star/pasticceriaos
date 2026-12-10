// Matrice di parità sito / Telegram / WhatsApp, GENERATA: una riga per ogni azione del registro, con ciò che i
// collaudi hanno davvero esercitato su ciascun canale nello stack locale. Non è una prova a sé: legge ciò che le
// altre hanno lasciato nel database (proposte per azione, consultazioni ricordate sull'evento) e lo scrive in
// docs/agent-parity-matrix.md. Gira solo su richiesta:
//
//   bash scripts/e2e/local.sh stack && bash scripts/e2e/local.sh seed
//   bash scripts/e2e/local.sh whatsapp                              # WhatsApp e Telegram
//   CHANNEL_UNDER_TEST=web bash scripts/e2e/local.sh whatsapp       # gli stessi collaudi dal sito
//   PARITY_MATRIX_OUT=docs/agent-parity-matrix.md bash scripts/e2e/local.sh whatsapp 99-matrice
//
// Una riga senza prove sul sito NON è dichiarata «pari»: resta scritto «stesso percorso, non esercitata».
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ACTIONS } from '../registry';
import { admin, assertLocalStack } from './world';

const OUT = process.env.PARITY_MATRIX_OUT;
type Channel = 'whatsapp' | 'telegram' | 'web';
interface Seen { asked: number; applied: number }

describe.skipIf(!OUT)('matrice di parità dei canali', () => {
  it('una riga per azione del registro, con le prove per canale', async () => {
    assertLocalStack();
    const db = admin();
    const page = async <T,>(table: string, columns: string): Promise<T[]> => {
      const rows: T[] = [];
      for (let from = 0; ; from += 1000) {
        const { data, error } = await db.from(table).select(columns).order('created_at', { ascending: true }).range(from, from + 999);
        if (error) throw new Error(error.message);
        rows.push(...((data ?? []) as T[]));
        if ((data ?? []).length < 1000) return rows;
      }
    };
    const links = new Map((await page<{ id: string; channel: Channel }>('whatsapp_links', 'id, channel')).map((l) => [l.id, l.channel]));
    const seen = new Map<string, Record<Channel, Seen>>();
    const at = (action: string, channel: Channel) => {
      if (!seen.has(action)) seen.set(action, { whatsapp: { asked: 0, applied: 0 }, telegram: { asked: 0, applied: 0 }, web: { asked: 0, applied: 0 } });
      return seen.get(action)![channel];
    };
    // Scritture: una proposta con il suo riepilogo è nata su quel canale; `applied` = confermata ed eseguita.
    for (const p of await page<{ action_id: string; link_id: string | null; status: string; kind: string }>('whatsapp_proposals', 'action_id, link_id, status, kind')) {
      const channel = p.link_id ? links.get(p.link_id) : undefined;
      if (!channel || p.kind !== 'write') continue;
      const cell = at(p.action_id, channel);
      cell.asked += 1;
      if (p.status === 'applied') cell.applied += 1;
    }
    // Consultazioni: il motore ricorda sull'evento quale lettura ha fatto (il filo delle domande consecutive).
    // `production.simulate` (la simulazione di chi è in sola lettura) non lascia un filo: si riconosce dalla frase
    // che solo quella risposta contiene.
    for (const e of await page<{ link_id: string | null; transcript: { topic?: { actionId?: string } } | null; reply: unknown }>('whatsapp_events', 'link_id, transcript, reply')) {
      const channel = e.link_id ? links.get(e.link_id) : undefined;
      if (!channel) continue;
      const action = e.transcript?.topic?.actionId;
      if (action) at(action, channel).asked += 1;
      else if (JSON.stringify(e.reply ?? '').includes('Il tuo profilo è in sola lettura: posso simulare')) at('production.simulate', channel).asked += 1;
    }

    const cell = (s: Seen | undefined, write: boolean) => {
      if (!s || s.asked === 0) return '—';
      return write ? `${s.asked} proposte, ${s.applied} confermate` : `${s.asked} risposte`;
    };
    const rows = [...ACTIONS.values()].sort((a, b) => a.id.localeCompare(b.id)).map((a) => {
      const s = seen.get(a.id);
      const write = a.kind === 'write';
      const chat: Seen = { asked: (s?.whatsapp.asked ?? 0) + (s?.telegram.asked ?? 0), applied: (s?.whatsapp.applied ?? 0) + (s?.telegram.applied ?? 0) };
      const web = s?.web;
      // `receipts.receive_document`: dalla 100 un DDT con righe passa dalla pratica (`receipts.practice_*`); l'azione
      // resta nel registro per le proposte nate prima e non nasce più da un messaggio nuovo, su nessun canale.
      const legacy = a.id === 'receipts.receive_document' && chat.asked === 0 && !(web && web.asked > 0);
      const verdict = web && web.asked > 0
        ? (write && web.applied === 0 ? 'riepilogo provato, conferma non esercitata' : 'provata')
        : legacy ? 'non nasce più da un messaggio (dalla 100), su nessun canale' : 'stesso percorso, non esercitata';
      return `| \`${a.id}\` | ${write ? 'scrittura' : 'lettura'} | ${a.roles.join(', ')} | ${cell(chat, write)} | ${cell(web, write)} | ${verdict} |`;
    });
    const exercised = rows.filter((r) => / provata \|$/u.test(r)).length;
    const retired = rows.filter((r) => /su nessun canale \|$/u.test(r)).length;
    const partial = rows.filter((r) => /conferma non esercitata \|$/u.test(r)).length;
    const lines = [
      '# Matrice di parità: agente nel sito, Telegram, WhatsApp',
      '',
      '> File GENERATO da `modules/whatsapp/__integration__/99-matrice-parita.itest.ts` leggendo lo stack locale dopo i',
      '> collaudi del canale. Non modificarlo a mano: rigeneralo (comandi in testa a quel file).',
      '',
      'Il sito non ha un interprete, un registro o una conferma suoi: `modules/whatsapp/web.ts` consegna testo, tocchi e',
      'file allo stesso motore (`engine.ts`) che serve Telegram e WhatsApp. La parità è quindi di costruzione; questa',
      'tabella dice quanta ne è stata anche **provata**, azione per azione, facendo passare gli stessi collaudi',
      "d'integrazione dall'adattatore del sito (`CHANNEL_UNDER_TEST=web`).",
      '',
      `Azioni del registro: **${rows.length}**. Provate dal sito: **${exercised}**. Riepilogo provato ma conferma non esercitata: **${partial}**.`,
      `Stesso percorso ma non esercitate dal sito: **${rows.length - exercised - partial - retired}**. Non più raggiungibili da un messaggio, su nessun canale: **${retired}**.`,
      '',
      '| Azione | Tipo | Ruoli | Telegram e WhatsApp (collaudi) | Sito (collaudi) | Esito sul sito |',
      '|---|---|---|---|---|---|',
      ...rows,
      '',
      '## Come leggere la tabella',
      '',
      '- **Letture**: numero di risposte date da quell\'azione (il motore ricorda sull\'evento quale consultazione ha fatto).',
      '- **Scritture**: proposte nate con il loro riepilogo e, di queste, quante confermate ed eseguite. Le altre sono state',
      '  annullate, corrette, scadute o lasciate aperte dal collaudo: è il comportamento provato, non un errore.',
      '- I numeri dei due gruppi non sono confrontabili fra loro in valore assoluto: «Telegram e WhatsApp» somma la suite',
      '  normale (compresi i collaudi che esistono solo per quei canali), «Sito» è la stessa suite fatta passare dal sito.',
      '',
      '## Collaudi che restano rossi con `CHANNEL_UNDER_TEST=web` (propri di un canale)',
      '',
      'Ultima esecuzione completa (10 dicembre 2026, codice integrato con `origin/main` `611d3b4`): 707 superati su 740,',
      '32 non superati in 9 file, 1 saltato (questa matrice). Nessuno riguarda un\'operazione che dal sito manca:',
      '',
      '| File | Casi | Perché non vale per il sito |',
      '|---|---|---|',
      '| `01-identita`, `18-persone-accessi` | 6 + 12 | collegamento con codice e numero, revoca del collegamento per canale, riconsegna di una risposta persa, due canali della stessa persona: sul sito l\'identità è la sessione e non c\'è consegna |',
      '| `11-ruoli-conferma-recupero`, `24-bozza-app-telegram`, `37-ddt-pratica-da-foto` | 2 + 1 + 1 | «numero scollegato» / accesso revocato: chi è rimosso non ha più sessione e il sito rifiuta prima del motore (rifiuto più forte, parole diverse) |',
      '| `21-copertura-ricette`, `22-consultazioni-trasversali` | 4 + 1 | risposta trattenuta in consegna dopo la revoca; due casi leggono l\'evento per `wamid` del canale |',
      '| `32-frasi-libere-claude` | 4 | riconsegna dello stesso messaggio dal fornitore del canale; lettura dell\'evento per `wamid` |',
      '| `07-errori-e-conteggi` | 1 | «file non scaricabile da WhatsApp»: sul sito il file è già nel deposito al momento dell\'acquisizione |',
      '',
      'Gli equivalenti del sito (doppio invio, risposta persa, revoca, altra pasticceria, conferma da due superfici) sono',
      'provati in `41-agente-web.itest.ts` e nella spec `9991-agente-web`.',
      '',
      '## Capacità che non sono azioni del registro',
      '',
      '| Capacità | Telegram | Sito | Nota |',
      '|---|---|---|---|',
      '| Testo libero, domande di chiarimento, scelte | sì | sì | stesso interprete; pulsanti di scelta nel pannello |',
      '| Conferma, correzione, annullamento | sì | sì | stessa porta (`settle.ts`): una proposta, un effetto |',
      '| Foto (JPEG, PNG, WebP) e PDF | sì | sì | sul sito con la validazione dei caricamenti (`prepareUpload`) |',
      '| Vocali | sì (Ogg/Opus) | sì | Ogg/Opus com\'è; WebM/Opus di Chrome, Edge e Safari rimesso in Ogg (`webm-opus.ts`) |',
      '| Frasi libere con Claude | sì | sì | stesse variabili; al modello arriva solo il testo |',
      '| Recupero dopo un\'interruzione | media | testo, tocchi e media | sul sito nessuno riconsegna: tutto si acquisisce prima |',
      '| Proposta condivisa con «Da confermare» | sì | sì | la stessa riga; nessuna copia fra i canali |',
      '| Giorno della pagina come contesto | — | sì («Domani») | solo presentazione e default del giorno; una data scritta prevale |',
      '| Collegamento con codice, numero, revoca dal profilo | sì | non serve | sul sito l\'identità è la sessione |',
      '| Avvisi che nominano il canale | «questo numero / questa chat» | «la chat con l\'agente» | solo parole (`forSite`) |',
      '',
    ];
    writeFileSync(path.resolve(process.cwd(), OUT!), `${lines.join('\n')}`);
    expect(rows.length).toBe(ACTIONS.size);
  });
});
