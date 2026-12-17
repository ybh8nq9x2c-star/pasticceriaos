// DDT SINTETICO di 15 righe per la pratica da una foto (100). Ogni dato è inventato (@example.test):
// fornitore nuovo, uova in CFZ da convertire con sconto 10%, due righe «FARINA 00» con valori diversi,
// burro su due lotti, panna con la scadenza illeggibile, pirottini in «n.», latte per una consegna
// parziale, farina con 4 colli e 40 kg (i colli non moltiplicano), importi del piede separati.
import { businessToday } from '@/lib/business-calendar';

export const PRACTICE_SUPPLIER = 'DOLCE FORNITURE SINTETICHE S.R.L.';
export const PRACTICE_HEADER = 'Codice | Descrizione | Colli | U.M. | Quantità | Lotto | Scadenza | Prezzo | Sconto | Importo';

export const PRACTICE_ROWS = [
  'FAR00 | FARINA 00 SACCO 10KG | 4 | KG | 40.0 | LF2611 | 31/10/2027 | 1.20000 | | 48.00',
  'ZUC10 | ZUCCHERO SEMOLATO KG10 | 1 | KG | 10.0 | LZ551 | 30/06/2028 | 1.10000 | | 11.00',
  'UOV180 | UOVA FRESCHE CAT. A | 1 | CFZ | 1.0 | LU0412 | 20/12/2026 | 45.00000 | 10% | 40.50',
  'BUR10 | BURRO PANETTO | 10 | KG | 10.0 | A2611 + B2614 | 12/01/2027 + 20/01/2027 | 9.00000 | | 90.00',
  'PAN35 | PANNA FRESCA 35% | 6 | LT | 6.0 | LP9 | [illeggibile] | 4.00000 | | 24.00',
  'PIR5 | PIROTTINI CARTA N.5 | 1 | n. | 1.00 | | | 3.50000 | | 3.50',
  'CIO55 | CIOCCOLATO FONDENTE 55% | 2 | KG | 2.0 | LC77 | 31/03/2028 | 12.00000 | | 24.00',
  'MAN10 | MANDORLE PELATE | 1 | KG | 5.0 | LM31 | 30/09/2027 | 11.00000 | | 55.00',
  'LIE01 | LIEVITO DI BIRRA FRESCO | 1 | KG | 1.0 | LL5 | 15/12/2026 | 3.00000 | | 3.00',
  'LAT01 | LATTE INTERO FRESCO | 12 | LT | 12.0 | LT44 | 09/12/2026 | 1.20000 | | 14.40',
  'VAN01 | BACCHE DI VANIGLIA | 1 | n. | 10.00 | LV2 | 31/12/2027 | 1.80000 | | 18.00',
  'FRA01 | FRAGOLE | 2 | KG | 2.0 | LFR1 | 08/12/2026 | 6.00000 | | 12.00',
  'FAR00 | FARINA 00 SACCO 10KG | 1 | KG | 10.0 | LF2612 | 31/10/2027 | 1.20000 | | 12.00',
  'MIE01 | MIELE MILLEFIORI | 1 | KG | 1.0 | LMI | 31/12/2028 | 8.00000 | | 8.00',
  'SAL01 | SALE FINO | 1 | KG | 1.0 | LS1 | 31/12/2029 | 0.60000 | | 0.60',
];

export interface PracticeDdt { number?: string; date?: string; transport?: string | null; rows?: string[]; supplier?: string; footer?: boolean; supplierDetails?: string[] }

/** I test sul ricevimento ordinario simulano la consegna nella giornata di lavoro. */
export const practiceDeliveredToday = (o: PracticeDdt = {}) => practiceDdt({ transport: businessToday().split('-').reverse().join('/'), ...o });

export function practiceDdt(o: PracticeDdt = {}): string {
  return [
    o.supplier ?? PRACTICE_SUPPLIER,
    ...(o.supplierDetails ?? [
      'Via del Forno 8 - 00000 Città Sintetica (XX)',
      'P. IVA 09876543210',
      'E-mail: ordini@dolce-forniture.example.test',
      'Tel. 0000.11.22.33',
    ]),
    'DOCUMENTO DI TRASPORTO (D.D.T.)',
    `Codice Cliente: 000123 | Partita IVA o Codice Fiscale: IT 00000000000 | Data Documento: ${o.date ?? '05/12/2026'} | Numero Documento: ${o.number ?? '3304'}`,
    ...(o.transport === null ? [] : ['Data trasporto: ' + (o.transport ?? '06/12/2026')]),
    '',
    PRACTICE_HEADER,
    ...(o.rows ?? PRACTICE_ROWS),
    '',
    ...(o.footer === false ? [] : ['Totale merce: 364,00 | Trasporto: 15,00 | IVA 10%: 37,90 | Totale documento: 416,90']),
  ].join('\n');
}
