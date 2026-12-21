import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fold } from '../language';
import { planReceipts } from '../query-receipts';
import { receiptReads } from '../handlers/telegram-receipts';
import type { ActionContext } from '../contract';
import { getReceiptFacts, paymentMethod, productStats, type ReceiptFact } from '@/modules/sales/receipt-facts';
import { CATALOG, TODAY } from './fixtures';

vi.mock('@/modules/identity/service', () => ({ requireSession: vi.fn() }));
vi.mock('@/modules/sales/receipt-facts', async importOriginal => ({
  ...await importOriginal<typeof import('@/modules/sales/receipt-facts')>(), getReceiptFacts: vi.fn(),
}));

const [read] = receiptReads;
const a = '11111111-aaaa-4444-8111-111111111111';
const b = '22222222-bbbb-4444-8222-222222222222';
const p = { from: '2026-03-01', to: '2026-05-31' };
const catalog = { ...CATALOG, recipes: CATALOG.recipes.slice(0, 2).map((r, i) => ({ ...r, id: i ? b : a })) };
const ctx = { today: TODAY, catalog } as ActionContext;
const plan = (body: string, ids: string[] = []) => planReceipts({
  t: fold(body).replace(/[^\p{L}\d]+/gu, ' ').trim(), body, periods: [p],
  calendar: { explicit: true, periods: [p] }, recipeIds: ids, ingredientProductIds: [], catalog,
});
const line = (recipeId: string, quantity: number, lineAmount: number | null, unit = 'pz') =>
  ({ recipeId, quantity, lineAmount, unit, unitPrice: 3 });
const ticket = (id: string, soldAt: string, totalAmount: number | null, method: ReceiptFact['method'], ...lines: ReceiptFact['lines']): ReceiptFact =>
  ({ id, soldAt, totalAmount, method, lines });
const tickets = [
  ticket('1', '2026-03-31T22:15:00Z', 12.5, 'carta', line(a, 2, 4), line(a, 1, 2.5), line(b, 1, 6)),
  ticket('2', '2026-04-04T22:42:00Z', 7.5, 'contanti', line(a, 3, 7.5)),
  ticket('3', '2026-03-30T06:35:00Z', 30, null, line(b, 3, 30)),
];
async function answer(view: string, extra = {}) {
  const request = read.schema.parse({ ...p, view, ...extra });
  const result = await read.answer(request, ctx);
  return (Array.isArray(result) ? result : result.lines).join('\n');
}
beforeEach(() => {
  vi.mocked(getReceiptFacts).mockReset().mockResolvedValue({ tickets, caveats: ['Chiusure da verificare'] });
});

