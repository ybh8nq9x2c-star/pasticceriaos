// =============================================================================
// e2e/measure/domani-paths.spec.ts — «Cosa riesco a produrre domani?»: gli stessi compiti prima e dopo.
//
// Caso (e2e/helpers/domani-fixtures.ts): «Per domani riesco a fare 60 brioche e 3 crostate?» con 1,4 kg
// di burro, 250 g mancanti, 2 crostate possibili tenendo le brioche, una consegna di burro attesa domani.
// Compiti:
//   T1 chat → piano salvato;   T2 app → piano salvato e ritrovato in Oggi;
//   T3 chat → app → piano;      T4 resa delle brioche assente (chat);   T5 piano di domani già presente.
// Per ogni compito: tocchi, campi digitati e RIdigitati (un dato già detto scritto di nuovo), cambi di
// canale obbligati, conti lasciati alla persona, chiamate AI (il finto OpenCode le conta), tempo macchina
// fino al piano verificato nel database, esito (piano giusto: Brioche 3 dosi, Crostata 2 dosi).
// Si lancia con `scripts/e2e/local.sh measure before|after domani-paths.spec.ts --project=telefono`.
// Il tempo è quello del collaudo automatico in locale, non di una persona: le osservazioni sul campo
// stanno a parte (reports/domani/RAPPORTO.md). Non fa parte della suite: misura, non collauda.
// =============================================================================
import * as fs from 'node:fs';
import * as path from 'node:path';
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import { HOME_OWNER, TELEGRAM_OWNER } from '../helpers/accounts';
import { login } from '../helpers/flows';
import { domaniAvailable, domaniWorld, setStockKg, tomorrowPlans, type DomaniWorld } from '../helpers/domani-fixtures';
import { db } from '../helpers/home-fixtures';
import { buttonsOf, confirmOf, TelegramSim, telegramSimAvailable, textOf, type Sent } from '../helpers/telegram-sim';

const MODE = process.env.HOME_PATHS_MODE === 'before' ? 'before' : 'after';
const OUT = path.resolve(process.env.HOME_PATHS_OUT ?? path.resolve(__dirname, '..', 'artifacts', 'home-paths'), '..', 'domani');
const QUESTION = 'Per domani riesco a fare 60 brioche e 3 crostate?';

test.describe.configure({ mode: 'serial' });
test.use({ storageState: { cookies: [], origins: [] } });
test.skip(!domaniAvailable || !telegramSimAvailable, 'misure solo sullo stack locale (scripts/e2e/local.sh measure)');

interface Record_ {
  task: string; mode: string; project: string; taps: number; typed: number; retyped: number; switches: number;
  mental: string[]; aiCalls: number; ms: number; planOk: boolean | null; plans: string[]; transcript: string[]; shots: string[]; notes: string[];
}
const records: Record_[] = [];

const clean = (m: Sent) => m.text.replace(/<\/?[bi]>/g, '') + (m.reply_markup ? `\n   ${m.reply_markup.inline_keyboard.flat().map((b) => `[${b.text}]`).join(' ')}` : '');

class Path {
  taps = 0; typed = 0; retyped = 0; switches = 0;
  readonly mental: string[] = []; readonly transcript: string[] = []; readonly shots: string[] = []; readonly notes: string[] = [];
  private readonly t0 = Date.now(); private readonly ai0: number;
  constructor(readonly task: string, readonly sim: TelegramSim, readonly project: string) { this.ai0 = sim.mimoCalls; }
  async say(request: APIRequestContext, text: string, fields: { typed: number; retyped: number }): Promise<Sent[]> {
    this.typed += fields.typed; this.retyped += fields.retyped;
    this.transcript.push(`> ${text}`);
    const reply = await this.sim.say(request, text);
    this.transcript.push(...reply.map((m) => `< ${clean(m)}`));
    return reply;
  }
  async press(request: APIRequestContext, button: { text: string; callback_data: string } | undefined): Promise<Sent[]> {
    expect(button, 'pulsante atteso nella risposta').toBeTruthy();
    this.taps++;
    this.transcript.push(`> [${button!.text}]`);
    const reply = await this.sim.tap(request, button!.callback_data);
    this.transcript.push(...reply.map((m) => `< ${clean(m)}`));
    return reply;
  }
  async tap(locator: Locator, times = 1): Promise<void> { for (let i = 0; i < times; i++) { this.taps++; await locator.click(); } }
  async fill(locator: Locator, value: string, retyped = false): Promise<void> { this.typed++; if (retyped) this.retyped++; await locator.fill(value); }
  /** Una frase che porta più dati (giorno, ricette, quantità): si contano i dati, come in chat. */
  async write(locator: Locator, value: string, fields: { typed: number; retyped: number }): Promise<void> {
    this.typed += fields.typed; this.retyped += fields.retyped; await locator.fill(value);
  }
  async choose(locator: Locator, value: string, retyped = false): Promise<void> { this.taps += 2; if (retyped) this.retyped++; await locator.selectOption(value); }
  async shot(page: Page, name: string): Promise<void> {
    const file = `${MODE}-${this.task}-${name}.png`;
    await page.screenshot({ path: path.join(OUT, file) });
    this.shots.push(file);
  }
  /** Esito nel database: UN piano per domani con le righe attese (di norma Brioche 3 dosi, Crostata 2 dosi). */
  finish(w: DomaniWorld, expected: Record<string, number> = { Brioche: 3, Crostata: 2 }): Record_ {
    const plans = tomorrowPlans(w.orgId);
    const planIds = new Set(plans.map((p) => p.planId));
    // Nessuna riga attesa = nessun piano (sola lettura).
    const ok = Object.keys(expected).length === 0 ? plans.length === 0 : planIds.size === 1 && plans.length === Object.keys(expected).length
      && Object.entries(expected).every(([recipe, batches]) => plans.some((p) => p.recipe === recipe && p.batches === batches));
    const record: Record_ = {
      task: this.task, mode: MODE, project: this.project, taps: this.taps, typed: this.typed, retyped: this.retyped, switches: this.switches,
      mental: this.mental, aiCalls: this.sim.mimoCalls - this.ai0, ms: Date.now() - this.t0, planOk: ok,
      plans: plans.map((p) => `${p.recipe} ${p.batches}`), transcript: this.transcript, shots: this.shots, notes: this.notes,
    };
    records.push(record);
    return record;
  }
}

