// Le dosi determinano i consumi. Nel nuovo lotto entra solo la quantità dichiarata.
import { doses as doseCount } from '@/modules/production/doses';
import { z } from 'zod';
import { addDays } from '@/lib/business-calendar';
import { formatUnitPrice } from '@/lib/price-format';
import { formatQuantityFull, unitConversionFactor } from '@/lib/units';
import { getLotCoverage } from '@/modules/inventory/service';
import { makePreparationSchema } from '@/modules/production/preparation-schemas';
import { listPreparations, makePreparationWithReceipt } from '@/modules/production/preparation-service';
import { QUANTITY_EPS } from '@/modules/production/requirements';
import { computePlanRequirements, getRecipeFingerprint } from '@/modules/production/service';
import { blocked, READERS, WRITERS, type ReadAction, type WriteAction } from '../contract';
import { answerQty } from '../language';
import { siteLink } from '../site-link';

const oneLine = (s: string) => s.replace(/\s+/gu, ' ').trim();
const date = (day: string) => day.split('-').reverse().join('/');
const amount = (quantity: number, unit: string) => `${formatQuantityFull(quantity)} ${unit}`;
const recipeId = z.string().uuid();
const basePath = (id?: string) => `/production${id ? `?base=${id}` : ''}#semilavorati`;
const notConfigured = 'Questa ricetta non risulta tra i semilavorati. Controlla la scheda in Ricette.';

export const preparations: ReadAction<{ recipeId?: string }> = {
  id: 'production.preparations', kind: 'read', domain: 'produzione', roles: READERS,
  effects: 'Legge i semilavorati, la quantità utilizzabile oggi e i dati dell’ultimo lotto prodotto.',
  service: 'production.listPreparations',
  schema: z.object({ recipeId: recipeId.optional() }).strict(),
  async answer({ recipeId }, ctx) {
    const all = await listPreparations();
    const rows = recipeId ? all.filter(b => b.recipe_id === recipeId) : all;
    if (!rows.length) return [recipeId ? notConfigured
      : 'Non ci sono semilavorati configurati. Apri una ricetta nel sito e scegli «Usa la ricetta anche come semilavorato».'];

    const lines = [recipeId ? 'Semilavorato' : `Semilavorati configurati · ${rows.length}`];
    const visible = rows.slice(0, 15);
    for (const b of visible) {
      lines.push(`• ${oneLine(b.name)}${b.is_active ? '' : ' (ricetta non attiva)'} · ${amount(b.available ?? 0, b.unit)} disponibili`
        + `${b.first_expiry ? ` · prima scadenza ${date(b.first_expiry)}` : ''} · ${amount(b.yield_per_batch, b.unit)} per dose`);
      if (b.on_hand !== b.available && b.on_hand !== null) {
        lines.push(`Giacenza registrata ${amount(b.on_hand, b.unit)}. Sono disponibili solo i lotti validi oggi.`);
      }
      if (b.lot_number && b.expiry_date) {
        lines.push(`Ultimo lotto ${b.lot_number}${b.quantity === null ? '' : ` · prodotti ${amount(b.quantity, b.unit)}`}`
          + ` · ${b.expiry_date < ctx.today ? 'scaduto il' : 'scadenza'} ${date(b.expiry_date)}`
          + ` · ${b.unit_cost === null ? 'costo non disponibile' : formatUnitPrice(b.unit_cost, b.unit)}`);
      } else {
        lines.push('Nessun lotto registrato.');
      }
    }
    if (rows.length > visible.length) lines.push(`Altri ${rows.length - visible.length} semilavorati nel sito.`);
    const example = visible.find(b => b.is_active);
    // L’esempio si può copiare in chat. Un punto delle migliaia sarebbe letto come separatore decimale.
    if (example) lines.push(`Per registrare un lotto indica dosi e resa effettiva, ad esempio «Ho preparato 1 dose di ${oneLine(example.name)}, ottenuti ${answerQty(example.yield_per_batch)} ${example.unit}».`);
    const link = siteLink(basePath(recipeId));
    lines.push(link ? `Produzione › Semilavorati · ${link}` : 'Apri Produzione › Semilavorati nel sito.');
    const lot = rows.length === 1 ? rows[0].lot_number : null;
    return { lines, offers: lot ? [{ label: 'Allergeni del lotto', actionId: 'production.allergens', payload: { lot } }] : [] };
  },
};

const loadSchema = z.object({
  recipeId,
  doses: doseCount.max(100_000),
  actual: z.number().finite().positive().lt(1_000_000_000).multipleOf(0.0001),
  unit: z.enum(['g', 'kg', 'ml', 'l', 'pz']),
}).strict().refine(data => data.unit !== 'pz' || Number.isInteger(data.actual));
type Load = z.infer<typeof loadSchema>;
type Resolved = { name: string; input: z.infer<typeof makePreparationSchema> };

