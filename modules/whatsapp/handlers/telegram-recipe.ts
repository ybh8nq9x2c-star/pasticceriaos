import { z } from 'zod';
import { BusinessRuleError } from '@/lib/errors';
import { formatQuantityFull as qty, unitConversionFactor } from '@/lib/units';
import { formatCurrency } from '@/lib/utils';
import { getRecipe, getPriceTimeline } from '@/modules/catalog/service';
import { getFiscalPolicy } from '@/modules/identity/service';
import { listMovements } from '@/modules/inventory/service';
import { getLotValues } from '@/modules/inventory/lot-value';
import { listPreparations } from '@/modules/production/preparation-service';
import { scaleRecipe, type Formula } from '@/modules/production/recipe-scale';
import { productionHistory } from '@/modules/reporting/production-history';
import { directMargin, minimumGross, standardCost } from '@/modules/reporting/recipe-standard';
import { READERS, type ReadAction, type ActionContext } from '../contract';
import { periodSchema } from '../query-model';

const id=z.string().uuid();
const money=(n:number)=>formatCurrency(n)+' €';
const percent=(n:number)=>n.toLocaleString('it-IT',{maximumFractionDigits:2})+'%';
const date=(d:string)=>d.split('-').reverse().join('/');
const clean=(s:string)=>s.replace(/\s+/gu,' ').trim();
const unavailable='Verifica la ricetta e gli ingredienti attivi in questa sede.';
const scaleSchema=z.object({
  recipeId:id, quantity:z.number().positive().max(1_000_000),unit:z.enum(['pieces','batches']),
  whole:z.enum(['none','bases','all']),
  stock:z.object({id,amount:z.number().positive().max(1_000_000),unit:z.enum(['kg','g','l','ml','pz'])}).strict().optional(),
}).strict().refine(q=>(q.unit==='batches'||Number.isInteger(q.quantity)) &&
  (!q.stock || q.quantity===1 && q.unit==='pieces' && q.whole==='none'));

async function formulas(ctx:ActionContext, recipeIds:string[]) {
  const available=new Map(ctx.catalog.recipes.map(r=>[r.id,r]));
  const products=new Map(ctx.catalog.ingredients.map(i=>[i.id,i]));
  for (const recipeId of recipeIds) {
    const ref=available.get(recipeId);
    if (!ref || ref.preparation) throw new BusinessRuleError(unavailable);
    if (!ref.piecesPerBatch) throw new BusinessRuleError('Manca la resa in pezzi per dose. Le porzioni da sole non bastano.');
  }
  const prep=new Map((await listPreparations()).map(b=>[b.product_id,b]));
  const bases=new Map<string,Formula>();
  const loaded=new Map<string,Awaited<ReturnType<typeof getRecipe>>>();
  async function load(recipeId:string, productId?:string):Promise<Formula> {
    const base=productId ? prep.get(productId) : undefined;
    const ref=available.get(recipeId);
    if (!ref || ref.preparation?.productId!==productId || base && !base.is_active)
      throw new BusinessRuleError(unavailable);
    if (loaded.size>=40) throw new BusinessRuleError('La distinta richiede troppe schede. Scegli una preparazione per volta.');
    const recipe=await getRecipe(recipeId);
    if (!recipe.isActive || recipe.id!==recipeId || recipe.organizationId!==ctx.organizationId)
      throw new BusinessRuleError(unavailable);
    loaded.set(recipeId,recipe);
    const formula:Formula={
      id:recipeId,name:clean(recipe.name),yield:base ? base.yield_per_batch : ref.piecesPerBatch!,
      product:base ? {id:base.product_id,unit:base.unit} : undefined,
      ingredients:recipe.ingredients.map(line=>{
        const product=products.get(line.ingredientProductId);
        if (!product || !prep.has(product.id) && ctx.catalog.recipes.some(r=>r.preparation?.productId===product.id))
          throw new BusinessRuleError(unavailable);
        return {unit:line.unit,quantity:line.quantity,product};
      }),
    };
    if (productId) bases.set(productId,formula);
    for (const line of formula.ingredients) {
      const component=prep.get(line.product!.id);
      if (component && !bases.has(component.product_id)) await load(component.recipe_id,component.product_id);
    }
    return formula;
  }
  const roots: Formula[]=[];
  for (const recipeId of recipeIds) roots.push(await load(recipeId));
  return {roots,bases,loaded};
}