const sim = new TelegramSim();
test.beforeAll(async () => { fs.mkdirSync(OUT, { recursive: true }); await sim.start(); });
test.afterAll(async () => {
  await sim.stop();
  if (records.length === 0) return;
  const project = records[0].project;
  fs.writeFileSync(path.join(OUT, `${MODE}-${project}.json`), JSON.stringify(records, null, 2));
});

async function ownerPage(page: Page): Promise<void> {
  await login(page, TELEGRAM_OWNER!.email, TELEGRAM_OWNER!.password);
}

// ── PRIMA: il prodotto di partenza ────────────────────────────────────────────

/** Porta lo stepper delle infornate al valore voluto partendo da quello che mostra (un tocco per unità). */
async function setBatches(p: Path, page: Page, recipe: string, target: number): Promise<void> {
  const input = page.getByLabel(`dosi di ${recipe}`, { exact: true });
  let current = parseInt(await input.inputValue(), 10) || 0;
  while (current < target) { await p.tap(page.getByRole('button', { name: `Aumenta dosi di ${recipe}` })); current++; }
  while (current > target) { await p.tap(page.getByRole('button', { name: `Diminuisci dosi di ${recipe}` })); current--; }
  await expect(input).toHaveValue(String(target));
}

/** Il modulo «Nuovo piano» di oggi: righe in infornate, fabbisogno che si aggiorna da solo. */
async function newPlanByHand(p: Path, page: Page, w: DomaniWorld, retyped: boolean): Promise<void> {
  await p.tap(page.getByRole('link', { name: 'Produzione', exact: true }).last());
  await p.tap(page.getByRole('link', { name: /Nuovo piano/ }).first());
  await expect(page.getByRole('heading', { name: 'Nuovo piano di produzione' })).toBeVisible();
  // Righe proposte dai suggerimenti: si tolgono, il caso parte da una riga vuota.
  while (await page.getByRole('button', { name: /^Rimuovi riga/ }).count() > 0) await p.tap(page.getByRole('button', { name: /^Rimuovi riga/ }).first());
  await p.fill(page.locator('#plan-new-planDate'), w.tomorrow, retyped);
  await p.choose(page.getByLabel('Ricetta riga 1'), w.recipes.brioche, retyped);
  // 60 brioche in infornate: il modulo ragiona in infornate, il conto (60 / 20 = 3) lo fa la persona.
  p.mental.push('60 brioche → 3 infornate (60 / 20)');
  await setBatches(p, page, 'Brioche', 3);
  await p.tap(page.getByRole('button', { name: /Aggiungi ricetta/ }));
  await p.choose(page.getByLabel('Ricetta riga 2'), w.recipes.crostata, retyped);
  await setBatches(p, page, 'Crostata', 3);
  const need = page.locator('#fabbisogno');
  await expect(need).toContainText('Burro');
  await expect(need).toContainText(/manca/);
  await need.scrollIntoViewIfNeeded();
  await p.shot(page, 'fabbisogno-3-crostate');
  p.notes.push(`Fabbisogno con 3 crostate: ${(await need.innerText()).replace(/\s+/g, ' ').slice(0, 400)}`);
  // Quante crostate stanno nel burro? Il modulo non lo dice: si prova a scendere e si guarda di nuovo.
  p.mental.push('quante crostate stanno con 1,4 kg di burro tenendo 60 brioche: si prova 2 e si rilegge il fabbisogno');
  await setBatches(p, page, 'Crostata', 2);
  await expect(need).not.toContainText(/manca 0,55/);
  await p.shot(page, 'fabbisogno-2-crostate');
  await p.tap(page.getByRole('button', { name: 'Crea piano' }));
  await page.waitForURL(/\/production\/[0-9a-f-]{36}/, { timeout: 45_000 });
  await p.shot(page, 'piano-salvato');
}

async function findInToday(p: Path, page: Page): Promise<void> {
  await p.tap(page.getByRole('link', { name: 'Oggi', exact: true }).last());
  await expect(page.getByRole('heading', { level: 1, name: /Oggi/ })).toBeVisible();
  const tomorrowShown = await page.getByText(/domani/i).count();
  p.notes.push(tomorrowShown > 0 ? 'Oggi nomina «domani».' : 'Oggi non mostra il piano di domani: per ritrovarlo si passa da Produzione.');
  await p.shot(page, 'oggi-dopo');
}

