import { z } from 'zod';
import { addDays, businessToday, romeLocalInstant } from '@/lib/business-calendar';
import { BusinessRuleError, AuthError } from '@/lib/errors';
import { requireSession } from '@/modules/identity/service';
import { lotSources } from './lot-value-repository';

const filter=z.object({ids:z.array(z.string().uuid()).min(1).max(8).optional(),day:z.string().date().optional()}).strict();
const noHistory='Non posso dimostrare i residui dei lotti alla data richiesta. Verifica conteggi e prelievi per lotto.';

export async function getLotValues(ids?:string[],day?:string) {
  const session=await requireSession();
  if (session.role!=='owner') throw new AuthError('La valorizzazione dei lotti è riservata al titolare.');
  filter.parse({ids,day});
  const today=businessToday();
  if (day && day>today) throw new BusinessRuleError('La data è futura.');
  const cutoff=day && day<today ? romeLocalInstant(addDays(day,1)+'T00:00') : undefined;
  if (cutoff===null) throw new BusinessRuleError(noHistory);
  const data=await lotSources(session.organizationId,ids,cutoff);
  if (!data) throw new BusinessRuleError(noHistory);
  const withdrawn=new Map<string,{unit:string;all:number;later:number}>();
  for (const use of data.uses) {
    const row=withdrawn.get(use.batchId) ?? {unit:use.unit,all:0,later:0};
    if (row.unit!==use.unit || !(use.quantity>0)) throw new BusinessRuleError(noHistory);
    const n=Math.round(use.quantity*1e4);
    row.all+=n;
    if (cutoff && Date.parse(use.when)>=Date.parse(cutoff)) row.later+=n;
    withdrawn.set(use.batchId,row);
  }
  return data.lots.flatMap(b=>{
    const used=withdrawn.get(b.id);
    const current=Math.round(b.quantity_remaining*1e4);
    // Un lotto esaurito oggi può avere avuto un residuo in passato.
    // La disattivazione da sola non dimostra l’esaurimento.
    if ((!b.is_active && (!cutoff || current!==0 || !used)) || (used && used.unit!==b.unit)
      || (cutoff && current+(used?.all ?? 0)!==Math.round(b.quantity_received*1e4)))
      throw new BusinessRuleError(noHistory);
    const quantity=(current+(used?.later ?? 0))/1e4;
    if (quantity<=0) return [];
    const price=b.receipt_line_id ? data.prices.get(b.receipt_line_id) : null;
    const cost=b.preparation_runs?.unit_cost ?? (price && price.unit===b.unit && price.productId===b.ingredient_product_id ? price.value : null);
    return [{productId:b.ingredient_product_id,unit:b.unit,quantity,expiry:b.expiry_date,
      value:cost!=null && Number.isFinite(cost) && cost>=0 ? quantity*cost : null}];
  });
}
