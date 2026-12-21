import { describe, expect, it, vi } from 'vitest';
import { queryPeriod } from '../query-period';
import { callsFor, planQuery } from '../query-plan';
import type { QueryMemory } from '../query-model';
import { historicalPrice } from '../handlers/telegram-history';
import { telegramQuotes } from '../handlers/telegram-activity';
import { grouped } from '../handlers/telegram-groups';
import { paymentMethod } from '@/modules/sales/receipt-facts';
import type { ActionContext } from '../contract';
import { CATALOG, TODAY } from './fixtures';

const services=vi.hoisted(()=>({prices:vi.fn(),quotes:vi.fn(),accounts:vi.fn(),daily:vi.fn()}));
vi.mock('server-only',()=>({}));
vi.mock('@/modules/catalog/service',()=>({getPriceTimeline:services.prices}));
vi.mock('@/modules/customers/quote-service',()=>({listQuotes:services.quotes,listOrderAccounts:services.accounts}));
vi.mock('@/modules/sales/analytics',()=>({getSalesDaily:services.daily}));

const id='c5111111-2222-4333-8444-000000000001';
const other='c5111111-2222-4333-8444-000000000002';
const catalog={...CATALOG,recipes:[{...CATALOG.recipes[0],name:'Frolla salata',id}],
  ingredients:[{...CATALOG.ingredients[0],name:'Cacao Arco Blu',id},{...CATALOG.ingredients[0],name:'Cacao Arco Oro',id:other}]};
const ctx={catalog,today:TODAY} as ActionContext;
const query=(text:string,prev?:QueryMemory)=>planQuery(text,queryPeriod(text,TODAY),catalog,prev);
const period={from:'2026-03-01',to:'2026-03-31'};

describe('Consultazione vincolata al periodo e alla sede',()=>{
  it('le fatture riprendono il periodo dei DDT, cambiando la base temporale',()=>{
    const first=query('Quanti DDT abbiamo ricevuto nei sei mesi?')!;
    const prior={plan:first.plan!} as QueryMemory;
    const second=query('E le fatture di acquisto?',prior)!;
    expect(callsFor(second.plan!)[0].payload).toMatchObject({from:'2026-06-01',to:'2026-11-30',basis:'invoice'});
  });
  it('non confonde lo stato delle offerte con le emissioni del giorno',()=>{
    const result=query('Al 31 marzo quanti preventivi sono ancora aperti?');
    expect(result?.ask).toContain('stato attuale');
    expect(result?.plan).toBeUndefined();
  });
  it('non sostituisce le rotture con la spesa corrente',()=>{
    expect(query('Quanto costano le confezioni rotte a luglio?')?.ask).toMatch(/perdita/u);
  });
  it('non sostituisce una selezione sconosciuta con la sede intera',()=>{
    expect(query('Preventivi di marzo per il prodotto inesistente?')?.ask).toMatch(/prodotto/u);
  });
  it('conserva il filtro ricetta e non include le altre offerte',async()=>{
    const result=query('A marzo 2026 quanti preventivi per le frolle salate?');
    const payload=callsFor(result!.plan!)[0].payload;
    expect(payload.recipeIds).toEqual([id]);
    const q={createdAt:'2026-03-05T10:00Z',status:'accepted',totalAmount:18};
    services.quotes.mockResolvedValue([{...q,items:[{recipeId:id}]},{...q,totalAmount:200,items:[{recipeId:other}]}]);
    const lines=await telegramQuotes.answer(telegramQuotes.schema.parse(payload),ctx,'owner');
    expect(lines).toContainEqual(expect.stringContaining('Accettati · 1 · 18,00'));
  });
  it('riconosce la marca senza scambiare le due varianti',async()=>{
    const request=query('Quanto costa al kg Arco Blu a fine marzo?')?.read;
    expect(request?.payload.id).toBe(id);
    const rate={ingredientProductId:id,unit:'kg',unitPrice:7,recordedAt:'2026-03-31T21:59Z'};
    services.prices.mockResolvedValue([rate,{...rate,recordedAt:'2026-03-31T22:00Z',unitPrice:9}]);
    expect(await historicalPrice.answer({id,periods:[period]},ctx,'owner')).toContainEqual(expect.stringContaining('7,00 €/kg'));
    services.prices.mockResolvedValue([rate,{...rate,unitPrice:9}]);
    expect(await historicalPrice.answer({id,periods:[period]},ctx,'owner')).toContainEqual(expect.stringContaining('manca un prezzo'));
    expect(query('Quanti kg di cacao avevo a fine marzo?')?.ask).toContain('Arco Oro');
  });
  it('una serie incompleta non produce classifiche',async()=>{
    services.daily.mockResolvedValue([]);
    expect(await grouped.answer({period,mode:'quiet'},ctx,'owner')).toContainEqual(expect.stringContaining('incompleta'));
  });
  it('non interpreta un ordine come simulazione',()=>{
    expect(query('Ordina 5 kg di Cacao Arco Blu a marzo')).toBeNull();
  });
  it('non converte una richiesta di cancellazione in un calcolo',()=>{
    expect(query('Cancella la vendita di marzo')).toBeNull();
  });
  it('non tratta un importo simulato come memoria riutilizzabile',()=>{
    const result=query('Se a marzo riducessi del 27% la bolletta elettrica, quanto resterebbe?');
    expect(result?.read?.actionId).toBe('analytics.telegram_scenario');
    expect(JSON.stringify(result?.plan)).not.toContain('27');
  });
  it('riconosce una sola etichetta di pagamento dopo il codice sorgente',()=>{
    expect(paymentMethod('LAB-482 · carta')).toBe('carta');
    expect(paymentMethod('LAB-482 · contanti e carta')).toBeNull();
    expect(paymentMethod('Telefonare · carta')).toBeNull();
  });
  it('non estende il periodo di confronto quando manca la data iniziale',()=>{
    expect(queryPeriod('Quanto ho fatturato fino al 6 maggio?',TODAY).issue).toBeTruthy();
  });
});

