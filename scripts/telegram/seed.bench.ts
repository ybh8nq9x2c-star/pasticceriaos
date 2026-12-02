// =============================================================================
// scripts/telegram/seed.bench.ts — pasticceria di prova per il collaudo dal telefono.
//
// Crea sullo stack Supabase LOCALE del banco di prova, con i servizi veri:
//   • il titolare sintetico (@example.test) e la sua pasticceria;
//   • fornitori, ingredienti, ricette e giacenze di partenza (world.ts). Il BURRO
//     parte da zero: dopo la prima prova il sito mostra esattamente il carico (8 kg);
//   • due ordini inviati: Bianchi Latticini (burro 10 kg, latte 6 l) e
//     Molino Verdi (farina 25 kg, zucchero 10 kg);
//   • il collegamento della chat Telegram abbinata. Nasce qui, mai da un messaggio.
// =============================================================================
import { writeFileSync } from 'node:fs';
import { it } from 'vitest';
import { createWorld, linkTelegramChat } from '@/modules/whatsapp/__integration__/world';
import * as inventory from '@/modules/inventory/service';
import * as ordering from '@/modules/ordering/service';

const need = (name: string) => {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`[banco Telegram] variabile ${name} mancante`);
  return value;
};

it('prepara la pasticceria di prova', async () => {
  const chatId = Number(need('TELEGRAM_TEST_CHAT_ID'));
  if (!Number.isSafeInteger(chatId) || chatId <= 0) throw new Error('[banco Telegram] chat non valida');
  const world = await createWorld('telegram', {
    link: false, stock: false,
    identity: { email: need('E2E_BENCH_EMAIL'), password: need('E2E_BENCH_PASSWORD'), orgName: 'Pasticceria di prova Telegram', slug: 'prova-telegram' },
  });
  await linkTelegramChat(world, chatId);
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome' }).format(new Date());
  await world.site(async () => {
    for (const [ingredientProductId, countedQuantity, unit] of [
      [world.ingredients.farina, '50', 'kg'], [world.ingredients.mandorle, '5', 'kg'], [world.ingredients.zucchero, '20', 'kg'], [world.ingredients.latte, '10', 'l'],
    ] as const) {
      await inventory.adjustStockToCount({ ingredientProductId, countedQuantity, unit });
    }
    const orders = [
      { supplierId: world.suppliers.bianchi, lines: [[world.ingredients.burro, '10', 'kg', '8.5'], [world.ingredients.latte, '6', 'l', '1.1']] },
      { supplierId: world.suppliers.molino, lines: [[world.ingredients.farina, '25', 'kg', '0.9'], [world.ingredients.zucchero, '10', 'kg', '1.2']] },
    ] as const;
    for (const o of orders) {
      const order = await ordering.createOrder({
        supplierId: o.supplierId, orderDate: today,
        lineItems: o.lines.map(([ingredientProductId, quantity, unitSnapshot, unitPriceSnapshot]) => ({ ingredientProductId, quantity, unitSnapshot, unitPriceSnapshot })),
      });
      await ordering.changeOrderStatus(order.id, { status: 'sent' });
    }
  });
  writeFileSync(need('TELEGRAM_BENCH_OUT'), `TELEGRAM_TEST_ORG_ID=${world.orgId}\n`);
});
