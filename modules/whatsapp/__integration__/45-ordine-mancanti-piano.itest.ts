// Piano con ingredienti mancanti → due tocchi: «Crea piano» e «Invia N ordini». Un ordine per fornitore con le
// quantità che mancano, inviato col canale del fornitore; un secondo tocco non ne crea altri.
import { beforeAll, describe, expect, it } from 'vitest';
import { body, buttonsOf, createWorld, verbId, type World } from './world';

let w: World;
beforeAll(async () => { w = await createWorld('mancanti'); });

const orders = async () => {
  const { data, error } = await w.db.from('purchase_orders').select('id, status, supplier_id, order_line_items(ingredient_product_id, quantity_ordered)')
    .eq('organization_id', w.orgId).order('created_at');
  if (error) throw new Error(error.message);
  return data as { id: string; status: string; supplier_id: string; order_line_items: { ingredient_product_id: string; quantity_ordered: number }[] }[];
};

describe('ordine dei mancanti dal piano', () => {
  it('piano → «Crea piano» → «Invia 2 ordini»: un ordine inviato per fornitore, solo ciò che manca', async () => {
    const before = (await orders()).length;
    // 60 dosi di brioche: 60 kg di farina (50 in magazzino) e 30 kg di burro (12).
    const plan = await w.chat.say('piano di domani: 60 dosi di brioche');
    console.info(`\n── piano ──\n${body(plan)}\n──`);
    expect(body(plan)).toMatch(/⚠️ Mancano: .*burro 18 kg/u);
    expect(body(plan)).toMatch(/farina 00 10 kg/u);

    const saved = await w.chat.tap(verbId(plan, 'confirm')); // tocco 1
    console.info(`\n── salvato ──\n${body(saved)}\n──`);
    expect(body(saved)).toMatch(/Mancano 2 ingredienti/u);
    expect(body(saved)).toMatch(/• Bianchi[^\n]*: burro 18 kg/u);
    expect(body(saved)).toMatch(/• Molino[^\n]*: farina 00 10 kg/u);
    expect(buttonsOf(saved).buttons.map((b) => b.title)).toContain('Invia 2 ordini');
    expect((await orders()).length).toBe(before);

    const sent = await w.chat.tap(verbId(saved, 'confirm')); // tocco 2
    console.info(`\n── inviati ──\n${body(sent)}\n──`);
    expect(body(sent)).toMatch(/2 ordini fatti/u);
    const after = (await orders()).slice(before);
    expect(after).toHaveLength(2);
    expect(after.every((o) => o.status === 'sent')).toBe(true);
    const lines = after.flatMap((o) => o.order_line_items.map((l) => [l.ingredient_product_id, Number(l.quantity_ordered), o.supplier_id]));
    expect(lines).toEqual(expect.arrayContaining([
      [w.ingredients.burro, 18, w.suppliers.bianchi], [w.ingredients.farina, 10, w.suppliers.molino],
    ]));
    expect(lines).toHaveLength(2);

    // Secondo tocco sullo stesso pulsante: nessun ordine in più.
    const again = await w.chat.tap(verbId(saved, 'confirm'));
    expect(body(again)).toMatch(/Già fatto/u);
    expect((await orders()).length).toBe(before + 2);
  });

  it('piano coperto: nessun avviso, nessuna proposta d\'ordine', async () => {
    const plan = await w.chat.say('piano di dopodomani: 1 dose di crostata');
    expect(body(plan)).not.toMatch(/Mancano/u);
    const saved = await w.chat.tap(verbId(plan, 'confirm'));
    expect(body(saved)).not.toMatch(/Mancano|ordin/u);
  });
});
