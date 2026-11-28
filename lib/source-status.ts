// =============================================================================
// lib/source-status.ts — V7, nota vincolante 2 del firm-off S3
//
// Ogni sezione che mostra dati dice da quale fonte li legge e a che ora.
// Quando una fonte non risponde la sezione NON mostra un vuoto che sembra vero
// («nessun ordine», «0»): dice «Fonte non disponibile» con l'orario del
// tentativo, cosa manca e il gesto («Riprova»).
//
// Puro e testato. Le pagine raccolgono lo stato di ogni lettura (allSettled) e
// chiedono a `sectionSource` lo stato di una sezione composta da più fonti.
// =============================================================================

export interface SourceRead {
  /** Nome umano della fonte («ordini fornitore», «lotti», «banco di oggi»). */
  label: string;
  ok: boolean;
  /** ISO: quando la lettura è avvenuta (o è stata tentata). */
  at: string;
}

export type SectionSource =
  | { state: 'ok'; at: string }
  | { state: 'partial'; at: string; missing: string[] }
  | { state: 'unavailable'; at: string; missing: string[] };

/**
 * Stato di una sezione dalle sue fonti. Nessuna fonte ok ⇒ «non disponibile»;
 * alcune ⇒ «parziale» con l'elenco di quelle mancanti. L'orario è quello del
 * tentativo più recente (le letture di una pagina sono contemporanee).
 */
export function sectionSource(reads: ReadonlyArray<SourceRead>): SectionSource {
  if (reads.length === 0) return { state: 'ok', at: new Date(0).toISOString() };
  const at = reads.map((r) => r.at).sort()[reads.length - 1];
  const missing = reads.filter((r) => !r.ok).map((r) => r.label);
  if (missing.length === 0) return { state: 'ok', at };
  if (missing.length === reads.length) return { state: 'unavailable', at, missing };
  return { state: 'partial', at, missing };
}

/** «07:43» ora di Roma. */
export function romeTime(iso: string): string {
  return new Intl.DateTimeFormat('it-IT', { timeZone: 'Europe/Rome', hour: '2-digit', minute: '2-digit' }).format(
    new Date(iso),
  );
}

/** Testo dell'indicatore: sempre con l'orario, sempre con cosa manca. */
export function sourceStampText(s: SectionSource): string {
  const t = romeTime(s.at);
  if (s.state === 'ok') return `Dati letti alle ${t}`;
  if (s.state === 'partial') return `Fonte non disponibile: ${s.missing.join(', ')} · tentativo delle ${t} · il resto è aggiornato`;
  return `Fonte non disponibile: ${s.missing.join(', ')} · tentativo delle ${t}`;
}

/**
 * Raccoglie lo stato delle letture di una pagina: `reads[key]` per ogni
 * promessa risolta o rifiutata. Uso: `const r = await settle({ ordini: p1, lotti: p2 }, labels)`.
 */
export async function settleSources<T extends Record<string, Promise<unknown>>>(
  promises: T,
  labels: { [K in keyof T]: string },
  now: () => Date = () => new Date(),
): Promise<{
  values: { [K in keyof T]: Awaited<T[K]> | undefined };
  reads: { [K in keyof T]: SourceRead };
}> {
  const keys = Object.keys(promises) as (keyof T)[];
  const settled = await Promise.allSettled(keys.map((k) => promises[k]));
  const at = now().toISOString();
  const values = {} as { [K in keyof T]: Awaited<T[K]> | undefined };
  const reads = {} as { [K in keyof T]: SourceRead };
  keys.forEach((k, i) => {
    const r = settled[i];
    values[k] = (r.status === 'fulfilled' ? r.value : undefined) as Awaited<T[typeof k]> | undefined;
    reads[k] = { label: labels[k], ok: r.status === 'fulfilled', at };
  });
  return { values, reads };
}
