// IVA in chat (104), dal motore vero fino al dato: il regime si legge e non si cambia,
// ogni cifra dice la sua base IVA e la liquidazione resta del commercialista.
// Stesse letture per il titolare e per la sola lettura. Solo identità @example.test.
import { beforeAll, describe, expect, it } from 'vitest';
import * as sales from '@/modules/sales/service';
import { VAT_ESTIMATE_NOTE } from '@/modules/fiscal/monthly';
import { GUIDE } from '../guide';
import { addMember, body, buttonsOf, createWorld, titleId, verbId, type Member, type World } from './world';

let w: World;
let viewer: Member;
const guide = (id: string) => GUIDE.find((g) => g.id === id)!.reply;
const setRegime = async (legal_form: string | null, vat_regime: string | null) => {
  const { error } = await w.db.from('organizations').update({ legal_form, vat_regime }).eq('id', w.orgId);
  if (error) throw error;
};
const regimeNow = async () =>
  (await w.db.from('organizations').select('vat_regime').eq('id', w.orgId).single()).data?.vat_regime ?? null;

beforeAll(async () => {
  w = await createWorld('iva');
  viewer = await addMember(w, 'viewer');
  // Uno scontrino di oggi con importo, perché la lettura delle vendite abbia un valore da dire.
  await w.site(() => sales.ingestSale('manual', {
    externalSaleId: `iva-${Date.now()}`, totalAmount: 6.6,
    lines: [{ externalProductRef: 'Brioche', productName: 'Brioche', recipeId: w.recipes.brioche, quantity: 3, unitPrice: 2.2 }],
  }));
});