const recipeScale:ReadAction<z.infer<typeof scaleSchema>>={
  id:'analytics.telegram_recipe_scale',kind:'read',domain:'ricette',roles:READERS,schema:scaleSchema,
  effects:'Calcola le dosi teoriche e le eccedenze senza movimenti o piani.',
  service:'catalog.getRecipe + production.listPreparations',
  async answer(q,ctx) {
    const {roots,bases,loaded}=await formulas(ctx,[q.recipeId]);
    const result=scaleRecipe(roots[0],bases,q);
    const steps=result.steps;
    const lines=['Distinta teorica · '+steps[0].name+' · '+qty(steps[0].required)+(steps[0].required===1?' pezzo':' pezzi'),
      'Una dose rende '+qty(steps[0].yield)+(steps[0].yield===1?' pezzo':' pezzi')+'. Porzioni indicate in scheda · '+qty(loaded.get(q.recipeId)!.basePortions)+'.'];
    if (q.stock) {
      const need=result.needs.get(q.stock.id);
      if (!need) throw new BusinessRuleError('L’ingrediente indicato non compare nella distinta.');
      const factor=unitConversionFactor(q.stock.unit,need.unit);
      if (!factor) throw new BusinessRuleError('La quantità disponibile va indicata in '+need.unit+'.');
      const available=q.stock.amount*factor;
      const ratio=available/need.required;
      if (!Number.isSafeInteger(Math.floor(ratio))) throw new BusinessRuleError('Controlla la quantità disponibile e la resa.');
      lines.push(clean(need.name)+' · '+qty(need.required)+' '+need.unit+' per pezzo. Con '+qty(available)+' '+need.unit+
        ' puoi preparare '+Math.floor(ratio+8*Number.EPSILON*ratio)+' pezzi interi, se hai tutto il resto e puoi frazionare le dosi.');
    } else {
      lines.push(q.whole==='all' ? 'Dosi intere per tutte le ricette.' : q.whole==='bases' ?
        'Dosi intere solo per i semilavorati.' : 'Dosi frazionabili.');
    }
    for (const s of steps) {
      lines.push(s.name+' · '+qty(s.batches)+(s.batches===1?' dose':' dosi')+' da '+qty(s.yield)+' '+s.unit+
        ' · fabbisogno '+qty(s.required)+' '+s.unit+(q.whole!=='none'?' · eccedenza '+qty(s.extra)+' '+s.unit:''));
      const productId=ctx.catalog.recipes.find(r=>r.id===s.id)?.preparation?.productId;
      const need=productId ? result.needs.get(productId) : undefined;
      if (need) for (const src of need.sources)
        lines.push('Per '+src.parent+' · '+qty(src.batches)+' × '+qty(src.perBatch)+' = '+qty(src.batches*src.perBatch)+' '+need.unit);
    }
    for (const row of result.needs.values()) {
      if (bases.has(row.id)) continue;
      const detail=row.sources.map(s=>s.parent+' '+qty(s.batches)+' × '+qty(s.perBatch)+' = '+qty(s.batches*s.perBatch)).join(', ');
      lines.push(clean(row.name)+' · '+qty(row.required)+' '+row.unit+(row.sources.length>1 ? ' ('+detail+')' : ''));
    }
    lines.push(q.stock ? 'La quantità ipotizzata non modifica il magazzino.' : 'Calcolo da zero, senza usare le giacenze o registrare la produzione.');
    if (lines.join('\n').length>3600) return [...lines.slice(0,4),'La distinta è troppo lunga per una risposta completa in chat.'];
    return lines;
  },
};

const standardSchema=z.object({
  recipeIds:z.array(id).min(1).max(4).refine(a=>a.length===new Set(a).size),
  dates:z.array(z.string().date()).max(2), margin:z.boolean(), target:z.number().nonnegative().lt(100).optional(),
  keep:z.literal(true).optional(),vat:z.number().min(0).max(100).optional(),swap:z.number().int().positive().max(1_000_000).optional(),
}).strict().refine(q=>(!q.keep || q.margin && q.recipeIds.length===1 && q.dates.length===2) &&
  (q.target==null || q.margin && q.recipeIds.length===1) && (!q.swap || q.margin && q.recipeIds.length===2));
