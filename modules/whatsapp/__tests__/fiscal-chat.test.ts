// IVA in chat (104): il regime si legge, non si cambia; la liquidazione non è di BakeryOS.
// Le cifre con la loro base IVA le prova il collaudo d'integrazione 43-iva-regime.
import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
import { interpret } from '../interpret';
import { CATALOG, TODAY } from './fixtures';
import { signature } from './outcome-signature';

const intentsOf = (text: string) => interpret(text, { today: TODAY, catalog: CATALOG });
const sigs = (text: string) => interpret(text, { today: TODAY, catalog: CATALOG }).map(signature);

describe('IVA in chat', () => {
  it.each(['che regime IVA ho?', 'siamo in regime forfettario?', 'sono nel forfettario?', 'regime fiscale', 'siamo forfettari o ordinari?'])(
    '«%s» legge il regime', (said) => expect(sigs(said)).toEqual(['read:fiscal.regime']));

  it.each(['cambia il regime IVA in forfettario', 'passa al regime ordinario', 'mettiamo il regime fiscale ordinario'])(
    '«%s» rimanda al sito', (said) => expect(sigs(said)).toEqual(['guide:site.vat_regime']));

  it.each(['quanta IVA devo versare questo mese?', 'quanta iva dobbiamo pagare?', 'devo pagare l\'F24?', 'liquidazione iva di novembre'])(
    '«%s» è fuori da BakeryOS', (said) => expect(sigs(said)).toEqual(['guide:none.vat_settlement']));

  it.each([
    ['IVA di novembre?', '2026-11-01'], ['iva del mese', '2026-12-01'], ['riepilogo IVA', '2026-12-01'], ['IVA del mese scorso', '2026-11-01'],
    ['quanta IVA ho a credito a ottobre?', '2026-10-01'], ['IVA sugli acquisti di ottobre', '2026-10-01'], ['IVA sulle vendite', '2026-12-01'],
    ['iva di gennaio', '2026-01-01'], ['IVA di dicembre 2025', '2025-12-01'], ['com\'è l\'IVA questo mese?', '2026-12-01'],
  ])('«%s» legge il riepilogo IVA del mese %s', (said, month) => {
    const [intent] = intentsOf(said);
    expect(intent).toMatchObject({ type: 'read', draft: { actionId: 'fiscal.vat_month', payload: { month } } });
  });

  it('il riepilogo non ruba le altre strade dell’IVA', () => {
    expect(sigs('fammi la liquidazione iva di novembre')).toEqual(['guide:none.vat_settlement']);
    expect(sigs('quanta IVA devo versare a novembre?')).toEqual(['guide:none.vat_settlement']);
    expect(sigs('che regime IVA ho?')).toEqual(['read:fiscal.regime']);
    expect(sigs('cambia il regime IVA in forfettario')).toEqual(['guide:site.vat_regime']);
  });

  it('«regime» delle vendite e le altre letture non cambiano strada', () => {
    expect(sigs('quanto abbiamo venduto ieri?')).toEqual(['read:sales.summary']);
    expect(sigs('quanto abbiamo speso questo mese?')).toEqual(['read:purchases.spend']);
    expect(sigs('quanto devo pagare a Molino?')).toEqual(['guide:none.payments']);
  });
});
