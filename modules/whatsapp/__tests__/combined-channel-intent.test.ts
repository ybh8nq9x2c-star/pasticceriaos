import { describe, expect, it } from 'vitest';
import { interpret, preserveOriginal } from '../interpret';
import { CTX } from './fixtures';

const recipe = (name: string) => ({ ...CTX.catalog.recipes[0], name, id: name });
const catalog = {
  ...CTX.catalog,
  recipes: [...CTX.catalog.recipes, ...['Pan Brioche', 'Crema al limone', 'Crema Catalana', 'Crema diplomatica', 'Ciambelle'].map(recipe)],
  ingredients: [...CTX.catalog.ingredients, { ...CTX.catalog.ingredients[1], name: 'Farina Manitoba', id: 'manitoba' }],
};
const run = (text: string) => interpret(text, { ...CTX, catalog });
const read = (actionId: string, payload = {}) => ({ type: 'read', draft: { actionId, payload } });

describe('conteggio a banco e scarto parziale', () => {
  it.each([
    'Scarto due delle sei ciambelle e salvo il resto per domani',
    'Ho contato 6 ciambelle, scarto solo le 2 rovinate',
    'Ho contato 6 ciambelle, ne butto 2',
  ])('«%s» toglie solo lo scarto dichiarato', text => {
    const results = run(text);
    expect(results).toMatchObject([{ type: 'write', draft: { actionId: 'counter.close', payload: {
      nothingLeft: false, lines: [{ recipeId: 'Ciambelle', counted: 6, waste: 2 }],
    } } }]);
    expect(preserveOriginal(text, results)).toBe(true);
  });

  it.each(['Ho contato zero ciambelle al banco', 'In registro ci sono 6 ciambelle ma al banco ne conto 0'])(
    '«%s» riguarda solo le ciambelle', text => {
      expect(run(text)).toMatchObject([{ type: 'write', draft: { actionId: 'counter.close', payload: {
        nothingLeft: false, lines: [{ recipeId: 'Ciambelle', counted: 0, waste: 0 }],
      } } }]);
    });

  it.each([
    ['Ho contato 6 ciambelle, ne scarto 7', /più scarti/u],
    ['Chiusura, contate 6 ciambelle, ne conservo zero', /quanti ne butti/u],
    ['Sono sempre le 54 brioche di prima. Non registrarle due volte.', /Ultima ricevuta/u],
    ['Dei 10 kg di farina 00 ne avevo 6. Ora me ne danno 7, come carico?', /nuova consegna/u],
  ] as const)('«%s» chiede una verifica senza proporre una scrittura', (text, reply) => {
    const results = run(text);
    expect(results).toMatchObject([{ type: 'unknown', explained: true, said: expect.stringMatching(reply) }]);
    expect(preserveOriginal(text, results)).toBe(true);
  });
});

describe('produzione arretrata', () => {
  it.each([
    'Come recupero una dose che ho dimenticato ieri?',
    'Le 20 brioche di ieri non le ho segnate. Come rimedio?',
    'Ho prodotto una sola dose di brioche ieri, non confermare tutte e tre',
    'La dose di ieri forse l’ho già segnata, non scaricarla di nuovo',
    'Ieri ho già tolto la farina a mano. Come recupero la sfornata senza scalarla ancora?',
    'Fammi vedere il piano di ieri',
  ])('«%s» legge il piano del giorno senza registrare la produzione oggi', text => {
    const results = run(text);
    expect(results).toEqual([read('production.plan_view', { date: '2026-12-01' })]);
    expect(preserveOriginal(text, results)).toBe(true);
  });
  it('un nuovo comando di oggi resta separato dal racconto di ieri', () => {
    const results = run('Lascia perdere ieri. Registra una dose di brioche sfornata oggi, 20 pezzi');
    expect(results.filter(o => o.type === 'write')).toMatchObject([{ draft: { actionId: 'production.quick_produce' } }]);
  });
  it('non attribuisce alla singola ricetta tutti gli scarichi del giorno', () => {
    expect(run('Quanto burro abbiamo scaricato ieri per le brioche?')).toMatchObject([
      { type: 'unknown', explained: true, said: expect.stringContaining('tutte le ricette') },
      read('inventory.movements', { from: '2026-12-01', to: '2026-12-01', kind: 'usage', ingredientProductIds: ['i-burro'] }),
    ]);
    expect(run('Controlla i movimenti di ieri della farina 00')).toMatchObject([
      read('inventory.movements', { from: '2026-12-01', to: '2026-12-01', kind: 'all', ingredientProductIds: ['i-farina'] }),
    ]);
  });
});

