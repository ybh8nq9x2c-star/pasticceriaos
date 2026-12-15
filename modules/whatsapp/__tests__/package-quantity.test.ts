import { describe, expect, it } from 'vitest';
import { inferPackage, parsePackageAnswer } from '../package-quantity';

const line = (description: string, quantity = 1, unitSaid = 'CFZ') => ({ description, quantity, unitSaid, unit: null });
const two = line('PRODOTTO', 2);

describe('Proposta di formato dal DDT', () => {
  it.each([
    ['RICOTTA ZUCCHERATA KG.6', 'BRT', 1, 6, 'kg', 6],
    ["CODA D'ARAGOSTA MIG. G 25 KG 6", 'CRT', 1, 6, 'kg', 6],
    ['CORNETTO VUOTO SFOGLIA GR.70 PZ100DL', 'CRT', 15, 1500, 'pz', 100],
    ['MELE A FETTE KG5', 'CFZ', 1, 5, 'kg', 5],
    ['ROSELLINA C/FOGL PZ 200 ROSA', 'CFZ', 1, 200, 'pz', 200],
    ['ricotta kg. 6', 'brt', 2, 12, 'kg', 6],
    ['SACCO 1,6 KG', 'CRT', 2, 3.2, 'kg', 1.6],
    ['BARATTOLO 250GR', 'BRT', 3, 750, 'g', 250],
    ['Crema LT.1,5', 'CFZ', 4, 6, 'l', 1.5],
    ['Latte 200 ml', 'CFZ', 4, 800, 'ml', 200],
    ['Latte ML 200', 'CFZ', 1, 200, 'ml', 200],
    ['CORNETTO UOVO GR 70 PZ. 100', 'C.R.T.', 2, 200, 'pz', 100],
    ['GLASSA 55% KG 6', 'CFZ', 3, 18, 'kg', 6],
    ['UOVA PZ180', 'CT', 2, 360, 'pz', 180],
    ['MIELE KG0,1', 'BRT', 3, 0.3, 'kg', 0.1],
  ] as const)('propone soltanto il formato esplicito in «%s»', (description, label, count, quantity, unit, perPack) => {
    const row = Object.freeze(line(description, count, label));
    expect(inferPackage(row)).toEqual({ quantity, unit, perPack });
  });

  it.each([
    'BATONS PETITS PAINS 55% 5,5 GR', 'CORNETTO GR.70', 'PRODOTTO 5,5 G', 'LATTE 3,5%',
    'FARINA', 'FARINA SACCO', 'BRT123', 'MELE KG', 'MIELE KG0', 'MELE -2 KG', 'MELE +2 KG',
    'MELE KG 6 oppure KG 7', 'CREMA KG 5 / KG 6', 'UOVA PZ. 1,5', 'CREMA KG 6 PZ 5',
    'CIOCCOLATO 55% KG 6 KG 6', 'CREMA KG 6 X 2', 'LATTE 2 x 5 L', 'CREMA 5-6 KG', 'PESO LORDO 5 KG',
    'PESO KG.6?', 'DOLCE 1.500 KG', 'BARATTOLO 500 G + 1 KG', 'BISCOTTI G 50 KG 0,025',
    'CARTONE PZ100DLT', 'CODICE6KG', 'CREMA 0,12345 KG', 'KG 3,2,1', 'KG 9999999',
  ])('non ricava un formato da «%s»', description => {
    expect(inferPackage(line(description, 2))).toBeNull();
  });

  it.each([
    { unit: 'kg' }, { unit: 'g' }, { unit: 'pz' }, { unit: 'ml' }, { unit: 'bustina' },
    { unitSaid: 'KG' }, { unitSaid: 'XXX' }, { unitSaid: null }, { unitSaid: '' }, { unitSaid: undefined },
    { quantity: null }, { quantity: 0 }, { quantity: -2 }, { quantity: 0.5 }, { quantity: NaN }, { quantity: Infinity },
  ])('una riga già convertita o priva del numero di colli non dà origine a conversioni (%o)', patch => {
    const row = { ...line('MELE KG5'), ...patch };
    expect(inferPackage(row)).toBeNull();
    expect(parsePackageAnswer('1 cfz = 5 kg', row, 0)).toBeNull();
  });
});

