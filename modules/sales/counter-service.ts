// =============================================================================
// modules/sales/counter-service.ts — la vendita rapida del Banco con i pezzi liberi.
//
// Stesso write-path di ogni vendita manuale (ingestSale → ingest_sale, idempotente per chiave): qui si
// aggiunge solo la RILETTURA sul server prima di scrivere. Ordine dei controlli:
//   1. chiave già registrata → è un secondo tocco o un ritentativo: si risponde con quella vendita, senza avviso;
//   2. giornata di Roma: se la pagina ne mostrava un'altra, si rilegge la pagina e non si scrive;
//   2b. registro del banco, ritiri e vendite rapide di oggi riletti adesso (non quelli della pagina);
//   3. carrello oltre i pezzi liberi, o una fonte non letta → «serve conferma», niente scrittura;
//   4. «Vendi comunque» vale solo per l'avviso visto (numeri, fascia, cliente): se cambia, torna con il testo nuovo.
// La rilettura copre la pagina rimasta aperta mentre un'altra cassa vendeva. Due vendite nello stesso istante
// possono ancora passare entrambe il controllo: l'avviso è un aiuto alla decisione, il saldo resta quello del
// registro (ogni vendita è un movimento). Un blocco vero chiederebbe una RPC con lock, cioè una migrazione.
// =============================================================================

import { createHash } from 'node:crypto';
import { piecePrice } from './amounts';
import { AuthError, BusinessRuleError } from '@/lib/errors';
import { requireOrgId, requireSession } from '@/modules/identity/service';
import { getPickupSummary } from '@/modules/customers/service';
import type { CustomerOrder } from '@/modules/customers/types';
import { romeDayStartIso } from '@/modules/inventory/answer';
import { getFinishedGoodsTheoretical } from '@/modules/reporting/service';
import { availabilityFromReads, checkCounterSale, decisionBasis, overrideNote, type CartLine, type CounterAvailability, type CounterSaleCheck } from './counter-availability';
import { romeToday } from './period';
import { counterSaleSchema, chatSaleSchema } from './schemas';
import { manualSaleAdapter } from './adapters';
import { ingestCanonicalSale, ingestSale } from './service';
import * as repo from './repository';
import type { IngestSummary } from './types';

/**
 * La giornata del laboratorio è quella di ROMA, la stessa per la pagina, il registro (vista 063), i ritiri e il
 * controllo sul server: subito dopo la mezzanotte italiana il server (UTC) è ancora al giorno prima.
 */
export const counterDay = (now: Date = new Date()): string => romeToday(now);

/** Vendite al passaggio e vendite associate ai ritiri di oggi, per ricetta. */
export async function getQuickSoldToday(day: string) {
  const orgId = await requireOrgId();
  return repo.listQuickSalePiecesSince(orgId, romeDayStartIso(day), day);
}

/** Registro del banco, ritiri e vendite rapide della giornata, letti adesso con la sessione (RLS). Una lettura fallita resta «non letta». */
export async function readCounterSnapshot(day: string, orders?: readonly CustomerOrder[]) {
  const [goods, pickups, quick] = await Promise.allSettled([getFinishedGoodsTheoretical(day), orders ? { orders } : getPickupSummary(day), getQuickSoldToday(day)]);
  const stock = goods.status === 'fulfilled' ? goods.value : null;
  const availability = availabilityFromReads(
    stock,
    pickups.status === 'fulfilled' ? pickups.value.orders : null,
    quick.status === 'fulfilled' ? quick.value : null,
  );
  return { stock, availability };
}

export async function readCounterAvailability(day: string, orders?: readonly CustomerOrder[]): Promise<CounterAvailability> {
  return (await readCounterSnapshot(day, orders)).availability;
}

export type CounterSaleResult =
  | { kind: 'recorded'; saleId: string; replayed: boolean; overridden: boolean; summary: IngestSummary | null }
  | { kind: 'confirm'; check: CounterSaleCheck; fingerprint: string; changed: boolean }
  | { kind: 'day_changed'; day: string };

/**
 * Traccia per misurare l'intervento (nessun nome, nessun dato del cliente): un avviso mostrato, una vendita
 * confermata con «Vendi comunque», una vendita registrata. Dai log si contano gli «avvisi senza successiva
 * conferma» (chiave con «avviso» e senza «vendi_comunque»): da soli NON dimostrano che l'operatore abbia cambiato
 * decisione (può aver chiuso la pagina, o venduto dalla cassa).
 */
function trace(step: 'avviso' | 'vendi_comunque' | 'vendita', key: string, check: CounterSaleCheck) {
  const sum = (xs: (number | null)[]) => xs.reduce<number>((a, b) => a + (b ?? 0), 0);
  console.info(JSON.stringify({
    evt: 'banco.liberi', step, key: createHash('sha256').update(key).digest('hex'),
    pezzi: sum(check.lines.map((l) => l.quantity)),
    oltre: sum(check.lines.map((l) => l.over)),
    mancanti_dopo: sum(check.lines.map((l) => l.missingAfter)),
    liberi_incerti: check.lines.some((l) => l.uncertain && (l.over ?? 0) > 0),
    fonti: check.stockKnown && check.pickupsKnown ? 'lette' : 'non_lette',
  }));
}

