// =============================================================================
// modules/whatsapp/render.ts — testi dei messaggi. PURO.
// I riepiloghi nascono da questi template alimentati con i valori che andranno
// al servizio di dominio: nessun testo libero di un modello.
// =============================================================================
import type { OutMessage } from './meta';
import type { DdtCard, Receipt } from './contract';
import { needsOriginalFile, siteLink } from './site-link';

export const buttonId = (proposalId: string, revision: number, verb: string) => `p:${proposalId}:${revision}:${verb}`;

export function parseButtonId(id: string): { proposalId: string; revision: number; verb: string; index: number | null } | null {
  const m = /^p:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):(\d{1,6}):(confirm|fix|swap|cancel|choice|answer|calc|open|fit|resume|rows|remember|summary|items|prices|overview)(?::(\d{1,3}))?$/u.exec(id);
  if (!m) return null;
  const page = m[3] === 'items' || m[3] === 'prices';
  if (page && m[4] === undefined) return null;
  if (!page && m[4] && (m[3] === 'overview' || m[3] === 'confirm' || m[4].length > 2)) return null;
  return { proposalId: m[1], revision: Number(m[2]), verb: m[3], index: m[4] === undefined ? null : Number(m[4]) };
}

export function summaryText(title: string, lines: readonly string[], notes: readonly string[] = []): string {
  return [`*${title}*`, ...lines, ...notes.map((n) => `_${n}_`)].join('\n');
}

function detailButtons(id: string, revision: number, card: DdtCard) {
  return [
    ...(card.items.length ? [{ id: buttonId(id, revision, 'items:0'), title: 'Vedi prodotti' }] : []),
    ...(card.prices.length ? [{ id: buttonId(id, revision, 'prices:0'), title: 'Vedi prezzi' }] : []),
  ];
}

export function receiptMessage(id: string, revision: number, receipt: Receipt, channel: ChannelName, intro?: string): OutMessage {
  if (channel === 'whatsapp' || !receipt.ddt) return text(intro ?? '', ...receipt.lines);
  const buttons = detailButtons(id, revision, receipt.ddt);
  const body = [intro, ...receipt.ddt.overview].filter(line => line !== undefined).join('\n');
  return buttons.length ? { type: 'buttons', body, buttons } : text(body);
}

/** La pagina conserva assieme quantità, lotti e conversione della stessa riga. */
export function ddtPage(id: string, revision: number, card: DdtCard, section: 'items' | 'prices', index: number): OutMessage {
  const pages: string[][] = [];
  for (const entry of card[section]) {
    const last = pages.at(-1);
    if (!last || last.length >= 5 || last.join('\n\n').length + entry.length > 3100) pages.push([entry]);
    else last.push(entry);
  }
  const go = (i: number, title: string) => ({ id: buttonId(id, revision, `${section}:${i}`), title });
  const title = section === 'items' ? 'Prodotti' : 'Prezzi del DDT';
  const page = pages[index];
  return {
    type: 'buttons',
    body: page
      ? [card.overview[0], `*${title} · ${index + 1}/${pages.length}*`, '', page.join('\n\n')].join('\n')
      : 'Questa pagina non è disponibile.',
    buttons: [
      ...(page && index > 0 ? [go(index - 1, 'Indietro')] : []),
      ...(page && index + 1 < pages.length ? [go(index + 1, 'Avanti')] : []),
      { id: buttonId(id, revision, 'overview'), title: 'Torna al riepilogo' },
    ],
  };
}

