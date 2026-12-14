import { describe, expect, it } from 'vitest';
import {
  amountText, answerOf, calcText, doseOutputText, fitText, headlineText, incomingText, limitsText, pieceName, resolveLines, simulate, yieldQuestion,
  type SimLine, type SimRecipe, type SimRequest, type SimWorld,
} from '../simulation';

const burro = { id: 'burro', name: 'Burro', unit: 'kg' as const };
const farina = { id: 'farina', name: 'Farina 00', unit: 'kg' as const };
const zucchero = { id: 'zucchero', name: 'Zucchero', unit: 'kg' as const };

const brioche = (piecesPerBatch: number | null = 20): SimRecipe => ({
  id: 'brioche', name: 'Brioche', piecesPerBatch, portionsPerBatch: 20,
  ingredients: [
    { quantity: 300, unit: 'g', product: burro },
    { quantity: 0.5, unit: 'kg', product: farina },
    { quantity: 0.08, unit: 'kg', product: zucchero },
  ],
});
const crostata: SimRecipe = {
  id: 'crostata', name: 'Crostata', piecesPerBatch: 1, portionsPerBatch: 8,
  ingredients: [
    { quantity: 250, unit: 'g', product: burro },
    { quantity: 0.4, unit: 'kg', product: farina },
    { quantity: 0.2, unit: 'kg', product: zucchero },
  ],
};
const torta: SimRecipe = { id: 'torta', name: 'Torta della nonna', piecesPerBatch: null, portionsPerBatch: 10, ingredients: [{ quantity: 100, unit: 'g', product: burro }] };

const TOMORROW = '2026-12-08';
const day = (iso: string) => (iso === TOMORROW ? 'domani, martedì 8 dicembre' : iso === '2026-12-07' ? 'oggi, lunedì 7 dicembre' : iso);

function world(over: Partial<SimWorld> = {}): SimWorld {
  return {
    date: TOMORROW,
    recipes: [brioche(), crostata, torta],
    stock: { burro: 1.4, farina: 50, zucchero: 20 },
    incoming: [{ ingredientId: 'burro', orderId: 'o1', quantity: 2, expectedDate: TOMORROW, supplierName: 'Fornitore domani' }],
    unconfirmedIncoming: [],
    committed: {},
    plan: null,
    ...over,
  };
}
const ask = (crostate: number, extra: Partial<SimRequest> = {}): SimRequest[] => [
  { recipeId: 'brioche', pieces: 60, batches: null, ...extra },
  { recipeId: 'crostata', pieces: crostate, batches: null },
];
function linesOf(w: SimWorld, requests: SimRequest[], mode: 'add' | 'replace' | null = null): SimLine[] {
  const r = resolveLines(w, requests, mode);
  if (r.kind !== 'lines') throw new Error(`atteso lines, avuto ${r.kind}`);
  return r.lines;
}

