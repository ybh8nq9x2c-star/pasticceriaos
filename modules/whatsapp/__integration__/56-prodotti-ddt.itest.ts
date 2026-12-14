// Telegram simulato, dati sintetici e servizi dell'app sul database locale.
import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { addDays, businessToday } from '@/lib/business-calendar';
import * as catalog from '@/modules/catalog/service';
import * as inventory from '@/modules/inventory/service';
import { quickProduce } from '@/modules/production/service';
import { loadPractice } from '@/modules/goods-receipts/practice-state';
import { claudeDepsFromEnv } from '../claude';
import { practiceDdt, PRACTICE_ROWS } from '../__tests__/ddt-practice.fixture';
import { TelegramTestChat, tgText, type TelegramSent } from './telegram-chat';
import { count, createWorld, linkTelegramChat, png, stockOf } from './world';

async function setup(tag: string) {
  const w = await createWorld(tag, { link: false });
  const chatId = 56_000_000 + Math.floor(Math.random() * 900_000);
  await linkTelegramChat(w, chatId);
  return { w, tg: new TelegramTestChat(chatId, w.chat) };
}

function button(out: TelegramSent[], title: string) {
  const selected = out.flatMap(m => m.buttons).find(b => b.text === title);
  if (!selected) throw new Error('Pulsante mancante «' + title + '» in ' + tgText(out));
  return selected.callback_data;
}

describe('Telegram e app · disponibilità, scadenze e DDT', () => {
  it('legge la ricetta e la variante richieste, con il modello attivo e senza modificare il registro', async () => {
    const { w, tg } = await setup('prodotti');
    const create = vi.fn(async () => { throw new Error('Queste letture non richiedono riscritture'); });
    tg.claude = { ...claudeDepsFromEnv({} as NodeJS.ProcessEnv), textMode: 'haiku', create };
    const today = businessToday();
    const specific = await w.site(async () => {
      const ingredient = async (name: string) => (await catalog.createIngredient({ name, unit: 'kg', unitPrice: '1.2' })).id;
      await ingredient('Pan di Spagna');
      await ingredient('Pan di Spagna al cacao');
      const butter = await ingredient('Burro centrifugato 82% m.g.');
      await inventory.adjustStockToCount({ ingredientProductId: butter, countedQuantity: '20', unit: 'kg' });
      const { id } = await catalog.createRecipe({ name: 'Pan Brioche', basePortions: 1,
        ingredients: [{ ingredientProductId: w.ingredients.farina, quantity: '0.8', unit: 'kg', sortOrder: 0 }] });
      const yieldUpdate = await w.db.from('recipes').update({ yield_quantity: 1, yield_unit: 'pz' }).eq('id', id);
      expect(yieldUpdate.error).toBeNull();
      await quickProduce({ recipeId: id, batchCount: 1, actualOutput: 1, requestKey: randomUUID() });
      const other = await ingredient('Burro 82% m.g.');
      await inventory.adjustStockToCount({ ingredientProductId: other, countedQuantity: '4.3', unit: 'kg' });
      const old = await inventory.recordBatch({ ingredientProductId: other, lotNumber: 'B-OLD', expiryDate: addDays(today, 5), quantity: '4.3', unit: 'kg' });
      const aged = await w.db.from('ingredient_batches').update({ expiry_date: addDays(today, -1) }).eq('id', old);
      expect(aged.error).toBeNull();
      await catalog.deactivateIngredient(other);
      await inventory.recordBatch({ ingredientProductId: w.ingredients.burro, lotNumber: 'B-NEW', expiryDate: addDays(today, 4), quantity: '12', unit: 'kg' });
      return butter;
    });

    const movements = await count(w, 'inventory_movements');
    for (const text of ['Quanti pezzi di Pan Brioche posso vendere adesso?', 'Quanti Pan Brioche ho liberi al banco?']) {
      const reply = tgText(await tg.say(text));
      expect(reply).toContain('Pan Brioche · a banco 1 · per i ritiri 0 · liberi ora 1');
      expect(reply).not.toContain('Pan di Spagna');
    }
    const balance = tgText(await tg.say('Quanto burro centrifugato 82% m.g. ho in magazzino?'));
    expect(balance).toContain('Burro centrifugato 82% m.g.: 20 kg in magazzino');
    expect(balance).not.toMatch(/Non ho capito|Burro: 12 kg/u);
    expect(await stockOf(w, specific)).toBe(20);

    const butter = tgText(await tg.say('Quanti kg di burro sono già scaduti?'));
    expect(butter).toContain('0 kg con scadenza superata');
    expect(butter).toContain('Lotti scaduti di altre voci');
    expect(butter).toContain('Burro 82% m.g. (lotto B-OLD): 4,3 kg');
    expect(butter).not.toContain('Scarti di materie prime');
    const expired = tgText(await tg.say('Quali lotti sono già scaduti?'));
    expect(expired).toContain('B-OLD');
    expect(expired).not.toContain('B-NEW');
    const available = tgText(await tg.say('Quanto burro posso usare escludendo i lotti scaduti?'));
    expect(available).toContain('Lotti non scaduti · 12 kg');
    expect(available).not.toContain('B-OLD');
    expect(create).not.toHaveBeenCalled();
    expect(await count(w, 'inventory_movements')).toBe(movements);
    expect(await count(w, 'whatsapp_proposals')).toBe(0);
  });

  it('conserva il DDT senza assegnare il fornitore e riprende la pratica con la stessa foto dal sito', async () => {
    const { w, tg } = await setup('ddtsospeso');
    const number = 'MLB-6126';
    const text = practiceDdt({ number, supplier: 'MOLINO LUNA BLU', rows: [PRACTICE_ROWS[0]], footer: false });
    const bytes = png(Math.floor(Math.random() * 1e9));
    const media = w.chat.photoMessage({ text, issues: [] }, null, bytes).media!;
    const reads = w.chat.mimoCalls;
    const suppliers = await count(w, 'suppliers');
    const movements = await count(w, 'inventory_movements');
    const menu = await tg.deliver(tg.message({ photo: [{ file_id: media.id, width: 1280, height: 960, file_size: bytes.length }] }));
    const asked = await tg.tap(button(menu, 'Archivia DDT'));
    expect(tgText(asked)).toContain('pratica senza fornitore');
    expect(await count(w, 'commercial_documents')).toBe(0);
    const hold = button(asked, 'Conserva DDT');
    const saved = tgText(await tg.tap(hold));
    expect(saved).toContain('Pratica aperta: DDT ' + number);
    expect(saved).toMatch(/\/receipts\/|Magazzino › Ricevimenti/u);
    await tg.tap(hold);
    const { data: receipt } = await w.db.from('purchase_receipts').select('id, supplier_id, status, source_document_id')
      .eq('organization_id', w.orgId).eq('ddt_number', number).single();
    expect(receipt).toMatchObject({ supplier_id: null, status: 'draft' });
    const practice = await w.site(() => loadPractice(receipt!.id));
    expect(practice.documentId).toBe(receipt!.source_document_id);
    expect(practice.document?.storagePath).toBeTruthy();
    expect(practice.lines).toHaveLength(1);
    expect(await count(w, 'commercial_documents')).toBe(1);
    expect(await count(w, 'suppliers')).toBe(suppliers);
    expect(await count(w, 'inventory_movements')).toBe(movements);
    expect(w.chat.mimoCalls).toBe(reads + 1);
  });
});
