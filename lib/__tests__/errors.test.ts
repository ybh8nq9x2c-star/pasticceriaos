import { describe, it, expect } from 'vitest';
import {
  BusinessRuleError,
  DatabaseError,
  getErrorMessage,
  mapSupabaseError,
  stripRpcPrefix,
} from '../errors';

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
