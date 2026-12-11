// «Per domani riesco a fare 60 brioche e 3 crostate?» in chat: dalla frase alla simulazione (interprete, resa
// chiesta da sola, correzione di una riga), il gestore con il servizio della produzione finto e i limiti dei
// pulsanti di Telegram e WhatsApp. Nessun modello e nessun database: finto è solo il servizio della produzione,
// il calcolo e i testi sono quelli veri (modules/production/simulation.ts).
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
const { production } = vi.hoisted(() => ({
  production: { loadSimulationWorld: vi.fn(), createPlan: vi.fn(), updatePlan: vi.fn(), getPlanForDate: vi.fn(), computePlanRequirements: vi.fn(async () => []) },
}));
vi.mock('@/modules/production/service', () => production);

import { BusinessRuleError } from '@/lib/errors';
import type { SimRecipe, SimWorld } from '@/modules/production/simulation';
import { amendFrame, answerPending, interpret, type Outcome } from '../interpret';
import { PLAN_CHECK, checkSchema, planCheck, simulateRead, type CheckPayload } from '../handlers/simulation';
import { planSet } from '../handlers/production';
import { calcMessage, optionsMessage, parseButtonId, simulationMessage } from '../render';
import { outboundBody, splitForDelivery, type OutMessage } from '../meta';
import { telegramButtons } from '../telegram';
import type { ActionContext } from '../contract';
import type { Catalog } from '../frames';
import { CATALOG, TODAY } from './fixtures';

const TOMORROW = '2026-12-03'; // TODAY è mercoledì 2 dicembre
const B = '00000000-0000-4000-8000-0000000000b1';
const C = '00000000-0000-4000-8000-0000000000c1';
const BURRO = '00000000-0000-4000-8000-0000000000e1';
const FARINA = '00000000-0000-4000-8000-0000000000e2';

const catalogWith = (briocheYield: number | null): Catalog => ({
  ...CATALOG,
  recipes: [
    { id: B, name: 'Brioche', basePortions: 20, piecesPerBatch: briocheYield },
    { id: C, name: 'Crostata', basePortions: 8, piecesPerBatch: 1 },
    ...CATALOG.recipes.filter((r) => r.name !== 'Brioche' && r.name !== 'Crostata'),
  ],
});
const catalog = catalogWith(20);
const run = (text: string, cat: Catalog = catalog) => interpret(text, { today: TODAY, catalog: cat, previous: null });
const ctxOf = (cat: Catalog) => ({ today: TODAY, catalog: cat });
type Write = Extract<Outcome, { type: 'write' }>;
const onlyWrite = (out: Outcome[]): Write => {
  expect(out).toHaveLength(1);
  if (out[0].type !== 'write') throw new Error(`attesa una scrittura, non «${out[0].type}»`);
  return out[0];
};

