import { describe, expect, it, vi } from 'vitest';
import { extractionSchema, type Extraction, type Reservation } from '../contract';
import { CAPTURE_COPY, extractReservation } from '../extract';
import { dryRunPayload, renderProposal } from '../proposal';

const catalog = [
  { id: 'recipe-sacher', name: 'Sacher' },
  { id: 'recipe-torta-sacher', name: 'Torta Sacher' },
  { id: 'recipe-croissant', name: 'Croissant' },
  { id: 'recipe-panettone', name: 'Panettone' },
  { id: 'recipe-cannoli', name: 'Cannoli' },
];
// A Roma è già lunedì 1 dicembre. Il server può essere ancora a domenica.
const now = new Date('2025-11-30T23:30:00Z');
const field = <T>(value: T, evidence: string) => ({ value, evidence, confidence: 'alta' as const });
const single = field({ amount: 1, unit: 'pezzi' as const }, 'una');
const tomorrow = field('2025-12-02', 'domani');
const saturday = field('2025-12-06', 'sabato');
const reservation = (changes: Partial<Extraction> = {}): Extraction => ({
  intent: 'prenotazione', product: field('Sacher', 'Sacher'), quantity: single, date: tomorrow, slot: null,
  ...changes,
});
const croissant = field('croisant', 'croisant');
const weight = (amount: number, evidence: string) => field({ amount, unit: 'kg' as const }, evidence);
const afternoon = { time: null, preference: 'pomeriggio' as const };
const expected = (changes: Partial<Reservation> = {}) => ({
  kind: 'proposal',
  reservation: {
    product: catalog[0], quantity: { amount: 1, unit: 'pezzi' }, date: '2025-12-02', slot: null, servings: null,
    ...changes,
  },
});
const question = (reason: keyof typeof CAPTURE_COPY) => ({ kind: 'question', reason });

const fixtures = [
  {
    label: 'completo e porzioni',
    text: 'Ciao, per sabato 6 dicembre vorrei una Sacher per 8 persone',
    model: reservation({ date: field('2025-12-06', 'sabato 6 dicembre') }),
    outcome: expected({ date: '2025-12-06', servings: 8 }),
  },
  {
    label: 'data omessa',
    text: 'Vorrei una Sacher',
    model: reservation({ date: null }),
    outcome: question('date'),
  },
  {
    label: 'domani al cambio di giorno a Roma',
    text: 'Vorrei una Sacher per domani',
    model: reservation(),
    outcome: expected(),
  },
  {
    label: 'sabato prossimo',
    text: 'Una Sacher per sabato prossimo',
    model: reservation({ date: field('2025-12-06', 'sabato prossimo') }),
    outcome: expected({ date: '2025-12-06' }),
  },
  {
    label: 'un chilo e mezzo',
    text: 'Vorrei un chilo e mezzo di Cannoli per domani',
    model: reservation({ product: field('Cannoli', 'Cannoli'), quantity: weight(1.5, 'un chilo e mezzo') }),
    outcome: expected({ product: catalog[4], quantity: { amount: 1.5, unit: 'kg' } }),
  },
  {
    label: 'duekg',
    text: 'Vorrei duekg di Cannoli per domani',
    model: reservation({ product: field('Cannoli', 'Cannoli'), quantity: weight(2, 'duekg') }),
    outcome: expected({ product: catalog[4], quantity: { amount: 2, unit: 'kg' } }),
  },
  {
    label: 'refuso univoco croisant',
    text: 'Due pezzi di croisant per domani',
    model: reservation({ product: croissant, quantity: field({ amount: 2, unit: 'pezzi' }, 'Due pezzi') }),
    outcome: expected({ product: catalog[2], quantity: { amount: 2, unit: 'pezzi' } }),
  },
  {
    label: 'nome con parole invertite',
    text: 'Una sacher torta per domani',
    model: reservation({ product: field('sacher torta', 'sacher torta') }),
    outcome: expected({ product: catalog[1] }),
  },
  {
    label: 'prodotto sconosciuto',
    text: 'Una Torta Luna per domani',
    model: reservation({ product: field('Torta Luna', 'Torta Luna') }),
    outcome: question('unknownProduct'),
  },
  {
    label: 'due prodotti anche se il modello ne vede uno',
    text: 'Due panettoni e una Sacher per sabato',
    model: reservation({ date: saturday }),
    outcome: question('multiple'),
  },
  {
    label: 'fuori perimetro',
    text: 'Quanto burro ho?',
    model: reservation({ intent: 'fuori_perimetro', product: null, quantity: null, date: null }),
    outcome: question('unsupported'),
  },
  {
    label: 'numero senza unità, anche se il modello aggiunge pezzi',
    text: '3 Sacher per domani',
    model: reservation({ quantity: field({ amount: 3, unit: 'pezzi' }, '3') }),
    outcome: question('quantity'),
  },
  {
    label: 'preferenza pomeriggio',
    text: 'Una Sacher per domani pomeriggio',
    model: reservation({ slot: field(afternoon, 'pomeriggio') }),
    outcome: expected({ slot: afternoon }),
  },
  {
    label: 'data ambigua con secondo giorno senza mese',
    text: 'Una Sacher per il 5 o il 6 dicembre',
    model: reservation({ date: field('2025-12-06', '6 dicembre') }),
    outcome: question('date'),
  },
  {
    label: 'doppia data incompleta',
    text: 'Una Sacher per il 5 o il 6',
    model: reservation({ date: null }),
    outcome: question('date'),
  },
  {
    label: 'alternativa data senza secondo articolo',
    text: 'Una Sacher per il 5 o 6 dicembre',
    model: reservation({ date: field('2025-12-06', '6 dicembre') }),
    outcome: question('date'),
  },
  {
    label: 'alternativa data dopo data relativa',
    text: 'Una Sacher per domani o dopodomani',
    model: reservation(),
    outcome: question('date'),
  },
  {
    label: 'solo emoji',
    text: '🎂',
    model: null,
    outcome: question('empty'),
  },
  {
    label: 'data ISO e ora esatta',
    text: 'Una Sacher per il 2025-12-06 alle 15:30',
    model: reservation({
      date: field('2025-12-06', '2025-12-06'),
      slot: field({ time: '15:30', preference: null }, 'alle 15:30'),
    }),
    outcome: expected({ date: '2025-12-06', slot: { time: '15:30', preference: null } }),
  },
  {
    label: 'data inesistente',
    text: 'Una Sacher per il 31 febbraio 2026',
    model: reservation({ date: field('2026-02-31', '31 febbraio 2026') }),
    outcome: question('date'),
  },
  {
    label: 'peso riferito a un altro prodotto',
    text: 'Due kg di farina con una Sacher per domani',
    model: reservation({ quantity: weight(2, 'Due kg') }),
    outcome: question('quantity'),
  },
  {
    label: 'orario alternativo',
    text: 'Una Sacher per domani alle 14 o 15',
    model: reservation({ slot: field({ time: '14:00', preference: null }, 'alle 14') }),
    outcome: question('slot'),
  },
  {
    label: 'quantità alternativa',
    text: 'Vorrei 2 o 3 kg di Cannoli per domani',
    model: reservation({ product: field('Cannoli', 'Cannoli'), quantity: weight(3, '3 kg') }),
    outcome: question('quantity'),
  },
  {
    label: 'richiesta negata',
    text: 'Non vorrei una Sacher per domani',
    model: reservation(),
    outcome: question('unsupported'),
  },
];

