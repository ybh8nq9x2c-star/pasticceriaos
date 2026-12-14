import type { LinkRow, ProposalRow } from './repository';
import { buttonId } from './render';
import type { WebQuestion, WebQuestionRef } from './web-types';

/** La stessa selezione all'apertura e alla risposta, anche oltre gli ultimi 40 scambi. */
export function webQuestion(
  link: Pick<LinkRow, 'id' | 'channel' | 'status' | 'user_id' | 'organization_id'>,
  proposal: Pick<ProposalRow, 'id' | 'user_id' | 'organization_id' | 'link_id' | 'kind' | 'status' | 'pending' | 'revision' | 'expires_at' | 'summary'> | null,
  target: WebQuestionRef,
  now: Date,
): WebQuestion | null {
  if (!proposal || link.channel !== 'web' || link.status !== 'active'
    || proposal.link_id !== link.id || proposal.user_id !== link.user_id || proposal.organization_id !== link.organization_id
    || proposal.id !== target.id || proposal.revision !== target.revision || proposal.status !== 'open'
    || !(Date.parse(proposal.expires_at) > now.getTime()) || !proposal.pending
    || (proposal.kind === 'write' && proposal.pending.field !== 'amend')) return null;

  // Come optionsMessage, ma l'etichetta lunga va a capo sul sito. Mai esporre payload o valori delle opzioni.
  const { id, revision, kind, pending } = proposal;
  const verb = kind === 'choice' ? 'choice' : 'answer';
  const options = Array.isArray(pending.options) ? pending.options : [];
  const buttons = options.slice(0, 3).flatMap((option, i) => typeof option?.label === 'string' && option.label.trim()
    ? [{ id: `${buttonId(id, revision, verb)}:${i}`, title: option.label }] : []);
  if (kind === 'choice' && !buttons.length) return null;
  return {
    id, revision, buttons, acceptsText: kind !== 'choice',
    body: kind === 'write' ? `Cosa vuoi correggere?\n${proposal.summary}` : proposal.summary,
  };
}
