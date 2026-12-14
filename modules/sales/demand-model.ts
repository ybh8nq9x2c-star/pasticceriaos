import { addDays } from '@/lib/business-calendar';
import { doseSum } from '@/modules/production/doses';
import { daysBetween } from './coverage';
import type { DemandProduct, DemandSample } from './demand-schemas';

type Day = { day: string; knownOn: string; quantity: number };
type Method = { kind: 'last' | 'median' | 'mean' | 'weighted'; size: number; half?: number; label: string };
const references: Method[] = [
  { kind: 'last', size: 1, label: 'Ultimo giorno omologo' },
  { kind: 'median', size: 4, label: 'Mediana degli ultimi 4' },
  { kind: 'mean', size: 8, label: 'Media degli ultimi 8' },
  { kind: 'mean', size: 12, label: 'Media degli ultimi 12' },
];
const weightedMethods: Method[] = [8, 12].flatMap(size => [2, 4, 8].map(half => ({
  kind: 'weighted' as const, size, half, label: `Media ponderata su ${size} giorni, peso dimezzato in ${half} settimane`,
})));
const average = (a: number[]) => a.reduce((sum, x) => sum + x, 0) / a.length;
const median = (a: number[]) => {
  const sorted = [...a].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid] + sorted[mid - 1]) / 2;
};
const rounded = (x: number) => Number(x.toFixed(2));

/** Il tempo trascorso fra due date continua a pesare anche se manca un martedì. */
export function weightedDemand(days: readonly Pick<Day, 'day' | 'quantity'>[], target: string, half = 4) {
  let total = 0, weight = 0;
  for (const point of days) {
    const w = 2 ** (-(daysBetween(point.day, target) - 1) / (7 * half));
    total += w * point.quantity;
    weight += w;
  }
  return weight ? total / weight : null;
}

function apply(method: Method, samples: Day[], target: string) {
  const recent = samples.slice(-method.size);
  if (method.kind === 'weighted') return weightedDemand(recent, target, method.half)!;
  const values = recent.map(r => r.quantity);
  return method.kind === 'median' ? median(values) : average(values);
}

/** Ogni origine usa solo le registrazioni già disponibili a quell'orizzonte.
 * Le ultime quattro prove restano fuori dalla scelta dei parametri. */
export function validateDemand(samples: Day[], horizon: number, weightedApproved: boolean) {
  const folds = samples.flatMap((test, i) => {
    const cutoff = addDays(test.day, -Math.max(1, horizon));
    const train = samples.slice(0, i).filter(s => s.day < cutoff && s.knownOn < cutoff);
    return train.length < 12 ? [] : [{ train, test }];
  });
  if (folds.length < 8) return null;
  const score = (method: Method) => {
    const errors = folds.map(({ train, test }) => apply(method, train, test.day) - test.quantity);
    const holdout = errors.slice(-4);
    return {
      method, fit: average(errors.slice(0, -4).map(Math.abs)), holdout,
      mae: average(holdout.map(Math.abs)), bias: average(holdout),
    };
  };
  const best = (methods: Method[]) => methods.map(score).sort((a, b) => a.fit - b.fit)[0];
  const simple = best(references);
  const candidate = best(weightedMethods);
  const wins = candidate.mae < simple.mae && candidate.holdout.every((_, omit) =>
    candidate.holdout.reduce((gap, err, k) => gap + (k === omit ? 0 : Math.abs(err) - Math.abs(simple.holdout[k])), 0) < 0);
  const selected = wins && weightedApproved ? candidate : simple;
  return { ...selected, folds: folds.length, candidate, simple, wins };
}

function exclude(s: DemandSample): string | null {
  if (s.state === 'closed') return 'Negozio chiuso';
  if (s.state === 'not_offered') return 'Fuori assortimento';
  if (s.state === 'special') return 'Giornata eccezionale';
  if (s.state === 'planned') return 'Turno da confermare';
  if (s.state === 'stockout') return 'Esaurito ' + s.gaps.map(g => g.from + (g.to ? '–' + g.to : ' fino alla chiusura')).join(', ');
  if (s.returns) return 'Resi o contestazioni da verificare';
  if (s.closures) return 'Chiusure mancanti o discordanti';
  if (s.coverage !== 'complete' && s.coverage !== 'manual') return 'Vendite da verificare';
  if (s.unlinked) return 'Articoli di cassa senza ricetta';
  if (s.uncertain) return 'Unità diverse dai pezzi o da verificare';
  if (s.ambiguous) return 'Ritiri e vendite non separabili';
  return null;
}

export function productionNeed(forecast: number, booked: number, available: number, remaining: number, yieldPieces: number) {
  const extraPieces = Math.max(0, Math.ceil(Math.round(forecast) + booked - available - remaining * yieldPieces - 1e-8));
  // Come pickup-coverage, si completa prima l'eventuale dose frazionaria.
  const extraBatches = extraPieces > 0 ? doseSum(Math.ceil(remaining + extraPieces / yieldPieces - 1e-10) - remaining) : 0;
  const surplus = Number((extraBatches * yieldPieces + available + remaining * yieldPieces - Math.round(forecast) - booked).toFixed(8));
  return { extraPieces, extraBatches, surplus };
}

