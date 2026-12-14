// =============================================================================
// modules/activity/decision-queue.ts — «Da confermare», raggruppato per CAUSA
// (Reduction System, R5 · ADR 015). Modulo PURO e testato.
//
// Una causa forma un gruppo. Solo il collegamento POS può risolvere più righe insieme.
// Dieci scontrini fermi per lo stesso prodotto non collegato sono una voce sola
// («collega il prodotto»), non dieci. Tre fatture con «prezzo diverso
// dall'ordine» stanno sotto la stessa causa, ciascuna con il suo link.
//
// Ogni gruppo porta il numero di occorrenze e l'elenco completo per il sito.
// In chat si limita la lista a `MAX_ITEMS` e si conta il resto in `more`. Il gruppo indica se si corregge in chat
// o solo dal sito (impostazioni e collegamenti della cassa restano del sito).
// Una fonte non letta NON produce «nessuna eccezione»: è dichiarata a parte da
// chi chiama (vedi queue-service.ts).
// =============================================================================

import { producedHref } from '@/lib/production-links';
import { formatQuantityFull } from '@/lib/units';
import { documentCause, type DocumentCauseInput } from '@/modules/documents/cause';

export type CauseKind = 'pos_failed' | 'pos_unmapped' | 'counter_negative' | 'document' | 'lots_expired' | 'lots_excess';

export interface CauseItem {
  label: string;
  href: string | null;
  /** Destinazione di consultazione, quando la correzione apre un modulo di scrittura. */
  viewHref?: string;
}

export interface CauseGroup {
  /** Chiave stabile: tipo + causa. Serve all'interfaccia e ai test, non è un dato. */
  id: string;
  kind: CauseKind;
  /** «3 documenti: prezzo diverso dall'ordine». */
  title: string;
  /** Che cosa comporta lasciarla lì. */
  why: string;
  /** Occorrenze con questa causa (scontrini, documenti, prodotti, ingredienti). */
  count: number;
  /** La correzione. `resolvesAll`: una sola correzione chiude tutte le occorrenze del gruppo. */
  fix: { label: string; href: string; resolvesAll: boolean };
  /** Dove si corregge: in chat (con la frase d'esempio) o solo dal sito. */
  channel: { where: 'chat'; say: string } | { where: 'site'; reason: string };
  items: CauseItem[];
  /** Occorrenze oltre quelle elencate in `items`. */
  more: number;
}

export interface QueueInput {
  /** Prodotti della cassa visti negli scontrini e non collegati a una ricetta. */
  unmapped?: ReadonlyArray<{ source?: string; externalProductRef: string; productName: string; occurrences: number }>;
  /** Scontrini che la cassa ha mandato e che non sono stati elaborati. */
  failedEvents?: ReadonlyArray<{ id: string; externalReceiptId: string | null; errorText: string | null }>;
  documents?: ReadonlyArray<DocumentCauseInput & { id: string; documentType: string; documentNumber: string | null; supplierName: string | null }>;
  /** Saldi del banco: entra in coda solo chi è sotto zero. */
  counter?: ReadonlyArray<{ recipeId: string; recipeName: string; balance: number }>;
  /** Registro contro lotti (092), con il nome dell'ingrediente. */
  coverage?: ReadonlyArray<{ ingredientProductId: string; ingredientName: string; unit: string; expiredQuantity: number; lotsExcessQuantity: number }>;
}

export const MAX_ITEMS = 5;
export const POS_EVENT_LIMIT = 100;

const ORDER: CauseKind[] = ['pos_failed', 'pos_unmapped', 'counter_negative', 'document', 'lots_expired', 'lots_excess'];
const DOC_LABEL: Record<string, string> = { invoice: 'Fattura', delivery_note: 'DDT', order_confirmation: 'Conferma ordine', credit_note: 'Nota di credito' };

// Pezzi del banco; le misure dei lotti vanno per intero (formatQuantityFull), anche nella frase per la chat,
// che legge i decimali come sono.
const qty = (n: number) => n.toLocaleString('it-IT', { maximumFractionDigits: 3 });
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const slug = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/** Errore tecnico di uno scontrino → causa leggibile e raggruppabile (senza identificativi dentro). */
export function failureCause(errorText: string | null): string {
  const t = (errorText ?? '').trim();
  if (!t) return 'errore non registrato';
  // Identificativi e numeri cambiano da scontrino a scontrino: la causa è il resto.
  return t.replace(/[0-9a-f]{8}-[0-9a-f-]{27,}/giu, '…').replace(/\d+/gu, 'N').slice(0, 120);
}

