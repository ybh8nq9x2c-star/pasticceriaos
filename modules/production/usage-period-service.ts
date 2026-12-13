import { settleSources } from '@/lib/source-status';
import { requireOrgId } from '@/modules/identity/service';
import { parseUsageFilter } from './usage-period-schemas';
import { readUsageHistory, readUsageSummary } from './usage-period-repository';

export async function getProductionUsage(raw: unknown) {
  const orgId = await requireOrgId();
  const filter = parseUsageFilter(raw);
  const { values, reads } = await settleSources({
    summary: filter.period ? readUsageSummary(filter.period) : Promise.resolve(null),
    history: readUsageHistory(orgId, filter),
  }, { summary: 'confronto dei consumi', history: 'ricette e consumi registrati' });
  return { filter, reads, ...values };
}
