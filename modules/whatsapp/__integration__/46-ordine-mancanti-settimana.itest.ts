// L'ordine dei mancanti su più giorni: il fabbisogno dei piani si SOMMA e il magazzino si conta una volta. 40 dosi
// di brioche domani e 40 dopodomani (1 kg di farina e 0,5 kg di burro a dose; in magazzino 50 kg e 12 kg): da soli
// ogni giorno manca solo burro (8 kg), insieme mancano 28 kg di burro e 30 kg di farina.
import { beforeAll, describe, expect, it } from 'vitest';
import { body, buttonsOf, createWorld, titleId, verbId, type World } from './world';

let w: World;
beforeAll(async () => { w = await createWorld('settimana'); });

const orders = async () => {
  const { data, error } = await w.db.from('purchase_orders').select('id, status, supplier_id, order_line_items(ingredient_product_id, quantity_ordered)')
    .eq('organization_id', w.orgId).order('created_at');
  if (error) throw new Error(error.message);
  return data as { id: string; status: string; supplier_id: string; order_line_items: { ingredient_product_id: string; quantity_ordered: number }[] }[];
};

describe('ordine dei mancanti della settimana', () => {
  it('due piani, poi «ordina quello che manca per la settimana»: somma dei giorni, un ordine per fornitore', async () => {
    for (const day of ['domani', 'dopodomani']) {
      const plan = await w.chat.say(`piano di ${day}: 40 dosi di brioche`);
      expect(body(plan)).toMatch(/⚠️ Mancano: burro 8 kg\./u);
      await w.chat.tap(verbId(plan, 'confirm'));
    }
    const before = (await orders()).length;

    // Il fabbisogno di un giorno: solo ciò che manca, e il pulsante per ordinarlo.
    const day = await w.chat.say('cosa manca per il piano di domani?');
    console.info(`\n── fabbisogno ──\n${body(day)}\n──`);
    expect(body(day)).toMatch(/⚠️ Piano di domani[^\n]*: manca 1 ingrediente\./u);
    expect(body(day)).not.toMatch(/Farina 00: servono/u);
    expect(buttonsOf(day).buttons.map((b) => b.title)).toContain('Ordina i mancanti');

    const week = await w.chat.say('ordina quello che manca per la settimana');
    console.info(`\n── settimana ──\n${body(week)}\n──`);
    expect(body(week)).toMatch(/Mancano 2 ingredienti per i piani dal/u);
    expect(body(week)).toMatch(/• Bianchi[^\n]*: burro 28 kg/u);
    expect(body(week)).toMatch(/• Molino[^\n]*: farina 00 30 kg/u);
    expect((await orders()).length).toBe(before);

    const sent = await w.chat.tap(verbId(week, 'confirm'));
    console.info(`\n── inviati ──\n${body(sent)}\n──`);
    expect(body(sent)).toMatch(/2 ordini fatti/u);
    const lines = (await orders()).slice(before).flatMap((o) => o.order_line_items.map((l) => [l.ingredient_product_id, Number(l.quantity_ordered), o.supplier_id, o.status]));
    expect(lines).toEqual(expect.arrayContaining([
      [w.ingredients.burro, 28, w.suppliers.bianchi, 'sent'], [w.ingredients.farina, 30, w.suppliers.molino, 'sent'],
    ]));
    expect(lines).toHaveLength(2);

    // Il pulsante del fabbisogno di prima: l'anteprima si ricalcola sul magazzino di adesso, mai un doppione cieco.
    const late = await w.chat.tap(titleId(day, 'Ordina i mancanti'));
    console.info(`\n── pulsante del fabbisogno ──\n${body(late)}\n──`);
    expect(body(late)).toMatch(/non c'è niente da ordinare\. Già in arrivo, non lo riordino: burro 8 kg\./u);
  });
});
