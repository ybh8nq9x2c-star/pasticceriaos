// Supabase locale. Telegram e il trasporto del browser restano simulati.
// bash scripts/e2e/local.sh whatsapp 59-analytics
import { beforeAll, describe, expect, it } from 'vitest';
import { formatCurrency } from '@/lib/utils';
import { readHistory, saveMonth } from '@/modules/expenses/repository';
import { setMemberRole } from '@/modules/identity/team';
import { getPeriodResult } from '@/modules/reporting/period-result';
import { ANALYTICS_OWNER, ANALYTICS_READ_ONLY } from '../guide';
import { runAsMember } from '../session';
import { openWebThread } from '../web';
import { TelegramTestChat, tgText } from './telegram-chat';
import { addMember, body, count, createWorld, linkTelegramChat, WEB_UNDER_TEST, WebChat, type Member, type World } from './world';

let a: World;
let b: World;
let colleague: Member;
let web: WebChat;
let tg: TelegramTestChat;
const month = { month: '2025-11', revision: 0, estimated: false, regime: 'ordinario' as const,
  amounts: { staff: 123456, energy: 35500, utilities: null, rent: null, packaging: null, fees: null, maintenance: null, other: null, food: null, waste: null } };
const question = 'Quanto mi resta a novembre 2025?';
const amount = formatCurrency(month.amounts.staff / 100) + ' €';
const chatId = 817_000_000 + Math.floor(Math.random() * 1_000_000);
const snapshot = () => Promise.all(['whatsapp_proposals', 'sales', 'production_plans', 'inventory_movements', 'purchase_orders'].map(t => count(a, t)));

beforeAll(async () => {
  a = await createWorld('analytics-a');
  b = await createWorld('analytics-b');
  colleague = await addMember(a, 'baker', { link: false });
  await a.site(() => saveMonth(month));
  await linkTelegramChat({ db: a.db, ownerId: colleague.userId, orgId: a.orgId }, chatId);
  tg = new TelegramTestChat(chatId, a.chat);
  web = new WebChat(colleague.userId, colleague.site);
});

describe('Analisi su web e Telegram', () => {
  it('nessuna risposta in un gruppo. Il laboratorio legge le scorte senza accedere ai costi riservati', async () => {
    const before = await snapshot();
    expect(await tg.deliver(tg.message({ text: question }, { id: chatId, type: 'group' }))).toEqual([]);
    expect(tgText(await tg.say(question))).toBe(ANALYTICS_OWNER);
    expect(body(await web.say(question))).toBe(ANALYTICS_OWNER);
    for (const q of ['Quanto vale il magazzino?', 'Quante brioche aggiungo per domani?']) {
      const expected = q.includes('magazzino') ? 'Scorte ai prezzi correnti' : 'Produzione del';
      expect(tgText(await tg.say(q))).toContain(expected);
      expect(body(await web.say(q))).toContain(expected);
    }
    const mixed = 'Quanto vale il magazzino? Ordina 10 kg di farina.';
    expect(body(await web.say(mixed))).toBe(ANALYTICS_READ_ONLY);
    expect(tgText(await tg.say(mixed))).toBe(ANALYTICS_READ_ONLY);
    expect(await snapshot()).toEqual(before);
  });

  it('il risultato resta nella pasticceria e decade anche alla riconsegna e in cronologia', async () => {
    await a.site(() => setMemberRole({ userId: colleague.userId, role: 'owner' }));
    expect((await a.site(() => getPeriodResult('2025-11-01', '2025-11-30'))).staffCents).toBe(month.amounts.staff);
    expect(tgText(await tg.say(question))).toContain(amount);
    expect(body(await web.say(question))).toContain(amount);
    const other = new WebChat(b.ownerId, b.site);
    const otherResult = body(await other.say(question));
    expect(otherResult).toContain('Risultato gestionale');
    expect(otherResult).not.toContain(amount);
    if (!WEB_UNDER_TEST) expect(body(await a.chat.say(question))).not.toContain(amount);

    const missed = tg.message({ text: question });
    tg.dropReplies = true;
    expect(await tg.deliver(missed)).toEqual([]);
    tg.dropReplies = false;
    await a.site(() => setMemberRole({ userId: colleague.userId, role: 'viewer' }));
    expect(tgText(await tg.deliver(missed))).toBe(ANALYTICS_OWNER);
    const thread = await colleague.site(() => openWebThread());
    expect(thread.messages.map(m => m.body).join(' ')).not.toContain(amount);
    expect(body(await web.say(question))).toBe(ANALYTICS_OWNER);
  });

  it('il database consente solo il riepilogo al titolare. I dettagli e la modifica restano sul sito', async () => {
    const read = () => getPeriodResult('2025-11-01', '2025-11-30');
    await expect(a.channel(read)).rejects.toThrow();
    for (const surface of ['web', 'telegram'] as const) {
      const user = { userId: a.ownerId, email: a.email, surface };
      expect((await runAsMember(user, read)).staffCents).toBe(month.amounts.staff);
      await expect(runAsMember(user, () => readHistory(month.month))).rejects.toThrow();
      await expect(runAsMember(user, () => saveMonth({ ...month, revision: 1, estimated: true }))).rejects.toThrow();
    }
    expect(await a.site(() => readHistory(month.month))).toHaveLength(1);
  });
});
