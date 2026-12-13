import Link from 'next/link';
import { Button } from '@/components/ui/Button';
import { SourceStamp } from '@/components/ui/SourceStamp';
import { businessToday } from '@/lib/business-calendar';
import { sectionSource, settleSources } from '@/lib/source-status';
import { listLotLabels, searchLotLabels } from '@/modules/production/allergen-service';
import type { LotLabel } from '@/modules/production/allergens';
import { CounterLots, LotCard } from './LotCard';

type CounterProduct = { recipeId: string; name: string };

export async function LotLabels({ products, code }: { products?: CounterProduct[]; code?: string }) {
  const search = !products && typeof code === 'string' ? code.trim().slice(0, 65) : '';
  if (products && !products.length) return null;
  const { values, reads } = await settleSources(
    { lots: search ? searchLotLabels(search) : listLotLabels(products?.map(p => p.recipeId)) },
    { lots: 'lotti e allergeni' },
  );
  const stamp = <SourceStamp source={sectionSource([reads.lots])} section="etichette"
    retryHref={products ? '/banco' : search ? `/production?lotto=${encodeURIComponent(search)}#etichette` : '/production'} />;
  const today = businessToday();
  const card = (lot: LotLabel) => <LotCard key={lot.id} label={lot} today={today} />;

  if (products) {
    if (!values.lots) return stamp;
    const groups = new Map<string, LotLabel[]>();
    for (const lot of values.lots) {
      if (lot.kind !== 'finished' || lot.producedOn !== today) continue;
      const group = groups.get(lot.recipeId) ?? [];
      group.push(lot);
      groups.set(lot.recipeId, group);
    }
    if (!groups.size) return (
      <div className="space-y-1">
        <p className="text-warning-strong">Per i prodotti a banco mancano i dati dei lotti di oggi. Verifica gli allergeni con il laboratorio.</p>
        {stamp}
      </div>
    );
    return <CounterLots today={today} products={products.map(({ recipeId, name }) => ({
      recipeId, name, lots: groups.get(recipeId) ?? [],
    }))}>{stamp}</CounterLots>;
  }

  const [last, ...previous] = values.lots ?? [];
  return (
    <section id="etichette" aria-labelledby="titolo-etichette"
      className="mb-5 scroll-mt-24 space-y-3 rounded-xl border border-border bg-surface-2 p-4 print:hidden">
      <h2 id="titolo-etichette" className="text-lg font-bold">Etichette di laboratorio</h2>
      <form method="get" action="/production#etichette" className="flex flex-wrap items-end gap-2">
        <label className="min-w-0 flex-1 text-sm font-semibold">Codice del lotto
          <input name="lotto" key={search} defaultValue={search} maxLength={64} required
            className="mt-1 min-h-11 w-full rounded-lg border border-border bg-surface px-3 text-base font-normal"
            placeholder="Codice completo" />
        </label>
        <Button type="submit" variant="secondary" className="min-h-11">Cerca lotto</Button>
      </form>
      {search && <Link className="link inline-flex min-h-11 items-center font-semibold" href="/production#etichette">Torna ai lotti recenti</Link>}
      {last ? card(last) : values.lots && <p>{search
        ? 'Nessun lotto trovato. Controlla il codice completo sul vassoio.'
        : 'Le prossime produzioni compariranno qui con il codice del lotto.'}</p>}
      {previous.length > 0 && (
        <details>
          <summary className="min-h-11 cursor-pointer py-3 font-semibold">
            Lotti precedenti · {previous.length}
          </summary>
          {values.lots?.length === 50 && <p className="mb-3 text-ink-muted">Sono visibili gli ultimi 50 lotti.</p>}
          <div className="space-y-3">{previous.map(card)}</div>
        </details>
      )}
      {stamp}
    </section>
  );
}
