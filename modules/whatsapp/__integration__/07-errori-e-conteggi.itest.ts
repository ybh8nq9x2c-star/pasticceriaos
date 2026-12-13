// Errori del fornitore di trascrizione e del database (mai dati inventati) e
// conteggio MISURATO delle chiamate MiMo per ogni tipo di messaggio.
import { randomBytes } from 'node:crypto';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import * as catalog from '@/modules/catalog/service';
import * as pdfText from '@/modules/goods-receipts/pdf-text';
import * as inventory from '@/modules/inventory/service';
import * as sales from '@/modules/sales/service';
import { BusinessRuleError, mapSupabaseError } from '@/lib/errors';
import { aiCalls, body, buttonsOf, count, createWorld, pdf, png, stockOf, titleId, verbId, type World } from './world';

let w: World;
beforeAll(async () => { w = await createWorld('err'); });
afterEach(() => { vi.restoreAllMocks(); });

const proposals = () => count(w, 'whatsapp_proposals');
const lastCall = async () => {
  const { data } = await w.db.from('whatsapp_ai_calls').select('*').eq('organization_id', w.orgId).order('created_at', { ascending: false }).limit(1).single();
  return data as Record<string, unknown>;
};

describe('errori di MiMo: tecnico, vuoto e troncato sono tre cose diverse', () => {
  it.each([
    ['timeout', 'timeout'], ['errore HTTP', 'http'], ['risposta che non è il JSON previsto', 'non_json'],
  ] as const)('%s su un vocale: problema tecnico dichiarato, non «vocale vuoto»; nessuna proposta', async (_name, fail) => {
    const before = await proposals();
    const out = await w.chat.voice({ fail });
    expect(body(out)).toMatch(/problema tecnico/);
    expect(body(out)).toMatch(/Non significa che fosse vuoto/);
    expect(body(out)).not.toMatch(/non sento parole/);
    expect(out.every((m) => m.type === 'text')).toBe(true);
    expect(await proposals()).toBe(before);
    expect((await lastCall()).outcome).toBe('errore_tecnico');
  });

  it('timeout su una foto: stessa distinzione', async () => {
    const out = await w.chat.photo({ fail: 'timeout' }, 'archivia');
    expect(body(out)).toMatch(/problema tecnico/);
    expect(body(out)).toMatch(/Non significa che fosse vuota/);
    expect(await count(w, 'commercial_documents')).toBe(0);
  });

  it('nessun testo leggibile: lo dice, senza chiamarlo errore tecnico', async () => {
    const voice = await w.chat.voice({ text: '', status: 'senza_contenuto_leggibile' });
    expect(body(voice)).toMatch(/non sento parole comprensibili/);
    expect(body(voice)).not.toMatch(/problema tecnico/);
    const photo = await w.chat.photo({ text: '', status: 'senza_contenuto_leggibile' });
    expect(body(photo)).toMatch(/non c'è testo leggibile/);
    expect((await lastCall()).outcome).toBe('senza_contenuto_leggibile');
  });

  it('risposta interrotta dal limite di output: non è un documento completo, non si usa', async () => {
    const before = await proposals();
    const out = await w.chat.photo({ fail: 'troncata' }, 'archivia');
    expect(body(out)).toMatch(/si è interrotta prima della fine/);
    expect(await proposals()).toBe(before);
    expect(await count(w, 'commercial_documents')).toBe(0);
    const call = await lastCall();
    expect(call.outcome).toBe('troncata');
    expect(call.output_tokens).toBe(8000);
  });

  it('lettura parziale: si dichiara cosa manca e si chiede solo quello', async () => {
    const out = await w.chat.voice({ text: 'domani [inaudibile] brioche', issues: [{ where: 'quantità delle brioche', kind: 'inaudibile' }] });
    expect((await lastCall()).outcome).toBe('parziale');
    expect(body(out)).toMatch(/\?/);
    expect(out.some((m) => m.type === 'buttons' && m.buttons.some((b) => b.id.endsWith(':confirm')))).toBe(false);
    await w.db.from('whatsapp_proposals').update({ status: 'cancelled' }).eq('organization_id', w.orgId).eq('status', 'open');
  });

  it('dopo un errore tecnico lo stesso file si rilegge (l\'errore non è stato salvato come «vuoto»)', async () => {
    const bytes = randomBytes(80);
    const calls = w.chat.mimoCalls;
    await w.chat.voice({ fail: 'http' }, bytes);
    const again = await w.chat.voice({ text: 'quante brioche abbiamo in programma domani' }, bytes);
    // Il primo vocale: errore e un secondo tentativo (anch'esso fallito); il secondo vocale si rilegge.
    expect(w.chat.mimoCalls).toBe(calls + 3);
    expect(body(again)).not.toMatch(/problema tecnico/);
  });

  it('file non scaricabile da WhatsApp: nessuna chiamata, nessuna lettura inventata', async () => {
    const calls = w.chat.mimoCalls;
    const message = w.chat.voiceMessage(null);
    w.chat.media.delete(message.media!.id);
    const out = await w.chat.deliver(message);
    expect(body(out)).toMatch(/Non riesco a scaricare il vocale/);
    expect(w.chat.mimoCalls).toBe(calls);
  });

  it('lettura non configurata in questo ambiente: lo dice, zero chiamate di rete', async () => {
    const calls = w.chat.mimoCalls;
    const deps = w.chat.deps();
    const original = w.chat.deps.bind(w.chat);
    w.chat.deps = () => ({ ...deps, mimo: { ...deps.mimo, baseUrl: undefined } });
    try {
      const out = await w.chat.voice(null);
      expect(body(out)).toMatch(/non è attiva in questo ambiente/);
      expect(w.chat.mimoCalls).toBe(calls);
    } finally { w.chat.deps = original; }
  });

  it('le misure non contengono trascrizioni né file; i log ordinari non contengono il parlato', async () => {
    const logs: string[] = [];
    for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => { logs.push(args.map((a) => typeof a === 'string' ? a : JSON.stringify(a)).join(' ')); });
    }
    const secret = 'segretissimo marzapane';
    const out = await w.chat.voice({ text: `domani quaranta brioche ${secret}` });
    await w.chat.voice({ fail: 'non_json' });
    vi.restoreAllMocks();
    expect(logs.join('\n')).not.toContain('marzapane');
    expect(logs.join('\n')).not.toContain('quaranta');
    const call = await lastCall();
    expect(Object.keys(call).sort()).toEqual(['cost', 'created_at', 'event_id', 'id', 'input_tokens', 'latency_ms', 'mode', 'model', 'organization_id', 'outcome', 'output_tokens']);
    const { data } = await w.db.from('whatsapp_ai_calls').select('model, mode, input_tokens, output_tokens, latency_ms').eq('organization_id', w.orgId).eq('outcome', 'leggibile').order('created_at', { ascending: false }).limit(1).single();
    expect(data).toMatchObject({ model: 'mimo-v2.6-flash', mode: 'audio', input_tokens: 1200, output_tokens: 80 });
    expect(typeof data!.latency_ms).toBe('number');
    if (out.some((m) => m.type === 'buttons')) await w.chat.tap(verbId(out, 'cancel'));
  });
});

