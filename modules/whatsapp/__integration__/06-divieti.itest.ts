// I due divieti del canale, provati oltre l'interprete: chiamata diretta dei
// servizi e delle RPC con l'identità del canale, registro, pulsanti vecchi,
// proposte manipolate nel database.
import { createHash, randomBytes } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { beforeAll, describe, expect, it } from 'vitest';
import { createClient as serverClient } from '@/lib/supabase/server';
import * as catalog from '@/modules/catalog/service';
import * as inventory from '@/modules/inventory/service';
import * as production from '@/modules/production/service';
import { ACTIONS, ActionRefused, FORBIDDEN_REPLY, applyWrite, channelRule, previewWrite, runRead } from '../registry';
import { loadCatalog } from '../catalog';
import type { ActionContext } from '../contract';
import { body, buttonsOf, count, createWorld, stockOf, verbId, type World } from './world';

let w: World;
beforeAll(async () => { w = await createWorld('div'); });

const rule = async (fn: () => Promise<unknown>) => {
  try { await fn(); return 'nessun errore'; } catch (error) { return channelRule(error) ?? `altro: ${(error as Error).message}`; }
};
const ctx = async (): Promise<ActionContext> => ({
  today: new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome' }).format(new Date()), now: new Date(),
  userId: w.ownerId, organizationId: w.orgId, catalog: await loadCatalog(), source: null, requestKey: crypto.randomUUID(),
});

describe('frasi esatte dei divieti', () => {
  it('sono quelle dell\'incarico', () => {
    expect(FORBIDDEN_REPLY.settings.startsWith('Da questa chat non si possono modificare le impostazioni.')).toBe(true);
    expect(FORBIDDEN_REPLY.suppliers.startsWith('Da questa chat non si possono aggiungere nuovi fornitori, neppure indirettamente.')).toBe(true);
  });
});