export function decisionQueue(input: QueueInput, { site = false }: { site?: boolean } = {}): CauseGroup[] {
  const groups: CauseGroup[] = [];
  function itemsFor<T>(all: T[], toItem: (x: T) => CauseItem) {
    const items = (site ? all : all.slice(0, MAX_ITEMS)).map(toItem);
    return { items, more: all.length - items.length };
  }

  // ── scontrini non elaborati: una voce per causa dell'errore ───────────────
  const failed = new Map<string, { id: string; externalReceiptId: string | null }[]>();
  for (const e of input.failedEvents ?? []) {
    const cause = failureCause(e.errorText);
    failed.set(cause, [...(failed.get(cause) ?? []), e]);
  }
  for (const [cause, events] of failed) {
    groups.push({
      id: `pos_failed:${cause}`, kind: 'pos_failed', count: events.length,
      title: `${plural(events.length, 'scontrino non elaborato', 'scontrini non elaborati')}: ${cause}`,
      why: 'Finché restano fermi, quelle vendite non scalano il banco e il giorno resta incompleto.',
      fix: { label: 'Apri gli scontrini fermi', href: '/sales/inbox?tab=failed', resolvesAll: false },
      channel: { where: 'site', reason: 'La ripresa degli scontrini è una funzione della cassa: si fa dal sito.' },
      ...itemsFor(events, (e) => ({ label: e.externalReceiptId ? `Scontrino n. ${e.externalReceiptId}` : 'Scontrino senza numero', href: '/sales/inbox?tab=failed' })),
    });
  }

  // ── prodotti della cassa non collegati: un collegamento sistema tutte le righe ──
  for (const u of [...(input.unmapped ?? [])].sort((a, b) => b.occurrences - a.occurrences || a.productName.localeCompare(b.productName))) {
    const href = `/sales/pos?highlight=${encodeURIComponent(u.externalProductRef)}`;
    groups.push({
      id: `pos_unmapped:${u.source ?? ''}:${u.externalProductRef}`, kind: 'pos_unmapped', count: u.occurrences,
      title: `«${u.productName}» non è collegato a una ricetta: ${plural(u.occurrences, 'riga di scontrino ferma', 'righe di scontrino ferme')}`,
      why: 'Le vendite ci sono, ma non scalano il banco finché il prodotto della cassa non ha la sua ricetta.',
      fix: { label: 'Collega il prodotto', href, resolvesAll: true },
      channel: { where: 'site', reason: 'I collegamenti della cassa sono un\'impostazione: non si cambiano dalla chat.' },
      items: [{ label: `Codice della cassa: ${u.externalProductRef}`, href }], more: 0,
    });
  }

  // ── banco sotto zero ─────────────────────────────────────────────────────
  const negative = (input.counter ?? []).filter((p) => p.balance < 0).sort((a, b) => a.balance - b.balance || a.recipeName.localeCompare(b.recipeName));
  if (negative.length > 0) {
    groups.push({
      id: 'counter_negative', kind: 'counter_negative', count: negative.length,
      title: `${plural(negative.length, 'prodotto a banco sotto zero', 'prodotti a banco sotto zero')}`,
      why: 'È uscito più di quanto è stato registrato: manca una produzione fatta, oppure il prodotto della cassa è collegato alla ricetta sbagliata.',
      fix: { label: negative.length === 1 ? `Registra la produzione di ${negative[0].recipeName}` : 'Registra la produzione fatta', href: producedHref(negative.length === 1 ? negative[0].recipeId : undefined), resolvesAll: false },
      channel: { where: 'chat', say: `Ho sfornato [quantità effettiva] ${negative[0].recipeName.toLowerCase()}` },
      ...itemsFor(negative, (p) => ({
        label: `${p.recipeName}: ${qty(p.balance)} a banco`, href: producedHref(p.recipeId),
        ...(site && { viewHref: `/inventory/scheda/finito/${p.recipeId}/dettaglio` }),
      })),
    });
  }

  // ── documenti: una voce per causa, ogni documento con il suo link ─────────
  const docs = new Map<string, NonNullable<QueueInput['documents']>[number][]>();
  for (const d of input.documents ?? []) {
    const cause = documentCause(d);
    if (cause === null) continue;
    const group = docs.get(cause);
    if (group) group.push(d);
    else docs.set(cause, [d]);
  }
  for (const [cause, list] of [...docs].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))) {
    groups.push({
      id: `document:${slug(cause)}`, kind: 'document', count: list.length,
      title: `${plural(list.length, 'documento', 'documenti')}: ${cause}`,
      why: 'Un documento non verificato non conferma né la merce né i prezzi.',
      fix: { label: list.length === 1 ? 'Apri il documento' : 'Apri il primo documento', href: `/documents/${list[0].id}`, resolvesAll: false },
      channel: { where: 'chat', say: 'Documenti da verificare' },
      ...itemsFor(list, (d) => ({
        label: [`${DOC_LABEL[d.documentType] ?? 'Documento'}${d.documentNumber ? ` n. ${d.documentNumber}` : ''}`, d.supplierName].filter(Boolean).join(' · '),
        href: `/documents/${d.id}`,
      })),
    });
  }

  // ── lotti scaduti con merce dentro ────────────────────────────────────────
  const expired = (input.coverage ?? []).filter((c) => c.expiredQuantity > 0).sort((a, b) => a.ingredientName.localeCompare(b.ingredientName));
  if (expired.length > 0) {
    groups.push({
      id: 'lots_expired', kind: 'lots_expired', count: expired.length,
      title: `${plural(expired.length, 'ingrediente con merce in lotti scaduti', 'ingredienti con merce in lotti scaduti')}`,
      why: 'La produzione non usa i lotti scaduti: finché restano, il magazzino conta merce che non userai.',
      fix: { label: expired.length === 1 ? `Registra lo scarto di ${expired[0].ingredientName}` : 'Registra lo scarto', href: movementHref(expired.length === 1 ? expired[0].ingredientProductId : undefined), resolvesAll: false },
      channel: { where: 'chat', say: `Butto ${formatQuantityFull(expired[0].expiredQuantity)} ${expired[0].unit} di ${expired[0].ingredientName.toLowerCase()}, scaduto` },
      ...itemsFor(expired, (c) => ({
        label: `${c.ingredientName}: ${formatQuantityFull(c.expiredQuantity)} ${c.unit} in lotti scaduti`, href: movementHref(c.ingredientProductId),
        ...(site && { viewHref: `/inventory/scheda/materia/${c.ingredientProductId}/dettaglio` }),
      })),
    });
  }

  // ── lotti oltre il registro: i lotti dicono più merce di quella contata ───
  const excess = (input.coverage ?? []).filter((c) => c.lotsExcessQuantity > 0).sort((a, b) => a.ingredientName.localeCompare(b.ingredientName));
  if (excess.length > 0) {
    groups.push({
      id: 'lots_excess', kind: 'lots_excess', count: excess.length,
      title: `${plural(excess.length, 'ingrediente: i lotti superano il registro', 'ingredienti: i lotti superano il registro')}`,
      why: 'Registro e lotti non raccontano la stessa quantità: la differenza non viene aggiustata da sola, va contata.',
      fix: { label: excess.length === 1 ? `Apri la scheda di ${excess[0].ingredientName}` : 'Apri la prima scheda', href: `/inventory/scheda/materia/${excess[0].ingredientProductId}`, resolvesAll: false },
      channel: { where: 'chat', say: `Ho contato [quantità contata] ${excess[0].unit} di ${excess[0].ingredientName.toLowerCase()}` },
      ...itemsFor(excess, (c) => ({
        label: `${c.ingredientName}: ${formatQuantityFull(c.lotsExcessQuantity)} ${c.unit} nei lotti oltre il registro`, href: `/inventory/scheda/materia/${c.ingredientProductId}`,
        ...(site && { viewHref: `/inventory/scheda/materia/${c.ingredientProductId}/dettaglio` }),
      })),
    });
  }

  return groups.sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind));
}