describe('simulazione del caso «60 brioche e 3 crostate»', () => {
  it('fabbisogno congiunto 1,65 kg di burro, ne mancano 250 g', () => {
    const w = world();
    const result = simulate(w, linesOf(w, ask(3)));
    const b = result.needs.find((n) => n.ingredientId === 'burro')!;
    expect(result.lines.map((l) => [l.recipeId, l.batches])).toEqual([['brioche', 3], ['crostata', 3]]);
    expect(b.required).toBeCloseTo(1.65, 9);
    expect(b.shortage).toBeCloseTo(0.25, 9);
    expect(b.status).toBe('short');
    expect(result.verdict).toBe('short');
    expect(headlineText(result)).toBe('Per 60 brioche e 3 crostate mancano 250 g di burro');
  });

  it('tenendo le brioche ci stanno 2 crostate: 1,4 − 0,9 non perde la seconda per un float', () => {
    const w = world();
    const result = simulate(w, linesOf(w, ask(3)));
    expect(result.fit).toMatchObject({ recipeId: 'crostata', maxBatches: 2, maxPieces: 2, batches: 3, limitedBy: ['Burro'] });
    expect(fitText(result)).toBe('Tenendo 60 brioche, con il saldo attuale di burro ci stanno 2 crostate.');
  });

  it('la consegna attesa domani è detta a parte e non entra nel saldo', () => {
    const w = world();
    const result = simulate(w, linesOf(w, ask(3)));
    expect(result.needs.find((n) => n.ingredientId === 'burro')!.stock).toBe(1.4);
    expect(incomingText(result, day)).toEqual([
      'In arrivo: 2 kg di burro, consegna attesa domani, martedì 8 dicembre da Fornitore domani (ordine inviato, non ancora ricevuto): non lo conto finché non lo ricevi.',
    ]);
  });

  it('con 2 crostate il burro basta, ma va a zero: la risposta lo dice', () => {
    const w = world();
    const result = simulate(w, linesOf(w, ask(2)));
    expect(result.verdict).toBe('covered');
    expect(result.fit).toBeNull();
    expect(headlineText(result)).toBe('Per 60 brioche e 2 crostate gli ingredienti bastano, ma di burro non resta nulla: servono 1,4 kg e ne hai 1,4 kg');
  });

  it('il calcolo mostra dosi, somma per ricetta e saldo, poi arrivi e limiti', () => {
    const w = world();
    const calc = calcText(simulate(w, linesOf(w, ask(3))), day);
    expect(calc[0]).toBe('Calcolo per domani, martedì 8 dicembre:');
    expect(calc).toContain('• Brioche: 60 brioche = 3 dosi da 20');
    expect(calc).toContain('• Crostata: 3 crostate = 3 dosi da 1 (24 porzioni)');
    expect(calc).toContain('Burro: 3 dosi × 300 g + 3 dosi × 250 g = 1,65 kg; in magazzino 1,4 kg → mancano 250 g');
    expect(calc).toContain('Farina 00: 3 dosi × 500 g + 3 dosi × 400 g = 2,7 kg; in magazzino 50 kg: basta');
    expect(calc.at(-1)).toBe('Conto gli ingredienti: forno, personale e orari non li verifico.');
  });

  it('pezzi non multipli della resa: dosi per eccesso e pezzi che escono', () => {
    const w = world();
    const result = simulate(w, linesOf(w, [{ recipeId: 'brioche', pieces: 50, batches: null }]));
    expect(result.lines[0]).toMatchObject({ batches: 3, pieces: 50, madePieces: 60 });
    expect(calcText(result, day)).toContain('• Brioche: 50 brioche = 3 dosi da 20 → ne escono 60');
  });

  it('la stessa ricetta detta due volte si somma', () => {
    const w = world();
    const lines = linesOf(w, [{ recipeId: 'crostata', pieces: 1, batches: null }, { recipeId: 'crostata', pieces: 2, batches: null }]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ batches: 3, pieces: 3 });
  });
});

describe('resa mancante', () => {
  it('chiede SOLO la resa della ricetta in pezzi che non ce l’ha, con la domanda giusta', () => {
    const w = world({ recipes: [brioche(null), crostata] });
    expect(resolveLines(w, ask(3), null)).toEqual({ kind: 'missing_yield', recipeId: 'brioche', recipeName: 'Brioche', index: 0 });
    expect(yieldQuestion('Brioche')).toBe('Quante brioche ottieni da una dose?');
    expect(yieldQuestion('Cornetto')).toBe('Quanti cornetti ottieni da una dose?');
  });

  it('la resa di simulazione dà lo stesso risultato e resta dichiarata come tale', () => {
    const w = world({ recipes: [brioche(null), crostata] });
    const result = simulate(w, linesOf(w, ask(3, { yieldOverride: 20 })));
    expect(result.lines[0]).toMatchObject({ batches: 3, piecesPerBatch: 20, yieldSource: 'simulation' });
    expect(headlineText(result)).toBe('Per 60 brioche e 3 crostate mancano 250 g di burro');
    expect(limitsText(result, day)).toContain('Resa di Brioche solo per questa simulazione: 20 per dose. La ricetta non cambia.');
  });

  it('in dosi la resa non serve', () => {
    const w = world({ recipes: [brioche(null), crostata] });
    const lines = linesOf(w, [{ recipeId: 'brioche', pieces: null, batches: 3 }]);
    expect(lines[0]).toMatchObject({ batches: 3, pieces: null, madePieces: null, yieldSource: null });
  });
});

