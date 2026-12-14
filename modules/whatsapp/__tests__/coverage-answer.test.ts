// La risposta di `production.coverage`: che cosa dice e che cosa NON dice. Il calcolo è quello vero
// (modules/production/coverage.ts); finto è solo il servizio che legge ricette e saldi.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { recipeCoverage, sharedStock, type CoverageRecipe } from '@/modules/production/coverage';

vi.mock('server-only', () => ({}));
const getRecipeCoverage = vi.fn();
vi.mock('@/modules/production/service', () => ({ getRecipeCoverage: (...args: unknown[]) => getRecipeCoverage(...args) }));

import { COVERAGE_BASIS, coverage } from '../handlers/coverage';
import type { ActionContext } from '../contract';
import { CATALOG, TODAY } from './fixtures';

const ctx: ActionContext = { today: TODAY, now: new Date(`${TODAY}T08:00:00Z`), userId: 'u', organizationId: 'o', catalog: CATALOG, source: null, requestKey: '00000000-0000-4000-8000-000000000000' };
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const farina = { id: 'farina', name: 'Farina 00', unit: 'kg' as const };
const burro = { id: 'burro', name: 'Burro', unit: 'kg' as const };
const uova = { id: 'uova', name: 'Uova', unit: 'pz' as const };
const brioche: CoverageRecipe = { id: id(1), name: 'Brioche', ingredients: [{ quantity: 1, unit: 'kg', product: farina }, { quantity: 500, unit: 'g', product: burro }] };
const crostata: CoverageRecipe = { id: id(2), name: 'Crostata', ingredients: [{ quantity: 400, unit: 'g', product: farina }, { quantity: 250, unit: 'g', product: burro }, { quantity: 3, unit: 'pz', product: uova }] };

function serve(recipes: CoverageRecipe[], stock: Record<string, number>) {
  const stockById = new Map(Object.entries(stock));
  getRecipeCoverage.mockImplementation(async (raw: { items?: { recipeId: string; batches: number }[] } = {}) => {
    const evaluated = raw.items
      ? raw.items.flatMap((i) => { const r = recipes.find((x) => x.id === i.recipeId); return r ? [recipeCoverage(r, i.batches, stockById)] : []; })
      : recipes.map((r) => recipeCoverage(r, 1, stockById));
    return { recipes: evaluated, notFound: (raw.items ?? []).filter((i) => !recipes.some((r) => r.id === i.recipeId)).map((i) => i.recipeId), shared: sharedStock(evaluated) };
  });
}
const answer = async (payload: Parameters<typeof coverage.answer>[0]) => (await coverage.answer(coverage.schema.parse(payload) as never, ctx)).join('\n');

beforeEach(() => { getRecipeCoverage.mockReset(); });

describe('pesata sulla distinta', () => {
  it('scala ogni ingrediente anche se il saldo è ignoto', async () => {
    serve([brioche], {});
    const text = await answer({ items: [{ recipeId: brioche.id, batches: 3.5 }], weighing: 'recipe' });
    expect(text).toContain('pesata per 3,5 dosi');
    expect(text).toContain('Farina 00 · 3,5 kg');
    expect(text).toContain('Burro · 1,75 kg');
    expect(text).not.toContain('bastano');
  });
  it('converte i pesi su richiesta e conserva i pezzi', async () => {
    serve([crostata], {});
    const text = await answer({ items: [{ recipeId: crostata.id, batches: 2 }], weighing: 'g' });
    expect(text).toContain('Farina 00 · 800 g');
    expect(text).toContain('Uova · 6 pz');
  });
});

