import { expect, it } from 'vitest';
import { proposalSummary } from '../proposal-summary';

const sale = { kind: 'write', action_id: 'sales.quick', status: 'open', pending: null, source_event_id: 'event' };
const file = { ...sale, action_id: 'receipts.receive_document' };
it('conta solo le scritture davvero pronte, distinguendo gli allegati che restano in chat', () => {
  expect(proposalSummary([
    sale, file, { ...file, source_event_id: null }, { ...sale, status: 'applying' },
    { ...sale, pending: { field: 'amend' } }, { ...sale, status: 'applied' }, { ...sale, kind: 'choice' },
  ], true)).toEqual({ ready: 2, original: 1, checking: 1 });
});
it('mantiene separati esiti e documenti anche in sola lettura', () => {
  expect(proposalSummary([sale, file, { ...file, status: 'applying' }], false)).toEqual({ ready: 0, original: 1, checking: 1 });
});
