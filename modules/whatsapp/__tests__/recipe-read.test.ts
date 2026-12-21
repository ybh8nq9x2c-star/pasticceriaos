import { describe,expect,it,vi,beforeEach } from 'vitest';
import { planRecipe } from '../query-recipe';
import { recipeReads } from '../handlers/telegram-recipe';
import { queryPeriod } from '../query-period';
import { fold } from '../language';
import { getRecipe,getPriceTimeline } from '@/modules/catalog/service';
import { listPreparations } from '@/modules/production/preparation-service';
import { productionHistory } from '@/modules/reporting/production-history';
import { listMovements } from '@/modules/inventory/service';
import { getLotValues } from '@/modules/inventory/lot-value';
import { standardCost,minimumGross } from '@/modules/reporting/recipe-standard';
import { scaleRecipe } from '@/modules/production/recipe-scale';

vi.mock('@/modules/catalog/service',()=>({getRecipe:vi.fn(),getPriceTimeline:vi.fn()}));
vi.mock('@/modules/identity/service',()=>({getFiscalPolicy:async()=>({regime:'ordinario'})}));
vi.mock('@/modules/production/preparation-service',()=>({listPreparations:vi.fn()}));
vi.mock('@/modules/inventory/service',()=>({listMovements:vi.fn()}));
vi.mock('@/modules/inventory/lot-value',()=>({getLotValues:vi.fn()}));
vi.mock('@/modules/reporting/production-history',()=>({productionHistory:vi.fn()}));