describe('risposta: elenco delle ricette', () => {
  it('due ricette coperte una per una che insieme NON ci stanno: lo dice', async () => {
    serve([brioche, crostata], { farina: 10, burro: 0.6, uova: 12 });
    const out = await answer({});
    expect(out).toMatch(/Puoi fare 2 ricette su 2:/);
    expect(out).toMatch(/Le valuto una per volta: Brioche, Crostata usano le stesse scorte \(Burro, Farina 00\)\. Tutte insieme non ci stanno: Burro non basta per farle tutte\./);
    expect(out).toContain(COVERAGE_BASIS);
  });

  it('scorte in comune che bastano per tutte: lo dice senza allarmare', async () => {
    serve([brioche, crostata], { farina: 10, burro: 5, uova: 12 });
    expect(await answer({})).toMatch(/Per una dose di ciascuna le scorte in comune bastano\./);
  });

  it('nessuna ricetta attiva: lo dichiara, senza numeri inventati', async () => {
    serve([], {});
    const out = await answer({});
    expect(out).toMatch(/Non ci sono ricette attive/);
    expect(out).not.toContain(COVERAGE_BASIS);
  });

  it('una sola ricetta attiva, senza il saldo di un ingrediente: «non posso dirlo», non «non bastano»', async () => {
    serve([crostata], { farina: 10, burro: 5 });
    const out = await answer({});
    expect(out.split('\n')[0]).toBe('❓ Non posso dirlo: alla tua unica ricetta mancano dei dati.');
    expect(out).not.toMatch(/non risultano gli ingredienti|non bastano/i);
    expect(out).toMatch(/Non riesco a valutare: Crostata \(manca il saldo di Uova\)\./);
    expect(out).toMatch(/«che cosa mi manca per crostata\?»/);
  });

  // Nessuna ricetta coperta: la prima frase separa gli stati già calcolati, `short` (un ingrediente non basta di
  // sicuro) da `undetermined`/`incomplete` (manca un dato). Le spiegazioni che seguono restano le stesse.
  describe('nessuna ricetta coperta: la prima frase dice se mancano ingredienti o dati', () => {
    const senzaRighe: CoverageRecipe = { id: id(6), name: 'Sfoglia', ingredients: [] };

    it('tutte valutabili e scoperte: «per nessuna … ci sono gli ingredienti»', async () => {
      serve([brioche, crostata], { farina: 0.1, burro: 0.1, uova: 12 });
      const out = await answer({});
      expect(out.split('\n')[0]).toBe('❌ Non hai gli ingredienti per una dose di nessuna delle 2 ricette.');
      expect(out).toMatch(/Non bastano per: Brioche \(mancano Farina 00, Burro\), Crostata \(mancano Farina 00, Burro\)\./);
      expect(out).not.toMatch(/Non riesco a valutare|non posso dirlo|mancano dei dati/);
      expect(out).toContain(COVERAGE_BASIS);
    });

    it('alcune scoperte e altre incerte: le due cose già nella prima frase', async () => {
      serve([brioche, crostata], { farina: 10, burro: 0.3 });
      const out = await answer({});
      expect(out.split('\n')[0]).toBe('❌ Nessuna ricetta pronta: per 1 su 2 mancano ingredienti, per l\'altra mancano dei dati.');
      expect(out).toMatch(/Non bastano per: Brioche \(manca Burro\)\./);
      expect(out).toMatch(/Non riesco a valutare: Crostata \(manca il saldo di Uova\)\./);
      expect(out).toMatch(/«che cosa mi manca per brioche\?»/);
      // Con più ricette incerte (anche una senza ingredienti registrati) il conto resta quello degli stati.
      serve([brioche, crostata, senzaRighe], { farina: 10, burro: 0.3 });
      const three = await answer({});
      expect(three.split('\n')[0]).toBe('❌ Nessuna ricetta pronta: per 1 su 3 mancano ingredienti, per le altre 2 mancano dei dati.');
      expect(three).toMatch(/Non riesco a valutare: Crostata \(manca il saldo di Uova\), Sfoglia \(la ricetta non ha ingredienti registrati\)\./);
    });

    it('tutte incerte: nessun «non bastano», si dice che mancano i dati', async () => {
      serve([brioche, crostata], {});
      const out = await answer({});
      expect(out.split('\n')[0]).toBe('❓ Non posso dirlo: a tutte e 2 le ricette mancano dei dati.');
      expect(out).not.toMatch(/Non bastano per|per nessuna delle/);
      expect(out).toMatch(/Non riesco a valutare: Brioche \(mancano i saldi di Burro, Farina 00\), Crostata \(mancano i saldi di Burro, Farina 00, Uova\)\./);
      expect(out).toContain(COVERAGE_BASIS);
      expect(out).toMatch(/«che cosa mi manca per brioche\?»/);
    });
  });

  it('l\'elenco è limitato: una pasticceria con molte ricette non supera un messaggio', async () => {
    const many: CoverageRecipe[] = Array.from({ length: 80 }, (_, i) => ({ id: id(100 + i), name: `Ricetta ${String(i).padStart(2, '0')}`, ingredients: [{ quantity: 1, unit: 'kg' as const, product: { id: `solo-${i}`, name: `Ingrediente ${i}`, unit: 'kg' as const } }] }));
    serve(many, Object.fromEntries(many.slice(0, 45).map((_, i) => [`solo-${i}`, 5])));
    const out = await answer({});
    expect(out).toMatch(/Puoi fare 45 ricette su 80/);
    expect(out).toMatch(/…e altre 35/);
    expect(out).toMatch(/Non riesco a valutare: .* e altre 29\./);
    expect(out.length).toBeLessThan(1200);
  });
});