describe('piano del giorno già presente', () => {
  const plan = { id: 'p1', status: 'draft' as const, updatedAt: '2026-12-07T08:00:00Z', items: [{ recipeId: 'brioche', batchCount: 1 }, { recipeId: 'torta', batchCount: 1 }] };

  it('senza decisione chiede se sommare o sostituire', () => {
    expect(resolveLines(world({ plan }), ask(3), null)).toMatchObject({ kind: 'needs_mode', plan: { id: 'p1' } });
  });

  it('sostituire: le dosi dette prendono il posto di quelle del piano, le altre righe restano', () => {
    const w = world({ plan });
    const lines = linesOf(w, ask(3), 'replace');
    expect(lines.map((l) => [l.recipeId, l.batches, l.before, l.untouched])).toEqual([
      ['brioche', 3, 1, false], ['torta', 1, 1, true], ['crostata', 3, null, false],
    ]);
    const result = simulate(w, lines);
    expect(result.needs.find((n) => n.ingredientId === 'burro')!.required).toBeCloseTo(1.75, 9);
    expect(headlineText(result)).toBe('Per 60 brioche, 1 dose di Torta della nonna e 3 crostate mancano 350 g di burro');
  });

  it('sommare: dosi assolute (piano + richiesta), lette per i pezzi che escono', () => {
    const w = world({ plan });
    const lines = linesOf(w, ask(3), 'add');
    expect(lines[0]).toMatchObject({ recipeId: 'brioche', batches: 4, before: 1, pieces: 80, madePieces: 80 });
  });

  it('un piano già in corso non si riscrive', () => {
    expect(resolveLines(world({ plan: { ...plan, status: 'in_progress' } }), ask(3), 'replace')).toMatchObject({ kind: 'plan_locked' });
  });

  it('il suggerimento non riduce mai una riga che la persona non ha nominato', () => {
    const w = world({ plan });
    const result = simulate(w, linesOf(w, ask(3), 'replace'));
    expect(result.fit?.recipeId).toBe('crostata');
  });
});

describe('limiti al punto di decisione', () => {
  it('un saldo mai registrato resta sconosciuto, non zero', () => {
    const w = world({ stock: { burro: 3, farina: 50 } });
    const result = simulate(w, linesOf(w, ask(2)));
    expect(result.needs.find((n) => n.ingredientId === 'zucchero')).toMatchObject({ status: 'unknown', stock: null, shortage: 0 });
    expect(result.verdict).toBe('unknown');
    expect(headlineText(result)).toBe('Per 60 brioche e 2 crostate non posso dirlo per intero: manca un saldo utilizzabile di zucchero');
    expect(limitsText(result, day)[0]).toBe('Non so quanto zucchero hai: il saldo non è mai stato registrato.');
  });

  it('un piano di oggi non ancora sfornato usa prima lo stesso burro: la prima risposta lo dice con le quantità', () => {
    const w = world({ committed: { burro: { before: { quantity: 0.3, dates: ['2026-12-07'] }, after: { quantity: 0, dates: [] } } } });
    const result = simulate(w, linesOf(w, ask(2)));
    // Senza il piano di oggi 60 brioche e 2 crostate stanno esattamente in 1,4 kg; con i suoi 300 g ne mancano 300.
    expect(result.verdict).toBe('short');
    expect(headlineText(result, day)).toBe('Per 60 brioche e 2 crostate mancano 300 g di burro, contando i 300 g che userà prima il piano di oggi, lunedì 7 dicembre (senza quel piano basterebbe)');
  });

  it('nessuna crostata ci sta: lo dice senza inventare numeri', () => {
    const w = world({ stock: { burro: 0.9, farina: 50, zucchero: 20 } });
    const result = simulate(w, linesOf(w, ask(3)));
    expect(result.fit).toMatchObject({ maxBatches: 0 });
    expect(fitText(result)).toBe('Tenendo 60 brioche, con il saldo attuale di burro crostate non ci stanno.');
  });
});

