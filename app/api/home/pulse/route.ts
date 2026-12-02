// =============================================================================
// GET /api/home/pulse — impronta della giornata per la pasticceria della
// sessione (modules/reporting getHomePulse). Non restituisce dati: solo un hash
// che cambia quando cambiano piano, ricevimenti aperti, ordini aperti o prezzi.
// La home aperta lo interroga per rileggersi da sola (components/today/HomeLive).
// Sessione obbligatoria (middleware + requireOrgId); l'organizzazione è quella
// della sessione, mai un parametro.
// =============================================================================

import { NextResponse } from 'next/server';
import { romeToday } from '@/modules/inventory/answer';
import { getHomePulse } from '@/modules/reporting/service';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const pulse = await getHomePulse(romeToday(new Date()));
    return NextResponse.json({ pulse }, { headers: { 'cache-control': 'no-store' } });
  } catch {
    return NextResponse.json({ pulse: null }, { status: 503, headers: { 'cache-control': 'no-store' } });
  }
}
