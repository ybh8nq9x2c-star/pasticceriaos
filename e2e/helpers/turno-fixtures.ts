// =============================================================================
// e2e/helpers/turno-fixtures.ts — il turno intero: ritiri di domani mattina, piano, sfornata, DDT, forno.
//
// Dati SINTETICI nella pasticceria di prova Telegram (E2E_TELEGRAM_ORG_ID), sopra il mondo «domani»
// (e2e/helpers/domani-fixtures.ts: Brioche 20 pezzi per dose e 300 g di burro, Crostata una torta da
// 8 porzioni e 250 g di burro, burro a 1,4 kg, una consegna di burro attesa domani).
// Ritiri di DOMANI (prenotazioni con note 'fixture turno'):
//   07:30 Bar Centrale 30 · 08:00 Hotel Roma 24 · 08:30 Sig.ra Bianchi 12 · 09:00 Sig. Verdi 6 (da confermare)
//   = 72 brioche entro le 9; poi 11:00 Caffè Sole 10 (dopo le 9) e un'annullata (08:00 Sig. Neri 20).
// Piano di domani: Brioche 3 dosi = 60 pezzi. Conti attesi: 12 pezzi da pianificare, una dose in più = 80,
// 8 pezzi oltre i ritiri, che il titolare può destinare al banco.
// Forno (OVEN_LAB, migration 099): 2 infornate insieme; Brioche 20 pezzi per infornata, preparazione 45 min,
// riposo 2 h, cottura 18 min; domani già occupato dalle 6:30 alle 7:15 (pane). Per le 7:30: 3 infornate in 2 giri
// (5:54–6:30), avvio entro le 3:09 (4:09 senza l'occupazione).
// =============================================================================
import { randomUUID } from 'node:crypto';
import { db } from './home-fixtures';
import { domaniWorld, ROME_TOMORROW, type DomaniWorld } from './domani-fixtures';

const q = (text: string) => `'${text.replace(/'/g, "''")}'`;
const one = (sql: string) => db(sql).split('\n')[0] ?? '';
export const ROME_TODAY = `((now() at time zone 'Europe/Rome')::date)`;

export type PickupStatus = 'pending' | 'confirmed' | 'in_production' | 'ready' | 'delivered' | 'cancelled';
export interface Pickup { customer: string; time: string | null; brioche?: number; crostata?: number; free?: [string, number]; status: PickupStatus }

/** I ritiri del caso: 72 brioche entro le 9 fra quattro clienti, uno dopo le 9, uno annullato. */
export const MORNING: Pickup[] = [
  { customer: 'Bar Centrale (prova)', time: '07:30', brioche: 30, status: 'confirmed' },
  { customer: 'Hotel Roma (prova)', time: '08:00', brioche: 24, status: 'confirmed' },
  { customer: 'Sig.ra Bianchi (prova)', time: '08:30', brioche: 12, status: 'confirmed' },
  { customer: 'Sig. Verdi (prova)', time: '09:00', brioche: 6, status: 'pending' },
  { customer: 'Caffè Sole (prova)', time: '11:00', brioche: 10, status: 'confirmed' },
  { customer: 'Sig. Neri (prova)', time: '08:00', brioche: 20, status: 'cancelled' },
];

/** L'accettazione del punto 2: 72 brioche entro le 9 e nient'altro nel giorno (l'annullata resta, non conta). */
export const BY_NINE: Pickup[] = MORNING.filter((p) => p.customer !== 'Caffè Sole (prova)');

export interface TurnoWorld extends DomaniWorld { pickups: string[]; todayPlanId: string | null }

/** Il forno del laboratorio e i tempi delle brioche (NULL = non dichiarato); occupazioni di domani, ora di Roma. */
export interface OvenLab {
  capacity: number;
  brioche: { piecesPerLoad: number; prep: number; rest: number | null; bake: number };
  occupations: { from: string; to: string; label: string }[];
}
export const OVEN_LAB: OvenLab = {
  capacity: 2,
  brioche: { piecesPerLoad: 20, prep: 45, rest: 120, bake: 18 },
  occupations: [{ from: '06:30', to: '07:15', label: 'Pane (prova)' }],
};