test.describe('prima', () => {
  test.skip(MODE !== 'before', 'solo per il prodotto di partenza');

  test('T1 chat → piano salvato', async ({ request }, info) => {
    const w = domaniWorld();
    const p = new Path('T1-chat', sim, info.project.name);
    const first = await p.say(request, QUESTION, { typed: 5, retyped: 0 });
    const answer = first.map((m) => m.text).join('\n');
    if (!/250 g|0,25 kg/.test(answer)) p.mental.push('la risposta non dice quanto burro manca per farle insieme: 1,65 − 1,4 = 0,25 kg');
    if (!/2 crostate|2 dosi di Crostata/.test(answer)) p.mental.push('la risposta non dice quante crostate stanno tenendo 60 brioche: (1,4 − 0,9) / 0,25 = 2');
    // Per salvare si riscrive tutto: data, ricette e brioche già dette, più la quantità nuova.
    const summary = await p.say(request, 'Pianifica per domani 60 brioche e 2 crostate', { typed: 5, retyped: 4 });
    await p.press(request, confirmOf(summary));
    const r = p.finish(w);
    expect(r.planOk, r.transcript.join('\n')).toBe(true);
  });

  test('T2 app → piano salvato e ritrovato in Oggi', async ({ page }, info) => {
    // Dall'10 dicembre 2026 la scheda «Domani» non ha più il modulo «Cosa riesco a produrre?»: la stessa domanda si
    // scrive in «Chiedi all'agente», che è l'agente di Telegram nel sito (modules/whatsapp/web.ts).
    const w = domaniWorld();
    await ownerPage(page);
    await page.goto('/dashboard');
    const p = new Path('T2-app', sim, info.project.name);
    const card = page.getByTestId('home-tomorrow');
    await card.scrollIntoViewIfNeeded();
    await expect(card.getByTestId('home-question')).toHaveCount(0);
    await p.shot(page, 'oggi-domanda');
    await p.tap(card.getByTestId('agent-entry'));
    const panel = page.getByTestId('agent-panel');
    const replies = panel.getByTestId('agent-msg-agent');
    const next = async (act: () => Promise<void>) => {
      const before = await replies.count();
      await act();
      await expect.poll(() => replies.count(), { timeout: 45_000 }).toBeGreaterThan(before);
      return replies.last();
    };
    await expect(panel.getByTestId('agent-input')).toBeVisible();
    await p.write(panel.getByTestId('agent-input'), QUESTION, { typed: 5, retyped: 0 });
    const answer = await next(() => p.tap(panel.getByTestId('agent-send')));
    await expect(answer).toContainText(HEADLINE);
    await expect(answer).toContainText(FIT);
    await expect(answer).toContainText('In arrivo: 2 kg di burro');
    await p.shot(page, 'simulazione-3-crostate');
    const fixed = await next(() => p.tap(answer.getByTestId('agent-button').filter({ hasText: 'Usa 2 crostate' })));
    await expect(fixed).toContainText(COVERED);
    await p.shot(page, 'simulazione-2-crostate');
    const saved = await next(() => p.tap(fixed.getByTestId('agent-button').filter({ hasText: 'Salva piano' })));
    await expect(saved).toContainText(/Piano di domani, .* salvato in bozza/u);
    await p.shot(page, 'ricevuta');
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('home-tomorrow-plan')).toContainText('Brioche 3 dosi · Crostata 2 dosi');
    await page.getByTestId('home-tomorrow-plan').scrollIntoViewIfNeeded();
    await p.shot(page, 'oggi-domani');
    const r = p.finish(w);
    expect(r.planOk, JSON.stringify(r.plans)).toBe(true);
  });

  test('T3 chat → app → piano', async ({ page, request }, info) => {
    const w = domaniWorld();
    await ownerPage(page);
    await page.goto('/dashboard');
    const p = new Path('T3-chat-app', sim, info.project.name);
    await p.say(request, QUESTION, { typed: 5, retyped: 0 });
    // Nessun collegamento dalla chat: si apre l'app a mano e si riparte dal modulo.
    p.switches++;
    p.notes.push('La risposta in chat non ha un collegamento all\'app: data, ricette e quantità si riscrivono nel modulo.');
    await newPlanByHand(p, page, w, true);
    await findInToday(p, page);
    const r = p.finish(w);
    expect(r.planOk, JSON.stringify(r.plans)).toBe(true);
  });

  test('T4 resa delle brioche assente', async ({ request }, info) => {
    const w = domaniWorld({ briocheYield: false });
    const p = new Path('T4-resa', sim, info.project.name);
    const first = await p.say(request, QUESTION, { typed: 5, retyped: 0 });
    p.notes.push(`Prima risposta: ${first.map((m) => m.text).join(' / ').slice(0, 500)}`);
    // La persona risponde con le infornate (il conto 60 / 20 lo fa lei).
    p.mental.push('60 brioche → 3 infornate (la resa la sa la persona, non il gestionale)');
    const second = await p.say(request, '3', { typed: 1, retyped: 0 });
    p.notes.push(`Dopo «3»: ${second.map((m) => m.text).join(' / ').slice(0, 500)}`);
    const keptCrostate = /Crostata/.test(second.map((m) => m.text).join('\n'));
    if (!keptCrostate) p.notes.push('La seconda risposta non riprende le crostate né la data: il lavoro va richiesto di nuovo.');
    const recipeYield = db1(`select coalesce(yield_quantity::text, 'null') from recipes where id = '${w.recipes.brioche}'`);
    p.notes.push(`Resa della ricetta Brioche dopo il dialogo: ${recipeYield}`);
    p.finish(w);
  });

  test('T5 piano di domani già presente', async ({ request }, info) => {
    const w = domaniWorld({ existingPlan: { brioche: 1 } });
    const p = new Path('T5-piano-esistente', sim, info.project.name);
    const first = await p.say(request, QUESTION, { typed: 5, retyped: 0 });
    p.notes.push(/piano/i.test(first.map((m) => m.text).join('\n'))
      ? 'La risposta nomina il piano di domani.'
      : 'La risposta non tiene conto della bozza di domani (1 dose di brioche già prevista) né chiede se aggiungere o sostituire.');
    const summary = await p.say(request, 'Pianifica per domani 60 brioche e 2 crostate', { typed: 5, retyped: 4 });
    p.notes.push(`Riepilogo: ${summary.map((m) => m.text).join(' / ').slice(0, 500)}`);
    p.finish(w);
  });
});

