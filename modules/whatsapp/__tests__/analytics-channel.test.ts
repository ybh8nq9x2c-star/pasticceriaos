import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { addDays } from '@/lib/business-calendar';
import { currentChannelStore } from '@/lib/supabase/channel-context';
import type { ActionContext } from '../contract';
import type { Inbound, OutMessage } from '../meta';
import { handleInbound, type EngineDeps } from '../engine';
import { applyWrite, previewWrite, readAnswer } from '../registry';
import { mintChannelJwt, runAsMember } from '../session';
import { openWebThread } from '../web';
import { CATALOG, CTX, TODAY } from './fixtures';
import { interpret } from '../interpret';
import * as operational from '../operational-reads';
import { CLARIFY_READ } from '../consultation';
import { claudeDepsFromEnv } from '../claude';
import * as understanding from '../understand';
import { summary, topProducts } from '../handlers/sales';
import { sale } from '../handlers/counter';

const f = vi.hoisted(() => ({
  hold: vi.fn(), release: vi.fn(), claimReply: vi.fn(), previous: vi.fn(), purchase: vi.fn(), daily: vi.fn(),
  session: vi.fn(), result: vi.fn(), demand: vi.fn(), stock: vi.fn(), products: vi.fn(), top: vi.fn(), units: vi.fn(),
  membership: vi.fn(), atDelivery: vi.fn(), claim: vi.fn(), expire: vi.fn(), insert: vi.fn(), getLink: vi.fn(),
  patch: vi.fn(), lookup: vi.fn(), revoke: vi.fn(), history: vi.fn(), proposals: vi.fn(), recovery: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('@/modules/identity/service', () => ({ requireSession: f.session, getFiscalPolicy: async () => ({ regime: null, taxRate: null }) }));
vi.mock('@/modules/identity/workspace', () => ({ getAccountType: async () => 'customer' }));
vi.mock('@/modules/reporting/period-result', () => ({ getPeriodResult: f.result }));
vi.mock('@/modules/sales/demand', () => ({ getDemandAnalytics: f.demand }));
vi.mock('@/modules/inventory/analytics', () => ({ getStockAnalytics: f.stock }));
vi.mock('@/modules/sales/analytics', () => ({
  getProductsByRecipeIds: f.products, getTopProducts: f.top, getUnitsSold: f.units, getSalesRegime: async () => ({ regime: 'pos' }),
  getSalesDaily: f.daily,
}));
vi.mock('@/modules/documents/purchase-history', async original => ({
  ...await original<typeof import('@/modules/documents/purchase-history')>(),getPurchaseHistory:f.purchase,
}));
vi.mock('../catalog', () => ({ loadCatalog: async () => CATALOG }));
vi.mock('../repository', () => ({
  getMembershipRole: f.atDelivery, getMemberRole: f.membership, getLink: f.getLink, ensureWebLink: f.getLink,
  withholdTelegramReply: f.hold, releaseTelegramReply: f.release,
  claimTelegramReply: f.claimReply, findActiveLink: f.lookup, insertEvent: f.insert, patchEvent: f.patch, completeClaimed: f.claim,
  countRecentEvents: async () => 1, touchLink: vi.fn(), expireProposals: f.expire,
  insertProposal: f.proposals, listApplyingProposals: f.recovery, revokeOpenProposals: f.revoke,
  previousEvent: f.previous, recentEvents: async () => [],
  listThreadEvents: f.history, listMemberProposals: async () => [], listProposalsByIds: async () => [],
  listAcquiredWork: async () => ({ expired: [], resume: [] }),
}));

const now = new Date(TODAY + 'T09:00:00Z');
const recipe = '00000000-0000-4000-8000-000000000073';
const member = { userId: 'user', organizationId: 'org', role: 'owner' };
const link = { id: 'link', user_id: 'user', organization_id: 'org', status: 'active', channel: 'telegram', wa_user_id: 'telegram:7' };
const event = { link_id: link.id, organization_id: link.organization_id, id: '1', kind: 'text', status: 'received', created_at: now.toISOString(), processed_at: now.toISOString() };
const ctx: ActionContext = { ...member, today: TODAY, now, channel: 'telegram', source: null, requestKey: 'key', catalog: CATALOG };
const input = { from: TODAY, to: TODAY };
const result = { ...input, days: 1, verifiedDays: 1, resultCents: 3204, resultPct: 20, grossCents: 17622, revenueCents: 16020, foodCents: 4500, foodPct: 28.09, staffCents: 3200,
  energyCents: 1500, wasteCents: 200, otherCostsCents: 3416, expenseDetails: [{ label: 'Affitto e spese del locale', cents: 3416 }], estimated: true, warnings: ['Un dato stimato.'] };
const asTelegram = <T>(fn: () => Promise<T>) => runAsMember({ userId: member.userId, email: null, surface: 'telegram' }, fn);

async function ask(text: string, telegramOrigin?: Inbound['telegramOrigin'], beforeSend?: () => void) {
  const out: OutMessage[] = [];
  const deps: EngineDeps = {
    now: () => now, channel: 'telegram', mimo: null,
    transport: { send: async (_, m) => { beforeSend?.(); out.push(m); return true; }, media: async () => null },
  };
  const msg: Inbound = { telegramOrigin, wamid: 'telegram:7:1', kind: 'text', rawType: 'text', userId: link.wa_user_id, text,
    phone: null, phoneNumberId: 'telegram', profileName: null, buttonId: null, media: null };
  await handleInbound(msg, deps);
  return out;
}

async function askWithOptions(text: string, options: { image?: boolean; claude?: EngineDeps['claude'] } = {}) {
  const out: OutMessage[] = [];
  const deps: EngineDeps = {
    now: () => now, channel: 'telegram', mimo: null, claude: options.claude,
    transport: { send: async (_, m) => { out.push(m); return true; }, media: async () => null },
  };
  const msg: Inbound = { wamid: 'telegram:7:1', kind: 'text', rawType: 'text', userId: link.wa_user_id, text,
    phone: null, phoneNumberId: 'telegram', profileName: null, buttonId: null, media: null };
  if (options.image) {
    msg.kind = 'image';
    msg.text = null;
    msg.media = { id: 'foto-test', caption: text, mime: 'image/jpeg', sha256: null, filename: null };
  }
  await handleInbound(msg, deps);
  return out;
}

beforeEach(() => {
  vi.stubEnv('SUPABASE_JWT_SECRET', 'test-analytics-secret');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'http://127.0.0.1:1');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'test-anon');
  f.session.mockResolvedValue(member);
  f.membership.mockResolvedValue({ role: 'owner', email: null });
  f.atDelivery.mockResolvedValue('owner');
  f.lookup.mockResolvedValue(link);
  f.getLink.mockResolvedValue(link);
  f.insert.mockResolvedValue({ event, duplicate: false });
  f.claim.mockResolvedValue(true);
  f.claimReply.mockImplementation(async row => row);
  f.patch.mockResolvedValue(undefined);
  f.result.mockResolvedValue(result);
  f.daily.mockImplementation(async (from:string,to:string)=>{
    const rows=[];
    for (let day=from; day<=to; day=addDays(day,1)) rows.push({day,receipts:1,reversedReceipts:0,reversedAmount:0,coverage:'complete',
      amountMissing:0,grossAmount:12,netAmount:12,unitsLinked:5,unitsUnlinked:0});
    return rows;
  });
  f.previous.mockResolvedValue(null);
  f.purchase.mockResolvedValue({ delivery:{ count:3,cents:4280,missing:0,undated:0 }, invoice:{count:1,cents:4280,missing:0,undated:0} });
});
afterEach(() => { vi.unstubAllEnvs(); vi.resetAllMocks(); });

describe('accesso ai riepiloghi dell’agente', () => {
  it.each(['telegram', 'web', 'whatsapp'] as const)('firma %s mantenendo le protezioni di canale', surface => {
    const payload = JSON.parse(Buffer.from(mintChannelJwt('user', now, surface).split('.')[1], 'base64url').toString('utf8'));
    expect(payload).toMatchObject({ bakeryos_channel: 'whatsapp', bakeryos_surface: surface, sub: 'user', role: 'authenticated' });
  });
  it('nessuna chiamata in assenza della sessione firmata o da un canale diverso', async () => {
    const read = () => readAnswer('analytics.period_result', input, 'owner', ctx);
    await expect(read()).rejects.toMatchObject({ reason: 'channel_rule' });
    await expect(runAsMember({ userId: 'user', email: null }, read)).rejects.toMatchObject({ reason: 'channel_rule' });
    await expect(asTelegram(() => readAnswer('analytics.period_result', input, 'owner', { ...ctx, channel: 'whatsapp' }))).rejects.toMatchObject({ reason: 'channel_rule' });
    expect(f.result).not.toHaveBeenCalled();
  });
  it('rifiuta un’altra organizzazione, un ruolo falso, una data impossibile e gli attributi liberi', async () => {
    const read = (payload: unknown) => asTelegram(() => readAnswer('analytics.period_result', payload, 'owner', ctx));
    for (const extra of [{ organizationId: 'org' }, { role: 'owner' }, { channel: 'web' }, { to: '2026-02-31' }, { from: '2024-01-01' }]) {
      await expect(read({ ...input, ...extra })).rejects.toMatchObject({ reason: 'schema' });
    }
    for (const change of [{ organizationId: 'other' }, { userId: 'other' }, { role: 'baker' }]) {
      f.session.mockResolvedValueOnce({ ...member, ...change });
      await expect(read(input)).rejects.toMatchObject({ reason: 'role' });
    }
    expect(f.result).not.toHaveBeenCalled();
  });
  it.each(['viewer', 'baker'])('il profilo %s legge le scadenze, senza ottenere i dati riservati', async role => {
    f.session.mockResolvedValue({ ...member, role });
    f.stock.mockResolvedValue({ through: '2026-12-09', balanceCents: 5000, unpricedProducts: 1, bands: [], expiring: { valueCents: 1450, unpriced: 0 },
      plannedCents: null, uncoveredCents: null, anomalies: [], plansAvailable: false });
    await expect(asTelegram(() => readAnswer('analytics.period_result', input, role, ctx))).rejects.toMatchObject({ reason: 'role' });
    const answer = await asTelegram(() => readAnswer('analytics.stock_value', {}, role, ctx));
    expect(answer.lines.join(' ')).toContain('14,50 €');
    expect(answer.lines.join(' ')).toContain('dato mancante');
    expect(answer.offers).toEqual([]);
    expect(f.result).not.toHaveBeenCalled();
  });
  it.each([
    'Solo le due Mandorle. Dammi i kg separati e totali e il valore dei lotti.',
    'Per 100 cornetti alla crema, quanta farina serve nel solo impasto? Calcola anche il burro con dosi frazionabili.',
    'Confronta le consegne e le fatture di ottobre. Che errore farei se le sommassi come acquisti diversi?',
  ])('mantiene in sola lettura tutto il turno «%s»', async body => {
    const out = await ask(body);
    expect(out[0]).toMatchObject({ type: 'text', body: expect.stringMatching(/consultazione|pesata|DDT per data di consegna/u) });
    if (body.startsWith('Confronta')) {
      expect(f.purchase).toHaveBeenCalledWith({from:'2026-10-01', to:'2026-10-31', basis:'both'});
      expect(out[0].body).toContain('due volte');
    }
    expect(out.every(message => message.type === 'text')).toBe(true);
    expect(f.expire).not.toHaveBeenCalled();
    expect(f.recovery).not.toHaveBeenCalled();
    expect(f.proposals).not.toHaveBeenCalled();
  });

  it('scarta anche una proposta restituita da un percorso specializzato', async () => {
    const writes = interpret('Ho contato 3 kg di burro', CTX);
    expect(writes[0].type).toBe('write');
    const route = vi.spyOn(operational, 'operationalRequest').mockReturnValueOnce(writes);
    try {
      expect(await ask('Quanti kg di burro restano?')).toEqual([{ type: 'text', body: CLARIFY_READ }]);
      expect(route).toHaveBeenCalledOnce();
      expect(f.proposals).not.toHaveBeenCalled();
    } finally { route.mockRestore(); }
  });

  it('una domanda in didascalia non avvia il ricevimento', async () => {
    const out = await askWithOptions('Quanto burro abbiamo ricevuto a ottobre?', { image: true });
    expect(out).toEqual([{ type: 'text', body: expect.stringContaining('senza allegati') }]);
    expect(f.recovery).not.toHaveBeenCalled();
    expect(f.proposals).not.toHaveBeenCalled();
  });

  it('la decisione del modello non può trasformare la domanda in un conteggio', async () => {
    const claude = claudeDepsFromEnv({ CHANNEL_TEXT_AI: 'haiku', CHANNEL_ANTHROPIC_API_KEY: 'test' } as NodeJS.ProcessEnv);
    claude.create = async () => { throw new Error('simulazione offline'); };
    const phrase = 'Ho contato 3 kg di burro';
    const outcomes = interpret(phrase, CTX);
    expect(outcomes[0].type).toBe('write');
    const decision = vi.spyOn(understanding, 'decide').mockReturnValue({ kind: 'present', outcomes, phrase });
    try {
      const out = await askWithOptions('Come mai il dato di ieri è così basso?', { claude });
      expect(decision).toHaveBeenCalled();
      expect(out).toEqual([{ type: 'text', body: CLARIFY_READ }]);
      expect(f.recovery).not.toHaveBeenCalled();
      expect(f.proposals).not.toHaveBeenCalled();
    } finally { decision.mockRestore(); }
  });

  it('la richiesta non entra mai nei percorsi di conferma e recupero', async () => {
    const out = await ask('Quanto abbiamo guadagnato oggi?');
    expect(f.result).toHaveBeenCalledWith(TODAY, TODAY);
    expect(out).toEqual([{ type: 'text', body: expect.stringContaining('32,04 €'), analyticsAudience: 'owner' }]);
    expect(currentChannelStore()).toBeUndefined();
    await expect(previewWrite('analytics.period_result', input, 'owner', ctx)).rejects.toMatchObject({ reason: 'unknown_action' });
    await expect(applyWrite('analytics.period_result', input, 'owner', ctx)).rejects.toMatchObject({ reason: 'unknown_action' });
    expect(f.recovery).not.toHaveBeenCalled();
    expect(f.expire).not.toHaveBeenCalled();
    expect(f.proposals).not.toHaveBeenCalled();
  });
  it('mantiene quattro letture, ricalcola il confronto e ignora le bozze aperte', async()=>{
    const turns=['Quanto ho fatturato a ottobre?', 'E a settembre?', 'Qual è la differenza percentuale?', 'E considerando solo i fine settimana?'];
    f.result.mockImplementation(async (from:string)=>({...result,revenueCents:from.startsWith('2026-10')?10000:8000}));
    for (const [i,body] of turns.entries()) {
      const row={...event,id:'test-'+i,created_at:new Date(now.getTime()-(4-i)*1000).toISOString()};
      f.insert.mockResolvedValueOnce({event:row,duplicate:false});
      const answer=await ask(body);
      expect(answer).toHaveLength(1);
      expect(answer[0]).toMatchObject({type:'text',analyticsAudience:'owner'});
      if (i===2) expect(answer[0].body).toContain('-20%');
      if (i===3) expect(answer[0].body).toContain('sabato e domenica');
      const saved=f.patch.mock.calls.find(([id,patch])=>id===row.id && patch.transcript?.queryContext)?.[1];
      expect(saved.transcript.queryContext).not.toHaveProperty('text');
      f.previous.mockResolvedValue({...row,...saved,status:'done',reply_sent:true});
    }
    expect(f.revoke).not.toHaveBeenCalled();
    expect(f.expire).not.toHaveBeenCalled();
    expect(f.proposals).not.toHaveBeenCalled();
    expect(f.recovery).not.toHaveBeenCalled();
  });
  it('non permette accesso al conto economico o ai documenti con permessi di lettore',async()=>{
    for (const body of ['Quanto ho fatturato a settembre?', 'Quante fatture abbiamo ricevuto a ottobre?']){
      f.membership.mockResolvedValue({role:'viewer',email:null});
      const out=await ask(body);
      expect(out[0].body).toMatch(/titolare/i);
    }
    expect(f.result).not.toHaveBeenCalled();
    expect(f.purchase).not.toHaveBeenCalled();
  });
  it('un errore di copertura non attiva una lettura di oggi o un recupero operativo',async()=>{
    f.daily.mockResolvedValueOnce([]);
    const [answer]=await ask('Quanti scontrini ho emesso dal 2 al 5 settembre?');
    expect(answer.body).toContain('incompleta');
    expect(f.daily).toHaveBeenCalledOnce();
    expect(f.daily).toHaveBeenCalledWith('2026-09-02','2026-09-05');
    expect(f.recovery).not.toHaveBeenCalled();
  });
  it('nei dati incompleti non inventa un utile', async () => {
    f.result.mockResolvedValueOnce({ ...result, resultCents: null, resultPct: null, warnings: ['Mancano i prezzi.'] });
    const [answer] = await ask('Qual è l’utile?');
    expect(answer.body).toContain('Risultato gestionale non disponibile');
    expect(answer.body).toContain('Mancano i prezzi.');
  });
  it('nega gli ID esterni e mostra la media separata dalla previsione scelta senza aprire il piano', async () => {
    const payload = { targetDay: '2026-12-03', recipeIds: [recipe] };
    const read = (context: ActionContext) => asTelegram(() => readAnswer('analytics.production_need', payload, 'owner', context));
    await expect(read(ctx)).rejects.toThrow('Ricetta non disponibile.');
    expect(f.demand).not.toHaveBeenCalled();
    const catalog = { ...CATALOG, recipes: [{ ...CATALOG.recipes[0], id: recipe }] };
    const row = { recipeId: recipe, name: 'Brioche', sold: null, unit: 'pz', validDays: 23, excludedDays: 2,
      width: 8, weighted: 18.5, forecast: 20, method: 'Mediana degli ultimi 4', booked: 2, available: 0, planned: 20,
      extraPieces: 2, extraBatches: 1, pickupShortage: 0, mae: 1.2, warnings: [] };
    f.demand.mockResolvedValue({ from: '2026-11-03', to: TODAY, rows: [row], warnings: [] });
    const answer = await read({ ...ctx, catalog });
    expect(f.demand).toHaveBeenCalledWith('2026-11-03', TODAY, payload.targetDay);
    expect(answer.offers).toEqual([]);
    const body = answer.lines.join(' ');
    expect(body).toContain('venduto da verificare');
    expect(body).toContain('18,5 pezzi');
    expect(body).toContain('20 pezzi (Mediana degli ultimi 4)');
    expect(body).toContain('Da aggiungere · 2 pezzi (1 dose)');
  });
  it('rifiuta le richieste miste senza neppure preparare una proposta', async () => {
    const out = await ask('Mostrami l’utile e aggiungi 10 brioche al piano');
    expect(out[0].body).toContain('Invia le altre operazioni a parte');
    expect(f.result).not.toHaveBeenCalled();
    expect(f.recovery).not.toHaveBeenCalled();
    expect(f.proposals).not.toHaveBeenCalled();
  });
  it.each(['text', 'button'])('non raddoppia la consegna Telegram già in corso (%s)', async kind => {
    const reply = [{ type: 'text', body: 'Risposta già salvata' }];
    f.insert.mockResolvedValueOnce({ duplicate: true, event: { ...event, kind, status: 'done', reply_sent: false, reply } });
    f.claimReply.mockResolvedValueOnce(null);
    expect(await ask('Utile di ieri')).toEqual([]);
    expect(f.claimReply).toHaveBeenCalledOnce();
    expect(f.result).not.toHaveBeenCalled();
    expect(f.proposals).not.toHaveBeenCalled();
  });
  it('ricontrolla il titolare alla consegna e alla riconsegna senza revocare proposte indipendenti', async () => {
    f.atDelivery.mockResolvedValue('viewer');
    expect((await ask('Utile di ieri'))[0].body).toContain('riservati');
    const reply = [{ type: 'text', analyticsAudience: 'owner', body: 'Dati sensibili' }];
    f.insert.mockResolvedValueOnce({ duplicate: true, event: { ...event, reply_sent: false, status: 'done', reply } });
    expect((await ask('Utile di ieri'))[0].body).toContain('riservati');
    expect(f.result).toHaveBeenCalledTimes(1);
    expect(f.revoke).not.toHaveBeenCalled();
    expect(f.patch).toHaveBeenCalledWith(event.id, expect.objectContaining({ reply: [{ type: 'text', body: expect.stringContaining('riservati') }] }));
  });
  it.each(['ruolo', 'collegamento', 'guasto', 'valido'])('ricontrolla il destinatario dopo Learning (%s)', async caso => {
    const org = '00000000-0000-4000-8000-000000000001';
    const current = { ...link, organization_id: org };
    vi.stubEnv('PILOT_METADATA', 'on');
    vi.stubEnv('PILOT_ORG_IDS', org + ',' + org.replace(/1$/, '2'));
    f.session.mockResolvedValue({ ...member, organizationId: org });
    f.lookup.mockResolvedValue(current);
    f.getLink.mockResolvedValue(current);
    f.insert.mockResolvedValue({ event: { ...event, organization_id: org }, duplicate: false });
    f.claim.mockImplementationOnce(async () => {
      if (caso === 'ruolo') f.atDelivery.mockResolvedValue('baker');
      if (caso === 'collegamento') f.getLink.mockResolvedValue({ ...current, status: 'revoked' });
      if (caso === 'guasto') f.getLink.mockRejectedValue(new Error('offline'));
      return true;
    });
    const out = await ask('Utile di ieri');
    expect(f.claim).toHaveBeenCalledOnce();
    expect(f.result).toHaveBeenCalledOnce();
    expect(out).toHaveLength(caso === 'valido' ? 1 : 0);
    if (caso !== 'valido') expect(f.patch).not.toHaveBeenCalledWith(event.id, { reply_sent: true });
    if (caso === 'guasto') expect(f.release).toHaveBeenCalledWith(event.id, expect.any(String));
    else if (caso !== 'valido') expect(f.hold).toHaveBeenCalledWith(event.id, expect.any(String));
    else expect(out[0].body).toContain('32,04');
  });
  it('non consegna più dopo la revoca del collegamento', async () => {
    f.getLink.mockResolvedValueOnce({ ...link, status: 'revoked' });
    const [answer] = await ask('Utile di ieri');
    expect(answer.body).not.toContain('32,04 €');
    expect(f.revoke).toHaveBeenCalledWith(link.id);
  });
  it('al cambio di ruolo filtra anche i vecchi messaggi del pannello', async () => {
    f.getLink.mockResolvedValue({ ...link, channel: 'web', wa_user_id: 'web:user' });
    f.history.mockResolvedValue([{ ...event, wamid: 'web:user:1', status: 'done', transcript: { acquired: { text: 'Quanto mi resta?' } },
      reply: [{ type: 'text', analyticsAudience: 'owner', body: 'Dati sensibili' }] }]);
    expect((await openWebThread()).messages).toHaveLength(2);
    f.atDelivery.mockResolvedValue('baker');
    expect((await openWebThread()).messages).toHaveLength(0);
  });
  it('la ricetta fuori dalle prime cinquanta mantiene tutte le sue unità', async () => {
    const sold = { recipeId: recipe, productName: 'Brioche', linked: true, receipts: 1 };
    f.products.mockResolvedValue([{ ...sold, quantity: 3, unit: 'pz' }, { ...sold, quantity: 2, unit: 'porzioni' }]);
    const lines = await topProducts.answer({ ...input, label: 'oggi', recipeIds: [recipe] }, ctx);
    expect(f.top).not.toHaveBeenCalled();
    expect(f.products).toHaveBeenCalledWith(TODAY, TODAY, [recipe]);
    expect(lines).toContain('• Brioche: 3 pezzi in 1 scontrino');
    expect(lines).toContain('• Brioche: 2 porzioni in 1 scontrino');
    const preview = await sale.preview({ lines: [{ recipeId: recipe, quantity: 3, name: 'Brioche' }] }, ctx);
    expect(preview).toMatchObject({ kind: 'done', message: expect.stringContaining('3 pezzi e 2 porzioni negli scontrini') });
    expect(f.top).not.toHaveBeenCalled();
  });
  it('il riepilogo tiene distinti pezzi e porzioni, anche se il dettaglio manca', async () => {
    f.units.mockResolvedValueOnce([{ unit: 'pz', quantity: 3 }, { unit: 'porzioni', quantity: 2 }]).mockRejectedValueOnce(new Error());
    const read = () => summary.answer({ ...input, label: 'oggi' }, ctx);
    const lines = await read();
    expect(lines).toContain('• Pezzi venduti: 3');
    expect(lines).toContain('• Porzioni vendute: 2');
    const missing = await read();
    expect(missing).toContain('• Quantità per unità di vendita non disponibili.');
    expect(missing).not.toContain('• Pezzi venduti: 5');
  });
});

import { publishObservation } from '../learning';
const probe = vi.hoisted(() => vi.fn());
vi.mock('@/lib/supabase/admin', () => ({createAdminClient: () => ({rpc: probe})}));
it('analisi Telegram senza testo operativo, acquisizione autorizzata separata', async () => {
  const org = '00000000-0000-4000-8000-000000000001';
  vi.stubEnv('PILOT_ORG_IDS', org + ',' + recipe);
  vi.stubEnv('PILOT_METADATA', 'on');
  vi.stubEnv('PILOT_TEXTS', 'on');
  f.session.mockResolvedValue({...member,organizationId:org});
  f.lookup.mockResolvedValue({...link, organization_id: org});
  f.getLink.mockResolvedValue({...link, organization_id: org});
  f.insert.mockResolvedValue({ event:{...event,organization_id:org}, duplicate:false });
  const steps:string[]=[];
  probe.mockImplementation((_,p) => ({abortSignal:async()=>{
    await Promise.resolve();
    steps.push(p.h.input?'testo':'metadati');
    return {data:p.h.input?'saved':'need_input'};
  }}));
  const send = async () => {await publishObservation('whatsapp_events',event.id,'done',null);return true;};
  f.claim.mockImplementation(send);
  f.patch.mockImplementation(async (_,p)=>{if(p.status==='done')await send()});
  const question = 'Quanto ho guadagnato oggi?';
  const [reply]=await ask(question,{telegramDate:Math.floor(now.getTime()/1000),updateId:1},()=>steps.push('invio'));
  expect(steps).toEqual(['metadati','testo','invio']);
  expect(reply.body).toContain('32,04 €');
  expect(f.result).toHaveBeenCalledOnce();
  expect(f.proposals).not.toHaveBeenCalled();
  expect(JSON.stringify(f.patch.mock.calls)).not.toContain(question);
  expect(probe.mock.calls.map(x=>x[1].h.input)).toEqual([undefined,question]);
});
