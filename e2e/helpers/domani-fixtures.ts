// =============================================================================
// e2e/helpers/domani-fixtures.ts — il caso «Per domani riesco a fare 60 brioche e 3 crostate?».
//
// Dati SINTETICI nella pasticceria di prova Telegram (E2E_TELEGRAM_ORG_ID), con il suo titolare:
//   • Brioche: una dose rende 20 pezzi e usa 300 g di burro (variante: resa assente);
//   • Crostata: una dose rende una torta e usa 250 g di burro;
//   • Burro a 1,4 kg; farina e zucchero abbondanti;
//   • un ordine di burro atteso DOMANI, inviato e non ricevuto (2 kg).
// Conti attesi: 60 brioche = 3 dosi = 900 g; 3 crostate = 750 g; servono 1,65 kg, mancano 250 g;
// tenendo le 60 brioche, con il saldo di adesso si fanno 2 crostate.
// Le altre ricette della pasticceria di prova vengono disattivate (lo stesso stack serve ad altri spec,
// che le riattivano con le loro fixture): «crostate» deve trovare una ricetta sola.
// =============================================================================
import { randomUUID } from 'node:crypto';
import { TELEGRAM_OWNER } from './accounts';
import { db } from './home-fixtures';

const q = (text: string) => `'${text.replace(/'/g, "''")}'`;
const one = (sql: string) => db(sql).split('\n')[0] ?? '';
export const ROME_TOMORROW = `((now() at time zone 'Europe/Rome')::date + 1)`;

export const domaniAvailable = !!process.env.E2E_LOCAL_DB_CONTAINER && !!process.env.E2E_TELEGRAM_ORG_ID && !!TELEGRAM_OWNER;

export interface DomaniWorld {
  orgId: string;
  ownerId: string;
  tomorrow: string;
  ingredients: { burro: string; farina: string; zucchero: string };
  recipes: { brioche: string; crostata: string };
  orderId: string;
}

function ensureIngredient(orgId: string, supplierId: string, name: string): string {
  const found = one(`select id from ingredient_products where organization_id = '${orgId}' and lower(name) = lower(${q(name)}) limit 1`);
  if (found) { db(`update ingredient_products set is_active = true, unit = 'kg' where id = '${found}'`); return found; }
  const id = randomUUID();
  db(`insert into ingredient_products (id, organization_id, supplier_id, name, unit) values ('${id}', '${orgId}', '${supplierId}', ${q(name)}, 'kg')`);
  return id;
}

function ensureRecipe(orgId: string, name: string, portions: number, yieldPieces: number | null, lines: [string, number, 'g' | 'kg'][]): string {
  let id = one(`select id from recipes where organization_id = '${orgId}' and lower(name) = lower(${q(name)}) limit 1`);
  if (!id) {
    id = randomUUID();
    db(`insert into recipes (id, organization_id, name, category, base_portions) values ('${id}', '${orgId}', ${q(name)}, 'Fixture domani', ${portions})`);
  }
  // Ricetta riportata ogni volta allo stato del caso (resa e dosi), anche dopo una variante.
  db(`update recipes set is_active = true, base_portions = ${portions}, yield_quantity = ${yieldPieces ?? 'null'}, yield_unit = 'pz' where id = '${id}';
      delete from recipe_ingredients where recipe_id = '${id}';
      insert into recipe_ingredients (recipe_id, ingredient_product_id, quantity, unit, sort_order) values
      ${lines.map(([ingredient, qty, unit], i) => `('${id}', '${ingredient}', ${qty}, '${unit}', ${i})`).join(', ')}`);
  return id;
}

/** Saldo esatto con un movimento di rettifica sintetico (il registro è append-only: si aggiunge la differenza). */
function setStock(orgId: string, ownerId: string, ingredientId: string, target: number): void {
  const current = Number(one(`select coalesce((select current_quantity from inventory_levels where ingredient_product_id = '${ingredientId}'), 0)`) || '0');
  const delta = Math.round((target - current) * 10_000) / 10_000;
  if (delta === 0) return;
  db(`insert into inventory_movements (organization_id, ingredient_product_id, movement_type, quantity_delta, unit, notes, performed_by)
      values ('${orgId}', '${ingredientId}', 'manual_adjustment', ${delta}, 'kg', 'fixture domani', '${ownerId}')`);
}

/**
 * Il mondo del caso, riportato allo stato iniziale. `briocheYield: false` toglie la resa delle brioche
 * (variante «Quante brioche ottieni da una dose?»); `existingPlan` crea prima una bozza per domani.
 */
