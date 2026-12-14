import { describe, expect, it } from 'vitest';
import { buildFrame } from '../frames';
import { answerPending, interpret, preserveOriginal } from '../interpret';
import { CTX, TODAY } from './fixtures';

const pan = { id: 'pan', name: 'Pan Brioche', basePortions: 12, piecesPerBatch: null };
const ctx = { ...CTX, catalog: { ...CTX.catalog, recipes: [pan] } };
const text = 'Per il piano di oggi voglio fare 3 brioche';

describe('Nome incompleto nel piano', () => {
  it.each([text, 'piano di oggi 3 brioche', 'facciamo tre brioche', 'Vorrei preparare 3 brioche per il piano di oggi, grazie'])('«%s» chiede il nome e l’unità insieme', message => {
    const [out] = interpret(message, ctx);
    if (out.type !== 'choice') throw new Error(JSON.stringify(out));
    expect(preserveOriginal(message, [out])).toBe(true);
    expect(out.question).toContain('Intendi «Pan Brioche»');
    expect(out.question).toContain('oggi');
    expect(out.options).toEqual([
      { label: '3 pezzi', frame: { kind: 'plan', date: TODAY, items: [{ recipeId: 'pan', amount: 3, unit: 'pieces' }] } },
      { label: '3 dosi', frame: { kind: 'plan', date: TODAY, items: [{ recipeId: 'pan', amount: 3, unit: 'batches' }] } },
    ]);
    expect(buildFrame(out.options[0].frame, ctx.catalog, [])).toMatchObject({ type: 'ask' });
    expect(buildFrame(out.options[1].frame, ctx.catalog, [])).toMatchObject({
      type: 'write', draft: { actionId: 'production.plan_set', payload: { planDate: TODAY, items: [{ recipeId: 'pan', batchCount: 3 }] } },
    });
  });

  it('conserva giorno, aggiunta, dose frazionaria e unità già specificata', () => {
    expect(interpret('Aggiungi 1,5 dosi di brioche al piano di domani', ctx)).toMatchObject([{
      type: 'choice', options: [{ label: '1,5 dosi', frame: { date: '2026-12-03', items: [
        { recipeId: 'pan', amount: 1.5, unit: 'batches', planChange: 'add' },
      ] } }],
    }]);
  });

  it('sul sito conserva il giorno della pagina quando manca nel messaggio', () => {
    const [out] = interpret('Facciamo 3 brioche', { ...ctx, defaultDay: '2026-12-05' });
    expect(out).toMatchObject({ type: 'choice', options: [
      { frame: { date: '2026-12-05' } }, { frame: { date: '2026-12-05' } },
    ] });
  });

  it('«3 brioche» basta come risposta alla richiesta dei prodotti del piano di domani', () => {
    const [start] = interpret('Fammi il piano di domani', ctx);
    if (start.type !== 'ask') throw new Error(JSON.stringify(start));
    const manual = answerPending(start.pending, 'Li indico io', ctx);
    if (manual?.type !== 'ask') throw new Error(JSON.stringify(manual));
    const out = answerPending(manual.pending, '3 brioche', ctx);
    expect(out).toMatchObject({ type: 'choice', options: [
      { label: '3 pezzi', frame: { date: '2026-12-03' } }, { label: '3 dosi', frame: { date: '2026-12-03' } },
    ] });
  });

  it('con i pezzi dichiarati propone solo i pezzi, anche quando il nome segue «di»', () => {
    expect(interpret('Per il piano di oggi voglio fare 3 pezzi di brioche', ctx)).toMatchObject([{
      type: 'choice', options: [{ label: '3 pezzi', frame: { date: TODAY, items: [
        { recipeId: 'pan', amount: 3, unit: 'pieces' },
      ] } }],
    }]);
  });

  it('il chiarimento sul piano non si applica al ricevimento di un prodotto sconosciuto', () => {
    expect(interpret('Sono arrivati 3 pezzi di brioche', ctx)).toMatchObject([{ type: 'unknown', unknownProduct: true }]);
  });

  it('senza un nome univoco non nasconde le altre ricette dietro i primi tre pulsanti', () => {
    const recipes = ['Pan', 'Mini', 'Maxi', 'Baby'].map(id => ({ ...pan, id, name: id + ' Brioche' }));
    expect(interpret(text, { ...ctx, catalog: { ...ctx.catalog, recipes } })).toMatchObject([{
      type: 'unknown', unknownProduct: true, said: expect.stringContaining('nome completo'),
    }]);
  });

  it('con più ricette simili chiede prima il nome, poi l’unità', () => {
    const catalog = { ...ctx.catalog, recipes: [pan, { ...pan, name: 'Mini Brioche', id: 'mini' }] };
    const [out] = interpret(text, { ...ctx, catalog });
    if (out.type !== 'choice') throw new Error(JSON.stringify(out));
    expect(out.options.map(o => o.frame)).toMatchObject([
      { date: TODAY, items: [{ recipeId: 'pan', amount: 3 }] },
      { date: TODAY, items: [{ recipeId: 'mini', amount: 3 }] },
    ]);
    expect(buildFrame(out.options[1].frame, catalog, [])).toMatchObject({ type: 'ask', pending: { field: 'recipe_unit' } });
  });

  it('lascia la precedenza a una corrispondenza esatta', () => {
    const catalog = { ...ctx.catalog, recipes: [pan, CTX.catalog.recipes[0]] };
    expect(interpret(text, { ...ctx, catalog })).toMatchObject([{
      type: 'write', draft: { actionId: 'production.plan_set', payload: { items: [{ recipeId: 'r-brioche', requestedPieces: 3 }] } },
    }]);
  });

  it.each(['brioche senza glutine', 'brioche ripiene', 'babà'])('non inventa una ricetta per «%s»', name => {
    const message = 'piano di oggi 3 ' + name;
    const out = interpret(message, ctx);
    expect(out).toMatchObject([{ type: 'unknown', unknownProduct: true }]);
    expect(preserveOriginal(message, out)).toBe(true);
  });

  it.each(['Mostrami il piano di oggi con 3 brioche', 'Nel piano di oggi ci sono 3 brioche?', 'Nel piano ci sono 3 brioche',
    'Metti nel magazzino 3 brioche', 'Aggiungi alla lista della spesa 3 brioche', 'Aggiungi in totale 3 brioche al piano',
    'Non aggiungere 3 brioche al piano', 'Ho sfornato 3 brioche', '3 brioche', 'Piano di oggi 3 prodotti', 'Per il piano posso fare 3 brioche',
    'Aggiungi 3 brioche e 4 babà al piano'])('«%s» non propone Pan Brioche', message => {
    const out = interpret(message, ctx);
    expect(out.some(o => o.type === 'choice' || (o.type === 'write' && o.frame.kind === 'plan'))).toBe(false);
  });
});