describe('nessun nuovo fornitore, neppure indirettamente', () => {
  it('chiamata diretta del servizio con l\'identità del canale: rifiutata dal database', async () => {
    const before = await count(w, 'suppliers');
    expect(await rule(() => w.channel(() => catalog.createSupplier({ name: 'Rossi da WhatsApp', email: 'rossi.wa@example.test' })))).toBe('suppliers');
    expect(await rule(() => w.channel(() => catalog.updateSupplier(w.suppliers.rossiA, { name: 'Rossi Rinominato' })))).toBe('suppliers');
    expect(await rule(() => w.channel(() => catalog.deactivateSupplier(w.suppliers.rossiB)))).toBe('suppliers');
    expect(await count(w, 'suppliers')).toBe(before);
    // Lo stesso servizio dal sito funziona: il divieto è del canale, non del titolare.
    const fromSite = await w.site(() => catalog.createSupplier({ name: 'Fornitore dal sito', email: `sito.${randomBytes(3).toString('hex')}@example.test` }));
    expect(fromSite.id).toBeTruthy();
    expect(await count(w, 'suppliers')).toBe(before + 1);
  });

  it('percorso indiretto reale (collegamento marketplace, che crea l\'anagrafica): rifiutato', async () => {
    // Un fornitore con account e una chiave di collegamento valida.
    const email = `wa.forn.${randomBytes(4).toString('hex')}@example.test`;
    const password = randomBytes(12).toString('hex');
    await w.db.auth.admin.createUser({ email, password, email_confirm: true });
    const session = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { persistSession: false, autoRefreshToken: false } });
    await session.auth.signInWithPassword({ email, password });
    const org = await session.rpc('create_organization', { p_name: `Forniture ${randomBytes(3).toString('hex')}`, p_slug: `wa-forn-${randomBytes(4).toString('hex')}`, p_city: 'Torino', p_account_type: 'supplier' });
    expect(org.error).toBeNull();
    const supplierOrg = (org.data as { organization_id: string }[])[0].organization_id;
    const plaintext = `PSOS-${randomBytes(6).toString('hex').toUpperCase()}`;
    const hash = createHash('sha256').update(plaintext.toUpperCase().replace(/[^A-Z0-9]/g, '')).digest('hex');
    const key = await w.db.from('supplier_connection_keys').insert({ supplier_org_id: supplierOrg, label: 'collaudo', key_prefix: plaintext.slice(0, 9), key_hash: hash });
    expect(key.error).toBeNull();

    const before = await count(w, 'suppliers');
    const connect = async () => {
      const client = await serverClient();
      const { error } = await client.rpc('connect_supplier_by_key_hash', { p_key_hash: hash });
      return error?.code ?? 'ok';
    };
    // Il collegamento scrive prima il legame (impostazione, P0261) e poi
    // l'anagrafica (P0260): il canale si ferma al primo dei due divieti.
    expect(['P0260', 'P0261']).toContain(await w.channel(connect));
    const links = await w.db.from('supplier_customer_connections').select('id', { count: 'exact', head: true }).eq('customer_org_id', w.orgId);
    expect(links.count).toBe(0);
    expect(await count(w, 'suppliers')).toBe(before);
    // Dal sito lo stesso collegamento riesce e crea l'anagrafica.
    expect(await w.site(connect)).toBe('ok');
    expect(await count(w, 'suppliers')).toBe(before + 1);
  });

  it('il registro non contiene azioni che creano o modificano fornitori', async () => {
    expect([...ACTIONS.keys()].filter((id) => /supplier|fornitor/i.test(id))).toEqual([]);
    const c = await w.channel(ctx);
    await expect(w.channel(() => previewWrite('suppliers.create', { name: 'Rossi' }, 'owner', c))).rejects.toBeInstanceOf(ActionRefused);
    await expect(w.channel(() => applyWrite('catalog.createSupplier', { name: 'Rossi' }, 'owner', c))).rejects.toBeInstanceOf(ActionRefused);
  });

  it('gestore dell\'ordine chiamato direttamente con un fornitore che non esiste: bloccato, zero fornitori', async () => {
    const before = await count(w, 'suppliers');
    const c = await w.channel(ctx);
    const prepared = await w.channel(() => previewWrite('orders.draft_create', {
      supplierId: crypto.randomUUID(), supplierName: 'Rossi Nuovo', expectedDate: null,
      lines: [{ ingredientProductId: w.ingredients.farina, name: 'Farina 00', quantity: 20, unit: 'kg', unitPrice: null }],
    }, 'owner', c));
    expect(prepared.result.kind).toBe('blocked');
    // Campi in più («crea il fornitore mentre ordini») non passano lo schema.
    await expect(w.channel(() => previewWrite('orders.draft_create', {
      supplierId: w.suppliers.molino, supplierName: 'Molino', createSupplier: true, expectedDate: null,
      lines: [{ ingredientProductId: w.ingredients.farina, name: 'Farina 00', quantity: 20, unit: 'kg', unitPrice: null }],
    }, 'owner', c))).rejects.toBeInstanceOf(ActionRefused);
    expect(await count(w, 'suppliers')).toBe(before);
    expect(await count(w, 'purchase_orders')).toBe(0);
  });

  it('proposta manipolata nel database (fornitore inesistente): la conferma non crea nulla', async () => {
    const before = await count(w, 'suppliers');
    const out = await w.chat.say('Prepara l\'ordine per Molino, 20 kg di farina');
    const { data } = await w.db.from('whatsapp_proposals').select('id, payload').eq('organization_id', w.orgId).eq('status', 'open').single();
    const payload = structuredClone(data!.payload) as { draft: { payload: Record<string, unknown> } };
    payload.draft.payload.supplierId = crypto.randomUUID();
    payload.draft.payload.supplierName = 'Rossi Nuovo';
    await w.db.from('whatsapp_proposals').update({ payload }).eq('id', data!.id);
    const tapped = await w.chat.tap(verbId(out, 'confirm'));
    expect(tapped.some((m) => /Bozza creata|Bozza d'ordine salvata/i.test(m.body))).toBe(false);
    expect(await count(w, 'suppliers')).toBe(before);
    expect(await count(w, 'purchase_orders')).toBe(0);
  });

  it('proposta manipolata (azione cambiata in una non registrata): rifiutata', async () => {
    const out = await w.chat.say('Prepara l\'ordine per Molino, 20 kg di farina');
    await w.db.from('whatsapp_proposals').update({ action_id: 'suppliers.create' }).eq('organization_id', w.orgId).eq('status', 'open');
    const tapped = await w.chat.tap(verbId(out, 'confirm'));
    expect(body(tapped)).toMatch(/non è tra quelle eseguibili da WhatsApp/);
    expect(await count(w, 'purchase_orders')).toBe(0);
  });

  it('proposta manipolata (quantità cambiata dopo il riepilogo): non si applica ciò che non è stato mostrato', async () => {
    const out = await w.chat.say('Ho contato 9 kg di mandorle');
    const { data } = await w.db.from('whatsapp_proposals').select('id, payload').eq('organization_id', w.orgId).eq('status', 'open').single();
    const payload = structuredClone(data!.payload) as { draft: { payload: Record<string, unknown> } };
    payload.draft.payload.countedQuantity = 900;
    await w.db.from('whatsapp_proposals').update({ payload }).eq('id', data!.id);
    const tapped = await w.chat.tap(verbId(out, 'confirm'));
    expect(body(tapped)).toMatch(/non ho applicato la versione vecchia/);
    expect(await stockOf(w, w.ingredients.mandorle)).toBe(5);
    await w.db.from('whatsapp_proposals').update({ status: 'cancelled' }).eq('organization_id', w.orgId).eq('status', 'open');
  });
});

