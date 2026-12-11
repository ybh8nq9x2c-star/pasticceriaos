// =============================================================================
// modules/marketplace/errors.ts
// Errori di dominio che le azioni riconoscono per dare al client un esito preciso.
// Fuori da service.ts: le azioni li importano senza passare dal modulo server-only.
// =============================================================================

import { BusinessRuleError } from '@/lib/errors';

/** Il prezzo è cambiato da un'altra parte fra l'apertura del campo e il salvataggio. */
export class CatalogPriceConflictError extends BusinessRuleError {
  constructor(message: string, public readonly currentPrice: number | null) {
    super(message);
    this.name = 'CatalogPriceConflictError';
  }
}

/** 102: fra l'apertura del carrello e l'invio il fornitore ha cambiato dei prezzi. */
export class OrderPricesChangedError extends BusinessRuleError {
  constructor(message: string) {
    super(message);
    this.name = 'OrderPricesChangedError';
  }
}

/** Fra la lettura e il comando un'altra persona ha portato l'ordine in uno stato diverso. */
export class OrderStatusMovedError extends BusinessRuleError {
  constructor(message: string, public readonly currentStatus: string) {
    super(message);
    this.name = 'OrderStatusMovedError';
  }
}