// ── DOPO: una simulazione sola, condivisa da chat e app ────────────────────────

const LINK = /https?:\/\/[^\s<"]+\/production\/simula\?proposta=[0-9a-f-]{36}/u;
const HEADLINE = 'Per 60 brioche e 3 crostate mancano 250 g di burro';
const FIT = 'Tenendo 60 brioche, con il saldo attuale di burro ci stanno 2 crostate.';
const COVERED = 'Per 60 brioche e 2 crostate gli ingredienti bastano';
const button = (messages: Sent[], label: string) => buttonsOf(messages).find((b) => b.text === label);
const labels = (messages: Sent[]) => buttonsOf(messages).map((b) => b.text);

/**
 * «2 crostate» in chat: dal punto 4A del turno il suggerimento è il primo pulsante («Usa 2 crostate»), un tocco che
 * corregge la riga delle crostate e ricalcola; giorno e brioche restano. «Modifica quantità» → «2 crostate» resta
 * nel conto («Vedi il calcolo»).
 */
async function twoCrostateInChat(p: Path, request: APIRequestContext, from: Sent[]): Promise<Sent[]> {
  const fit = button(from, 'Usa 2 crostate');
  if (fit) {
    const fixed = await p.press(request, fit);
    expect(textOf(fixed)).toContain(COVERED);
    return fixed;
  }
  const fix = await p.press(request, button(from, 'Modifica quantità'));
  expect(textOf(fix)).toMatch(/Che quantità cambio\?/u);
  const fixed = await p.press(request, button(fix, '2 crostate'));
  expect(textOf(fixed)).toContain(COVERED);
  return fixed;
}

async function linkOf(request: APIRequestContext, messages: Sent[], p?: Path): Promise<string> {
  const open = button(messages, 'Apri nell\'app');
  const reply = p ? await p.press(request, open) : await sim.tap(request, open!.callback_data);
  const link = LINK.exec(textOf(reply))?.[0];
  expect(link, textOf(reply)).toBeTruthy();
  return link!;
}

async function tomorrowInToday(p: Path, page: Page, expected: string): Promise<void> {
  await p.tap(page.getByRole('link', { name: 'Oggi', exact: true }).last());
  const card = page.getByTestId('home-tomorrow-plan');
  await expect(card).toContainText(expected);
  await card.scrollIntoViewIfNeeded();
  await p.shot(page, 'oggi-domani');
}

test.describe('dopo', () => {
  test.skip(MODE !== 'after', 'solo per il prototipo');

  test('T1 chat → piano salvato', async ({ request }, info) => {
    const w = domaniWorld();
    const p = new Path('T1-chat', sim, info.project.name);
    const first = await p.say(request, QUESTION, { typed: 5, retyped: 0 });
    const answer = textOf(first);
    expect(answer).toContain(HEADLINE);
    expect(answer).toContain(FIT);
    expect(answer).toMatch(/In arrivo: 2 kg di burro, consegna attesa domani.*non lo conto finché non lo ricevi/u);
    expect(labels(first)).toEqual(['Usa 2 crostate', 'Vedi il calcolo', 'Apri nell\'app']);
    const fixed = await twoCrostateInChat(p, request, first);
    expect(labels(fixed)).toEqual(['Salva piano', 'Modifica quantità', 'Apri nell\'app']);
    const saved = await p.press(request, confirmOf(fixed));
    expect(textOf(saved)).toMatch(/Piano di domani, .* salvato in bozza/u);
    expect(textOf(saved)).toMatch(/Apri il piano di domani: http/u);
    const r = p.finish(w);
    expect(r.planOk, r.transcript.join('\n')).toBe(true);
  });

  test('T2 app → piano salvato e ritrovato in Oggi', async ({ page }, info) => {
    const w = domaniWorld();
    await ownerPage(page);
    await page.goto('/dashboard');
    const p = new Path('T2-app', sim, info.project.name);
    const box = page.locator('#home-question-input');
    await box.scrollIntoViewIfNeeded();
    await p.shot(page, 'oggi-domanda');
    await p.write(box, QUESTION, { typed: 5, retyped: 0 });
    await p.tap(page.getByTestId('home-question').getByRole('button', { name: 'Verifica' }));
    await page.waitForURL(/\/production\/simula\?q=/u, { timeout: 45_000 });
    const answer = page.getByTestId('sim-answer');
    await expect(answer).toContainText(HEADLINE);
    await expect(answer).toContainText(FIT);
    await expect(page.getByTestId('sim-incoming')).toContainText('In arrivo: 2 kg di burro');
    await expect(page.getByTestId('sim-limits')).toContainText('forno, personale e orari non li verifico');
    // Il testo arriva nel DOM ancora nascosto (React rivela i blocchi in streaming con un breve ritardo): si scatta quando si vede.
    await expect(answer).toBeVisible();
    await p.shot(page, 'simulazione-3-crostate');
    await page.getByTestId('sim-calc').scrollIntoViewIfNeeded();
    await p.shot(page, 'calcolo');
    await p.tap(page.getByTestId('sim-use-fit'));
    await expect(answer).toContainText(COVERED);
    await answer.scrollIntoViewIfNeeded();
    await p.shot(page, 'simulazione-2-crostate');
    await p.tap(page.getByTestId('sim-save'));
    await expect(page.getByTestId('sim-receipt')).toContainText(/Piano di domani, .* salvato in bozza/u);
    await p.shot(page, 'ricevuta');
    await tomorrowInToday(p, page, 'Brioche 3 dosi · Crostata 2 dosi');
    const r = p.finish(w);
    expect(r.planOk, JSON.stringify(r.plans)).toBe(true);
  });

  test('T3 chat → app → piano', async ({ page, request }, info) => {
    const w = domaniWorld();
    await ownerPage(page);
    await page.goto('/dashboard');
    const p = new Path('T3-chat-app', sim, info.project.name);
    const first = await p.say(request, QUESTION, { typed: 5, retyped: 0 });
    expect(textOf(first)).toContain(HEADLINE);
    const link = await linkOf(request, first, p);
    p.notes.push('Cambio di canale scelto con «Apri nell\'app», non obbligato (la chat finisce anche da sola, T1): 0 dati riscritti.');
    p.taps++; // il tocco sul collegamento
    await page.goto(link);
    const answer = page.getByTestId('sim-answer');
    await expect(answer).toContainText(HEADLINE);
    await expect(page.getByTestId('sim-page')).toContainText('stessa versione della chat');
    await expect(answer).toBeVisible();
    await p.shot(page, 'app-dalla-chat');
    await p.tap(page.getByRole('button', { name: 'Diminuisci dosi di Crostata' }));
    await expect(answer).toContainText(COVERED);
    await expect(page.getByTestId('sim-page')).toContainText('stessa versione della chat');
    await p.shot(page, 'app-2-crostate');
    await p.tap(page.getByTestId('sim-save'));
    await expect(page.getByTestId('sim-receipt')).toContainText(/salvato in bozza/u);
    await tomorrowInToday(p, page, 'Brioche 3 dosi · Crostata 2 dosi');
    const r = p.finish(w);
    expect(r.planOk, JSON.stringify(r.plans)).toBe(true);
  });

  test('T4 resa delle brioche assente', async ({ request }, info) => {
    const w = domaniWorld({ briocheYield: false });
    const p = new Path('T4-resa', sim, info.project.name);
    const first = await p.say(request, QUESTION, { typed: 5, retyped: 0 });
    expect(textOf(first)).toContain('Quante brioche ottieni da una dose?');
    const second = await p.say(request, '20', { typed: 1, retyped: 0 });
    expect(textOf(second)).toContain(HEADLINE);
    expect(textOf(second)).toContain('Resa di Brioche solo per questa simulazione: 20 per dose. La ricetta non cambia.');
    const fixed = await twoCrostateInChat(p, request, second);
    const saved = await p.press(request, confirmOf(fixed));
    expect(textOf(saved)).toMatch(/salvato in bozza/u);
    const recipeYield = db1(`select coalesce(yield_quantity::text, 'null') from recipes where id = '${w.recipes.brioche}'`);
    p.notes.push(`Resa della ricetta Brioche dopo il dialogo: ${recipeYield} (la resa detta vale solo per la simulazione).`);
    expect(recipeYield).toBe('null');
    const r = p.finish(w);
    expect(r.planOk, r.transcript.join('\n')).toBe(true);
  });

  test('T5 piano di domani già presente', async ({ request }, info) => {
    const w = domaniWorld({ existingPlan: { brioche: 1 } });
    const p = new Path('T5-piano-esistente', sim, info.project.name);
    const first = await p.say(request, QUESTION, { typed: 5, retyped: 0 });
    expect(textOf(first)).toMatch(/c'è già una bozza: Brioche 1 dose\./u);
    expect(labels(first)).toEqual(['Sostituiscono', 'Si aggiungono']);
    const replaced = await p.press(request, button(first, 'Sostituiscono'));
    expect(textOf(replaced)).toContain(HEADLINE);
    const fixed = await twoCrostateInChat(p, request, replaced);
    const saved = await p.press(request, confirmOf(fixed));
    expect(textOf(saved)).toMatch(/salvato in bozza/u);
    const r = p.finish(w);
    expect(r.planOk, r.transcript.join('\n')).toBe(true);
  });

  // ── verifiche del comportamento (non entrano nel confronto prima/dopo) ──

  test('V1 «Vedi il calcolo», poi correzione nell\'app: il «Salva in bozza» vecchio della chat non salva', async ({ page, request }, info) => {
    const w = domaniWorld();
    await ownerPage(page);
    const p = new Path('V1-pulsante-vecchio', sim, info.project.name);
    const first = await p.say(request, QUESTION, { typed: 5, retyped: 0 });
    const calc = await p.press(request, button(first, 'Vedi il calcolo'));
    expect(textOf(calc)).toContain('Burro: 3 dosi × 300 g + 3 dosi × 250 g = 1,65 kg; in magazzino 1,4 kg → mancano 250 g');
    expect(labels(calc)).toEqual(['Salva in bozza', 'Modifica quantità', 'Apri nell\'app']);
    const proposalId = /proposta=([0-9a-f-]{36})/u.exec(await linkOf(request, calc, p))![1];
    const before = Number(db1(`select revision from whatsapp_proposals where id = '${proposalId}'`));
    await page.goto(`/production/simula?proposta=${proposalId}`);
    await page.getByRole('button', { name: 'Diminuisci dosi di Crostata' }).click();
    await expect(page.getByTestId('sim-answer')).toContainText(COVERED);
    await expect.poll(() => Number(db1(`select revision from whatsapp_proposals where id = '${proposalId}'`)), { timeout: 15_000 }).toBeGreaterThan(before);
    const stale = await p.press(request, button(calc, 'Salva in bozza'));
    expect(textOf(stale)).toContain('Questa simulazione è stata cambiata nell\'app: il pulsante di prima non vale più.');
    expect(textOf(stale)).toContain(COVERED);
    expect(tomorrowPlans(w.orgId), 'il pulsante vecchio non deve salvare 3 crostate').toEqual([]);
    // La versione di adesso, dalla chat: un tocco salva il piano giusto.
    const saved = await p.press(request, confirmOf(stale));
    expect(textOf(saved)).toMatch(/salvato in bozza/u);
    const r = p.finish(w);
    expect(r.planOk, r.transcript.join('\n')).toBe(true);
  });

  test('V2 doppio tocco su «Salva piano»: un solo piano, il secondo tocco dice «Già fatto»', async ({ request }, info) => {
    const w = domaniWorld();
    const p = new Path('V2-doppio-tocco', sim, info.project.name);
    const first = await p.say(request, 'Per domani riesco a fare 60 brioche e 2 crostate?', { typed: 5, retyped: 0 });
    expect(textOf(first)).toContain(COVERED);
    const save = confirmOf(first)!;
    await Promise.all([sim.tap(request, save.callback_data), sim.tap(request, save.callback_data)]);
    const again = await p.press(request, save);
    expect(textOf(again)).toMatch(/^Già fatto, non lo ripeto/mu);
    const r = p.finish(w);
    expect(r.planOk, JSON.stringify(r.plans)).toBe(true);
  });

  test('V3 salvato con 3 crostate: ricevuta con ciò che manca e passo facoltativo verso l\'ordine in bozza', async ({ page }, info) => {
    const w = domaniWorld();
    const orders = () => Number(db1(`select count(*) from purchase_orders where organization_id = '${w.orgId}'`));
    const ordersBefore = orders();
    await ownerPage(page);
    const p = new Path('V3-residuo', sim, info.project.name);
    await page.goto(`/production/simula?q=${encodeURIComponent(QUESTION)}`);
    await expect(page.getByTestId('sim-save')).toHaveText('Salva in bozza');
    await p.tap(page.getByTestId('sim-save'));
    const receipt = page.getByTestId('sim-receipt');
    await expect(receipt).toContainText('Restano da coprire 250 g di burro: il magazzino non si muove e nessun ordine è stato preparato');
    await expect(page.getByTestId('sim-draft-order')).toBeVisible();
    await p.shot(page, 'ricevuta-con-mancanza');
    await p.tap(page.getByTestId('sim-draft-order'));
    await page.waitForURL(/\/production\/[0-9a-f-]{36}/u, { timeout: 45_000 });
    // Il passo facoltativo è il controllo esistente del piano («Genera bozze per fornitore»): visibile, non toccato.
    const draftOrders = page.getByRole('button', { name: /Genera bozze per fornitore/u }).first();
    await expect(draftOrders).toBeVisible();
    await draftOrders.scrollIntoViewIfNeeded();
    await p.shot(page, 'piano-passo-ordine');
    expect(orders(), 'salvare il piano non prepara né invia ordini').toBe(ordersBefore);
    const r = p.finish(w, { Brioche: 3, Crostata: 3 });
    expect(r.planOk, JSON.stringify(r.plans)).toBe(true);
  });

  test('V4 sola lettura: simula in chat e nell\'app, non salva', async ({ page, request }, info) => {
    const w = domaniWorld();
    const role = db1(`select role from org_members where user_id = '${w.ownerId}' and organization_id = '${w.orgId}'`);
    db(`update org_members set role = 'viewer' where user_id = '${w.ownerId}' and organization_id = '${w.orgId}'`);
    const p = new Path('V4-sola-lettura', sim, info.project.name);
    try {
      const reply = await p.say(request, QUESTION, { typed: 5, retyped: 0 });
      expect(textOf(reply)).toContain(HEADLINE);
      expect(textOf(reply)).toMatch(/sola lettura: posso simulare/u);
      expect(buttonsOf(reply).some((b) => b.callback_data.endsWith(':confirm'))).toBe(false);
      await ownerPage(page);
      await page.goto(`/production/simula?q=${encodeURIComponent(QUESTION)}`);
      await expect(page.getByTestId('sim-readonly')).toBeVisible();
      await expect(page.getByTestId('sim-save')).toHaveCount(0);
      await p.tap(page.getByRole('button', { name: 'Diminuisci dosi di Crostata' }));
      await expect(page.getByTestId('sim-answer')).toContainText(COVERED);
      await p.shot(page, 'sola-lettura');
    } finally {
      db(`update org_members set role = '${role}' where user_id = '${w.ownerId}' and organization_id = '${w.orgId}'`);
    }
    const r = p.finish(w, {});
    expect(r.planOk, `nessun piano atteso: ${JSON.stringify(r.plans)}`).toBe(true);
  });

  test('V5 dal piano: «Verifica cosa manca» con giorno e righe già scelti, poi il piano corretto', async ({ page }, info) => {
    const w = domaniWorld({ existingPlan: { brioche: 3, crostata: 3 } });
    await ownerPage(page);
    const p = new Path('V5-dal-piano', sim, info.project.name);
    const planId = tomorrowPlans(w.orgId)[0].planId;
    await page.goto(`/production/${planId}`);
    await p.tap(page.getByTestId('plan-check-link'));
    await page.waitForURL(/\/production\/simula\?piano=/u, { timeout: 45_000 });
    await expect(page.getByTestId('sim-answer')).toContainText(HEADLINE);
    await expect(page.getByTestId('sim-answer')).toBeVisible();
    await p.shot(page, 'dal-piano');
    await p.tap(page.getByRole('button', { name: 'Diminuisci dosi di Crostata' }));
    await expect(page.getByTestId('sim-answer')).toContainText(COVERED);
    await p.tap(page.getByTestId('sim-save'));
    await expect(page.getByTestId('sim-receipt')).toContainText(/salvato in bozza/u);
    const r = p.finish(w);
    expect(r.planOk, JSON.stringify(r.plans)).toBe(true);
    expect(r.plans.length && tomorrowPlans(w.orgId)[0].planId).toBe(planId);
  });

  test('V7 app, resa assente: la pagina chiede la resa, poi la stessa simulazione; la ricetta non cambia', async ({ page }, info) => {
    const w = domaniWorld({ briocheYield: false });
    await ownerPage(page);
    const p = new Path('V7-app-resa', sim, info.project.name);
    await page.goto(`/production/simula?q=${encodeURIComponent(QUESTION)}`);
    const card = page.getByTestId('sim-yield');
    await expect(card).toContainText('Quante brioche ottieni da una dose?');
    await expect(card).toBeVisible();
    await p.shot(page, 'domanda-resa');
    await p.fill(page.locator('#sim-yield-input'), '20');
    await p.tap(card.getByRole('button', { name: 'Usa questa resa' }));
    await expect(page.getByTestId('sim-answer')).toContainText(HEADLINE);
    await expect(page.getByTestId('sim-limits')).toContainText('Resa di Brioche solo per questa simulazione: 20 per dose.');
    await p.tap(page.getByTestId('sim-use-fit'));
    await p.tap(page.getByTestId('sim-save'));
    await expect(page.getByTestId('sim-receipt')).toContainText(/salvato in bozza/u);
    expect(db1(`select coalesce(yield_quantity::text, 'null') from recipes where id = '${w.recipes.brioche}'`)).toBe('null');
    const r = p.finish(w);
    expect(r.planOk, JSON.stringify(r.plans)).toBe(true);
  });

  test('V8 app, bozza già presente: «Sostituiscono» e salvataggio sullo stesso piano', async ({ page }, info) => {
    const w = domaniWorld({ existingPlan: { brioche: 1 } });
    const planId = tomorrowPlans(w.orgId)[0].planId;
    await ownerPage(page);
    const p = new Path('V8-app-bozza', sim, info.project.name);
    await page.goto(`/production/simula?q=${encodeURIComponent(QUESTION)}`);
    const mode = page.getByTestId('sim-mode');
    await expect(mode).toContainText('c\'è già una bozza: Brioche 1 dose');
    await expect(mode).toBeVisible();
    await p.shot(page, 'sostituire-o-aggiungere');
    await p.tap(mode.getByRole('button', { name: 'Sostituiscono' }));
    await expect(page.getByTestId('sim-answer')).toContainText(HEADLINE);
    await p.tap(page.getByTestId('sim-use-fit'));
    await p.tap(page.getByTestId('sim-save'));
    await expect(page.getByTestId('sim-receipt')).toContainText(/salvato in bozza/u);
    const r = p.finish(w);
    expect(r.planOk, JSON.stringify(r.plans)).toBe(true);
    expect(tomorrowPlans(w.orgId)[0].planId).toBe(planId);
  });

  test('V9 pagina aperta dalla chat, poi correzione in chat: la pagina vecchia non salva e mostra la versione di adesso', async ({ page, request }, info) => {
    const w = domaniWorld();
    await ownerPage(page);
    const p = new Path('V9-pagina-superata', sim, info.project.name);
    const first = await p.say(request, QUESTION, { typed: 5, retyped: 0 });
    await page.goto(await linkOf(request, first, p));
    await expect(page.getByTestId('sim-answer')).toContainText(HEADLINE);
    await expect(page.getByTestId('sim-save')).toHaveText('Salva in bozza');
    const fixed = await twoCrostateInChat(p, request, first);
    // La pagina è ancora sulla revisione di prima (3 crostate): il suo salvataggio non deve scrivere.
    await p.tap(page.getByTestId('sim-save'));
    await expect(page.getByTestId('sim-notice')).toContainText('La simulazione è cambiata dopo il calcolo');
    await expect(page.getByTestId('sim-answer')).toContainText(COVERED);
    expect(tomorrowPlans(w.orgId), 'la pagina superata non deve salvare 3 crostate').toEqual([]);
    await p.tap(page.getByTestId('sim-save'));
    await expect(page.getByTestId('sim-receipt')).toContainText(/salvato in bozza/u);
    const again = await p.press(request, confirmOf(fixed));
    expect(textOf(again)).toMatch(/^Già fatto, non lo ripeto/mu);
    const r = p.finish(w);
    expect(r.planOk, JSON.stringify(r.plans)).toBe(true);
  });

  test('V10 il saldo cambia fra la risposta e il salvataggio: nessun piano, risposta aggiornata (chat e app)', async ({ page, request }, info) => {
    const w = domaniWorld();
    const TWO = 'Per domani riesco a fare 60 brioche e 2 crostate?';
    const SHORT400 = 'Per 60 brioche e 2 crostate mancano 400 g di burro';
    const p = new Path('V10-rilettura', sim, info.project.name);
    const first = await p.say(request, TWO, { typed: 5, retyped: 0 });
    expect(textOf(first)).toContain(COVERED);
    setStockKg(w, w.ingredients.burro, 1.0);
    const changed = await p.press(request, confirmOf(first));
    expect(textOf(changed)).toContain('qualcosa è cambiato nel gestionale: non ho applicato la versione vecchia');
    expect(textOf(changed)).toContain(SHORT400);
    expect(tomorrowPlans(w.orgId), 'chat: nessun piano con il saldo vecchio').toEqual([]);
    // App: stessa regola con l'impronta dei dati visti dalla pagina.
    setStockKg(w, w.ingredients.burro, 1.4);
    await ownerPage(page);
    await page.goto(`/production/simula?q=${encodeURIComponent(TWO)}`);
    await expect(page.getByTestId('sim-answer')).toContainText(COVERED);
    setStockKg(w, w.ingredients.burro, 1.0);
    await page.getByTestId('sim-save').click();
    await expect(page.getByTestId('sim-notice')).toBeVisible();
    await expect(page.getByTestId('sim-answer')).toContainText(SHORT400);
    await p.shot(page, 'app-saldo-cambiato');
    const r = p.finish(w, {});
    expect(r.planOk, `nessun piano atteso: ${JSON.stringify(r.plans)}`).toBe(true);
  });

  test('V6 collegamento della chat: da sloggati riapre la stessa simulazione dopo il login; scaduta resta compilata; altra pasticceria no', async ({ page, request, browser }) => {
    const w = domaniWorld();
    const first = await sim.say(request, QUESTION);
    const link = await linkOf(request, first);
    // Da sloggati: login, poi la stessa simulazione (la query sopravvive al rimando).
    await page.goto(link);
    await page.waitForURL(/\/login\?/u);
    expect(new URL(page.url()).searchParams.get('next')).toMatch(/^\/production\/simula\?proposta=[0-9a-f-]{36}$/u);
    await page.getByLabel('Email').fill(TELEGRAM_OWNER!.email);
    await page.getByLabel('Password').fill(TELEGRAM_OWNER!.password);
    await page.getByRole('button', { name: 'Accedi' }).click();
    await page.waitForURL(/\/production\/simula\?proposta=/u, { timeout: 45_000 });
    await expect(page.getByTestId('sim-answer')).toContainText(HEADLINE);
    // Scaduta: si apre lo stesso, compilata, e si salva come simulazione dell'app.
    const proposalId = /proposta=([0-9a-f-]{36})/u.exec(link)![1];
    db(`update whatsapp_proposals set status = 'expired' where id = '${proposalId}'`);
    await page.reload();
    await expect(page.getByTestId('sim-answer')).toContainText(HEADLINE);
    await expect(page.getByTestId('sim-page')).not.toContainText('stessa versione della chat');
    await page.getByTestId('sim-use-fit').click();
    await page.getByTestId('sim-save').click();
    await expect(page.getByTestId('sim-receipt')).toContainText(/salvato in bozza/u);
    expect(tomorrowPlans(w.orgId).map((x) => `${x.recipe} ${x.batches}`)).toEqual(['Brioche 3', 'Crostata 2']);
    // Un'altra pasticceria: la stessa proposta non esiste.
    if (HOME_OWNER) {
      const other = await browser.newContext({ baseURL: new URL(link).origin, storageState: { cookies: [], origins: [] } });
      const otherPage = await other.newPage();
      await login(otherPage, HOME_OWNER.email, HOME_OWNER.password);
      await otherPage.goto(link);
      // Pagina «non trovata» (notFound): con loading.tsx di (main) la risposta è in streaming, quindi lo stato HTTP resta 200.
      await expect(otherPage.getByRole('heading', { level: 1, name: '404' })).toBeVisible();
      await expect(otherPage.getByTestId('sim-page')).toHaveCount(0);
      await other.close();
    }
  });
});

function db1(sql: string): string {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { db } = require('../helpers/home-fixtures') as typeof import('../helpers/home-fixtures');
  return db(sql).split('\n')[0] ?? '';
}
