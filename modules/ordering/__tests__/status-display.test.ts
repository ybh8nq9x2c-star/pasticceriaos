// =============================================================================
// SPRINT 1 flusso ordini — onestà dello stato "inviato" e pipeline a 3 nodi.
// Logica PURA: garantisce che "Inviato" appaia SOLO con recapito attestato.
// =============================================================================

import { describe, it, expect } from 'vitest';
import {
  DISPATCH_COPY,
  dispatchNotice,
  dispatchState,
  orderStatusBadge,
  needsManualSend,
  pipelineIndex,
  ORDER_PIPELINE,
} from '../status-display';

describe('orderStatusBadge — invio onesto', () => {
  it('draft → Bozza', () => {
    expect(orderStatusBadge('draft', null)).toEqual({ label: 'Bozza', variant: 'gray' });
  });

  it('sent + delivered → "Email inviata" (recapito attestato)', () => {
    expect(orderStatusBadge('sent', 'delivered')).toEqual({
      label: 'Email inviata', variant: 'blue', detail: 'Email inviata',
    });
  });

  it('sent + manual → "Da inviare a mano" (nessun canale)', () => {
    expect(orderStatusBadge('sent', 'manual')).toEqual({
      label: 'Da inviare a mano', variant: 'amber', detail: 'Da inviare a mano',
    });
  });

  it('sent + failed → "Invio non riuscito · riprova o invia a mano" (UX-08: distinto dal manuale)', () => {
    expect(orderStatusBadge('sent', 'failed')).toEqual({
      label: 'Invio non riuscito', variant: 'red', detail: 'Invio non riuscito · riprova o invia a mano',
    });
  });

  it('sent + null (legacy / pre-feature) → NON dice "Email inviata"', () => {
    const b = orderStatusBadge('sent', null);
    expect(b.label).toBe('Da inviare a mano');
    expect(b.detail).not.toContain('inviata');
  });

  it('gli stati non inviati non hanno la frase d\'invio', () => {
    expect(orderStatusBadge('draft', null).detail).toBeUndefined();
    expect(orderStatusBadge('received', 'delivered').detail).toBeUndefined();
  });

  it('confirmed → Confermato (stato legacy, ancora etichettato)', () => {
    expect(orderStatusBadge('confirmed', null)).toEqual({ label: 'Confermato', variant: 'indigo' });
  });

  it('partial → "Parziale" (arrivato solo in parte)', () => {
    expect(orderStatusBadge('partial', null)).toEqual({ label: 'Parziale', variant: 'amber' });
  });

  it('received → Ricevuto; cancelled → Annullato', () => {
    expect(orderStatusBadge('received', null)).toEqual({ label: 'Ricevuto', variant: 'green' });
    expect(orderStatusBadge('cancelled', null)).toEqual({ label: 'Annullato', variant: 'red' });
  });

  it('stato davvero inatteso → badge neutro, nessun crash', () => {
    // cast: simula un valore fuori dal dominio TS (difesa anti-crash residua).
    const b = orderStatusBadge('bogus' as unknown as Parameters<typeof orderStatusBadge>[0], null);
    expect(b).toEqual({ label: 'Stato sconosciuto', variant: 'gray' });
  });
});

describe('needsManualSend', () => {
  it('true solo per ordini sent NON attestati', () => {
    expect(needsManualSend('sent', null)).toBe(true);
    expect(needsManualSend('sent', 'manual')).toBe(true);
    expect(needsManualSend('sent', 'failed')).toBe(true);
    expect(needsManualSend('sent', 'delivered')).toBe(false);
    expect(needsManualSend('draft', null)).toBe(false);
    expect(needsManualSend('received', null)).toBe(false);
  });
});

describe('pipeline a 3 nodi (Bozza → Inviato → Ricevuto)', () => {
  it('ORDER_PIPELINE non contiene confirmed', () => {
    expect(ORDER_PIPELINE).toEqual(['draft', 'sent', 'received']);
  });

  it('confirmed e partial mappano sul passo "Inviato"; cancelled e stati inattesi fuori pipeline', () => {
    expect(pipelineIndex('draft')).toBe(0);
    expect(pipelineIndex('sent')).toBe(1);
    expect(pipelineIndex('confirmed')).toBe(1);
    expect(pipelineIndex('partial')).toBe(1);
    expect(pipelineIndex('received')).toBe(2);
    expect(pipelineIndex('cancelled')).toBe(-1);
    expect(pipelineIndex('bogus' as unknown as Parameters<typeof pipelineIndex>[0])).toBe(-1);
  });

  it('sent + pending (063, esito email non ancora noto) → MAI "Email inviata"', () => {
    expect(orderStatusBadge('sent', 'pending')).toEqual({
      label: 'Invio da verificare', variant: 'amber', detail: 'Ordine salvato · invio da verificare',
    });
    expect(needsManualSend('sent', 'pending')).toBe(true);
  });
});

describe('dispatchNotice (UX-08)', () => {
  it('distingue pending / failed / manual e tace sul recapitato', () => {
    expect(dispatchNotice('sent', 'pending')).toBe('pending');
    expect(dispatchNotice('sent', 'failed')).toBe('failed');
    expect(dispatchNotice('sent', 'manual')).toBe('manual');
    expect(dispatchNotice('sent', null)).toBe('manual');
    expect(dispatchNotice('sent', 'delivered')).toBeNull();
    expect(dispatchNotice('draft', null)).toBeNull();
  });
});

describe('DISPATCH_COPY — lessico effetto · stato · prossimo gesto (V1)', () => {
  it('frasi intere per esito', () => {
    expect(DISPATCH_COPY.delivered.detail).toBe('Email inviata');
    expect(DISPATCH_COPY.pending.detail).toBe('Ordine salvato · invio da verificare');
    expect(DISPATCH_COPY.failed.detail).toBe('Invio non riuscito · riprova o invia a mano');
    expect(DISPATCH_COPY.manual.detail).toBe('Da inviare a mano');
  });

  it('«riprova» solo dove esiste il tentativo guidato (failed)', () => {
    for (const [state, c] of Object.entries(DISPATCH_COPY)) {
      const mentionsRetry = /riprova/i.test(c.label) || /riprova/i.test(c.detail);
      expect(mentionsRetry).toBe(state === 'failed');
    }
  });

  it('la forma breve è sempre l\'inizio della frase intera o il suo stato', () => {
    for (const c of Object.values(DISPATCH_COPY)) {
      expect(c.detail.toLowerCase()).toContain(c.label.toLowerCase());
    }
  });

  it('dispatchState normalizza null/legacy su manual', () => {
    expect(dispatchState(null)).toBe('manual');
    expect(dispatchState('manual')).toBe('manual');
    expect(dispatchState('delivered')).toBe('delivered');
    expect(dispatchState('pending')).toBe('pending');
    expect(dispatchState('failed')).toBe('failed');
  });
});