describe('errori del gestionale: mai un dato inventato', () => {
  it('lettura fallita: «non ho un valore», non zero', async () => {
    vi.spyOn(inventory, 'getIngredientAnswer').mockRejectedValue(new Error('connection reset by peer'));
    const out = await w.chat.say('Quanto burro abbiamo?');
    expect(body(out)).toMatch(/Non ho un valore da darti/);
    expect(body(out)).not.toMatch(/\d\s*kg/);
    expect(body(out)).not.toMatch(/connection reset/);
  });

  it('riepilogo non preparabile: nessuna proposta, nessun pulsante', async () => {
    const before = await proposals();
    vi.spyOn(inventory, 'getIngredientAnswer').mockRejectedValue(new Error('timeout del database'));
    const out = await w.chat.say('Ho contato 9 kg di burro');
    expect(body(out)).toMatch(/Non ho preparato nulla/);
    expect(out.every((m) => m.type === 'text')).toBe(true);
    expect(await proposals()).toBe(before);
  });

  const deductions = () => count(w, 'finished_goods_movements', q => q.eq('recipe_id', w.recipes.brioche).eq('movement_type', 'sale_deduction'));
  it('vendita interrotta prima della scrittura. Il recupero conserva la chiave e la conferma dei pezzi oltre il saldo', async () => {
    const before = await count(w, 'sales');
    const had = await deductions();
    const out = await w.chat.say('Venduto 2 brioche');
    expect(buttonsOf(out).buttons[0].title).toBe('Vendi comunque');
    const spy = vi.spyOn(sales, 'ingestSale').mockRejectedValueOnce(new Error('socket hang up'));
    const tapped = await w.chat.tap(verbId(out, 'confirm'));
    expect(body(tapped)).toMatch(/Non ho ancora la conferma dell'esito/);
    expect(body(tapped)).not.toMatch(/Registrato|Salvato|Vendita salvata|Giacenza aggiornata/i);
    expect(body(tapped)).not.toMatch(/socket hang up/);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(await count(w, 'sales')).toBe(before);
    expect(await deductions()).toBe(had);
    const again = await w.chat.tap(verbId(out, 'confirm'));
    expect(body(again)).toMatch(/è registrata, una volta sola/);
    expect(spy).toHaveBeenCalledTimes(2);
    expect(spy.mock.calls[0][1]).toEqual(spy.mock.calls[1][1]);
    expect(body(await w.chat.tap(verbId(out, 'confirm')))).toMatch(/Già fatto, non lo ripeto/);
    expect(await count(w, 'sales')).toBe(before + 1);
    expect(await deductions()).toBe(had + 1);
    const { data } = await w.db.from('whatsapp_proposals').select('status, receipt').eq('organization_id', w.orgId).order('created_at', { ascending: false }).limit(1).single();
    expect(data).toMatchObject({ status: 'applied', receipt: expect.anything() });
  });

  it('R4 · errore tecnico durante la conferma di uno scarto (ora CON chiave di comando): niente «salvato», l\'esito lo verifica il recupero e lo scarto è uno solo', async () => {
    const before = (await stockOf(w, w.ingredients.burro))!;
    const wastes = () => count(w, 'inventory_movements', (q) => q.eq('ingredient_product_id', w.ingredients.burro).eq('movement_type', 'waste'));
    const had = await wastes();
    const out = await w.chat.say('Butto 1 kg di burro scaduto');
    const spy = vi.spyOn(inventory, 'recordStockExit').mockRejectedValueOnce(new Error('socket hang up'));
    const tapped = await w.chat.tap(verbId(out, 'confirm'));
    expect(body(tapped)).toMatch(/Non ho ancora la conferma dell'esito/);
    expect(body(tapped)).not.toMatch(/Registrato|Salvato|scarto di .* salvato|Giacenza aggiornata/i);
    expect(body(tapped)).not.toMatch(/socket hang up/);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(await stockOf(w, w.ingredients.burro)).toBe(before);
    // Al passaggio successivo l'esito viene verificato con la stessa chiave: uno scarto, non due.
    const again = await w.chat.tap(verbId(out, 'confirm'));
    expect(body(again)).toMatch(/è registrata, una volta sola/);
    expect(await wastes()).toBe(had + 1);
    expect(await stockOf(w, w.ingredients.burro)).toBe(before - 1);
    const third = await w.chat.tap(verbId(out, 'confirm'));
    expect(body(third)).toMatch(/Già fatto, non lo ripeto/);
    expect(await wastes()).toBe(had + 1);
    expect(await stockOf(w, w.ingredients.burro)).toBe(before - 1);
  });

  it('errore tecnico durante la conferma di un conteggio (azione CON chiave di comando): niente «Salvato», l\'esito lo verifica il recupero e il movimento è uno solo', async () => {
    const before = (await stockOf(w, w.ingredients.burro))!;
    const movements = () => count(w, 'inventory_movements', (q) => q.eq('ingredient_product_id', w.ingredients.burro).eq('movement_type', 'manual_adjustment'));
    const had = await movements();
    const out = await w.chat.say('Ho contato 9 kg di burro');
    const spy = vi.spyOn(inventory, 'adjustStockToCount').mockRejectedValueOnce(new Error('socket hang up'));
    const tapped = await w.chat.tap(verbId(out, 'confirm'));
    expect(body(tapped)).toMatch(/Non ho ancora la conferma dell'esito/);
    expect(body(tapped)).not.toMatch(/Registrato|Salvato|conteggio salvato|Giacenza aggiornata/i);
    expect(body(tapped)).not.toMatch(/socket hang up/);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(await stockOf(w, w.ingredients.burro)).toBe(before);
    // Al passaggio successivo l'esito viene verificato con la stessa chiave: una scrittura, non due.
    const again = await w.chat.tap(verbId(out, 'confirm'));
    expect(body(again)).toMatch(/è registrata, una volta sola/);
    expect(await movements()).toBe(had + 1);
    expect(await stockOf(w, w.ingredients.burro)).toBe(9);
    const third = await w.chat.tap(verbId(out, 'confirm'));
    expect(body(third)).toMatch(/Già fatto, non lo ripeto/);
    expect(await movements()).toBe(had + 1);
    await w.site(() => inventory.adjustStockToCount({ ingredientProductId: w.ingredients.burro, countedQuantity: String(before), unit: 'kg' }));
  });

  it('regola del gestionale violata alla conferma: «Non fatto», con il motivo del servizio', async () => {
    const out = await w.chat.say('Ho contato 9 kg di burro');
    vi.spyOn(inventory, 'adjustStockToCount').mockRejectedValue(new BusinessRuleError('Giacenza bloccata per inventario in corso.'));
    const tapped = await w.chat.tap(verbId(out, 'confirm'));
    expect(body(tapped)).toMatch(/^Non fatto: Giacenza bloccata per inventario in corso\./);
  });

  // 3 dicembre, banco Telegram: uno schema non allineato ha portato in chat «column … does not exist».
  // Il servizio non lancia un Error qualunque: lancia l'errore del database GIÀ incartato come errore
  // dell'app, e così passava per una regola del gestionale. Nomi di fantasia, stessa forma.
  const INTERNAL = /column|relation|does not exist|fetch failed|sample_/i;
  const missingColumn = () => mapSupabaseError({ code: '42703', message: 'column sample_documents.sample_hash does not exist' });

  it('errore del database senza regola mentre prepara il riepilogo: nessun testo tecnico in chat, nessuna proposta', async () => {
    const before = await proposals();
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(inventory, 'getIngredientAnswer').mockRejectedValue(missingColumn());
    const out = await w.chat.say('Ho contato 9 kg di burro');
    expect(body(out)).not.toMatch(INTERNAL);
    expect(body(out)).toMatch(/problema tecnico/);
    expect(body(out)).toMatch(/Non ho preparato nulla/);
    expect(out.every((m) => m.type === 'text')).toBe(true);
    expect(await proposals()).toBe(before);
    // Nei log resta il codice, non il testo dell'errore.
    expect(JSON.stringify(logged.mock.calls)).toMatch(/42703/);
    expect(JSON.stringify(logged.mock.calls)).not.toMatch(INTERNAL);
  });

  it('errore del database senza regola su una domanda: «non ho un valore», senza testo tecnico', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(inventory, 'getIngredientAnswer').mockRejectedValue(missingColumn());
    const out = await w.chat.say('Quanto burro abbiamo?');
    expect(body(out)).not.toMatch(INTERNAL);
    expect(body(out)).toMatch(/Non ho un valore da darti/);
  });

  it('vendita salvata con risposta persa. Il secondo tocco recupera la ricevuta senza ripetere lo scarico', async () => {
    const before = await count(w, 'sales');
    const had = await deductions();
    const out = await w.chat.say('Venduto 2 brioche');
    const real = sales.ingestSale;
    const spy = vi.spyOn(sales, 'ingestSale').mockImplementation(async (...args) => {
      await real(...args);
      throw new Error('risposta persa dopo il commit');
    });
    const key = verbId(out, 'confirm');
    expect(body(await w.chat.tap(key))).toMatch(/Non ho ancora la conferma dell'esito/);
    expect(await count(w, 'sales')).toBe(before + 1);
    expect(await deductions()).toBe(had + 1);
    const reply = body(await w.chat.tap(key));
    expect(reply).toMatch(/è registrata, una volta sola/);
    expect(reply).toMatch(/Vendita salvata/);
    expect(body(await w.chat.tap(key))).toMatch(/Già fatto, non lo ripeto/);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(await count(w, 'sales')).toBe(before + 1);
    expect(await deductions()).toBe(had + 1);
  });

  it('database irraggiungibile durante la conferma: esito NON certo, mai «Non fatto» né il testo di rete', async () => {
    const before = await count(w, 'sales');
    const had = await deductions();
    const out = await w.chat.say('Venduto 2 brioche');
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    // Così arriva davvero un errore di rete da supabase-js: un oggetto errore senza codice.
    vi.spyOn(sales, 'ingestSale').mockRejectedValue(mapSupabaseError({ message: 'TypeError: fetch failed' }));
    const tapped = await w.chat.tap(verbId(out, 'confirm'));
    expect(body(tapped)).not.toMatch(INTERNAL);
    expect(body(tapped)).not.toMatch(/Non fatto/);
    expect(body(tapped)).toMatch(/Non ho ancora la conferma dell'esito/);
    vi.restoreAllMocks();
    expect(await count(w, 'sales')).toBe(before);
    expect(await deductions()).toBe(had);
    expect(body(await w.chat.tap(verbId(out, 'confirm')))).toMatch(/è registrata, una volta sola/);
    expect(body(await w.chat.tap(verbId(out, 'confirm')))).toMatch(/Già fatto, non lo ripeto/);
    expect(await count(w, 'sales')).toBe(before + 1);
    expect(await deductions()).toBe(had + 1);
  });

  it('regola del gestionale sollevata dal database (codice P0…): il motivo resta detto', async () => {
    const out = await w.chat.say('Ho contato 9 kg di burro');
    vi.spyOn(inventory, 'adjustStockToCount').mockRejectedValue(mapSupabaseError({ code: 'P0212', message: 'Giacenza bloccata per inventario in corso.' }));
    const tapped = await w.chat.tap(verbId(out, 'confirm'));
    expect(body(tapped)).toMatch(/^Non fatto: Giacenza bloccata per inventario in corso\./);
  });

  it('gestionale irraggiungibile all\'arrivo del messaggio: lo dice e non fa nulla', async () => {
    const before = await proposals();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(catalog, 'listIngredients').mockRejectedValue(new Error('ECONNREFUSED'));
    const out = await w.chat.say('Domani 40 brioche');
    expect(body(out)).toMatch(/Non ho eseguito nessuna operazione/);
    expect(await proposals()).toBe(before);
    const { data } = await w.db.from('whatsapp_events').select('status').eq('organization_id', w.orgId).order('created_at', { ascending: false }).limit(1).single();
    expect(data!.status).toBe('failed');
  });
});

describe('chiamate MiMo misurate', () => {
  it('tabella dei conteggi per tipo di messaggio', async () => {
    const m = await createWorld('cnt');
    const measured: Record<string, number> = {};
    const rows: Record<string, number> = {};
    const measure = async (name: string, fn: () => Promise<unknown>) => {
      const calls = m.chat.mimoCalls;
      const logged = await aiCalls(m);
      await fn();
      measured[name] = m.chat.mimoCalls - calls;
      rows[name] = (await aiCalls(m)) - logged;
    };
    let out = await m.chat.say('ciao');
    await measure('testo digitato (scrittura)', async () => { out = await m.chat.say('Domani 40 brioche'); });
    await measure('domanda scritta', () => m.chat.say('Quanto burro abbiamo?'));
    await measure('tap «Correggi» + correzione scritta', async () => { await m.chat.tap(verbId(out, 'fix')); out = await m.chat.say('60 brioche'); });
    await measure('tap di conferma', () => m.chat.tap(verbId(out, 'confirm')));
    await measure('tap di annullamento', async () => { const o = await m.chat.say('Ho contato 9 kg di mandorle'); await m.chat.tap(verbId(o, 'cancel')); });
    await measure('tap di scelta', async () => { const o = await m.chat.say('8 kg di mandorle'); await m.chat.tap(buttonsOf(o).buttons[0].id); await m.db.from('whatsapp_proposals').update({ status: 'cancelled' }).eq('organization_id', m.orgId).eq('status', 'open'); });

    const voice = m.chat.voiceMessage({ text: 'dopodomani due [inaudibile] di brioche', issues: [{ where: 'dopo «due»', kind: 'inaudibile' }] });
    await measure('nuovo vocale', () => m.chat.deliver(voice));
    await measure('risposta scritta al chiarimento', async () => { out = await m.chat.say('infornate'); });
    await measure('riconsegna dello stesso vocale', () => m.chat.deliver(voice));
    await measure('conferma dopo il vocale', () => m.chat.tap(verbId(out, 'confirm')));

    const bytes = png(424242);
    const sheet = { text: 'DOCUMENTO DI TRASPORTO (DDT)\nBIANCHI LATTICINI\nNumero: DDT-2026-0900    Data: 01/12/2026\n1     Burro lotto BU26-0900        10 kg    8,50      85,00' };
    let choice = await m.chat.photo(sheet, null, bytes);
    measured['nuova foto'] = 1 - (2 - m.chat.mimoCalls); // 2 = vocale + questa foto
    await measure('tap sulla domanda della foto (riuso della lettura)', async () => { out = await m.chat.tap(titleId(choice, 'Archivia')); });
    await measure('stessa foto rimandata (stessi byte)', async () => { choice = await m.chat.photo(null, 'archivia', bytes); });
    await measure('conferma di archiviazione', () => m.chat.tap(verbId(out, 'confirm')));
    await measure('foto tagliata', () => m.chat.photo({ text: 'Piano\nBrioche 40\nCornetti', issues: [{ where: 'bordo inferiore', kind: 'fonte_tagliata' }] }, 'piano di sabato'));
    await measure('nuova foto perché l\'originale era tagliata', async () => { out = await m.chat.photo({ text: 'Piano\nBrioche 40\nCornetti vuoti 24' }, 'piano di sabato'); });
    await m.chat.tap(verbId(out, 'cancel'));
    await measure('foto di una ricetta (nessuna AI a cascata)', async () => { out = await m.chat.photo({ text: 'Ricetta\nFrolla alle mandorle (10 porzioni)\n500 g farina 00\n250 g burro\n100 g mandorle' }); });
    await measure('conferma importazione ricetta', () => m.chat.tap(verbId(out, 'confirm')));
    vi.spyOn(pdfText, 'extractPdfText').mockResolvedValue(sheet.text.replace('0900', '0901'));
    await measure('PDF con testo (parser esistente)', () => m.chat.deliver(m.chat.pdfMessage(pdf(['DDT']), 'archivia')));

    expect(measured).toEqual({
      'testo digitato (scrittura)': 0,
      'domanda scritta': 0,
      'tap «Correggi» + correzione scritta': 0,
      'tap di conferma': 0,
      'tap di annullamento': 0,
      'tap di scelta': 0,
      'nuovo vocale': 1,
      'risposta scritta al chiarimento': 0,
      'riconsegna dello stesso vocale': 0,
      'conferma dopo il vocale': 0,
      'nuova foto': 1,
      'tap sulla domanda della foto (riuso della lettura)': 0,
      'stessa foto rimandata (stessi byte)': 0,
      'conferma di archiviazione': 0,
      'foto tagliata': 1,
      'nuova foto perché l\'originale era tagliata': 1,
      'foto di una ricetta (nessuna AI a cascata)': 1,
      'conferma importazione ricetta': 0,
      'PDF con testo (parser esistente)': 0,
    });
    // Il registro delle misure conta le stesse chiamate (una riga per chiamata).
    const withoutPhoto = Object.fromEntries(Object.entries(measured).filter(([name]) => name !== 'nuova foto'));
    expect(rows).toEqual(withoutPhoto);
    expect(await aiCalls(m)).toBe(m.chat.mimoCalls);
    expect(m.chat.mimoCalls).toBe(5);
    console.info('[collaudo] chiamate MiMo misurate', JSON.stringify(measured));
  });
});

describe('limite di messaggi', () => {
  it('oltre il limite al minuto risponde di aspettare e non prepara nulla', async () => {
    const r = await createWorld('rate');
    r.chat.ratePerMinute = 3;
    const outs: string[] = [];
    for (let i = 0; i < 6; i++) outs.push(body(await r.chat.say('Quanto burro abbiamo?')));
    expect(outs.filter((o) => /Troppi messaggi/.test(o)).length).toBeGreaterThanOrEqual(2);
    expect(outs[0]).not.toMatch(/Troppi messaggi/);
    const late = await r.chat.say('Ho contato 9 kg di burro');
    expect(body(late)).toMatch(/Troppi messaggi/);
    expect(await count(r, 'whatsapp_proposals')).toBe(0);
  });
});