describe('IVA in chat', () => {
  it('regime non indicato: le cifre lo dichiarano, la lettura lo dice', async () => {
    await setRegime(null, null);
    expect(body(await w.chat.say('quanto abbiamo venduto oggi?'))).toMatch(/al netto degli annulli, IVA inclusa se la applichi \(regime IVA non indicato\)/u);
    const regime = body(await w.chat.say('che regime IVA ho?'));
    expect(regime).toContain('Regime IVA: non indicato.');
    expect(regime).toContain('Impostazioni → Dati fiscali');
  });

  it('ordinario: vendite IVA inclusa, spesa IVA esclusa, per titolare e sola lettura', async () => {
    await setRegime('srl', 'ordinario');
    for (const chat of [w.chat, viewer.chat]) {
      expect(body(await chat.say('quanto abbiamo venduto oggi?'))).toMatch(/€6,60 al netto degli annulli, IVA inclusa\b/u);
      expect(body(await chat.say('quanto abbiamo speso questo mese?'))).toContain('ai prezzi dell\'ordine (un calcolo), IVA esclusa:');
      expect(body(await chat.say('che regime IVA ho?'))).toContain('Regime IVA: Ordinario.');
    }
  });

  it('forfettario: vendite senza IVA e IVA sugli acquisti dichiarata come costo', async () => {
    await setRegime('ditta_individuale', 'forfettario');
    expect(body(await w.chat.say('quanto abbiamo venduto oggi?'))).toMatch(/al netto degli annulli, senza IVA \(regime forfettario\)/u);
    expect(body(await w.chat.say('quanto abbiamo speso questo mese?'))).toContain('in forfettario l’IVA pagata ai fornitori è un costo in più');
    const regime = body(await w.chat.say('siamo in regime forfettario?'));
    expect(regime).toContain('Regime IVA: Forfettario.');
    expect(regime).toContain('le vendite non hanno IVA');
  });

  it('il margine in chat segue il regime: senza aliquota non lo inventa, con l’aliquota scorpora o somma l’IVA', async () => {
    const { error } = await w.db.from('recipes').update({ sell_price_per_portion: 3.5, vat_rate: null }).eq('id', w.recipes.crostata);
    if (error) throw error;
    await setRegime('srl', 'ordinario');
    // Ordinario senza aliquota di vendita: il prezzo in vetrina non si può scorporare, niente margine.
    const blocked = body(await w.chat.say('che margine ho sulla crostata?'));
    expect(blocked).toContain('prezzo di vendita €3,50');
    expect(blocked).toContain('manca l’aliquota IVA di vendita');
    expect(blocked).not.toContain('→ margine');
    // Con l'aliquota: margine sul prezzo senza IVA (3,50 ÷ 1,10 = 3,18).
    expect((await w.db.from('recipes').update({ vat_rate: 10 }).eq('id', w.recipes.crostata)).error).toBeNull();
    const ordinario = body(await w.chat.say('che margine ho sulla crostata?'));
    expect(ordinario).toContain('→ margine');
    expect(ordinario).toContain('Margine sul prezzo senza IVA: €3,50 in vetrina con IVA al 10% sono €3,18.');
    // Forfettario: l'IVA pagata è un costo; finché manca l'aliquota d'acquisto di un ingrediente non c'è margine.
    await setRegime('ditta_individuale', 'forfettario');
    expect((await w.db.from('ingredient_products').update({ vat_rate: null }).eq('organization_id', w.orgId)).error).toBeNull();
    const missing = body(await w.chat.say('che margine ho sulla crostata?'));
    expect(missing).toMatch(/manca l’aliquota IVA di \d+ ingredient[ei]/u);
    expect(missing).not.toContain('→ margine');
    expect((await w.db.from('ingredient_products').update({ vat_rate: 10 }).eq('organization_id', w.orgId)).error).toBeNull();
    const forfettario = body(await w.chat.say('che margine ho sulla crostata?'));
    expect(forfettario).toContain('→ margine');
    expect(forfettario).toContain('Forfettario: nessuna IVA sulle vendite; il costo comprende l’IVA pagata sugli ingredienti');
  });

  it('«IVA di questo mese?»: stima per aliquota in ordinario, nessuna IVA sulle vendite in forfettario, mai la liquidazione', async () => {
    await setRegime('srl', 'ordinario');
    expect((await w.db.from('recipes').update({ vat_rate: 10 }).eq('id', w.recipes.brioche)).error).toBeNull();
    const ordinario = body(await w.chat.say('IVA di questo mese?'));
    expect(ordinario).toContain('(regime ordinario), stima:');
    // Lo scontrino del mondo: 3 brioche a 2,20 = 6,60 IVA inclusa al 10% → IVA 0,60.
    expect(ordinario).toContain('IVA sulle vendite: 0,60 €');
    expect(ordinario).toContain(VAT_ESTIMATE_NOTE);
    expect(ordinario).not.toMatch(/da versare|detraibile/u);
    for (const who of [viewer]) expect(body(await who.chat.say('riepilogo IVA'))).toContain('(regime ordinario), stima:');
    await setRegime('ditta_individuale', 'forfettario');
    const forfettario = body(await w.chat.say('IVA di questo mese?'));
    expect(forfettario).toContain('le vendite non hanno IVA');
    expect(forfettario).not.toContain('Differenza');
    await setRegime(null, null);
    expect(body(await w.chat.say('IVA di questo mese?'))).toContain('il regime IVA non è indicato');
    // La liquidazione resta fuori.
    expect(body(await w.chat.say('quanta IVA devo versare questo mese?'))).toContain(guide('none.vat_settlement'));
  });

  // ── 106: fattura fotografata. L'IVA si legge dal piede; se non torna l'agente lo CHIEDE. ──
  const invoicePhoto = (number: string, tax10: string, total: string) => [
    'BIANCHI LATTICINI', 'Via Roma 1, Torino', '', 'FATTURA', `Numero: ${number}    Data: 01/12/2026`, '',
    '| Descrizione | Q.tà | U.M. | Prezzo | Importo | IVA |', '|---|---|---|---|---|---|',
    '| Burro | 10 | kg | 9,90 | 99,00 | 10 |', '',
    'Riepilogo IVA', `IVA 10% imponibile 99,00 imposta ${tax10}`, `Totale fattura: ${total}`,
  ].join('\n');
  const vatOf = async (number: string) => {
    const { data, error } = await w.db.from('commercial_documents').select('id, vat_check, total_amount').eq('organization_id', w.orgId).eq('document_number', number).maybeSingle();
    if (error) throw error;
    if (!data) return null;
    const summary = await w.db.from('document_vat_summary').select('vat_rate, taxable_amount, tax_amount, source').eq('document_id', data.id);
    const lines = await w.db.from('document_line_items').select('vat_rate').eq('document_id', data.id);
    return { status: (data.vat_check as { status?: string } | null)?.status ?? null, total: data.total_amount === null ? null : Number(data.total_amount), summary: summary.data ?? [], lineRates: (lines.data ?? []).map((l) => (l.vat_rate === null ? null : Number(l.vat_rate))) };
  };

  it('fattura fotografata con IVA che torna: riepilogo e aliquota di riga salvati, quadratura ok', async () => {
    await setRegime('srl', 'ordinario');
    const preview = await w.chat.photo({ text: invoicePhoto('FT-IVA-0001', '9,90', '108,90') }, 'archivia');
    expect(body(preview)).toContain('IVA letta: 10% imponibile 99,00 €, imposta 9,90 €. Torna con il totale del documento.');
    expect(body(preview)).toContain('Aliquota IVA letta su 1 riga su 1');
    const done = body(await w.chat.tap(verbId(preview, 'confirm')));
    expect(done).toContain('L’IVA del documento torna');
    const saved = await vatOf('FT-IVA-0001');
    expect(saved?.status).toBe('ok');
    expect(saved?.total).toBe(108.9);
    expect(saved?.summary.map((r) => [Number(r.vat_rate), Number(r.taxable_amount), Number(r.tax_amount), r.source])).toEqual([[10, 99, 9.9, 'document_read']]);
    expect(saved?.lineRates).toEqual([10]);
  });

  it('fattura fotografata con IVA che NON torna: l’agente lo chiede, non sceglie una cifra; nulla è salvato prima della risposta', async () => {
    // 10% di 99,00 è 9,90: il foglio dice 19,90 (e il totale 118,90).
    const asked = await w.chat.photo({ text: invoicePhoto('FT-IVA-0002', '19,90', '118,90') }, 'archivia');
    expect(body(asked)).toContain('L\'IVA che leggo sulla fattura non torna');
    expect(body(asked)).toContain('Non scelgo io quale cifra è giusta');
    expect(buttonsOf(asked).buttons.map((b) => b.title)).toEqual(expect.arrayContaining(['IVA da controllare', 'Senza IVA']));
    expect(await vatOf('FT-IVA-0002')).toBeNull();
    const preview = await w.chat.tap(titleId(asked, 'IVA da controllare'));
    expect(body(preview)).toContain('segnata «da controllare»');
    expect(await vatOf('FT-IVA-0002')).toBeNull();
    await w.chat.tap(verbId(preview, 'confirm'));
    const saved = await vatOf('FT-IVA-0002');
    expect(saved?.status).toBe('mismatch');
    expect(saved?.summary.map((r) => Number(r.tax_amount))).toEqual([19.9]);
    // Il mese la dichiara: una fattura con IVA che non torna.
    expect(body(await w.chat.say('IVA di dicembre?'))).toContain('un’IVA che non torna');
  });

  it('«Senza IVA»: la fattura si archivia senza riepilogo e resta fuori dal conto', async () => {
    const asked = await w.chat.photo({ text: invoicePhoto('FT-IVA-0003', '29,90', '128,90') }, 'archivia');
    const preview = await w.chat.tap(titleId(asked, 'Senza IVA'));
    expect(body(preview)).toContain('La salvo senza IVA');
    await w.chat.tap(verbId(preview, 'confirm'));
    const saved = await vatOf('FT-IVA-0003');
    expect(saved?.summary).toEqual([]);
  });

  it('il regime non si cambia dalla chat, neppure dal titolare: rimando al sito, nulla cambia', async () => {
    await setRegime('ditta_individuale', 'forfettario');
    expect(body(await w.chat.say('cambia il regime IVA in ordinario'))).toContain(guide('site.vat_regime'));
    expect(await regimeNow()).toBe('forfettario');
    // Il divieto è nel database: una scrittura con l'identità del canale è respinta (088, P0261).
    await expect(w.channel(async () => {
      const { createClient } = await import('@/lib/supabase/server');
      const { error } = await (await createClient()).from('organizations').update({ vat_regime: 'ordinario' } as never).eq('id', w.orgId);
      if (error) throw error;
    })).rejects.toBeTruthy();
    expect(await regimeNow()).toBe('forfettario');
  });

  it('liquidazione e F24: non sono di BakeryOS, e non diventano un pagamento a un fornitore', async () => {
    for (const said of ['quanta IVA devo versare questo mese?', 'devo pagare l\'F24?']) {
      expect(body(await w.chat.say(said))).toContain(guide('none.vat_settlement'));
    }
  });
});
