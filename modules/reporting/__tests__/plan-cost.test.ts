import { describe, expect, it } from 'vitest';
import type { CostLineInput } from '../cost-status';
import { incompleteReason, planCost, rowReason, subtotalLabel } from '../plan-cost';

const line = (id: string, name: string, unitPrice: number | null, lineCost: number | null): CostLineInput => ({
  ingredientProductId: id, ingredientName: name, unitPrice, lineCost,
});

// Dati di collaudo del lavoro: infornata completa da 12 €, tre infornate → 36 €;
// un'altra ricetta è senza il prezzo del burro.
const crostata = { recipeId: 'crostata', recipeName: 'Crostata di frutta', batchCount: 3, basePortions: 12 };
const croissant = { recipeId: 'croissant', recipeName: 'Croissant', batchCount: 2, basePortions: 24 };
const lines = new Map<string, CostLineInput[]>([
  ['crostata', [line('farina', 'Farina 00', 1.2, 6), line('zucchero', 'Zucchero', 1.5, 6)]],
  ['croissant', [line('farina', 'Farina 00', 1.2, 2.4), line('burro', 'Burro', null, null)]],
]);

describe('planCost — costo ingredienti previsto del piano', () => {
  it('tre infornate complete da 12 € → 36 € previsti, 1 € a porzione', () => {
    const { rows, total, subtotal, valued } = planCost([crostata], lines);
    const row = rows[0];
    if (row.state !== 'complete') throw new Error('attesa riga completa');
    expect(row.batchCost).toBe(12);
    expect(row.plannedCost).toBe(36);
    expect(row.costPerPortion).toBe(1);
    expect(row.portions).toBe(36);
    expect({ total, subtotal, valued }).toEqual({ total: 36, subtotal: 36, valued: 1 });
  });

  it('manca il prezzo del burro: nessun importo per la riga, subtotale dichiarato, nessun totale', () => {
    const summary = planCost([crostata, croissant], lines);
    const row = summary.rows[1];
    if (row.state !== 'incomplete') throw new Error('attesa riga incompleta');
    expect(incompleteReason(row)).toBe('Manca il prezzo del burro');
    expect(row).not.toHaveProperty('plannedCost');
    // La somma parziale (2,40 € di farina) non entra da nessuna parte.
    expect(summary.subtotal).toBe(36);
    expect(summary.total).toBeNull();
    expect(subtotalLabel(summary)).toBe('Subtotale di 1 ricetta su 2');
  });

  it('con tutte le righe valorizzate il totale del piano c’è e non serve il subtotale', () => {
    const full = new Map(lines).set('croissant', [line('farina', 'Farina 00', 1.2, 2.4), line('burro', 'Burro', 8.5, 8.5)]);
    const summary = planCost([crostata, croissant], full);
    expect(summary.total).toBeCloseTo(36 + 2 * 10.9, 10);
    expect(subtotalLabel(summary)).toBeNull();
  });

  it('conserva la precisione: tre infornate da 0,1 € + 0,2 € non diventano 0,90000000000000002 nel confronto arrotondato', () => {
    const summary = planCost(
      [{ recipeId: 'r', recipeName: 'R', batchCount: 3, basePortions: 7 }],
      new Map([['r', [line('a', 'A', 1, 0.1), line('b', 'B', 1, 0.2)]]]),
    );
    const row = summary.rows[0];
    if (row.state !== 'complete') throw new Error('attesa riga completa');
    expect(row.plannedCost).toBeCloseTo(0.9, 12);
    expect(row.costPerPortion).toBeCloseTo(0.3 / 7, 12);
  });

  it('somma le infornate della stessa ricetta ripetuta nel piano', () => {
    const summary = planCost([crostata, { ...crostata, batchCount: 1 }], lines);
    expect(summary.rows).toHaveLength(1);
    expect(summary.rows[0].batchCount).toBe(4);
    expect(summary.total).toBe(48);
  });

  it('distingue ricetta senza ingredienti, resa mancante, più prezzi e unità da correggere', () => {
    const summary = planCost(
      [
        { recipeId: 'vuota', recipeName: 'Vuota', batchCount: 1, basePortions: 10 },
        { recipeId: 'resa', recipeName: 'Senza resa', batchCount: 1, basePortions: 0 },
        { recipeId: 'due', recipeName: 'Due prezzi', batchCount: 1, basePortions: 10 },
        { recipeId: 'unita', recipeName: 'Unità', batchCount: 1, basePortions: 10 },
      ],
      new Map([
        ['resa', [line('a', 'Farina 00', 1, 1)]],
        ['due', [line('burro', 'Burro', null, null), line('uova', 'Uova', null, null)]],
        ['unita', [line('uova', 'Uova', 0.3, null)]],
      ]),
    );
    expect(summary.rows.map(rowReason)).toEqual([
      'La ricetta non ha ingredienti',
      'Manca la resa (porzioni)',
      'Mancano i prezzi del burro e delle uova',
      'Unità delle uova da correggere',
    ]);
    expect(summary.subtotal).toBeNull();
    expect(summary.total).toBeNull();
    expect(subtotalLabel(summary)).toBeNull();
  });

  it('piano vuoto: nessun totale (non uno zero)', () => {
    expect(planCost([], new Map())).toEqual({ rows: [], valued: 0, subtotal: null, total: null });
  });
});
