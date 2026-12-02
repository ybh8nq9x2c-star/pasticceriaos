// =============================================================================
// modules/whatsapp/render.ts — testi dei messaggi. PURO.
// I riepiloghi nascono da questi template alimentati con i valori che andranno
// al servizio di dominio: nessun testo libero di un modello.
// =============================================================================
import type { OutMessage } from './meta';

export const buttonId = (proposalId: string, revision: number, verb: string) => `p:${proposalId}:${revision}:${verb}`;

export function parseButtonId(id: string): { proposalId: string; revision: number; verb: string; index: number | null } | null {
  const m = /^p:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):(\d{1,6}):(confirm|fix|cancel|choice|answer)(?::(\d{1,2}))?$/u.exec(id);
  if (!m) return null;
  return { proposalId: m[1], revision: Number(m[2]), verb: m[3], index: m[4] === undefined ? null : Number(m[4]) };
}

export function summaryText(title: string, lines: readonly string[], notes: readonly string[] = []): string {
  return [`*${title}*`, ...lines, ...notes.map((n) => `_${n}_`)].join('\n');
}

export function proposalMessage(args: {
  proposalId: string; revision: number; title: string; lines: readonly string[]; notes?: readonly string[]; confirmLabel: string; canFix: boolean;
}): OutMessage {
  // «Annulla» come seconda scelta è ambiguo quando la conferma è già un annullamento.
  const cancel = /^annulla/iu.test(args.confirmLabel) ? 'Lascia stare' : 'Annulla';
  return {
    type: 'buttons',
    body: summaryText(args.title, args.lines, args.notes),
    buttons: [
      { id: buttonId(args.proposalId, args.revision, 'confirm'), title: args.confirmLabel },
      ...(args.canFix ? [{ id: buttonId(args.proposalId, args.revision, 'fix'), title: 'Correggi' }] : []),
      { id: buttonId(args.proposalId, args.revision, 'cancel'), title: cancel },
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
  'Non ho capito cosa fare. Da qui puoi, ad esempio:',
  '• «domani 40 brioche e 2 infornate di crostata»',
  '• «ho sfornato 24 cornetti»',
  '• «quanto burro mi resta?»',
  '• «prepara l\'ordine per Bianchi, 10 kg di burro»',
  '• «sono arrivati 8 kg di burro»',
  '• «ho contato 8 kg di mandorle»',
  '• una foto del DDT, un vocale, una ricetta da importare',
].join('\n');

export const UNLINKED = 'Questo numero non è collegato a BakeryOs. Il titolare può collegarlo dal sito, in Impostazioni → WhatsApp.';