/** Forno, profili e occupazioni dell'organizzazione: via tutti, poi quelli del caso (nessuno se `oven` manca). */
function resetOven(w: DomaniWorld, oven: OvenLab | null): void {
  db(`do $$ begin
        if to_regclass('public.production_resources') is not null then
          delete from public.resource_occupations where organization_id = '${w.orgId}';
          delete from public.recipe_oven_profiles where organization_id = '${w.orgId}';
          delete from public.production_resources where organization_id = '${w.orgId}';
        end if;
      end $$`);
  if (!oven) return;
  const ovenId = randomUUID();
  const b = oven.brioche;
  const occupations = oven.occupations.map((o) => `('${w.orgId}', '${ovenId}', (${ROME_TOMORROW} + time ${q(o.from)}) at time zone 'Europe/Rome',
      (${ROME_TOMORROW} + time ${q(o.to)}) at time zone 'Europe/Rome', ${q(o.label)})`);
  db(`insert into production_resources (id, organization_id, kind, name, capacity_loads) values ('${ovenId}', '${w.orgId}', 'oven', 'Forno', ${oven.capacity});
      insert into recipe_oven_profiles (recipe_id, organization_id, resource_id, pieces_per_load, prep_minutes, rest_minutes, bake_minutes)
        values ('${w.recipes.brioche}', '${w.orgId}', '${ovenId}', ${b.piecesPerLoad}, ${b.prep}, ${b.rest ?? 'null'}, ${b.bake})
      ${occupations.length ? `; insert into resource_occupations (organization_id, resource_id, starts_at, ends_at, label) values ${occupations.join(', ')}` : ''}`);
}

/** Occupazioni del forno e riposo dichiarato delle brioche: una simulazione non deve cambiarli. */
export function ovenFacts(w: TurnoWorld): { occupations: number; ovens: number; briocheRest: number | null } {
  const [occupations, ovens, rest] = one(`select (select count(*) from resource_occupations where organization_id = '${w.orgId}'),
      (select count(*) from production_resources where organization_id = '${w.orgId}'),
      coalesce((select rest_minutes::text from recipe_oven_profiles where recipe_id = '${w.recipes.brioche}'), 'null')`).split('|');
  return { occupations: Number(occupations), ovens: Number(ovens), briocheRest: rest === 'null' ? null : Number(rest) };
}

/**
 * Pratica del DDT dei giri precedenti tolta per intero: ricevimenti, lotti e documento (con righe e anomalie)
 * legati all'ordine della fixture o con lo stesso numero di DDT, poi l'ordine. Il caso riparte da zero.
 */
function clearDdtCase(orgId: string): void {
  const orders = `select id from purchase_orders where organization_id = '${orgId}' and notes = 'fixture turno ddt'`;
  const docs = `select id from commercial_documents where organization_id = '${orgId}' and (purchase_order_id in (${orders}) or document_number = '${DDT_NUMBER}')`;
  db(`delete from purchase_receipts where organization_id = '${orgId}' and (purchase_order_id in (${orders}) or source_document_id in (${docs}));
      update ingredient_batches set purchase_order_id = null where organization_id = '${orgId}' and purchase_order_id in (${orders});
      update commercial_documents set twin_document_id = null where organization_id = '${orgId}' and twin_document_id in (${docs});
      delete from commercial_documents where id in (${docs});
      delete from purchase_orders where organization_id = '${orgId}' and notes = 'fixture turno ddt'`);
}

/**
 * Il mondo del turno, riportato allo stato iniziale.
 * - `plan`: bozza di DOMANI (di norma Brioche 3 dosi); `null` = nessun piano.
 * - `todayPlan`: piano di OGGI in corso (per la sfornata), con le dosi indicate.
 * - `crostataIncomplete`: la Crostata resta senza ingredienti registrati.
 * - `pickups`: prenotazioni di domani (di norma MORNING); `date: 'today'` le mette su oggi.
 * - `oven`: il forno del punto 5 (OVEN_LAB o una sua variante); di norma nessun forno.
 */
