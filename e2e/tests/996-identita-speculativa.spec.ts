// =============================================================================
// e2e/tests/996-identita-speculativa.spec.ts — navigazione rapida, identità speculativa.
// Middleware e pagine leggono appartenenza e tipo di account INSIEME alla verifica Auth,
// usando l'id scritto nel token. Qui il caso che conta: una sessione revocata nel server
// Auth con un token di accesso ancora valido (firma e scadenza a posto) non deve aprire
// nessuna pagina, né col clic dal menu (navigazione interna e prefetch) né col caricamento
// diretto. Solo la sessione di QUESTO contesto viene chiusa (le altre del seed restano).
// =============================================================================
import { execFileSync } from 'node:child_process';
import { test, expect } from '@playwright/test';
import { BAKERY } from '../helpers/accounts';
import { login } from '../helpers/flows';

const container = process.env.E2E_LOCAL_DB_CONTAINER;
const db = (sql: string) => execFileSync(
  'docker', ['exec', container!, 'psql', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-qAt', '-c', sql],
  { encoding: 'utf8' },
).trim();

test.describe('Identità speculativa — la verifica Auth decide sempre', () => {
  test.skip(!container?.startsWith('supabase_db_bakeryos'), 'revoca di una sessione: solo sullo stack locale (scripts/e2e/local.sh)');
  test.use({ storageState: { cookies: [], origins: [] } });

  test('sessione revocata con token ancora valido: niente pagine, si torna al login', async ({ page }) => {
    const email = BAKERY.email.replace(/'/g, '');
    const t0 = db('select now()');
    await login(page, BAKERY.email, BAKERY.password);
    await page.goto('/dashboard');
    await expect(page.getByTestId('today-focus')).toBeVisible({ timeout: 30_000 });

    // Chiude nel server Auth la sessione appena aperta (il cookie e il token restano nel browser).
    const closed = db(`with d as (delete from auth.sessions where user_id = (select id from auth.users where email = '${email}')
                       and created_at >= '${t0}'::timestamptz returning 1) select count(*) from d`);
    expect(Number(closed)).toBeGreaterThan(0);

    // Clic dal menu: navigazione interna (RSC) verso una pagina con dati.
    const banco = page.locator('nav a[href="/banco"]').first();
    await banco.click();
    await page.waitForURL((u) => u.pathname.startsWith('/login'), { timeout: 30_000 });
    await expect(page.locator('#vendita')).toHaveCount(0);

    // Caricamento diretto di un'altra pagina: stesso esito.
    await page.goto('/inventory');
    await expect(page).toHaveURL(/\/login/);
    await expect(page.locator('#stock-search-q')).toHaveCount(0);
  });

  test('token da rinnovare: un solo refresh, cookie riscritto, nessun ritorno al login', async ({ page, context }) => {
    await login(page, BAKERY.email, BAKERY.password);
    const auth = (await context.cookies()).find((c) => /^sb-.*-auth-token$/.test(c.name));
    expect(auth, 'cookie di sessione in un solo pezzo (formato verificato: base64-<json>)').toBeTruthy();
    const decode = (v: string) => JSON.parse(Buffer.from(v.replace(/^base64-/, ''), 'base64url').toString()) as { access_token: string; expires_at: number };
    const session = decode(auth!.value);
    const sid = JSON.parse(Buffer.from(session.access_token.split('.')[1], 'base64url').toString()).session_id as string;
    expect(sid).toMatch(/^[0-9a-f-]{36}$/);
    const refreshRows = () => Number(db(`select count(*) from auth.refresh_tokens where session_id = '${sid}'`));
    const before = refreshRows();

    // La sessione risulta scaduta per il client (expires_at nel passato): la prossima richiesta deve rinnovarla.
    const expired = { ...session, expires_at: Math.floor(Date.now() / 1000) - 60 };
    await context.addCookies([{ ...auth!, value: 'base64-' + Buffer.from(JSON.stringify(expired)).toString('base64url') }]);

    await page.goto('/dashboard');
    await expect(page).not.toHaveURL(/\/login/);
    await expect(page.getByTestId('today-focus')).toBeVisible({ timeout: 30_000 });
    const renewed = decode((await context.cookies()).find((c) => c.name === auth!.name)!.value);
    expect(renewed.expires_at).toBeGreaterThan(Math.floor(Date.now() / 1000) + 600);
    expect(refreshRows() - before, 'un solo rinnovo per la richiesta del documento').toBe(1);

    // Navigazione interna dopo il rinnovo: nessun altro refresh, nessun login.
    await page.locator('nav a[href="/banco"]').first().click();
    await page.waitForURL((u) => u.pathname === '/banco', { timeout: 30_000 });
    await expect(page.locator('#vendita')).toBeVisible({ timeout: 30_000 });
    expect(refreshRows() - before).toBe(1);
  });
});
