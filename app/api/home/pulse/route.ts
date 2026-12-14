// =============================================================================
// GET /api/home/pulse — impronta della giornata per la pasticceria della
// sessione (modules/reporting getHomePulse). Non restituisce dati: solo un hash
// che cambia quando cambia una delle fonti della home (elenco in
// modules/reporting/repository.ts getTodayPulseRows).
// La home aperta lo interroga per rileggersi da sola (components/today/HomeLive).
// Sessione obbligatoria (middleware + requireOrgId); l'organizzazione è quella
// della sessione, mai un parametro.
//   200 { pulse }           impronta calcolata
//   401 { pulse: null }     rifiuto esplicito: il server Auth non riconosce la sessione, o
//                           l'appartenenza non c'è più (revoca). La home, dopo due segnali di
//                           fila, rilegge: decide il guard del layout (login o pagina di accesso)
//   503 { pulse: null }     una fonte (Auth compreso) non ha risposto: la home resta com'è e riprova
// =============================================================================

import { NextResponse } from 'next/server';
import { AuthError } from '@/lib/errors';
import { createClient } from '@/lib/supabase/server';
import { romeToday } from '@/modules/inventory/answer';
import { getHomePulse } from '@/modules/reporting/pulse-service';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    const pulse = await getHomePulse(romeToday(new Date()), { decisions: new URL(request.url).searchParams.get('coda') === 'oggi' });
    return NextResponse.json({ pulse }, { headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    const status = error instanceof AuthError && (await explicitlyRejected()) ? 401 : 503;
    return NextResponse.json({ pulse: null }, { status, headers: { 'cache-control': 'no-store' } });
  }
}

/**
 * Solo nel ramo d'errore: distingue un rifiuto (Auth risponde 401/403, oppure l'utente è valido ma
 * senza appartenenza) da un guasto (rete, 5xx, timeout), che non deve far uscire nessuno.
 */
async function explicitlyRejected(): Promise<boolean> {
  try {
    const supabase = await createClient();
    const { error } = await supabase.auth.getUser();
    if (error) return error.status === 401 || error.status === 403;
    return true; // Auth risponde: utente assente, oppure presente e senza appartenenza (revoca)
  } catch {
    return false;
  }
}