describe('richieste senza modifiche', () => {
  it.each([
    'I 200 cornetti vanno ai nostri due negozi, niente vendita',
    'I 200 cornetti sono da spostare. Non segnare la vendita',
    'Devo dividere 200 cornetti tra due punti vendita',
    'Contate sei ciambelle, zero scarti, domani le ripropongo',
    '10 brioche, nessuna vendita',
    'Non registrare nulla. Ho venduto 2 brioche',
    'Se vendo 4 brioche, quanti pezzi avrò al banco?',
    'Ho messo 2,4 kg di farina 00 in impastatrice. Li devo segnare ora?',
    'La cassa è offline. Devo ribattere i due cornetti qui?',
    'Ho 4,75 kg di burro. Quanti sono ancora buoni?',
    'Domani 60 brioche per le 7:30 e 40 cornetti vuoti per le 8. Chi va prima col forno?',
  ])('«%s» non apre proposte, scelte o richieste di quantità', text => {
    const results = run(text);
    expect(results.length).toBeGreaterThan(0);
    expect(results.every(o => o.type === 'read' || o.type === 'unknown' || o.type === 'ignored')).toBe(true);
  });

  it.each([
    'Vedo 4,75 kg di burro, è già tolto quello scaduto?',
    'Quanto burro posso usare oggi tolto quello scaduto?',
    'Fammi vedere i lotti di burro scaduti con i pesi',
  ])('«%s» mantiene la consultazione anche con il modello attivo', text => {
    expect(run(text)).toMatchObject([read('inventory.stock', { ingredientProductIds: ['i-burro'], breakdown: true })]);
    expect(preserveOriginal(text, run(text))).toBe(true);
  });

  it('mantiene gli ordini espliciti da confermare e il loro ambito', () => {
    expect(run('Ho buttato 2 kg di burro scaduto')[0]).toMatchObject({ type: 'write', draft: { actionId: 'inventory.waste' } });
    expect(run('Ho venduto 4 brioche')[0]).toMatchObject({ type: 'write', draft: { actionId: 'sales.record' } });
    expect(run('Lascia gli avanzi come sono, segna 4 brioche per Luca Prova domani alle dieci'))
      .toMatchObject([{ type: 'write', draft: { actionId: 'bookings.create', payload: { customerName: 'Luca Prova', pickupTime: '10:00', items: [{ quantity: 4 }] } } }]);
  });
});

