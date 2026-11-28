import { describe, it, expect } from 'vitest';
import { buildAgenda, nextThing, type TodayFacts } from '../today-plan';

const base: TodayFacts = {
  today: '2026-11-27',
  awaitingOrders: [],
  partialOrders: [],
  undeliveredOrders: [],
  pickups: [],
  todayPlan: null,
  pendingPlans: [],
  leftoverProducts: 0,
  docsWithAnomalies: 0,
  expiredLots: 0,
};

describe('nextThing: la prossima cosa dipende da persona e momento', () => {
  const f: TodayFacts = {
    ...base,
    awaitingOrders: [{ id: 'o1', supplierName: 'Latteria Bianchi', expectedDate: '2026-11-27', lines: 6, status: 'confirmed' }],
    pickups: [
      { id: 'p2', customerName: 'Verdi', pickupDate: '2026-11-27', pickupTime: '16:00:00', pieces: 1, status: 'ready' },
      { id: 'p1', customerName: 'Bianchi M.', pickupDate: '2026-11-27', pickupTime: '11:00:00', pieces: 1, status: 'ready' },
      { id: 'p0', customerName: 'Già ritirato', pickupDate: '2026-11-27', pickupTime: '09:00:00', pieces: 1, status: 'delivered' },
    ],
    leftoverProducts: 5,
  };

  it('laboratorio al mattino: ricevi la consegna attesa, con l’ordine precompilato', () => {
    expect(nextThing('laboratorio', 'mattino', f)).toMatchObject({
      title: 'Ricevi Latteria Bianchi',
      detail: 'Consegna attesa oggi · 6 righe · ordine confermato dal fornitore',
      cta: 'Inizia il ricevimento',
      href: '/receipts/new?order=o1',
    });
  });

  it('banco in servizio: il prossimo ritiro non consegnato; la sera: chiudi il banco', () => {
    expect(nextThing('banco', 'servizio', f)?.title).toBe('Ritiro alle 11:00 · Bianchi M.');
    expect(nextThing('banco', 'sera', f)).toMatchObject({ kind: 'close_counter', href: '/banco/chiusura' });
  });

  it('titolare: le eccezioni prima del rito serale', () => {
    const t = { ...f, undeliveredOrders: [{ id: 'o9', supplierName: 'Molino Rossi', outcome: 'failed' }] };
    expect(nextThing('titolare', 'sera', t)?.kind).toBe('retry_dispatch');
    expect(nextThing('titolare', 'sera', f)?.kind).toBe('close_counter');
    expect(nextThing('titolare', 'mattino', base)).toBeNull();
  });

  it('laboratorio senza consegne: conferma la produzione passata prima di quella di oggi', () => {
    const l = { ...base, pendingPlans: [{ id: 'pl1', planDate: '2026-11-26' }], todayPlan: { id: 'pl2', status: 'draft', items: 3 } };
    expect(nextThing('laboratorio', 'mattino', l)?.title).toBe('Conferma la produzione del 26/11');
    expect(nextThing('laboratorio', 'mattino', { ...l, pendingPlans: [] })?.href).toBe('/production/pl2');
  });
});

describe('buildAgenda: niente orari inventati', () => {
  it('ritiri con la loro ora, consegne «oggi», chiusura «stasera»; ordinati', () => {
    const rows = buildAgenda(
      {
        ...base,
        awaitingOrders: [{ id: 'o1', supplierName: 'Bianchi', expectedDate: '2026-11-27', lines: 6, status: 'sent' }],
        pickups: [{ id: 'p1', customerName: 'Rossi', pickupDate: '2026-11-27', pickupTime: '11:00:00', pieces: 2, status: 'ready' }],
        undeliveredOrders: [{ id: 'o2', supplierName: 'Molino', outcome: 'failed' }],
        leftoverProducts: 4,
      },
      'mattino',
    );
    expect(rows.map((r) => r.when)).toEqual(['oggi', 'oggi', '11:00', 'stasera']);
    expect(rows.find((r) => r.key === 'u-o2')).toMatchObject({ state: 'Invio non riuscito', action: 'Riprova invio', tone: 'danger' });
    expect(rows.at(-1)).toMatchObject({ what: 'Chiusura banco · 4 prodotti', state: 'Da fare stasera' });
  });

  it('consegne attese domani non sono nell’agenda di oggi', () => {
    const rows = buildAgenda({ ...base, awaitingOrders: [{ id: 'o1', supplierName: 'B', expectedDate: '2026-11-28', lines: 1, status: 'sent' }] }, 'mattino');
    expect(rows).toEqual([]);
  });
});