export const makePreparation: WriteAction<Load, Resolved> = {
  id: 'production.make_preparation', kind: 'write', domain: 'produzione', roles: WRITERS,
  effects: 'Scarica gli ingredienti per le dosi confermate e registra il lotto di semilavorato in magazzino. Il saldo del banco resta invariato.',
  service: 'production.makePreparationWithReceipt',
  idempotent: true,
  schema: loadSchema,
  async preview({ recipeId, actual, unit, doses }, ctx) {
    const bases = await listPreparations();
    const base = bases.find(b => b.recipe_id === recipeId);
    if (!base) return blocked(notConfigured);
    if (!base.is_active) return blocked(`La ricetta ${oneLine(base.name)} non è attiva. Controlla la scheda in Ricette.`);
    const factor = unitConversionFactor(unit, base.unit);
    if (factor === null) return blocked(`Per ${oneLine(base.name)} indica la quantità ottenuta in ${base.unit}.`);
    // Le due unità hanno al massimo quattro decimali più tre di conversione metrica.
    const quantity = Number((actual * factor).toFixed(7));
    const [fp, needs] = await Promise.all([
      getRecipeFingerprint(recipeId),
      computePlanRequirements([{ recipeId, batchCount: doses }]),
    ]);
    if (!fp || !needs.length) return blocked(`Verifica la ricetta e gli ingredienti di ${oneLine(base.name)}.`);
    const expected = `${fp}|${base.yield_per_batch}|${base.expiry_days}|${ctx.today}`;
    const input = makePreparationSchema.safeParse({ recipeId, doses, actual: quantity, expected, requestKey: ctx.requestKey });
    if (!input.success) return blocked(`Verifica la quantità ottenuta in ${base.unit}. Deve essere inferiore a un milione, con al massimo quattro decimali.`);

    // L’anteprima del piano limita già le basi ai lotti validi. Anche per le materie prime
    // il carico di una base esclude la quota in lotti scaduti (make_preparation).
    const lots = await getLotCoverage(needs.map(n => n.ingredientProductId));
    const coverage = new Map(lots.map(l => [l.ingredientProductId, l]));
    const lines = [
      `${answerQty(doses)} ${doses === 1 ? 'dose' : 'dosi'} · resa prevista ${amount(doses * base.yield_per_batch, base.unit)}`,
      `Carico in magazzino ${amount(quantity, base.unit)} · scadenza ${date(addDays(ctx.today, base.expiry_days))}.`,
      'Il saldo del banco resta invariato. Scarico gli ingredienti in base alle dosi della ricetta.',
    ];
    const state = [];
    for (const n of needs.sort((a, b) => a.ingredientProductId.localeCompare(b.ingredientProductId))) {
      const total = n.totalRequired;
      if (n.status === 'unit_incompatible' || total <= 0 || Math.abs(total - Math.round(total * 10_000) / 10_000) > QUANTITY_EPS) {
        return blocked(`Controlla la quantità e l’unità di ${oneLine(n.ingredientName)} nella ricetta.`);
      }
      const c = coverage.get(n.ingredientProductId);
      if (!c && n.currentStock > 0) return blocked(`Non riesco a verificare la disponibilità di ${oneLine(n.ingredientName)}. Riprova.`);
      const available = c ? Math.max(0, Math.min(n.currentStock, c.ledgerQuantity - c.expiredQuantity)) : 0;
      if (total - available > QUANTITY_EPS) {
        return blocked(`${oneLine(n.ingredientName)} · servono ${amount(total, n.unit)}, disponibili ${amount(available, n.unit)}. Controlla il magazzino prima di registrare il lotto.`);
      }
      lines.push(`• ${oneLine(n.ingredientName)} · ${amount(total, n.unit)}`);
      state.push([n.ingredientProductId, n.ingredientName, n.unit, total, available]);
    }
    return {
      kind: 'ready', title: `Semilavorato · ${oneLine(base.name)}`, lines, confirmLabel: 'Registra lotto',
      resolved: { name: oneLine(base.name), input: input.data },
      state: { product: base.product_id, unit: base.unit, lastLot: base.lot_number, ingredients: state },
    };
  },
  async apply({ name, input }) {
    const { message, receipt } = await makePreparationWithReceipt(input);
    const link = siteLink(`/production?lotto=${encodeURIComponent(receipt.lot_number)}#etichette`);
    return {
      lines: [`${name} · ${message}`, ...(link ? [`Scheda del lotto · ${link}`] : [])],
      next: { actionId: 'production.allergens', payload: { lot: receipt.lot_number } },
    };
  },
};