export function turnoWorld(options: {
  plan?: { brioche?: number; crostata?: number } | null;
  todayPlan?: { brioche?: number; crostata?: number } | null;
  crostataIncomplete?: boolean;
  pickups?: Pickup[];
  pickupsDay?: 'today' | 'tomorrow';
  /** Il forno del punto 5; di norma nessuno (tabelle della 099 vuote per l'organizzazione). */
  oven?: OvenLab | null;
} = {}): TurnoWorld {
  const plan = options.plan === undefined ? { brioche: 3 } : options.plan;
  const w = domaniWorld(plan ? { existingPlan: plan } : {});
  resetOven(w, options.oven ?? null);
  // L'ordine del DDT di un giro precedente non resta «in arrivo» negli altri compiti.
  clearDdtCase(w.orgId);
  if (options.crostataIncomplete) db(`delete from recipe_ingredients where recipe_id = '${w.recipes.crostata}'`);

  // Piani di oggi della fixture: via, poi l'eventuale piano in corso (la sfornata parte da lì).
  db(`delete from production_plans where organization_id = '${w.orgId}' and plan_date = ${ROME_TODAY} and notes = 'fixture turno'`);
  let todayPlanId: string | null = null;
  if (options.todayPlan) {
    todayPlanId = randomUUID();
    const rows = [
      options.todayPlan.brioche ? `('${todayPlanId}', '${w.recipes.brioche}', ${options.todayPlan.brioche}, 0)` : null,
      options.todayPlan.crostata ? `('${todayPlanId}', '${w.recipes.crostata}', ${options.todayPlan.crostata}, 1)` : null,
    ].filter(Boolean);
    db(`delete from production_plans where organization_id = '${w.orgId}' and plan_date = ${ROME_TODAY} and status in ('draft', 'in_progress');
        insert into production_plans (id, organization_id, plan_date, status, notes, created_by) values ('${todayPlanId}', '${w.orgId}', ${ROME_TODAY}, 'in_progress', 'fixture turno', '${w.ownerId}');
        insert into production_plan_items (production_plan_id, recipe_id, batch_count, sort_order) values ${rows.join(', ')}`);
  }

  // Prenotazioni della fixture: via tutte (anche quelle di giri precedenti), poi quelle del caso.
  db(`delete from customer_orders where organization_id = '${w.orgId}' and notes = 'fixture turno'`);
  const day = options.pickupsDay === 'today' ? ROME_TODAY : ROME_TOMORROW;
  const pickups: string[] = [];
  for (const p of options.pickups ?? MORNING) {
    const id = randomUUID();
    const items = [
      p.brioche ? `('${id}', '${w.recipes.brioche}', 'Brioche', ${p.brioche}, 0)` : null,
      p.crostata ? `('${id}', '${w.recipes.crostata}', 'Crostata', ${p.crostata}, 1)` : null,
      p.free ? `('${id}', null, ${q(p.free[0])}, ${p.free[1]}, 2)` : null,
    ].filter(Boolean);
    db(`insert into customer_orders (id, organization_id, customer_name, pickup_date, pickup_time, notes, status, created_by)
        values ('${id}', '${w.orgId}', ${q(p.customer)}, ${day}, ${p.time ? q(p.time) : 'null'}, 'fixture turno', '${p.status}', '${w.ownerId}');
        insert into customer_order_items (customer_order_id, recipe_id, description, quantity, sort_order) values ${items.join(', ')}`);
    pickups.push(id);
  }
  return { ...w, pickups, todayPlanId };
}

