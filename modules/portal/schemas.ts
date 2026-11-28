// =============================================================================
// modules/portal/schemas.ts — Zod al confine del portale fornitore (P6, Chiusura P0).
// Prima l'action faceva coercizioni a mano (`parseFloat` sull'importo, regex sulla
// data) senza regole di dominio: un importo «NaN», «1e9» o negativo, o una data
// del 1900 entravano nel documento. Il token HMAC autentica, il file ha la sua
// validazione (lib/upload-validation); questo schema valida i METADATI.
// =============================================================================
import { z } from 'zod';

const MAX_TOTAL = 10_000_000; // € — oltre è un errore di battitura, non un DDT

function isRealDate(s: string): boolean {
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export const portalUploadSchema = z.object({
  documentType: z.enum(['delivery_note', 'invoice'], { message: 'Tipo documento non valido.' }),
  documentNumber: z
    .string()
    .trim()
    .max(60, 'Numero documento troppo lungo (massimo 60 caratteri).')
    .nullable()
    .transform((v) => (v ? v : null)),
  documentDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Data documento non valida.')
    .refine(isRealDate, 'Data documento non valida.')
    .refine((s) => {
      const t = Date.parse(`${s}T00:00:00Z`);
      const now = Date.now();
      return t >= now - 2 * 365 * 86_400_000 && t <= now + 31 * 86_400_000;
    }, 'La data del documento deve essere degli ultimi due anni (o al più tra un mese).'),
  totalAmount: z
    .union([z.string(), z.number(), z.null()])
    .transform((v) => parsePortalAmount(v))
    .refine((v) => v === null || (Number.isFinite(v) && v >= 0 && v <= MAX_TOTAL), 'Importo non valido: un numero da 0 a 10.000.000 con al più due decimali.'),
});

/**
 * P6 round 2: il FORMATO si verifica prima di convertire. Prima i punti venivano tolti
 * a prescindere quando c'era una virgola, e «12.3,45» diventava 123,45.
 * Ammessi (al più due decimali, mai segno né esponente):
 *   «1234» · «1234,5» · «1234,56» · «1.234,56» · «1.234.567» (migliaia a gruppi di 3)
 *   «1234.56» (punto decimale, senza separatore delle migliaia)
 * Rifiutati: «12.3,45», «1,234» (tre decimali), «1.234» (ambiguo: migliaia o decimali?),
 * «1,2,3», «.5», «5,». Numero JSON: finito, con al più due decimali nella sua forma
 * canonica (12.345 e 0.1 + 0.2 rifiutati). NaN = rifiutato dal refine.
 */
export function parsePortalAmount(v: string | number | null): number | null {
  if (v === null) return null;
  if (typeof v === 'number') {
    return Number.isFinite(v) && /^\d+(\.\d{1,2})?$/.test(String(v)) ? v : Number.NaN;
  }
  const t = v.trim();
  if (t === '') return null;
  const italian = /^(?:\d{1,3}(?:\.\d{3})+|\d+)(?:,\d{1,2})?$/;
  const dotDecimal = /^\d+\.\d{1,2}$/;
  if (italian.test(t)) {
    // un solo punto e nessuna virgola («1.234»): migliaia o tre decimali? Non si indovina.
    if (!t.includes(',') && t.split('.').length === 2) return Number.NaN;
    return Number(t.replace(/\./g, '').replace(',', '.'));
  }
  if (dotDecimal.test(t)) return Number(t);
  return Number.NaN;
}

export type PortalUploadMeta = z.output<typeof portalUploadSchema>;
