// =============================================================================
// modules/activity/types.ts — feed «Attività» (UX-21) sopra la tabella
// `notifications` (032): conferme e segnalazioni dal portale, documenti
// allegati, avvisi scadenze lotti, anomalie della riconciliazione notturna.
// =============================================================================

export type ActivityKind = 'info' | 'warn' | 'error';

export interface ActivityItem {
  id: string;
  kind: ActivityKind;
  title: string;
  message: string | null;
  /** Link profondo all'oggetto (ordine, documento, coda lotti). */
  href: string | null;
  read: boolean;
  createdAt: string;
}

/** ADR 005: ultima riconciliazione notturna, anomalie della sola org corrente. */
export interface NightlyCheck {
  ranAt: string;
  orgAnomalies: number;
}
