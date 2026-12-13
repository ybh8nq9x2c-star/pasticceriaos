import { createHash } from 'node:crypto';
import { requireSession } from '@/modules/identity/service';
import { myPulse } from '@/modules/whatsapp/work-service';
import * as repo from './repository';

/**
 * Impronta della home del giorno per l'organizzazione corrente. Non contiene
 * dati: solo un hash che cambia quando cambiano piano, ricevimenti aperti,
 * ordini aperti o prezzi. Serve alla home già aperta per rileggersi da sola.
 */
export async function getHomePulse(today: string): Promise<string> {
  const { organizationId: orgId, userId, role } = await requireSession();
  const [rows, proposals] = await Promise.all([repo.getTodayPulseRows(orgId, today), myPulse().catch(() => null)]);
  return createHash('sha256').update(JSON.stringify([orgId, userId, role, today, rows, proposals])).digest('hex').slice(0, 24);
}