describe('risposta: una ricetta', () => {
  it('l\'ingrediente chiesto che NON basta sta fra le mancanze, non fra «basta»', async () => {
    serve([brioche], { farina: 10, burro: 0.2 });
    const out = await answer({ items: [{ recipeId: brioche.id, batches: 1 }], ingredientProductIds: [id(9)] });
    expect(out).toMatch(/Brioche, 1 dose: no/);
    expect(out).toMatch(/• Burro: servono 0,5 kg, in magazzino 0,2 kg → mancano 0,3 kg/);
    expect(out).not.toMatch(/: basta\./);
  });

  it('più ricette nello stesso messaggio: una sezione ciascuna, la nota sulle scorte in comune, la base una volta sola', async () => {
    serve([brioche, crostata], { farina: 10, burro: 0.6, uova: 12 });
    const out = await answer({ items: [{ recipeId: brioche.id, batches: 1 }, { recipeId: crostata.id, batches: 1 }] });
    expect(out).toMatch(/Brioche, 1 dose: sì/);
    expect(out).toMatch(/Crostata, 1 dose: sì/);
    expect(out).toMatch(/Tutte insieme non ci stanno: Burro non basta/);
    expect(out.split(COVERAGE_BASIS)).toHaveLength(2);
  });

  it('ricetta non trovata fra le attive: nessun dato, nessuna nota di calcolo', async () => {
    serve([brioche], { farina: 10, burro: 5 });
    const out = await answer({ items: [{ recipeId: id(77), batches: 1 }] });
    expect(out).toBe('Non trovo questa ricetta fra quelle attive della tua pasticceria.');
  });

  it('il servizio riceve solo ricetta e dosi: i campi di sola presentazione non entrano nel calcolo', async () => {
    serve([brioche], { farina: 100, burro: 50 });
    const out = await answer({ items: [{ recipeId: brioche.id, batches: 3, pieces: 50, piecesPerBatch: 20 }] });
    expect(getRecipeCoverage).toHaveBeenCalledWith({ items: [{ recipeId: brioche.id, batches: 3 }] });
    expect(out).toMatch(/Brioche, 50 pezzi = 3 dosi da 20: sì/);
  });

  it('un errore del servizio esce com\'è: è il motore a dichiararlo, la risposta non lo trasforma in un elenco vuoto', async () => {
    getRecipeCoverage.mockRejectedValue(new Error('socket hang up'));
    await expect(answer({})).rejects.toThrow('socket hang up');
    await expect(answer({ items: [{ recipeId: brioche.id, batches: 1 }] })).rejects.toThrow('socket hang up');
  });

  it('lo schema è chiuso e limitato', () => {
    expect(coverage.schema.safeParse({ items: [] }).success).toBe(false);
    expect(coverage.schema.safeParse({ items: Array.from({ length: 6 }, (_, i) => ({ recipeId: id(i), batches: 1 })) }).success).toBe(false);
    expect(coverage.schema.safeParse({ items: [{ recipeId: id(1), batches: 1000 }] }).success).toBe(false);
    expect(coverage.schema.safeParse({ items: [{ recipeId: 'crostata', batches: 1 }] }).success).toBe(false);
    expect(coverage.schema.safeParse({ items: [{ recipeId: id(1), batches: 1, organizationId: id(2) }] }).success).toBe(false);
    expect(coverage.schema.safeParse({ table: 'inventory_levels' }).success).toBe(false);
    expect(coverage.kind).toBe('read');
    expect(coverage.roles).toEqual(['owner', 'baker', 'viewer']);
  });
});