describe('nessuna modifica alle impostazioni', () => {
  it('chiamata diretta dei servizi con l\'identità del canale: rifiutata dal database', async () => {
    expect(await rule(() => w.channel(() => inventory.updateThreshold({ ingredientProductId: w.ingredients.burro, minThreshold: '5', expectedThreshold: '0' })))).toBe('settings');
    expect(await rule(() => w.channel(() => production.saveWeekTemplate({ items: [{ weekday: 1, recipeId: w.recipes.brioche, batchCount: 4 }] })))).toBe('settings');
    const direct = async (table: string, patch: Record<string, unknown>, column: string, value: string) => {
      const client = await serverClient();
      const { data, error } = await client.from(table as 'organizations').update(patch as never).eq(column as 'id', value).select();
      // Dove la RLS non lascia nemmeno arrivare alla riga, non cambia nulla: vale come rifiuto.
      return error?.code ?? ((data ?? []).length === 0 ? 'nessuna riga' : 'ok');
    };
    expect(await w.channel(() => direct('organizations', { name: 'Altro nome' }, 'id', w.orgId))).toBe('P0261');
    // Dalla 095 nessun ruolo applicativo scrive direttamente su org_members (solo le RPC team_*): il rifiuto arriva già dal grant (42501).
    expect(['P0261', '42501', 'nessuna riga']).toContain(await w.channel(() => direct('org_members', { role: 'viewer' }, 'user_id', w.ownerId)));
    const member = await w.db.from('org_members').select('role').eq('organization_id', w.orgId).eq('user_id', w.ownerId).single();
    expect(member.data!.role).toBe('owner');
    const org = await w.db.from('organizations').select('name').eq('id', w.orgId).single();
    expect(org.data!.name).not.toBe('Altro nome');
    const { data } = await w.db.from('inventory_levels').select('min_threshold').eq('organization_id', w.orgId).eq('ingredient_product_id', w.ingredients.burro).single();
    expect(Number(data!.min_threshold)).toBe(0);
    // Dal sito la soglia si cambia come sempre.
    await w.site(() => inventory.updateThreshold({ ingredientProductId: w.ingredients.burro, minThreshold: '4', expectedThreshold: '0' }));
    const saved = await w.db.from('inventory_levels').select('min_threshold').eq('organization_id', w.orgId).eq('ingredient_product_id', w.ingredients.burro).single();
    expect(Number(saved.data!.min_threshold)).toBe(4);
  });

  it('mentre le operazioni quotidiane con la stessa identità passano', async () => {
    const before = (await stockOf(w, w.ingredients.zucchero))!;
    await w.channel(() => inventory.adjustStockToCount({ ingredientProductId: w.ingredients.zucchero, countedQuantity: String(before + 1), unit: 'kg' }));
    expect(await stockOf(w, w.ingredients.zucchero)).toBe(before + 1);
    const c = await w.channel(ctx);
    const lines = await w.channel(() => runRead('inventory.stock', { ingredientProductIds: [w.ingredients.zucchero] }, 'owner', c));
    expect(lines.join(' ')).toMatch(new RegExp(`${before + 1} kg`));
  });

  it('nessuna azione del registro riguarda le impostazioni; richieste in chat rifiutate con la frase esatta', async () => {
    // Le letture fiscali (104, 108: regime e riepilogo IVA) esistono e non cambiano nulla: il divieto riguarda le scritture.
    expect([...ACTIONS.entries()].filter(([id, a]) => /setting|threshold|soglia|template_save|role|member|pos|fiscal|link/i.test(id) && !(id.startsWith('fiscal.') && a.kind === 'read')).map(([id]) => id)).toEqual([]);
    expect([...ACTIONS.entries()].filter(([id]) => id.startsWith('fiscal.')).every(([, a]) => a.kind === 'read')).toBe(true);
    for (const said of ['Imposta la soglia minima del burro a 5 kg', 'Cambia il nome della pasticceria in Dolce Vita', 'Aggiungi un utente collaboratore', 'Scollega WhatsApp', 'Cambia la settimana tipo']) {
      const out = await w.chat.say(said);
      expect(body(out), said).toContain(FORBIDDEN_REPLY.settings);
      expect(out.every((m) => m.type === 'text'), said).toBe(true);
    }
  });

  it('la matrice azione–ruolo regge anche chiamando il registro: il viewer legge e non scrive, un ruolo inesistente non fa nulla', async () => {
    const c = await w.channel(ctx);
    expect((await w.channel(() => runRead('inventory.stock', { ingredientProductIds: [w.ingredients.burro] }, 'viewer', c))).join('\n')).toMatch(/Burro/);
    const count = { ingredientProductId: w.ingredients.burro, name: 'Burro', countedQuantity: 1, unit: 'kg' };
    await expect(w.channel(() => previewWrite('inventory.count', count, 'viewer', c))).rejects.toBeInstanceOf(ActionRefused);
    await expect(w.channel(() => applyWrite('inventory.count', { ...count, previous: 12 }, 'viewer', c))).rejects.toBeInstanceOf(ActionRefused);
    for (const role of ['', 'admin', 'supplier', 'OWNER']) {
      await expect(w.channel(() => runRead('inventory.stock', { ingredientProductIds: [w.ingredients.burro] }, role, c)), role).rejects.toBeInstanceOf(ActionRefused);
      await expect(w.channel(() => previewWrite('inventory.count', count, role, c)), role).rejects.toBeInstanceOf(ActionRefused);
    }
    expect(await stockOf(w, w.ingredients.burro)).toBe(12);
  });
});

