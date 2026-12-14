import { randomUUID } from 'node:crypto';
import { DetailDisclosure } from '@/components/ui/DetailDisclosure';
import { SourceStamp } from '@/components/ui/SourceStamp';
import { sectionSource, settleSources } from '@/lib/source-status';
import { getObservationRecipes } from '@/modules/sales/demand';
import { DemandAvailabilityForm } from './DemandAvailabilityForm';

export async function DemandAvailability() {
  const { values, reads } = await settleSources({ recipes: getObservationRecipes() }, { recipes: 'assortimento e turni' });
  if (reads.recipes.ok && !values.recipes?.recipes.length) return null;
  return (
    <DetailDisclosure label="Disponibilità dei prodotti" testId="demand-availability">
      <p className="text-sm">Per le previsioni distingui i prodotti sempre presenti da quelli finiti prima della chiusura. Le quantità a banco restano invariate.</p>
      <SourceStamp source={sectionSource([reads.recipes])} retryHref="/banco/chiusura" section="disponibilità" />
      {values.recipes && <DemandAvailabilityForm {...values.recipes} initialKey={randomUUID()} />}
    </DetailDisclosure>
  );
}
