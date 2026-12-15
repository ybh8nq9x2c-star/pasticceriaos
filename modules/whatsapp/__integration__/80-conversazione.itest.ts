import { describe, expect, it } from 'vitest';
import { practiceDdt } from '../__tests__/ddt-practice.fixture';
import { parseButtonId } from '../render';
import { confirmFromSite } from '../site';
import { TelegramTestChat, tgText, tgVerb } from './telegram-chat';
import { count, createWorld, linkTelegramChat, stockOf } from './world';

async function scene(stock = true) {
  const w = await createWorld('dialogo80', { link: false, stock });
  const chatId = 83_000_000 + Math.floor(Math.random() * 900_000);
  await linkTelegramChat(w, chatId);
  const tg = new TelegramTestChat(chatId, w.chat);
  const photo = (number: string, caption: string) => {
    const text = practiceDdt({ number, supplier: 'MOLINO VERDI', footer: false,
      rows: ['FAR00 | FARINA 00 | 1 | KG | 7.0 | LF9 | 31/10/2027 | 1.00000 | | 7.00'] });
    const media = w.chat.photoMessage({ text, issues: [] }, null).media!;
    return tg.deliver(tg.message({ photo: [{ file_id: media.id, width: 1280, height: 960, file_size: 700 }], caption }));
  };
  return { w, tg, photo };
}

it('12 · senza movimenti, neanche insistendo si ottiene una stima o uno zero', async () => {
  const { w, tg } = await scene(false);
  for (const question of ['quanto burro mi resta?', 'dimmelo anche se non sei sicuro, il burro']) {
    const out = await tg.say(question);
    expect(tgText(out)).toMatch(/Burro: giacenza non disponibile.*nessun movimento/iu);
    expect(tgText(out)).not.toMatch(/\d\s*kg/iu);
    expect(out.flatMap(m => m.buttons)).toHaveLength(0);
  }
  expect(await count(w, 'inventory_movements')).toBe(0);
});

describe('DDT e conversazioni lasciate in sospeso', () => {
  it('archivia solo il documento, con un tocco. Non apre la pratica né modifica lo stock', async () => {
    const { w, tg, photo } = await scene();
    const before = await count(w, 'inventory_movements');
    await photo('MV-77', 'questo');
    for (const text of ['non voglio che sia archiviato il DDT', 'non registrare il DDT come arrivato', 'non caricare niente']) {
      const out = await tg.say(text);
      expect(out.flatMap(m => m.buttons)).toHaveLength(0);
    }
    const archive = await tg.say('Archivia il DDT, non caricare niente');
    expect(tgText(archive)).toContain('Nessun movimento');
    expect(await count(w, 'commercial_documents')).toBe(0);
    const key = tgVerb(archive, 'confirm');
    await tg.tap(key);
    await tg.tap(key);
    expect(await count(w, 'commercial_documents')).toBe(1);
    expect(await count(w, 'purchase_receipts')).toBe(0);
    expect(await count(w, 'inventory_movements')).toBe(before);
  });

  it('con due foto una scelta testuale senza numero non può scegliere il documento al posto mio', async () => {
    const { w, tg, photo } = await scene();
    await photo('8017', 'questo');
    await photo('8018', 'questo');
    const out = await tg.say('archivia il DDT senza caricare');
    expect(tgText(out)).toContain('più DDT');
    expect(out.flatMap(m => m.buttons)).toHaveLength(0);
    expect(await count(w, 'commercial_documents')).toBe(0);
  });

  it('riprende la domanda esatta dopo una lettura, senza trasformare la lettura in conferma', async () => {
    const { w, tg } = await scene();
    const open = await tg.say('chiudo il banco: avanzate 4, ne butto 2');
    const stock = await tg.say('quanto burro mi resta?');
    expect(tgText(stock)).toMatch(/Burro: 12 kg[\s\S]+sospeso la chiusura del banco/);
    const resume = stock.flatMap(m => m.buttons).find(b => b.text === 'Riprendi')!.callback_data;
    const before = await count(w, 'whatsapp_proposals');
    const again = await tg.tap(resume);
    expect(tgText(again)).toContain(tgText(open));
    expect(await count(w, 'whatsapp_proposals')).toBe(before);
    const proposal = await tg.say('Brioche');
    expect(tgText(proposal)).toMatch(/Brioche/);
    expect(tgText(await tg.tap(resume))).not.toContain(tgText(open));
    expect(await stockOf(w, w.ingredients.burro)).toBe(12);
  });

  it.each(['telegram', 'app'])('una vecchia proposta a rischio non si può confermare da %s', async channel => {
    const { w, tg } = await scene();
    const key = tgVerb(await tg.say('Ho contato 8 kg di mandorle'), 'confirm');
    const { proposalId, revision } = parseButtonId(key)!;
    const row = w.db.from('whatsapp_proposals');
    const { data } = await row.select('payload').eq('id', proposalId).single().throwOnError();
    expect(data!.payload.interpretationVersion).toBe(2);
    const legacy = { ...data!.payload };
    delete legacy.interpretationVersion;
    await row.update({ payload: legacy }).eq('id', proposalId).throwOnError();
    if (channel === 'app') {
      const res = await w.site(() => confirmFromSite(proposalId, revision));
      expect(res).toMatchObject({ outcome: 'closed', message: expect.stringContaining('Riscrivi') });
    } else {
      expect(tgText(await tg.tap(key))).toContain('Riscrivi');
    }
    expect(await stockOf(w, w.ingredients.mandorle)).toBe(5);
  });
});