// Scorte in kg e dosi in grammi: il calcolo resta a precisione piena e si arrotonda solo il testo, con i decimali
// che servono perché una mancanza positiva non si legga «0 kg» e fabbisogno, saldo e mancanza tornino.
describe('risposta: scorte in kg e dosi in grammi', () => {
  const vaniglia = { id: id(50), name: 'Vaniglia Bourbon', unit: 'kg' as const };
  const glassa: CoverageRecipe = { id: id(3), name: 'Glassa', ingredients: [{ quantity: 0.4, unit: 'g', product: vaniglia }] };
  const frollini: CoverageRecipe = { id: id(4), name: 'Frollini', ingredients: [{ quantity: 1.4, unit: 'g', product: vaniglia }] };

  it('0,4 g per dose e saldo zero: scoperta, e la mancanza si legge', async () => {
    serve([glassa], { [vaniglia.id]: 0 });
    const one = await answer({ items: [{ recipeId: glassa.id, batches: 1 }] });
    expect(one).toMatch(/^Glassa, 1 dose: no, secondo le giacenze registrate gli ingredienti non bastano\.$/m);
    expect(one).toContain('• Vaniglia Bourbon: servono 0,0004 kg, in magazzino 0 kg → mancano 0,0004 kg');
    const all = await answer({});
    expect(all).toMatch(/Non hai gli ingredienti per una dose della tua unica ricetta\./);
    expect(all).toMatch(/Non bastano per: Glassa \(manca Vaniglia Bourbon\)\./);
    // Senza saldo registrato il fabbisogno si legge lo stesso.
    serve([glassa], {});
    expect(await answer({ items: [{ recipeId: glassa.id, batches: 1 }] })).toContain('• Vaniglia Bourbon: servono 0,0004 kg, ma non c\'è un saldo registrato');
  });

  it('2 g a magazzino e 1,4 g per dose: una dose sì, il massimo è una; due dosi no, con i numeri che tornano', async () => {
    serve([frollini], { [vaniglia.id]: 0.002 });
    const all = await answer({});
    expect(all).toMatch(/^• Frollini$/m);
    expect(all).not.toMatch(/fino a/);
    const one = await answer({ items: [{ recipeId: frollini.id, batches: 1 }], ingredientProductIds: [vaniglia.id] });
    expect(one).toMatch(/^Frollini, 1 dose: sì, secondo le giacenze registrate gli ingredienti bastano\.$/m);
    expect(one).toContain('Vaniglia Bourbon: servono 0,0014 kg, in magazzino 0,002 kg: basta.');
    const two = await answer({ items: [{ recipeId: frollini.id, batches: 2 }] });
    expect(two).toMatch(/^Frollini, 2 dosi: no, secondo le giacenze registrate gli ingredienti non bastano\. Bastano per 1 dose\.$/m);
    expect(two).toContain('• Vaniglia Bourbon: servono 0,0028 kg, in magazzino 0,002 kg → mancano 0,0008 kg');
  });

  it('due ricette sugli stessi 2 g: coperte una per una, insieme no', async () => {
    serve([frollini, { ...frollini, id: id(5), name: 'Biscotti' }], { [vaniglia.id]: 0.002 });
    expect(await answer({})).toMatch(/Tutte insieme non ci stanno: Vaniglia Bourbon non basta per farle tutte\./);
  });

  it('saldo negativo piccolo: si legge negativo, mai «-0 kg»; i numeri di sempre non cambiano', async () => {
    serve([frollini], { [vaniglia.id]: -0.0004 });
    const out = await answer({ items: [{ recipeId: frollini.id, batches: 1 }] });
    expect(out).toContain('• Vaniglia Bourbon: servono 0,0014 kg; il saldo è negativo (-0,0004 kg, da verificare) e lo conto come zero → mancano 0,0014 kg');
    expect(out).not.toMatch(/-0 kg/);
    // 0,75 − 0,6 in virgola mobile è 0,15000000000000002: nel testo resta 0,15.
    serve([brioche], { farina: 10, burro: 0.6 });
    expect(await answer({ items: [{ recipeId: brioche.id, batches: 3 }] })).toContain('• Burro: servono 1,5 kg, in magazzino 0,6 kg → mancano 0,9 kg');
  });
});
