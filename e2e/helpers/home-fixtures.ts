// =============================================================================
// e2e/helpers/home-fixtures.ts — dati sintetici della home del mattino.
//
// Usati dalla spec 87 e dalle misure dei percorsi (e2e/measure): gli stessi dati
// prima e dopo. Solo stack Supabase LOCALE (docker exec sul container del DB,
// come la spec 97): fuori da lì `homeFixturesAvailable` è false e chi li usa si
// salta dichiarandolo.
//
// Importi di collaudo (richiesta del lavoro):
//   • «Crostata di frutta»: 5 kg di farina a 1,20 €/kg + 4 kg di zucchero a
//     1,50 €/kg = 12,00 € a infornata, 12 porzioni → 1,00 € a porzione.
//     Tre infornate in piano → costo ingredienti previsto 36,00 €.
//   • «Croissant»: 2 kg di farina + 1 kg di burro; il burro NON ha prezzo.
//   • Farina: 40 giorni fa costava 1,00 €/kg; zucchero invariato a 1,50 €/kg.
//     Storico confrontabile: la crostata passa da 0,92 € a 1,00 € a porzione.
// =============================================================================

import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';

const container = process.env.E2E_LOCAL_DB_CONTAINER ?? '';
export const homeFixturesAvailable = /^supabase_db_bakeryos-/.test(container);

export const db = (sql: string) => execFileSync(
  'docker', ['exec', container, 'psql', '-U', 'postgres', '-d', 'postgres', '-X', '-v', 'ON_ERROR_STOP=1', '-qAt', '-c', sql],
  { encoding: 'utf8' },
).trim();

const q = (text: string) => `'${text.replace(/'/g, "''")}'`;

export interface HomeWorld {
  orgId: string;
  ownerId: string;
  supplierId: string;
  ingredients: { farina: string; zucchero: string; burro: string };
  recipes: { crostata: string; croissant: string };
  planId: string | null;
  receiptId: string | null;
}

interface Catalog { supplierId: string; ingredients: HomeWorld['ingredients']; recipes: HomeWorld['recipes'] }

const ROME_TODAY = `(now() at time zone 'Europe/Rome')::date`;

function one(sql: string): string {
  return db(sql).split('\n')[0] ?? '';
}

function ensureIngredient(orgId: string, supplierId: string, name: string): string {
  const found = one(`select id from ingredient_products where organization_id = '${orgId}' and lower(name) = lower(${q(name)}) limit 1`);
  if (found) return found;
  const id = randomUUID();
  db(`insert into ingredient_products (id, organization_id, supplier_id, name, unit) values ('${id}', '${orgId}', '${supplierId}', ${q(name)}, 'kg')`);
  return id;
}

/** Prezzo corrente (registro append-only, 069) solo se manca; con `old` anche uno storico di 40 giorni fa. */
function ensurePrice(orgId: string, ownerId: string, ingredientId: string, price: number, old?: number): void {
  if (one(`select count(*) from ingredient_price_events where ingredient_product_id = '${ingredientId}'`) !== '0') return;
  if (old !== undefined) {
    db(`insert into ingredient_price_events (organization_id, ingredient_product_id, unit_price, unit, source, recorded_at, recorded_by, notes)
        values ('${orgId}', '${ingredientId}', ${old}, 'kg', 'manual', now() - interval '40 days', '${ownerId}', 'fixture home · prezzo precedente')`);
  }
  db(`select record_ingredient_price_event('${orgId}', '${ingredientId}', ${price}, 'kg', 'manual', null, '${ownerId}', 'fixture home')`);
}

function ensureRecipe(orgId: string, name: string, portions: number, lines: [string, number][]): string {
  const found = one(`select id from recipes where organization_id = '${orgId}' and lower(name) = lower(${q(name)}) limit 1`);
  if (found) return found;
  const id = randomUUID();
  db(`insert into recipes (id, organization_id, name, category, base_portions) values ('${id}', '${orgId}', ${q(name)}, 'Fixture home', ${portions});
      insert into recipe_ingredients (recipe_id, ingredient_product_id, quantity, unit, sort_order) values
      ${lines.map(([ingredient, qty], i) => `('${id}', '${ingredient}', ${qty}, 'kg', ${i})`).join(', ')}`);
  return id;
}

