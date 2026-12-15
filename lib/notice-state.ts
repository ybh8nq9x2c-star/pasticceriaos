// Le scorte sono fatti operativi. Solo la lettura delle singole segnalazioni è locale.
export function readStockKeys(raw: string | null): Set<string> {
  try {
    const keys: unknown = JSON.parse(raw ?? '[]');
    if (Array.isArray(keys) && keys.every(k => typeof k === 'string')) return new Set(keys);
  } catch { /* Dati locali illeggibili: non nascondere le segnalazioni. */ }
  return new Set();
}

export function noticeCounts(keys: string[] | null, seen: ReadonlySet<string>, unread: number | null) {
  const stock = keys?.filter(key => !seen.has(key)).length ?? null;
  return { stock, unread, total: (stock ?? 0) + (unread ?? 0), partial: keys === null || unread === null };
}
