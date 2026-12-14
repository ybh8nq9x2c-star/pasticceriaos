// PROVA `CHANNEL_TEXT_AI` (understand.ts): ogni frase libera di Telegram passa da un modello, dall'ingresso Telegram
// vero (`handleTelegramUpdate`) sullo stack locale. Il modello è FINTO e conta le chiamate: qui si prova che cosa fa
// BakeryOs della sua uscita (scelta del modello, controlli, ripieghi, riconsegna, doppio tocco), non la sua qualità,
// che si misura con `scripts/channel-ai/tiers.itest.ts`. Solo dati sintetici @example.test; nessuna frase della riserva.
import { beforeAll, describe, expect, it } from 'vitest';
import type Anthropic from '@anthropic-ai/sdk';
import { claudeDepsFromEnv, type ClaudeDeps } from '../claude';
import { DEEP_PROMPT, FAST_PROMPT } from '../understand';
import { TelegramTestChat, tgText, tgVerb, type TelegramSent } from './telegram-chat';
import { count, createWorld, linkTelegramChat, stockOf, type World } from './world';

type Scripted = 'truncated' | object | 'timeout' | 'garbage';
interface Call { model: string; fast: boolean; text: string }

const CHAT = 48_000_000 + Math.floor(Math.random() * 900_000);
let w: World;
let tg: TelegramTestChat;
const calls: Call[] = [];
const queue: Record<'fast' | 'deep', Scripted[]> = { fast: [], deep: [] };

function deps(mode: ClaudeDeps['textMode']): ClaudeDeps {
  return {
    ...claudeDepsFromEnv({} as NodeJS.ProcessEnv), textMode: mode,
    create: async (request) => {
      const fast = request.system === FAST_PROMPT;
      expect([FAST_PROMPT, DEEP_PROMPT]).toContain(request.system);
      const said = (request.messages[0].content as Anthropic.TextBlockParam[])[0].text;
      calls.push({ model: request.model, fast, text: said });
      const reply = queue[fast ? 'fast' : 'deep'].shift();
      if (!reply) throw new Error(`nessuna risposta preparata (${fast ? 'Haiku' : 'Sonnet'}) per: ${said}`);
      if (reply === 'timeout') throw Object.assign(new Error('timeout'), { name: 'TimeoutError' });
      const textOut = reply === 'garbage' ? 'non è JSON' : JSON.stringify(reply);
      return {
        id: 'msg_sintetico', type: 'message', role: 'assistant', model: request.model, stop_reason: reply === 'truncated' ? 'max_tokens' : 'end_turn', stop_sequence: null,
        content: [{ type: 'text', text: textOut, citations: null }], usage: { input_tokens: 900, output_tokens: 30 },
      } as unknown as Anthropic.Message;
    },
  };
}
const said = (tipo: string, frase = '', manca = 'nessuno') => ({ tipo, frase, manca });
const show = (label: string, out: TelegramSent[]) => {
  const buttons = out.flatMap((m) => m.buttons).map((b) => `[${b.text}]`).join(' ');
  console.info(`\n── ${label} ──\n${tgText(out)}${buttons ? `\n   ${buttons}` : ''}\n──`);
  return tgText(out);
};
const proposals = () => count(w, 'whatsapp_proposals');
const cancelAll = async () => { await w.db.from('whatsapp_proposals').update({ status: 'cancelled' }).eq('organization_id', w.orgId).eq('status', 'open'); };
const reset = async () => { calls.length = 0; queue.fast.length = 0; queue.deep.length = 0; await cancelAll(); };

beforeAll(async () => {
  w = await createWorld('ognifrase', { link: false });
  await linkTelegramChat(w, CHAT);
  tg = new TelegramTestChat(CHAT, w.chat);
});

describe('preventivi e saldi', () => {
  it('niente nome cliente o importo riscritto da Haiku, nemmeno sui passaggi guidati', async () => {
    await reset();
    tg.claude = deps('haiku');
    await tg.say('Crea preventivo');
    await tg.say('Maria Rossi');
    await tg.say('Saldo di Maria Rossi');
    await tg.say('40 brioche');
    await tg.say('domani alle 17');
    expect(tgText(await tg.say('-100 euro'))).toContain('Controlla gli importi');
    expect(tgText(await tg.say('120 euro, acconto richiesto 40 euro'))).toContain('120,00 €');
    await tg.say('Saldo di Maria Rossi');
    await tg.say('Registra acconto di 40 euro per Maria Rossi');
    expect(calls).toHaveLength(0);
  });
});

