import { describe, it, expect } from 'vitest';
import {
  dayMoment,
  defaultContextForRole,
  parseWorkContext,
  resolveWorkContext,
  serializeWorkContext,
} from '../work-context';

const ORG = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

describe('work-context: preferenza di vista, non permesso', () => {
  it('default per ruolo: baker → laboratorio, owner e viewer → titolare', () => {
    expect(defaultContextForRole('baker')).toBe('laboratorio');
    expect(defaultContextForRole('owner')).toBe('titolare');
    expect(defaultContextForRole('viewer')).toBe('titolare');
  });

  it('il cookie è legato all’organizzazione: un’altra org usa il default', () => {
    const raw = serializeWorkContext(ORG, 'banco');
    expect(parseWorkContext(raw, ORG)).toBe('banco');
    expect(parseWorkContext(raw, OTHER)).toBeNull();
    expect(resolveWorkContext(raw, OTHER, 'baker')).toEqual({ context: 'laboratorio', chosen: false });
    expect(resolveWorkContext(raw, ORG, 'owner')).toEqual({ context: 'banco', chosen: true });
  });

  it('valori malformati o sconosciuti ⇒ default (mai un errore)', () => {
    for (const raw of [undefined, null, '', 'banco', `${ORG}:admin`, `${ORG}:`, ':banco', 'x'.repeat(200)]) {
      expect(parseWorkContext(raw, ORG)).toBeNull();
    }
    // il contesto non è un ruolo: anche un viewer può scegliere «banco» (il server rifiuta i gesti)
    expect(resolveWorkContext(serializeWorkContext(ORG, 'banco'), ORG, 'viewer').context).toBe('banco');
  });

  it('momento della giornata (ora di Roma): mattino < 11 ≤ servizio < 17 ≤ sera', () => {
    expect(dayMoment(6)).toBe('mattino');
    expect(dayMoment(10)).toBe('mattino');
    expect(dayMoment(11)).toBe('servizio');
    expect(dayMoment(16)).toBe('servizio');
    expect(dayMoment(17)).toBe('sera');
    expect(dayMoment(23)).toBe('sera');
  });
});
