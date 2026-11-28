// =============================================================================
// lib/draft-baseline.ts — quando una bozza (dispositivo o server) va salvata.
// PURO, condiviso da useDeviceDraft (V5) e useWorkDraft (ADR 011).
//
// Regola: il riferimento è il form COM'ERA ALL'APERTURA. Il primo render arriva
// prima che il hook abbia deciso se c'è una bozza da proporre (`decided`
// false): l'istantanea va presa comunque, altrimenti la prima modifica diventa
// il riferimento e non viene salvata (difetto V5, corretto il 2026-11-28).
// =============================================================================

export function draftSaveDecision(
  baseline: string | null,
  json: string,
  o: { decided: boolean; saveInitial: boolean; savedAt: string | null },
): { baseline: string; save: boolean } {
  if (baseline === null) return { baseline: json, save: o.decided && o.saveInitial };
  if (!o.decided) return { baseline, save: false };
  if (json === baseline && o.savedAt === null) return { baseline, save: false };
  return { baseline, save: true };
}
