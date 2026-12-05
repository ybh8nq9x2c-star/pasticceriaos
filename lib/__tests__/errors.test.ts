import { describe, it, expect } from 'vitest';
import {
  BusinessRuleError,
  DatabaseError,
  AuthError,
  getErrorMessage,
  logSystemError,
  mapSupabaseError,
  stripRpcPrefix,
  systemErrorKind,
} from '../errors';
import { vi } from 'vitest';
import { ZodError } from 'zod';

describe('stripRpcPrefix (V1: niente nomi di funzione SQL all\'utente)', () => {
  it('toglie il prefisso snake_case e rimette la maiuscola', () => {
    expect(stripRpcPrefix('complete_production_plan: piano già completato')).toBe('Piano già completato');
    expect(stripRpcPrefix('reverse_sale: vendita già stornata')).toBe('Vendita già stornata');
    expect(stripRpcPrefix('record_order_dispatch: ordine non trovato')).toBe('Ordine non trovato');
  });

  it('non tocca le frasi italiane con i due punti', () => {
    expect(stripRpcPrefix('Attenzione: controlla le righe')).toBe('Attenzione: controlla le righe');
    expect(stripRpcPrefix('magazzino: scorta insufficiente')).toBe('magazzino: scorta insufficiente');
    expect(stripRpcPrefix('Farina: il DDT è in pezzi')).toBe('Farina: il DDT è in pezzi');
  });

  it('toglie solo il primo prefisso, non i due punti interni', () => {
    expect(stripRpcPrefix('ingest_sale: riga "A: B" non valida')).toBe('Riga "A: B" non valida');
  });
});

describe('mapSupabaseError / getErrorMessage', () => {
  it('il default perde il prefisso ma conserva il pgCode', () => {
    const e = mapSupabaseError({ code: 'P0212', message: 'complete_purchase_receipt: unità g della riga "Burro" …' });
    expect(e).toBeInstanceOf(DatabaseError);
    expect((e as DatabaseError).pgCode).toBe('P0212');
    expect(e.message.startsWith('Unità g della riga')).toBe(true);
  });

  it('getErrorMessage pulisce anche Error e stringhe grezze', () => {
    expect(getErrorMessage(new Error('quick_produce: utente non autenticato'))).toBe('Utente non autenticato');
    expect(getErrorMessage('set_order_status: transizione non ammessa')).toBe('Transizione non ammessa');
    expect(getErrorMessage(new BusinessRuleError('Lo stock è già allineato.'))).toBe('Lo stock è già allineato.');
  });

  it('i codici noti restano tradotti', () => {
    expect(mapSupabaseError({ code: '23505', message: 'dup' }).message).toContain('Esiste già');
  });
});

describe('systemErrorKind e logSystemError (errore di sistema ≠ messaggio per l\'utente)', () => {
  it('i RAISE delle nostre funzioni (P0…) e i codici tradotti passano come sono', () => {
    expect(systemErrorKind(mapSupabaseError({ code: 'P0050', message: 'Non hai i permessi per registrare l\'invenduto.' }))).toBeNull();
    expect(systemErrorKind(mapSupabaseError({ code: '23505', message: 'duplicate key' }))).toBeNull();
    expect(systemErrorKind(new BusinessRuleError('Righe duplicate nella chiusura.'))).toBeNull();
    expect(systemErrorKind(new AuthError())).toBeNull();
    expect(systemErrorKind(new ZodError([]))).toBeNull();
  });

  it('un errore del database con codice di sistema è «rifiutato» (la transazione non è avvenuta)', () => {
    expect(systemErrorKind(mapSupabaseError({ code: '42501', message: 'permission denied for function close_counter_batch' }))).toBe('rejected');
    expect(systemErrorKind(mapSupabaseError({ code: '57014', message: 'canceling statement due to statement timeout' }))).toBe('rejected');
    expect(systemErrorKind(mapSupabaseError({ code: 'PGRST301', message: 'JWT expired' }))).toBe('rejected');
  });

  it('senza codice o con un\'eccezione qualunque l\'esito non è noto', () => {
    expect(systemErrorKind(mapSupabaseError({ code: '', message: 'TypeError: fetch failed' }))).toBe('unknown');
    expect(systemErrorKind(new TypeError('fetch failed'))).toBe('unknown');
    expect(systemErrorKind('qualcosa')).toBe('unknown');
  });

  it('il log porta dove, codice e messaggio troncato, nient\'altro', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    logSystemError('closeCounter', mapSupabaseError({ code: '42501', message: 'permission denied for function close_counter_batch' + 'x'.repeat(400) }));
    expect(spy).toHaveBeenCalledTimes(1);
    const [label, detail] = spy.mock.calls[0] as [string, { code: string; message: string }];
    expect(label).toBe('[closeCounter] errore di sistema');
    expect(detail.code).toBe('42501');
    expect(detail.message.startsWith('permission denied for function close_counter_batch')).toBe(true);
    expect(detail.message.length).toBe(300);
    expect(Object.keys(detail)).toEqual(['code', 'message']);
    spy.mockRestore();
  });
});