/** Scarto di una materia prima con l'ingrediente già scelto (il contesto non si ricopia). */
export function movementHref(ingredientProductId?: string): string {
  return ingredientProductId ? `/inventory/movement?tipo=waste&ingrediente=${ingredientProductId}` : '/inventory/movement?tipo=waste';
}

/** Occorrenze totali e gruppi: «12 cose da guardare, 3 cause». */
export function queueTotals(groups: ReadonlyArray<CauseGroup>): { occurrences: number; causes: number; oneFix: number } {
  return {
    occurrences: groups.reduce((s, g) => s + g.count, 0),
    causes: groups.length,
    oneFix: groups.filter((g) => g.fix.resolvesAll && g.count > 1).length,
  };
}

/** I parametri di rientro selezionano una posizione nell'elenco riletto, mai una destinazione arbitraria. */
export type QueueReturn = { causa?: string; indice?: string; documento?: string };

export function documentReturnHref(query: QueueReturn & { da?: string }, documentId: string): string | null {
  if (query.da !== 'conferme') return null;
  const { causa, indice } = query;
  if (typeof causa !== 'string' || !/^document:[a-z0-9-]{1,512}$/.test(causa)
      || typeof indice !== 'string' || !/^\d{1,7}$/.test(indice)) return '/activity?coda=oggi#cause';
  const params = new URLSearchParams({ coda: 'oggi', causa, indice, documento: documentId });
  return `/activity?${params}#cause`;
}

/** Gli scontrini per chi consulta restano leggibili nel gruppo, senza comandi di ripresa o configurazione POS. */
export function causeItemHref(group: CauseGroup, index: number, canWrite: boolean): string | null {
  const item = group.items[index];
  if (!item?.href) return null;
  if (group.kind !== 'document') return canWrite ? item.href : item.viewHref ?? null;
  const params = new URLSearchParams({ da: 'conferme', causa: group.id, indice: String(index) });
  return `${item.href}?${params}`;
}

/** Dopo una verifica si ritrova il documento, o il successivo se la sua voce è uscita dalla coda. */
export function returnIndex(group: CauseGroup, query?: QueueReturn): number | null {
  if (group.kind !== 'document' || query?.causa !== group.id || !group.items.length) return null;
  const found = group.items.findIndex(item => item.href === `/documents/${query.documento}`);
  if (found >= 0) return found;
  const index = typeof query.indice === 'string' && /^\d{1,7}$/.test(query.indice) ? Number(query.indice) : 0;
  return Math.min(index, group.items.length - 1);
}
