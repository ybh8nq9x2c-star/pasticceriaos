// =============================================================================
// scripts/telegram/seed.bench.ts — due pasticcerie e sei persone per il collaudo
// dal telefono, sullo stack Supabase LOCALE del banco di prova, con i servizi veri.
//
//   Pasticceria di prova A — titolare, due collaboratori, una sola lettura.
//     Fornitori, ingredienti, ricette e giacenze di world.ts; il BURRO parte da
//     zero (dopo la prima prova il sito mostra esattamente il carico); due ordini
//     inviati: Bianchi Latticini (burro 10 kg, latte 6 l), Molino Verdi (farina
//     25 kg, zucchero 10 kg).
//   Pasticceria di prova B — titolare e un collaboratore. Stesso catalogo, ma
//     giacenze DIVERSE (burro 4 kg, farina 30 kg): la stessa domanda dà risposte
//     diverse nelle due pasticcerie.
//
// Nessuna chat è collegata qui: ogni persona accede al sito di prova con le
// proprie credenziali, genera il codice da Impostazioni → «Telegram di prova»
// e lo scrive al bot dalla propria chat privata. Solo identità @example.test.
// =============================================================================
import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { it } from 'vitest';
import { addMember, createWorld, type World } from '@/modules/whatsapp/__integration__/world';
import * as inventory from '@/modules/inventory/service';
import * as ordering from '@/modules/ordering/service';

const need = (name: string) => {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`[banco Telegram] variabile ${name} mancante`);
  return value;
};
const password = () => randomBytes(9).toString('base64url');

async function stock(world: World, levels: readonly (readonly [string, string, string])[]) {
  for (const [ingredientProductId, countedQuantity, unit] of levels) {
    await inventory.adjustStockToCount({ ingredientProductId, countedQuantity, unit });
  }
}

it('prepara due pasticcerie di prova con le loro persone', async () => {
  const people: { bakery: string; role: string; email: string; password: string }[] = [];
  const person = (bakery: string, role: string, email: string) => {
    const entry = { bakery, role, email, password: password() };
    people.push(entry);
    return { email: entry.email, password: entry.password };
  };
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome' }).format(new Date());

  // ── Pasticceria A ─────────────────────────────────────────────────────────
  const a = await createWorld('telegram-a', {
    link: false, stock: false,
    identity: { ...person('Pasticceria di prova A', 'Titolare', 'titolare.a@example.test'), orgName: 'Pasticceria di prova A', slug: 'prova-telegram-a' },
  });
  await a.site(async () => {
    await stock(a, [[a.ingredients.farina, '50', 'kg'], [a.ingredients.mandorle, '5', 'kg'], [a.ingredients.zucchero, '20', 'kg'], [a.ingredients.latte, '10', 'l']]);
    const orders = [
      { supplierId: a.suppliers.bianchi, lines: [[a.ingredients.burro, '10', 'kg', '8.5'], [a.ingredients.latte, '6', 'l', '1.1']] },
      { supplierId: a.suppliers.molino, lines: [[a.ingredients.farina, '25', 'kg', '0.9'], [a.ingredients.zucchero, '10', 'kg', '1.2']] },
    ] as const;
    for (const o of orders) {
      const order = await ordering.createOrder({
        supplierId: o.supplierId, orderDate: today,
        lineItems: o.lines.map(([ingredientProductId, quantity, unitSnapshot, unitPriceSnapshot]) => ({ ingredientProductId, quantity, unitSnapshot, unitPriceSnapshot })),
      });
      await ordering.changeOrderStatus(order.id, { status: 'sent' });
    }
  });
  await addMember(a, 'baker', { link: false, identity: person('Pasticceria di prova A', 'Responsabile laboratorio', 'collaboratrice1.a@example.test') });
  await addMember(a, 'baker', { link: false, identity: person('Pasticceria di prova A', 'Responsabile laboratorio', 'collaboratore2.a@example.test') });
  await addMember(a, 'viewer', { link: false, identity: person('Pasticceria di prova A', 'Operatore (sola lettura)', 'lettura.a@example.test') });

  // ── Pasticceria B ─────────────────────────────────────────────────────────
  const b = await createWorld('telegram-b', {
    link: false, stock: false,
    identity: { ...person('Pasticceria di prova B', 'Titolare', 'titolare.b@example.test'), orgName: 'Pasticceria di prova B', slug: 'prova-telegram-b' },
  });
  await b.site(() => stock(b, [[b.ingredients.burro, '4', 'kg'], [b.ingredients.farina, '30', 'kg'], [b.ingredients.zucchero, '7', 'kg'], [b.ingredients.latte, '3', 'l']]));
  await addMember(b, 'baker', { link: false, identity: person('Pasticceria di prova B', 'Responsabile laboratorio', 'collaboratore.b@example.test') });

  // Credenziali del sito di prova: file locale a permessi ristretti, mai nel repository né nei log.
  const lines = people.map((p) => `${p.bakery} · ${p.role}\n    email:    ${p.email}\n    password: ${p.password}`);
  writeFileSync(need('TELEGRAM_BENCH_OUT'), `${lines.join('\n')}\n`, { mode: 0o600 });
});
