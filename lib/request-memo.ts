// =============================================================================
// lib/request-memo.ts — un risultato per richiesta, non una cache.
//
// Nelle Server Action e nei route handler Next non deduplica le letture identiche (lo fa solo durante il
// render dei Server Components). Una stessa azione che passa da più servizi ripeteva quindi la verifica
// dell'utente a ogni `requireOrgId()`: giri di rete in sequenza prima della scrittura.
// Qui il risultato vive quanto l'oggetto che rappresenta la richiesta (lo store dei cookie di Next, uno per
// richiesta e per fase: l'azione e il render che la segue ne hanno due distinti, quindi la pagina riletta dopo
// una scrittura verifica di nuovo). Niente sopravvive alla richiesta: la mappa è debole.
//   - `key` cambia se cambiano i cookie della sessione (accesso, uscita, rinnovo del token): si ricalcola;
//   - un esito che `keep` rifiuta (nessun utente, nessuna pasticceria) e ogni errore non si conservano.
// =============================================================================
const byRequest = new WeakMap<object, { key: string; value: Promise<unknown> }>();

export function oncePerRequest<T>(store: object | null, key: string, compute: () => Promise<T>, keep: (value: T) => boolean): Promise<T> {
  if (!store) return compute();
  const hit = byRequest.get(store);
  if (hit && hit.key === key) return hit.value as Promise<T>;
  const value = compute();
  const entry = { key, value };
  byRequest.set(store, entry);
  const drop = () => { if (byRequest.get(store) === entry) byRequest.delete(store); };
  value.then((v) => { if (!keep(v)) drop(); }, drop);
  return value;
}
