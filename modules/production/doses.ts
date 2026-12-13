import { z } from 'zod';

// Le dosi dichiarate sono indipendenti dai pezzi ottenuti. La 130 conserva
// fino a quattro decimali e rifiuta l'eccesso di precisione, senza arrotondare.
export const doses = z.number().positive('Indica quante dosi hai preparato.')
  .max(2147483647).multipleOf(0.0001, 'Usa al massimo quattro decimali per le dosi.');
export const doseInput = z.preprocess(
  value => typeof value === 'string' ? Number(value.trim().replace(',', '.')) : value,
  doses,
);

// Solo su somme/differenze di dosi già validate. Evita residui come 0,3 − 0,1.
export const doseSum = (value: number) => Number(value.toFixed(4));
