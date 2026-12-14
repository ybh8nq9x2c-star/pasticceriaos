import type { OrderAccount } from '@/modules/customers/quote-types';
import type { SectionSource } from '@/lib/source-status';
import type { SiteProposal } from '@/modules/whatsapp/site';

export function splitPendingSales(accounts: OrderAccount[], day: string) {
  return {
    today: accounts.filter(a => a.order.pickupDate === day),
    past: accounts.filter(a => a.order.pickupDate < day),
    future: accounts.filter(a => a.order.pickupDate > day),
  };
}

type Sources = {
  canWrite: boolean;
  proposals: Pick<SiteProposal, 'status' | 'original'>[] | null;
  work: { questions: unknown[]; active: number } | null;
  sales: unknown[] | null;
  queue: { groups: unknown[]; source: SectionSource };
};

/** I gruppi sono problemi, non conferme. Una risposta o un allegato non
 * aumentano il numero delle conferme che posso dare direttamente sul sito. */
export function decisionState({ canWrite, proposals, work, sales, queue }: Sources) {
  const at = new Date().toISOString();
  const missing = [];
  if (!proposals) missing.push('proposte');
  if (!work) missing.push('domande');
  if (!sales) missing.push('vendite dei ritiri');
  if (queue.source.state !== 'ok') missing.push(...queue.source.missing);
  const ready = !canWrite ? 0 : proposals ? proposals.filter(p => p.status === 'open' && !p.original).length : null;
  const unavailable = !proposals && !work && !sales && queue.source.state === 'unavailable';
  const source: SectionSource = missing.length
    ? { state: unavailable ? 'unavailable' : 'partial', missing, at } : { state: 'ok', at };
  const labels: string[] = [];
  if (ready) labels.push(ready === 1 ? '1 proposta pronta qui' : `${ready} proposte pronte qui`);
  if (proposals?.some(p => p.status === 'applying')) labels.push('Esito da verificare');
  if (canWrite && proposals?.some(p => p.original && p.status === 'open')) labels.push('Richiesto il file in chat');
  if (!canWrite && proposals?.length) labels.push('Proposte in sola lettura');
  if (work?.questions.length) labels.push(work.questions.length === 1 ? '1 risposta richiesta' : `${work.questions.length} risposte richieste`);
  if (sales?.length) labels.push(sales.length === 1 ? '1 vendita da verificare' : `${sales.length} vendite da verificare`);
  if (queue.groups.length) labels.push(queue.groups.length === 1 ? '1 causa da verificare' : `${queue.groups.length} cause da verificare`);
  // Letture distinte possono incrociare una conferma data contemporaneamente in chat.
  if (proposals && work && work.active > proposals.length + work.questions.length) {
    missing.push('stato aggiornato delle proposte');
    labels.push('Proposte in aggiornamento');
    return { ready: canWrite ? null : 0, source: { state: 'partial' as const, missing, at }, label: labels.join(' · ') };
  }
  return { ready, source, label: labels.join(' · ') || (missing.length ? 'Decisioni da verificare' : 'Nessuna decisione aperta') };
}