describe('M1T · estrazione con provider simulato', () => {
  it.each(fixtures)('$label', async ({ text, model, outcome }) => {
    const provider = vi.fn().mockResolvedValue(model);
    expect(await extractReservation(text, catalog, now, provider)).toEqual(outcome);
    if (!model) expect(provider).not.toHaveBeenCalled();
    else expect(JSON.parse(provider.mock.calls[0][1])).toMatchObject({
      oggi: '2025-12-01', fuso: 'Europe/Rome', comando: text,
    });
  });

  it('candidati informativi e omonimi mai risolti arbitrariamente', async () => {
    const provider = vi.fn().mockResolvedValue(reservation({ product: croissant }));
    const ambiguous = [...catalog, { id: 'other', name: 'Croissant' }];
    expect(await extractReservation('Una croisant per domani', ambiguous, now, provider)).toEqual(question('unknownProduct'));
    expect(JSON.parse(provider.mock.calls[0][1]).candidati).toContain('Croissant');
  });

  it('ignora confidenza alta su un frammento di prodotto inventato', async () => {
    const provider = vi.fn().mockResolvedValue(reservation());
    expect(await extractReservation('Una cosa per domani', catalog, now, provider)).toEqual(question('product'));
  });

  it('se il provider fallisce o viola il contratto, non propone', async () => {
    const provider = vi.fn().mockRejectedValueOnce(new Error('rete')).mockResolvedValue({ intent: 'prenotazione' });
    for (let attempt = 0; attempt < 2; attempt++) {
      expect(await extractReservation('Una Sacher per domani', catalog, now, provider)).toEqual(question('unavailable'));
    }
  });
});

describe('M1T · contratto e proposta', () => {
  it('vincola intento, unità, quantità, frammento, confidenza e campo orario', () => {
    expect(extractionSchema.safeParse(reservation()).success).toBe(true);
    for (const invalid of [
      { intent: 'inventario' },
      { product: field('Sacher', '') },
      { quantity: field({ amount: 2, unit: 'bancali' }, 'due bancali') },
      { quantity: weight(Number.NaN, 'nan') },
      { quantity: weight(-2, 'meno due kg') },
      { product: { ...field('Sacher', 'Sacher'), confidence: 'assoluta' } },
      { slot: field({ time: '15:30', preference: 'pomeriggio' }, 'pomeriggio') },
    ]) {
      expect(extractionSchema.safeParse({ ...reservation(), ...invalid }).success).toBe(false);
    }
  });

  it('ripete valori esatti e qualifica i campi non disponibili', () => {
    const data = {
      product: catalog[0], quantity: { amount: 1.5, unit: 'kg' as const },
      date: '2025-12-06', slot: afternoon, servings: null,
    };
    expect(renderProposal(data)).toContain('Prodotto: Sacher\nQuantità: 1,5 kg\nData di ritiro: sabato 6 dicembre 2025');
    expect(renderProposal(data)).toContain('Preferenza: pomeriggio (orario da concordare)');
    expect(renderProposal(data)).not.toContain('Ora di ritiro:');
    expect(renderProposal({}).match(/Da verificare/gu)).toHaveLength(3);
    expect(dryRunPayload('org', data)).toEqual({
      organizationId: 'org', recipeId: 'recipe-sacher', quantity: 1.5, unit: 'kg',
      pickupDate: '2025-12-06', pickupTime: null, pickupPreference: 'pomeriggio', servings: null,
    });
  });
});