const key=(n:number)=>'22222222-2222-4222-8222-'+String(n).padStart(12,'0');
const [cake,cream,mousse,a,b,milk,box]=[1,2,3,4,5,6,7].map(key);
const catalog={
  recipes:[
    {id:cake,name:'Tortina al limone',piecesPerBatch:8,basePortions:8},
    {id:cream,name:'Crema al miele',preparation:{productId:a,unit:'kg'}},
    {id:mousse,name:'Mousse bianca',preparation:{productId:b,unit:'kg'}},
  ],
  ingredients:[
    {id:a,name:'Crema al miele',unit:'kg',unitPrice:10},
    {id:b,name:'Mousse bianca',unit:'kg',unitPrice:15},
    {id:milk,name:'Latte',unit:'l',unitPrice:2},
    {id:box,name:'Scatola',unit:'pz',unitPrice:0.1},
  ],suppliers:[],
};
const today='2026-12-10';
const ctx={organizationId:key(20),catalog,today};
const input=(body:string,recipeIds:string[]=[cake],previous?:unknown)=>{
  const calendar=queryPeriod(body,today);
  return {body,t:fold(body).replace(/[^\p{L}\d]+/gu,' ').trim(),calendar,periods:calendar.periods,
    recipeIds,catalog,ingredientProductIds:[],previous};
};
const read=async(x:ReturnType<typeof input>)=>{
  const plan=planRecipe(x);
  const action=recipeReads.find(a=>a.id===plan?.actionId)!;
  const rows=await action.answer(action.schema.parse(plan.payload),ctx);
  return rows.join('\n');
};
const line=(ingredientProductId:string,quantity:number,unit:string)=>({ingredientProductId,quantity,unit});
beforeEach(()=>{
  vi.clearAllMocks();
  vi.mocked(getRecipe).mockImplementation(async id=>{
    const ref=catalog.recipes.find(r=>r.id===id)!;
    return {...ref,organizationId:ctx.organizationId,isActive:true,sellPricePerPortion:2.2,vatRate:10,
      ingredients:id===cake ? [line(b,800,'g'),line(a,0.2,'kg'),line(box,8,'pz')] :
        id===mousse ? [line(a,0.5,'kg'),line(milk,300,'ml')] : [line(milk,1,'l')]};
  });
  vi.mocked(listPreparations).mockResolvedValue([{recipe_id:cream,product_id:a,unit:'kg',yield_per_batch:2,is_active:true},
    {recipe_id:mousse,product_id:b,unit:'kg',yield_per_batch:1,is_active:true}]);
  vi.mocked(getPriceTimeline).mockResolvedValue([{ingredientProductId:milk,unit:'l',unitPrice:1,recordedAt:'2026-05-01T10:00:00Z'},
    {ingredientProductId:box,unit:'pz',unitPrice:0.1,recordedAt:'2026-05-01T10:00:00Z'}]);
});
describe('distinta in sola lettura',()=>{
  it('somma i rami della base condivisa e converte le misure',async()=>{
    const s=await read(input('Quanta mousse e quante scatole servono per 12 tortine al limone? Ammetti mezze dosi.'));
    expect(s).toContain('1,5 dosi da 8');
    expect(s).toContain('Mousse bianca · 1,2 dosi');
    expect(s).toContain('Crema al miele · 0,45 dosi');
    expect(s).toContain('Latte · 0,81 l');
    expect(s).toContain('Scatola · 12 pz');
  });
  it('arrotonda solo le basi, dopo la somma',async()=>{
    const s=await read(input('E se uso solo dosi intere di crema e mousse, quanto mi rimane dopo quei 12 pezzi?',[cream,mousse],
      {recipeIds:[cake],topic:'production',metrics:[]}));
    expect(s).toContain('1,5 dosi da 8');
    expect(s).toContain('eccedenza 0,8 kg');
    expect(s).toContain('fabbisogno 1,3 kg · eccedenza 0,7 kg');
  });
  it('recupera la ricetta per gli stessi pezzi e lascia visibili i due passaggi',async()=>{
    const s=await read(input('Per gli stessi 16 pezzi quanto latte serve in totale?',[],{recipeIds:[cake],topic:'production',metrics:[]}));
    expect(s).toContain('Latte · 1,08 l');
    expect(s).toContain('0,3 = 0,48');
  });
  it('considera la base annidata anche come limite teorico',async()=>{
    const s=await read(input('Se ho 600 g di crema al miele pronta e tutto il resto disponibile, quante tortine al limone riesco a coprire?',[cake,cream,mousse]));
    expect(s).toContain('8 pezzi interi');
  });
  it('non confonde porzioni e pezzi, rifiuta i dati di un’altra sede',async()=>{
    vi.mocked(getRecipe).mockResolvedValueOnce({id:cake,organizationId:key(30),isActive:true});
    await expect(read(input('Quanta crema serve per 12 tortine al limone?'))).rejects.toThrow('sede');
    const action=recipeReads[0];
    await expect(action.answer({recipeId:cake},{...ctx,catalog:{...catalog,recipes:[{...catalog.recipes[0],piecesPerBatch:null}]}})).rejects.toThrow('resa');
  });
  it('non crea operazioni e rifiuta i campi arbitrari',()=>{
    expect(planRecipe(input('Registra 12 tortine al limone. Quanta crema serve?'))).toBeUndefined();
    for(const action of recipeReads) {
      expect(action.kind).toBe('read');
      expect(action.schema.safeParse({sql:'foo'}).success).toBe(false);
    }
  });
  it('blocca dipendenze circolari e unità incompatibili',()=>{
    const root={name:'Base',id:a,yield:1,ingredients:[{quantity:1,unit:'g',product:{id:b,name:'B',unit:'kg'}}]};
    const req={quantity:1,unit:'pieces',whole:'none'};
    expect(()=>scaleRecipe(root,new Map([[b,root]]),req)).toThrow('circolare');
    expect(()=>scaleRecipe({...root,ingredients:[{...root.ingredients[0],unit:'l'}]},new Map(),req)).toThrow('incompatibile');
  });
  it('applica alla distinta di oggi solo i prezzi documentati entro il giorno italiano',async()=>{
    const result=await read(input('Quanto costava a giugno la tortina al limone con la ricetta di oggi?'));
    expect(result).toContain('30/06/2026 · 0,1675 €/pz');
    expect(result).not.toContain('10/12/2026');
    const raw=[{id:milk,unit:'l',required:1}];
    const price={ingredientProductId:milk,unit:'l',unitPrice:2,recordedAt:'2026-06-30T22:30:00Z'};
    expect(standardCost(raw,new Map([[milk,10]]),[price],'2026-06-30')).toBeNull();
    expect(standardCost(raw,new Map([[milk,0]]),[])).toBe(0);
    expect(standardCost(raw,new Map(),[{...price,unit:'kg'}],'2026-07-01')).toBeNull();
  });
  it('distingue il margine dal ricarico',async()=>{
    const result=await read(input('A quanto vendere la tortina al limone per un margine diretto del 40% sul netto?'));
    expect(result).toContain('margine diretto 1,765');
    expect(result).toContain('0,44 €');
    expect(minimumGross(2.1,10)).toBe(2.31);
  });
  it('calcola il rapporto tra somme e la soglia inclusa',async()=>{
    vi.mocked(productionHistory).mockResolvedValue([{day:'2026-05-01',produced:20,wasted:5},{day:'2026-05-02',produced:80,wasted:8}]);
    expect(await read(input('A maggio 2026 quante giornate con almeno il 25% di scarto sulle tortine al limone?'))).toContain('25% di scarto · 1 · pezzi scartati in queste giornate 5');
    expect(await read(input('A maggio 2026 quale percentuale di scarto per mese sulle tortine al limone?'))).toContain('13%');
  });
  it('misura produzioni e consumi a segno',async()=>{
    vi.mocked(listMovements).mockResolvedValue([{ingredientProductId:a,unit:'kg',quantityDelta:7,movementType:'preparation_output'},
      {ingredientProductId:a,unit:'kg',quantityDelta:-5,movementType:'production_usage'}]);
    expect(await read(input('A ottobre 2026 quanta crema al miele ho prodotto e impiegato?',[cream]))).toContain('periodo · 2 kg');
  });
  it('non stampa una somma parziale se un lotto non ha prezzo',async()=>{
    vi.mocked(getLotValues).mockResolvedValue([1,null].map(value=>({productId:milk,unit:'l',quantity:1,expiry:'2026-11-30',value})));
    expect(await read(input('Quanto valgono tutti i lotti residui della settimana?',[]))).toContain('valore non determinabile');
  });
});

