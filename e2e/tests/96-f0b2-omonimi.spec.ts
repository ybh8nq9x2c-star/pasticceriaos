// =============================================================================
// /inventory — omonimi di fornitori diversi divisi dal confine di pagina (PERFORMANCE_REVIEW.md, B4).
//
// Le scorte registrate si leggono a pagine da 50 nel DB: due omonimi possono finire uno in fondo
// alla pagina 1 e l'altro in cima alla pagina 2, e contare gli omonimi della sola pagina non li
// distingue. Ogni riga mostra il SUO fornitore quando c'è (mai inventato) e porta il SUO id
// nell'azione. Il nome è unico per pasticceria e sensibile alle maiuscole
// (ingredient_products_name_org_key): gli omonimi sono «Burro» e «burro».
//
// Pasticceria sintetica propria (utente @example.test con password casuale, dati via psql),
// così le altre spec non cambiano. Solo stack locale di scripts/e2e/local.sh.
// =============================================================================
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { login } from '../helpers/flows';

const container = process.env.E2E_LOCAL_DB_CONTAINER;
const db = (sql: string) => execFileSync(
  'docker', ['exec', '-i', container!, 'psql', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-qAt'],
  { input: sql, encoding: 'utf8' },
).trim();

test.use({ storageState: { cookies: [], origins: [] } });

test.describe('F0b-2 · omonimi su pagine diverse', () => {
  test.skip(!container?.startsWith('supabase_db_bakeryos'), 'omonimi: solo sullo stack locale (scripts/e2e/local.sh)');

  const orgId = randomUUID();
  const userId = randomUUID();
  const email = `omonimi-${randomBytes(4).toString('hex')}@example.test`;
  const password = `Om-${randomBytes(12).toString('hex')}`;
  const [s1, s2] = [randomUUID(), randomUUID()];
  /** id → fornitore atteso (null = senza fornitore). */
  let truth = new Map<string, string | null>();

  test.beforeAll(() => {
    db(`
      insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at,
        confirmation_token, recovery_token, email_change_token_new, email_change, raw_app_meta_data, raw_user_meta_data)
      values ('00000000-0000-0000-0000-000000000000', '${userId}', 'authenticated', 'authenticated', '${email}',
        extensions.crypt('${password}', extensions.gen_salt('bf')), now(), now(), now(), '', '', '', '', '{"provider":"email","providers":["email"]}', '{}');
      insert into organizations (id, name, slug) values ('${orgId}', 'Pasticceria Omonimi E2E', 'e2e-omonimi-${orgId.slice(0, 8)}');
      insert into org_members (organization_id, user_id, role) values ('${orgId}', '${userId}', 'owner');
      insert into suppliers (id, organization_id, name, email) values
        ('${s1}', '${orgId}', 'Molino Primo', 'omonimi-f1-${orgId.slice(0, 8)}@example.test'),
        ('${s2}', '${orgId}', 'Caseificio Secondo', 'omonimi-f2-${orgId.slice(0, 8)}@example.test');
      -- 49 nomi prima di «burro» (il primo senza fornitore), i due omonimi, 10 nomi dopo: pagina da 50.
      insert into ingredient_products (organization_id, supplier_id, name, unit, unit_price, is_active)
      select '${orgId}', case when g = 1 then null else '${s1}'::uuid end, 'A ' || lpad(g::text, 2, '0'), 'kg', 1, true from generate_series(1, 49) g;
      insert into ingredient_products (organization_id, supplier_id, name, unit, unit_price, is_active) values
        ('${orgId}', '${s1}', 'Burro', 'kg', 1, true), ('${orgId}', '${s2}', 'burro', 'kg', 1, true);
      insert into ingredient_products (organization_id, supplier_id, name, unit, unit_price, is_active)
      select '${orgId}', '${s2}', 'c ' || lpad(g::text, 2, '0'), 'kg', 1, true from generate_series(1, 10) g;
      insert into inventory_levels (organization_id, ingredient_product_id, unit, current_quantity, min_threshold)
      select '${orgId}', id, 'kg', 5, 0 from ingredient_products where organization_id = '${orgId}'
      on conflict (organization_id, ingredient_product_id) do update set current_quantity = 5, min_threshold = 0;
    `);
    truth = new Map(db(`select i.id || '|' || coalesce(s.name, '') from ingredient_products i left join suppliers s on s.id = i.supplier_id
                        where i.organization_id = '${orgId}'`).split('\n').map((l) => { const [id, s] = l.split('|'); return [id, s || null]; }));
  });

  /** Righe registrate della pagina: nome, fornitore mostrato e id dall'azione. */
  async function rowsOf(page: Page, n: number) {
    await page.goto(`/inventory?vista=tutti&pagina=${n}`);
    const rows = page.getByTestId('inventory-all-stock').getByTestId('inventory-row');
    await expect(rows.first()).toBeVisible();
    return rows.evaluateAll((els) => els.map((el) => ({
      name: el.querySelector('p.font-semibold')?.textContent?.trim() ?? '',
      // Il paragrafo subito sotto il nome (data-testid="inventory-row-supplier"): stesso selettore
      // anche per la pagina precedente alla correzione, che non aveva il data-testid.
      supplier: el.querySelector('p.font-semibold + p')?.textContent?.trim() ?? null,
      href: el.querySelector('[data-testid="inventory-row-action"]')?.getAttribute('href') ?? '',
    })));
  }
  const idOf = (href: string) => href.match(/\/inventory\/scheda\/materia\/([^/?#]+)$/)?.[1] ?? '';

  test('ogni omonimo mostra il suo fornitore e porta il suo id; nessun fornitore inventato', async ({ page }) => {
    await login(page, email, password);
    const p1 = await rowsOf(page, 1);
    const p2 = await rowsOf(page, 2);
    expect(p1).toHaveLength(50);
    expect(p2).toHaveLength(11);

    const homonyms = [p1[49], p2[0]];
    expect(homonyms.map((r) => r.name.toLowerCase())).toEqual(['burro', 'burro']);
    // Su ciascuna pagina il nome compare una volta sola: la pagina da sola non vede l'omonimo.
    expect(p1.filter((r) => r.name.toLowerCase() === 'burro')).toHaveLength(1);
    expect(p2.filter((r) => r.name.toLowerCase() === 'burro')).toHaveLength(1);
    const homonymIds = homonyms.map((r) => idOf(r.href));
    expect(new Set(homonymIds).size).toBe(2);
    for (const r of homonyms) expect(r.supplier).toBe(truth.get(idOf(r.href)));
    expect(new Set(homonyms.map((r) => r.supplier))).toEqual(new Set(['Molino Primo', 'Caseificio Secondo']));

    // Tutte le righe: il fornitore è quello dell'anagrafica della riga, anche per i nomi unici;
    // senza fornitore non compare nulla.
    for (const r of [...p1, ...p2]) {
      const id = idOf(r.href);
      expect(truth.has(id)).toBe(true);
      expect(r.supplier).toBe(truth.get(id));
    }
    expect(p1.find((r) => r.name === 'A 01')?.supplier).toBeNull();
  });
});
