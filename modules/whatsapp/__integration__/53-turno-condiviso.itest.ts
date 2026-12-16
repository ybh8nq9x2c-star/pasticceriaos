import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { addDays, businessToday } from '@/lib/business-calendar';
import { createPlan, quickProduce } from '@/modules/production/service';
import { createCustomerOrder, changeCustomerOrderStatus } from '@/modules/customers/service';
import { getOrderAccount, recordPayment } from '@/modules/customers/quote-service';
import { getHomePulse } from '@/modules/reporting/pulse-service';
import { readShift } from '@/modules/reporting/shift-service';
import { myWork } from '../work-service';
import { listMyProposals, confirmFromSite, readLinkedProposal } from '../site';
import { practiceDdt } from '../__tests__/ddt-practice.fixture';
import { TelegramTestChat, tgText, tgVerb } from './telegram-chat';
import { addMember, body, count, createWorld, linkTelegramChat } from './world';

async function setup() {
  const w = await createWorld('turno', { link: false });
  const chatId = 24_000_000 + Math.floor(Math.random() * 1_000_000);
  await linkTelegramChat(w, chatId);
  const tg = new TelegramTestChat(chatId, w.chat);
  const recipeId = w.recipes.brioche;
  const day = businessToday();
  const make = (output: number) => w.site(() => quickProduce({ recipeId, batchCount: 3, actualOutput: output, requestKey: randomUUID() }));
  async function book(quantity: number, pickupTime: string) {
    const { id } = await w.site(() => createCustomerOrder({
      customerName: 'Luca Verdi', pickupDate: day, pickupTime,
      items: [{ recipeId, description: 'Brioche', quantity, unitPrice: 1.5 }],
    }));
    await w.site(() => changeCustomerOrderStatus(id, { status: 'confirmed' }));
    return id;
  }
  return { w, tg, recipeId, day, book, make };
}