describe('dati di laboratorio', () => {
  it.each([
    ['Ho sfornato 3 dosi di brioche, 54 pezzi', 54],
    ['Ho sfornato tre dosi di brioche, 54 pezzi, anzi 52', 52],
  ] as const)('non richiede la quantità già dichiarata · %s', async (text, pieces) => {
    await reset();
    tg.claude = deps('haiku');
    queue.fast.push(said('chiarimento', '', 'quantita'));
    const initial = await stockOf(w, w.ingredients.farina);
    const proposal = await tg.say(text);
    expect(calls).toHaveLength(0);
    expect(tgText(proposal)).toContain('Brioche · 3 dosi · ottenuti ' + pieces);
    expect(tgVerb(proposal, 'confirm')).toBeTruthy();
    expect(await stockOf(w, w.ingredients.farina)).toBe(initial);
    await reset();
  });

  it('con Haiku attivo legge schede e codici dal gestionale senza riscrivere il messaggio', async () => {
    await reset();
    tg.claude = deps('haiku');
    expect(tgText(await tg.say('Che allergeni ha la brioche?'))).toContain('Ricetta attuale');
    expect(tgText(await tg.say('Etichetta lotto SL-20261212-ABC123EF'))).toContain('Non trovo un lotto');
    expect(tgText(await tg.say('Quali semilavorati ho?'))).toContain('semilavorati configurati');
    expect(calls).toHaveLength(0);
  });
});

describe('modalità spenta', () => {
  it('off: zero chiamate su una lettura riconosciuta', async () => {
    await reset();
    tg.claude = deps('off');
    expect(show('spenta', await tg.say('Quanto burro ho?'))).toMatch(/Burro/u);
    expect(calls).toHaveLength(0);
  });
});

