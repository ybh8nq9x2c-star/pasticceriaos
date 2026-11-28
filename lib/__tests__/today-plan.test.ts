import { describe, it, expect } from 'vitest';
import { buildAgenda, dispatchAttention, NEXT_THING_SOURCES, nextThing, tomorrowPickupSuggestion, type TodayFacts } from '../today-plan';
import { DISPATCH_COPY } from '@/modules/ordering/status-display';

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

describe('dispatchAttention (P2 round 2): un avviso per esito, parole da DISPATCH_COPY', () => {
  const o = (id: string, out: string | null) => ({ orderId: id, supplierName: `F-${id}`, dispatchOutcome: out });

  it('solo un ordine manuale: «da inviare a mano», mai «o invio da verificare»', () => {
    const a = dispatchAttention([o('1', 'manual')]);
    expect(a).toHaveLength(1);
    expect(a[0]).toMatchObject({ state: 'manual', severity: 'amber', text: `1 ${DISPATCH_COPY.manual.label.toLowerCase()}`, href: '/orders/1' });
    expect(a[0].text).not.toContain(DISPATCH_COPY.pending.label.toLowerCase());
  });

  it('esito legacy (null) = manuale; solo pendente = da verificare', () => {
    expect(dispatchAttention([o('1', null)]).map((x) => x.state)).toEqual(['manual']);
    const p = dispatchAttention([o('2', 'pending')]);
    expect(p.map((x) => x.state)).toEqual(['pending']);
    expect(p[0].text).not.toContain(DISPATCH_COPY.manual.label.toLowerCase());
  });

  it('esiti misti: avvisi separati, non riuscito per primo e rosso', () => {
    const a = dispatchAttention([o('1', 'manual'), o('2', 'pending'), o('3', 'failed'), o('4', 'pending')]);
    expect(a.map((x) => [x.state, x.severity])).toEqual([['failed', 'red'], ['pending', 'amber'], ['manual', 'amber']]);
    expect(a[0].text).toBe(`1 ${DISPATCH_COPY.failed.label.toLowerCase()}`);
    expect(a[1]).toMatchObject({ text: '2 invii da verificare', detail: 'F-2, F-4', href: '/orders' });
  });

  it('consegnato: nessun avviso', () => {
    expect(dispatchAttention([o('1', 'delivered')])).toEqual([]);
  });
});

describe('nextThing (P8 round 2): mai «Crea il piano» su una lettura fallita', () => {
  it('laboratorio al mattino, riepilogo non letto: nessuna proposta di creare il piano', () => {
    expect(nextThing('laboratorio', 'mattino', { ...base, todayPlanKnown: false })?.kind).not.toBe('create_plan');
  });
  it('controfattuale: riepilogo letto e nessun piano → create_plan', () => {
    expect(nextThing('laboratorio', 'mattino', { ...base, todayPlanKnown: true })?.kind).toBe('create_plan');
  });
});

describe('P8 round 3: nessuna proposta da un\'assenza presunta', () => {
  // il ramo mattutino (e ogni altro) fissato qui: in e2e l'ora è quella del server
  it('riepilogo non letto: mai create_plan, in nessun contesto né momento', () => {
    for (const ctx of ['laboratorio', 'banco', 'titolare'] as const) {
      for (const m of ['mattino', 'servizio', 'sera'] as const) {
        expect(nextThing(ctx, m, { ...base, todayPlanKnown: false })?.kind, `${ctx}/${m}`).not.toBe('create_plan');
      }
    }
  });

  it('ritiri di domani: «Pianifica» solo se il piano manca davvero; con il riepilogo giù solo «verifica»', () => {
    expect(tomorrowPickupSuggestion({ ordersTomorrow: 2, todayPlan: null, todayPlanKnown: true })).toBe('plan');
    expect(tomorrowPickupSuggestion({ ordersTomorrow: 2, todayPlan: null, todayPlanKnown: false })).toBe('check');
    expect(tomorrowPickupSuggestion({ ordersTomorrow: 2, todayPlan: { id: 'p' }, todayPlanKnown: true })).toBe('check');
    expect(tomorrowPickupSuggestion({ ordersTomorrow: 0, todayPlan: null, todayPlanKnown: false })).toBeNull();
  });

  it('i documenti decidono la proposta del titolare: la loro fonte è nell\'indicatore', () => {
    expect(nextThing('titolare', 'servizio', { ...base, docsWithAnomalies: 2 })?.kind).toBe('documents');
    expect(NEXT_THING_SOURCES).toContain('documents');
    expect(NEXT_THING_SOURCES).toContain('summary');
  });
});
