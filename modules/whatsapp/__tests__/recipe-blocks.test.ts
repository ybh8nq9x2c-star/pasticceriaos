import { describe, expect, it } from 'vitest';
import { parseRecipeBlocks } from '../recipe-blocks';

describe('Ricette nel testo della chat', () => {
  it('legge anche le unità scritte per esteso senza comando', () => {
    expect(parseRecipeBlocks('Crema Aurora\nLatte 1 litro\n100 millilitri panna\n1 chilogrammo zucchero\namido 30 grammi\n2 pezzi vaniglia'))
      .toMatchObject({ explicit: false, recipes: [{ ingredients: [
        { name: 'Latte', unit: 'l', quantity: 1 }, { name: 'panna', unit: 'ml', quantity: 100 },
        { name: 'zucchero', unit: 'kg', quantity: 1 }, { name: 'amido', unit: 'g', quantity: 30 },
        { name: 'vaniglia', unit: 'pz', quantity: 2 },
      ] }] });
    expect(parseRecipeBlocks('Impasto\nFarina 1 chilogrammo\n150 millilitri latte')?.recipes[0]?.name).toBe('Impasto');
  });
  it.each(['riga 1: 3 kg', 'Riga 2: 250 g di burro', 'burro: 3 kg', 'da ordinare: 2 kg di farina e 3 kg di cioccolato al latte'])('lascia al gestionale %s', t => {
    expect(parseRecipeBlocks(t)).toBeNull();
  });
  const sheets = '1) Frolla\nFarina Molino 00 125 g\n2 uova\n2) Crema\nL 0,1 latte\n150ml panna';

  it('separa due titoli consecutivi senza riga vuota e senza comando', () => {
    expect(parseRecipeBlocks(sheets)).toEqual({
      explicit: false,
      recipes: [
        { name: 'Frolla', notes: null, basePortions: null, ingredients: [
          { name: 'Farina Molino 00', rawText: 'Farina Molino 00 125 g', quantity: 125, unit: 'g', productId: null },
          { name: 'uova', rawText: '2 uova', quantity: 2, unit: 'pz', productId: null },
        ] },
        { name: 'Crema', notes: null, basePortions: null, ingredients: [
          { name: 'latte', rawText: 'L 0,1 latte', quantity: 0.1, unit: 'l', productId: null },
          { name: 'panna', rawText: '150ml panna', quantity: 150, unit: 'ml', productId: null },
        ] },
      ],
    });
  });

  it.each(['Importa queste ricette', 'Inserisci le due ricette', 'Salva queste 2 ricette', 'Registra ricette'])(
    'riconosce una richiesta espressa al plurale con %s', verb => {
      expect(parseRecipeBlocks(verb + ':\n' + sheets)).toEqual({ explicit: true, recipes: parseRecipeBlocks(sheets)?.recipes });
    });

  it('legge righe compatte, unità in coda, ingredienti con percentuale e decimali', () => {
    expect(parseRecipeBlocks('1. Frolla: 0,2 kg crema pasticcera, uova 3 pz; 2. Ganache: 0.2 kg cioccolato 70% e 150ml panna')).toMatchObject({
      explicit: false, recipes: [
        { name: 'Frolla', ingredients: [{ name: 'crema pasticcera', quantity: 0.2, unit: 'kg' }, { name: 'uova', quantity: 3, unit: 'pz' }] },
        { name: 'Ganache', ingredients: [{ name: 'cioccolato 70%', quantity: 0.2, unit: 'kg' }, { name: 'panna', quantity: 150, unit: 'ml' }] },
      ],
    });
  });

  it('una parola chiave da sola lascia da chiarire se registrare', () => {
    expect(parseRecipeBlocks('Ricetta Frolla: 125 g farina, 50 g burro')).toMatchObject({
      explicit: false, recipes: [{ name: 'Frolla', ingredients: [{ name: 'farina' }, { name: 'burro' }] }],
    });
  });

  it('mantiene separati titoli e rese e conserva il procedimento solo se presente', () => {
    const source = 'Importa queste ricette:\r\nFrolla (8 porzioni)\r\nResa: 12 pezzi per dose\r\nIngredienti: 125 g farina, burro: 50 g\r\nProcedimento:\r\nCuocere per 20 minuti.\r\n\r\nCrema\r\n1/2 l latte\r\n200 g zucchero';
    expect(parseRecipeBlocks(source)).toMatchObject({ explicit: true, recipes: [
      { name: 'Frolla', basePortions: 8, piecesPerBatch: 12, notes: 'Cuocere per 20 minuti.', ingredients: [
        { name: 'farina', quantity: 125 }, { name: 'burro', quantity: 50 }] },
      { name: 'Crema', basePortions: null, notes: null, ingredients: [
        { name: 'latte', quantity: 0.5, unit: 'l' }, { name: 'zucchero', quantity: 200 }] },
    ] });
    expect(parseRecipeBlocks(source)?.recipes[1]).not.toHaveProperty('piecesPerBatch');
  });

  it('non tratta un numero di elenco come una dose e non assegna unità a nomi ambigui', () => {
    expect(parseRecipeBlocks('Salva la ricetta Frolla per 10 porzioni\nIngredienti:\n1. 500 g farina 00\n2. 20 burro\n3. vaniglia q.b.')).toMatchObject({
      explicit: true, recipes: [{ name: 'Frolla', basePortions: 10, ingredients: [
        { name: 'farina 00', quantity: 500, unit: 'g' }, { name: 'burro', quantity: 20, unit: null },
        { name: 'vaniglia', unit: null, quantity: null, rawText: 'vaniglia q.b.' },
      ] }],
    });
  });

  it('accetta una distinta senza intestazione esplicita e conserva i quattro decimali', () => {
    expect(parseRecipeBlocks('Frolla della casa\n• 0,0004 kg sale\n- 1,5 kg di Farina tipo 1')).toMatchObject({
      explicit: false, recipes: [{ name: 'Frolla della casa', ingredients: [
        { name: 'sale', quantity: 0.0004, unit: 'kg' }, { name: 'Farina tipo 1', quantity: 1.5, unit: 'kg' },
      ] }],
    });
  });

  it('non inventa un titolo né una dose mancante', () => {
    expect(parseRecipeBlocks('Importa questa ricetta:\nIngredienti:\n500 g farina 00\n[illeggibile] g burro')).toMatchObject({
      explicit: true, recipes: [{ name: '', basePortions: null, ingredients: [
        { name: 'farina 00' }, { name: 'burro', quantity: null, unit: null, rawText: '[illeggibile] g burro' },
      ] }],
    });
  });

  it('non tronca un messaggio alla terza ricetta', () => {
    const result = parseRecipeBlocks(sheets + '\n3) Bagna\n100 ml acqua\n4) Base\n200 g burro');
    expect(result?.recipes.map(r => r.name)).toEqual(['Frolla', 'Crema', 'Bagna', 'Base']);
  });

  it('conserva il nome commerciale intero e legge le unità in posizione invertita', () => {
    const result = parseRecipeBlocks('Ti mando queste ricette:\nRicetta 1: Sablée\nBurro Verde 82% g 250\nFarina Molino 00: 125g\nRicetta 2: Crema\nLatte l 0,1\nq.b. di sale');
    expect(result).toMatchObject({ explicit: false, recipes: [
      { name: 'Sablée', ingredients: [{ name: 'Burro Verde 82%', quantity: 250, unit: 'g' }, { name: 'Farina Molino 00', quantity: 125 }] },
      { name: 'Crema', ingredients: [{ name: 'Latte', quantity: 0.1, unit: 'l' }, { name: 'sale', quantity: null, unit: null }] },
    ] });
  });

  it('separa due ricette in una riga senza dividere i decimali', () => {
    const result = parseRecipeBlocks('1) Crema: latte 0,3 l,150g panna 2) Frolla: 200 g burro,250g farina');
    expect(result?.recipes).toMatchObject([
      { name: 'Crema', ingredients: [{ name: 'latte', quantity: 0.3 }, { name: 'panna', quantity: 150 }] },
      { name: 'Frolla', ingredients: [{ name: 'burro', quantity: 200 }, { name: 'farina', quantity: 250 }] },
    ]);
  });

  it('distingue i due punti del titolo da quelli delle dosi ed evita di dedurre i pezzi dai nomi', () => {
    const result = parseRecipeBlocks('Registra ricetta Frolla:\nFarina: 125 g, burro: 50 g, uova: 3');
    expect(result?.recipes).toMatchObject([{ name: 'Frolla', ingredients: [
      { name: 'Farina', quantity: 125, unit: 'g' }, { name: 'burro', quantity: 50, unit: 'g' }, { name: 'uova', quantity: 3, unit: null },
    ] }]);
  });

  it.each(['Inserisci ricetta', 'Inserisci ricetta Frolla per 8 porzioni', 'Ti mando una ricetta',
    'Quali ricette posso fare con 500 g di burro?', 'Quanto costa la ricetta Frolla?',
    'Per il piano di domani: 8 brioche, 4 crostate', 'Ho contato 2 kg farina e 1 kg burro',
    'Ordina:\n500 g farina\n200 g burro', 'DDT 45\n200 g burro\n500 g farina', 'Saldo del latte',
    '500 g farina, 250 g burro', '2 uova', 'Resa di Frolla 20 pezzi per dose',
    'Piano: 3 pz brioche, 2 pz cornetti', 'Frolla: 500 g farina, 200 g burro?',
  ])('lascia al flusso ordinario «%s»', text => {
    expect(parseRecipeBlocks(text)).toBeNull();
  });

  it.each(['-25 g farina', '0 g farina', '2-3 g farina', '1.000 g farina', '1,5,4 g farina', '500 g',
    '125 g farina 50 g burro', '125 g farina 2,50 €', 'Burro 20 g oppure 30 g', 'cambia le impostazioni',
    'non salvare', 'scarta 2 kg burro', '???', 'Resa: 4 pezzi\nResa: 8 pezzi', 'Porzioni: 10\nPorzioni: 12',
    '2 – 4 kg farina', '1/3 l latte', '0,00001 kg sale', '1.000g burro', 'mescolare bene', '3.',
  ])('nessuna scheda parziale se resta il dubbio su «%s»', line => {
    const result = parseRecipeBlocks('Importa le ricette:\n' + sheets + '\n' + line);
    expect(result).toMatchObject({ recipes: [], problem: expect.any(String) });
  });

  it.each(['Non registrare queste ricette:\n' + sheets, 'Mi scrivono «Salva le ricette:\n' + sheets + '»',
    'Frolla\n125 g farina\n50 g burro\nOrdina 3 kg di latte', sheets + '\n3) Ganache',
    'Registra tre ricette:\n' + sheets, 'Crema\n100 g panna\n200 ml latte\nFrolla\n120 g farina\n40 g burro',
  ])('blocca messaggi misti, citati o incompleti', text => {
    expect(parseRecipeBlocks(text)).toMatchObject({ recipes: [], problem: expect.any(String) });
  });
});