const standard:ReadAction<z.infer<typeof standardSchema>>={
  id:'analytics.telegram_recipe_standard',kind:'read',domain:'ricette',roles:['owner'],schema:standardSchema,
  effects:'Stima il costo unitario della distinta corrente e il margine diretto.',
  service:'catalog.getRecipe + catalog.getPriceTimeline',
  async answer(q,ctx) {
    if (q.dates.some(d=>d>ctx.today)) throw new BusinessRuleError('Non ho prezzi registrati per una data futura.');
    const {roots,bases,loaded}=await formulas(ctx,q.recipeIds);
    const raw=roots.map(r=>scaleRecipe(r,bases,{quantity:1,unit:'pieces',whole:'none'}).raw);
    const ids=[...new Set(raw.flat().map(n=>n.id))];
    if (ids.length>100) throw new BusinessRuleError('Confronta meno ricette alla volta.');
    const prices=new Map(ctx.catalog.ingredients.map(p=>[p.id,p.unitPrice]));
    const history=q.dates.length ? await getPriceTimeline(ids) : [];
    const policy=q.margin ? await getFiscalPolicy() : undefined;
    const lines=['Costo standard per pezzo · ricetta e rese di oggi, incluse le confezioni presenti nella distinta. Lavoro ed energia esclusi.',
      q.dates.length ? 'Prezzi registrati entro le date indicate, ora di Roma.' : 'Prezzi correnti del catalogo.',
      'Per il costo effettivo servono consumi, costi e resa del lotto. Il calcolo standard usa quantità teoriche.'];
    if (q.margin) lines.push('Uso il prezzo di vendita attuale e '+(q.vat!=null ? 'l’IVA ipotizzata nella domanda' : 'l’aliquota della scheda')+
      (q.dates.length ? '. Manca lo storico dei prezzi di vendita. Il margine è una stima a prezzo invariato.' : '.'));
    const dates:(string|undefined)[]=q.dates.length ? [...q.dates].sort() : [undefined];
    const ranking:{name:string;change?:number;margin?:number;percent?:number}[]=[];
    for (const [i,r] of roots.entries()) {
      const recipe=loaded.get(r.id)!;
      const vat=q.vat ?? recipe.vatRate;
      const gross=recipe.sellPricePerPortion;
      const costs=dates.map(day=>standardCost(raw[i],prices,history,day));
      const row:typeof ranking[number]={name:r.name};
      ranking.push(row);
      lines.push(r.name);
      const comparable=vat!=null && policy?.regime==='ordinario' && gross!=null && gross>0 && recipe.basePortions===r.yield;
      for (const [j,cost] of costs.entries()) {
        const label=dates[j] ? date(dates[j]!)+' · ' : '';
        if (cost==null) { lines.push(label+'Costo non calcolabile. Manca almeno un prezzo nella stessa unità.'); continue; }
        lines.push(label+qty(cost)+' €/pz ('+money(cost)+').');
        if (!q.margin) continue;
        if (!comparable) {
          lines.push('Per il margine sul netto servono regime ordinario, aliquota, prezzo di vendita e una porzione per pezzo.');
          continue;
        }
        const {margin,net,percent:share}=directMargin(cost,gross,vat);
        lines.push('Prezzo '+money(gross)+' con IVA '+qty(vat)+'% · netto '+qty(net)+' € · margine diretto '+qty(margin)+
          ' € ('+percent(share!)+') · incidenza del costo '+percent(100*cost/net)+'.');
        row.margin=margin;
        row.percent=share!;
        if (q.target!=null) {
          const price=minimumGross(cost/(1-q.target/100),vat);
          lines.push('Per un margine del '+percent(q.target)+' sul netto il prezzo minimo è '+money(price)+' · differenza '+money(price-gross)+'.');
        }
        if (q.keep && j===1 && costs[0]!=null) {
          const price=minimumGross(cost+net-costs[0],vat);
          if (price>0) lines.push('A prezzo iniziale invariato, per mantenere il margine del primo periodo servono '+money(price)+' al banco · differenza '+money(price-gross)+'.');
        }
      }
      if (costs.length===2 && costs[0]!=null && costs[1]!=null) {
        const delta=costs[1]-costs[0];
        row.change=costs[0]>0 ? 100*delta/costs[0] : undefined;
        lines.push('Variazione · '+qty(delta)+' €/pz · '+(row.change==null?'percentuale non calcolabile su zero':percent(row.change)));
      }
    }
    if (q.swap && ranking[0].margin!=null && ranking[1].margin!=null)
      lines.push('Spostando '+q.swap+' vendite da '+ranking[0].name+' a '+ranking[1].name+
        ' la variazione di margine è '+money(q.swap*(ranking[1].margin-ranking[0].margin))+'.');
    if (ranking.length>1 && !q.swap) for (const metric of ['change','margin','percent'] as const) {
      if (!ranking.every(r=>r[metric]!=null)) continue;
      const max=Math.max(...ranking.map(r=>r[metric]!));
      const label={change:'Variazione percentuale maggiore',margin:'Margine in euro maggiore',percent:'Margine percentuale maggiore'}[metric];
      lines.push(label+' · '+ranking.filter(r=>r[metric]===max).map(r=>r.name).join(', '));
    }
    return lines;
  },
};

