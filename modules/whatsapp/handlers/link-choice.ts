// La domanda sui collegamenti incerti fra righe di un documento e ingredienti (094). Un collegamento è
// una SCELTA di chi scrive: qui si mostrano i candidati e il motivo, mai si sceglie per somiglianza.
// Le decisioni equivalenti si raggruppano in una domanda sola; «Scelgo riga per riga» le apre una per
// volta. Ogni opzione porta il payload completo della proposta: la scelta resta nella bozza.
import type { LinkProposal } from '@/modules/goods-receipts/item-links';
import type { PreviewResult } from '../contract';

export interface UndecidedLink { i: number; proposal: Extract<LinkProposal, { kind: 'ambiguous' }> }

export interface LinkWording<Link> {
  /** Il valore che dice «nessuno dei candidati» (prodotto nuovo, oppure nessun collegamento). */
  none: Link;
  existing: (productId: string) => Link;
  /** Pulsante «nessuno» per una riga sola e per tutte insieme (≤ 20 caratteri). */
  noneOne: string; noneAll: string;
  /** Domanda per una riga: con e senza candidati. */
  askOne: (hasCandidates: boolean) => string;
  /** Riga in più sotto la domanda di una riga (es. come collegarla a un altro ingrediente). */
  hintOne?: (row: number) => string;
  /** Chiusura della domanda raggruppata. */
  askAll: string;
}

interface Line { description: string; code?: string | null }
export const lineHead = (i: number, l: Line) => `${i + 1}. ${l.description}${l.code ? ` [${l.code}]` : ''}`;

export function chooseLinks<Link, L extends Line, P extends { lines: L[]; links?: 'each' | null }>(
  payload: P, undecided: readonly UndecidedLink[], wording: LinkWording<Link>,
): Extract<PreviewResult<never>, { kind: 'choose' }> {
  const withLink = (index: number, link: Link): P => ({ ...payload, lines: payload.lines.map((l, i) => (i === index ? { ...l, link } : l)) });
  if (undecided.length === 1 || payload.links === 'each') {
    const { i, proposal } = undecided[0];
    const candidates = proposal.candidates.slice(0, 2);
    return {
      kind: 'choose',
      question: [
        `Riga ${lineHead(i, payload.lines[i])}: ${proposal.reason}.`,
        wording.askOne(candidates.length > 0),
        ...(wording.hintOne ? [wording.hintOne(i + 1)] : []),
        ...(undecided.length > 1 ? [`Poi restano ${undecided.length - 1} righe da decidere.`] : []),
      ].join('\n'),
      options: [
        ...candidates.map((c) => ({ label: c.name.slice(0, 20), payload: withLink(i, wording.existing(c.id)) as Record<string, unknown> })),
        { label: wording.noneOne, payload: withLink(i, wording.none) as Record<string, unknown> },
      ],
    };
  }
  const allHaveCandidate = undecided.every((u) => u.proposal.candidates.length > 0);
  const all = (pick: (u: UndecidedLink) => Link): P => ({
    ...payload, lines: payload.lines.map((l, i) => { const u = undecided.find((x) => x.i === i); return u ? { ...l, link: pick(u) } : l; }),
  });
  return {
    kind: 'choose',
    question: [
      `${undecided.length} righe somigliano a ingredienti che hai già, ma non è detto che siano lo stesso prodotto:`,
      ...undecided.slice(0, 10).map((u) => `${lineHead(u.i, payload.lines[u.i])} → ${u.proposal.candidates[0] ? `«${u.proposal.candidates[0].name}»?` : 'nessun candidato'} (${u.proposal.reason})`),
      ...(undecided.length > 10 ? [`…e altre ${undecided.length - 10}`] : []),
      wording.askAll,
    ].join('\n'),
    options: [
      { label: wording.noneAll, payload: all(() => wording.none) as Record<string, unknown> },
      ...(allHaveCandidate ? [{ label: 'Uso quelli indicati', payload: all((u) => wording.existing(u.proposal.candidates[0].id)) as Record<string, unknown> }] : []),
      { label: 'Scelgo riga per riga', payload: { ...payload, links: 'each' as const } as Record<string, unknown> },
    ],
  };
}