export function proposalMessage(args: {
  proposalId: string; revision: number; title: string; lines: readonly string[]; notes?: readonly string[]; confirmLabel: string; canFix: boolean;
  channel?: ChannelName; actionId?: string; hasSource?: boolean; stockPlan?: boolean; ddt?: DdtCard;
}): OutMessage {
  // «Annulla» come seconda scelta è ambiguo quando la conferma è già un annullamento.
  const cancel = /^annulla/iu.test(args.confirmLabel) ? 'Lascia stare' : 'Annulla';
  // Il collegamento riapre una riga, mai il comando. Nessun dato del messaggio entra nell’indirizzo.
  const original = needsOriginalFile(args.actionId ?? '', !!args.hasSource);
  const url = args.channel === 'telegram' && !original
    ? siteLink(`/activity?coda=oggi&proposta=${args.proposalId}&revisione=${args.revision}`)
    : null;
  if (args.ddt && args.actionId === 'receipts.practice' && (args.channel === 'telegram' || args.channel === 'web')) {
    const id = (verb: string) => buttonId(args.proposalId, args.revision, verb);
    return {
      type: 'buttons',
      body: [
        ...args.ddt.overview,
        ...(args.notes ?? []).map(n => `_${n}_`),
        ...(url ? [`Apri il riepilogo nell’app · ${url}`] : []),
      ].join('\n'),
      buttons: [
        ...detailButtons(args.proposalId, args.revision, args.ddt),
        { id: id('confirm'), title: args.confirmLabel },
        ...(args.canFix ? [{ id: id('fix'), title: 'Correggi' }] : []),
        { id: id('cancel'), title: cancel },
      ],
    };
  }
  const handoff = original
    ? 'Il file originale è in questa chat. Conferma qui sul riepilogo.'
    : url ? `Apri lo stesso riepilogo nell’app · ${url}` : null;
  return {
    type: 'buttons',
    body: [summaryText(args.title, args.lines, args.notes), args.stockPlan ? 'Per annullare scrivi «Scarta la proposta del piano».' : null, handoff].filter(Boolean).join('\n'),
    buttons: args.stockPlan ? [
      { id: buttonId(args.proposalId, args.revision, 'confirm'), title: args.confirmLabel },
      { id: buttonId(args.proposalId, args.revision, 'swap'), title: 'Cambia prodotti' },
      { id: buttonId(args.proposalId, args.revision, 'fix'), title: 'Modifica quantità' },
    ] : [
      { id: buttonId(args.proposalId, args.revision, 'confirm'), title: args.confirmLabel },
      ...(args.canFix ? [{ id: buttonId(args.proposalId, args.revision, 'fix'), title: 'Correggi' }] : []),
      { id: buttonId(args.proposalId, args.revision, 'cancel'), title: cancel },
      ...(args.actionId === 'documents.archive_source' && args.channel && args.channel !== 'whatsapp'
        ? [{ id: buttonId(args.proposalId, args.revision, 'rows:0'), title: 'Vedi prodotti' }] : []),
    ],
  };
}

/**
 * Simulazione del piano di un giorno: la risposta stessa è il riepilogo. Se manca qualcosa i pulsanti aiutano a
 * capire e correggere («Modifica quantità», «Vedi il calcolo», «Apri nell'app»); se basta, il primo salva.
 * Con un suggerimento che ci sta («Usa 2 crostate») il primo pulsante lo applica subito: ricalcola, non salva.
 * «Modifica quantità» resta in «Vedi il calcolo» e nella risposta ricalcolata.
 * Tre pulsanti al massimo, 20 caratteri ciascuno: gli stessi limiti di WhatsApp.
 */
export function simulationMessage(args: {
  proposalId: string; revision: number; title: string; lines: readonly string[]; notes?: readonly string[];
  confirmLabel: string; verdict: 'covered' | 'short' | 'unknown'; fit?: string | null;
}): OutMessage {
  const id = (verb: string) => buttonId(args.proposalId, args.revision, verb);
  const fit = args.verdict === 'short' && args.fit && args.fit.length <= 20 ? args.fit : null;
  const buttons = fit
    ? [{ id: id('fit'), title: fit }, { id: id('calc'), title: 'Vedi il calcolo' }, { id: id('open'), title: 'Apri nell\'app' }]
    : args.verdict === 'short'
      ? [{ id: id('fix'), title: 'Modifica quantità' }, { id: id('calc'), title: 'Vedi il calcolo' }, { id: id('open'), title: 'Apri nell\'app' }]
      : [{ id: id('confirm'), title: args.confirmLabel }, { id: id('fix'), title: 'Modifica quantità' }, { id: id('open'), title: 'Apri nell\'app' }];
  return { type: 'buttons', body: summaryText(args.title, args.lines, args.notes ?? []), buttons };
}