export function domaniWorld(options: { briocheYield?: boolean; existingPlan?: { brioche?: number; crostata?: number } } = {}): DomaniWorld {
  const orgId = process.env.E2E_TELEGRAM_ORG_ID!;
  const ownerId = one(`select id from auth.users where lower(email) = lower(${q(TELEGRAM_OWNER!.email)})`);
  let supplierId = one(`select id from suppliers where organization_id = '${orgId}' and name = 'Fornitore domani E2E' limit 1`);
  if (!supplierId) {
    supplierId = randomUUID();
    db(`insert into suppliers (id, organization_id, name, email) values ('${supplierId}', '${orgId}', 'Fornitore domani E2E', 'fornitore.domani@example.test')`);
  }
  const burro = ensureIngredient(orgId, supplierId, 'Burro');
  const farina = ensureIngredient(orgId, supplierId, 'Farina 00');
  const zucchero = ensureIngredient(orgId, supplierId, 'Zucchero');
  db(`update recipes set is_active = false where organization_id = '${orgId}' and lower(name) not in ('brioche', 'crostata')`);
  const brioche = ensureRecipe(orgId, 'Brioche', 20, options.briocheYield === false ? null : 20, [[burro, 300, 'g'], [farina, 0.5, 'kg'], [zucchero, 0.08, 'kg']]);
  const crostata = ensureRecipe(orgId, 'Crostata', 8, 1, [[burro, 250, 'g'], [farina, 0.4, 'kg'], [zucchero, 0.2, 'kg']]);
  setStock(orgId, ownerId, burro, 1.4);
  setStock(orgId, ownerId, farina, 50);
  setStock(orgId, ownerId, zucchero, 20);

  // Piani da domani in poi: via tutti (il caso parte da zero; la prova del turno intero ne completa uno), poi
  // l'eventuale bozza preesistente.
  db(`delete from production_plans where organization_id = '${orgId}' and plan_date >= ${ROME_TOMORROW}`);
  const tomorrow = one(`select ${ROME_TOMORROW}::text`);
  if (options.existingPlan) {
    const planId = randomUUID();
    const rows = [
      options.existingPlan.brioche ? `('${planId}', '${brioche}', ${options.existingPlan.brioche}, 0)` : null,
      options.existingPlan.crostata ? `('${planId}', '${crostata}', ${options.existingPlan.crostata}, 1)` : null,
    ].filter(Boolean);
    db(`insert into production_plans (id, organization_id, plan_date, status, created_by) values ('${planId}', '${orgId}', ${ROME_TOMORROW}, 'draft', '${ownerId}');
        insert into production_plan_items (production_plan_id, recipe_id, batch_count, sort_order) values ${rows.join(', ')}`);
  }

  // Consegna di burro attesa domani: ordine inviato, nulla ricevuto.
  db(`delete from purchase_orders where organization_id = '${orgId}' and notes = 'fixture domani'`);
  const orderId = randomUUID();
  db(`insert into purchase_orders (id, organization_id, supplier_id, status, order_date, expected_date, notes, sent_at, dispatch_outcome, created_by)
      values ('${orderId}', '${orgId}', '${supplierId}', 'sent', (now() at time zone 'Europe/Rome')::date, ${ROME_TOMORROW}, 'fixture domani', now(), 'delivered', '${ownerId}');
      insert into order_line_items (purchase_order_id, ingredient_product_id, quantity_ordered, quantity_received, unit)
      values ('${orderId}', '${burro}', 2, 0, 'kg')`);

  // Nessuna bozza di piano rimasta sul server dai giri precedenti (il modulo «Nuovo piano» la riprenderebbe).
  db(`delete from work_drafts where organization_id = '${orgId}' and kind = 'plan'`);
  // Chat pulita: nessuna proposta aperta e nessun filo di una consultazione precedente.
  db(`update whatsapp_proposals set status = 'expired' where organization_id = '${orgId}' and status = 'open';
      update whatsapp_events set created_at = created_at - interval '30 minutes' where organization_id = '${orgId}' and created_at > now() - interval '30 minutes'`);
  return { orgId, ownerId, tomorrow, ingredients: { burro, farina, zucchero }, recipes: { brioche, crostata }, orderId };
}

/** Saldo di un ingrediente del caso portato a `target` kg (rettifica sintetica): prove di rilettura prima della conferma. */
export function setStockKg(w: DomaniWorld, ingredientId: string, target: number): void {
  setStock(w.orgId, w.ownerId, ingredientId, target);
}

/** Piani di domani della pasticceria di prova: righe ricetta → infornate. */
export function tomorrowPlans(orgId: string): { planId: string; recipe: string; batches: number }[] {
  const rows = db(`select p.id, r.name, i.batch_count from production_plans p join production_plan_items i on i.production_plan_id = p.id
                   join recipes r on r.id = i.recipe_id where p.organization_id = '${orgId}' and p.plan_date = ${ROME_TOMORROW} order by p.id, i.sort_order`);
  return rows ? rows.split('\n').map((l) => { const [planId, recipe, batches] = l.split('|'); return { planId, recipe, batches: Number(batches) }; }) : [];
}
