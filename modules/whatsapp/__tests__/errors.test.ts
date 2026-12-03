// Il testo di un errore tecnico del database non arriva mai in chat: né il nome di una colonna,
// né quello di una tabella, né il messaggio di rete. Le regole del gestionale, invece, restano dette.
import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
import { BusinessRuleError, NotFoundError, mapSupabaseError } from '@/lib/errors';
import { TECHNICAL, isTechnical, reasonOf } from '../errors';
import { userMessage } from '../registry';
import { refusal } from '../settle';

// Forme reali restituite da PostgREST/Postgres, con nomi di fantasia.
const MISSING_COLUMN = mapSupabaseError({ code: '42703', message: 'column sample_documents.sample_hash does not exist' });
const MISSING_TABLE = mapSupabaseError({ code: '42P01', message: 'relation "public.sample_table" does not exist' });
const SCHEMA_CACHE = mapSupabaseError({ code: 'PGRST204', message: "Could not find the 'sample_hash' column of 'sample_documents' in the schema cache" });
const NOT_NULL = mapSupabaseError({ code: '23502', message: 'null value in column "sample_id" of relation "sample_documents" violates not-null constraint' });
const NETWORK = mapSupabaseError({ message: 'TypeError: fetch failed' });
const DENIED = mapSupabaseError({ code: '42501', message: 'permission denied for table sample_documents' });
const TECHNICAL_ERRORS = [MISSING_COLUMN, MISSING_TABLE, SCHEMA_CACHE, NOT_NULL, NETWORK, DENIED];

const RULE = mapSupabaseError({ code: 'P0212', message: 'Giacenza insufficiente per Burro: servono 5 kg, ce ne sono 2.' });
const RAISED = mapSupabaseError({ code: 'P0001', message: 'L\'ordine è già stato ricevuto.' });
const DUPLICATE = mapSupabaseError({ code: '23505', message: 'duplicate key value violates unique constraint "sample_key"' });
const INTERNAL = /column|relation|schema cache|constraint|fetch failed|permission denied|sample_|does not exist/i;

describe('errori tecnici del database: mai in chat', () => {
  it('riconosce come tecnico ciò che non nasce da una regola del gestionale', () => {
    for (const error of TECHNICAL_ERRORS) expect(isTechnical(error)).toBe(true);
  });

  it('una regola del gestionale non è un errore tecnico', () => {
    for (const error of [RULE, RAISED, DUPLICATE, new BusinessRuleError('Giacenza bloccata.'), new NotFoundError('Ordine')]) {
      expect(isTechnical(error)).toBe(false);
    }
    // Un errore qualunque non è «tecnico del database»: lo trattano già i rami che non lo conoscono.
    expect(isTechnical(new Error('boom'))).toBe(false);
  });

  it('il motivo detto in chat non porta nomi di colonne, tabelle o messaggi di rete', () => {
    for (const error of TECHNICAL_ERRORS) {
      expect(reasonOf(error)).toBe(TECHNICAL);
      expect(userMessage(error)).toBe(TECHNICAL);
      expect(refusal(error)).not.toMatch(INTERNAL);
      // Non è una regola: non si presenta come «non posso prepararlo: <motivo>».
      expect(refusal(error)).toMatch(/^Per un problema tecnico/);
    }
    expect(reasonOf(new Error('relation "sample_table" does not exist'))).toBe(TECHNICAL);
  });

  it('il motivo di una regola resta quello del gestionale', () => {
    expect(reasonOf(RULE)).toBe('Giacenza insufficiente per Burro: servono 5 kg, ce ne sono 2.');
    expect(userMessage(RAISED)).toBe('L\'ordine è già stato ricevuto.');
    expect(refusal(RULE)).toBe('Non posso prepararlo: Giacenza insufficiente per Burro: servono 5 kg, ce ne sono 2.');
    // 23505 ha già una frase sua, senza il nome del vincolo.
    expect(userMessage(DUPLICATE)).not.toMatch(INTERNAL);
    expect(userMessage(DUPLICATE)).toMatch(/Esiste già/);
  });
});
