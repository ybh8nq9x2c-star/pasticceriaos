// =============================================================================
// modules/sales/counter-service.ts — la vendita rapida del Banco con i pezzi liberi.
//
// Stesso write-path di ogni vendita manuale (ingestSale → ingest_sale, idempotente per chiave): qui si
// aggiunge solo la RILETTURA sul server prima di scrivere. Ordine dei controlli:
//   1. chiave già registrata → è un secondo tocco o un ritentativo: si risponde con quella vendita, senza avviso;
//   2. registro del banco e ritiri di oggi riletti adesso (non quelli della pagina);
//   3. carrello oltre i pezzi liberi, o una fonte non letta → «serve conferma», niente scrittura;
//   4. «Vendi comunque» vale solo per la situazione vista: se è cambiata, l'avviso torna con i numeri nuovi.
// La rilettura copre la pagina rimasta aperta mentre un'altra cassa vendeva. Due vendite nello stesso istante
// possono ancora passare entrambe il controllo: l'avviso è un aiuto alla decisione, il saldo resta quello del
// registro (ogni vendita è un movimento). Un blocco vero chiederebbe una RPC con lock, cioè una migrazione.
// =============================================================================

import { AuthError } from '@/lib/errors';
import { todayISODate } from '@/lib/utils';
import { requireSession } from '@/modules/identity/service';
import { getPickupSummary } from '@/modules/customers/service';
import { getTodayFinishedGoodsTheoreticalSummary } from '@/modules/reporting/service';
import { availabilityFromReads, checkCounterSale, overrideNote, type CounterAvailability, type CounterSaleCheck } from './counter-availability';
import { counterSaleSchema } from './schemas';
import { ingestSale } from './service';
import * as repo from './repository';
import type { IngestSummary } from './types';

/** Registro del banco e ritiri di oggi, letti adesso con la sessione (RLS). Una lettura fallita resta «non letta». */
export async function readCounterAvailability(): Promise<CounterAvailability> {
  const [goods, pickups] = await Promise.allSettled([getTodayFinishedGoodsTheoreticalSummary(), getPickupSummary(todayISODate())]);
  return availabilityFromReads(
    goods.status === 'fulfilled' ? goods.value : null,
    pickups.status === 'fulfilled' ? pickups.value.orders : null,
  );
}

export type CounterSaleResult =
  | { kind: 'recorded'; saleId: string; replayed: boolean; overridden: boolean; summary: IngestSummary | null }
  | { kind: 'confirm'; check: CounterSaleCheck; changed: boolean };

/**
 * Traccia per misurare l'intervento (nessun nome, nessun dato del cliente): un avviso mostrato, una vendita
 * confermata con «Vendi comunque», una vendita registrata. Un avviso senza «vendi_comunque» con la stessa chiave
 * è una decisione cambiata.
 */
function trace(step: 'avviso' | 'vendi_comunque' | 'vendita', key: string, check: CounterSaleCheck) {
  const sum = (xs: (number | null)[]) => xs.reduce<number>((a, b) => a + (b ?? 0), 0);
  console.info(JSON.stringify({
    evt: 'banco.liberi', step, key,
    pezzi: sum(check.lines.map((l) => l.quantity)),
    oltre: sum(check.lines.map((l) => l.over)),
    mancanti_dopo: sum(check.lines.map((l) => l.missingAfter)),
    fonti: check.stockKnown && check.pickupsKnown ? 'lette' : 'non_lette',
  }));
}

export async function recordCounterSale(raw: unknown): Promise<CounterSaleResult> {
  const session = await requireSession();
  if (session.role === 'viewer') throw new AuthError('Non hai i permessi per registrare vendite.');
  const input = counterSaleSchema.parse(raw);

  const existing = await repo.findSaleIdByExternal(session.organizationId, 'manual', input.externalSaleId);
  if (existing) return { kind: 'recorded', saleId: existing, replayed: true, overridden: false, summary: null };

  const check = checkCounterSale(await readCounterAvailability(), input.lines);
  if (check.needsConfirm && input.confirmed !== check.fingerprint) {
    trace('avviso', input.externalSaleId, check);
    return { kind: 'confirm', check, changed: input.confirmed !== undefined };
  }

  const summary = await ingestSale('manual', {
    externalSaleId: input.externalSaleId,
    source: 'manual',
    notes: check.needsConfirm ? `Vendita al banco. ${overrideNote(check)}` : 'Vendita al banco',
    lines: input.lines.map((l) => ({ externalProductRef: l.name, productName: l.name, recipeId: l.recipeId, quantity: l.quantity })),
  });
  trace(check.needsConfirm ? 'vendi_comunque' : 'vendita', input.externalSaleId, check);
  return { kind: 'recorded', saleId: summary.saleId, replayed: false, overridden: check.needsConfirm, summary };
}
