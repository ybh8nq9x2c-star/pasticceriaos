// =============================================================================
// lib/supabase/paging.ts
// Letture complete senza troncamenti silenziosi (PERFORMANCE_REVIEW.md, B4).
// PostgREST restituisce al massimo `max_rows` righe (1000) per richiesta e tace
// il resto; un elenco `in.(…)` oltre ~215 uuid supera il limite dell'URL del
// gateway (414).
// =============================================================================

/** Righe per pagina di lettura: uguale al max_rows di PostgREST (1000). */
export const READ_PAGE = 1000;

/** Id per filtro `in.(…)` letto a blocchi: sotto il limite dell'URL del gateway. */
export const IN_CHUNK = 100;

/** Id in un filtro `in.(…)`/`not.in.(…)` costruito da una ricerca: sotto il limite dell'URL (414 oltre ~215 uuid). */
export const IN_LIST_MAX = 150;

export const chunked = <T,>(xs: readonly T[], size = IN_CHUNK): T[][] =>
  Array.from({ length: Math.ceil(xs.length / size) }, (_, k) => xs.slice(k * size, (k + 1) * size));

type PageResult<T> = { data: T[] | null; error: { message: string; code?: string } | null };

/**
 * Legge tutte le pagine di una query fino all'ultima. L'ordinamento stabile (con una chiave
 * univoca in coda) è a carico del chiamante: senza, due pagine possono ripetere o saltare righe.
 * Un errore vale per tutta la lettura.
 */
export async function readAllPages<T>(
  pageOf: (from: number, to: number) => PromiseLike<PageResult<T>>,
): Promise<{ data: T[]; error: { message: string; code?: string } | null }> {
  const data: T[] = [];
  for (let from = 0; ; from += READ_PAGE) {
    const r = await pageOf(from, from + READ_PAGE - 1);
    if (r.error) return { data, error: r.error };
    data.push(...(r.data ?? []));
    if ((r.data ?? []).length < READ_PAGE) return { data, error: null };
  }
}

/**
 * Conteggio `count=exact` di una risposta già controllata per l'errore. Un conteggio assente non
 * vale zero: è una fonte non disponibile (l'interfaccia non deve dire «nessuno»).
 */
export function exactCount(r: { count: number | null }, what = 'conteggio'): number {
  if (typeof r.count !== 'number') throw new Error(`${what}: conteggio non disponibile`);
  return r.count;
}

/** Confronto di ricerca senza accenti né maiuscole. */
export const normalizeSearch = (v: string) => v.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();

/**
 * Fornitori di una ricerca per nome come filtro: l'elenco più corto tra corrispondenti (in) e non
 * corrispondenti (not.in). Se entrambi superano il limite dell'URL la ricerca per fornitore è
 * troppo generica: null, e la pagina lo dice invece di troncare in silenzio o rispondere 414.
 * `needle` va già normalizzato con normalizeSearch.
 */
export function supplierSearchFilter(
  suppliers: readonly { id: string; name: string }[],
  needle: string,
  max = IN_LIST_MAX,
): { ids: string[]; negate: boolean } | null {
  const matching: string[] = [];
  const others: string[] = [];
  for (const s of suppliers) (normalizeSearch(s.name).includes(needle) ? matching : others).push(s.id);
  if (matching.length <= max) return { ids: matching, negate: false };
  if (others.length <= max) return { ids: others, negate: true };
  return null;
}