describe('Haiku/Sonnet', () => {
  beforeAll(() => { tg.claude = deps('haiku_sonnet'); });

  it('«Quanto burro ho?»: una chiamata a Haiku, la giacenza di BakeryOs', async () => {
    await reset();
    queue.fast.push(said('consultazione', 'quanto burro mi resta?'));
    const out = show('semplice', await tg.say('Quanto burro ho?'));
    expect(out).toMatch(/Burro/u);
    expect(calls.map((c) => c.model)).toEqual(['claude-haiku-5-5']);
  });

  it('«Quanto è uscito di tasca questo mese?»: Haiku, la spesa del mese', async () => {
    await reset();
    queue.fast.push(said('consultazione', 'quanto abbiamo speso questo mese?'));
    const out = show('spesa', await tg.say('Quanto è uscito di tasca questo mese?'));
    expect(out).toMatch(/speso|spesa|acquist/iu);
    expect(calls).toHaveLength(1);
  });

  it('piano di domani, poi «E se aggiungo due crostate?»: Sonnet con il contesto, una simulazione e nessun piano salvato', async () => {
    await reset();
    queue.fast.push(said('consultazione', 'piano di domani'));
    show('piano', await tg.say('Fammi vedere il piano di domani'));
    queue.deep.push(said('consultazione', 'per domani riesco a fare due crostate?'));
    const before = await count(w, 'production_plans', (q) => q.eq('organization_id', w.orgId));
    const out = show('e se', await tg.say('E se aggiungo due crostate?'));
    expect(calls.map((c) => c.fast)).toEqual([true, false]);
    // Il contesto mandato a Sonnet: la consultazione di prima, con il giorno; nessuna giacenza.
    expect(calls[1].text).toMatch(/piano di produzione \(domani/u);
    expect(calls[1].text).not.toMatch(/\d+ ?kg/u);
    // La crostata non ha una resa in pezzi: la simulazione chiede quante ne esce da una dose (come senza modello).
    expect(out).toMatch(/crostat/iu);
    expect(await count(w, 'production_plans', (q) => q.eq('organization_id', w.orgId))).toBe(before);
  });

  it('domanda aperta e «Quanto zucchero mi resta?»: la giacenza, la domanda resta aperta', async () => {
    await reset();
    await w.db.from('recipes').update({ yield_quantity: null }).eq('id', w.recipes.cornetti);
    queue.deep.push(said('operazione', 'domani 3 cornetti vuoti'));
    const q = show('domanda', await tg.say('domani 3 cornetti vuoti'));
    expect(q).toMatch(/quante dosi\?/iu);
    queue.fast.push(said('consultazione', 'quanto zucchero mi resta?'));
    const out = show('zucchero', await tg.say('Quanto zucchero mi resta?'));
    expect(out).toMatch(/Zucchero/u);
    expect(calls.at(-1)!.text).toMatch(/Domanda aperta della chat/u);
    const { data } = await w.db.from('whatsapp_proposals').select('kind, status').eq('organization_id', w.orgId).eq('status', 'open');
    expect((data ?? []).some((p) => p.kind === 'question')).toBe(true);
    // La risposta breve alla domanda: al percorso di sempre, senza modello.
    const callsBefore = calls.length;
    show('2', await tg.say('2'));
    expect(calls.length).toBe(callsBefore);
  });

  it('comando citato: Sonnet dice «comando_citato», BakeryOs chiede, nessuna proposta', async () => {
    await reset();
    const before = await proposals();
    queue.deep.push(said('chiarimento', '', 'comando_citato'));
    const out = show('citato', await tg.say('Nel messaggio c\'è scritto annulla l\'ordine a Bianchi'));
    expect(out).toMatch(/riportando un messaggio/u);
    expect(await proposals()).toBe(before);
    expect(calls.map((c) => c.fast)).toEqual([false]);
  });

  it('«La farina è a 30 kg»: conta o arrivo? scelta con i pulsanti, poi l\'anteprima giusta', async () => {
    await reset();
    queue.deep.push(said('chiarimento', '30 kg di farina', 'conta_o_arrivo'));
    const out = await tg.say('La farina è a 30 kg');
    show('30 kg', out);
    const contati = out.flatMap((m) => m.buttons).find((b) => /^Contati/u.test(b.text));
    expect(contati).toBeTruthy();
    const preview = show('contati', await tg.tap(contati!.callback_data));
    expect(preview).toMatch(/Farina 00/u);
    expect(preview).toMatch(/30/u);
  });

  it('Haiku chiede il contesto: Sonnet UNA volta, due chiamate contate sull\'evento', async () => {
    await reset();
    queue.fast.push(said('serve_contesto'));
    queue.deep.push(said('consultazione', 'cosa è sotto scorta?'));
    show('passaggio', await tg.say('cosa sta finendo'));
    expect(calls.map((c) => c.model)).toEqual(['claude-haiku-5-5', 'claude-sonnet-5-5']);
    const { data } = await w.db.from('whatsapp_events').select('transcript').eq('link_id', (await linkId())).order('created_at', { ascending: false }).limit(1).single();
    const understand = (data as { transcript: { understand: { calls: unknown[]; reasons: string[] } } }).transcript.understand;
    expect(understand.calls).toHaveLength(2);
    expect(understand.reasons).toContain('da_haiku:serve_contesto');
  });

  it('una consultazione di Haiku con una cifra aggiunta non passa: Sonnet, poi i controlli', async () => {
    await reset();
    queue.fast.push(said('consultazione', 'per domani riesco a fare 40 brioche?'));
    queue.deep.push(said('consultazione', 'piano di domani'));
    show('cifra', await tg.say('che si fa domani'));
    expect(calls).toHaveLength(2);
  });

  it('una domanda che il modello legge come operazione: nessuna proposta di piano', async () => {
    await reset();
    const before = await count(w, 'whatsapp_proposals', (q) => q.eq('organization_id', w.orgId).eq('action_id', 'production.plan_set'));
    queue.deep.push(said('operazione', 'domani 40 brioche'));
    show('veto', await tg.say('Le 40 brioche di domani le ha messe qualcuno?'));
    expect(await count(w, 'whatsapp_proposals', (q) => q.eq('organization_id', w.orgId).eq('action_id', 'production.plan_set'))).toBe(before);
  });

  it('scadenza del modello: risponde il percorso diretto', async () => {
    await reset();
    queue.fast.push('timeout');
    expect(show('scadenza', await tg.say('Quanto burro ho?'))).toMatch(/Burro/u);
    expect(calls).toHaveLength(1);
  });

  it('risposta non valida: il percorso diretto, nessuna seconda chiamata', async () => {
    await reset();
    queue.fast.push('garbage');
    expect(show('non valida', await tg.say('quanta farina ho?'))).toMatch(/Farina 00/u);
    expect(calls).toHaveLength(1);
  });

  it('riconsegna dello stesso aggiornamento Telegram: nessuna seconda chiamata, nessuna seconda risposta diversa', async () => {
    await reset();
    queue.fast.push(said('consultazione', 'quanto burro mi resta?'));
    const update = tg.message({ text: 'Quanto burro ho?' });
    const first = await tg.deliver(update);
    const again = await tg.deliver(update);
    expect(calls).toHaveLength(1);
    expect(tgText(again) === '' || tgText(again) === tgText(first)).toBe(true);
  });

  it('operazione e doppio tocco su «Conferma»: un solo effetto', async () => {
    await reset();
    const stock = await stockOf(w, w.ingredients.mandorle);
    const moves = () => count(w, 'inventory_movements', (q) => q.eq('ingredient_product_id', w.ingredients.mandorle).eq('movement_type', 'manual_adjustment'));
    const movesBefore = await moves();
    queue.deep.push(said('operazione', 'ho contato 8 kg di mandorle'));
    const out = await tg.say('ho contato 8 kg di mandorle');
    show('conta', out);
    const confirm = tgVerb(out, 'confirm');
    await tg.tap(confirm);
    await tg.tap(confirm);
    expect(await stockOf(w, w.ingredients.mandorle)).toBe(8);
    expect(stock).not.toBe(8);
    expect(await moves()).toBe(movesBefore + 1);
  });
});

describe('Sonnet su ogni frase', () => {
  beforeAll(() => { tg.claude = deps('sonnet'); });
  it('anche la consultazione semplice va a Sonnet, una chiamata', async () => {
    await reset();
    queue.deep.push(said('consultazione', 'quanto burro mi resta?'));
    expect(show('sonnet', await tg.say('Quanto burro ho?'))).toMatch(/Burro/u);
    expect(calls.map((c) => c.model)).toEqual(['claude-sonnet-5-5']);
  });
});

async function linkId(): Promise<string> {
  const { data } = await w.db.from('whatsapp_links').select('id').eq('wa_user_id', `telegram:${CHAT}`).eq('status', 'active').single();
  return (data as { id: string }).id;
}

describe('consultazioni dirette e Sonnet', () => {
  beforeAll(() => { tg.claude = deps('hybrid'); });

  it('giacenza e quantità ambigua: nessuna chiamata e nessun carico prima della scelta', async () => {
    await reset();
    expect(tgText(await tg.say('Quanto burro ho?'))).toMatch(/Burro/u);
    const movements = tgText(await tg.say('fammi vedere entrate e uscite del buro'));
    expect(movements).toContain('Movimenti');
    expect(movements).toMatch(/burro/iu);
    const before = await stockOf(w, w.ingredients.farina);
    const choice = await tg.say('La farina è a 30 kg');
    expect(tgText(choice)).toMatch(/hai contato 30 kg già presenti o sono appena arrivati/u);
    expect(choice.flatMap((message) => message.buttons).map((button) => button.text)).toEqual([
      'Contati 30 kg', 'Arrivati 30 kg',
    ]);
    expect(await stockOf(w, w.ingredients.farina)).toBe(before);
    expect(calls).toHaveLength(0);
  });

  it('Sonnet interpreta la richiesta ipotetica con il giorno del piano precedente', async () => {
    await reset();
    await tg.say('Fammi vedere il piano di domani');
    queue.deep.push(said('consultazione', 'per domani riesco a fare due crostate?'));
    const plans = await count(w, 'production_plans', (q) => q.eq('organization_id', w.orgId));
    const out = await tg.say('E se aggiungo due crostate?');
    expect(calls.map((call) => call.model)).toEqual(['claude-sonnet-5-5']);
    expect(calls[0].text).toMatch(/piano di produzione \(domani/u);
    expect(tgText(out)).not.toMatch(/Aggiorna piano/u);
    const { data } = await w.db.from('whatsapp_proposals').select('action_id, pending')
      .eq('organization_id', w.orgId).eq('status', 'open');
    expect(data).toEqual(expect.arrayContaining([expect.objectContaining({ action_id: 'production.plan_check' })]));
    expect(data?.some((proposal) => proposal.action_id === 'production.plan_set')).toBe(false);
    expect(await count(w, 'production_plans', (q) => q.eq('organization_id', w.orgId))).toBe(plans);
  });

  it('una quantità ipotetica resta una simulazione anche quando Sonnet non risponde', async () => {
    await reset();
    await tg.say('Fammi vedere il piano di domani');
    queue.deep.push('timeout');
    const before = await proposals();
    const out = await tg.say('E se aggiungo due crostate?');
    expect(tgText(out)).toMatch(/simulazione/u);
    expect(out.flatMap((message) => message.buttons)).toHaveLength(0);
    expect(await proposals()).toBe(before);
    expect(calls).toHaveLength(1);
  });

  it('usa il piano richiesto anche se una scelta precedente è aperta', async () => {
    await reset();
    await tg.say('La farina è a 30 kg');
    const out = await tg.say('Quante brioche abbiamo in programma domani?');
    expect(tgText(out)).toMatch(/piano|pianificat/iu);
    expect(tgText(out)).not.toMatch(/oggi al banco/iu);
    expect(calls).toHaveLength(0);
  });

  it('sul seguito degli ordini applica il fornitore nominato, senza consultare Sonnet', async () => {
    await reset();
    await tg.say('A che punto sono gli ordini?');
    await tg.say('Solo quello di Bianchi');
    const { data } = await w.db.from('whatsapp_events').select('transcript')
      .eq('organization_id', w.orgId).order('created_at', { ascending: false }).limit(1).single();
    expect(data?.transcript).toMatchObject({
      topic: { actionId: 'orders.status', payload: { supplierId: w.suppliers.bianchi } },
    });
    expect(calls).toHaveLength(0);
  });
});

describe('Haiku su ogni richiesta libera', () => {
  beforeAll(() => { tg.claude = deps('haiku'); });

  it('interpreta il piano e l’ipotesi con Haiku, senza aprire una modifica', async () => {
    await reset();
    queue.deep.push(said('consultazione', 'piano di domani'), said('consultazione', 'per domani riesco a fare due crostate?'));
    await tg.say('Fammi vedere il piano di domani');
    const out = await tg.say('E se aggiungo due crostate?');
    expect(calls.map((call) => call.model)).toEqual(['claude-haiku-5-5', 'claude-haiku-5-5']);
    expect(tgText(out)).not.toMatch(/Aggiorna piano/u);
    const { data } = await w.db.from('whatsapp_proposals').select('action_id')
      .eq('organization_id', w.orgId).eq('status', 'open');
    expect(data).toEqual(expect.arrayContaining([expect.objectContaining({ action_id: 'production.plan_check' })]));
    expect(data?.some((proposal) => proposal.action_id === 'production.plan_set')).toBe(false);
  });

  it('una quantità ambigua passa da Haiku e conserva la scelta del gestionale', async () => {
    await reset();
    queue.deep.push(said('operazione', 'ho contato 30 kg di farina'));
    const out = await tg.say('La farina è a 30 kg');
    expect(calls.map((call) => call.model)).toEqual(['claude-haiku-5-5']);
    expect(tgText(out)).toMatch(/hai contato 30 kg già presenti o sono appena arrivati/u);
  });
});

describe('Haiku · conversazione di produzione', () => {
  beforeAll(() => { tg.claude = deps('haiku'); });
  it('20 crostate, risposta troncata, scelta, interruzione, resa e costo, tutto in sola lettura', async () => {
    await reset();
    const rename = async (id: string, name: string) => {
      const { error } = await w.db.from('recipes').update({ name }).eq('id', id);
      if (error) throw error;
    };
    await rename(w.recipes.crostata, 'Crostata di Frutta');
    await rename(w.recipes.cornetti, 'Crostata alla Marmellata');
    const before = await stockOf(w, w.ingredients.farina);
    try {
      queue.deep.push(said('consultazione', 'quali ricette posso fare con quello che ho?'), 'truncated',
        said('fuori_funzioni'), said('consultazione', 'quanto burro ho?'),
        { ...said('consultazione', 'quanto costa [prodotto]?'), risposta: 'Con {quantita} di {ricetta} spenderesti {costo} di ingredienti.' });
      const first = await tg.say('Cosa posso produrre domani con quello che ho in magazzino?');
      expect(tgText(first)).toMatch(/ricette/iu);
      const pick = await tg.say('2. «E se aggiungessi 20 crostate?»');
      expect(show('simulazione', pick)).toMatch(/domani/iu);
      const fruit = pick.flatMap(m => m.buttons).find(b => b.text.includes('Frutta'));
      expect(fruit).toBeDefined();
      const yieldAsk = await tg.tap(fruit!.callback_data);
      expect(show('resa', yieldAsk)).toMatch(/domani.*20 pezzi.*Frutta/u);
      const partial = await tg.say('Quanto mi costerebbe farle?');
      expect(show('per dose', partial)).toMatch(/0,60/u);
      expect(tgText(partial)).toContain('resa');
      expect(calls.at(-1)?.text).toMatch(/Crostata di Frutta \(20 pezzi\)/u);
      const other = await tg.say('Quanto burro ho?');
      expect(tgText(other)).toMatch(/Burro.*magazzino/iu);
      const result = await tg.say('4');
      expect(show('risultato', result)).toMatch(/domani/iu);
      expect(tgText(result)).toMatch(/5 dosi.*3,00/u);
      expect(result.flatMap(m => m.buttons)).toHaveLength(0);
      const cost = await tg.say('Quanto mi costerebbe farle?');
      expect(show('totale', cost)).toContain('Con 5 dosi di Crostata di Frutta spenderesti €3,00');
      expect(await stockOf(w, w.ingredients.farina)).toEqual(before);
      const { data } = await w.db.from('whatsapp_proposals').select('kind').eq('organization_id', w.orgId).eq('status', 'open');
      expect(data).toEqual([]);
    } finally {
      await rename(w.recipes.crostata, 'Crostata');
      await rename(w.recipes.cornetti, 'Cornetti vuoti');
    }
  });

  it('arrotonda alle dosi intere, ignora una frase inventata e rilegge il costo', async () => {
    await reset();
    queue.deep.push({ ...said('operazione', 'domani 21 brioche'), risposta: 'Salvato! €999.' }, 'timeout');
    const result = await tg.say('E se aggiungessi 21 brioche domani?');
    expect(show('21 pezzi', result)).toContain('21 pezzi richiesti, 40 previsti');
    expect(tgText(result)).not.toContain('999');
    expect(result.flatMap(m => m.buttons)).toHaveLength(0);
    expect(tgText(await tg.say('Quanto mi costerebbe farle?'))).toMatch(/2 dosi.*10,30/u);
  });
});

describe('Haiku · calcoli aggiornati', () => {
  beforeAll(() => { tg.claude = deps('haiku'); });
  it('cambia la quantità mantenendo il riferimento e ricalcola il fabbisogno dopo una consultazione', async () => {
    await reset();
    queue.deep.push('timeout', 'timeout', said('consultazione', 'quanto burro ho?'), 'timeout', 'timeout');
    await tg.say('Simula domani 20 brioche');
    const changed = await tg.say('E se ne facessi 45?');
    expect(tgText(changed)).toContain('45 pezzi richiesti, 60 previsti');
    await tg.say('Quanto burro ho?');
    const needs = await tg.say('Che cosa mi mancherebbe?');
    expect(tgText(needs)).toContain('45 pezzi richiesti');
    expect(tgText(needs)).toContain('domani');
    expect(tgText(await tg.say('Quanto mi costerebbe farle?'))).toMatch(/3 dosi.*15,45/u);
  });

  it('somma i costi per due ricette e non propone di modificare il piano', async () => {
    await reset();
    queue.deep.push('timeout');
    const { error } = await w.db.from('recipes').update({ yield_quantity: 12, yield_unit: 'pz' }).eq('id', w.recipes.cornetti);
    if (error) throw error;
    const result = await tg.say('Simula domani 20 brioche e 12 cornetti vuoti');
    expect(show('insieme', result)).toContain('Totale ingredienti €8,24');
    expect(result.flatMap(m => m.buttons)).toHaveLength(0);
  });
});
