import { describe, expect, it } from 'vitest';
import { pathToStatus } from '../status-path';

describe('pathToStatus: i passi impliciti di un fatto già avvenuto', () => {
  it('confermata e ritirata: in produzione, pronta, consegnata', () => {
    expect(pathToStatus('confirmed', 'delivered')).toEqual(['in_production', 'ready', 'delivered']);
    expect(pathToStatus('confirmed', 'ready')).toEqual(['in_production', 'ready']);
    expect(pathToStatus('in_production', 'delivered')).toEqual(['ready', 'delivered']);
  });
  it('un passo ammesso resta un passo', () => {
    expect(pathToStatus('pending', 'confirmed')).toEqual(['confirmed']);
    expect(pathToStatus('ready', 'delivered')).toEqual(['delivered']);
    expect(pathToStatus('confirmed', 'cancelled')).toEqual(['cancelled']);
  });
  it('da «Da confermare» non si salta la conferma: è una decisione, non un fatto implicito', () => {
    expect(pathToStatus('pending', 'delivered')).toBeNull();
    expect(pathToStatus('pending', 'ready')).toBeNull();
  });
  it('mai all\'indietro, mai da uno stato chiuso, mai un annullo dopo «Pronto»', () => {
    expect(pathToStatus('ready', 'confirmed')).toBeNull();
    expect(pathToStatus('delivered', 'ready')).toBeNull();
    expect(pathToStatus('cancelled', 'delivered')).toBeNull();
    expect(pathToStatus('ready', 'cancelled')).toBeNull();
    expect(pathToStatus('ready', 'ready')).toEqual([]);
  });
});