const outputSchema=z.discriminatedUnion('mode',[
  z.object({mode:z.literal('monthly'),period:periodSchema,recipeId:id}).strict(),
  z.object({mode:z.literal('threshold'),period:periodSchema,recipeId:id,minimum:z.number().min(0).max(100)}).strict(),
  z.object({mode:z.literal('flow'),period:periodSchema,recipeId:id}).strict(),
  z.object({mode:z.literal('top'),period:periodSchema,count:z.number().int().min(1).max(10)}).strict(),
]);
const output:ReadAction<z.infer<typeof outputSchema>>={
  id:'analytics.telegram_recipe_output',kind:'read',domain:'produzione',roles:READERS,schema:outputSchema,
  effects:'Confronta le quantità prodotte con vendite, consumi e scarti registrati.',
  service:'reporting.productionHistory + inventory.listMovements',
  async answer(q,ctx) {
    const {from,to}=q.period;
    if (to>ctx.today) throw new BusinessRuleError('La data finale è futura.');
    const ref='recipeId' in q ? ctx.catalog.recipes.find(r=>r.id===q.recipeId) : undefined;
    const title=date(from)+' – '+date(to);
    if (q.mode==='top' || q.mode==='flow') {
      if (q.mode==='flow' && !ref?.preparation) throw new BusinessRuleError(unavailable);
      const rows=await listMovements({from,to,...(q.mode==='top' ? {movementType:'preparation_output'} :
        {ingredientProductId:ref!.preparation!.productId})},5001);
      if (rows.length>5000) throw new BusinessRuleError('Troppi movimenti per un calcolo completo. Restringi il periodo.');
      if (q.mode==='top') {
        const totals=new Map<string,{name:string;value:number}>();
        for (const r of rows) {
          if (r.movementType!=='preparation_output'||r.unit!=='kg') continue;
          const row=totals.get(r.ingredientProductId) ?? {name:r.ingredientName,value:0};
          row.value+=r.quantityDelta;
          totals.set(r.ingredientProductId,row);
        }
        if (!totals.size) return [title+' · nessuna produzione di semilavorati registrata in kg.'];
        return ['Produzione dei semilavorati in kg · '+title,
          ...[...totals.values()].sort((a,b)=>b.value-a.value).slice(0,q.count).map(r=>clean(r.name)+' · '+qty(r.value)+' kg')];
      }
      const unit=ref!.preparation!.unit;
      if (!rows.length) return [title+' · nessun movimento registrato.'];
      if (!unit || rows.some(r=>r.unit!==unit || r.ingredientProductId!==ref!.preparation!.productId))
        throw new BusinessRuleError('I movimenti non sono tutti nella stessa unità.');
      const sum=(type?:string)=>qty(rows.filter(r=>!type||r.movementType===type).reduce((s,r)=>s+r.quantityDelta,0))+' '+unit;
      return [clean(ref!.name)+' · '+title,'Produzione '+sum('preparation_output')+' · impiego '+sum('production_usage')+
        ' · scarti '+sum('waste'),'Saldo di tutti i movimenti nel periodo · '+sum()];
    }
    if (!ref || ref.preparation) throw new BusinessRuleError(unavailable);
    const rows=await productionHistory(from,to,[ref.id]);
    if (!rows.length) return [title+' · nessuna produzione o uscita registrata.'];
    const lines=[clean(ref.name)+' · scarti sulla produzione · '+title];
    if (q.mode==='threshold') {
      const days=rows.filter(r=>r.produced>0 && r.wasted*100>=q.minimum*r.produced);
      lines.push('Giornate con almeno il '+percent(q.minimum)+' di scarto · '+days.length+
        ' · pezzi scartati in queste giornate '+qty(days.reduce((n,r)=>n+r.wasted,0))+'.');
    } else {
      const months=new Map<string,{output:number;waste:number}>();
      for (const r of rows) {
        const month=r.day.slice(0,7);
        const row=months.get(month) ?? {output:0,waste:0};
        row.output+=r.produced;
        row.waste+=r.wasted;
        months.set(month,row);
      }
      const ranking=[...months].flatMap(([month,r])=>r.output>0 ? [{month,value:r.waste*100/r.output}] : []).sort((a,b)=>b.value-a.value);
      if (!ranking.length) return [...lines,'La percentuale non è calcolabile senza produzione.'];
      lines.push('Dal massimo al minimo, nei mesi con produzione registrata',
        ...ranking.map(r=>r.month+' · '+percent(r.value)));
    }
    return [...lines,'Rapporto fra flussi registrati. Gli scarti possono comprendere pezzi prodotti prima.'];
  },
};