describe('dalla frase alla simulazione', () => {
  it.each([
    'Per domani riesco a fare 60 brioche e 3 crostate?',
    'domani riesco a fare 60 brioche e 3 crostate?',
    'riesco a fare 60 brioche e 3 crostate per domani?',
    'mi bastano gli ingredienti per 60 brioche e 3 crostate domani?',
  ])('«%s» → simulazione di domani, righe in pezzi e dosi, una sola uscita', (text) => {
    const w = onlyWrite(run(text));
    expect(w.draft).toEqual({
      actionId: PLAN_CHECK,
      payload: {
        planDate: TOMORROW,
        items: [
          expect.objectContaining({ recipeId: B, recipeName: 'Brioche', batchCount: 3, requestedPieces: 60, piecesPerBatch: 20, yieldOverride: null }),
          expect.objectContaining({ recipeId: C, recipeName: 'Crostata', batchCount: 3, requestedPieces: 3, piecesPerBatch: 1, yieldOverride: null }),
        ],
        existing: null,
      },
    });
    // È il contratto che il motore valida prima dell'anteprima.
    expect(checkSchema.safeParse(w.draft.payload).success).toBe(true);
  });

  it('senza un giorno resta la copertura di sempre (consultazione, nessuna proposta)', () => {
    const out = run('riesco a fare 60 brioche e 3 crostate?');
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ type: 'read', draft: { actionId: 'production.coverage' } });
  });

  it('pianificare, il fabbisogno del piano e «bastano le brioche?» non cambiano strada', () => {
    expect(run('domani facciamo 60 brioche e 3 crostate')[0]).toMatchObject({ type: 'write', draft: { actionId: 'production.plan_set' } });
    expect(run('cosa mi manca per domani?')[0]).toMatchObject({ type: 'read', draft: { actionId: 'production.requirements' } });
    expect(run('bastano 40 brioche per domani?').some((o) => o.type === 'write' && o.draft.actionId === PLAN_CHECK)).toBe(false);
  });

  it('resa delle brioche sconosciuta: chiede solo «Quante brioche ottieni da una dose?» e tiene giorno, crostate e 60', () => {
    const noYield = catalogWith(null);
    const [o] = run('Per domani riesco a fare 60 brioche e 3 crostate?', noYield);
    if (o.type !== 'ask') throw new Error(`attesa una domanda, non «${o.type}»`);
    expect(o.question).toBe('Quante brioche ottieni da una dose?');
    expect(o.pending.field).toBe('recipe_yield');
    // Risposte che non sono una resa: nessun passo avanti, la domanda resta quella.
    for (const reply of ['boh', '0', '2 kg']) expect(answerPending(o.pending, reply, ctxOf(noYield)), reply).toBeNull();
    for (const reply of ['20', '20 pezzi']) {
      const answered = answerPending(o.pending, reply, ctxOf(noYield));
      expect(answered, reply).toMatchObject({
        type: 'write',
        draft: {
          actionId: PLAN_CHECK,
          payload: {
            planDate: TOMORROW,
            items: [
              { recipeId: B, batchCount: 3, requestedPieces: 60, piecesPerBatch: 20, yieldOverride: 20 },
              { recipeId: C, batchCount: 3, requestedPieces: 3 },
            ],
          },
        },
      });
    }
    // La resa detta vale per la simulazione: il catalogo (la ricetta) resta senza resa.
    expect(noYield.recipes.find((r) => r.id === B)?.piecesPerBatch).toBeNull();
  });

  it('«2 crostate» corregge solo quella riga; «dopodomani» solo il giorno', () => {
    const w = onlyWrite(run('Per domani riesco a fare 60 brioche e 3 crostate?'));
    const fixed = amendFrame(w.frame!, '2 crostate', ctxOf(catalog));
    expect(fixed).toMatchObject({
      type: 'write',
      draft: { actionId: PLAN_CHECK, payload: { planDate: TOMORROW, items: [{ recipeId: B, requestedPieces: 60 }, { recipeId: C, batchCount: 2, requestedPieces: 2 }] } },
    });
    const moved = amendFrame(w.frame!, 'dopodomani', ctxOf(catalog));
    expect(moved).toMatchObject({ type: 'write', draft: { payload: { planDate: '2026-12-04', items: [{ recipeId: B, batchCount: 3 }, { recipeId: C, batchCount: 3 }] } } });
  });
});

// ---------------------------------------------------------------------------------------------------------------

const brioche: SimRecipe = {
  id: B, name: 'Brioche', piecesPerBatch: 20, portionsPerBatch: 20,
  ingredients: [{ quantity: 300, unit: 'g', product: { id: BURRO, name: 'Burro', unit: 'kg' } }, { quantity: 0.5, unit: 'kg', product: { id: FARINA, name: 'Farina 00', unit: 'kg' } }],
};
const crostata: SimRecipe = {
  id: C, name: 'Crostata', piecesPerBatch: 1, portionsPerBatch: 8,
  ingredients: [{ quantity: 250, unit: 'g', product: { id: BURRO, name: 'Burro', unit: 'kg' } }, { quantity: 0.4, unit: 'kg', product: { id: FARINA, name: 'Farina 00', unit: 'kg' } }],
};
const world = (over: Partial<SimWorld> = {}): SimWorld => ({
  date: TOMORROW,
  recipes: [brioche, crostata],
  stock: { [BURRO]: 1.4, [FARINA]: 50 },
  incoming: [{ ingredientId: BURRO, orderId: 'o1', quantity: 2, expectedDate: TOMORROW, supplierName: 'Fornitore domani' }],
  unconfirmedIncoming: [],
  committed: {},
  plan: null,
  ...over,
});
const payload = (crostate: number, existing: 'add' | 'replace' | null = null): CheckPayload => ({
  planDate: TOMORROW,
  items: [
    { recipeId: B, recipeName: 'Brioche', batchCount: 3, line: 'Brioche: 60 pz', requestedPieces: 60, piecesPerBatch: 20, yieldOverride: null },
    { recipeId: C, recipeName: 'Crostata', batchCount: crostate, line: `Crostata: ${crostate} pz`, requestedPieces: crostate, piecesPerBatch: 1, yieldOverride: null },
  ],
  existing,
});
const ctx: ActionContext = {
  today: TODAY, now: new Date(`${TODAY}T08:00:00Z`), userId: 'u', organizationId: 'o', catalog, source: null,
  requestKey: '00000000-0000-4000-8000-000000000000',
};
const loaded = (w: SimWorld, fingerprint = 'impronta-1') => production.loadSimulationWorld.mockResolvedValue({ world: w, fingerprint });