/** «Vedi il calcolo»: il conto per intero, e da lì anche il salvataggio così com'è (decisione informata). */
export function calcMessage(proposalId: string, revision: number, lines: readonly string[], confirmLabel: string): OutMessage {
  return {
    type: 'buttons',
    body: lines.join('\n'),
    buttons: [
      { id: buttonId(proposalId, revision, 'confirm'), title: confirmLabel },
      { id: buttonId(proposalId, revision, 'fix'), title: 'Modifica quantità' },
      { id: buttonId(proposalId, revision, 'open'), title: 'Apri nell\'app' },
    ],
  };
}

export function optionsMessage(proposalId: string, revision: number, verb: 'choice' | 'answer', question: string, labels: readonly string[], notes: readonly string[] = []): OutMessage {
  return {
    type: 'buttons',
    body: [question, ...notes.map((n) => `_${n}_`)].join('\n'),
    buttons: labels.slice(0, 3).map((label, i) => ({ id: `${buttonId(proposalId, revision, verb)}:${i}`, title: label.slice(0, 20) })),
  };
}

/** Conferma già partita su un'altra superficie o da un altro tocco: l'esito non è in questa risposta. */
// Include le proposte salvate dalle versioni precedenti e quelle interrotte dopo la revoca (095).
export const uncertainOutcome = (error: string | null) =>
  /esito non confermato|certezza dell'esito|Esito non verificato/u.test(error ?? '');

export const BUSY_APPLYING = 'Sto già eseguendo questa operazione: tra un momento ti mando l\'esito.';
export const STALE_APPLYING = 'Questa operazione risulta avviata ma senza esito: controlla nel sito prima di riprovare.';

export const text = (...lines: string[]): OutMessage => ({ type: 'text', body: lines.filter(Boolean).join('\n') });

export const IGNORED_REASON: Record<string, string> = {
  hypothesis: 'è un\'ipotesi: non creo nulla finché non decidi',
  history: 'è un confronto con il passato: non lo registro',
  reminder: 'è un promemoria personale: non è un\'operazione del gestionale',
  negated: 'è una negazione: non faccio nulla',
  statement: 'mi racconti una cosa già fatta: non la ripeto',
  dependent: 'dipendeva dalla parte che da qui non si può fare',
};

export const HELP = [
  'Non ho capito. Prova così:',
  '• «domani 40 brioche e 2 dosi di crostata»',
  '• «quanto burro ho?» · «cosa posso fare con quello che ho?»',
  '• «sono arrivati 8 kg di burro» · «ordina 10 kg di burro a Bianchi»',
  '• «quali semilavorati ho?» · «ho preparato 2 dosi di crema, ottenuti 8 kg»',
  '• «che allergeni ha la crostata?» · «etichette di oggi»',
  '• «crea preventivo» · «preventivi aperti» · «saldo di Maria»',
  '• «registra acconto di 20 euro per Maria»',
  '• una foto del DDT o un vocale',
].join('\n');

export const UNLINKED = 'Questo numero non è collegato a BakeryOs. Ognuno collega il proprio dal sito, con il proprio account: Impostazioni → WhatsApp.';

/**
 * Parole del canale nei messaggi sul collegamento. È presentazione: il motore, le regole e i
 * controlli sono gli stessi per WhatsApp e per Telegram. Le parole di Telegram valgono sia in
 * produzione sia sul banco di prova locale: indicano il sito su cui la persona ha il suo account.
 */
export const CHANNEL_WORDS = {
  whatsapp: { sender: 'Questo numero', settings: 'Impostazioni → WhatsApp', unlinked: UNLINKED },
  telegram: {
    sender: 'Questa chat', settings: 'Impostazioni → Telegram',
    unlinked: 'Questa chat non è collegata a BakeryOs. Per collegarla accedi al sito di BakeryOs con il TUO account, apri Impostazioni → Telegram, genera il codice e scrivilo qui.',
  },
  // La chat dell'agente nel sito (101): non si collega con un codice, è la sessione del sito della persona.
  web: { sender: 'Questa chat', settings: 'la pagina «Oggi» del sito', unlinked: 'Questa conversazione non è più attiva: riapri «Chiedi all\'agente» dal sito.' },
} as const;
export type ChannelName = keyof typeof CHANNEL_WORDS;

