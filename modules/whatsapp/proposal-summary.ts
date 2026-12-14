import { needsOriginalFile } from './site-link';

interface Entry {
  kind: string;
  status: string;
  pending: unknown;
  action_id: string;
  source_event_id: string | null;
}

/** Una riga per proposta valida del membro. Gli allegati e gli esiti incerti
 * richiedono attenzione ma non si possono confermare da questa pagina. */
export function proposalSummary(entries: readonly Entry[], canWrite: boolean) {
  let ready = 0, checking = 0, original = 0;
  for (const row of entries) {
    if (row.kind !== 'write' || row.pending) continue;
    if (row.status === 'applying') checking++;
    else if (row.status === 'open' && needsOriginalFile(row.action_id, !!row.source_event_id)) original++;
    else if (row.status === 'open' && canWrite) ready++;
  }
  return { ready, checking, original };
}
