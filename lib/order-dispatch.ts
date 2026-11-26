// =============================================================================
// lib/order-dispatch.ts
// Astrazione del canale di invio ordine al fornitore (email-anagrafica).
//
// Canali reali disponibili oggi:
//   - marketplace: gli ordini verso fornitori collegati viaggiano via
//     marketplace_orders e compaiono nel workspace del fornitore (canale API
//     nativo, già implementato in modules/marketplace).
//   - webhook email: se ORDER_DISPATCH_WEBHOOK_URL è configurato, l'ordine
//     viene POSTato a un servizio di invio email esterno.
//   - fallback ESPLICITO: nessun canale configurato -> l'ordine viene marcato
//     'sent' e la history riporta chiaramente che l'invio è manuale.
//     Nessuna finzione di consegna.
//
// V5 (UX-25, T11): il payload porta il LINK AL SINGOLO ORDINE nel portale
// fornitore (`portalOrderUrl`), così il fornitore apre direttamente l'ordine e
// conferma. Il link contiene un token di accesso: NON finisce mai nel `detail`
// (che va nello storico dell'ordine) né nei log.
// =============================================================================

export interface OrderDispatchPayload {
  orderId: string;
  /**
   * Identificativo STABILE di questo invio (063, purchase_orders.dispatch_id):
   * inviato anche come header Idempotency-Key, così il servizio email può
   * scartare un eventuale retry dello stesso invio.
   */
  dispatchId: string;
  supplierName: string;
  supplierEmail: string;
  orderDate: string;
  expectedDate: string | null;
  notes: string | null;
  lines: {
    name: string;
    quantity: number;
    unit: string;
    unitPrice: number | null;
  }[];
  /**
   * V5: link al singolo ordine nel portale fornitore (token JWT nel path,
   * lib/supplier-token.ts). null = portale non configurato o non attivato dal
   * titolare per questo fornitore: l'email parte comunque, senza link.
   */
  portalOrderUrl: string | null;
}

/**
 * Il link entra nell'email solo se: il portale è configurato sull'ambiente
 * (SUPPLIER_TOKEN_SECRET), c'è l'URL pubblico dell'app, e il titolare ha già
 * attivato il portale per QUESTO fornitore (almeno un link generato: la
 * versione del token parte da 1 e la prima generazione la porta a 2). Così
 * l'invio di un ordine non apre un accesso che il titolare non ha mai dato.
 */
export function shouldIncludePortalLink(args: {
  portalConfigured: boolean;
  appUrl: string | undefined | null;
  tokenVersion: number | null | undefined;
}): boolean {
  return (
    args.portalConfigured &&
    typeof args.appUrl === 'string' &&
    /^https?:\/\//.test(args.appUrl) &&
    typeof args.tokenVersion === 'number' &&
    args.tokenVersion >= 2
  );
}

/** URL del singolo ordine nel portale: `${base}/portal/${token}/orders/${orderId}`. */
export function buildPortalOrderUrl(appUrl: string, token: string, orderId: string): string {
  const base = appUrl.replace(/\/+$/, '');
  return `${base}/portal/${encodeURIComponent(token)}/orders/${encodeURIComponent(orderId)}`;
}

export interface DispatchResult {
  channel: 'email_webhook' | 'manual';
  delivered: boolean;
  detail: string;
}

export async function dispatchOrderToSupplier(
  payload: OrderDispatchPayload,
): Promise<DispatchResult> {
  const webhookUrl = process.env.ORDER_DISPATCH_WEBHOOK_URL;

  if (!webhookUrl) {
    return {
      channel: 'manual',
      delivered: false,
      detail: `Canale email non configurato: ordine segnato come inviato manualmente a ${payload.supplierEmail}.`,
    };
  }

  try {
    const res = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': payload.dispatchId },
      body: JSON.stringify({ type: 'purchase_order.sent', order: payload }),
      // L'invio non deve bloccare la transizione di stato oltre il ragionevole.
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
      return {
        channel: 'email_webhook',
        delivered: false,
        detail: `Invio email fallito (HTTP ${res.status}): ordine comunque segnato come inviato.`,
      };
    }
    return {
      channel: 'email_webhook',
      delivered: true,
      detail: `Ordine inviato via email a ${payload.supplierEmail}.`,
    };
  } catch {
    return {
      channel: 'email_webhook',
      delivered: false,
      detail: 'Invio email non riuscito (timeout/rete): ordine comunque segnato come inviato.',
    };
  }
}