export async function getCounterPrices(ids: string[]) {
  // Un catalogo grande si legge a pagine, senza spedire migliaia di UUID nella URL.
  const rows = await repo.readCounterPrices(await requireOrgId(), ids.length <= 100 ? ids : undefined);
  return new Map(rows.map(r => [r.id, piecePrice(r.sell_price_per_portion, r.base_portions, r.yield_quantity, r.yield_unit)]));
}

export function counterSaleDecision(availability: CounterAvailability, lines: readonly CartLine[], day: string) {
  const check = checkCounterSale(availability, lines);
  const fingerprint = createHash('sha256').update(decisionBasis(check, day)).digest('hex');
  return { check, fingerprint };
}

/** Vendita libera, anche per nome o codice. La scrittura usa esattamente i collegamenti verificati. */
export async function recordManualSale(raw: unknown, confirmed?: string) {
  const session = await requireSession();
  if (session.role === 'viewer') throw new AuthError('Non hai i permessi per registrare vendite.');
  const sale = manualSaleAdapter.toCanonical(raw);
  if (sale.source !== 'manual') throw new BusinessRuleError('La vendita deve essere manuale.');
  const day = counterDay();
  const [existing, resolved, availability] = await Promise.all([
    repo.findSaleIdByExternal(session.organizationId, sale.source, sale.externalSaleId),
    repo.resolveRecipeIds(session.organizationId, sale.source, sale.lines),
    readCounterAvailability(day),
  ]);
  if (existing) return { kind: 'replay' as const, saleId: existing };
  const cart = sale.lines.flatMap((l, index) => {
    const recipeId = resolved.get(index);
    if (!recipeId) return [];
    const name = availability.products.find(p => p.recipeId === recipeId)?.name ?? l.productName;
    return [{ recipeId, name, quantity: l.quantity }];
  });
  const { check, fingerprint } = counterSaleDecision(availability, cart, day);
  if (check.needsConfirm && confirmed !== fingerprint) {
    trace('avviso', sale.externalSaleId, check);
    return { kind: 'confirm' as const, check, fingerprint, changed: confirmed !== undefined };
  }
  if (check.needsConfirm) sale.notes = [sale.notes, overrideNote(check)].filter(Boolean).join(' ');
  const summary = await ingestCanonicalSale(session.organizationId, sale, { resolved });
  trace(check.needsConfirm ? 'vendi_comunque' : 'vendita', sale.externalSaleId, check);
  return { kind: 'recorded' as const, summary };
}

export async function recordCounterSale(raw: unknown, channel: 'quick' | 'chat' = 'quick'): Promise<CounterSaleResult> {
  const session = await requireSession();
  if (session.role === 'viewer') throw new AuthError('Non hai i permessi per registrare vendite.');
  const input = (channel === 'chat' ? chatSaleSchema : counterSaleSchema).parse(raw);

  // La ricerca della chiave e la rilettura di banco e ritiri partono insieme (un giro di rete in meno prima
  // della scrittura); l'ordine delle DECISIONI resta quello di prima. La rilettura non scrive nulla e non
  // fallisce mai (una fonte non letta resta «non letta»): se poi non serve, si scarta.
  const day = counterDay();
  const dayChanged = input.day !== undefined && input.day !== day;
  const [existing, availability] = await Promise.all([
    repo.findSaleIdByExternal(session.organizationId, 'manual', input.externalSaleId),
    dayChanged ? null : readCounterAvailability(day),
  ]);

  // Prima di tutto: un ritentativo (anche a cavallo della mezzanotte) resta la stessa vendita.
  if (existing) return { kind: 'recorded', saleId: existing, replayed: true, overridden: false, summary: null };

  // Pagina rimasta aperta al cambio di data: mostrava i ritiri di ieri. Si rilegge, non si scrive.
  if (dayChanged || !availability) return { kind: 'day_changed', day };

  const { check, fingerprint } = counterSaleDecision(availability, input.lines, day);
  if (check.needsConfirm && input.confirmed !== fingerprint) {
    trace('avviso', input.externalSaleId, check);
    return { kind: 'confirm', check, fingerprint, changed: input.confirmed !== undefined };
  }

  const prices = await getCounterPrices(input.lines.map(l => l.recipeId));
  const pricedLines = input.lines.map(l => {
    if (!prices.has(l.recipeId)) throw new BusinessRuleError('Prodotto non disponibile. Ricarica il banco.');
    const current = prices.get(l.recipeId) ?? null;
    if (l.shownPrice !== undefined && l.shownPrice !== current) {
      throw new BusinessRuleError('Il prezzo è cambiato. Ricarica il banco e controlla il totale.');
    }
    const unitPrice = l.enteredPrice ?? current;
    return { externalProductRef: l.name, productName: l.name, recipeId: l.recipeId, quantity: l.quantity, unitPrice };
  });
  const summary = await ingestSale('manual', {
    externalSaleId: input.externalSaleId,
    source: 'manual',
    notes: check.needsConfirm ? `Vendita al banco. ${overrideNote(check)}` : 'Vendita al banco',
    lines: pricedLines,
  });
  trace(check.needsConfirm ? 'vendi_comunque' : 'vendita', input.externalSaleId, check);
  return { kind: 'recorded', saleId: summary.saleId, replayed: false, overridden: check.needsConfirm, summary };
}
