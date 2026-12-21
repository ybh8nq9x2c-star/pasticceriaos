import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {observeTurn,publishObservation} from '../learning';

const rpc=vi.hoisted(()=>vi.fn());
vi.mock('server-only',()=>({}));
vi.mock('@/lib/supabase/admin',()=>({createAdminClient:()=>({rpc})}));
const org='00000000-0000-4000-8000-000000000001';
const origin={telegramDate:123,updateId:45};
const close=()=>publishObservation('whatsapp_events','t','done',null);
const sent=()=>publishObservation('delivery','t','done',null);
const reply=(...steps:(string|number)[])=>steps.forEach(x=>rpc.mockReturnValueOnce({
  abortSignal:async()=>typeof x==='number'?{status:x,error:{}}:{status:200,data:x}
}));
beforeEach(()=>{
  vi.spyOn(console,'warn').mockImplementation(()=>{});
  vi.spyOn(console,'info').mockImplementation(()=>{});
  vi.stubEnv('PILOT_ORG_IDS',org+','+org.replace(/1$/,'2'));
  vi.stubEnv('PILOT_METADATA','on');vi.stubEnv('PILOT_TEXTS','on');
});
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllEnvs();rpc.mockReset()});
it.each([408,429,500,502,503,504])('ricontrolla il titolo dopo HTTP %i',async code=>{
  reply('need_input',code,'need_input','saved');
  await observeTurn(org,'t',close,origin,'test sintetico');
  expect(rpc.mock.calls.map(x=>x[1].h.input)).toEqual([undefined,'test sintetico',undefined,'test sintetico']);
});
it('mantiene disponibile il recupero se il catalogo ha richiesto oltre 4,5 secondi',async()=>{
  let t=10;
  vi.spyOn(performance,'now').mockImplementation(()=>t);
  reply('need_input',503,'need_input',503,'saved','need_input','saved');
  await observeTurn(org,'t',async()=>{t+=9000;await close();await sent()},origin,'turno lungo');
  expect(rpc.mock.calls.length).toBe(7);
  expect(rpc.mock.calls.at(-1)?.[1].h.input).toBe('turno lungo');
});
it('nessun nuovo invio del testo dopo la scadenza del recupero',async()=>{
  let t=10;
  vi.spyOn(performance,'now').mockImplementation(()=>t);
  reply('need_input',503,'need_input',503,'saved');
  await observeTurn(org,'t',async()=>{await close();t+=6000;await sent()},origin,'turno lungo');
  expect(rpc.mock.calls.length).toBe(5);
});
it.each([[' ','unavailable'],['token sintetico','filtered'],['collega 1234 5678','filtered'],['test','candidate']])('classifica %s prima del dispatch',async(input,state)=>{
  reply('saved');
  await observeTurn(org,'t',close,origin,input);
  expect(rpc.mock.calls[0][1].h.capture).toBe(state);
  expect(rpc.mock.calls[0][1].h.input).toBeUndefined();
});
it('non espone il testo con il permesso applicativo spento',async()=>{
  vi.stubEnv('PILOT_TEXTS','off');
  reply('need_input');
  await observeTurn(org,'t',close,origin,'riservato');
  expect(rpc.mock.calls[0][1].h.capture).toBe('excluded');
  expect(JSON.stringify(rpc.mock.calls)).not.toContain('riservato');
});
