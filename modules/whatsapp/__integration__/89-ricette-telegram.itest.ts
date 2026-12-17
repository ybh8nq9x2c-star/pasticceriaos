import { describe, expect, it } from 'vitest';
import { createIngredient, createRecipe, getRecipe, listIngredients, listRecipes } from '@/modules/catalog/service';
import { claudeDepsFromEnv } from '../claude';
import { configurePreparation, listPreparations } from '@/modules/production/preparation-service';
import { TelegramTestChat, tgText, tgVerb, type TelegramSent } from './telegram-chat';
import { addMember, count, createWorld, linkTelegramChat } from './world';

const two = '1) Frolla\nFarina 00 125 g\n0,2 kg burro\n2) Crema\n150ml latte intero\nzucchero 50 g';
const corrections = [
  'Non è quello che ti ho chiesto', 'Continui a non capire', 'Hai capito male',
  'Non intendevo questo', 'Rileggi quello che ti ho mandato',
];
const request = 'Voglio registrare le ricette che ti ho scritto prima';
const refusals = ['Non registrare', 'Non ordinare', 'Non modificare la ricetta'];
const buttons = (out: TelegramSent[]) => out.flatMap(m => m.buttons);
const confirms = (out: TelegramSent[]) => buttons(out).filter(b => b.callback_data.endsWith(':confirm'));
const chatId = () => 89_000_000 + Math.floor(Math.random() * 900_000);

async function scene() {
  const w = await createWorld('ricettetelegram89', { link: false });
  const id = chatId();
  const link = await linkTelegramChat(w, id);
  const tg = new TelegramTestChat(id, w.chat);
  const recipes = () => w.site(() => listRecipes(false));
  const ingredients = () => w.site(() => listIngredients(false));
  const recipe = async (name: string) => {
    const saved = (await recipes()).find(r => r.name === name)!;
    return w.site(() => getRecipe(saved.id));
  };
  const stock = () => count(w, 'inventory_movements');
  const open = () => count(w, 'whatsapp_proposals', q => q.eq('status', 'open'));
  return { w, link, tg, recipes, recipe, ingredients, stock, open };
}