/** Chi non fa più parte della pasticceria non riceve dati, solo questo avviso. */
export const notMemberNotice = (channel: ChannelName) =>
  `${CHANNEL_WORDS[channel].sender} non è più abilitat${channel === 'whatsapp' ? 'o' : 'a'}: non fai più parte della pasticceria collegata. Da qui i suoi dati non sono più disponibili.`;
/** Il collegamento è stato chiuso mentre la risposta era in preparazione o in attesa di consegna. */
export const linkClosedNotice = (channel: ChannelName) =>
  channel === 'web'
    ? 'Questa conversazione è stata chiusa: la risposta che stavo preparando non viene mostrata. Riapri «Chiedi all\'agente» dal sito.'
    : `Il collegamento di ${channel === 'telegram' ? 'questa chat' : 'questo numero'} è stato chiuso: la risposta che stavo preparando non viene inviata. Per ricollegarl${channel === 'telegram' ? 'a' : 'o'} usa il sito, in ${CHANNEL_WORDS[channel].settings}.`;
export const revokedByOwnerNotice = (channel: ChannelName) =>
  channel === 'web'
    ? 'Questa conversazione è stata chiusa. Riapri «Chiedi all\'agente» dal sito con il tuo account.'
    : `Il titolare ha chiuso il collegamento di ${channel === 'telegram' ? 'questa chat' : 'questo numero'}. Puoi ricollegarl${channel === 'telegram' ? 'a' : 'o'} dal sito con il tuo account, in ${CHANNEL_WORDS[channel].settings}.`;

// ── Media acquisiti (Telegram): la lettura parte dopo la risposta al webhook ──
const MEDIA_WORDS = {
  image: { from: 'Dalla foto', of: 'della foto', got: 'la foto', reading: 'la sto leggendo', verb: 'Leggerla', again: 'non la rileggo', resend: 'rimandamela' },
  document: { from: 'Dal documento', of: 'del documento', got: 'il documento', reading: 'lo sto leggendo', verb: 'Leggerlo', again: 'non lo rileggo', resend: 'rimandamelo' },
  audio: { from: 'Dal vocale', of: 'del vocale', got: 'il vocale', reading: 'lo sto ascoltando', verb: 'Ascoltarlo', again: 'non lo riascolto', resend: 'rimandamelo' },
  // Testo o pulsante ripreso dopo un'interruzione (stesso controllo dei media, vedi `reprocess` in engine.ts).
  message: { from: 'Dal messaggio', of: 'del messaggio', got: 'il messaggio', reading: 'lo sto elaborando', verb: 'Elaborarlo', again: 'non lo rielaboro', resend: 'rimandamelo' },
} as const;
const mediaWords = (kind: string) => MEDIA_WORDS[kind === 'audio' || kind === 'document' || kind === 'image' ? kind : 'message'];

/**
 * Riscontro subito dopo l'acquisizione. Dice che il file è arrivato e che leggerlo NON esegue operazioni del
 * gestionale. Non dice «non registra nulla»: acquisizione, lettura e proposta si salvano già; magazzino, documenti e
 * prezzi cambiano solo con il tap di conferma sul riepilogo.
 */
export const acquiredNotice = (kind: string): string => {
  const w = mediaWords(kind);
  return `Ho ricevuto ${w.got} e ${w.reading}: ti rispondo qui tra poco. ${w.verb} non esegue nessuna operazione: magazzino, documenti e prezzi cambiano solo dopo il tuo tap di conferma sul riepilogo.`;
};
/** Il recupero ha rinunciato (nessun tentativo è arrivato in fondo): nessuna proposta di quel file resta confermabile. */
export const acquiredGiveUpNotice = (kind: string): string => {
  const w = mediaWords(kind);
  return `Non sono riuscito a completare la lettura ${w.of} che mi hai mandato e non ho eseguito nessuna operazione: ${w.resend}.`;
};
/** Un tentativo precedente aveva già prodotto un'operazione confermata (dal sito): rielaborare la duplicherebbe. */
export const acquiredConfirmedNotice = (kind: string): string => {
  const w = mediaWords(kind);
  return `${w.from} che mi hai mandato è già partita un'operazione confermata: ${w.again}, così non si registra due volte. L'esito lo trovi nel sito.`;
};
