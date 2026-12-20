// =============================================================================
// modules/whatsapp/errors.ts — cosa di un errore si può dire in chat.
//
// I servizi incartano OGNI errore del database in un errore dell'app
// (`mapSupabaseError`): sia la regola del gestionale sollevata da una funzione
// SQL («Giacenza insufficiente…»), sia il guasto tecnico (colonna che manca,
// permesso negato, rete caduta). Solo la prima è una frase per chi scrive in
// chat. Il secondo è testo di Postgres o di PostgREST: porta nomi di tabelle e
// colonne, e a volte i valori. In chat diventa una frase sola; nei log resta il
// codice, non il testo.
//
// La distinzione è sul CODICE, non sul testo: nessuna lista di parole.
// =============================================================================
import { ZodError } from 'zod';
import { AppError, DatabaseError, getErrorMessage } from '@/lib/errors';

export const TECHNICAL = 'Qualcosa non ha funzionato per un problema tecnico.';

/** Codici a cui `mapSupabaseError` dà già una frase sua, senza nomi interni. */
const WORDED = new Set(['23505', '23503', '23514']);

/**
 * Errore del database che NON nasce da una regola del gestionale. Le regole sono le eccezioni
 * sollevate di proposito dalle funzioni SQL (classe P0: `raise exception`, P0001 e i codici
 * del progetto) e i tre vincoli con una frase propria. Tutto il resto — codice assente (la
 * risposta non è arrivata), classe 42, PGRST…, timeout — è tecnico.
 */
export function isTechnical(error: unknown): boolean {
  if (!(error instanceof DatabaseError)) return false;
  const code = error.pgCode ?? '';
  return !(code.startsWith('P0') || WORDED.has(code));
}

/** Il motivo da dire in chat: quello del gestionale se è una regola, altrimenti la frase tecnica. */
export function reasonOf(error: unknown): string {
  if (isTechnical(error)) return TECHNICAL;
  if (error instanceof AppError || error instanceof ZodError) return getErrorMessage(error);
  return TECHNICAL;
}

// name e code possono arrivare da SDK o risposte esterne. Non registrarli alla cieca.
export function diagnosticKind(error: unknown): string {
  if (error instanceof DatabaseError) return 'DatabaseError';
  if (error instanceof ZodError) return 'ZodError';
  if (error instanceof AppError) return 'AppError';
  if (error instanceof Error) {
    if (error.name === 'TimeoutError' || error.name === 'AbortError') return 'timeout';
    return error instanceof TypeError ? 'TypeError' : 'Error';
  }
  return 'unknown';
}

export function diagnosticCode(error: unknown): string {
  const code = error instanceof DatabaseError ? error.pgCode : null;
  return typeof code === 'string' && /^(?:[0-9A-Z]{5}|PGRST[0-9]{3})$/.test(code) ? code : 'senza_codice';
}

/** Traccia per chi fa assistenza: dove, quale azione, quale codice. Mai il testo dell'errore. */
export function logTechnical(where: string, action: string, error: unknown): void {
  if (!isTechnical(error)) return;
  console.error('[whatsapp] errore tecnico del database', { where, action, code: diagnosticCode(error) });
}
