// =============================================================================
// lib/home-pulse-decision.ts — decisione di <HomeLive> a ogni risposta di /api/home/pulse.
// Pura e testata: rileggere la home solo quando serve, mai uscire per un guasto passeggero.
//   - impronta uguale o assente (503, rete, risposta illeggibile): niente;
//   - impronta nuova: rileggere (la prima volta, se la pagina non ne aveva, la si fissa e basta);
//   - rifiuto (401 o redirect al login): rileggere solo al secondo segnale, ad almeno mezzo giro
//     dal primo; qualunque risposta valida azzera il conto.
// =============================================================================

export interface PulseState { known: string | null; denied: number; deniedAt: number }
export type PulseOutcome =
  | { kind: 'pulse'; pulse: string }
  | { kind: 'denied' }
  | { kind: 'unavailable' };

export function decidePulse(state: PulseState, outcome: PulseOutcome, now: number, everyMs: number): { state: PulseState; refresh: boolean } {
  if (outcome.kind === 'denied') {
    const counts = state.denied === 0 || now - state.deniedAt >= everyMs / 2;
    const denied = counts ? state.denied + 1 : state.denied;
    const deniedAt = counts ? now : state.deniedAt;
    if (denied >= 2) return { state: { ...state, denied: 0, deniedAt: 0 }, refresh: true };
    return { state: { ...state, denied, deniedAt }, refresh: false };
  }
  if (outcome.kind === 'unavailable') return { state, refresh: false };
  const reset = { ...state, denied: 0, deniedAt: 0 };
  if (outcome.pulse === state.known) return { state: reset, refresh: false };
  return { state: { ...reset, known: outcome.pulse }, refresh: state.known !== null };
}