export function estimateDemand(
  product: DemandProduct, today: string, target: string, available: number | null,
  unlinkedBookings: boolean, weightedApproved: boolean,
) {
  const observations = new Map(product.history.map(s => [s.day, s]));
  const qualified: Day[] = [];
  const history: { day: string; quantity: number | null; reason: string | null }[] = [];
  const start = addDays(today, -364);
  for (let day = addDays(target, -7); day >= start && day >= product.since; day = addDays(day, -7)) {
    if (day >= today) continue;
    const sample = observations.get(day);
    const reason = sample ? exclude(sample) : 'Disponibilità non registrata';
    if (sample && !reason) qualified.push(sample);
    history.push({ day, quantity: sample && !reason ? sample.quantity : null, reason });
  }
  qualified.reverse();
  const validation = validateDemand(qualified, daysBetween(today, target) - 1, weightedApproved);
  const width = validation?.candidate.method.size ?? 8;
  const recent = qualified.slice(-width);
  const half = validation?.candidate.method.half ?? 4;
  const weighted = recent.length >= 8 ? weightedDemand(recent, target, half) : null;
  const mean = recent.length ? average(recent.map(s => s.quantity)) : null;
  const warnings: string[] = [];
  const yieldPieces = product.piecesPerBatch;
  const planned = !product.remaining ? 0 : yieldPieces === null ? null : Number((yieldPieces * product.remaining).toFixed(8));
  const pickupShortage = available === null || planned === null
    ? null : Math.max(0, Math.ceil(product.booked - available - planned - 1e-8));
  if (!product.active) warnings.push('Ricetta disattivata.');
  if (today === target) warnings.push('Turno in corso. Per oggi si controllano solo i ritiri.');
  else if (product.targetState !== 'planned') {
    warnings.push(product.targetState === 'closed' ? 'Negozio chiuso.' :
      product.targetState === 'special' ? 'Giornata eccezionale.' :
      product.targetState === 'not_offered' ? 'Fuori assortimento.' : 'Conferma l’assortimento per questa data in Chiusura banco.');
  }
  if (available === null) warnings.push('Disponibilità da verificare.');
  if (unlinkedBookings) warnings.push('Ci sono prenotazioni senza ricetta.');
  if (!yieldPieces || !Number.isInteger(yieldPieces)) warnings.push('Manca una resa in pezzi interi.');
  if (planned !== null && !Number.isInteger(planned)) warnings.push('Il piano residuo non produce un numero intero di pezzi.');
  if (!validation) warnings.push(`Storico insufficiente. ${qualified.length} giorni confrontabili, ne servono almeno 20 per la verifica.`);
  const latest = history.slice(0, 8);
  if (latest.filter(h => h.reason?.startsWith('Esaurito')).length >= 2) warnings.push('Esaurimenti ripetuti. Le vendite sono un minimo.');
  if (latest.some(h => h.reason === 'Unità diverse dai pezzi o da verificare')) warnings.push('Controlla le unità delle vendite recenti.');
  if (latest.some(h => h.reason === 'Ritiri e vendite non separabili')) warnings.push('Ritiri e vendite recenti non separabili.');
  if (validation && latest.filter(h => !h.reason).length < 4) warnings.push('Poche osservazioni recenti.');
  if (recent.length >= 8) {
    const mid = median(recent.map(s => s.quantity));
    const mad = median(recent.map(s => Math.abs(s.quantity - mid)));
    if (recent.some(s => Math.abs(s.quantity - mid) > Math.max(4 * mad, mid * 0.6, 4))) {
      warnings.push('Picco o calo da verificare nello storico.');
    }
  }
  if (validation && validation.mae > Math.max(1, (mean ?? 0) / 3)) warnings.push('Errore elevato nelle ultime quattro prove.');
  const forecast = validation && !warnings.length ? Math.round(apply(validation.method, qualified, target)) : null;
  const need = forecast !== null && available !== null && yieldPieces !== null
    ? productionNeed(forecast, product.booked, available, product.remaining, yieldPieces)
    : { extraPieces: null, extraBatches: null, surplus: null };
  // Il periodo consultato modifica solo il venduto. Una vendita lontana dalla finestra di
  // confronto non deve cambiare il piano proposto a parità di storico e data obiettivo.
  if (product.unit !== 'pz' && product.receipts) warnings.push('Controlla le unità delle vendite nel periodo selezionato.');
  if (product.firstPickup && product.booked > (available ?? 0)) warnings.push('Verifica che il forno sia pronto prima del ritiro delle ' + product.firstPickup + '.');
  if (forecast !== null) warnings.push('Stima giornaliera. Verifica gli ingredienti e il forno nel simulatore.');
  return {
    recipeId: product.recipeId, name: product.name, sold: product.sold, unit: product.unit, receipts: product.receipts,
    weighted: weighted === null ? null : rounded(weighted), mean: mean === null ? null : rounded(mean),
    validDays: qualified.length, excludedDays: history.length - qualified.length, history,
    mae: validation ? rounded(validation.mae) : null, bias: validation ? rounded(validation.bias) : null,
    method: validation?.method.label ?? null, forecast, booked: product.booked, available, planned, ...need,
    firstPickup: product.firstPickup, pickupShortage, warnings, width, half,
  };
}
