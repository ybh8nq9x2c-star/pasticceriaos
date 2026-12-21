import { beforeEach,describe,expect,it,vi } from 'vitest';
import { getLotValues } from '../lot-value';
import { lotSources } from '../lot-value-repository';
import { requireSession } from '@/modules/identity/service';

const from=vi.hoisted(()=>vi.fn());
vi.mock('@/lib/supabase/server',()=>({createClient:async()=>({from})}));
vi.mock('../lot-value-repository',()=>({lotSources:vi.fn()}));
vi.mock('@/modules/identity/service',()=>({requireSession:vi.fn()}));
const id='22222222-2222-4222-8222-222222222222';
const lot={id:'a',ingredient_product_id:id,unit:'kg',quantity_received:3,quantity_remaining:1,is_active:true,
  receipt_line_id:'receipt',purchase_order_id:'po',received_at:'2020-06-01T04:30:00Z',expiry_date:'2020-07-14',preparation_runs:null};
const sources={lots:[lot],uses:[
  {batchId:'a',unit:'kg',when:'2020-06-30T21:59:59Z',quantity:1.75},
  {batchId:'a',unit:'kg',when:'2020-06-30T22:00:00Z',quantity:0.25}],
prices:new Map([['receipt',{productId:id,unit:'kg',value:1.50}]])};
describe('costo dei residui tracciati',()=>{
  beforeEach(()=>{
    vi.clearAllMocks();
    vi.mocked(requireSession).mockResolvedValue({role:'owner',organizationId:'sede'});
    vi.mocked(lotSources).mockResolvedValue(sources);
  });
  it('rispetta la mezzanotte italiana e verifica i prelievi per lotto',async()=>{
    expect(await getLotValues([id],'2020-06-30')).toEqual([{productId:id,unit:'kg',quantity:1.25,expiry:lot.expiry_date,value:1.875}]);
    expect(lotSources).toHaveBeenCalledWith('sede',[id],'2020-06-30T22:00:00.000Z');
  });
  it('ricostruisce solo i residui dimostrabili dei lotti oggi esauriti',async()=>{
    const closed={...lot,quantity_remaining:0,quantity_received:2,is_active:false};
    vi.mocked(lotSources).mockResolvedValue({...sources,lots:[closed]});
    expect(await getLotValues([id],'2020-06-30')).toEqual([expect.objectContaining({quantity:0.25,value:0.375})]);
    expect(await getLotValues([id],'2020-07-01')).toEqual([]);
    vi.mocked(lotSources).mockResolvedValueOnce({...sources,lots:[{...closed,quantity_received:3}]})
      .mockResolvedValueOnce({...sources,lots:[{...lot,is_active:false}]});
    for (let i=0;i<2;i++) await expect(getLotValues([id],'2020-06-30')).rejects.toThrow('residui');
  });
  it('rifiuta una ricostruzione dopo rettifiche o con residui incoerenti',async()=>{
    vi.mocked(lotSources).mockResolvedValueOnce(null).mockResolvedValueOnce({...sources,uses:sources.uses.slice(1)});
    for (let i=0;i<2;i++) await expect(getLotValues([id],'2020-06-30')).rejects.toThrow('residui');
  });
  it('usa il costo del lotto di semilavorato e distingue zero da prezzo assente',async()=>{
    vi.mocked(lotSources).mockResolvedValueOnce({...sources,uses:[],prices:new Map(),lots:[
      {...lot,preparation_runs:{unit_cost:3}},{...lot,preparation_runs:{unit_cost:0}},lot]});
    expect((await getLotValues([id])).map(r=>r.value)).toEqual([3,0,null]);
  });
  it('rifiuta una lettura non autorizzata prima di cercare i documenti',async()=>{
    vi.mocked(requireSession).mockResolvedValueOnce({role:'viewer',organizationId:'sede'});
    await expect(getLotValues([id])).rejects.toThrow('titolare');
    expect(lotSources).not.toHaveBeenCalled();
  });
});

describe('prezzo documentato al carico',()=>{
  const event={source_id:'line',recorded_at:lot.received_at,unit:'kg',ingredient_product_id:id,unit_price:2};
  let tables:Record<string,unknown[]>;
  beforeEach(async()=>{
    vi.clearAllMocks();
    vi.mocked(requireSession).mockResolvedValue({role:'owner',organizationId:'sede'});
    vi.mocked(lotSources).mockImplementation((await vi.importActual<typeof import('../lot-value-repository')>('../lot-value-repository')).lotSources);
    tables={
      ingredient_batches:[{...lot,quantity_remaining:0,is_active:false}],
      inventory_lot_counts:[],inventory_movement_lots:[],document_line_items:[],
      production_batch_ingredients:[{ingredient_batch_id:'a',quantity_used:3,unit:'kg',used_at:'2020-07-01T04:30:00Z'}],
      purchase_receipt_lines:[{id:'receipt',product_id:id,unit:'kg',qty_posted:3,order_line_item_id:'line',
        purchase_receipts:{purchase_order_id:'po',completed_at:lot.received_at},
        order_line_items:{ingredient_product_id:id,purchase_order_id:'po',unit:'kg',unit_price_snapshot:2}}],
      ingredient_price_events:[event],
    };
    from.mockImplementation((table:string)=>{
      const read=()=>({data:tables[table],error:null});
      const query={select:()=>query,eq:()=>query,in:()=>query,order:()=>query,lt:()=>query,gte:()=>query,range:read,limit:read};
      return query;
    });
  });
  it('usa la riga del carico per il residuo storico e non legge prezzi per lotti già esauriti',async()=>{
    expect(await getLotValues([id],'2020-06-30')).toEqual([expect.objectContaining({quantity:3,value:6})]);
    from.mockClear();
    expect(await getLotValues([id],'2020-07-01')).toEqual([]);
    expect(from).not.toHaveBeenCalledWith('document_line_items');
    expect(from).not.toHaveBeenCalledWith('ingredient_price_events');
  });
  it('mostra le quantità senza valorizzare prezzi tardivi, ambigui o estranei al carico',async()=>{
    for (const events of [[],[event,event],[{...event,recorded_at:'2020-06-02T04:30:00Z'}],
      [{...event,source_id:'po'}],[{...event,ingredient_product_id:'altro'}],[{...event,unit_price:4}]]) {
      tables.ingredient_price_events=events;
      expect(await getLotValues([id],'2020-06-30')).toEqual([expect.objectContaining({quantity:3,value:null})]);
    }
  });
  it('non aggira una rettifica della fattura con il prezzo del carico',async()=>{
    tables.document_line_items=[{receipt_line_id:'receipt',document_id:'inv',ingredient_product_id:id,unit:'kg',
      quantity:3,unit_price:2,line_total:6,commercial_documents:{updated_at:lot.received_at}}];
    tables.commercial_documents=[{twin_document_id:'inv'}];
    expect(await getLotValues([id],'2020-06-30')).toEqual([expect.objectContaining({quantity:3,value:null})]);
    expect(from).not.toHaveBeenCalledWith('ingredient_price_events');
  });
});
