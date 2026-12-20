import { describe, expect, it } from 'vitest';
import { queryPeriod } from '../query-period';
import { callsFor, planQuery, respectsPeriod, wantsQuery } from '../query-plan';
import { readMemory, type QueryMemory } from '../query-model';
import { consultation } from '../consultation';
import type { EventRow } from '../repository';
import { CATALOG, TODAY } from './fixtures';

const identity = {userId:'a',organizationId:'sede',linkId:'chat',role:'owner'} as const;
const query = (s:string, previous?:QueryMemory) => planQuery(s, queryPeriod(s,TODAY), CATALOG,previous);
const memory = (s:string,previous?:QueryMemory):QueryMemory=>{
  const response=query(s,previous);
  if (!response?.plan) throw new Error(s);
  return {...identity,version:1,plan:response.plan,prior:response.prior};
};
const now=Date.parse(TODAY+'T10:00:00Z');
const at=(ms:number)=>new Date(now-ms).toISOString();
const origin={telegramDate:now/1000, updateId:4};
const event={created_at:at(0),id:'adesso'} as EventRow;
const last = {...memory('Quanto burro avevo in magazzino al 9 ottobre?'),sent:origin.telegramDate-5,update:3};
const previous = {id:'prima',link_id:'chat',organization_id:'sede',status:'done',reply_sent:true,
  transcript:{queryContext:last},created_at:at(5000)} as unknown as EventRow;