/** Stato di ogni prenotazione della fixture, per cliente: un piano salvato non deve cambiarlo. */
export function bookingStatuses(w: TurnoWorld): Record<string, string> {
  const rows = db(`select customer_name, status from customer_orders where organization_id = '${w.orgId}' and notes = 'fixture turno' order by customer_name`);
  return Object.fromEntries((rows ? rows.split('\n') : []).map((r) => r.split('|')));
}

/** Pezzi a banco (registro dei finiti) di una ricetta. */
export function counterPieces(w: TurnoWorld, recipeId: string): number {
  return Number(one(`select coalesce((select current_quantity from finished_goods_levels where organization_id = '${w.orgId}' and recipe_id = '${recipeId}'), 0)`) || '0');
}

/** Infornate postate e previste della riga Brioche del piano di oggi della fixture. */
export function todayBriochePosted(w: TurnoWorld): { batches: number; posted: number } | null {
  if (!w.todayPlanId) return null;
  const row = one(`select batch_count, coalesce(posted_batch_count, 0) from production_plan_items where production_plan_id = '${w.todayPlanId}' and recipe_id = '${w.recipes.brioche}'`);
  if (!row) return null;
  const [batches, posted] = row.split('|').map(Number);
  return { batches, posted };
}

/** Un piano qualsiasi: stato, dosi e dosi registrate della Brioche, pezzi messi a banco da quel piano. */
export function planFacts(w: TurnoWorld, planId: string): { status: string; batches: number; posted: number; output: number } {
  const [status, batches, posted, output] = one(`select p.status, coalesce(i.batch_count, 0), coalesce(i.posted_batch_count, 0),
      coalesce((select sum(quantity_delta) from finished_goods_movements m where m.organization_id = p.organization_id
                and m.reference_id = p.id and m.movement_type = 'production_output' and m.recipe_id = '${w.recipes.brioche}'), 0)
    from production_plans p left join production_plan_items i on i.production_plan_id = p.id and i.recipe_id = '${w.recipes.brioche}'
    where p.id = '${planId}'`).split('|');
  return { status, batches: Number(batches), posted: Number(posted), output: Number(output) };
}

/**
 * Movimenti dei finiti registrati per la Brioche sul piano di oggi della fixture (doppi carichi si vedono qui).
 * Solo quel piano: la prova del turno intero completa oggi il piano di DOMANI e il suo carico non conta.
 */
export function briocheOutputsToday(w: TurnoWorld): number[] {
  if (!w.todayPlanId) return [];
  const rows = db(`select quantity_delta from finished_goods_movements where organization_id = '${w.orgId}' and recipe_id = '${w.recipes.brioche}'
                   and movement_type = 'production_output' and reference_type = 'production_plan' and reference_id = '${w.todayPlanId}' order by created_at`);
  return rows ? rows.split('\n').map(Number) : [];
}

// ── Ricevimento per differenze: un DDT di 14 righe, due dubbie, contro un ordine inviato oggi ────────────
export const DDT_SUPPLIER = 'Ingrosso Turno E2E';
export const DDT_NUMBER = 'DDT-2026-1407';
/** [ingrediente, ordinato kg, sul DDT (null = illeggibile)] — riga 6 illeggibile, riga 11 associazione incerta e quantità diversa. */
export const DDT_LINES: [string, number, number | null][] = [
  ['Burro', 5, 5], ['Farina 00', 25, 25], ['Zucchero', 10, 10], ['Uova', 6, 6], ['Latte intero', 12, 12],
  ['Panna fresca', 4, null], ['Lievito di birra', 1, 1], ['Sale fino', 2, 2], ['Cioccolato fondente', 3, 3],
  ['Marmellata di albicocche', 4, 4], ['Mandorle pelate', 2, 2.5], ['Vaniglia', 0.1, 0.1], ['Miele', 2, 2], ['Burro di cacao', 1, 1],
];

export interface DdtCase { orderId: string; supplierId: string; ingredients: Record<string, string>; units: Record<string, string>; reading: { text: string; issues: { where: string; kind: string }[]; status: string } }

const kg = (n: number) => String(n).replace('.', ',');

