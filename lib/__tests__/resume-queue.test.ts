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

// ── V7: proprietario e bozze su questo dispositivo ─────────────────────────────
import { buildDeviceResumeItems, buildWorkDraftItems, receiptOwner } from '../resume-queue';

describe('V7 · coda «Da riprendere» con proprietario', () => {
  it('le mie prima, poi quelle di altri; etichetta senza nomi inventati', () => {
    const items = buildResumeItems(
      [
        r({ id: 'altro', createdBy: 'u2', updatedAt: '2026-11-26T07:00:00Z', createdAt: '2026-11-26T06:12:00Z' }),
        r({ id: 'mio', createdBy: 'u1', updatedAt: '2026-11-25T17:10:00Z', createdAt: '2026-11-24T08:00:00Z' }),
      ],
      now,
      '/receipts',
      'u1',
    );
    expect(items.map((i) => i.id)).toEqual(['mio', 'altro']);
    expect(items[0].ownerLabel).toBe('da te');
    expect(items[0].openedLabel).toBe('Aperto da te il 24/11 alle 09:00');
    expect(items[1].owner).toBe('other');
    expect(items[1].openedLabel).toBe('Aperto da un altro utente dell’organizzazione oggi alle 07:12');
  });

  it('senza utente o autore ⇒ «autore non registrato», mai «da te»', () => {
    expect(receiptOwner(null, 'u1')).toBe('unknown');
    expect(receiptOwner('u1', null)).toBe('unknown');
  });

  it('ADR 011 D4: la riga aperta viene dal server, con l’orario', () => {
    const [it0] = buildResumeItems([r({ lastLine: { id: 'l1', label: 'Farina 00', at: '2026-11-26T06:43:00Z' } })], now, '/receipts', 'u1');
    expect(it0.lastLine).toEqual({ id: 'l1', label: 'Farina 00', atLabel: 'oggi alle 07:43' });
    expect(it0.canResume).toBe(true);
  });

  it('ADR 011 D2/D3: bozze server di piano e import, le mie prima; quella di un collega non si riprende', () => {
    const items = buildWorkDraftItems(
      [
        { id: 'd2', kind: 'recipe-import', ownerId: 'u2', openRow: null, createdAt: '2026-11-26T08:00:00Z', updatedAt: '2026-11-26T09:00:00Z' },
        { id: 'd1', kind: 'plan', ownerId: 'u1', openRow: 'riga 2 · Sacher', createdAt: '2026-11-25T17:00:00Z', updatedAt: '2026-11-26T05:50:00Z' },
      ],
      now,
      'u1',
    );
    expect(items.map((i) => i.id)).toEqual(['d1', 'd2']);
    expect(items[0]).toMatchObject({ href: '/production/new', owner: 'me', canResume: true, lastLine: { label: 'riga 2 · Sacher' } });
    expect(items[1]).toMatchObject({ owner: 'other', canResume: false, ownerLabel: 'da un altro utente dell’organizzazione' });
    expect(items[1].detail).toBe('Solo chi l’ha aperta può riprenderla');
  });

  it('bozze del dispositivo: solo questa organizzazione e questo utente, tipi noti, più recenti prima', () => {
    const keys = [
      'bakeryos:draft:v2:plan:org1:u1',
      'bakeryos:draft:v2:sale:org1:u1:ord-9',
      'bakeryos:draft:v2:sale:org1:u2', // P3: bozza di un altro utente dello stesso dispositivo
      'bakeryos:draft:v2:plan:org2:u1',
      'bakeryos:draft:v2:ignoto:org1:u1',
      'bakeryos:activation-track:v1:org1',
      'bakeryos:draft:v2:counter-close:org1:u1',
    ];
    const saved: Record<string, { savedAt: string; openRow: string | null } | null> = {
      'bakeryos:draft:v2:plan:org1:u1': { savedAt: '2026-11-26T05:50:00Z', openRow: null },
      'bakeryos:draft:v2:sale:org1:u1:ord-9': { savedAt: '2026-11-26T07:00:00Z', openRow: 'riga 2 · Cornetto' },
      'bakeryos:draft:v2:sale:org1:u2': { savedAt: '2026-11-26T07:30:00Z', openRow: null },
      'bakeryos:draft:v2:counter-close:org1:u1': null, // scaduta / non valida
    };
    const items = buildDeviceResumeItems(keys, 'org1', 'u1', (k) => saved[k] ?? null, now);
    expect(items.map((i) => i.href)).toEqual(['/sales/new?ordine=ord-9', '/production/new']);
    expect(items[0].detail).toBe('Riga aperta: riga 2 · Cornetto · su questo dispositivo');
    expect(items[1].detail).toBe('Salvata su questo dispositivo');
    expect(items.every((i) => i.origin === 'mine')).toBe(true);
  });

  it('P3: una bozza V5 senza utente compare con origine non verificabile', () => {
    const items = buildDeviceResumeItems(
      ['bakeryos:draft:v1:sale:org1'],
      'org1',
      'u1',
      () => ({ savedAt: '2026-11-26T07:00:00Z', openRow: null }),
      now,
    );
    expect(items).toHaveLength(1);
    expect(items[0].origin).toBe('legacy');
    expect(items[0].detail).toBe('Salvata su questo dispositivo · di origine non verificabile');
  });
});
