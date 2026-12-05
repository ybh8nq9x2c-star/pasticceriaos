// =============================================================================
// lib/errors.ts
// Classi di errore applicativo e utility per gestione errori uniforme.
// =============================================================================

import { ZodError } from 'zod';

// ---------------------------------------------------------------------------
// Classi di errore
// ---------------------------------------------------------------------------

/** Errore generico applicativo con messaggio utente-friendly. */
export class AppError extends Error {
  constructor(
    message: string,
    public readonly code: string = 'APP_ERROR',
  ) {
    super(message);
    this.name = 'AppError';
  }
}

/** Errore di validazione input (Zod). */
export class ValidationError extends AppError {
  constructor(
    message: string,
    public readonly fieldErrors?: Record<string, string[]>,
  ) {
    super(message, 'VALIDATION_ERROR');
    this.name = 'ValidationError';
  }
}

/** Errore database Supabase. */
export class DatabaseError extends AppError {
  constructor(
    message: string,
    public readonly pgCode?: string,
  ) {
    super(message, 'DATABASE_ERROR');
    this.name = 'DatabaseError';
  }
}

/** Utente non autenticato. */
export class AuthError extends AppError {
  constructor(message = 'Non autenticato') {
    super(message, 'AUTH_ERROR');
    this.name = 'AuthError';
  }
}

/** Accesso negato (ruolo insufficiente). */
export class ForbiddenError extends AppError {
  constructor(message = 'Accesso non consentito') {
    super(message, 'FORBIDDEN_ERROR');
    this.name = 'ForbiddenError';
  }
}

/** Risorsa non trovata. */
export class NotFoundError extends AppError {
  constructor(resource: string) {
    super(`${resource} non trovato`, 'NOT_FOUND_ERROR');
    this.name = 'NotFoundError';
  }
}

/** Violazione di una regola di business. */
export class BusinessRuleError extends AppError {
  constructor(message: string) {
    super(message, 'BUSINESS_RULE_ERROR');
    this.name = 'BusinessRuleError';
  }
}

/**
 * Configurazione ambiente mancante/invalida (env var assente sul deploy).
 * Il `message` è pensato per l'utente finale; i dettagli tecnici vanno
 * loggati server-side nel punto in cui l'errore viene sollevato.
 */
export class ConfigurationError extends AppError {
  constructor(message: string) {
    super(message, 'CONFIGURATION_ERROR');
    this.name = 'ConfigurationError';
  }
}

// ---------------------------------------------------------------------------
// Utility
// ---------------------------------------------------------------------------

/**
 * Prefisso "nome_funzione: " che le RPC SQL mettono nei RAISE EXCEPTION
 * (es. "complete_production_plan: piano già completato"). Riconosce solo
 * identificatori snake_case con almeno un trattino basso, così una frase
 * italiana come "Attenzione: …" o "magazzino: …" resta intatta.
 */
const RPC_PREFIX = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)+:\s+/;

/** Toglie il prefisso della funzione SQL e rimette la maiuscola iniziale. */
export function stripRpcPrefix(message: string): string {
  if (!RPC_PREFIX.test(message)) return message;
  const rest = message.replace(RPC_PREFIX, '');
  return rest.charAt(0).toUpperCase() + rest.slice(1);
}

/** Messaggi di default Zod (inglesi/tecnici) da non mostrare mai così come sono. */
const ZOD_TECHNICAL_MESSAGE = /^(invalid input|required|invalid|expected .+|invalid_type.*)$/i;

/**
 * Estrae un messaggio leggibile da qualsiasi tipo di errore.
 * Usata nelle Server Actions per restituire messaggi all'utente.
 */
export function getErrorMessage(error: unknown): string {
  // ZodError: mai il dump JSON né i default tecnici ("Invalid input").
  // Se lo schema ha un messaggio italiano custom lo usa; altrimenti indica
  // almeno QUALE campo non è valido.
  if (error instanceof ZodError) {
    const issue = error.issues[0];
    if (!issue) return 'Dati inseriti non validi.';
    const field = issue.path.filter((p): p is string => typeof p === 'string').join('.');
    if (ZOD_TECHNICAL_MESSAGE.test(issue.message.trim())) {
      return field
        ? `Il campo "${field}" non è valido o è mancante. Correggi e riprova.`
        : 'Dati inseriti non validi. Controlla i campi e riprova.';
    }
    return field ? `${issue.message} (campo: ${field})` : issue.message;
  }
  // V1: nessun messaggio mostrato all'utente porta il nome della funzione SQL.
  if (error instanceof AppError) return stripRpcPrefix(error.message);
  if (error instanceof Error) return stripRpcPrefix(error.message);
  if (typeof error === 'string') return stripRpcPrefix(error);
  return 'Si è verificato un errore inatteso';
}

/** Codici che `mapSupabaseError` traduce già in un messaggio per l'utente. */
const USER_MAPPED_PG_CODES = new Set(['23505', '23503', '23514', 'PGRST116']);

/**
 * Errore di sistema o errore con un messaggio già scritto per l'utente?
 * - `null`: errore applicativo (Zod, regole, permessi del ruolo) o un RAISE delle nostre funzioni SQL
 *   (SQLSTATE `P0…`, testo italiano): il messaggio si mostra così com'è.
 * - `'rejected'`: il database ha risposto con un errore di sistema (permessi sulla funzione, tempo
 *   scaduto, codice PostgREST…): la transazione non è stata eseguita, il testo è tecnico e inglese.
 * - `'unknown'`: nessun esito dal database (rete, eccezione non applicativa): non si sa se è arrivato.
 */
export function systemErrorKind(error: unknown): 'rejected' | 'unknown' | null {
  if (error instanceof ZodError) return null;
  if (error instanceof DatabaseError) {
    const code = error.pgCode ?? '';
    if (code.startsWith('P0') || USER_MAPPED_PG_CODES.has(code)) return null;
    return code ? 'rejected' : 'unknown';
  }
  if (error instanceof AppError) return null;
  return 'unknown';
}

/**
 * Diagnosi di un errore di sistema nel log del server: dove, codice e messaggio (troncato).
 * Niente input dell'utente, niente stack, niente intestazioni: il messaggio di Postgres/PostgREST
 * nomina funzioni e codici, non dati personali.
 */
export function logSystemError(where: string, error: unknown): void {
  const code = error instanceof DatabaseError ? error.pgCode ?? null : null;
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[${where}] errore di sistema`, { code, message: message.slice(0, 300) });
}

/**
 * Mappa i codici di errore PostgreSQL (via Supabase) a messaggi utente.
 * Aggiungere qui nuovi codici man mano che emergono in produzione.
 */
export function mapSupabaseError(error: { code?: string; message: string }): AppError {
  switch (error.code) {
    case '23505': // unique_violation
      return new DatabaseError(
        'Esiste già un record con questi dati. Verifica i campi univoci.',
        error.code,
      );
    case '23503': // foreign_key_violation
      return new DatabaseError(
        'Impossibile eliminare: il record è referenziato da altri dati.',
        error.code,
      );
    case '23514': // check_violation
      return new DatabaseError(
        'Valore non valido: controlla i campi inseriti.',
        error.code,
      );
    case 'PGRST116': // no rows returned (Supabase)
      return new NotFoundError('Record');
    default:
      // Il pgCode resta per chi deve riconoscere l'errore (es. P0212 sulla
      // riga); il testo perde il prefisso della funzione SQL.
      return new DatabaseError(stripRpcPrefix(error.message), error.code);
  }
}