function ensureCatalog(orgId: string, ownerId: string, supplierName: string): Catalog {
  let supplierId = one(`select id from suppliers where organization_id = '${orgId}' and name = ${q(supplierName)} limit 1`);
  if (!supplierId) {
    supplierId = randomUUID();
    db(`insert into suppliers (id, organization_id, name, email) values ('${supplierId}', '${orgId}', ${q(supplierName)}, 'fornitore.home@example.test')`);
  }
  const farina = ensureIngredient(orgId, supplierId, 'Farina 00');
  const zucchero = ensureIngredient(orgId, supplierId, 'Zucchero');
  const burro = ensureIngredient(orgId, supplierId, 'Burro');
  ensurePrice(orgId, ownerId, farina, 1.2, 1.0);
  // Lo zucchero ha lo stesso prezzo da 40 giorni: lo storico della crostata è confrontabile.
  ensurePrice(orgId, ownerId, zucchero, 1.5, 1.5);
  const crostata = ensureRecipe(orgId, 'Crostata di frutta', 12, [[farina, 5], [zucchero, 4]]);
  const croissant = ensureRecipe(orgId, 'Croissant', 24, [[farina, 2], [burro, 1]]);
  return { supplierId, ingredients: { farina, zucchero, burro }, recipes: { crostata, croissant } };
}

const userId = (email: string) => one(`select id from auth.users where lower(email) = lower(${q(email)})`);

/**
 * Pasticceria NUOVA a ogni chiamata (il titolare e il profilo di sola lettura
 * vengono spostati lì): prezzi e movimenti sono registri append-only, quindi un
 * giro pulito si ottiene partendo da un'organizzazione vuota, non cancellando.
 */
export function freshHomeWorld(ownerEmail: string, viewerEmail: string | null, options: { plan?: boolean; receipt?: boolean; stock?: boolean } = {}): HomeWorld {
  const ownerId = userId(ownerEmail);
  if (!ownerId) throw new Error('fixture home: titolare assente (manca il seed locale)');
  const orgId = randomUUID();
  db(`insert into organizations (id, name, slug, city, account_type) values ('${orgId}', 'Pasticceria Home E2E', 'e2e-home-${orgId.slice(0, 8)}', 'Torino', 'customer')`);
  db(`update org_members set organization_id = '${orgId}', role = 'owner' where user_id = '${ownerId}'`);
  if (viewerEmail) {
    const viewerId = userId(viewerEmail);
    if (viewerId) db(`update org_members set organization_id = '${orgId}', role = 'viewer' where user_id = '${viewerId}'`);
  }
  const catalog = ensureCatalog(orgId, ownerId, 'Molino Rossi');
  // Scorte sufficienti per il piano (registro dei movimenti): senza, il piano è bloccato da ciò che manca.
  if (options.stock !== false) {
    db(`insert into inventory_movements (organization_id, ingredient_product_id, movement_type, quantity_delta, unit, notes, performed_by) values
        ('${orgId}', '${catalog.ingredients.farina}', 'initial_stock', 100, 'kg', 'fixture home', '${ownerId}'),
        ('${orgId}', '${catalog.ingredients.zucchero}', 'initial_stock', 50, 'kg', 'fixture home', '${ownerId}'),
        ('${orgId}', '${catalog.ingredients.burro}', 'initial_stock', 20, 'kg', 'fixture home', '${ownerId}')`);
  }
  let planId: string | null = null;
  if (options.plan !== false) {
    planId = randomUUID();
    db(`insert into production_plans (id, organization_id, plan_date, status, created_by) values ('${planId}', '${orgId}', ${ROME_TODAY}, 'draft', '${ownerId}');
        insert into production_plan_items (production_plan_id, recipe_id, batch_count, sort_order) values
        ('${planId}', '${catalog.recipes.crostata}', 3, 0), ('${planId}', '${catalog.recipes.croissant}', 2, 1)`);
  }
  let receiptId: string | null = null;
  if (options.receipt !== false) {
    receiptId = randomUUID();
    db(`insert into purchase_receipts (id, organization_id, mode, supplier_id, ddt_number, ddt_date, status, created_by)
        values ('${receiptId}', '${orgId}', 'bakery', '${catalog.supplierId}', 'DDT-HOME-1', ${ROME_TODAY}, 'draft', '${ownerId}');
        insert into purchase_receipt_lines (receipt_id, product_id, raw_product_name, qty_expected, qty_received, unit, lot_number, expiry_date, sort_order)
        values ('${receiptId}', '${catalog.ingredients.farina}', 'Farina 00', 25, 25, 'kg', 'L-HOME-1', ${ROME_TODAY} + 90, 0)`);
  }
  return { orgId, ownerId, ...catalog, planId, receiptId };
}

