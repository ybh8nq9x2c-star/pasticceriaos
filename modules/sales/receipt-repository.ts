import { createClient } from '@/lib/supabase/server';
import { readAllPages } from '@/lib/supabase/paging';
import { mapSupabaseError, BusinessRuleError } from '@/lib/errors';
import type { Database } from '@/lib/database.generated';

type Window = { orgId: string; start: string; end: string };

// Evita letture illimitate in chat. Superata la soglia si scarta l'intera lettura.
const checkPage = (offset: number) => {
  if (offset >= 50000) throw new BusinessRuleError('Ci sono troppe righe per la chat. Scegli un intervallo più breve.');
};

export async function readTickets({ orgId, start, end }: Window, methods: boolean) {
  const db = await createClient<Database>();
  type Row = Pick<Database['public']['Tables']['sales']['Row'], 'id' | 'sold_at' | 'total_amount'> & { notes?: string | null };
  const result = await readAllPages<Row>((from, to) => {
    checkPage(from);
    const query = methods ? db.from('sales').select('id,sold_at,total_amount,notes')
      : db.from('sales').select('id,sold_at,total_amount');
    return query
      .eq('organization_id', orgId).gte('sold_at', start).lt('sold_at', end)
      .not('status', 'in', '(reversed,void)').order('sold_at').order('id').range(from, to);
  });
  if (result.error) throw mapSupabaseError(result.error);
  return result.data;
}

// Pagina le righe come risorsa principale, senza limiti impliciti sulle righe annidate.
export async function readTicketLines({ orgId, start, end }: Window, recipeIds: string[]) {
  const db = await createClient<Database>();
  const result = await readAllPages((from, to) => {
    checkPage(from);
    return db.from('sale_lines')
      .select('id,sale_id,recipe_id,quantity,analytics_unit,unit_price,line_amount,sales!inner(sold_at,total_amount)')
      .eq('organization_id', orgId).eq('sales.organization_id', orgId).in('recipe_id', recipeIds)
      .gte('sales.sold_at', start).lt('sales.sold_at', end).not('sales.status', 'in', '(reversed,void)')
      .order('id').range(from, to);
  });
  if (result.error) throw mapSupabaseError(result.error);
  return result.data;
}