describe('Risposte sulla quantità di un collo o sull’intera riga', () => {
  it.each([
    ['1 barattolo da 6kg', 'BRT', 1, 6, 'kg', 6],
    ['1 cfz = 1.6kg', 'CFZ', 2, 3.2, 'kg', 1.6],
    ['2 cfz = 3.2 kg', 'CFZ', 2, 3.2, 'kg', 1.6],
    ['Riga 10 1brt = 6kg', 'BRT', 1, 6, 'kg', 6],
    ['ogni scatola pesa mezzo chilo', 'CRT', 2, 1, 'kg', 0.5],
    ['quello che non riuscivi a leggere è da 6 kg', 'BRT', 2, 12, 'kg', 6],
    ['in totale sono 6 kg', 'CFZ', 2, 6, 'kg', 3],
    ['3.2kg', 'CFZ', 2, 3.2, 'kg', 1.6],
    ['3,2 chili', 'CFZ', 2, 3.2, 'kg', 1.6],
    ['Riga 10: 2 CFZ da 1,6 kg', 'CFZ', 2, 3.2, 'kg', 1.6],
    ['r.10: 2CFZ=3,2Kg', 'CFZ', 2, 3.2, 'kg', 1.6],
    ['Per la riga 10, un cartone contiene 100 pezzi', 'CRT', 15, 1500, 'pz', 100],
    ['15 cartoni da 100 pz', 'CRT', 15, 1500, 'pz', 100],
    ['15 cartoni sono 1500 pezzi', 'CRT', 15, 1500, 'pz', 100],
    ['Riga n. 10: 1500 pezzi in totale', 'CRT', 15, 1500, 'pz', 100],
    ['2 confezioni pesano 750 g', 'CFZ', 2, 750, 'g', 375],
    ['250 grammi ciascuna', 'CFZ', 3, 750, 'g', 250],
    ['un chilo e mezzo per confezione', 'CFZ', 2, 3, 'kg', 1.5],
    ['ciascuna confezione è da 200 ml', 'CFZ', 3, 600, 'ml', 200],
    ['2 litri in totale', 'CFZ', 4, 2, 'l', 0.5],
    ['0,1 l per scatola', 'CFZ', 3, 0.3, 'l', 0.1],
    ['da 6 kg', 'BRT', 2, 12, 'kg', 6],
    ['Totale: 1.6 kg.', 'BRT', 2, 1.6, 'kg', 0.8],
  ] as const)('interpreta «%s»', (text, label, count, quantity, unit, perPack) => {
    expect(parsePackageAnswer(text, line('ARTICOLO', count, label), 9)).toEqual({ quantity, unit, perPack });
  });

  it.each([
    'Riga 2 1cfz = 6kg', 'r.3: 6 kg', 'riga 10: 6kg', 'riga 1 6kg riga 2 7kg',
    'riga 1: non sono 6 kg', 'non era da 6 kg', 'non 1 cfz = 6 kg', 'non ho ricevuto 6 kg',
    'quello che non riuscivi a leggere non è da 6 kg', 'non credo 6 kg', 'forse 6kg',
    'circa 6 kg', 'non so, 6 kg?', '6 kg?', 'sono 6 kg o 8 kg', 'da 6 kg a 8 kg', '3 + 3 kg',
    '2 cfz = 3 kg + 1 kg', '2 cfz = 3.2 kg ciascuna', '1 cfz = 1,6kg in totale', '3 cfz = 3,2kg',
    '1 brt = 6 kg', '0 cfz da 6 kg', '-1 cfz da 6 kg', '1.5 cfz da 6 kg', '-3.2 kg', '− 3 kg', '0 kg',
    '6 kg a 2 euro', '6 kg di burro', '2 kg ricevuti, 3 kg mancanti', 'segna 6 kg',
    'DDT 12 6 kg', 'lotto 6 kg', '6', '1 cfz = 6', '3,2 cartoni', '2 dosi', '2 teglie',
    '3 pz', 'ciascuna confezione contiene 1,5 pezzi', '3.2.1 kg', '1.500 kg', '0,12345 kg',
    '1 cfz = 9999999 kg', '6 kg di farina mancanti', '6 kg e niente carico', '',
  ])('lascia aperta la domanda per «%s»', text => {
    expect(parsePackageAnswer(text, two, 0)).toBeNull();
  });

  it('il numero della riga nel messaggio parte da uno', () => {
    expect(parsePackageAnswer('riga 1: 6 kg', two, 0)).toEqual({ quantity: 6, unit: 'kg', perPack: 3 });
    expect(parsePackageAnswer('riga 1: 6 kg', two, 1)).toBeNull();
    expect(parsePackageAnswer('6 kg', two, -1)).toBeNull();
  });
});