describe('chiarimenti e soglie della distinta',()=>{
  it('accetta le frazioni esplicite e rifiuta i numeri ambigui',()=>{
    expect(planRecipe(input('Quanto latte serve per 1,5 dosi di tortine al limone?'))).toMatchObject({payload:{quantity:1.5,unit:'batches'}});
    expect(planRecipe(input('Quanto latte serve per mezza dose di tortine al limone?'))).toMatchObject({payload:{quantity:0.5,unit:'batches'}});
    for (const n of ['-2','1/2','1.200,50','0','12 e 16'])
      expect(planRecipe(input('Quanto latte serve per '+n+' tortine al limone?'))).toHaveProperty('ask');
  });
  it('non recupera una ricetta da un argomento diverso',()=>{
    expect(planRecipe(input('Per gli stessi 24 pezzi quanto latte serve?',[],{recipeIds:[cake],topic:'products',metrics:[]}))).toHaveProperty('ask');
  });
  it('chiede il gusto quando il nome abbreviato è comune a più ricette',()=>{
    const x=input('A quanto vendere la tortina per un margine diretto del 40% sul netto?',[]);
    expect(planRecipe(x)).toMatchObject({payload:{recipeIds:[cake],target:40}});
    expect(planRecipe({...x,catalog:{...catalog,recipes:[...catalog.recipes,{id:key(12),name:'Tortina al miele'}]}})).toHaveProperty('ask');
  });
  it('non attribuisce a singole ricette uno scarico aggregato',()=>{
    const x=input('A ottobre 2026 quanti kg di crema sono finiti rispettivamente nelle tortine e nei biscotti?');
    expect(planRecipe(x)).toMatchObject({ask:expect.stringContaining('scarico complessivo')});
  });
  it('ricorda la base temporale e il prodotto di un confronto sui costi',()=>{
    const old=planRecipe(input('Quanto costava la tortina al limone a giugno 2026?'));
    expect(planRecipe(input('E quanto è aumentato fino a novembre in percentuale?',[],old)))
      .toMatchObject({payload:{recipeIds:[cake],dates:['2026-06-30','2026-11-30']}});
  });
});