const lotSchema=z.object({ids:z.array(id).min(1).max(8).optional(),day:z.string().date().optional(),expires:periodSchema.optional()}).strict();
const lotValue:ReadAction<z.infer<typeof lotSchema>>={
  id:'analytics.telegram_lot_value',kind:'read',domain:'magazzino',roles:['owner'],schema:lotSchema,
  effects:'Valuta i residui tracciati solo quando il costo del singolo lotto è documentato.',
  service:'inventory.getLotValues',
  async answer(q,ctx) {
    if (q.day && q.day>ctx.today || q.ids?.some(k=>!ctx.catalog.ingredients.some(i=>i.id===k)))
      throw new BusinessRuleError('Controlla la data e i prodotti della sede.');
    const rows=(await getLotValues(q.ids,q.day)).filter(r=>!q.expires || (r.expiry>=q.expires.from && r.expiry<=q.expires.to));
    const label='Lotti con residuo positivo al '+date(q.day ?? ctx.today)+(q.expires?' · scadenze dal '+date(q.expires.from)+' al '+date(q.expires.to):'');
    if (!rows.length) return [label+' · nessun lotto registrato con questi criteri.'];
    const missing=rows.filter(r=>r.value==null).length;
    const value=(group:typeof rows)=>group.some(r=>r.value==null) ? 'valore non determinabile' : money(group.reduce((sum,r)=>sum+r.value!,0));
    const groups=[...new Set(rows.map(r=>r.productId))].map(k=>{
      const group=rows.filter(r=>r.productId===k);
      return {group,product:ctx.catalog.ingredients.find(i=>i.id===k),total:group.reduce((n,r)=>n+(r.value ?? 0),0)};
    });
    const quantity=(group:typeof rows)=>{
      const unit=group[0].unit;
      if (!group.every(r=>unit===r.unit)) return 'unità diverse';
      return qty(group.reduce((sum,r)=>sum+r.quantity,0))+' '+unit;
    };
    return [label+' · '+rows.length+' lotti · '+quantity(rows)+' · '+value(rows),
      ...(missing ? [missing+' lotti senza costo documentato. Non calcolo un totale parziale.'] : []),
      ...(!q.ids && missing ? [] : groups.sort((a,b)=>b.total-a.total).slice(0,q.ids?.length ?? 3)
        .map(g=>clean(g.product?.name ?? 'Ingrediente non attivo')+' · '+quantity(g.group)+' · '+value(g.group))),
      'Solo residui tracciati, inclusi gli scaduti. Uso il prezzo della fattura collegata oppure, se manca, quello registrato al carico. Per i semilavorati uso il costo di produzione registrato.'];
  },
};

export const recipeReads=[recipeScale,standard,output,lotValue];