describe('lettura del turno, delle ricette e dei ritiri', () => {
  it.each(['Stato del turno di oggi', 'Stato turno', 'Come siamo messi con il turno di oggi?', 'A che punto siamo in produzione oggi?'])('%s', text => {
    expect(run(text)).toEqual([read('summary.today')]);
  });
  it('le presenze del personale restano distinte dal turno operativo', () => {
    expect(run('Chi è di turno oggi?')).not.toContainEqual(read('summary.today'));
  });
  it.each([
    ['Quanta farina mi serve per 3 dosi di Pan Brioche?', 'Pan Brioche', 3, 'recipe'],
    ['Per tre dosi di brioche quanta farina devo pesare?', 'r-brioche', 3, 'recipe'],
    ['Dammi le pesate di 3 dosi di brioche', 'r-brioche', 3, 'recipe'],
    ['Brioche x3 dosi, farina in grammi?', 'r-brioche', 3, 'g'],
    ['Calcola gli ingredienti in kg per 3 dosi di brioche', 'r-brioche', 3, 'kg'],
    ['Tre dosi e mezza di brioche, quanta farina ci metto?', 'r-brioche', 3.5, 'recipe'],
    ['Brioche per 3.5 dosi. Quanto peso di farina?', 'r-brioche', 3.5, 'recipe'],
    ['Farina per 4 dosi di brioche, scusa, per 3.', 'r-brioche', 3, 'recipe'],
  ])('%s', (text, recipeId, batches, weighing) => {
    expect(run(text)).toEqual([read('production.coverage', { items: [{ recipeId, batches }], weighing })]);
  });
  it('se le dosi non sono univoche chiede di chiarire', () => {
    expect(run('Mi fai la pesata di 3 dosi o 4 dosi di brioche?')).toMatchObject([{ type: 'unknown', explained: true }]);
  });
  it('una simulazione anche senza modello rimane in sola lettura', () => {
    expect(run('Simula tre dosi di brioche per domani tenendo conto delle scadenze del burro'))
      .toMatchObject([{ frame: { kind: 'check', simulationOnly: true, date: '2026-12-03' } }]);
  });
  it.each([
    'Quando accendo il forno per sfornare 60 brioche domani alle 7:30?',
    'A che ora devo partire per avere 60 brioche pronte domani alle sette e mezza?',
  ])('calcola il forno con pezzi e orario distinti · %s', text => {
    expect(run(text)).toMatchObject([read('production.oven_check', { time: '07:30', pieces: 60, date: '2026-12-03' })]);
  });
  it('consulta la copertura dei ritiri e lo storno nel rispettivo registro', () => {
    expect(run('Mi manca qualcosa per i ritiri di stamattina?')).toMatchObject([read('bookings.coverage')]);
    expect(run('Risulta già lo storno delle due brioche?')).toMatchObject([read('sales.receipts', { reversals: true })]);
  });
  it.each([
    'La torta di Marta Prova è pronta ma lei non è venuta',
    'Sposta a domani alle 10 il ritiro di Marta Prova',
    'Marta Prova non si è presentata a ritirare la torta',
    'Ho consegnato la torta pronta a Marta Prova.',
  ])('cerca la scheda esistente senza cambiare stato o importi · %s', text => {
    expect(run(text)).toEqual([read('bookings.balance', { customerName: 'Marta Prova', reviewOnly: true })]);
  });
  it('una modifica al preventivo non ne prepara un altro', () => {
    expect(run('Modifica il preventivo di Marta Prova, la torta passa da 12 a 20 persone'))
      .toEqual([read('quotes.query', { customerName: 'Marta Prova', reviewOnly: true })]);
  });
});

describe('correzioni sulla scheda allergeni', () => {
  it.each([
    'Ho detto crema al limone per sbaglio, voglio gli allergeni della catalana',
    'Allergeni della Crema Catalana, non della crema al limone',
    'Che allergeni ha la crema al limone, anzi la crema catalana?',
    'Non al limone, chiedo la Crema Catalana. Che allergeni ha?',
  ])('%s', text => {
    expect(run(text)).toEqual([read('production.allergens', { recipeId: 'Crema Catalana' })]);
  });
  it.each([
    'Ho detto crema al limone per sbaglio, voglio gli allergeni della sconosciuta',
    'Allergeni della crema al limone, anzi della catalana o della diplomatica',
    'Allergeni del lotto SL-20261214-6D7C78A4, anzi della crema catalana',
  ])('preferisce chiedere il dato preciso · %s', text => {
    expect(run(text)).toMatchObject([{ type: 'unknown', topic: { actionId: 'production.allergens' } }]);
  });
});
