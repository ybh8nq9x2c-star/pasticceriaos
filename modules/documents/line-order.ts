// Ordine delle righe di un documento commerciale (DDT, fattura): vedi lineTimestamps.
/**
 * Istante di creazione di ciascuna riga, nell'ordine del foglio: la riga i nasce i millisecondi dopo la prima.
 * `document_line_items` non ha una colonna di posizione, e con un'unica istruzione tutte le righe avevano lo stesso
 * `created_at`: fra pari Postgres restituisce l'ordine FISICO, che cambia appena una riga viene aggiornata
 * (l'abbinamento all'ordine la riscrive in fondo alla tabella). Con istanti distinti `order('created_at')` è la
 * sequenza del documento; `id` fa da spareggio stabile per le righe salvate prima, che restano a pari merito.
 */
export function lineTimestamps(count: number, start: number = Date.now()): string[] {
  return Array.from({ length: count }, (_, i) => new Date(start + i).toISOString());
}