describe('parole', () => {
  it('quantità per intero, in grammi sotto il chilo', () => {
    expect(amountText(0.25, 'kg')).toBe('250 g');
    expect(amountText(1.65, 'kg')).toBe('1,65 kg');
    expect(amountText(0.0004, 'kg')).toBe('0,4 g');
    expect(amountText(0.15000000000000002, 'kg')).toBe('150 g');
    expect(amountText(0.5, 'l')).toBe('500 ml');
    expect(amountText(3, 'pz')).toBe('3 pz');
  });

  it('plurali dei prodotti', () => {
    expect(pieceName('Crostata', 3)).toBe('crostate');
    expect(pieceName('Crostata', 1)).toBe('crostata');
    expect(pieceName('Cornetto', 2)).toBe('cornetti');
    expect(pieceName('Brioche', 60)).toBe('brioche');
    expect(pieceName('Focaccia', 2)).toBe('focacce');
    expect(pieceName('Torta della nonna', 2)).toBe('torte della nonna');
    expect(pieceName('Pesca', 2)).toBe('pesche');
  });
});

// ── Punto 1 del turno: una risposta «gli ingredienti bastano» affidabile ─────────────────────────────

const crostataVuota: SimRecipe = { ...crostata, ingredients: [] };

describe('ricetta senza ingredienti registrati', () => {
  it('calcola la parte nota, nomina la ricetta incompleta e dice che la copertura è indeterminata', () => {
    const w = world({ recipes: [brioche(), crostataVuota, torta] });
    const result = simulate(w, linesOf(w, ask(3)));
    expect(result.verdict).toBe('unknown');
    expect(result.incomplete).toEqual([{ recipeId: 'crostata', recipeName: 'Crostata' }]);
    const answer = answerOf(result, day);
    expect(answer.headline).toBe('Per 60 brioche e 3 crostate non posso dire se gli ingredienti bastano: la ricetta Crostata non ha ingredienti registrati');
    expect(answer.first).toContain('Per la parte nota, 60 brioche, gli ingredienti bastano; di burro restano 500 g.');
    expect(answer.complete).toEqual([{ recipeId: 'crostata', recipeName: 'Crostata' }]);
  });

  it('con una mancanza certa mostra entrambe', () => {
    const w = world({ recipes: [brioche(), crostataVuota, torta], stock: { burro: 0.8, farina: 50, zucchero: 20 } });
    const result = simulate(w, linesOf(w, ask(3)));
    expect(result.verdict).toBe('short');
    expect(headlineText(result, day)).toBe('Per 60 brioche e 3 crostate mancano 100 g di burro, e forse altro: la ricetta Crostata non ha ingredienti registrati');
  });
});

describe('pezzi sommati prima di arrotondare alle dosi', () => {
  it('due righe da 10 pezzi della stessa ricetta fanno una dose: con 1,4 kg restano 1,1 kg', () => {
    const w = world();
    const result = simulate(w, linesOf(w, [{ recipeId: 'brioche', pieces: 10, batches: null }, { recipeId: 'brioche', pieces: 10, batches: null }]));
    expect(result.lines).toHaveLength(1);
    expect(result.lines[0]).toMatchObject({ batches: 1, pieces: 20, madePieces: 20 });
    expect(result.needs.find((n) => n.ingredientId === 'burro')!.required).toBeCloseTo(0.3, 9);
    expect(headlineText(result, day)).toBe('Per 20 brioche gli ingredienti bastano; di burro restano 1,1 kg');
  });

  it('una dose e 10 pezzi: la dose chiesta resta, i pezzi si aggiungono (30 pezzi, 2 dosi)', () => {
    const w = world();
    const [line] = linesOf(w, [{ recipeId: 'brioche', pieces: null, batches: 1 }, { recipeId: 'brioche', pieces: 10, batches: null }]);
    expect(line).toMatchObject({ batches: 2, pieces: 30, madePieces: 40 });
  });

  it('le dosi chieste esplicitamente non si riducono mai', () => {
    const w = world();
    const [line] = linesOf(w, [{ recipeId: 'brioche', pieces: null, batches: 2 }, { recipeId: 'brioche', pieces: 10, batches: null }]);
    expect(line).toMatchObject({ batches: 3, pieces: 50, madePieces: 60 });
  });

  it('aggiunti a un piano esistente: le dosi del piano restano, i pezzi nuovi diventano dosi intere', () => {
    const w = world({ plan: { id: 'p1', status: 'draft', updatedAt: 'x', items: [{ recipeId: 'brioche', batchCount: 1 }] } });
    const ten = [{ recipeId: 'brioche', pieces: 10, batches: null }, { recipeId: 'brioche', pieces: 5, batches: null }];
    expect(linesOf(w, ten, 'add')[0]).toMatchObject({ batches: 2, before: 1 });
    expect(linesOf(w, ten, 'replace')[0]).toMatchObject({ batches: 1, before: 1, pieces: 15 });
  });
});

