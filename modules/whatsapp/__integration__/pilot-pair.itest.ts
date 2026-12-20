import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { noteAction, observeTurn, publishObservation } from '../learning';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => ({ rpc }) }));

const a = '10000000-0000-4000-8000-000000000001';
const b = '20000000-0000-4000-8000-000000000002';
const c = '30000000-0000-4000-8000-000000000003';
const pair = [b, a].join(',');
const emit = (id: string) => publishObservation('whatsapp_events', id, 'done', null);

beforeEach(() => {
  vi.stubEnv('PILOT_ORG_ID', '');
  vi.stubEnv('PILOT_METADATA', 'on');
  vi.stubEnv('LEARNING_CAPTURE', 'off');
  vi.stubEnv('PILOT_ORG_IDS', pair);
  rpc.mockReset().mockReturnValue({ abortSignal: async () => ({ data: 'saved' }) });
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

it('isola turni simultanei e ignora la terza sede senza bloccare il gestionale', async () => {
  const values = await Promise.all([a,b,c].map((org, i) => observeTurn(org, 'evt'+i, async () => {
    noteAction(['stock.show','orders.show','recipes.show'][i]);
    await Promise.resolve();
    await emit('evt'+i);
    return i;
  })));
  expect(values).toEqual([0,1,2]);
  expect(rpc).toHaveBeenCalledTimes(2);
  for (const [i, org] of [a,b].entries()) {
    expect(rpc).toHaveBeenCalledWith('pilot_observe', expect.objectContaining({
      target:'evt'+i, h:expect.objectContaining({ orgs:[a,b], org, event:'evt'+i, action:['stock.show','orders.show'][i] }),
    }));
  }
});

it('scrive una sola richiesta senza assegnare una sede arbitraria alle consegne fuori turno', async () => {
  await publishObservation('delivery', 'evt', 'done', null);
  expect(rpc).toHaveBeenCalledTimes(1);
  const h = rpc.mock.calls[0][1].h;
  expect(h.orgs).toEqual([a,b]);
  expect(h.org).toBeUndefined();
  expect(h.event).toBeUndefined();
});

it('si ferma con lista incompleta, duplicata, invalida, eccessiva, vecchi interruttori o pilota spento', async () => {
  for (const list of ['',a,[a,a].join(','),[a,'-'].join(','),[a,b,c].join(',')]) {
    vi.stubEnv('PILOT_ORG_IDS',list);
    await observeTurn(a,'evt',() => emit('evt'));
  }
  vi.stubEnv('PILOT_ORG_IDS',pair);
  vi.stubEnv('PILOT_ORG_ID',a);
  await emit('evt');
  vi.stubEnv('PILOT_ORG_ID','');
  vi.stubEnv('LEARNING_CAPTURE','on');
  await emit('evt');
  vi.stubEnv('PILOT_METADATA','off');
  vi.stubEnv('LEARNING_ORG_ID',a);
  await observeTurn(a,'evt',() => emit('evt'));
  expect(rpc).not.toHaveBeenCalled();
});

it('un guasto di Learning lascia invariati esito ed eccezioni del gestionale', async () => {
  vi.spyOn(console,'warn').mockImplementation(() => {});
  rpc.mockImplementation(() => { throw Error('offline'); });
  expect(await observeTurn(b,'evt',async () => { await emit('evt'); return 42; })).toBe(42);
  await expect(observeTurn(a,'evt',async () => { throw Error('operazione'); })).rejects.toThrow('operazione');
});

it('tiene separati i riferimenti Telegram di due turni e non li inventa al recupero', async () => {
  await Promise.all([a,b].map((org, i) => observeTurn(org,'test'+i, async () => {
    await Promise.resolve();
    await emit('test'+i);
  }, { telegramDate: 1800000000+i, updateId: i })));
  for (const [i, org] of [a,b].entries()) {
    expect(rpc).toHaveBeenCalledWith('pilot_observe', expect.objectContaining({
      target:'test'+i, h:expect.objectContaining({ org, telegramDate: 1800000000+i, updateId:i }),
    }));
  }
  await observeTurn(a,'recovery',() => emit('recovery'));
  expect(rpc.mock.calls[2][1].h.telegramDate).toBeUndefined();
});
