import { describe, it, expect } from 'vitest';
import {
  COUNTER_OUTCOME_COPY,
  counterCloseLines,
  counterCloseSummary,
  initialCounterRows,
  parseCount,
  resumeCounterRows,
  reviewCounterRow,
} from '../counter-close';
import { isCounterCloseDraft } from '../device-draft';

describe('chiusura banco multi-prodotto', () => {
  it('parseCount: solo interi ≥ 0', () => {
    expect(parseCount('6')).toBe(6);
    expect(parseCount(' 0 ')).toBe(0);
    for (const bad of ['', '-1', '1,5', 'sei', '1e3']) expect(parseCount(bad)).toBeNull();
  });

  it('riepilogo prima del tap: solo le righe incluse; i conteggi non validi bloccano', () => {
    const products = [{ recipeId: 'a' }, { recipeId: 'b' }, { recipeId: 'c' }, { recipeId: 'd' }];
    const rows = {
      a: { include: true, qty: '6' },
      b: { include: true, qty: '2' },
      c: { include: true, qty: '0' },
      d: { include: false, qty: '9' },
    };
    expect(counterCloseSummary(products, rows)).toEqual({ selected: 3, pieces: 8, invalid: 0 });
    expect(counterCloseSummary(products, { ...rows, b: { include: true, qty: 'x' } })).toEqual({ selected: 3, pieces: 6, invalid: 1 });
  });

  it('esito per riga con le parole della tavola', () => {
    expect(COUNTER_OUTCOME_COPY.recorded.label(6)).toBe('6 scartati · Registrato');
    expect(COUNTER_OUTCOME_COPY.recorded.label(1)).toBe('1 scartato · Registrato');
    expect(COUNTER_OUTCOME_COPY.none.label(0)).toBe('Nessuno scarto');
    expect(COUNTER_OUTCOME_COPY.failed.label(1)).toBe('Non riuscito · riprova');
  });
});

describe('P5 round 2: saldo atteso coerente con la quantità mostrata al conteggio', () => {
  let n = 0;
  const key = () => `k${++n}`;

  it('apertura: quantità proposta e saldo atteso dalla stessa riga della lettura', () => {
    const rows = initialCounterRows([{ recipeId: 'a', registered: 6, balance: 6 }], key);
    expect(rows.a).toMatchObject({ include: true, qty: '6', balance: 6 });
    const sent = counterCloseLines(['a'], rows, []);
    expect(sent).toEqual({ ok: true, lines: [{ key: rows.a.key, recipeId: 'a', quantity: 6, expectedBalance: 6 }] });
  });

  it('ripresa di una bozza: saldo DALLA BOZZA; se il banco è cambiato la riga va rivista, non parte', () => {
    // conteggio salvato su un banco di 8, ora è 6 (una vendita nel frattempo)
    const products = [{ recipeId: 'a', registered: 6, balance: 6 }];
    const current = initialCounterRows(products, key);
    const saved = { a: { include: true, qty: '8', key: 'kSaved', balance: 8 } };
    const r = resumeCounterRows(products, current, saved);
    expect(r.rows.a).toMatchObject({ qty: '8', key: 'kSaved', balance: 8 });
    expect(r.stale).toEqual(['a']);
    expect(counterCloseLines(['a'], r.rows, r.stale)).toEqual({ ok: false, needReview: ['a'] });

    // controfattuale (logica di prima): quantità della bozza + saldo della NUOVA apertura.
    // La RPC vedeva 6 = 6 e confermava un conteggio fatto su 8 senza che nessuno lo rivedesse.
    const before = { key: saved.a.key, recipeId: 'a', quantity: 8, expectedBalance: products[0].balance };
    const now = counterCloseLines(['a'], r.rows, []);
    expect(now.ok && now.lines[0].expectedBalance).toBe(8); // anche senza il blocco, mai il saldo nuovo
    expect(before.expectedBalance).not.toBe(8);

    // revisione esplicita: il conteggio ora vale sul banco letto adesso
    const reviewed = { ...r.rows, a: reviewCounterRow(r.rows.a, products[0]) };
    expect(counterCloseLines(['a'], reviewed, [])).toEqual({
      ok: true, lines: [{ key: 'kSaved', recipeId: 'a', quantity: 8, expectedBalance: 6 }],
    });
  });

  it('ripresa a banco invariato: nessuna revisione, saldo della bozza', () => {
    const products = [{ recipeId: 'a', registered: 6, balance: 6 }];
    const r = resumeCounterRows(products, initialCounterRows(products, key), { a: { include: true, qty: '4', key: 'kS', balance: 6 } });
    expect(r.stale).toEqual([]);
    expect(counterCloseLines(['a'], r.rows, r.stale)).toMatchObject({ ok: true, lines: [{ quantity: 4, expectedBalance: 6 }] });
  });

  it('bozza di prima del round 2 (senza saldo): da rivedere', () => {
    const products = [{ recipeId: 'a', registered: 6, balance: 6 }];
    const legacy = { a: { include: true, qty: '6', key: 'kOld' } };
    expect(isCounterCloseDraft({ day: '2026-11-28', rows: legacy })).toBe(true);
    const r = resumeCounterRows(products, initialCounterRows(products, key), legacy);
    expect(r.stale).toEqual(['a']);
    expect(counterCloseLines(['a'], r.rows, [])).toEqual({ ok: false, needReview: ['a'] });
  });

  it('la bozza conserva il saldo e rifiuta un saldo non numerico', () => {
    expect(isCounterCloseDraft({ day: '2026-11-28', rows: { a: { include: true, qty: '6', key: 'k', balance: 6 } } })).toBe(true);
    expect(isCounterCloseDraft({ day: '2026-11-28', rows: { a: { include: true, qty: '6', key: 'k', balance: '6' } } })).toBe(false);
  });
});