/**
 * La pasticceria del banco Telegram è fissata nell'ambiente dell'app: qui si
 * aggiungono solo le ricette (con i loro prezzi) e si toglie il piano di oggi,
 * così «comunico il piano in chat» parte sempre da «nessun piano».
 */
export function telegramHomeWorld(orgId: string, ownerEmail: string): Catalog & { orgId: string } {
  const ownerId = userId(ownerEmail);
  if (!ownerId || !/^[0-9a-f-]{36}$/.test(orgId)) throw new Error('fixture home: pasticceria Telegram assente (manca il seed locale)');
  const supplierName = one(`select name from suppliers where organization_id = '${orgId}' order by created_at limit 1`) || 'Molino Verdi';
  const catalog = ensureCatalog(orgId, ownerId, supplierName);
  clearTodayPlan(orgId);
  freshChatWindow(orgId);
  return { orgId, ...catalog };
}

/**
 * Il canale accetta 20 messaggi al minuto per mittente. Le spec parlano alla stessa chat di prova una
 * dopo l'altra, in pochi secondi: chi comincia un blocco sposta indietro di due minuti TUTTI gli eventi
 * della chat (ordine, deduplica e storico restano intatti), così il limite conta solo i propri messaggi.
 * Senza, il vocale di 87·H2 arrivava ventiduesimo nel minuto e riceveva «aspetta» invece della lettura.
 */
export function freshChatWindow(orgId: string): void {
  if (!/^[0-9a-f-]{36}$/.test(orgId)) throw new Error('fixture: organizzazione non valida');
  db(`update whatsapp_events set created_at = created_at - interval '2 minutes'
      where link_id in (select id from whatsapp_links where organization_id = '${orgId}')`);
}

export function clearTodayPlan(orgId: string): void {
  db(`delete from production_plans where organization_id = '${orgId}' and plan_date = ${ROME_TODAY}`);
}

export function todayPlanRows(orgId: string): { recipe: string; batches: number }[] {
  const out = db(`select r.name || '|' || i.batch_count from production_plans p
    join production_plan_items i on i.production_plan_id = p.id join recipes r on r.id = i.recipe_id
    where p.organization_id = '${orgId}' and p.plan_date = ${ROME_TODAY} and p.status <> 'cancelled' order by i.sort_order`);
  return out ? out.split('\n').map((row) => { const [recipe, batches] = row.split('|'); return { recipe, batches: Number(batches) }; }) : [];
}

export function countTodayPlans(orgId: string): number {
  return Number(one(`select count(*) from production_plans where organization_id = '${orgId}' and plan_date = ${ROME_TODAY}`));
}

/**
 * T8 di 86-telegram parte sempre dallo stesso stato, anche ripetuto sullo stesso DB (residuo 5 della verifica
 * del redesign): «ho contato 30 kg di farina 00» deve essere una DIFFERENZA, e la scheda della proposta l'unica
 * aperta. Prima del test la scorta di «Farina 00» della pasticceria Telegram torna a quella del seed (0 kg, nessun
 * lotto) con una rettifica nel registro dei movimenti (mai su `inventory_levels`), e le proposte rimaste aperte da
 * giri precedenti scadono come farebbero da sole (`expires_at` nel passato). Niente si cancella.
 */
export function telegramCountFixture(orgId: string, ownerEmail: string): { farinaId: string; before: number } {
  const ownerId = userId(ownerEmail);
  if (!ownerId || !/^[0-9a-f-]{36}$/.test(orgId)) throw new Error('fixture T8: pasticceria Telegram assente (manca il seed locale)');
  const farinaId = one(`select id from ingredient_products where organization_id = '${orgId}' and lower(name) = 'farina 00' limit 1`);
  if (!farinaId) throw new Error('fixture T8: «Farina 00» assente nella pasticceria Telegram');
  if (one(`select count(*) from ingredient_batches where ingredient_product_id = '${farinaId}'`) !== '0') {
    throw new Error('fixture T8: «Farina 00» ha lotti, una rettifica diretta li disallineerebbe');
  }
  const before = Number(one(`select coalesce((select current_quantity from inventory_levels where ingredient_product_id = '${farinaId}'), 0)`));
  if (before !== 0) {
    db(`insert into inventory_movements (organization_id, ingredient_product_id, movement_type, quantity_delta, unit, notes, performed_by)
        values ('${orgId}', '${farinaId}', 'manual_adjustment', ${-before}, 'kg', 'fixture T8: scorta riportata a quella del seed', '${ownerId}')`);
  }
  db(`update whatsapp_proposals set expires_at = now() - interval '1 second' where organization_id = '${orgId}' and status = 'open'`);
  return { farinaId, before };
}
