// =============================================================================
// modules/customers/status-path.ts — PURO.
// I passi da fare per portare una prenotazione a uno stato, seguendo SOLO le
// transizioni del gestionale (CUSTOMER_ORDER_TRANSITIONS), una dopo l'altra.
//
// Serve a non far ripetere a una persona ciò che un fatto già dice: se il cliente
// ha ritirato una prenotazione confermata, «In produzione» e «Pronto» sono
// avvenuti. La conferma (da «Da confermare») resta invece una decisione: da lì
// non si salta nulla.
// =============================================================================
import type { CustomerOrderStatus } from '@/lib/database.types';
import { CUSTOMER_ORDER_TRANSITIONS } from './types';

const FORWARD: CustomerOrderStatus[] = ['confirmed', 'in_production', 'ready', 'delivered'];

/**
 * Gli stati da attraversare, in ordine, ultimo compreso. `null` se non esiste un
 * percorso ammesso. Un solo passo ammesso vale sempre; più passi solo in avanti
 * lungo confermato → in produzione → pronto → consegnato.
 */
export function pathToStatus(from: CustomerOrderStatus, to: CustomerOrderStatus): CustomerOrderStatus[] | null {
  if (from === to) return [];
  if (CUSTOMER_ORDER_TRANSITIONS[from].includes(to)) return [to];
  const a = FORWARD.indexOf(from);
  const b = FORWARD.indexOf(to);
  if (a < 0 || b <= a) return null;
  const path = FORWARD.slice(a + 1, b + 1);
  // Ogni passo deve essere una transizione ammessa: nessuna scorciatoia inventata qui.
  let at = from;
  for (const step of path) {
    if (!CUSTOMER_ORDER_TRANSITIONS[at].includes(step)) return null;
    at = step;
  }
  return path;
}
