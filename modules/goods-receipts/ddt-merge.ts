// =============================================================================
// modules/goods-receipts/ddt-merge.ts
// V2 — DDT PDF caricato su una sessione d'ordine: le righe lette si appoggiano
// alle righe attese invece di crearne di parallele. PURO, unit-testato.
//
// Per ogni riga del DDT già associata a un prodotto:
//   • prima riga attesa dello stesso prodotto ancora libera in bozza
//     (ricevuto == già a magazzino) e con unità convertibile → la quantità del
//     DDT diventa la PROPOSTA di ricevuto (si somma a quanto già a magazzino);
//     il lotto del DDT sostituisce quello di un arrivo già contabilizzato.
//   • altrimenti la riga del DDT resta una riga in più (merce non attesa o
//     unità non convertibile), che la revisione mostra come eccezione.
// Le righe del DDT senza prodotto restano righe da associare.
// Niente qui scrive: il service applica il piano.
// =============================================================================

import type { UnitOfMeasure } from '@/lib/database.types';
import { convertQty } from './units';

export interface SessionLineRef {
  id: string;
  productId: string | null;
  unit: UnitOfMeasure;
  qtyReceived: number;
  qtyPosted: number;
  lotNumber: string | null;
}

export interface DdtLineRef<T> {
  productId: string | null;
  qty: number;
  unit: UnitOfMeasure;
  lotNumber: string | null;
  /** Dati originali della riga, restituiti tali e quali negli extra. */
  payload: T;
}

export interface DdtMergePlan<T> {
  updates: { lineId: string; qtyReceived: number; lotNumber: string | null }[];
  extras: T[];
}

export function mergeDdtIntoSession<T>(
  session: ReadonlyArray<SessionLineRef>,
  ddt: ReadonlyArray<DdtLineRef<T>>,
): DdtMergePlan<T> {
  const used = new Set<string>();
  const updates: DdtMergePlan<T>['updates'] = [];
  const extras: T[] = [];

  for (const d of ddt) {
    if (!d.productId) {
      extras.push(d.payload);
      continue;
    }
    const target = session.find(
      (s) =>
        !used.has(s.id) &&
        s.productId === d.productId &&
        Math.abs(s.qtyReceived - s.qtyPosted) < 1e-9 &&
        convertQty(d.qty, d.unit, s.unit) !== null,
    );
    if (!target) {
      extras.push(d.payload);
      continue;
    }
    used.add(target.id);
    const converted = convertQty(d.qty, d.unit, target.unit) ?? 0;
    updates.push({
      lineId: target.id,
      qtyReceived: Math.round((target.qtyPosted + converted) * 10000) / 10000,
      lotNumber: target.qtyPosted > 0 ? d.lotNumber || null : target.lotNumber ?? (d.lotNumber || null),
    });
  }
  return { updates, extras };
}
