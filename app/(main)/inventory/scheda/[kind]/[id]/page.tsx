import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { StockAnswerValue } from '@/components/inventory/StockAnswerLine';
import { MovementSourceLink } from '@/components/inventory/MovementSourceLink';
import { QuantityFact } from '@/components/ui/QuantityFact';
import { SourceStamp } from '@/components/ui/SourceStamp';
import { sectionSource } from '@/lib/source-status';
import { UNIT_SHORT } from '@/lib/utils';
import { lastMovementSource, movementTypeLabel } from '@/modules/inventory/answer';
import { answerTargetSchema } from '@/modules/inventory/schemas';
import { getStockCard } from '@/modules/inventory/service';

export const metadata: Metadata = { title: 'Scheda scorte' };

const dateTime = new Intl.DateTimeFormat('it-IT', { timeZone: 'Europe/Rome', dateStyle: 'short', timeStyle: 'short' });
const button = 'inline-flex min-h-[44px] items-center rounded-lg px-4 py-2 font-semibold';

export default async function StockCardPage(props: {
  params: Promise<{ kind: string; id: string }>;
  searchParams: Promise<{ q?: string; lotto?: string }>;
}) {
  const [{ kind, id }, { q, lotto }] = await Promise.all([props.params, props.searchParams]);
  const target = answerTargetSchema.safeParse({ kind, id });
  if (!target.success) notFound();
  const href = `/inventory/scheda/${target.data.kind}/${id}`;
  const query = new URLSearchParams();
  if (typeof q === 'string' && q) query.set('q', q);
  if (typeof lotto === 'string' && lotto) {
    query.set('lotto', lotto);
    redirect(`${href}/dettaglio?${query}`);
  }
  const card = await getStockCard(target.data);
  if (!card) notFound();
  const unit = card.unit ? UNIT_SHORT[card.unit] : 'pz';
  const last = card.movements[0] ?? null;
  const source = lastMovementSource(last, new Date(card.at));
  const detailHref = `${href}/dettaglio${query.size ? `?${query}` : ''}`;
  const actionHref = card.unit ? `/ingredients/${id}#rettifica` : '/banco/chiusura';

  return (
    <div className="f0b-page mx-auto max-w-3xl space-y-4 p-4 sm:p-6">
      <section className="cream-heading space-y-2 rounded-xl p-5" data-testid="stock-answer">
        <h1 className="break-words text-3xl font-bold">{card.name}</h1>
        <StockAnswerValue answer={card.answer} unit={unit} size="display" align="start" />
        <p className="f0b-label" data-testid="stock-answer-source">
          {card.answer.state === 'unavailable' || !source
            ? card.answer.detail
            : `${source.updated} · ${source.source}`}
        </p>
        <SourceStamp
          section="saldo-scheda"
          source={sectionSource([{ label: 'saldo di magazzino', ok: card.answer.state !== 'unavailable', at: card.at }])}
          retryHref={href}
        />
      </section>

      <section aria-labelledby="movimenti-scheda" className="space-y-2 rounded-xl border border-border bg-surface-2 p-5">
        <h2 id="movimenti-scheda" className="text-2xl font-bold">Ultimi movimenti</h2>
        {card.ledgerRead && card.movements.length === 0 && <p className="text-ink-muted">Nessun movimento registrato.</p>}
        <ul className="divide-y divide-divider">
          {card.movements.map((row) => (
            <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <div className="min-w-0 grow basis-44 break-words">
                <p className="font-semibold">{movementTypeLabel(row.movementType)}</p>
                <p className="f0b-label text-ink-muted">{dateTime.format(new Date(row.createdAt))}</p>
                <div className="[&_a]:inline-flex [&_a]:min-h-[44px] [&_a]:items-center">
                  <MovementSourceLink source={row.source} />
                </div>
              </div>
              <QuantityFact quantity={row.quantityDelta} unit={row.unit ? UNIT_SHORT[row.unit as keyof typeof UNIT_SHORT] ?? row.unit : unit} size="display" />
            </li>
          ))}
        </ul>
        <SourceStamp source={sectionSource([
          { label: 'registro movimenti', ok: card.ledgerRead, at: card.at },
          { label: 'riferimenti dei movimenti', ok: card.ledgerRead && card.provenanceRead, at: card.at },
        ])} section="movimenti-scheda" retryHref={card.answer.state === 'unavailable' ? undefined : href} />
      </section>

      <section aria-label="Operazioni" className="flex flex-wrap gap-2 rounded-xl border border-border bg-surface-2 p-4">
        <Link href={actionHref} className={`${button} bg-primary text-primary-fg hover:bg-primary-hover`}>
          {card.unit ? (card.answer.state === 'not_initialized' ? 'Fai il carico iniziale' : 'Conta adesso') : 'Apri il conteggio'}
        </Link>
        <Link href={detailHref} className={`${button} text-primary hover:underline`}>Dettaglio e storico</Link>
      </section>
    </div>
  );
}
