// =============================================================================
// modules/portal/access.ts — V7 UX-25: esito dell'apertura di un link del
// portale. PURO (testato): prima ogni errore portava a /portal/expired, anche un
// database irraggiungibile. Ora quattro casi distinti:
//   expired      ⇒ la data del link è passata (firma valida): contatto della
//                  pasticceria + «chiedi un nuovo link»;
//   revoked      ⇒ link sostituito da uno nuovo o fornitore disattivato: idem;
//   invalid      ⇒ link manomesso o incompleto: nessun dato, solo cosa fare;
//   unavailable  ⇒ disservizio (configurazione, database): il link può essere
//                  buono, «Riprova tra poco».
// =============================================================================

import { BusinessRuleError, ConfigurationError, NotFoundError } from '@/lib/errors';
import { PortalTokenError, type VerifiedPortalPayload } from '@/lib/portal-token-error';

export type PortalAccessProblem = 'expired' | 'revoked' | 'invalid' | 'unavailable';

export function classifyPortalError(err: unknown): { problem: PortalAccessProblem; payload: VerifiedPortalPayload | null } {
  if (err instanceof PortalTokenError) {
    return err.reason === 'expired' ? { problem: 'expired', payload: err.payload } : { problem: 'invalid', payload: null };
  }
  // getPortalContext: fornitore assente/disattivato o versione del link superata.
  if (err instanceof NotFoundError || err instanceof BusinessRuleError) return { problem: 'revoked', payload: null };
  if (err instanceof ConfigurationError) return { problem: 'unavailable', payload: null };
  return { problem: 'unavailable', payload: null };
}

export const PORTAL_PROBLEM_COPY: Record<PortalAccessProblem, { title: string; body: string; action: string }> = {
  expired: {
    title: 'Il link è scaduto',
    body: 'Per sicurezza i link al portale durano un periodo limitato. Gli ordini non sono cambiati: chiedi alla pasticceria un link nuovo.',
    action: 'Chiedi un nuovo link',
  },
  revoked: {
    title: 'Questo link non è più attivo',
    body: 'La pasticceria ha generato un link nuovo o ha sospeso l’accesso. Chiedi il link aggiornato.',
    action: 'Chiedi il link aggiornato',
  },
  invalid: {
    title: 'Link non valido',
    body: 'Il link è incompleto o è stato modificato. Riaprilo dall’email della pasticceria, copiandolo per intero.',
    action: 'Riapri il link dall’email',
  },
  unavailable: {
    title: 'Portale momentaneamente non disponibile',
    body: 'Non è un problema del tuo link: il servizio non risponde in questo momento. Riprova tra qualche minuto.',
    action: 'Riprova',
  },
};

/** mailto: con oggetto precompilato; null se la pasticceria non ha un'email valida. */
export function bakeryContactHref(email: string | null | undefined, problem: PortalAccessProblem, supplierName?: string | null): string | null {
  if (!email || !/^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/.test(email)) return null;
  const subject = problem === 'expired' ? 'Link al portale fornitore scaduto' : 'Link al portale fornitore non attivo';
  const body = `Buongiorno, il link al portale ordini non funziona più${supplierName ? ` (fornitore: ${supplierName})` : ''}. Potete inviarmene uno nuovo? Grazie.`;
  return `mailto:${email}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}
