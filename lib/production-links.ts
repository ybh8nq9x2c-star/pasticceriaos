// =============================================================================
// lib/production-links.ts — R4 (ADR 015): l'unico ingresso per registrare una
// produzione già fatta è dentro Produzione. Puro e testato (nav-commercial).
// =============================================================================

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Sezione «Registra una produzione fatta» di Produzione, con la ricetta se nota. */
export function producedHref(recipeId?: string | null): string {
  const base = '/production?registra=1';
  return recipeId && UUID.test(recipeId) ? `${base}&recipe=${recipeId}#registra` : `${base}#registra`;
}
