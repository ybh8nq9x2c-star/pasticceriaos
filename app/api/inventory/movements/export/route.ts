// =============================================================================
// GET /api/inventory/movements/export?ingredient=&tipo=&dal=&al= — CSV (V4).
//
// Export della vista movimenti FILTRATA (PB-10: fatti confermati esportabili con
// identificativi e date). Regole:
//  - sessione obbligatoria e workspace pasticceria (il fornitore non ha magazzino);
//  - stessi filtri della pagina, ma validati con lo schema Zod STRETTO: un
//    parametro sconosciuto o non valido è 400, non un export «più largo»;
//  - client di sessione + RLS + filtro organization_id (modules/inventory);
//  - al massimo MOVEMENTS_EXPORT_LIMIT righe; se ce n'erano di più lo dice
//    l'header `X-Export-Truncated` e il nome del file;
//  - escaping RFC 4180 e difesa da formula injection in `lib/csv.ts`;
//  - `no-store`: il contenuto è dato operativo dell'organizzazione.
// =============================================================================

import { businessToday } from '@/lib/business-calendar';
import { NextResponse } from 'next/server';
import { ZodError } from 'zod';
import { requireSession } from '@/modules/identity/service';
import { getAccountType } from '@/modules/identity/workspace';
import { exportMovements } from '@/modules/inventory/service';
import { movementTypeLabel } from '@/modules/inventory/answer';
import { AuthError } from '@/lib/errors';
import { toCsv } from '@/lib/csv';

export const dynamic = 'force-dynamic';

const HEADER = [
  'movimento_id', 'data_ora_utc', 'tipo', 'tipo_descrizione', 'ingrediente_id', 'ingrediente',
  'quantita', 'unita', 'riferimento_tipo', 'riferimento_id', 'note',
] as const;

function plain(status: number, message: string) {
  return new NextResponse(message, {
    status,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

export async function GET(req: Request) {
  // Le due verifiche usano i cookie della richiesta. La sessione ha la precedenza anche se falliscono entrambe.
  const [session, account] = await Promise.allSettled([requireSession(), getAccountType()]);
  if (session.status === 'rejected' && session.reason instanceof AuthError) {
    return plain(401, 'Accedi per scaricare i movimenti.');
  }
  if (session.status === 'rejected' || account.status === 'rejected') {
    return plain(500, 'Verifica dell’accesso non riuscita. Riprova tra poco.');
  }
  if (account.value !== 'customer') {
    return plain(403, 'L\'export dei movimenti è disponibile solo per le pasticcerie.');
  }

  // Parametri vuoti di un form GET («tipo=») = filtro assente.
  const params: Record<string, string> = {};
  for (const [k, v] of new URL(req.url).searchParams) {
    if (v !== '') params[k] = v;
  }

  let result: Awaited<ReturnType<typeof exportMovements>>;
  try {
    result = await exportMovements(params);
  } catch (err) {
    if (err instanceof ZodError) {
      return plain(400, `Filtro non valido: ${err.issues.map((i) => i.message).join('; ')}`);
    }
    if (err instanceof AuthError) return plain(401, 'Accedi per scaricare i movimenti.');
    return plain(500, 'Export non riuscito: riprova tra poco.');
  }

  const csv = toCsv(
    HEADER,
    result.rows.map((m) => [
      m.id,
      new Date(m.createdAt).toISOString(),
      m.movementType,
      movementTypeLabel(m.movementType),
      m.ingredientProductId,
      m.ingredientName,
      Number(m.quantityDelta),
      m.unit,
      m.referenceType,
      m.referenceId,
      m.notes,
    ]),
  );

  const f = result.filter;
  const stamp = [f.dal ?? 'inizio', f.al ?? businessToday()].join('_');
  const filename = `movimenti_${stamp}${f.tipo ? `_${f.tipo}` : ''}${result.truncated ? '_PARZIALE' : ''}.csv`;

  return new NextResponse(csv, {
    status: 200,
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'X-Export-Rows': String(result.rows.length),
      'X-Export-Truncated': result.truncated ? 'true' : 'false',
    },
  });
}
