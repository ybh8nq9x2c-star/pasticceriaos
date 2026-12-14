import { afterEach, describe, expect, it, vi } from 'vitest';
import { getHomePulse } from '../pulse-service';
import { getDecisionPulseRows, getTodayPulseRows } from '../repository';
import { myPulse } from '@/modules/whatsapp/work-service';

vi.mock('@/modules/identity/service', () => ({
  requireSession: async () => ({ organizationId: 'org', userId: 'user', role: 'owner' }),
}));
vi.mock('@/modules/whatsapp/work-service', () => ({ myPulse: vi.fn(async () => []) }));
vi.mock('../repository', () => ({
  getTodayPulseRows: vi.fn(async () => ['piano']),
  getDecisionPulseRows: vi.fn(async () => ['pratica aperta']),
}));

const day = '2026-12-14';
afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });

describe('Aggiornamenti della giornata', () => {
  it('cambia alle 11 e alle 17 a Roma anche quando i dati non cambiano', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(day + 'T09:59:59Z'));
    const morning = await getHomePulse(day);
    vi.setSystemTime(new Date(day + 'T10:00:00Z'));
    const service = await getHomePulse(day);
    expect(service).not.toBe(morning);
    vi.setSystemTime(new Date(day + 'T15:59:59Z'));
    expect(await getHomePulse(day)).toBe(service);
    vi.setSystemTime(new Date(day + 'T16:00:00Z'));
    expect(await getHomePulse(day)).not.toBe(service);
  });

  it('nella coda controlla le sue fonti e registra una correzione esterna', async () => {
    const initial = await getHomePulse(day, { decisions: true, reuseOpenWork: true });
    expect(myPulse).toHaveBeenCalledWith(true);
    expect(await getHomePulse(day, { decisions: true })).toBe(initial);
    expect(myPulse).toHaveBeenLastCalledWith(false);
    expect(getDecisionPulseRows).toHaveBeenCalledWith('org');
    expect(getTodayPulseRows).not.toHaveBeenCalled();
    vi.mocked(getDecisionPulseRows).mockResolvedValueOnce(['pratica chiusa']);
    expect(await getHomePulse(day, { decisions: true })).not.toBe(initial);
    expect(initial).toMatch(/^[a-f0-9]{24}$/);
  });
});
