// =============================================================================
// V5 — email ordine con il link al singolo ordine del portale: test sul
// payload inviato al servizio email, sul gate di inclusione e sull'assenza del
// token nel `detail` (che finisce nello storico) e nei log.
// =============================================================================

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildPortalOrderUrl,
  dispatchOrderToSupplier,
  shouldIncludePortalLink,
  type OrderDispatchPayload,
} from '../order-dispatch';

const TOKEN = 'eyJhbGciOiJIUzI1NiJ9.eyJzdXBwbGllcklkIjoicyJ9.c2lnbmF0dXJh';
const payload = (portalOrderUrl: string | null): OrderDispatchPayload => ({
  orderId: 'po-1',
  dispatchId: 'disp-1',
  supplierName: 'Molino Rossi',
  supplierEmail: 'ordini@molino.example',
  orderDate: '2026-11-26',
  expectedDate: null,
  notes: null,
  lines: [{ name: 'Farina 00', quantity: 25, unit: 'kg', unitPrice: 0.9 }],
  portalOrderUrl,
});

describe('link al singolo ordine', () => {
  it('URL del portale sull’ordine, senza doppie barre', () => {
    expect(buildPortalOrderUrl('https://app.example/', TOKEN, 'po-1')).toBe(`https://app.example/portal/${TOKEN}/orders/po-1`);
  });

  it('incluso solo con portale configurato, URL app valido e portale attivato per il fornitore', () => {
    const ok = { portalConfigured: true, appUrl: 'https://app.example', tokenVersion: 2 };
    expect(shouldIncludePortalLink(ok)).toBe(true);
    expect(shouldIncludePortalLink({ ...ok, portalConfigured: false })).toBe(false);
    expect(shouldIncludePortalLink({ ...ok, appUrl: undefined })).toBe(false);
    expect(shouldIncludePortalLink({ ...ok, appUrl: 'app.example' })).toBe(false);
    expect(shouldIncludePortalLink({ ...ok, tokenVersion: 1 })).toBe(false); // mai generato dal titolare
    expect(shouldIncludePortalLink({ ...ok, tokenVersion: null })).toBe(false);
  });
});

describe('dispatchOrderToSupplier — payload email', () => {
  const realEnv = process.env.ORDER_DISPATCH_WEBHOOK_URL;
  let fetchMock: ReturnType<typeof vi.fn>;
  let logSpy: ReturnType<typeof vi.spyOn>;
  let errSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    process.env.ORDER_DISPATCH_WEBHOOK_URL = 'https://mail.example/hook';
    fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    logSpy.mockRestore();
    errSpy.mockRestore();
    if (realEnv === undefined) delete process.env.ORDER_DISPATCH_WEBHOOK_URL;
    else process.env.ORDER_DISPATCH_WEBHOOK_URL = realEnv;
  });

  it('il corpo porta portalOrderUrl e la chiave d’idempotenza; il detail non contiene il token', async () => {
    const url = buildPortalOrderUrl('https://app.example', TOKEN, 'po-1');
    const res = await dispatchOrderToSupplier(payload(url));
    expect(res.delivered).toBe(true);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(body.type).toBe('purchase_order.sent');
    expect(body.order.portalOrderUrl).toBe(url);
    expect((init.headers as Record<string, string>)['Idempotency-Key']).toBe('disp-1');
    expect(res.detail).not.toContain(TOKEN);
    expect(res.detail).not.toContain('/portal/');
  });

  it('errore HTTP o rete: nessun token nel detail né nei log', async () => {
    const url = buildPortalOrderUrl('https://app.example', TOKEN, 'po-1');
    fetchMock.mockResolvedValueOnce(new Response('no', { status: 502 }));
    const a = await dispatchOrderToSupplier(payload(url));
    fetchMock.mockRejectedValueOnce(new Error(`boom ${url}`));
    const b = await dispatchOrderToSupplier(payload(url));
    for (const r of [a, b]) {
      expect(r.delivered).toBe(false);
      expect(r.detail).not.toContain(TOKEN);
    }
    const logged = [...logSpy.mock.calls, ...errSpy.mock.calls].flat().map(String).join(' ');
    expect(logged).not.toContain(TOKEN);
  });

  it('senza link (portale non attivo): l’email parte con portalOrderUrl null', async () => {
    await dispatchOrderToSupplier(payload(null));
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body)).order.portalOrderUrl).toBeNull();
  });

  it('canale non configurato: manuale, nessuna chiamata, nessun link nel detail', async () => {
    delete process.env.ORDER_DISPATCH_WEBHOOK_URL;
    const res = await dispatchOrderToSupplier(payload(buildPortalOrderUrl('https://app.example', TOKEN, 'po-1')));
    expect(res.channel).toBe('manual');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(res.detail).not.toContain(TOKEN);
  });
});
