import { describe, expect, it } from 'vitest';
import { ddtPreview } from '../handlers/ddt-preview';
import { buttonId, ddtPage, parseButtonId, proposalMessage, receiptMessage } from '../render';

const proposalId = '12345678-9abc-4def-8123-456789abcdef';
const revision = 2;
const rows = Array.from({ length: 15 }, (_, i) => `${i + 1}. Prodotto ${i + 1} · 2 kg`);
const example: Parameters<typeof ddtPreview>[0] = {
  number: '817', supplier: 'Fornitore di prova', date: '2026-11-30', delivery: '2026-12-01', orderDate: null,
  amounts: { goods: null, transport: 1, vat: null, other: null, total: 545.9 }, goods: null,
  loading: 15, creating: 14, moves: 15, open: 0, zero: 0, initial: false, partial: false, stays: false, foreign: 0,
  expired: ['Riga 8 · Uova · 180 pz\nLotto scaduto il 14/12/2026.'], differences: [], checkPrices: [],
  items: rows, prices: rows.map(row => row + '\n10,00 €/kg · sconto 5%'),
};
const ddt = ddtPreview(example);
const base = {
  proposalId, revision, title: 'Registra carico', lines: ['Riepilogo integrale'], confirmLabel: 'Registra carico',
  actionId: 'receipts.practice', canFix: true, ddt,
};

describe('Anteprima di un DDT lungo', () => {
  it('mantiene in primo piano il totale del documento, gli avvisi e gli effetti della conferma', () => {
    const message = proposalMessage({ ...base, channel: 'web' });
    expect(message.body.length).toBeLessThan(420);
    expect(message.body).toContain('Totale DDT 545,90 €');
    expect(message.body).toContain('Riga 8 · Uova · 180 pz');
    expect(message.body).toContain('scaduto il 14/12/2026');
    expect(message.body).toMatch(/la produzione lo esclude[\s\S]*Se confermi/u);
    expect(message.body).toContain('Carico 15 righe e creo 14 prodotti nuovi senza prezzo.');
    expect(message.body).not.toMatch(/sconto|Prodotto 1|IVA|—|Riepilogo integrale/u);
    expect(message.type === 'buttons' && message.buttons.map(b => b.title))
      .toEqual(['Vedi prodotti', 'Vedi prezzi', 'Registra carico', 'Correggi', 'Annulla']);
    expect(ddt.prices.at(-1)).toBe('Trasporto 1,00 € · Totale 545,90 €');
  });

  it('segnala possibili doppioni, quantità, altri documenti e importi da controllare', () => {
    const card = ddtPreview({
      ...example, repeat: 'Consegna simile già registrata.', partial: true, stays: true, open: 2, foreign: 1,
      differences: ['Riga 3 · 4 kg fuori ordine'], checkPrices: [4, 9], goods: { sum: 20, printed: 10, ok: false },
    });
    const text = card.overview.join('\n');
    for (const hint of ['Consegna simile', 'foto è tagliata', '2 righe da completare', 'un altro DDT',
      '4 kg fuori ordine', 'righe 4 e 9', '20,00 €', '10,00 €', 'pratica resta aperta']) expect(text).toContain(hint);
  });

  it('distingue le giacenze a zero e non inventa un importo o un carico', () => {
    const card = ddtPreview({ ...example, initial: true, loading: 0, creating: 0, moves: 0, zero: 15, amounts: undefined, prices: [], expired: [] });
    const message = proposalMessage({ ...base, ddt: card, channel: 'telegram' });
    expect(message.body).toContain('giacenze iniziali');
    expect(message.body).toContain('15 righe a zero si chiudono senza movimenti');
    expect(message.body).not.toMatch(/Totale DDT|Carico 0|scadut/u);
    expect(message.type === 'buttons' && message.buttons.map(b => b.title)).not.toContain('Vedi prezzi');
  });

  it('conserva il testo integrale se mancano la scheda o il supporto ai pulsanti', () => {
    expect(proposalMessage({ ...base, channel: 'whatsapp' }).body).toContain('Riepilogo integrale');
    expect(proposalMessage({ ...base, ddt: undefined, channel: 'web' }).body).toContain('Riepilogo integrale');
    expect(receiptMessage(proposalId, revision, { lines: base.lines }, 'telegram').body).toBe('Riepilogo integrale');
  });

  it('ogni pagina conserva i dati senza pulsanti di scrittura, anche dopo la registrazione', () => {
    const card = { ...ddt, items: rows.map(r => r + 'a'.repeat(650)) };
    const seen: string[] = [];
    for (let i = 0; i < 4; i++) {
      const page = ddtPage(proposalId, revision, card, 'items', i);
      expect(page.body.length).toBeLessThan(3900);
      seen.push(...page.body.split('\n').filter(l => l.includes('Prodotto')));
      expect(page.type === 'buttons' && page.buttons.every(b => /:(items:\d+|overview)$/u.test(b.id))).toBe(true);
    }
    expect(seen).toEqual(card.items);
    const missing = ddtPage(proposalId, revision, card, 'prices', 999);
    expect(missing.type === 'buttons' && missing.buttons.map(b => b.title)).toEqual(['Torna al riepilogo']);
    const done = receiptMessage(proposalId, revision, { lines: base.lines, ddt }, 'web');
    expect(done.type === 'buttons' && done.buttons.map(b => b.title)).toEqual(['Vedi prodotti', 'Vedi prezzi']);
  });

  it('riconosce solo le pagine con un indice e il ritorno senza indice', () => {
    const parse = (verb: string) => parseButtonId(buttonId(proposalId, revision, verb));
    expect(parse('items:0')).toEqual({ proposalId, revision, verb: 'items', index: 0 });
    expect(parse('prices:999')).toEqual({ proposalId, revision, verb: 'prices', index: 999 });
    expect(parse('overview')).toEqual({ proposalId, revision, verb: 'overview', index: null });
    for (const bad of ['prices', 'items', 'prices:1000', 'items:-1', 'overview:0', 'items:1:confirm', 'choice:101', 'confirm:0']) {
      expect(parse(bad)).toBeNull();
    }
  });
});
