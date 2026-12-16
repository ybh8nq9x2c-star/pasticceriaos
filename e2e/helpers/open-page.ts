import { expect, type Page } from '@playwright/test';

// React lascia per un istante una seconda copia nascosta dei controlli durante lo streaming.
export async function openPage(page: Page, href: string) {
  await page.goto(href);
  await expect(page.locator('div[hidden][id^="S:"]')).toHaveCount(0);
}