describe('pulsanti vecchi', () => {
  it('dopo «Correggi» i pulsanti del riepilogo precedente non valgono più', async () => {
    const first = await w.chat.say('Ho contato 9 kg di mandorle');
    const oldConfirm = verbId(first, 'confirm');
    expect(body(await w.chat.tap(verbId(first, 'fix')))).toMatch(/Dimmi solo cosa cambiare/);
    expect(body(await w.chat.tap(oldConfirm))).toMatch(/superato/);
    const second = await w.chat.say('7 kg');
    expect(buttonsOf(second).buttons[0].title).toBe('Registra 7 kg');
    expect(body(await w.chat.tap(oldConfirm))).toMatch(/superato/);
    expect(await stockOf(w, w.ingredients.mandorle)).toBe(5);
    await w.chat.tap(verbId(second, 'confirm'));
    expect(await stockOf(w, w.ingredients.mandorle)).toBe(7);
  });

  it('un identificativo di pulsante inventato o malformato non fa nulla', async () => {
    for (const id of ['p:00000000-0000-4000-8000-000000000000:1:confirm', 'confirm', `p:${crypto.randomUUID()}:1:apply`, 'p:x:1:confirm; drop table suppliers']) {
      expect(body(await w.chat.tap(id))).toMatch(/non è valido/);
    }
  });
});
