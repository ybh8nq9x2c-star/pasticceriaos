import { z } from 'zod';

// Dati del foglio distinti dalle quantità dichiarate e dai dati fiscali verificati.
const cell = z.string().max(512).optional();
export const readCells = z.object({
  quantity: cell, unit: cell, packages: cell, expiry: cell, price: cell, discount: cell, vat: cell, amount: cell,
}).strict();

export const conversion = z.object({
  count: z.number().positive(), perPack: z.number().positive().nullable(),
  via: z.enum(['description', 'history', 'operator']), remember: z.boolean(),
}).strict();

export const readInfo = {
  cells: readCells.optional(),
  vatSource: z.enum(['explicit', 'code', 'ambiguous']).optional(),
  conversion: conversion.optional(),
  corrected: z.boolean().optional(),
  uncertain: z.boolean().optional(),
};

export const recordedLine = z.object({
  ...readInfo,
  code: z.string().max(100).nullable().optional(),
  description: z.string().min(1).max(300),
  quantity: z.number().positive(), unit: z.string().min(1).max(30),
  unitSaid: z.string().max(20).nullable().optional(),
  vatRate: z.number().positive().max(100).nullable().optional(),
  printed: z.object({ amount: z.number().positive(), net: z.number().positive(), quantity: z.number().positive() }).nullable().optional(),
});
export const readingDetail = z.object({
  version: z.literal(1), lines: z.array(recordedLine).min(1).max(120),
  estimateAllowed: z.boolean(),
});
export type ReadingDetail = z.infer<typeof readingDetail>;
export type RecordedLine = z.infer<typeof recordedLine>;
export function parseReadingDetail(data: unknown): ReadingDetail | null {
  const result = readingDetail.safeParse(data);
  return result.success ? result.data : null;
}
