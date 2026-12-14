import { addDays, businessToday } from '@/lib/business-calendar';
import { AuthError, BusinessRuleError } from '@/lib/errors';
import { requireSession } from '@/modules/identity/service';
import { getSalesDaily } from './analytics';
import { readCounterAvailability } from './counter-service';
import { comparableDays, estimateDemand } from './demand-model';
import { demandInput, observationInput } from './demand-schemas';
import { readDemandContext, readObservationRecipes, readObservations, recordDemandObservation } from './demand-repository';

export type DemandRow = ReturnType<typeof estimateDemand>;
export interface DemandAnalytics {
  from: string; to: string; targetDay: string; rows: DemandRow[]; warnings: string[]; eligible: number;
}

/** Stessa lettura per sito, Telegram e agente web. Nessun aggiornamento dello storico in lettura. */
export async function getDemandAnalytics(from: string, to: string, targetDay: string): Promise<DemandAnalytics> {
  const session = await requireSession();
  const today = businessToday();
  demandInput(today).parse({ from, to, targetDay });
  const [context, salesDays, counter] = await Promise.all([
    readDemandContext(from, to, targetDay),
    getSalesDaily(from, to),
    targetDay === today ? readCounterAvailability(today) : null,
  ]);
  if (context.today !== today) throw new BusinessRuleError('La giornata è cambiata. Rileggi le previsioni.');
  const stock = new Map(counter?.products.map(p => [p.recipeId, p]));
  const warnings: string[] = [];
  const verifiedPeriod = salesDays.length > 0 && salesDays.every(d => d.coverage === 'complete' && d.unitsUnlinked === 0);
  if (!verifiedPeriod) warnings.push('Il venduto comprende le sole righe registrate. Senza conferma di tutte le casse e di tutti gli articoli, il trattino indica un dato incerto.');
  if (context.unlinkedProducts) warnings.push(`Prodotti venduti senza ricetta nel periodo (${context.unlinkedProducts}).`);
  if (context.unlinkedBookings) warnings.push('Ci sono prenotazioni ancora da collegare a una ricetta.');
  if (targetDay !== today) warnings.push('I pezzi rimasti oggi non sono conteggiati per i prossimi giorni.');
  // Il metodo ponderato rimane visibile come confronto. Può guidare le dosi solo
  // nelle pasticcerie che hanno già verificato anche gli esiti operativi del pilota.
  const weightedApproved = (process.env.BAKERYOS_DEMAND_VALIDATED_ORGS ?? '').split(',').map(id => id.trim()).includes(session.organizationId);
  const days = comparableDays(today, targetDay);
  const rows = context.products.map(product => {
    const current = stock.get(product.recipeId);
    const available = targetDay !== today
      ? (product.posted ? null : 0)
      : counter?.stockKnown && counter.pickupsKnown && current && !current.unverifiedDeliveries && current.onHand >= 0
        ? current.onHand : null;
    const row = estimateDemand(product, today, targetDay, available, context.unlinkedBookings, weightedApproved, days);
    if (!verifiedPeriod && row.sold === 0) row.sold = null;
    return row;
  });
  rows.sort((a, b) => Number(!!b.pickupShortage) - Number(!!a.pickupShortage)
    || (a.firstPickup ?? '99').localeCompare(b.firstPickup ?? '99')
    || (b.extraPieces ?? -1) - (a.extraPieces ?? -1)
    || (b.sold ?? -1) - (a.sold ?? -1) || a.name.localeCompare(b.name, 'it'));
  return { from, to, targetDay, rows, warnings, eligible: rows.filter(r => r.forecast !== null).length };
}

export async function getObservationRecipes() {
  const session = await requireSession();
  if (session.role !== 'owner' && session.role !== 'baker') return null;
  const today = businessToday();
  const [recipes, observations] = await Promise.all([
    readObservationRecipes(session.organizationId), readObservations(session.organizationId, addDays(today, -7), addDays(today, 31)),
  ]);
  const recorded: Record<string, string> = {};
  for (const o of observations) recorded[o.business_day + ':' + o.recipe_id] ??= o.state;
  return { today, recipes, recorded };
}

export async function saveObservation(raw: unknown) {
  const session = await requireSession();
  if (session.role !== 'owner' && session.role !== 'baker') throw new AuthError('Non puoi confermare il turno.');
  return recordDemandObservation(observationInput.parse(raw));
}
