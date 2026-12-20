import {it,expect,vi,beforeEach,afterEach} from 'vitest';
import {journalStats,observeTurn,publishObservation} from '../learning';
vi.mock('server-only',()=>({}));
const sink=vi.hoisted(()=>vi.fn());
vi.mock('@/lib/supabase/admin',()=>({createAdminClient:()=>({rpc:sink})}));
const org='00000000-0000-4000-8000-000000000001';
const origin={telegramDate:123,updateId:12};
const run=(input:string,o=org,target='e')=>observeTurn(o,'e',()=>publishObservation('whatsapp_events',target,'done',null),origin,input);
beforeEach(()=>{
  vi.stubEnv('PILOT_ORG_IDS',org+','+org.replace(/1$/,'2'));
  vi.stubEnv('PILOT_METADATA','on');vi.stubEnv('PILOT_TEXTS','on');
  sink.mockImplementation((_,p)=>({abortSignal:async()=>({data:p.h.hasInput&&!p.h.input?'need_input':'saved'})}));
});
afterEach(()=>{vi.unstubAllEnvs();vi.clearAllMocks()});
it.each(['collega 1234 5678','a@b','https://invalid','token','x'.repeat(2001),'  '])('filtro %#',async q=>{
  await run(q);expect(sink).toHaveBeenCalledTimes(1);expect(sink.mock.calls[0][1].h.hasInput).toBe(false);
});
it.each(['saved','repeat','denied'])('nessun testo dopo %s',async data=>{
  sink.mockReturnValueOnce({abortSignal:async()=>({data})});
  await run('quanto?'); expect(sink).toHaveBeenCalledTimes(1);expect(sink.mock.calls[0][1].h.input).toBeUndefined();
});
it('nessun incrocio',async()=>{
  await run('x','other');expect(sink).not.toHaveBeenCalled();
  await run('x',org,'other');vi.stubEnv('PILOT_TEXTS','off');await run('y');
  expect(sink.mock.calls.map(x=>x[1].h.hasInput)).toEqual([false,false]);
});
it('concorrenza',async()=>{
  await Promise.all(['uno','due'].map((q,i)=>observeTurn(org,q,()=>publishObservation('whatsapp_events',q,'done',null),{...origin,updateId:i+1},q)));
  expect(sink.mock.calls.filter(x=>x[1].h.input).map(x=>x[1].h.input===x[1].target)).toEqual([true,true]);
});
it('non espone testo su proposte, consegna o origine assente',async()=>{
  await observeTurn(org,'e',async()=>{
    await publishObservation('whatsapp_proposals','e','open',1);
    await publishObservation('delivery','e','done',null);
  },origin,'voce sintetica');
  await observeTurn(org,'e',()=>publishObservation('whatsapp_events','e','done',null),undefined,'voce sintetica');
  expect(sink.mock.calls).toHaveLength(3);
  expect(JSON.stringify(sink.mock.calls)).not.toContain('voce sintetica');
});
it('si arresta se gli interruttori cambiano in attesa della richiesta del database',async()=>{
  const warn=vi.spyOn(console,'warn').mockImplementation(()=>{});
  try {
    sink.mockReturnValueOnce({abortSignal:async()=>{vi.stubEnv('PILOT_TEXTS','off');return {data:'need_input'};}});
    await run('voce sintetica');
    expect(sink).toHaveBeenCalledOnce();
    expect(JSON.stringify(sink.mock.calls)).not.toContain('voce sintetica');
  } finally {warn.mockRestore()}
});
it.each([1,2])('il guasto alla RPC %i non ripete la gestione e non espone il contenuto nei log',async n=>{
  const warn=vi.spyOn(console,'warn').mockImplementation(()=>{});
  const initial=journalStats().missed;
  let call=0;
  let ops=0;
  sink.mockImplementation(()=>({abortSignal:async()=>{
    if(++call===n) throw Error('voce sintetica');
    return {data:'need_input'};
  }}));
  try {
    const reply=await observeTurn(org,'e',async()=>{
      ops++;
      await publishObservation('whatsapp_events','e','done',null);
      return 'esito';
    },origin,'voce sintetica');
    expect(reply).toBe('esito');
    expect(call).toBe(n);
    expect(ops).toBe(1);
    expect(journalStats().missed).toBe(initial+1);
    expect(JSON.stringify(warn.mock.calls)).not.toContain('voce sintetica');
  } finally {warn.mockRestore()}
});