afterEach(() => { vi.clearAllMocks(); });

describe('production.plan_check — anteprima e salvataggio (servizio finto)', () => {
  it('60 brioche e 3 crostate: la cifra decisiva, le 2 crostate che stanno, l\'arrivo a parte, i limiti', async () => {
    loaded(world());
    const out = await planCheck.preview(payload(3), ctx);
    if (out.kind !== 'ready') throw new Error(`attesa una proposta, non «${out.kind}»`);
    expect(out.title).toBe('Per 60 brioche e 3 crostate mancano 250 g di burro');
    expect(out.lines[0]).toBe('Tenendo 60 brioche, con il saldo attuale di burro ci stanno 2 crostate.');
    expect(out.lines.join('\n')).toMatch(/In arrivo: 2 kg di burro, consegna attesa domani.*non lo conto finché non lo ricevi\./u);
    expect(out.lines.at(-1)).toBe('Conto gli ingredienti: forno, personale e orari non li verifico.');
    expect(out.confirmLabel).toBe('Salva in bozza');
    expect(out.resolved).toEqual({
      mode: 'create', planId: null, planDate: TOMORROW,
      items: [{ recipeId: B, batchCount: 3, sortOrder: 0, notes: null }, { recipeId: C, batchCount: 3, sortOrder: 1, notes: null }],
      short: ['250 g di burro'],
    });
    expect(out.state).toEqual({ world: 'impronta-1' });
    expect(out.sim).toMatchObject({ verdict: 'short', fixOptions: [{ label: '2 crostate', value: '2 crostate' }], fitLabel: 'Usa 2 crostate' });
    expect(out.sim?.calc.join('\n')).toContain('Burro: 3 dosi × 300 g + 3 dosi × 250 g = 1,65 kg; in magazzino 1,4 kg → mancano 250 g');
    // Punto 4B: il conto finisce con ciò che resta da coprire, accanto a «Salva in bozza».
    expect(out.sim?.calc.at(-1)).toBe('Restano da coprire 250 g di burro.');
    // Rilegge con la sessione di chi chiede: giorno e ricette della domanda, niente altro.
    expect(production.loadSimulationWorld).toHaveBeenCalledWith({ planDate: TOMORROW, recipeIds: [B, C] });
  });

  it('con 2 crostate gli ingredienti bastano e il primo pulsante salva', async () => {
    loaded(world());
    const out = await planCheck.preview(payload(2), ctx);
    if (out.kind !== 'ready') throw new Error(`attesa una proposta, non «${out.kind}»`);
    expect(out.title).toMatch(/^Per 60 brioche e 2 crostate gli ingredienti bastano/u);
    expect(out.confirmLabel).toBe('Salva piano');
    expect(out.resolved.short).toEqual([]);
    expect(out.sim?.verdict).toBe('covered');
  });

  it('bozza già presente per domani: chiede se le quantità sostituiscono o si aggiungono, poi righe assolute', async () => {
    const plan = { id: 'piano-1', status: 'draft' as const, updatedAt: '2026-12-02T07:00:00Z', items: [{ recipeId: B, batchCount: 1, notes: 'teglia piccola' }] };
    loaded(world({ plan }));
    const asked = await planCheck.preview(payload(2), ctx);
    if (asked.kind !== 'choose') throw new Error(`attesa una scelta, non «${asked.kind}»`);
    expect(asked.question).toMatch(/c'è già una bozza: Brioche 1 dose\. Le quantità che mi hai detto sostituiscono quelle del piano o si aggiungono\?$/u);
    expect(asked.options.map((o) => [o.label, (o.payload as CheckPayload).existing])).toEqual([['Sostituiscono', 'replace'], ['Si aggiungono', 'add']]);

    const replaced = await planCheck.preview(payload(2, 'replace'), ctx);
    if (replaced.kind !== 'ready') throw new Error(`attesa una proposta, non «${replaced.kind}»`);
    expect(replaced.resolved).toMatchObject({
      mode: 'update', planId: 'piano-1',
      items: [{ recipeId: B, batchCount: 3, notes: 'teglia piccola' }, { recipeId: C, batchCount: 2, notes: null }],
    });
    const added = await planCheck.preview(payload(2, 'add'), ctx);
    if (added.kind !== 'ready') throw new Error(`attesa una proposta, non «${added.kind}»`);
    expect(added.resolved.items.map((i) => [i.recipeId, i.batchCount])).toEqual([[B, 4], [C, 2]]);
  });

  it('un giorno passato non si simula', async () => {
    const out = await planCheck.preview({ ...payload(2), planDate: '2026-12-01' }, ctx);
    expect(out).toEqual({ kind: 'blocked', message: expect.stringContaining('Non simulo un giorno passato') });
    expect(production.loadSimulationWorld).not.toHaveBeenCalled();
  });

  it('salva in bozza con la chiave della proposta, rilegge l\'esito e manda al piano di domani', async () => {
    production.createPlan.mockResolvedValue({
      id: 'piano-2', planDate: TOMORROW,
      items: [
        { recipeId: B, recipeName: 'Brioche', batchCount: 3, piecesPerBatch: 20, basePortions: 20 },
        { recipeId: C, recipeName: 'Crostata', batchCount: 2, piecesPerBatch: 1, basePortions: 8 },
      ],
    });
    const resolved = { mode: 'create' as const, planId: null, planDate: TOMORROW, items: [{ recipeId: B, batchCount: 3, sortOrder: 0 }, { recipeId: C, batchCount: 2, sortOrder: 1 }], short: [] };
    const receipt = await planCheck.apply(resolved, ctx);
    expect(production.createPlan).toHaveBeenCalledWith({ planDate: TOMORROW, notes: '', items: resolved.items, requestKey: ctx.requestKey });
    expect(receipt.lines[0]).toMatch(/^Piano di domani, .* salvato in bozza:$/u);
    // Dosi e ciò che ne esce: una crostata da 8 porzioni resta una crostata.
    expect(receipt.lines.slice(1, 3)).toEqual(['• Brioche · 3 dosi → 60 brioche', '• Crostata · 2 dosi → 2 crostate (16 porzioni)']);
    expect(receipt.lines.at(-1)).toMatch(/^Apri il piano di domani: /u);
    expect(receipt.lines.join('\n')).not.toMatch(/Restano da coprire/u);
  });

  it('salvato con 3 crostate: la ricevuta ricorda ciò che manca e propone subito l\'ordine dei mancanti', async () => {
    production.createPlan.mockResolvedValue({
      id: 'piano-3', planDate: TOMORROW,
      items: [{ recipeId: B, recipeName: 'Brioche', batchCount: 3 }, { recipeId: C, recipeName: 'Crostata', batchCount: 3 }],
    });
    const receipt = await planCheck.apply({ mode: 'create', planId: null, planDate: TOMORROW, items: [{ recipeId: B, batchCount: 3, sortOrder: 0 }, { recipeId: C, batchCount: 3, sortOrder: 1 }], short: ['250 g di burro'] }, ctx);
    expect(receipt.lines).toContain('Mancano ancora 250 g di burro.');
    expect(receipt.next).toEqual({ actionId: 'orders.from_plan', payload: { from: TOMORROW, to: TOMORROW } });
  });

  it('se il piano riletto non corrisponde, non dichiara il salvataggio', async () => {
    production.updatePlan.mockResolvedValue({ id: 'piano-1', planDate: TOMORROW, items: [{ recipeId: B, recipeName: 'Brioche', batchCount: 1 }] });
    await expect(planCheck.apply({ mode: 'update', planId: 'piano-1', planDate: TOMORROW, items: [{ recipeId: B, batchCount: 3, sortOrder: 0 }], short: [] }, ctx))
      .rejects.toBeInstanceOf(BusinessRuleError);
  });

  it('profilo in sola lettura: la stessa simulazione, senza salvataggio, e lo dice', async () => {
    loaded(world());
    const lines = await simulateRead.answer(payload(3), ctx);
    expect(lines[0]).toBe('Per 60 brioche e 3 crostate mancano 250 g di burro.');
    expect(lines).toContain('Tenendo 60 brioche, con il saldo attuale di burro ci stanno 2 crostate.');
    expect(lines.at(-1)).toMatch(/sola lettura: posso simulare/u);
    expect(production.createPlan).not.toHaveBeenCalled();
    expect(production.updatePlan).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------------------------------------------

describe('pulsanti nei limiti di Telegram e WhatsApp', () => {
  const ID = '0f8fad5b-d9cb-469f-a165-70867728950e';
  const buttonsOf = (m: OutMessage) => (m.type === 'buttons' ? m.buttons : []);

  it('al massimo 3 pulsanti, titoli fino a 20 caratteri, id leggibili e sotto i 64 byte di Telegram', () => {
    const messages = [
      simulationMessage({ proposalId: ID, revision: 999_999, title: 't', lines: [], confirmLabel: 'Salva in bozza', verdict: 'short' }),
      simulationMessage({ proposalId: ID, revision: 999_999, title: 't', lines: [], confirmLabel: 'Salva in bozza', verdict: 'short', fit: 'Usa 2 crostate' }),
      simulationMessage({ proposalId: ID, revision: 999_999, title: 't', lines: [], confirmLabel: 'Salva piano', verdict: 'covered' }),
      calcMessage(ID, 999_999, ['conto'], 'Salva in bozza'),
      optionsMessage(ID, 999_999, 'answer', 'Che quantità cambio?', ['2 crostate']),
      optionsMessage(ID, 999_999, 'choice', 'Sostituiscono o si aggiungono?', ['Sostituiscono', 'Si aggiungono']),
    ];
    const verbs = new Set<string>();
    for (const m of messages) {
      const buttons = buttonsOf(m);
      expect(buttons.length).toBeGreaterThan(0);
      expect(buttons.length).toBeLessThanOrEqual(3);
      for (const b of buttons) {
        expect(b.title.length, b.title).toBeLessThanOrEqual(20);
        expect(Buffer.byteLength(b.id, 'utf8'), b.id).toBeLessThanOrEqual(64);
        const parsed = parseButtonId(b.id);
        expect(parsed, b.id).not.toBeNull();
        expect(parsed!.proposalId).toBe(ID);
        verbs.add(parsed!.verb);
      }
      // Telegram: una riga per pulsante, callback_data = id, testo intero.
      expect(telegramButtons(m as Extract<OutMessage, { type: 'buttons' }>)).toEqual(buttons.map((b) => [{ text: b.title, callback_data: b.id }]));
    }
    expect([...verbs].sort()).toEqual(['answer', 'calc', 'choice', 'confirm', 'fit', 'fix', 'open']);
  });

  it('punto 4A: «Usa 2 crostate» al posto di «Modifica quantità» solo se manca qualcosa e il testo sta nei 20 caratteri', () => {
    const titles = (m: OutMessage) => buttonsOf(m).map((b) => b.title);
    const base = { proposalId: ID, revision: 4, title: 't', lines: [], confirmLabel: 'Salva in bozza' };
    expect(titles(simulationMessage({ ...base, verdict: 'short', fit: 'Usa 2 crostate' }))).toEqual(['Usa 2 crostate', 'Vedi il calcolo', 'Apri nell\'app']);
    expect(parseButtonId(buttonsOf(simulationMessage({ ...base, verdict: 'short', fit: 'Usa 2 crostate' }))[0].id)).toEqual({ proposalId: ID, revision: 4, verb: 'fit', index: null });
    // Oltre i 20 caratteri di WhatsApp niente pulsante tagliato: resta «Modifica quantità».
    expect(titles(simulationMessage({ ...base, verdict: 'short', fit: 'Usa 12 torte della nonna' }))).toEqual(['Modifica quantità', 'Vedi il calcolo', 'Apri nell\'app']);
    // Se basta, il primo pulsante salva: il suggerimento non serve.
    expect(titles(simulationMessage({ ...base, confirmLabel: 'Salva piano', verdict: 'covered', fit: 'Usa 2 crostate' }))).toEqual(['Salva piano', 'Modifica quantità', 'Apri nell\'app']);
  });

  it('WhatsApp: la risposta vera parte in un solo messaggio interattivo, con i tre pulsanti interi', async () => {
    loaded(world());
    const out = await planCheck.preview(payload(3), ctx);
    if (out.kind !== 'ready') throw new Error(`attesa una proposta, non «${out.kind}»`);
    const message = simulationMessage({ proposalId: ID, revision: 1, title: out.title, lines: out.lines, confirmLabel: out.confirmLabel, verdict: out.sim!.verdict, fit: out.sim!.fitLabel });
    expect(splitForDelivery(message)).toEqual([message]);
    const body = outboundBody({ phone: '+390000000000', userId: null }, message) as { interactive: { body: { text: string }; action: { buttons: { reply: { id: string; title: string } }[] } } };
    expect(body.interactive.body.text).toBe(message.type === 'buttons' ? message.body : '');
    expect(body.interactive.action.buttons.map((b) => b.reply.title)).toEqual(['Usa 2 crostate', 'Vedi il calcolo', 'Apri nell\'app']);
    // Anche il conto per intero sta in un messaggio con i pulsanti.
    const calc = calcMessage(ID, 1, out.sim!.calc, out.confirmLabel);
    expect(splitForDelivery(calc)).toEqual([calc]);
  });
});

// ── Punto 1 del turno: la stessa regola di dosi, pezzi e porzioni in chat ────────────────────────────

describe('pezzi sommati prima delle dosi, ricetta incompleta, piani di prima (chat)', () => {
  it('«10 brioche per il bar e 10 per l\'hotel»: una dose, 300 g di burro, restano 1,1 kg; si salva una dose', async () => {
    const w = onlyWrite(run('Per domani riesco a fare 10 brioche per il bar e 10 brioche per l\'hotel?'));
    expect(w.draft.actionId).toBe(PLAN_CHECK);
    loaded(world());
    const out = await planCheck.preview(w.draft.payload as CheckPayload, ctx);
    if (out.kind !== 'ready') throw new Error(`attesa una proposta, non «${out.kind}»`);
    expect(out.title).toBe('Per 20 brioche gli ingredienti bastano; di burro restano 1,1 kg');
    expect(out.resolved.items.map((i) => [i.recipeId, i.batchCount])).toEqual([[B, 1]]);
    expect(out.sim?.calc).toContain('• Brioche: 20 brioche = 1 dose da 20');
  });

  it('creare il piano da chat con 10 + 10 brioche: una riga sola da una dose, non due', async () => {
    production.getPlanForDate.mockResolvedValue(null);
    const w = onlyWrite(run('domani 10 brioche per il bar e 10 brioche per l\'hotel'));
    expect(w.draft.actionId).toBe('production.plan_set');
    const out = await planSet.preview(w.draft.payload as Parameters<typeof planSet.preview>[0], ctx);
    if (out.kind !== 'ready') throw new Error(`attesa una proposta, non «${out.kind}»`);
    expect(out.resolved.items.map((i) => [i.recipeId, i.batchCount])).toEqual([[B, 1]]);
    expect(out.lines[0]).toBe('• Brioche · 20 pezzi richiesti in tutto · 1 dose da 20 · 20 pezzi previsti');
  });

  it('ricetta senza ingredienti: copertura indeterminata, parte nota calcolata, ricetta da completare nominata', async () => {
    loaded(world({ recipes: [brioche, { ...crostata, ingredients: [] }] }));
    const out = await planCheck.preview(payload(3), ctx);
    if (out.kind !== 'ready') throw new Error(`attesa una proposta, non «${out.kind}»`);
    expect(out.title).toBe('Per 60 brioche e 3 crostate non posso dire se gli ingredienti bastano: la ricetta Crostata non ha ingredienti registrati');
    expect(out.lines[0]).toBe('Per la parte nota, 60 brioche, gli ingredienti bastano; di burro restano 500 g.');
    expect(out.lines[1]).toBe('Completa la ricetta Crostata dal sito, in Ricette.');
    expect(out.sim?.verdict).toBe('unknown');
  });

  it('il piano di oggi usa prima lo stesso burro: la prima risposta lo dice con le quantità', async () => {
    loaded(world({ committed: { [BURRO]: { before: { quantity: 0.6, dates: [TODAY] }, after: { quantity: 0, dates: [] } } } }));
    const out = await planCheck.preview(payload(3), ctx);
    if (out.kind !== 'ready') throw new Error(`attesa una proposta, non «${out.kind}»`);
    expect(out.title).toMatch(/^Per 60 brioche e 3 crostate mancano 850 g di burro, contando i 600 g che userà prima il piano di oggi, .* \(senza quel piano ne mancherebbero 250 g\)$/u);
    expect(out.resolved.short).toEqual(['850 g di burro']);
  });
});
