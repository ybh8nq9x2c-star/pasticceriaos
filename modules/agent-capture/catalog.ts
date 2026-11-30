import 'server-only';

import { createAdminClient } from '@/lib/supabase/admin';
import type { Candidate } from './contract';

// Le prenotazioni web prendono i prodotti dalle ricette attive. Il segreto
// Telegram e l'allowlist sono il confine del canale senza sessione utente.
export async function readPilotCatalog(organizationId: string): Promise<Candidate[] | null> {
  try {
    const db = createAdminClient();
    const pageSize = 500;
    const products: Candidate[] = [];
    const signal = AbortSignal.timeout(8_000);
    for (let offset = 0; ; offset += pageSize) {
      const { data, error } = await db.from('recipes')
        .select('id, name')
        .eq('organization_id', organizationId)
        .eq('is_active', true)
        .order('id')
        .range(offset, offset + pageSize - 1)
        .abortSignal(signal);
      if (error || !data) return null;
      products.push(...data);
      if (data.length < pageSize) return products;
    }
  } catch {
    return null;
  }
}