/** Ordine inviato oggi al fornitore del DDT con le 14 righe, e la lettura della foto (fatta una volta). */
export function ddtCase(w: TurnoWorld): DdtCase {
  let supplierId = one(`select id from suppliers where organization_id = '${w.orgId}' and name = ${q(DDT_SUPPLIER)} limit 1`);
  if (!supplierId) {
    supplierId = randomUUID();
    db(`insert into suppliers (id, organization_id, name, email) values ('${supplierId}', '${w.orgId}', ${q(DDT_SUPPLIER)}, 'ingrosso.turno@example.test')`);
  }
  const ingredients: Record<string, string> = {};
  const units: Record<string, string> = {};
  for (const [name] of DDT_LINES) {
    let id = one(`select id from ingredient_products where organization_id = '${w.orgId}' and lower(name) = lower(${q(name)}) limit 1`);
    if (id) db(`update ingredient_products set is_active = true where id = '${id}'`);
    else {
      id = randomUUID();
      db(`insert into ingredient_products (id, organization_id, supplier_id, name, unit) values ('${id}', '${w.orgId}', '${supplierId}', ${q(name)}, 'kg')`);
    }
    ingredients[name] = id;
    // L'unità è quella con cui l'ingrediente è già gestito (il latte in litri): ordine e DDT la usano.
    units[name] = one(`select unit from ingredient_products where id = '${id}'`) || 'kg';
  }
  // Pratiche precedenti della fixture: ordini, ricevimenti e documenti del DDT tolti (il caso riparte da zero).
  clearDdtCase(w.orgId);
  const orderId = randomUUID();
  db(`insert into purchase_orders (id, organization_id, supplier_id, status, order_date, expected_date, notes, sent_at, dispatch_outcome, created_by)
      values ('${orderId}', '${w.orgId}', '${supplierId}', 'sent', ${ROME_TODAY} - 1, ${ROME_TODAY}, 'fixture turno ddt', now() - interval '1 day', 'delivered', '${w.ownerId}');
      insert into order_line_items (purchase_order_id, ingredient_product_id, quantity_ordered, quantity_received, unit) values
      ${DDT_LINES.map(([name, ordered]) => `('${orderId}', '${ingredients[name]}', ${ordered}, 0, '${units[name]}')`).join(', ')}`);
  const today = one(`select to_char(${ROME_TODAY}, 'DD/MM/YYYY')`);
  const text = [
    `${DDT_SUPPLIER.toUpperCase()} - Ingrosso alimentare`, 'DOCUMENTO DI TRASPORTO (DDT)', `Numero: ${DDT_NUMBER}    Data: ${today}`, '',
    'RIGA  DESCRIZIONE                  QTA      PREZZO    TOTALE',
    ...DDT_LINES.map(([name, , onDdt], i) => `${String(i + 1).padEnd(6)}${name.padEnd(29)}${onDdt === null ? `[illeggibile] ${units[name]}` : `${kg(onDdt)} ${units[name]}`}`),
  ].join('\n');
  return {
    orderId, supplierId, ingredients, units,
    reading: { text, issues: [{ where: 'riga 6, quantità', kind: 'illeggibile' }, { where: 'riga 11, descrizione', kind: 'associazione_incerta' }], status: 'parziale' },
  };
}

/** Ricevimenti e movimenti nati dall'ordine del DDT (un solo ricevimento atteso, anche dopo un ritentativo). */
export function ddtFacts(w: TurnoWorld, orderId: string): { receipts: number; movements: number; received: number } {
  const receipts = Number(one(`select count(*) from purchase_receipts where organization_id = '${w.orgId}' and purchase_order_id = '${orderId}'`) || '0');
  const movements = Number(one(`select count(*) from inventory_movements m join purchase_receipts r on r.id = m.reference_id where r.purchase_order_id = '${orderId}'`) || '0');
  const received = Number(one(`select coalesce(sum(quantity_received), 0) from order_line_items where purchase_order_id = '${orderId}'`) || '0');
  return { receipts, movements, received };
}
