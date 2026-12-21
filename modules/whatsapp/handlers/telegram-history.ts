import { z } from 'zod';
import { businessDayOf } from '@/lib/business-calendar';
import { getPriceTimeline } from '@/modules/catalog/service';
import { BusinessRuleError } from '@/lib/errors';
import { periodSchema } from '../query-model';
import type { ReadAction } from '../contract';

const schema=z.object({id:z.string().uuid(),periods:z.array(periodSchema).min(1).max(2)}).strict();
const num=(n:number)=>n.toLocaleString('it-IT',{minimumFractionDigits:2,maximumFractionDigits:4});

export const historicalPrice:ReadAction<z.infer<typeof schema>>={
  id:'analytics.telegram_price_history',kind:'read',domain:'magazzino',roles:['owner'],schema,
  effects:'Ultimo prezzo registrato entro la data richiesta, senza usare il prezzo corrente.',
  service:'catalog.getPriceTimeline',
  async answer({id,periods},ctx){
    const item=ctx.catalog.ingredients.find(i=>i.id===id);
    if (!item || periods.some(p=>p.to>ctx.today)) throw new BusinessRuleError('Controlla articolo e periodo.');
    const history=(await getPriceTimeline([id])).filter(e=>e.ingredientProductId===id)
      .sort((a,b)=>Date.parse(b.recordedAt)-Date.parse(a.recordedAt));
    const lines=[item.name+' · prezzi registrati, non media degli acquisti'];
    const values=periods.map(({to})=>{
      const v=history.find(e=>businessDayOf(e.recordedAt)<=to);
      if (!v || history.some(e=>Date.parse(e.recordedAt)===Date.parse(v.recordedAt) &&
          (e.unit!==v.unit||e.unitPrice!==v.unitPrice))) {
        lines.push(to+' · manca un prezzo univoco documentato.'); return;
      }
      lines.push(to+' · '+num(v.unitPrice)+' €/'+v.unit+' dal '+businessDayOf(v.recordedAt));
      return v;
    });
    const [a,b]=values;
    if (a&&b) lines.push(a.unit!==b.unit?'Unità non confrontabili.':'Variazione '+num(b.unitPrice-a.unitPrice)+' €/'+a.unit+
      (a.unitPrice?' ('+num((b.unitPrice-a.unitPrice)*100/a.unitPrice)+'%)':' · percentuale non definita su base zero.'));
    return lines;
  },
};