describe('Telegram · importazione di ricette', () => {
  it.each(['haiku', 'hybrid', 'sonnet', 'haiku_sonnet'] as const)('con %s non invia la distinta né le correzioni al modello', async textMode => {
    const { tg, recipes, stock } = await scene();
    const before = await recipes();
    const movements = await stock();
    let calls = 0;
    tg.claude = {
      ...claudeDepsFromEnv({} as NodeJS.ProcessEnv), textMode,
      create: async () => { calls++; throw new Error('Modello disabilitato nel collaudo'); },
    };
    const sheets = two.replace('Frolla', 'Frolla (4 porzioni)').replace('Crema', 'Crema (6 porzioni)');
    expect(tgText(await tg.say(sheets))).toMatch(/Vuoi registrare/iu);
    for (const msg of corrections) expect(confirms(await tg.say(msg))).toHaveLength(0);
    const ready = await tg.say(request);
    expect(confirms(ready)).toHaveLength(2);
    for (const veto of refusals) expect(confirms(await tg.say(veto))).toHaveLength(0);
    expect(calls).toBe(0);
    expect(await recipes()).toEqual(before);
    expect(await stock()).toBe(movements);
  });

  it('due schede senza comando, sei correzioni, porzioni separate e due sole conferme valide', async () => {
    const { w, tg, recipes, recipe, stock, open } = await scene();
    const before = (await recipes()).length;
    const movements = await stock();
    const initial = await tg.say(two);
    expect(tgText(initial)).toMatch(/Frolla[\s\S]*125 g[\s\S]*0,2 kg[\s\S]*Crema[\s\S]*150 ml[\s\S]*50 g[\s\S]*Vuoi registrare/iu);
    expect(confirms(initial)).toHaveLength(0);
    for (const message of corrections) {
      const out = await tg.say(message);
      expect(tgText(out)).toMatch(/Frolla.*Crema.*Vuoi registrare/iu);
      if (message.startsWith('Rileggi')) expect(tgText(out)).toMatch(/125 g[\s\S]*0,2 kg[\s\S]*150 ml[\s\S]*50 g/u);
      expect(tgText(out)).not.toMatch(/negazione|contat|arrivat/iu);
      expect(confirms(out)).toHaveLength(0);
    }
    expect(await open()).toBe(1);
    expect(tgText(await tg.say(request))).toMatch(/porzioni.*Frolla/iu);
    expect(confirms(await tg.tap(buttons(initial)[0].callback_data))).toHaveLength(0);
    const a = await tg.say('8 porzioni');
    expect(tgText(a)).toMatch(/Nuova ricetta «Frolla»[\s\S]*porzioni rende «Crema»/iu);
    expect(confirms(a)).toHaveLength(1);
    const b = await tg.say('5');
    expect(tgText(b)).toContain('Nuova ricetta «Crema»');
    expect(confirms(b)).toHaveLength(1);
    for (const text of ['confermo', 'sì', ...refusals]) {
      const out = await tg.say(text);
      expect(tgText(out)).not.toMatch(/riletto|vuoi registrare|riprendiamo/iu);
    }
    expect(await recipes()).toHaveLength(before);
    await tg.tap(tgVerb(b, 'confirm'));
    await tg.tap(tgVerb(b, 'confirm'));
    expect(await recipes()).toHaveLength(before + 1);
    expect(await recipe('Crema')).toMatchObject({ basePortions: 5, ingredients: [
      { ingredientProductId: w.ingredients.latte, quantity: 150, unit: 'ml' },
      { ingredientProductId: w.ingredients.zucchero, quantity: 50, unit: 'g' },
    ] });
    await tg.tap(tgVerb(a, 'confirm'));
    expect(await recipe('Frolla')).toMatchObject({ basePortions: 8, ingredients: [
      { ingredientProductId: w.ingredients.farina, quantity: 125, unit: 'g' },
      { ingredientProductId: w.ingredients.burro, quantity: 0.2, unit: 'kg' },
    ] });
    expect(await open()).toBe(0);
    expect(await stock()).toBe(movements);
  });

  it('rilegge una richiesta già fraintesa anche senza una domanda ricetta aperta', async () => {
    const { tg, w, link, open, recipes } = await scene();
    const before = await recipes();
    // Simula un turno concluso dal vecchio motore. Solo il testo originale è attendibile.
    await tg.say('ciao');
    const { error } = await w.db.from('whatsapp_events').update({
      transcript: { source: 'typed', text: two }, reply: [{ type: 'text', body: 'Contati o appena arrivati?' }],
    }).eq('link_id', link);
    expect(error).toBeNull();
    const repaired = await tg.say('Hai capito male');
    expect(tgText(repaired)).toMatch(/Frolla[\s\S]*Crema[\s\S]*Vuoi registrare/iu);
    expect(confirms(repaired)).toHaveLength(0);
    expect(await open()).toBe(1);
    const decision = buttons(repaired)[0];
    await tg.say('Non registrare');
    await tg.tap(decision.callback_data);
    expect(await open()).toBe(0);
    expect(tgText(await tg.say(request))).toMatch(/rimandami/iu);
    expect(await recipes()).toEqual(before);
  });

  it('tiene separati un semilavorato e un ingrediente con marchio scelto esplicitamente', async () => {
    const { w, tg, ingredients, stock, recipe } = await scene();
    const cream = await w.site(() => createRecipe({
      name: 'Crema pasticcera', basePortions: 5,
      ingredients: [{ ingredientProductId: w.ingredients.latte, quantity: '3', unit: 'l', sortOrder: 0 }],
    }));
    await w.site(() => configurePreparation({ recipeId: cream.id, unit: 'kg', yieldPerBatch: 5, expiryDays: 2 }));
    const [base] = await w.site(() => listPreparations());
    const before = (await ingredients()).length;
    const movements = await stock();
    const start = await tg.say('Registra la ricetta Paris (6 porzioni)\nCrema pasticcera 125 g\n200 g farina Molino Aurora 00');
    expect(tgText(start)).toMatch(/farina Molino Aurora 00[\s\S]*Farina 00/iu);
    expect(confirms(start)).toHaveLength(0);
    expect(confirms(await tg.say('Latte intero'))).toHaveLength(0);
    const ready = await tg.say('Farina 00');
    expect(tgText(ready)).toMatch(/125 g.*semilavorato.*Crema pasticcera[\s\S]*200 g.*Aurora.*Farina 00/iu);
    expect(await ingredients()).toHaveLength(before);
    expect(tgText(await tg.tap(tgVerb(ready, 'confirm')))).toMatch(/importata/iu);
    expect(await recipe('Paris')).toMatchObject({ ingredients: [
      { ingredientProductId: base.product_id, quantity: 125, unit: 'g' },
      { ingredientProductId: w.ingredients.farina, quantity: 200, unit: 'g' },
    ] });
    expect(await ingredients()).toHaveLength(before);
    expect(await stock()).toBe(movements);
  });

  it('un nuovo ingrediente resta una scelta esplicita, senza prezzo presunto', async () => {
    const { tg, ingredients, recipe } = await scene();
    const before = (await ingredients()).length;
    const ask = await tg.say('Importa ricetta Frollini (8 porzioni)\n2 pezzi Uova Aurora\nBurro 50 g');
    const create = buttons(ask).find(b => b.text === 'Nuovo ingrediente')!;
    expect(confirms(ask)).toHaveLength(0);
    const preview = await tg.tap(create.callback_data);
    expect(tgText(preview)).toMatch(/2 pz.*Uova Aurora.*nuovo ingrediente[\s\S]*senza prezzo/iu);
    expect(await ingredients()).toHaveLength(before);
    await tg.tap(tgVerb(preview, 'confirm'));
    const fresh = (await ingredients()).find(i => i.name === 'Uova Aurora')!;
    expect(fresh).toMatchObject({ unit: 'pz', unitPrice: null });
    expect((await recipe('Frollini')).ingredients[0]).toMatchObject({ ingredientProductId: fresh.id, quantity: 2, unit: 'pz' });
  });

  it('quattro proposte autonome, senza conferma cumulativa, con controllo dei doppioni', async () => {
    const { tg, recipes, open } = await scene();
    const before = await recipes();
    const many = 'Importa queste ricette\n' + ['Sole', 'Luna', 'Stelle', 'Nuvole']
      .map((name, i) => (i + 1) + '. ' + name + ' (4 porzioni)\n100 g burro\n100 g farina 00').join('\n');
    const previews = await tg.say(many);
    expect(confirms(previews)).toHaveLength(4);
    expect(confirms(await tg.say(many))).toHaveLength(0);
    expect(await open()).toBe(4);
    await tg.tap(confirms(previews)[1].callback_data);
    expect(await recipes()).toHaveLength(before.length + 1);
    expect(tgText(await tg.say('Registra ricetta Luna (2 porzioni)\n50 g burro'))).toMatch(/esiste già/iu);
    const repeated = await tg.say('Importa ricette\n1. Alba (2 porzioni)\n50 g burro\n2. ALBA (4 porzioni)\n100 g burro');
    expect(tgText(repeated)).toMatch(/compare più volte/iu);
    expect(confirms(repeated)).toHaveLength(0);
    expect(await open()).toBe(3);
  });

  it('non tratta un reclamo come titolo e non riesegue conteggi o letture', async () => {
    const { tg, w, open, stock } = await scene();
    const before = await stock();
    await tg.say('Inserisci ricetta');
    expect(tgText(await tg.say('Hai capito male'))).toMatch(/Come si chiama/iu);
    await tg.say('Annulla ricetta');
    expect(tgText(await tg.say('Quanto burro ho?'))).toMatch(/12 kg/iu);
    const clarify = await tg.say('Non intendevo questo');
    expect(tgText(clarify)).toMatch(/conteggio.*arrivo/iu);
    expect(confirms(clarify)).toHaveLength(0);
    const preview = await tg.say('Ho contato 7 kg di burro');
    expect(confirms(preview)).toHaveLength(1);
    expect(confirms(await tg.say('Rileggi quello che ti ho mandato'))).toHaveLength(0);
    expect(await open()).toBe(1);
    expect(await stock()).toBe(before);
    const viewer = await addMember(w, 'viewer', { link: false });
    const id = chatId();
    await linkTelegramChat({ ...w, ownerId: viewer.userId }, id);
    const other = new TelegramTestChat(id, viewer.chat);
    expect(tgText(await other.say(request))).toMatch(/rimandami/iu);
    expect(tgText(await other.say(two))).toMatch(/sola lettura/iu);
    expect(await open()).toBe(1);
  });

  it('«sì» prepara una sola scheda. Un divieto riferito a un DDT non chiude la domanda sulle ricette', async () => {
    const { tg, recipes, open, stock } = await scene();
    const before = await recipes();
    const movements = await stock();
    const out = await tg.say('Sabbiata (6 porzioni)\n200 g burro\nFarina 00 440 g');
    expect(tgText(out)).toMatch(/Vuoi registrare questa ricetta/iu);
    expect(confirms(out)).toHaveLength(0);
    for (const msg of ['Non registrare il DDT', 'Non ordinare', 'Non modificare la ricetta']) {
      expect(buttons(await tg.say(msg))).toHaveLength(0);
      expect(await open()).toBe(1);
    }
    const preview = await tg.say('Sì');
    expect(confirms(preview)).toHaveLength(1);
    expect(await recipes()).toEqual(before);
    await tg.tap(tgVerb(preview, 'cancel'));
    await tg.tap(tgVerb(preview, 'confirm'));
    expect(await recipes()).toEqual(before);
    expect(await stock()).toBe(movements);
  });

  it('non riprende dosi diverse solo perché il titolo coincide', async () => {
    const { tg, open, recipes } = await scene();
    const before = await recipes();
    await tg.say(two);
    await tg.say('Frolla (4 porzioni)\nBurro 325 g\nFarina 00 700 g');
    const reply = await tg.say(request);
    expect(tgText(reply)).toMatch(/più messaggi|diversi/iu);
    expect(confirms(reply)).toHaveLength(0);
    expect(await open()).toBe(1);
    expect(await recipes()).toEqual(before);
  });

  it('se il prodotto nasce tra anteprima e conferma non ne crea uno omonimo', async () => {
    const { tg, w, ingredients, recipes } = await scene();
    const before = await recipes();
    const first = await tg.say('Importa ricetta Paradiso (3 porzioni)\nBurro 70 g\n120 g Miele Aurora');
    const ready = await tg.tap(buttons(first).find(b => b.text === 'Nuovo ingrediente')!.callback_data);
    await w.site(() => createIngredient({ name: 'Miele Aurora', unit: 'kg', supplierId: null, unitPrice: '4' }));
    await tg.tap(tgVerb(ready, 'confirm'));
    expect((await ingredients()).filter(i => i.name === 'Miele Aurora')).toHaveLength(1);
    expect(await recipes()).toEqual(before);
  });
});
