import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {observeTurn,publishObservation,journalStats} from '../learning';

const rpc = vi.hoisted(()=>vi.fn());
vi.mock('server-only',()=>({}));
vi.mock('@/lib/supabase/admin',()=>({createAdminClient:()=>({rpc})}));
const org = '00000000-0000-4000-8000-000000000001';
const origin = {telegramDate:123,updateId:45};
const body = 'Quanto ho fatturato a settembre 2026?';
const event = () => publishObservation('whatsapp_events','t','done',null);
const sent = () => publishObservation('delivery','t','done',null);
const run = () => observeTurn(org,'t',event,origin,body);
const result = (data:string,status=200) => ({abortSignal:async()=>({data,status,error:status===200?null:{}})});
const respond = (...states:string[]) => states.forEach(s=>rpc.mockReturnValueOnce(result(s)));

beforeEach(()=>{
  vi.spyOn(console,'warn').mockImplementation(()=>{});
  vi.stubEnv('PILOT_ORG_IDS',org+','+org.replace(/1$/,'2'));
  vi.stubEnv('PILOT_METADATA','on');
  vi.stubEnv('PILOT_TEXTS','on');
});
afterEach(()=>{
  expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toContain(body);
  vi.restoreAllMocks();vi.unstubAllEnvs();rpc.mockReset();
});

it('ricontrolla lo stesso tentativo prima di colmare la domanda',async()=>{
  respond('need_input','busy','need_input','saved');
  await run();
  const calls=rpc.mock.calls.map(c=>c[1].h);
  expect(calls.map(h=>h.input)).toEqual([undefined,body,undefined,body]);
  expect(calls[2].resume).toBe(true);
  expect(new Set(calls.map(h=>h.attempt)).size).toBe(1);
});

it.each(['denied','repeat','incomplete','saved'])('non insiste dopo %s',async state=>{
  respond(state);
  await run();
  expect(rpc).toHaveBeenCalledOnce();
  expect(rpc.mock.calls[0][1].h.input).toBeUndefined();
});

it('non ritenta un divieto HTTP',async()=>{
  rpc.mockReturnValueOnce(result('',403));
  await run();
  expect(rpc).toHaveBeenCalledOnce();
});

it('non rimanda il testo se la copia risulta completa dopo la perdita della risposta',async()=>{
  respond('need_input');
  rpc.mockReturnValueOnce(result('',0));
  respond('saved');
  await run();
  expect(rpc.mock.calls.map(c=>c[1].h.input)).toEqual([undefined,body,undefined]);
});

it('si ferma se viene spenta la raccolta dei testi',async()=>{
  respond('busy');
  rpc.mockReturnValueOnce({abortSignal:async()=>{
    vi.stubEnv('PILOT_TEXTS','off');
    return {data:'need_input'};
  }});
  await run();
  expect(rpc).toHaveBeenCalledTimes(2);
  expect(JSON.stringify(rpc.mock.calls)).not.toContain(body);
});

it('non ripete la consegna Telegram e non manda il testo nella conferma',async()=>{
  const send=vi.fn();
  respond('need_input','busy','busy','busy','saved','need_input','saved');
  await observeTurn(org,'t',async()=>{await event();send();await sent()},origin,body);
  expect(send).toHaveBeenCalledOnce();
  expect(rpc).toHaveBeenCalledTimes(7);
  expect(rpc.mock.calls.filter(c=>c[1].entity==='delivery').every(c=>!c[1].h.input)).toBe(true);
  expect(rpc.mock.calls[6][1].h.input).toBe(body);
});

it('osserva un guasto persistente senza ciclo di tentativi',async()=>{
  const before=journalStats().missed;
  rpc.mockReturnValue(result('',503));
  await observeTurn(org,'t',async()=>{await event();await sent()},origin,body);
  expect(rpc).toHaveBeenCalledTimes(4);
  expect(journalStats().missed).toBe(before+2);
});
