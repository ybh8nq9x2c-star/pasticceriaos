import { describe, it, expect } from 'vitest';
import { buildResumeItems, savedLabel, type ResumableReceipt } from '../resume-queue';

const now = new Date('2026-11-26T10:00:00Z'); // 11:00 a Roma

const r = (over: Partial<ResumableReceipt>): ResumableReceipt => ({
  id: 'r1',
  supplierName: 'Rossi',
  ddtNumber: null,
  linesCount: 4,
  receivedCount: 1,
  sourceDocumentId: null,
  updatedAt: '2026-11-26T06:43:00Z',
  ...over,
});

describe('savedLabel (ora di Roma)', () => {
  it('oggi, ieri, altra data', () => {
    expect(savedLabel('2026-11-26T06:43:00Z', now)).toBe('oggi alle 07:43');
    expect(savedLabel('2026-11-25T17:10:00Z', now)).toBe('ieri alle 18:10');
    expect(savedLabel('2026-11-24T08:00:00Z', now)).toBe('24/11 alle 09:00');
  });
});

describe('buildResumeItems («Da riprendere»)', () => {
  it('oggetto, ultimo salvataggio e link al ricevimento; più recenti prima', () => {
    const items = buildResumeItems(
      [r({ id: 'a', updatedAt: '2026-11-25T17:10:00Z' }), r({ id: 'b', ddtNumber: '142', updatedAt: '2026-11-26T06:43:00Z' })],
      now,
    );
    expect(items.map((i) => i.id)).toEqual(['b', 'a']);
    expect(items[0]).toMatchObject({
      href: '/receipts/b',
      title: 'Ricevimento · Rossi · DDT 142',
      detail: '1/4 righe ricevute · magazzino non ancora aggiornato',
      savedLabel: 'oggi alle 07:43',
    });
  });

  it('include la bozza nata dalla foto senza righe, esclude i gusci vuoti', () => {
    const items = buildResumeItems(
      [r({ id: 'foto', linesCount: 0, receivedCount: 0, sourceDocumentId: 'd1', supplierName: null }), r({ id: 'vuoto', linesCount: 0 })],
      now,
    );
    expect(items.map((i) => i.id)).toEqual(['foto']);
    expect(items[0].title).toBe('Ricevimento · fornitore non indicato');
    expect(items[0].detail).toBe('DDT acquisito · righe da compilare');
  });
});
