// =============================================================================
// e2e/helpers/flows.ts
// Azioni riutilizzabili dei due ruoli. Locator user-facing (label/ruolo/testo),
// pattern "ensure-*" per idempotenza tra run.
// =============================================================================

import { expect, type Page } from '@playwright/test';
import { note } from './audit';
import type { IngredientSeed, RecipeSeed } from './dataset';

/** Crea l'ingrediente se non già presente nella lista. */
export async function ensureIngredient(page: Page, ing: IngredientSeed): Promise<void> {
  await page.goto('/ingredients');
  if (await page.getByRole('cell', { name: ing.name, exact: true }).count()) {
    note(`Ingrediente già presente, skip: ${ing.name}`);
    return;
  }
  await page.goto('/ingredients/new');
  // Le <label> dei form ingrediente/ricetta non sono associate agli input
  // (difetto a11y preesistente, vedi report): selettori per name.
  await page.locator('input[name="name"]').fill(ing.name);
  await page.locator('select[name="unit"]').selectOption(ing.unit);
  if (ing.sku) await page.locator('input[name="sku"]').fill(ing.sku);
  await page.locator('input[name="unitPrice"]').fill(ing.unitPrice);
  await page.getByRole('button', { name: 'Salva ingrediente' }).click();
  // post-success: redirect alla lista
  await page.waitForURL(/\/ingredients$/, { timeout: 30_000 });
  await expect(page.getByRole('cell', { name: ing.name, exact: true })).toBeVisible();
}

/** Crea la ricetta se non già presente. Compila le righe dinamiche. */
export async function ensureRecipe(page: Page, recipe: RecipeSeed): Promise<void> {
  await page.goto('/recipes');
  if (await page.getByText(recipe.name, { exact: true }).count()) {
    note(`Ricetta già presente, skip: ${recipe.name}`);
    return;
  }
  await page.goto('/recipes/new');
  await page.locator('input[name="emoji"]').fill(recipe.emoji);
  await page.locator('input[name="name"]').fill(recipe.name);
  await page.locator('input[name="category"]').fill(recipe.category);
  await page.locator('input[name="basePortions"]').fill(String(recipe.basePortions));
  if (recipe.sellPrice) {
    // NB: campo type=number — Playwright fill richiede il punto decimale.
    await page.locator('input[name="sellPricePerPortion"]').fill(recipe.sellPrice.replace(',', '.'));
  }
  if (recipe.notes) await page.locator('[name="notes"]').fill(recipe.notes);

  // Righe ingredienti: la prima esiste già.
  for (let i = 1; i < recipe.ingredients.length; i++) {
    await page.getByRole('button', { name: '+ Aggiungi riga' }).click();
  }
  // riga = select ingrediente + quantità («Qtà») + select unità (V6: altri div
  // della pagina hanno le stesse classi, quindi si filtra sul contenuto).
  const rows = page.locator('div.flex.gap-2.items-center').filter({ has: page.locator('input[placeholder="Qtà"]') });
  for (let i = 0; i < recipe.ingredients.length; i++) {
    const line = recipe.ingredients[i];
    const row = rows.nth(i);
    await row.locator('select').first().selectOption({ label: line.name });
    await row.locator('input').first().fill(line.quantity);
    await row.locator('select').nth(1).selectOption(line.unit);
  }
  await page.getByRole('button', { name: 'Salva ricetta' }).click();
  // V6: dopo il salvataggio si arriva al costo della ricetta («Completa il costo»).
  await page.waitForURL(/\/recipes\/[0-9a-f-]+\/costo/, { timeout: 30_000 });
  await expect(page.getByTestId('cost-flow')).toBeVisible();
  await expect(page.getByRole('heading', { name: new RegExp(recipe.name) })).toBeVisible();
}

/**
 * Apre il composer di un ordine marketplace verso il primo fornitore collegato.
 * /marketplace/suppliers ora redirige all'hub /suppliers (9bfe81b): la scelta del
 * fornitore vive in /marketplace/orders/new.
 */
export async function openMarketplaceComposer(page: Page): Promise<void> {
  await page.goto('/marketplace/orders/new');
  await page.locator('a[href*="/marketplace/orders/new?connection="]').first().click();
  await page.waitForURL(/\/marketplace\/orders\/new\?connection=/);
  await expect(page.locator('table tbody tr').first()).toBeVisible();
}

/** Login UI puro (per i test che non usano gli storageState). */
export async function login(page: Page, email: string, password: string): Promise<void> {
  await page.goto('/login');
  await page.locator('input[name="email"]').fill(email);
  await page.locator('input[name="password"]').fill(password);
  await page.getByRole('button', { name: 'Accedi' }).click();
  await page.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 45_000 });
}

/** Cambio stato ordine marketplace (lato che ha il permesso). */
export async function advanceMarketplaceOrder(page: Page, orderUrl: string, toLabel: string): Promise<void> {
  await page.goto(orderUrl);
  await page.getByRole('button', { name: `→ ${toLabel}` }).click();
  await expect(page.getByText(toLabel, { exact: true }).first()).toBeVisible({ timeout: 30_000 });
}
