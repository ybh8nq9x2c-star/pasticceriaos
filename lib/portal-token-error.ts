// =============================================================================
// lib/portal-token-error.ts — V7 UX-25: perché un link del portale non apre.
// Puro (niente server-only) per poterlo classificare e testare.
//   malformed / signature / scope / payload ⇒ link non valido (manomesso o
//     copiato male): non si mostra nessun dato, nemmeno il nome della pasticceria;
//   expired ⇒ la FIRMA è valida, solo la data è passata: il payload è
//     attendibile e si può indicare chi contattare.
// =============================================================================

export type PortalTokenFailure = 'malformed' | 'signature' | 'scope' | 'payload' | 'expired';

export interface VerifiedPortalPayload {
  supplierId: string;
  organizationId: string;
  tokenVersion: number;
}

export class PortalTokenError extends Error {
  readonly reason: PortalTokenFailure;
  /** Solo per `expired`: firma verificata, identità attendibile. */
  readonly payload: VerifiedPortalPayload | null;
  constructor(reason: PortalTokenFailure, message: string, payload: VerifiedPortalPayload | null = null) {
    super(message);
    this.name = 'PortalTokenError';
    this.reason = reason;
    this.payload = reason === 'expired' ? payload : null;
  }
}
