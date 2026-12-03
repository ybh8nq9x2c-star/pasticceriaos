// =============================================================================
// lib/warehouse-views.ts — le viste interne dell'area «Magazzino» (R3, ADR 015).
// Puro e testato (`lib/__tests__/warehouse-views.test.ts`).
//
// Magazzino riunisce l'ACCESSO a scorte, ordini d'acquisto, ricevimenti,
// documenti e movimenti; i fatti restano distinti, ciascuno nella sua vista.
// Ogni vista ricorda l'ultimo filtro usato (cookie di prima parte, per vista):
// tornando su «Documenti» si ritrova «differenze» e la ricerca di prima.
// =============================================================================

export const WAREHOUSE_VIEWS = [
  { key: 'scorte', href: '/inventory', label: 'Scorte', filters: ['vista', 'sezione'] },
  { key: 'ordini', href: '/orders', label: 'Ordini', filters: ['stato', 'q'] },
  { key: 'ricevimenti', href: '/receipts', label: 'Ricevimenti', filters: ['tab', 'q', 'supplier'] },
  { key: 'documenti', href: '/documents', label: 'Documenti', filters: ['stato', 'tipo', 'q'] },
  // Il prodotto (ingredient) non si ricorda: è il contesto di una scheda, non un filtro della vista.
  { key: 'movimenti', href: '/inventory/movements', label: 'Movimenti', filters: ['tipo', 'dal', 'al'] },
] as const;

export type WarehouseViewKey = (typeof WAREHOUSE_VIEWS)[number]['key'];

export function warehouseView(key: WarehouseViewKey) {
  return WAREHOUSE_VIEWS.find((v) => v.key === key)!;
}

export const filterCookieName = (key: WarehouseViewKey): string => `bo_wh_${key}`;

const VALUE = /^[\p{L}\p{N} ._\-/:@']{1,80}$/u;

/**
 * Filtri correnti di una vista come query string, limitati alle chiavi che la
 * vista dichiara. Valori vuoti o fuori formato non entrano: ciò che finisce nel
 * cookie è solo un filtro, mai un indirizzo.
 */
export function filtersQuery(key: WarehouseViewKey, params: Record<string, string | string[] | undefined>): string {
  const out = new URLSearchParams();
  for (const name of warehouseView(key).filters) {
    const raw = params[name];
    const value = (Array.isArray(raw) ? raw[0] : raw)?.trim();
    if (value && VALUE.test(value)) out.set(name, value);
  }
  return out.toString();
}

/** Rilegge un filtro ricordato: stesse chiavi e stesso formato, altrimenti niente. */
export function rememberedQuery(key: WarehouseViewKey, cookieValue: string | undefined): string {
  if (!cookieValue || cookieValue.length > 400) return '';
  let decoded: string;
  try { decoded = decodeURIComponent(cookieValue); } catch { return ''; }
  return filtersQuery(key, Object.fromEntries(new URLSearchParams(decoded)));
}

/** Indirizzo di una vista con il suo filtro ricordato (la vista attiva torna pulita: è il suo «azzera»). */
export function viewHref(key: WarehouseViewKey, remembered: string, active: boolean): string {
  const base = warehouseView(key).href;
  return !active && remembered ? `${base}?${remembered}` : base;
}
