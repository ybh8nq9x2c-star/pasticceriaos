import type { WorkDraftKind } from './schemas';

/** Bozza sul server (ADR 011). La UI dice «da te» / «da un altro utente»: niente nomi (D1 = A). */
export interface WorkDraft {
  id: string;
  kind: WorkDraftKind;
  ownerId: string;
  payload: unknown;
  openRow: string | null;
  requestKey: string | null;
  createdAt: string;
  updatedAt: string;
}