describe('Dettaglio scontrini', () => {
  it.each([
    ['Quanti scontrini con carta?', 'payments', []],
    ['E quali sono le medie degli scontrini per contanti e buoni?', 'payments', []],
    ['A che ora abbiamo più scontrini?', 'hours', []],
    ['Quando è stata la prima vendita di brioche?', 'debut', [a]],
    ['Quanto vale il prezzo medio di vendita della brioche?', 'products', [a]],
    ['Quanti scontrini contengono insieme brioche e cornetti vuoti?', 'together', [a, b]],
  ] as const)('pianifica %s', (body, view, ids) => {
    expect(plan(body, [...ids])).toMatchObject({ actionId: read.id, payload: { ...p, view } });
  });

  it('non cambia il percorso delle letture semplici né delle operazioni', () => {
    for (const body of ['Vendi una brioche', 'Quante brioche vendute ieri?', 'Registra il pagamento con carta sugli scontrini',
      'Totale acconti e saldi sugli scontrini', 'Quanti scontrini a giugno?', 'Quanto avrei venduto con la carta?'])
      expect(plan(body)).toBeUndefined();
    expect(plan('Scontrini con brioche e anche una ricetta sconosciuta?', [a])).toHaveProperty('ask');
    expect(plan('Quanto ho pagato con la carta al fornitore?')).toBeUndefined();
    expect(plan('Quali scontrini hanno sconti?')).toHaveProperty('ask');
    expect(plan('Quanti clienti unici risultano dagli scontrini?')).toHaveProperty('ask');
  });

  it('controlla data, catalogo, schema chiuso e permessi prima dei servizi', async () => {
    expect(read.kind).toBe('read');
    expect(read.roles).toEqual(['owner', 'baker', 'viewer']);
    expect(read.schema.safeParse({ ...p, view: 'hours', sql: 'test' }).success).toBe(false);
    expect(read.schema.safeParse({ ...p, view: 'together', recipeIds: [a, a] }).success).toBe(false);
    await expect(answer('hours', { to: '2026-12-20' })).rejects.toThrow();
    await expect(answer('products', { recipeIds: [a.replace('aaaa', 'abcd')] })).rejects.toThrow();
    expect(getReceiptFacts).not.toHaveBeenCalled();
  });

  it('riconosce solo un metodo dichiarato senza esporre note o generalità', async () => {
    expect(paymentMethod('Metodo di pagamento: Carta di credito | reparto 2')).toBe('carta');
    expect(paymentMethod('Pagamento=Buono')).toBe('buono');
    for (const value of ['forse carta', 'carta e contanti', 'pagamento: carta | pagamento: contanti', 'carta regalo', null])
      expect(paymentMethod(value)).toBeNull();
    const text = await answer('payments');
    expect(text).toContain('carta · media 12,50 € · 1 scontrino (33,33%) · 12,50 € (25%');
    expect(text).toContain('Metodo assente o ambiguo');
    expect(text).toContain('accrediti bancari');
    expect(text).toContain('Chiusure da verificare');
  });

  it('usa i centesimi e distingue la soglia stretta da quella inclusiva', async () => {
    for (const [body, operator, count] of [['Scontrini sopra 12,50 euro', 'gt', 1], ['Scontrini da almeno 12,50 €', 'gte', 2]] as const) {
      expect(plan(body)).toMatchObject({ payload: { view: 'threshold', operator, cents: 1250 } });
      expect(await answer('threshold', { operator, cents: 1250 })).toContain(count + ' su 3');
    }
    expect(plan('Scontrini sotto € 12,40')).toMatchObject({ payload: { operator: 'lt', cents: 1240 } });
    expect(plan('Scontrini oltre 2,999 €')).toHaveProperty('ask');
    expect(plan('Scontrini oltre 2 € e sotto 9 €')).toHaveProperty('ask');
  });

  it('distingue ore di punta per numero e per valore, nel fuso di Roma', async () => {
    const text = await answer('hours');
    expect(text).toContain('per numero · 00:00 · 2 scontrini · 20,00 €');
    expect(text).toContain('per valore · 08:00');
  });

  it('non duplica gli scontrini con più righe e rispetta la direzione della quota', async () => {
    expect(await answer('together', { recipeIds: [a, b] })).toContain('1 su 2 con Brioche · 50%');
    const text = await answer('products', { recipeIds: [a, b] });
    expect(text).toContain('Brioche · 6 pz · 14,00 € · media 2,33 €');
    expect(text).toContain('quantità · Brioche. Per valore · Cornetti vuoti');
  });

  it('separa pezzi e porzioni e non inventa un importo assente', () => {
    const single = ticket('4', tickets[0].soldAt, null, null, line(a, 3, null), line(a, 2, 2, 'porzioni'));
    expect(productStats([single], a)).toEqual([
      { unit: 'pz', quantity: 3, grossCents: null, receipts: 1 },
      { unit: 'porzioni', quantity: 2, grossCents: 200, receipts: 1 },
    ]);
  });

  it('usa i totali del mese civile per la prima vendita nel periodo', async () => {
    vi.mocked(getReceiptFacts).mockResolvedValue({ tickets, caveats: [], monthlyGross: { '2026-04': 2800 } });
    const text = await answer('debut', { recipeIds: [a] });
    expect(text).toContain('01/04/2026');
    expect(text).toContain('quota sul lordo di 28,00 € · 50%');
  });

  it('distingue l’assenza di vendite, il totale mancante e la soglia mai superata', async () => {
    const filter = { operator: 'gt', cents: 5000 };
    expect(await answer('threshold', filter)).toContain('0 su 3');
    vi.mocked(getReceiptFacts).mockResolvedValue({ tickets: [{ ...tickets[0], totalAmount: null }], caveats: [] });
    expect(await answer('threshold', filter)).toContain('Mancano alcuni importi');
    vi.mocked(getReceiptFacts).mockResolvedValue({ tickets: [], caveats: [] });
    expect(await answer('threshold', filter)).not.toContain('0,00 €');
  });
});