describe('Controlli sui riepiloghi integrati',()=>{
  const createdAt='2026-03-10T09:00:00Z';
  async function payments(total:number,at=createdAt,saleId:string|null='sale'){
    services.quotes.mockResolvedValueOnce([{orderId:id,totalAmount:total,status:'accepted',createdAt}]);
    services.accounts.mockResolvedValueOnce([{
      order:{id,depositPaid:20,totalAmount:total,createdAt},saleId,reversedSaleIds:[],
      payments:[{kind:'deposit',amount:20,createdAt:at},{kind:'balance',amount:80,createdAt:'2026-04-04T10:00:00Z'}],
    }]);
    return (await grouped.answer(grouped.schema.parse({period,mode:'payments'}),ctx,'owner')).join(' ');
  }
  it('segnala la sovrapposizione fra testata e registro e non somma due volte',async()=>{
    expect(await payments(100)).toMatch(/sovrapposizione.*Acconti 20,00 €.*totale 100,00 €.*1 offerte · acconti 20,00 €/u);
  });
  it('somma due anticipi legittimi di pari valore senza inventare riconciliazioni',async()=>{
    expect(await payments(120)).toMatch(/Acconti 40,00 €.*totale 120,00 €/u);
    expect(await payments(100,'2026-03-10T09:01:00Z')).toContain('riconciliare');
    expect(await payments(100,createdAt,null)).toContain('riconciliare');
  });
  it('non risponde con ordini aperti o documenti generici a una richiesta di aggregazione',()=>{
    expect(query('A quale fornitore si riferiscono gli ordini ricevuti più costosi?')?.ask).toContain('consegna');
    expect(query('Quante fatture riuniscono più DDT?')?.ask).toContain('DDT distinti');
  });
  it('riprende solo la base registrata dello stesso prodotto e richiede il prezzo simulato',()=>{
    const earlier={plan:{topic:'products',periods:[period],metrics:[],recipeIds:[id]}} as QueryMemory;
    const text='Con quel nuovo prezzo, quanti pezzi avrei dovuto vendere per raggiungere il lordo di marzo?';
    const result=query(text,earlier);
    expect(result?.read?.payload).toEqual({...period,view:'products',recipeIds:[id]});
    expect(result?.limit).toContain('ripeti');
    expect(Object.keys(result!.plan!).filter(k=>/prezzo|price|body|testo|amount/iu.test(k))).toEqual([]);
    expect(query(text)?.read).toBeUndefined();
  });
});
