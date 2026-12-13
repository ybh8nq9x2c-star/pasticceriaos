import { expect, it } from 'vitest';
import { businessToday } from '@/lib/business-calendar';
import { body, createWorld, png, stockOf, verbId } from './world';

it('due foto con numero letto diversamente e un arrivo a mano chiedono conferma prima del secondo carico', async () => {
  const w = await createWorld('repeat');
  const farina = () => stockOf(w, w.ingredients.farina).then(q => q ?? 0);
  const before = await farina();
  const summary = async (number: string, seed: number) => {
    const text = [
      'MOLINO VERDI - Farine e zuccheri', 'Via Po 2, 10100 Torino - P.IVA 01234567890', '', 'DOCUMENTO DI TRASPORTO (DDT)',
      `Numero: ${number}    Data: ${businessToday().split('-').reverse().join('/')}`, 'Destinatario: Pasticceria Sintetica', '',
      'RIGA  DESCRIZIONE                  QTA      PREZZO    TOTALE',
      '1     Farina 00                    25 kg    0,90      22,50',
    ].join('\n');
    let out = await w.chat.photo({ text }, 'è arrivata questa merce, senza ordine', png(seed));
    for (let step = 0; step < 5 && !/Registra carico ·|Merce arrivata ·/.test(body(out)); step++) {
      out = await w.chat.tap(verbId(out, 'confirm'));
    }
    return out;
  };
  const first = await summary('2026/0123', 880001);
  expect(body(first)).not.toMatch(/possibile doppione/i);
  await w.chat.tap(verbId(first, 'confirm'));
  expect(await farina()).toBe(before + 25);

  const second = await summary('2026/0123-A', 880002);
  expect(body(second)).toMatch(/Possibile doppione.*2026\/0123/);
  expect(await farina()).toBe(before + 25);
  await w.chat.tap(verbId(second, 'cancel'));
  const manual = await w.chat.say('sono arrivati 25 kg di farina senza ordine');
  expect(body(manual)).toMatch(/Possibile doppione/);
  expect(await farina()).toBe(before + 25);
  const confirm = verbId(manual, 'confirm');
  await w.chat.tap(confirm);
  await w.chat.tap(confirm);
  expect(await farina()).toBe(before + 50);
});