describe('pezzi, porzioni e dosi', () => {
  it('una crostata da 8 porzioni con resa di una torta si legge come una torta', () => {
    const w = world();
    const [b, c] = linesOf(w, [{ recipeId: 'brioche', pieces: null, batches: 3 }, { recipeId: 'crostata', pieces: null, batches: 3 }]);
    expect(doseOutputText(c)).toBe('3 dosi → 3 crostate (24 porzioni)');
    expect(doseOutputText(b)).toBe('3 dosi → 60 brioche');
    const [t] = linesOf(w, [{ recipeId: 'torta', pieces: null, batches: 3 }]);
    expect(doseOutputText(t)).toBe('3 dosi (30 porzioni)');
  });

  it('il calcolo dice pezzi e porzioni della crostata, non porzioni come pezzi', () => {
    const w = world();
    const result = simulate(w, linesOf(w, ask(3)));
    expect(calcText(result, day)).toContain('• Crostata: 3 crostate = 3 dosi da 1 (24 porzioni)');
  });
});

describe('altri piani aperti e lotti', () => {
  it('piano di oggi sullo stesso burro: nella prima risposta, con le quantità, senza contare due volte il giorno simulato', () => {
    const w = world({ committed: { burro: { before: { quantity: 0.6, dates: ['2026-12-07'] }, after: { quantity: 0, dates: [] } } } });
    const result = simulate(w, linesOf(w, ask(3)));
    const b = result.needs.find((n) => n.ingredientId === 'burro')!;
    expect(b.shortage).toBeCloseTo(0.85, 9);
    expect(b.shortageWithoutOthers).toBeCloseTo(0.25, 9);
    expect(headlineText(result, day)).toBe('Per 60 brioche e 3 crostate mancano 850 g di burro, contando i 600 g che userà prima il piano di oggi, lunedì 7 dicembre (senza quel piano ne mancherebbero 250 g)');
    // Il suggerimento parte da ciò che resta davvero: 800 g non bastano nemmeno alle 60 brioche.
    expect(result.fit).toMatchObject({ recipeId: 'crostata', maxBatches: 0 });
  });

  it('un piano dopo il giorno simulato resterebbe scoperto: detto subito dopo la risposta', () => {
    const w = world({ committed: { burro: { before: { quantity: 0, dates: [] }, after: { quantity: 0.5, dates: ['2026-12-10'] } } } });
    const result = simulate(w, linesOf(w, ask(2)));
    expect(result.verdict).toBe('covered');
    expect(answerOf(result, (iso) => (iso === '2026-12-10' ? 'giovedì 10 dicembre' : day(iso))).first)
      .toContain('Dopo, il piano di giovedì 10 dicembre resterebbe senza 500 g di burro.');
  });

  it('la quota scaduta cambia il verdetto, la proposta e la spiegazione, anche se il saldo lordo basterebbe', () => {
    const w = world({ expired: { burro: 0.2 } });
    const result = simulate(w, linesOf(w, ask(2)));
    const answer = answerOf(result, day);
    expect(result.verdict).toBe('short');
    expect(answer.headline).toBe('Per 60 brioche e 2 crostate mancano 200 g di burro');
    expect(answer.first).toContain('Di burro servono 1,4 kg. Puoi usarne 1,2 kg. Ho escluso 200 g con scadenza prima di domani, martedì 8 dicembre.');
    expect(result.fit).toMatchObject({ recipeId: 'crostata', maxBatches: 1 });
    expect(calcText(result, day).join('\n')).toContain('1,4 kg registrati, meno 200 g per scadenza → disponibili 1,2 kg → mancano 200 g');
  });
});