describe('Riferimenti di una lettura Telegram',()=>{
  it('conserva il confronto, il verso e il filtro senza conservare le cifre',()=>{
    const oct=memory('Quanto ho fatturato a ottobre?');
    const sep=memory('E a settembre?',oct);
    const diff=memory('Qual è la differenza percentuale?',sep);
    const weekend=memory('E considerando solo i fine settimana?',diff);
    expect(weekend.plan).toEqual({topic:'economy',metrics:['gross','net'],filter:'weekend',
      periods:[{from:'2026-10-01',to:'2026-10-31'},{from:'2026-09-01',to:'2026-09-30'}]});
    expect(callsFor(weekend.plan)).toHaveLength(1);
    expect(query('E quanti DDT ho ricevuto a giugno?',weekend)?.plan).toMatchObject({topic:'purchases',metrics:[],periods:[{from:'2026-06-01'}]});
    expect(query('E a marzo?',undefined)?.ask).toBeTruthy();
    expect(query('E nello stesso mese il 31/02/2025?',oct)?.ask).toBeTruthy();
  });
  it('riconosce una domanda unitaria e scambia i termini se la base segue «rispetto a»',()=>{
    const plan=memory('A marzo rispetto a gennaio, qual è il ricavo netto? E per giorno di apertura?').plan;
    expect(plan.periods.map(p=>p.from)).toEqual(['2026-01-01','2026-03-01']);
    expect(plan.metrics).toEqual(expect.arrayContaining(['net','daily']));
    expect(query('Quanto ho incassato dal primo al 16 settembre 2026?')?.plan?.periods[0]).toEqual({from:'2026-09-01',to:'2026-09-16'});
    expect(query('Dal tre al dodici febbraio 2026, quanti scontrini?')?.plan?.periods[0]).toEqual({from:'2026-02-03',to:'2026-02-12'});
  });
  it('un chiarimento può risolvere data, prodotto o fornitore. Non porta con sé i filtri di un’altra domanda',()=>{
    const invalid=memory('Quanto ho acquistato a settmbre il 31/09/2026?');
    expect(invalid.plan.pending).toBe('period');
    expect(memory('Ottobre 2026',invalid).plan.periods[0].to).toBe('2026-10-31');
    const missing=memory('Che giacenza avevo il 5 giugno?');
    expect(missing.plan.pending).toBe('article');
    expect(memory('Latte intero',missing).plan.ingredientProductIds).toEqual(['i-latte']);
    expect(memory('E le vendite di luglio?',missing).plan.topic).toBe('sales');
    const who=memory('Per Rossi quanti DDT a maggio?');
    expect(who.plan.pending).toBe('supplier');
    expect(memory('Rossi Angelo',who).plan.supplierId).toBe('s-rossi-a');
    expect(query('E le fatture di fornitore Sconosciuto?',memory('Rossi Angelo',who))?.ask).toBeTruthy();
  });
  it('le omonimie richiedono un chiarimento anche se manca un prefisso di catalogo',()=>{
    const q='Per Nuova Stella confronta DDT e fatture di gennaio';
    const cat={...CATALOG,suppliers:CATALOG.suppliers.slice(0,2).map((s,i)=>({...s,name:i+' · Nuova Stella'}))};
    expect(planQuery(q,queryPeriod(q,TODAY),cat)?.plan?.pending).toBe('supplier');
    expect(planQuery(q,queryPeriod(q,TODAY),{...cat,suppliers:cat.suppliers.slice(0,1)})?.plan?.supplierId).toBe('s-bianchi');
  });
  it('valida provenienza, scadenza, catalogo, consegna e progressione del turno',()=>{
    const read=(row:EventRow)=>readMemory(row,event,now,identity,CATALOG,origin);
    expect(read({...previous,created_at:at(600000)})).toMatchObject(last);
    for(const delta of [{created_at:at(600001)},{created_at:at(0)},{status:'failed'},{reply_sent:false},
      {transcript:null},{link_id:'altro'},{organization_id:'altra'},{id:event.id}])
      expect(read({...previous,...delta} as EventRow)).toBeUndefined();
    for(const delta of [{userId:'b'},{role:'viewer'},{linkId:'altra'},{organizationId:'altra'},{version:2},
      {sent:origin.telegramDate+1},{update:origin.updateId},{answer:'testo'}])
      expect(read({...previous,transcript:{queryContext:{...last,...delta}}} as unknown as EventRow)).toBeUndefined();
    expect(readMemory(previous,event,now,identity,{...CATALOG,ingredients:[]},origin)).toBeUndefined();
    expect(readMemory(previous,event,now,identity,CATALOG,{...origin,telegramDate:origin.telegramDate-601})).toBeUndefined();
  });
  it('evita di riutilizzare un articolo diverso e distingue il saldo attuale da quello storico',()=>{
    expect(query('E di zucchina viola?',last)?.plan?.pending).toBe('article');
    const current=memory('Quanto burro ho in magazzino oggi?');
    expect(callsFor(current.plan,TODAY)[0].payload.asOf).toBeUndefined();
    expect(callsFor(last.plan,TODAY)[0].payload.asOf).toBe('2026-10-09');
  });
  it('il percorso alternativo deve coprire lo stesso periodo',()=>{
    const calendar=queryPeriod('A ottobre',TODAY);
    for(const payload of [{},{day:TODAY},{asOf:TODAY},{from:'2026-10-01',to:TODAY}])
      expect(respectsPeriod('sales.summary',payload,calendar,TODAY)).toBe(false);
    expect(respectsPeriod('sales.summary',calendar.periods[0],calendar,TODAY)).toBe(true);
    expect(respectsPeriod('inventory.stock',{asOf:TODAY},queryPeriod('31/11/2026',TODAY),TODAY)).toBe(false);
  });
  it.each(['Sono arrivati 4 kg di burro', 'Ho buttato 2 kg di burro', 'Ho contato 12 uova',
    'Ho sfornato 40 brioche', 'Ricetta crostata, burro 100 g, farina 200 g', 'Preventivo per Maria, domani alle 17, 2 crostate a 30 euro ciascuna',
    'Registra acconto di 20 euro per Maria','Prepara l’ordine per Bianchi, 10 kg di burro',
    'Archivia il DDT DDT-2026-0090','Verifica IVA fattura 7568', 'Puoi mettere 40 brioche per domani?',
    'Sono arrivati 2 kg di burro e ho buttato 3 uova','Annulla','Conferma','3 brioche'])('non sottrae al percorso operativo «%s»',body=>{
    const calendar=queryPeriod(body,TODAY);
    expect(consultation(body) || wantsQuery(body,calendar)).toBe(false);
    expect(planQuery(body,calendar,CATALOG,memory('Che giacenza avevo ieri?'))).toBeNull();
  });
});
