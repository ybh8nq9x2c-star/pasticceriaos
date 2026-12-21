// Il registro delle azioni ammesse: forma di ogni voce e ciò che NON deve esserci.
import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
import { ACTIONS, ActionRefused, FORBIDDEN_REPLY, applyWrite, channelRule, fingerprintOf, getAction, previewWrite, runRead, userMessage } from '../registry';
import type { ActionContext } from '../contract';
import { CATALOG, TODAY } from './fixtures';

const ctx: ActionContext = { today: TODAY, now: new Date(`${TODAY}T08:00:00Z`), userId: 'u', organizationId: 'o', catalog: CATALOG, source: null, requestKey: '00000000-0000-4000-8000-000000000000' };

describe('registro delle azioni WhatsApp', () => {
  it('ogni voce ha id stabile, schema, ruoli, effetti dichiarati e servizio di dominio', () => {
    expect(ACTIONS.size).toBe(97);
    for (const [id, action] of ACTIONS) {
      expect(action.id).toBe(id);
      expect(id).toMatch(/^[a-z]+(\.[a-z_]+)+$/);
      // ADR 015: la matrice è esplicita. Consultazioni a chi fa parte dell'organizzazione,
      // scritture a chi può scrivere anche dal sito; il viewer non scrive mai.
      expect(action.roles, action.id).toEqual(['analytics.telegram_groups', 'analytics.telegram_lot_value', 'analytics.telegram_price_history', 'analytics.telegram_price_scenario', 'analytics.telegram_recipe_standard', 'analytics.telegram_scenario','analytics.period_result','analytics.telegram_quotes','analytics.telegram_report','purchases.history'].includes(id) ? ['owner']
        : action.kind === 'read' ? ['owner', 'baker', 'viewer'] : ['owner', 'baker']);
      if (id.startsWith('analytics.')) expect(action.kind).toBe('read');
      expect(action.effects.length, id).toBeGreaterThan(15);
      expect(action.service, id).toMatch(/^[a-zA-Z-]+\.[a-zA-Z]+/);
      expect(typeof action.schema.parse, id).toBe('function');
      if (action.kind === 'read') expect(typeof action.answer, id).toBe('function');
      else { expect(typeof action.preview, id).toBe('function'); expect(typeof action.apply, id).toBe('function'); }
    }
  });

  it('gli id sono quelli dichiarati (un id rinominato romperebbe i pulsanti già inviati)', () => {
    expect([...ACTIONS.keys()].sort()).toEqual([
      'analytics.period_result', 'analytics.production_need', 'analytics.stock_value',
      'analytics.telegram_groups', 'analytics.telegram_lot_value', 'analytics.telegram_price_history', 'analytics.telegram_price_scenario', 'analytics.telegram_production', 'analytics.telegram_quotes', 'analytics.telegram_receipts', 'analytics.telegram_recipe_output', 'analytics.telegram_recipe_scale', 'analytics.telegram_recipe_standard', 'analytics.telegram_report', 'analytics.telegram_sales', 'analytics.telegram_scenario', 'analytics.telegram_stock_delta',
      'bookings.assign_recipe', 'bookings.balance', 'bookings.coverage', 'bookings.create', 'bookings.payment', 'bookings.plan', 'bookings.query', 'bookings.reschedule', 'bookings.set_status',
      'catalog.add_from_document', 'catalog.ingredient_info',
      'costs.recipe_change', 'costs.recipe_margin',
      'counter.close', 'counter.remaining', 'counter.waste',
      'documents.apply_ddt_prices', 'documents.apply_prices', 'documents.archive', 'documents.archive_source', 'documents.confirm_vat', 'documents.invoice_steps', 'documents.match', 'documents.query', 'documents.resolve_anomaly',
      'fiscal.regime', 'fiscal.vat_month',
      'inventory.count', 'inventory.expiring', 'inventory.low_stock', 'inventory.movements', 'inventory.stock', 'inventory.waste',
      'orders.cancel', 'orders.draft_create', 'orders.from_plan', 'orders.send', 'orders.shared_place', 'orders.status',
      'production.allergens', 'production.apply_template', 'production.coverage', 'production.make_preparation', 'production.output_actual', 'production.oven_availability', 'production.oven_check', 'production.oven_profile_save', 'production.plan_check', 'production.plan_complete', 'production.plan_move', 'production.plan_set', 'production.plan_view', 'production.preparations', 'production.quick_produce', 'production.requirements', 'production.simulate',
      'purchases.history', 'purchases.spend', 'queue.causes', 'quotes.decide', 'quotes.query', 'quotes.save',
      'receipts.open', 'receipts.open_from_document', 'receipts.practice', 'receipts.practice_open', 'receipts.prepare_shared', 'receipts.query', 'receipts.receive_all', 'receipts.receive_document', 'receipts.record', 'receipts.record_without_order',
      'recipes.import', 'recipes.set_yield', 'recipes.view', 'sales.receipts', 'sales.record', 'sales.summary', 'sales.top_products', 'summary.today',
    ]);
  });

  it('nessuna voce per fornitori o impostazioni, e nessun servizio che li scriva', () => {
    for (const [id, action] of ACTIONS) {
      expect(id, id).not.toMatch(/supplier|fornitor|setting|impostaz|threshold|soglia|member|role|pos\b|link|price_list|listino|template_save/i);
      expect(action.service, id).not.toMatch(/createSupplier|updateSupplier|deactivateSupplier|connectSupplier|updateThreshold|saveWeekTemplate|updateOrganization|inviteMember|updateMemberRole|upsertPrice|savePosConfig/);
    }
  });

  it('gli schemi sono chiusi: un campo in più («crea il fornitore») è rifiutato', async () => {
    for (const [id, action] of ACTIONS) {
      const parsed = action.schema.safeParse({ createSupplier: true, supplierName: 'Rossi Nuovo', __proto__: null });
      expect(parsed.success, id).toBe(false);
    }
    await expect(previewWrite('orders.draft_create', { supplierId: 's-molino', createSupplier: true }, 'owner', ctx)).rejects.toMatchObject({ reason: 'schema' });
  });

  it('azione sconosciuta, ruolo diverso dal titolare, lettura usata come scrittura: rifiutate prima di ogni servizio', async () => {
    expect(() => getAction('suppliers.create')).toThrow(ActionRefused);
    await expect(runRead('suppliers.create', {}, 'owner', ctx)).rejects.toMatchObject({ reason: 'unknown_action' });
    await expect(previewWrite('settings.update', {}, 'owner', ctx)).rejects.toMatchObject({ reason: 'unknown_action' });
    await expect(applyWrite('catalog.createSupplier', {}, 'owner', ctx)).rejects.toMatchObject({ reason: 'unknown_action' });
    // Un ruolo che non esiste non passa da nessuna porta, nemmeno in lettura.
    for (const role of ['admin', 'counter', '']) {
      await expect(runRead('inventory.stock', { ingredientProductIds: [] }, role, ctx), role).rejects.toMatchObject({ reason: 'role' });
      await expect(previewWrite('inventory.count', {}, role, ctx), role).rejects.toMatchObject({ reason: 'role' });
      await expect(applyWrite('inventory.count', {}, role, ctx), role).rejects.toMatchObject({ reason: 'role' });
    }
    // Il viewer non acquista facoltà di scrittura: rifiutato per ruolo PRIMA di guardare i dati,
    // in anteprima e in applicazione (anche chiamando direttamente il gestore).
    for (const action of [...ACTIONS.values()].filter((a) => a.kind === 'write')) {
      await expect(previewWrite(action.id, {}, 'viewer', ctx), action.id).rejects.toMatchObject({ reason: 'role' });
      await expect(applyWrite(action.id, {}, 'viewer', ctx), action.id).rejects.toMatchObject({ reason: 'role' });
    }
    // Il baker scrive con il proprio ruolo: il rifiuto qui è sui dati mancanti, non sul ruolo.
    {
      const role = 'baker';
      await expect(previewWrite('inventory.count', {}, role, ctx), role).rejects.toMatchObject({ reason: 'schema' });
    }
    await expect(runRead('inventory.count', {}, 'owner', ctx)).rejects.toBeInstanceOf(ActionRefused);
    await expect(previewWrite('inventory.stock', {}, 'owner', ctx)).rejects.toBeInstanceOf(ActionRefused);
    await expect(applyWrite('inventory.stock', {}, 'owner', ctx)).rejects.toBeInstanceOf(ActionRefused);
  });

  it('i divieti applicati dal database diventano le due frasi dell\'incarico', () => {
    expect(channelRule({ pgCode: 'P0260' })).toBe('suppliers');
    expect(channelRule({ pgCode: 'P0261' })).toBe('settings');
    expect(channelRule({ pgCode: '23505' })).toBeNull();
    expect(channelRule(new Error('x'))).toBeNull();
    expect(userMessage({ pgCode: 'P0260' })).toContain('Da questa chat non si possono aggiungere nuovi fornitori, neppure indirettamente.');
    expect(userMessage({ pgCode: 'P0261' })).toContain('Da questa chat non si possono modificare le impostazioni.');
    expect(FORBIDDEN_REPLY.suppliers).toMatch(/^Da questa chat non si possono aggiungere nuovi fornitori, neppure indirettamente\./);
    expect(FORBIDDEN_REPLY.settings).toMatch(/^Da questa chat non si possono modificare le impostazioni\./);
    // Un errore tecnico non espone dettagli interni.
    expect(userMessage(new Error('relation "suppliers" violates'))).toBe('Qualcosa non ha funzionato per un problema tecnico.');
  });

  it('l\'impronta cambia se cambiano i valori o lo stato letto', () => {
    const a = fingerprintOf({ quantity: 8 }, { stock: 12 });
    expect(fingerprintOf({ quantity: 8 }, { stock: 12 })).toBe(a);
    expect(fingerprintOf({ quantity: 9 }, { stock: 12 })).not.toBe(a);
    expect(fingerprintOf({ quantity: 8 }, { stock: 11 })).not.toBe(a);
  });
});