describe('Passaggio del turno da Telegram al sito', () => {
  it('il collega vede il primo ritiro scoperto e le dosi eseguite, anche se il piano va ancora chiuso', async () => {
    const { w, tg, recipeId, day, make, book } = await setup();
    const silvia = await addMember(w, 'viewer');
    const pulse = () => silvia.site(() => getHomePulse(day));
    const first = await pulse();
    expect(await silvia.site(() => getHomePulse(day, { reuseOpenWork: true }))).toBe(first);
    await w.site(() => createPlan({ planDate: addDays(day, 1), items: [{ recipeId, batchCount: 2 }] }));
    const tomorrow = await pulse();
    expect(tomorrow).not.toEqual(first);
    await book(54, '07:30');
    expect(await pulse()).not.toEqual(tomorrow);
    await book(18, '08:30');
    await make(54);
    const shift = await silvia.site(() => readShift(day));
    expect(shift.alerts[0]).toContain('mancano 18 pezzi dalle 08:30');
    expect(shift.status).toContain('Dosi registrate, piano da chiudere');
    const reply = tgText(await tg.say('A che punto siamo?'));
    expect(reply).toContain(shift.alerts[0]);
    expect(reply).toContain('prodotti 54, venduti 0');
    expect(reply).toContain('teglie in raffreddamento');
  });

  it('nessun movimento fittizio per lo zero dichiarato. Sito e Telegram leggono la stessa resa', async () => {
    const { w, tg, day, make } = await setup();
    await make(0);
    expect(await count(w, 'finished_goods_movements')).toBe(0);
    const shift = await w.site(() => readShift(day));
    expect(shift.products.join(' ')).toContain('prodotti 0, venduti 0');
    expect(tgText(await tg.say('Stato del turno'))).toContain('prodotti 0, venduti 0');
  });

  it('un nuovo messaggio con la stessa sfornata chiede una scelta anche dopo la registrazione sul sito', async () => {
    const { tg, make, w } = await setup();
    await make(60);
    const proposal = await tg.say('Ho sfornato 3 dosi di brioche');
    expect(tgText(proposal)).toContain('Se è la stessa, scegli Annulla');
    expect(proposal.flatMap(m => m.buttons).map(b => b.text)).toContain('È un’altra sfornata');
    await tg.tap(tgVerb(proposal, 'cancel'));
    expect(await count(w, 'finished_goods_movements')).toBe(1);
  });

  it('i pezzi restano riservati fino alla conferma, il nuovo acconto richiede una rilettura e la ricevuta resta personale', async () => {
    const { w, tg, day, make, book } = await setup();
    const other = await addMember(w, 'baker');
    await make(10);
    const id = await book(4, '09:00');
    const proposal = await tg.say('La prenotazione di Luca Verdi è pronta');
    const tap = tgVerb(proposal, 'confirm');
    const before = await w.site(() => listMyProposals());
    expect(before).toHaveLength(1);
    const fromChat = () => readLinkedProposal(before[0].id, String(before[0].revision));
    expect(await w.site(fromChat)).toMatchObject({ kind: 'open', proposal: before[0], changed: false });
    expect(await other.site(fromChat)).toMatchObject({ kind: 'notice' });
    expect((await w.site(() => confirmFromSite(before[0].id, before[0].revision))).outcome).toBe('applied');
    expect(await w.site(fromChat)).toMatchObject({ kind: 'receipt' });
    expect(await other.site(fromChat)).toMatchObject({ kind: 'notice' });
    expect(tgText(await tg.tap(tap))).toContain('Già fatto');
    const checkout = await tg.say('Luca Verdi ha ritirato');
    expect(tgText(checkout)).toContain('da incassare 6,00 €');
    expect(tgText(checkout)).toContain('Il saldo resta da incassare');
    const after = await other.site(() => readShift(day));
    expect(after.status).toContain('1 ritiro aperto');
    expect(after.products.join(' ')).toContain('liberi 6');
    expect(after.pending).toHaveLength(0);
    expect((await other.site(myWork)).receipts).toHaveLength(0);
    expect((await w.site(myWork)).receipts).toHaveLength(1);
    expect(tgText(await tg.say('Ultima ricevuta'))).toContain('Luca Verdi');
    expect(await count(w, 'sales')).toBe(0);
    await other.site(() => recordPayment({ orderId: id, amount: 2, kind: 'deposit', expectedPaid: 0, requestKey: randomUUID() }));
    const refreshed = await tg.tap(tgVerb(checkout, 'confirm'));
    expect(tgText(refreshed)).toContain('da incassare 4,00 €');
    expect(await count(w, 'sales')).toBe(0);
    const receipt = await tg.tap(tgVerb(refreshed, 'confirm'));
    expect(tgText(receipt)).toContain('Vendita registrata per 6,00 €');
    expect(receipt.flatMap(m => m.buttons).map(b => b.text)).toContain('Registra saldo');
    expect(await other.site(() => getOrderAccount(id))).toMatchObject({ order: { status: 'delivered' }, due: 4, paid: 2 });
    const closed = await other.site(() => readShift(day));
    expect(closed.products.join(' ')).toContain('prodotti 10, venduti 4');
    expect(closed.products.join(' ')).toContain('liberi 6');
    expect(closed.pending).toHaveLength(0);
  });

  it('senza permesso non si chiede il nome del cliente. Le domande sospese restano della persona che le ha aperte', async () => {
    const { w, tg } = await setup();
    const viewer = await addMember(w, 'viewer');
    const input = 'Prenotazione per domani alle 10: 12 brioche';
    expect(body(await viewer.chat.say(input))).toMatch(/sola lettura/i);
    expect(tgText(await tg.say(input))).toMatch(/nome/i);
    expect((await w.site(myWork)).questions[0]).toMatchObject({ channel: 'telegram' });
    expect((await viewer.site(myWork)).questions).toHaveLength(0);
  });

  it('archiviare una foto richiede Telegram. La conferma dal sito lascia intatto il pulsante originale', async () => {
    const { w, tg, day } = await setup();
    const text = practiceDdt({ number: '7759', date: day.split('-').reverse().join('/'), supplier: 'MOLINO VERDI S.R.L.', footer: false,
      rows: ['FAR00 | FARINA 00 | 1 | KG | 7.0 | LF9 | 31/10/2027 | 1.00000 | | 7.00'] });
    const media = w.chat.photoMessage({ text, issues: [] }, null).media!;
    const out = await tg.deliver(tg.message({ photo: [{ file_id: media.id, width: 1280, height: 960, file_size: 700 }], caption: 'archivia' }));
    const tap = tgVerb(out, 'confirm');
    const [proposal] = await w.site(listMyProposals);
    expect(proposal.original).toBe('Telegram');
    expect(tgText(out)).toContain('Il file originale è in questa chat');
    expect(tgText(out)).not.toContain('coda=oggi&proposta=');
    expect((await w.site(() => confirmFromSite(proposal.id, proposal.revision))).outcome).toBe('closed');
    expect((await w.site(listMyProposals))[0]).toEqual(proposal);
    await tg.tap(tap);
    expect(await count(w, 'commercial_documents')).toBe(1);
    expect((await w.site(myWork)).receipts).toHaveLength(1);
  });

  it('zero avanzi esplicito, annullamento, riconferma e doppio tap non generano una vendita o uno scarto', async () => {
    const { w, tg, make, day } = await setup();
    await make(6);
    const ask = async () => {
      const q = await tg.say('Chiudi il banco');
      const zero = q.flatMap(m => m.buttons).find(b => b.text === 'Niente avanzi')!;
      return tg.tap(zero.callback_data);
    };
    const proposal = await ask();
    expect(tgText(proposal)).toContain('registrati 6, contati 0');
    await tg.tap(tgVerb(proposal, 'cancel'));
    expect((await w.site(() => readShift(day))).products.join(' ')).toContain('liberi 6');
    const tap = tgVerb(await ask(), 'confirm');
    await tg.tap(tap);
    await tg.tap(tap);
    expect((await w.site(() => readShift(day))).products.join(' ')).toContain('liberi 0');
    expect(await count(w, 'sales')).toBe(0);
    expect(await count(w, 'finished_goods_movements', q => q.eq('movement_type', 'waste'))).toBe(0);
  });
});
