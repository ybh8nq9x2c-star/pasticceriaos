// =============================================================================
// e2e/measure/turno-paths.spec.ts — il turno del forno e del laboratorio: gli stessi compiti prima e dopo.
//
// Dati (e2e/helpers/turno-fixtures.ts): 72 brioche prenotate entro le 9 di domani fra quattro clienti, piano di
// domani a 60 (3 dosi da 20), burro a 1,4 kg, un DDT di 14 righe (due dubbie), un piano di oggi in corso.
// Compiti (uno per intervento):
//   P1a ricetta incompleta · P1b due righe da 10 pezzi · P1c pezzi, porzioni e dosi · P1d altri piani aperti
//   P2a ritiri di domani in chat · P2b ritiri di domani nell'app · P3 app → Telegram
//   P4a «Usa 2 crostate» · P4c DDT per differenze · P4d sfornata effettiva · P5 forno per le 7:30
// Per ogni compito: tempo macchina fino al record verificato, tocchi, campi digitati e RIdigitati, chiarimenti,
// cambi di canale obbligati, conti lasciati alla persona, errori di quantità, chiamate AI (contate dal finto
// OpenCode) ed esito (giusto, errore, non completato, decisione umana).
// Si lancia con `scripts/e2e/local.sh measure before|after turno-paths.spec.ts --project=telefono`.
// Tempi del collaudo automatico in locale, non di persone: le osservazioni sul campo stanno a parte.
// =============================================================================
import * as fs from 'node:fs';
import * as path from 'node:path';
import { expect, test, type APIRequestContext, type Locator, type Page } from '@playwright/test';
import { TELEGRAM_OWNER } from '../helpers/accounts';
import { login } from '../helpers/flows';
import { domaniAvailable, tomorrowPlans } from '../helpers/domani-fixtures';
import { db } from '../helpers/home-fixtures';
import { buttonsOf, confirmOf, TelegramSim, telegramSimAvailable, textOf, type Sent } from '../helpers/telegram-sim';
import { BY_NINE, OVEN_LAB, bookingStatuses, briocheOutputsToday, counterPieces, ddtCase, ddtFacts, ovenFacts, planFacts, todayBriochePosted, turnoWorld, type TurnoWorld } from '../helpers/turno-fixtures';

test.use({ storageState: { cookies: [], origins: [] } });
test.skip(!domaniAvailable || !telegramSimAvailable, 'misure solo sullo stack locale (scripts/e2e/local.sh measure)');
test.describe.configure({ mode: 'serial' });

const MODE = process.env.HOME_PATHS_MODE === 'before' ? 'before' : 'after';
const OUT = path.resolve(process.env.HOME_PATHS_OUT ?? path.resolve(__dirname, '..', 'artifacts', 'home-paths'), '..', 'turno');
const QUESTION = 'Per domani riesco a fare 60 brioche e 3 crostate?';

type Outcome = 'giusto' | 'errore' | 'non completato' | 'decisione umana';
interface Record_ {
  task: string; mode: string; project: string; taps: number; typed: number; retyped: number; clarifications: number; switches: number;
  mental: string[]; quantityErrors: string[]; aiCalls: number; ms: number; outcome: Outcome; verified: string;
  transcript: string[]; shots: string[]; notes: string[];
}
const records: Record_[] = [];
// Il testo va a Telegram in HTML: nella trascrizione si legge come in chat («&» e non «&amp;»).
const entities = (t: string) => t.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
const clean = (m: Sent) => entities(m.text.replace(/<\/?[bi]>/g, '')) + (m.reply_markup ? `\n   ${m.reply_markup.inline_keyboard.flat().map((b) => `[${b.text}]`).join(' ')}` : '');

class Path {
  taps = 0; typed = 0; retyped = 0; clarifications = 0; switches = 0;
  readonly mental: string[] = []; readonly quantityErrors: string[] = []; readonly transcript: string[] = []; readonly shots: string[] = []; readonly notes: string[] = [];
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
  async photo(request: APIRequestContext, reading: Parameters<TelegramSim['photo']>[1], caption?: string): Promise<Sent[]> {
    this.transcript.push(`> [foto del DDT]${caption ? ` «${caption}»` : ''}`);
    const reply = await this.sim.photo(request, reading, caption);
    this.transcript.push(...reply.map((m) => `< ${clean(m)}`));
    return reply;
  }
  async tap(locator: Locator, times = 1): Promise<void> { for (let i = 0; i < times; i++) { this.taps++; await locator.click(); } }
  async fill(locator: Locator, value: string, retyped = false): Promise<void> { this.typed++; if (retyped) this.retyped++; await locator.fill(value); }
  async write(locator: Locator, value: string, fields: { typed: number; retyped: number }): Promise<void> {
    this.typed += fields.typed; this.retyped += fields.retyped; await locator.fill(value);
  }
  async shot(page: Page, name: string): Promise<void> {
    const file = `${MODE}-${this.task}-${name}.png`;
    await page.screenshot({ path: path.join(OUT, file) });
    this.shots.push(file);
  }
  finish(outcome: Outcome, verified: string): Record_ {
    const record: Record_ = {
      task: this.task, mode: MODE, project: this.project, taps: this.taps, typed: this.typed, retyped: this.retyped,
      clarifications: this.clarifications, switches: this.switches, mental: this.mental, quantityErrors: this.quantityErrors,
      aiCalls: this.sim.mimoCalls - this.ai0, ms: Date.now() - this.t0, outcome, verified,
      transcript: this.transcript, shots: this.shots, notes: this.notes,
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
  // Un giro parziale (-g) aggiorna i suoi compiti e lascia gli altri.
  const file = path.join(OUT, `${MODE}-${records[0].project}.json`);
  const previous: Record_[] = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : [];
  const merged = [...previous.filter((r) => !records.some((x) => x.task === r.task)), ...records].sort((a, b) => a.task.localeCompare(b.task));
  fs.writeFileSync(file, JSON.stringify(merged, null, 2));
});

async function ownerPage(page: Page): Promise<void> { await login(page, TELEGRAM_OWNER!.email, TELEGRAM_OWNER!.password); }
const plansText = (w: TurnoWorld) => tomorrowPlans(w.orgId).map((p) => `${p.recipe} ${p.batches}`).join(', ') || 'nessun piano';
const planIs = (w: TurnoWorld, expected: Record<string, number>) => {
  const plans = tomorrowPlans(w.orgId);
  return new Set(plans.map((p) => p.planId)).size === 1 && plans.length === Object.keys(expected).length
    && Object.entries(expected).every(([recipe, batches]) => plans.some((p) => p.recipe === recipe && p.batches === batches));
};
const button = (messages: Sent[], label: string | RegExp) => buttonsOf(messages).find((b) => (typeof label === 'string' ? b.text === label : label.test(b.text)));
/** «7:30», ora di Roma (come le risposte del forno). */
const romeClockOf = (d: Date) => {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Rome', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(d).map((x) => [x.type, x.value]));
  return `${Number(parts.hour)}:${parts.minute}`;
};
const clockMinutes = (clock: string) => { const [h, m] = clock.split(':').map(Number); return h * 60 + m; };

// ── PRIMA: il prodotto di 7e26e27 ─────────────────────────────────────────────

test.describe('prima', () => {
  test.skip(MODE !== 'before', 'solo misura «prima»');

  test('P1a ricetta senza ingredienti: la risposta', async ({ request }, info) => {
    const w = turnoWorld({ plan: null, crostataIncomplete: true });
    const p = new Path('P1a-ricetta-incompleta', sim, info.project.name);
    const reply = await p.say(request, QUESTION, { typed: 5, retyped: 0 });
    const said = textOf(reply);
    // La crostata non ha ingredienti: dire «bastano» per tutte e tre è un errore di copertura.
    if (/bastano/u.test(said.split('\n')[0] ?? '')) p.quantityErrors.push('dice «bastano» con la Crostata senza ingredienti');
    if (!/Crostata/u.test(said) || !/ingredient/u.test(said)) p.notes.push('non nomina la ricetta incompleta');
    p.finish(p.quantityErrors.length ? 'errore' : 'giusto', `prima riga: ${said.split('\n')[0]}; piano: ${plansText(w)}`);
  });

  test('P1b due righe da 10 pezzi della stessa ricetta', async ({ request }, info) => {
    const w = turnoWorld({ plan: null });
    const p = new Path('P1b-dieci-piu-dieci', sim, info.project.name);
    const reply = await p.say(request, 'Per domani riesco a fare 10 brioche per il bar e 10 brioche per l\'hotel?', { typed: 5, retyped: 0 });
    const calc = button(reply, 'Vedi il calcolo');
    const shown = calc ? textOf(await p.press(request, calc)) : textOf(reply);
    // 20 pezzi = una dose = 300 g di burro: con 1,4 kg ne restano 1,1 kg. Due dosi lasciano 800 g.
    if (/800 g|600 g|2 dosi/u.test(shown)) p.quantityErrors.push('arrotonda ogni riga a una dose: 2 dosi e 600 g di burro per 20 brioche invece di 1 dose e 300 g');
    p.finish(p.quantityErrors.length ? 'errore' : (/1,1 kg|1 dose/u.test(shown) ? 'giusto' : 'non completato'), `risposta: ${shown.replace(/\n/g, ' · ').slice(0, 300)}`);
    void w;
  });

  test('P1c pezzi, porzioni e dosi nel dettaglio del piano', async ({ page }, info) => {
    const w = turnoWorld({ plan: { brioche: 3, crostata: 3 } });
    await ownerPage(page);
    const p = new Path('P1c-unita', sim, info.project.name);
    const planId = tomorrowPlans(w.orgId)[0].planId;
    await page.goto(`/production/${planId}`);
    const main = page.locator('main');
    await expect(main).toContainText('Crostata');
    await expect(main).toBeVisible();
    await p.shot(page, 'dettaglio-piano');
    const text = (await main.innerText()).replace(/\s+/g, ' ');
    // Tre crostate (una torta per dose, 8 porzioni): «24 pz» confonde porzioni e pezzi; il dettaglio deve dire le 3 torte.
    if (/24 pz/u.test(text)) p.quantityErrors.push('Crostata: «24 pz» (porzioni contate come pezzi) invece di 3 torte da 8 porzioni');
    const cakes = /3 crostate/u.test(text);
    if (!cakes) p.notes.push('Il dettaglio non dice quante crostate escono: solo dosi e porzioni.');
    p.notes.push(`Dettaglio: ${text.match(/Crostata.{0,80}/u)?.[0] ?? ''}`);
    p.finish(p.quantityErrors.length ? 'errore' : cakes ? 'giusto' : 'non completato', `dettaglio del piano ${planId}`);
  });

  test('P1d un piano di oggi impegna lo stesso burro', async ({ request }, info) => {
    const w = turnoWorld({ plan: null, todayPlan: { brioche: 2 } });
    const p = new Path('P1d-altri-piani', sim, info.project.name);
    const reply = await p.say(request, QUESTION, { typed: 5, retyped: 0 });
    const first = textOf(reply).split('\n').slice(0, 2).join(' ');
    // Oggi 2 dosi non ancora sfornate usano 600 g: domani ne mancano 850 g, non 250 g.
    if (!/oggi|altri piani/iu.test(first)) p.quantityErrors.push('la prima risposta non dice che il piano di oggi usa 600 g dello stesso burro');
    p.finish(p.quantityErrors.length ? 'errore' : 'giusto', `prime righe: ${first}`);
    void w;
  });

  test('P2a «Ho coperto tutti i ritiri di domani mattina?» in chat, poi la dose in più', async ({ request }, info) => {
    const w = turnoWorld();
    const p = new Path('P2a-ritiri-chat', sim, info.project.name);
    const first = await p.say(request, 'Ho coperto tutti i ritiri di domani mattina?', { typed: 2, retyped: 0 });
    const said = textOf(first);
    p.notes.push(`Prima risposta: ${said.replace(/\n/g, ' · ').slice(0, 300)}`);
    if (!/da pianificare/u.test(said)) {
      // La chat non confronta ritiri e piano: la persona somma le prenotazioni e le confronta col piano.
      p.mental.push('somma dei ritiri entro le 9: 30 + 24 + 12 + 6 = 72');
      p.mental.push('72 prenotate − 60 nel piano = 12 da pianificare → una dose in più (20) → 80, 8 oltre i ritiri');
      if (!/72/u.test(said)) {
        const list = await p.say(request, 'Che ritiri ho domani?', { typed: 1, retyped: 1 });
        p.clarifications++;
        p.notes.push(`Elenco: ${textOf(list).replace(/\n/g, ' · ').slice(0, 300)}`);
      }
      let reply = await p.say(request, 'Per domani riesco a fare 80 brioche?', { typed: 3, retyped: 2 });
      const replace = button(reply, 'Sostituiscono');
      if (replace) { p.clarifications++; reply = await p.press(request, replace); }
      const save = confirmOf(reply);
      if (save) await p.press(request, save);
    }
    const ok = planIs(w, { Brioche: 4 });
    p.finish(ok ? 'giusto' : 'non completato', `piano di domani: ${plansText(w)}`);
  });

  test('P2b ritiri di domani nell\'app, poi la dose in più', async ({ page }, info) => {
    const w = turnoWorld();
    await ownerPage(page);
    const p = new Path('P2b-ritiri-app', sim, info.project.name);
    await page.goto('/banco');
    p.taps++;
    await expect(page.getByRole('heading', { name: 'Ritiri di oggi' })).toBeVisible();
    p.notes.push('Banco mostra solo i ritiri di oggi: per domani si passa da Magazzino › Ritiri per giorno.');
    // Magazzino › Ritiri per giorno › «Domani» (tre tocchi).
    await page.goto(`/inventory/ritiri?data=${w.tomorrow}`);
    p.taps += 3;
    const answer = page.getByTestId('pickups-answer');
    await expect(answer).toContainText('pezzi da consegnare');
    await expect(page.locator('main')).toContainText('Brioche');
    await expect(answer).toBeVisible();
    await p.shot(page, 'ritiri-domani');
    p.notes.push(`Ritiri: ${(await page.locator('main').innerText()).replace(/\s+/g, ' ').match(/Ritiri di.{0,300}/u)?.[0] ?? ''}`);
    p.mental.push('quanti ritiri sono entro le 9 (la pagina somma tutto il giorno, 82, senza fasce orarie)');
    p.mental.push('72 entro le 9 − 60 nel piano = 12 → una dose in più → 80, 8 oltre i ritiri');
    const planId = tomorrowPlans(w.orgId)[0].planId;
    await page.goto(`/production/${planId}`);
    p.taps += 2;
    await p.tap(page.getByTestId('plan-check-link'));
    await page.waitForURL(/\/production\/simula\?piano=/u, { timeout: 45_000 });
    await expect(page.getByTestId('sim-answer')).toBeVisible();
    await p.tap(page.getByRole('button', { name: 'Aumenta dosi di Brioche' }));
    await p.tap(page.getByTestId('sim-save'));
    await expect(page.getByTestId('sim-receipt')).toContainText(/salvato in bozza/u);
    await p.shot(page, 'ricevuta');
    const ok = planIs(w, { Brioche: 4 });
    p.finish(ok ? 'giusto' : 'non completato', `piano di domani: ${plansText(w)}`);
  });

  test('P3 simulazione iniziata nell\'app, poi Telegram', async ({ page, request }, info) => {
    const w = turnoWorld({ plan: null });
    await ownerPage(page);
    const p = new Path('P3-app-telegram', sim, info.project.name);
    await page.goto(`/production/simula?q=${encodeURIComponent(QUESTION)}`);
    p.typed += 5;
    await expect(page.getByTestId('sim-answer')).toBeVisible();
    await p.tap(page.getByTestId('sim-use-fit'));
    await p.shot(page, 'app-2-crostate');
    // Nessuna strada dall'app alla chat: in Telegram la simulazione si riscrive da capo.
    p.switches++;
    p.notes.push('La simulazione dell\'app non si riprende in chat: si riscrive la domanda con le quantità già corrette.');
    const reply = await p.say(request, 'Per domani riesco a fare 60 brioche e 2 crostate?', { typed: 5, retyped: 5 });
    const save = confirmOf(reply);
    if (save) await p.press(request, save);
    const ok = planIs(w, { Brioche: 3, Crostata: 2 });
    p.finish(ok ? 'giusto' : 'non completato', `piano di domani: ${plansText(w)}`);
  });

  test('P4a «2 crostate» in Telegram', async ({ request }, info) => {
    const w = turnoWorld({ plan: null });
    const p = new Path('P4a-usa-2-crostate', sim, info.project.name);
    let reply = await p.say(request, QUESTION, { typed: 5, retyped: 0 });
    p.notes.push(`Pulsanti: ${buttonsOf(reply).map((b) => b.text).join(' · ')}`);
    reply = await p.press(request, button(reply, 'Modifica quantità'));
    reply = await p.press(request, button(reply, '2 crostate'));
    await p.press(request, confirmOf(reply));
    const ok = planIs(w, { Brioche: 3, Crostata: 2 });
    p.finish(ok ? 'giusto' : 'non completato', `piano di domani: ${plansText(w)}`);
  });

  test('P4c foto di un DDT di 14 righe in Telegram, poi l\'app', async ({ page, request }, info) => {
    const w = turnoWorld({ plan: null });
    const c = ddtCase(w);
    const p = new Path('P4c-ddt-differenze', sim, info.project.name);
    let reply = await p.photo(request, c.reading);
    p.notes.push(`Prima risposta: ${textOf(reply).replace(/\n/g, ' · ').slice(0, 400)}`);
    // Le differenze si cercano in chat: «Confronta ordine» chiede la riga illeggibile, poi si conferma l'arrivo.
    const compare = button(reply, 'Confronta ordine');
    if (compare) {
      reply = await p.press(request, compare);
      p.notes.push(`Confronto: ${textOf(reply).replace(/\n/g, ' · ').slice(0, 400)}`);
    }
    if (/non si legge/iu.test(textOf(reply))) {
      p.clarifications++;
      reply = await p.say(request, '4 kg', { typed: 1, retyped: 0 });
      p.notes.push(`Dopo la riga 6: ${textOf(reply).replace(/\n/g, ' · ').slice(0, 600)}`);
    }
    const arrived = button(reply, 'Merce arrivata');
    if (arrived) {
      reply = await p.press(request, arrived);
      p.notes.push(`Merce arrivata: ${textOf(reply).replace(/\n/g, ' · ').slice(0, 400)}`);
    }
    for (let i = 0; i < 2 && confirmOf(reply); i++) reply = await p.press(request, confirmOf(reply));
    p.notes.push(`Ultima risposta: ${textOf(reply).replace(/\n/g, ' · ').slice(0, 300)}`);
    // Nell'app: la stessa pratica con la lettura già fatta?
    await ownerPage(page);
    await page.goto('/receipts');
    p.taps += 2;
    await expect(page.locator('main')).toBeVisible();
    await p.shot(page, 'ricevimenti');
    const listed = (await page.locator('main').innerText()).replace(/\s+/g, ' ');
    p.notes.push(/DDT-2026-1407/u.test(listed) ? 'La pratica del DDT compare fra i ricevimenti.' : 'Nessuna pratica del DDT fra i ricevimenti: nell\'app si ricomincia dall\'ordine.');
    const facts = ddtFacts(w, c.orderId);
    p.notes.push(`Ricevimenti ${facts.receipts}, movimenti ${facts.movements}, ricevuto ${facts.received}`);
    p.finish(facts.receipts === 1 ? 'giusto' : 'non completato', `ricevimenti dell'ordine: ${facts.receipts}, movimenti ${facts.movements}`);
  });

  test('P4d «Ne sono uscite 54 invece di 60»', async ({ request }, info) => {
    const w = turnoWorld({ plan: null, todayPlan: { brioche: 3 } });
    const before = counterPieces(w, w.recipes.brioche);
    const p = new Path('P4d-sfornata', sim, info.project.name);
    let reply = await p.say(request, 'Ne sono uscite 54 invece di 60', { typed: 2, retyped: 0 });
    p.notes.push(`Risposta: ${textOf(reply).replace(/\n/g, ' · ').slice(0, 300)}`);
    const save = confirmOf(reply);
    if (save) reply = await p.press(request, save);
    const posted = todayBriochePosted(w);
    const delta = counterPieces(w, w.recipes.brioche) - before;
    const outputs = briocheOutputsToday(w);
    if (delta !== 0 && delta !== 54) p.quantityErrors.push(`a banco +${delta} invece di +54`);
    if (outputs.length > 1) p.quantityErrors.push(`${outputs.length} carichi della stessa sfornata`);
    p.finish(delta === 54 && posted?.posted === 3 ? 'giusto' : (p.quantityErrors.length ? 'errore' : 'non completato'),
      `banco +${delta}; infornate postate ${posted?.posted ?? '?'} su ${posted?.batches ?? '?'}`);
  });

  test('P5 «Riesco a consegnare per le 7:30?»', async ({ request }, info) => {
    turnoWorld();
    const p = new Path('P5-forno', sim, info.project.name);
    const reply = await p.say(request, 'Riesco a consegnare le brioche di domani per le 7:30?', { typed: 3, retyped: 0 });
    const said = textOf(reply);
    p.notes.push(`Risposta: ${said.replace(/\n/g, ' · ').slice(0, 300)}`);
    p.mental.push('a ritroso dalle 7:30: cottura, lievitazione, preparazione e infornate, a mente o su carta');
    p.finish(/7:30|07:30/u.test(said) && /inforn/u.test(said) ? 'giusto' : 'non completato', 'nessun orario calcolato');
  });
});

// ── DOPO: il prodotto di questo incarico, sugli stessi dati sintetici ──────────────────────────────

const LINK = /https?:\/\/[^\s<"]+/u;
const linkIn = (messages: Sent[], pathPart: string) => textOf(messages).match(new RegExp(`https?://[^\\s<"]+${pathPart.replace(/[/?]/g, '\\$&')}[^\\s<"]*`, 'u'))?.[0] ?? null;
async function openFromChat(request: APIRequestContext, p: Path, messages: Sent[]): Promise<string> {
  const open = button(messages, 'Apri nell\'app');
  const reply = await p.press(request, open);
  const link = LINK.exec(textOf(reply))?.[0];
  expect(link, textOf(reply)).toBeTruthy();
  return link!;
}

test.describe('dopo', () => {
  test.skip(MODE !== 'after', 'solo misura «dopo»');

  test('P1a ricetta senza ingredienti: copertura indeterminata, parte nota, ricetta da completare', async ({ request, page }, info) => {
    const w = turnoWorld({ plan: null, crostataIncomplete: true });
    await ownerPage(page);
    const p = new Path('P1a-ricetta-incompleta', sim, info.project.name);
    const reply = await p.say(request, QUESTION, { typed: 5, retyped: 0 });
    const said = textOf(reply);
    const first = said.split('\n')[0] ?? '';
    if (/bastano/u.test(first) && !/non posso dire/u.test(first)) p.quantityErrors.push('dice «bastano» con la Crostata senza ingredienti');
    const named = /non posso dire se gli ingredienti bastano: la ricetta Crostata non ha ingredienti registrati/u.test(first);
    const known = /Per la parte nota, 60 brioche, gli ingredienti bastano; di burro restano 500 g/u.test(said);
    // Nell'app la stessa risposta e il collegamento diretto alla ricetta da completare.
    await page.goto(await openFromChat(request, p, reply));
    const complete = page.getByTestId('sim-complete-recipe');
    await expect(complete).toBeVisible();
    await expect(complete).toContainText('Completa la ricetta Crostata');
    await expect(page.getByTestId('sim-answer')).toContainText('non posso dire se gli ingredienti bastano');
    await p.shot(page, 'simulazione-ricetta-incompleta');
    await p.tap(complete);
    await expect(page).toHaveURL(new RegExp(`/recipes/${w.recipes.crostata}/edit`));
    await expect(page.locator('main').getByRole('heading').first()).toBeVisible();
    await p.shot(page, 'ricetta-da-completare');
    p.notes.push('Aprire l\'app qui è una scelta: serve a completare la ricetta, la risposta in chat è già completa.');
    p.finish(p.quantityErrors.length ? 'errore' : named && known ? 'giusto' : 'non completato',
      `prima riga: ${first}; parte nota: ${known ? 'sì' : 'no'}; ricetta aperta: /recipes/${w.recipes.crostata}/edit`);
  });

  test('P1b due righe da 10 pezzi della stessa ricetta: una dose, restano 1,1 kg, salvata una dose', async ({ request }, info) => {
    const w = turnoWorld({ plan: null });
    const p = new Path('P1b-dieci-piu-dieci', sim, info.project.name);
    const reply = await p.say(request, 'Per domani riesco a fare 10 brioche per il bar e 10 brioche per l\'hotel?', { typed: 5, retyped: 0 });
    const said = textOf(reply);
    if (/800 g|600 g|2 dosi/u.test(said)) p.quantityErrors.push('arrotonda ogni riga a una dose');
    const receipt = await p.press(request, confirmOf(reply));
    const got = textOf(receipt);
    const saved = planIs(w, { Brioche: 1 });
    if (!saved) p.quantityErrors.push(`piano salvato: ${plansText(w)} invece di Brioche 1`);
    p.finish(p.quantityErrors.length ? 'errore' : /restano 1,1 kg/u.test(said) && /1 dose → 20 brioche/u.test(got) ? 'giusto' : 'non completato',
      `risposta: ${said.split('\n')[0]}; ricevuta: ${got.replace(/\n/g, ' · ').slice(0, 200)}; piano: ${plansText(w)}`);
  });

  test('P1c pezzi, porzioni e dosi: calcolo, ricevuta e dettaglio del piano', async ({ request, page }, info) => {
    const w = turnoWorld({ plan: null });
    await ownerPage(page);
    const p = new Path('P1c-unita', sim, info.project.name);
    const reply = await p.say(request, QUESTION, { typed: 5, retyped: 0 });
    const calc = await p.press(request, button(reply, 'Vedi il calcolo'));
    const calcText = textOf(calc);
    const receipt = await p.press(request, confirmOf(calc));
    const got = textOf(receipt);
    if (/24 pz/u.test(calcText + got)) p.quantityErrors.push('porzioni contate come pezzi');
    const inCalc = /Crostata: 3 crostate = 3 dosi da 1 \(24 porzioni\)/u.test(calcText);
    const inReceipt = /Crostata · 3 dosi → 3 crostate \(24 porzioni\)/u.test(got);
    // Dal collegamento della ricevuta al dettaglio del piano: le 3 torte, le 24 porzioni, le 3 dosi.
    const link = linkIn(receipt, '/production/');
    expect(link, got).toBeTruthy();
    p.taps++;
    await page.goto(link!);
    const main = page.locator('main');
    const block = main.getByTestId('plan-block-ricette');
    const cakes = block.getByText('3 dosi → 3 crostate (24 porzioni)');
    await expect(cakes).toBeVisible();
    // La riga della crostata (le torte, non le porzioni) al centro della schermata.
    await cakes.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await p.shot(page, 'dettaglio-piano');
    const text = (await main.innerText()).replace(/\s+/g, ' ');
    if (/24 pz/u.test(text)) p.quantityErrors.push('dettaglio: «24 pz»');
    const inDetail = /3 dosi → 3 crostate \(24 porzioni\)/u.test(text) && /3 crostate/u.test(text);
    p.notes.push(`Dettaglio: ${text.match(/Crostata.{0,80}/u)?.[0] ?? ''}`);
    p.finish(p.quantityErrors.length ? 'errore' : inCalc && inReceipt && inDetail ? 'giusto' : 'non completato',
      `calcolo ${inCalc ? 'sì' : 'no'} · ricevuta ${inReceipt ? 'sì' : 'no'} · dettaglio ${inDetail ? 'sì' : 'no'}; piano: ${plansText(w)}`);
  });

  test('P1d un piano di oggi impegna lo stesso burro: detto nella prima riga, con le quantità', async ({ request }, info) => {
    const w = turnoWorld({ plan: null, todayPlan: { brioche: 2 } });
    const p = new Path('P1d-altri-piani', sim, info.project.name);
    const reply = await p.say(request, QUESTION, { typed: 5, retyped: 0 });
    const first = textOf(reply).split('\n')[0] ?? '';
    // Oggi 2 dosi non ancora sfornate usano 600 g: domani ne mancano 850 g, non 250 g.
    const ok = /mancano 850 g di burro, contando i 600 g che userà prima il piano di oggi/u.test(first) && /senza quel piano ne mancherebbero 250 g/u.test(first);
    if (!ok) p.quantityErrors.push(`prima riga: ${first}`);
    p.finish(ok ? 'giusto' : 'errore', `prima riga: ${first}`);
    void w;
  });
  test('P2a «Ho coperto tutti i ritiri di domani mattina?» in chat: fasce, 22 da pianificare, due dosi in più', async ({ request }, info) => {
    const w = turnoWorld();
    const statuses = bookingStatuses(w);
    const p = new Path('P2a-ritiri-chat', sim, info.project.name);
    const first = await p.say(request, 'Ho coperto tutti i ritiri di domani mattina?', { typed: 2, retyped: 0 });
    const said = textOf(first);
    // Stessi dati di «prima»: entro le 12 ci sono anche le 10 delle 11:00 (Caffè Sole): 82, non 72.
    const counted = /fino alle 12: non tutti coperti dal piano/u.test(said) && /Restano da pianificare 22 brioche/u.test(said)
      && /08:30 Sig\.ra Bianchi \(prova\) 12 · ne mancano 6/u.test(said) && /11:00 Caffè Sole \(prova\) 10 · ne mancano 10/u.test(said);
    if (/Restano da pianificare 12 brioche/u.test(said)) p.quantityErrors.push('dimentica il ritiro delle 11:00');
    const offer = button(first, 'Simula 2 dosi in più');
    expect(offer, said).toBeTruthy();
    const preview = await p.press(request, offer);
    const shown = textOf(preview);
    // Cento brioche: coperti tutti gli 82, 18 per il banco; di burro ne mancano 100 g (la consegna di domani non si conta).
    const pickupsOk = /82 brioche prenotate, coperte; con 100 ne restano 18 che puoi destinare al banco/u.test(shown);
    const shortOk = /mancano 100 g di burro/u.test(shown);
    // La mancanza di burro è una decisione del titolare: il conto, poi il salvataggio («Salva in bozza» dal punto 4B).
    const calc = await p.press(request, button(preview, 'Vedi il calcolo'));
    const saveText = confirmOf(calc)?.text ?? '?';
    await p.press(request, confirmOf(calc));
    const saved = planIs(w, { Brioche: 5 });
    const unchanged = JSON.stringify(bookingStatuses(w)) === JSON.stringify(statuses);
    if (!unchanged) p.quantityErrors.push('il salvataggio del piano ha cambiato lo stato delle prenotazioni');
    p.notes.push(`La mancanza di 100 g di burro (con la dose che copre le 11:00) resta una decisione del titolare: «Vedi il calcolo» → «${saveText}».`);
    p.finish(p.quantityErrors.length ? 'errore' : counted && pickupsOk && shortOk && saved ? 'giusto' : 'non completato',
      `fasce: ${counted ? 'sì' : 'no'}; anteprima ritiri: ${pickupsOk ? 'sì' : 'no'}; burro: ${shortOk ? 'sì' : 'no'}; piano: ${plansText(w)}; prenotazioni invariate: ${unchanged ? 'sì' : 'no'}`);
  });

  test('P2c accettazione: 72 entro le 9, «Simula 1 dose in più», 8 per il banco, salvato solo alla conferma', async ({ request }, info) => {
    const w = turnoWorld({ pickups: BY_NINE });
    const statuses = bookingStatuses(w);
    const p = new Path('P2c-ritiri-accettazione', sim, info.project.name);
    const first = await p.say(request, 'Ho coperto tutti i ritiri di domani mattina?', { typed: 2, retyped: 0 });
    const said = textOf(first);
    const twelve = /Restano da pianificare 12 brioche/u.test(said);
    const offer = button(first, 'Simula 1 dose in più');
    expect(offer, said).toBeTruthy();
    const preview = await p.press(request, offer);
    const shown = textOf(preview);
    const need = /Per 80 brioche gli ingredienti bastano; di burro restano 200 g/u.test(shown);
    const eight = /72 brioche prenotate, coperte; con 80 ne restano 8 che puoi destinare al banco/u.test(shown);
    const before = planIs(w, { Brioche: 3 });
    const receipt = await p.press(request, confirmOf(preview));
    const saved = planIs(w, { Brioche: 4 });
    const unchanged = JSON.stringify(bookingStatuses(w)) === JSON.stringify(statuses);
    if (!before) p.quantityErrors.push('il piano è cambiato prima della conferma');
    if (!unchanged) p.quantityErrors.push('il salvataggio del piano ha cambiato lo stato delle prenotazioni');
    p.finish(p.quantityErrors.length ? 'errore' : twelve && need && eight && saved ? 'giusto' : 'non completato',
      `12 da pianificare: ${twelve ? 'sì' : 'no'}; fabbisogno: ${need ? 'sì' : 'no'}; 8 al banco: ${eight ? 'sì' : 'no'}; ricevuta: ${textOf(receipt).replace(/\n/g, ' · ').slice(0, 220)}; piano: ${plansText(w)}; prenotazioni invariate: ${unchanged ? 'sì' : 'no'}`);
  });

  test('P2b ritiri di domani nell\'app: copertura per fascia, poi le dosi in più', async ({ page }, info) => {
    const w = turnoWorld();
    await ownerPage(page);
    const p = new Path('P2b-ritiri-app', sim, info.project.name);
    // Stesso percorso di «prima» fino ai ritiri di domani (Magazzino › Ritiri per giorno › Domani), poi «Mattina».
    await page.goto(`/inventory/ritiri?data=${w.tomorrow}`);
    p.taps += 3;
    await p.tap(page.getByRole('link', { name: 'Mattina, fino alle 12' }));
    await page.waitForURL(/fino=12:00/u);
    const headline = page.getByTestId('pickups-coverage-headline');
    await expect(headline).toBeVisible();
    await expect(headline).toContainText('non tutti coperti dal piano');
    const section = page.getByTestId('pickups-coverage');
    await expect(section).toContainText('Restano da pianificare 22 brioche');
    await section.scrollIntoViewIfNeeded();
    await p.shot(page, 'copertura-mattina');
    const text = (await section.innerText()).replace(/\s+/g, ' ');
    const slots = /08:30 Sig\.ra Bianchi \(prova\) 12 ne mancano 6/u.test(text) && /11:00 Caffè Sole \(prova\) 10 ne mancano 10/u.test(text);
    await p.tap(page.getByTestId('pickups-simulate'));
    await page.waitForURL(/\/production\/simula\?/u, { timeout: 45_000 });
    const line = page.getByTestId('sim-pickups');
    await expect(line).toBeVisible();
    await expect(line).toContainText('con 100 ne restano 18 che puoi destinare al banco');
    await p.shot(page, 'simulazione-dosi-in-piu');
    await p.tap(page.getByTestId('sim-save'));
    await expect(page.getByTestId('sim-receipt')).toContainText(/salvato in bozza/u);
    const saved = planIs(w, { Brioche: 5 });
    p.notes.push(`Copertura: ${text.slice(0, 300)}`);
    p.finish(saved && slots ? 'giusto' : 'non completato', `fasce: ${slots ? 'sì' : 'no'}; piano di domani: ${plansText(w)}`);
  });

  test('P3 simulazione iniziata nell\'app, poi Telegram: «riprendi», niente da riscrivere', async ({ page, request }, info) => {
    const w = turnoWorld({ plan: null });
    await ownerPage(page);
    const p = new Path('P3-app-telegram', sim, info.project.name);
    await page.goto(`/production/simula?q=${encodeURIComponent(QUESTION)}`);
    p.typed += 5;
    await expect(page.getByTestId('sim-answer')).toBeVisible();
    await p.tap(page.getByTestId('sim-use-fit'));
    // La prima correzione fa nascere la bozza sul server: l'indirizzo la identifica (098).
    await expect(page).toHaveURL(/\/production\/simula\?proposta=[0-9a-f-]{36}$/u, { timeout: 20_000 });
    await expect(page.getByTestId('sim-draft')).toContainText('«riprendi»');
    await p.tap(page.getByTestId('sim-to-chat'));
    await expect(page.getByTestId('sim-handoff')).toBeVisible();
    await p.shot(page, 'app-continua-in-chat');
    // Il passaggio di canale è la scelta del compito, come in «prima»: qui senza riscrivere nulla.
    p.switches++;
    const reply = await p.say(request, 'riprendi', { typed: 1, retyped: 0 });
    const said = textOf(reply);
    const resumed = /Riprendo la simulazione per domani/u.test(said) && /2 crostate/u.test(said) && /60 brioche/u.test(said);
    const save = confirmOf(reply);
    if (save) await p.press(request, save);
    // Verifica (non conta come passo del compito): la pagina rimasta aperta non salva una seconda volta.
    await page.getByTestId('sim-save').click();
    await expect(page.getByTestId('sim-receipt').or(page.getByTestId('sim-notice'))).toBeVisible();
    const ok = planIs(w, { Brioche: 3, Crostata: 2 });
    p.notes.push(`Pagina dopo la conferma in chat: ${(await page.getByTestId('sim-receipt').or(page.getByTestId('sim-notice')).first().innerText()).replace(/\s+/g, ' ').slice(0, 200)}`);
    p.finish(ok && resumed ? 'giusto' : 'non completato', `ripresa in chat con le quantità dell'app: ${resumed ? 'sì' : 'no'}; piano di domani: ${plansText(w)}`);
  });

  test('P3b dal link della chat al record esatto, dopo il login', async ({ browser, request }, info) => {
    turnoWorld({ plan: null });
    const p = new Path('P3b-link-dopo-login', sim, info.project.name);
    const asked = await p.say(request, QUESTION, { typed: 5, retyped: 0 });
    const link = await openFromChat(request, p, asked);
    const target = new URL(link);
    expect(target.pathname + target.search).toMatch(/^\/production\/simula\?proposta=[0-9a-f-]{36}$/u);
    // Un telefono senza sessione: il login e poi la stessa simulazione, non la home.
    const ctx = await browser.newContext({ storageState: { cookies: [], origins: [] }, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    try {
      const page = await ctx.newPage();
      await page.goto(target.pathname + target.search);
      await page.waitForURL(/\/login\?/u);
      await p.fill(page.getByLabel('Email'), TELEGRAM_OWNER!.email);
      await p.fill(page.getByLabel('Password'), TELEGRAM_OWNER!.password);
      await p.tap(page.getByRole('button', { name: 'Accedi' }));
      await page.waitForURL((u) => u.pathname === target.pathname && u.search === target.search, { timeout: 45_000 });
      await expect(page.getByTestId('sim-answer')).toBeVisible();
      await expect(page.getByTestId('sim-page')).toContainText('stessa versione della chat');
      await p.shot(page, 'record-dopo-login');
      p.finish('giusto', `dopo il login: ${new URL(page.url()).pathname}${new URL(page.url()).search}`);
    } finally {
      await ctx.close();
    }
  });

  test('P3c l\'agente nelle pagine: Oggi e piano, su telefono e su desktop', async ({ page, browser }, info) => {
    const w = turnoWorld();
    await ownerPage(page);
    const p = new Path('P3c-agente-pagine', sim, info.project.name);
    // Oggi › Domani › «Chiedi all'agente» › «Verifica i ritiri di domani».
    await page.goto('/dashboard');
    const card = page.getByTestId('home-tomorrow');
    await card.scrollIntoViewIfNeeded();
    await p.tap(card.getByTestId('agent-entry'));
    const panel = page.getByTestId('agent-panel');
    await expect(panel).toBeVisible();
    await expect(panel.getByTestId('agent-subject')).toContainText(/^Domani, .+ · Ritiri e piano di domani$/u);
    // In Oggi il pannello è la conversazione con l'agente: la scorciatoia parte come un messaggio scritto.
    await p.tap(panel.getByRole('button', { name: 'Verifica i ritiri di domani' }));
    await expect(panel.getByTestId('agent-msg-agent').last()).toContainText('Restano da pianificare', { timeout: 45_000 });
    await p.shot(page, 'telefono-oggi-ritiri');
    const oggi = (await panel.getByTestId('agent-msg-agent').last().innerText()).replace(/\s+/g, ' ');
    await page.keyboard.press('Escape');
    // Piano di domani (telefono): stessa domanda «Verifica cosa manca», giorno e oggetto in testa; la barra delle azioni resta.
    const planId = tomorrowPlans(w.orgId)[0]?.planId;
    expect(planId).toBeTruthy();
    await page.goto(`/production/${planId}`);
    await p.tap(page.getByTestId('agent-entry'));
    await expect(panel.getByTestId('agent-subject')).toContainText('Piano di produzione');
    await p.tap(panel.getByRole('button', { name: 'Verifica cosa manca' }));
    await expect(panel.getByTestId('agent-answer')).toContainText(/brioche/iu);
    await p.shot(page, 'telefono-piano-manca');
    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();
    // Desktop: pannello laterale non modale; il titolo del piano e le sue righe restano visibili accanto.
    const desk = await browser.newContext({ storageState: { cookies: [], origins: [] }, viewport: { width: 1280, height: 860 } });
    try {
      const d = await desk.newPage();
      await login(d, TELEGRAM_OWNER!.email, TELEGRAM_OWNER!.password);
      await d.goto(`/production/${planId}`);
      await d.getByTestId('agent-entry').click();
      const side = d.getByTestId('agent-panel');
      await expect(side).toBeVisible();
      await d.getByRole('button', { name: 'Verifica cosa manca' }).click();
      await expect(side.getByTestId('agent-answer')).toContainText(/brioche/iu);
      const h1 = (await d.getByRole('heading', { level: 1 }).boundingBox())!;
      const box = (await side.boundingBox())!;
      const visible = h1.x + h1.width <= box.x || h1.y + h1.height <= box.y;
      expect(visible, 'il titolo del piano resta visibile accanto al pannello').toBe(true);
      await d.screenshot({ path: path.join(OUT, `${MODE}-P3c-agente-pagine-desktop-piano.png`) });
      p.shots.push(`${MODE}-P3c-agente-pagine-desktop-piano.png`);
      p.notes.push(`Oggi, ritiri di domani: ${oggi.slice(0, 300)}`);
      p.finish(visible ? 'giusto' : 'non completato', `risposta in Oggi e nel piano; desktop con il record visibile: ${visible ? 'sì' : 'no'}`);
    } finally {
      await desk.close();
    }
  });
});

// ── DOPO, punto 4: meno lavoro durante il turno ────────────────────────────────────────────────────

test.describe('dopo · punto 4', () => {
  test.skip(MODE !== 'after', 'solo misura «dopo»');

  test('P4a «Usa 2 crostate» in Telegram: un tocco ricalcola, il salvataggio resta a parte', async ({ request }, info) => {
    const w = turnoWorld({ plan: null });
    const p = new Path('P4a-usa-2-crostate', sim, info.project.name);
    let reply = await p.say(request, QUESTION, { typed: 5, retyped: 0 });
    p.notes.push(`Pulsanti: ${buttonsOf(reply).map((b) => b.text).join(' · ')}`);
    const fit = button(reply, 'Usa 2 crostate');
    expect(fit, textOf(reply)).toBeTruthy();
    reply = await p.press(request, fit);
    // Ricalcolato e non salvato: il piano nasce solo dal tocco di salvataggio.
    const recalculated = /Per 60 brioche e 2 crostate gli ingredienti bastano/u.test(textOf(reply)) && tomorrowPlans(w.orgId).length === 0;
    p.notes.push(`Dopo «Usa 2 crostate»: ${textOf(reply).split('\n')[0]} · pulsanti ${buttonsOf(reply).map((b) => b.text).join(' · ')}; ancora nessun piano: ${recalculated ? 'sì' : 'no'}`);
    await p.press(request, confirmOf(reply));
    const ok = planIs(w, { Brioche: 3, Crostata: 2 });
    p.finish(ok && recalculated ? 'giusto' : 'non completato', `piano di domani: ${plansText(w)}; ricalcolo senza salvare: ${recalculated ? 'sì' : 'no'}`);
  });

  test('P4b «Salva in bozza» con ciò che resta da coprire: ricevuta con l\'effetto, l\'ordine a parte', async ({ request }, info) => {
    const w = turnoWorld({ plan: null });
    const orders = () => Number(db(`select count(*) from purchase_orders where organization_id = '${w.orgId}'`));
    const ordersBefore = orders();
    const p = new Path('P4b-salva-in-bozza', sim, info.project.name);
    let reply = await p.say(request, QUESTION, { typed: 5, retyped: 0 });
    reply = await p.press(request, button(reply, 'Vedi il calcolo'));
    const toCover = textOf(reply).split('\n').find((l) => /^Restano da coprire/u.test(l)) ?? '';
    const label = confirmOf(reply)?.text ?? '';
    p.notes.push(`Accanto al salvataggio: «${toCover}» · pulsante «${label}»`);
    reply = await p.press(request, confirmOf(reply));
    const receipt = textOf(reply);
    p.notes.push(`Ricevuta: ${receipt.replace(/\n/g, ' · ').slice(0, 500)}`);
    const effect = /Restano da coprire 250 g di burro: il magazzino non si muove e nessun ordine è stato preparato/u.test(receipt)
      && /inviarlo è un passo a parte/u.test(receipt) && /Apri il piano di domani: http/u.test(receipt);
    const ok = planIs(w, { Brioche: 3, Crostata: 3 }) && orders() === ordersBefore;
    p.finish(ok && effect && label === 'Salva in bozza' && toCover === 'Restano da coprire 250 g di burro.' ? 'giusto' : 'non completato',
      `etichetta «${label}»; effetto detto: ${effect ? 'sì' : 'no'}; ordini ${orders() - ordersBefore}; piano di domani: ${plansText(w)}`);
  });

  test('P4c foto di un DDT di 14 righe in Telegram, poi l\'app: la stessa pratica, la prima differenza aperta', async ({ page, request }, info) => {
    const w = turnoWorld({ plan: null });
    const c = ddtCase(w);
    await ownerPage(page);
    const p = new Path('P4c-ddt-differenze', sim, info.project.name);
    let reply = await p.photo(request, c.reading);
    p.notes.push(`Prima risposta: ${textOf(reply).replace(/\n/g, ' · ').slice(0, 400)}`);
    // «Apri ricevimento» si scrive (i tre pulsanti del menu sono Merce arrivata, Archivia DDT, Confronta ordine).
    reply = await p.say(request, 'apri ricevimento', { typed: 1, retyped: 0 });
    const summary = textOf(reply);
    p.notes.push(`Riepilogo: ${summary.replace(/\n/g, ' · ').slice(0, 700)}`);
    const counted = /DDT di 14 righe: 12 come l'ordine, 2 da guardare\./u.test(summary);
    reply = await p.press(request, confirmOf(reply));
    const opened = textOf(reply);
    p.notes.push(`Ricevuta: ${opened.replace(/\n/g, ' · ').slice(0, 700)}`);
    const link = opened.match(/https?:\/\/\S+\/receipts\/[0-9a-f-]{36}\?differenze=1/u)?.[0];
    expect(link, opened).toBeTruthy();
    const opening = ddtFacts(w, c.orderId);
    const noStock = opening.receipts === 1 && opening.movements === 0 && opening.received === 0;
    // Nell'app, dal link della chat: la stessa pratica, con la lettura già fatta; la prima differenza aperta.
    p.switches++;
    p.taps++;
    const target = new URL(link!);
    await page.goto(target.pathname + target.search);
    const differences = page.getByTestId('receipt-practice-differences');
    const rows = differences.locator('li[data-practice="difference"]');
    await expect(rows).toHaveCount(2);
    const first = rows.first();
    await expect(first).toHaveClass(/ring-warning-strong/u);
    await expect(first).toBeInViewport();
    await expect(first.getByTestId('receipt-line-compare')).toHaveText('Ordinato 2 kg · sul DDT 2,5 kg · arrivato: da verificare');
    await expect(rows.nth(1).getByTestId('receipt-line-compare')).toHaveText('Ordinato 4 kg · sul DDT non si legge · arrivato: da verificare');
    await expect(page.getByTestId('receipt-practice-as-document')).toContainText('Come sul DDT · 12 righe');
    await expect(page.getByTestId('receipt-fill-as-document')).toHaveText('Le altre 12 righe arrivate come sul DDT');
    await p.shot(page, 'prima-differenza');
    p.notes.push(`Prima differenza nell'app: ${(await first.innerText()).replace(/\s+/g, ' ').slice(0, 300)}`);
    // La foto originale per controllare la riga incerta: dalla pratica, con il link firmato della pagina del documento.
    const original = differences.getByTestId('receipt-practice-original');
    await expect(original).toHaveAttribute('href', /^\/documents\/[0-9a-f-]{36}$/u);
    await p.tap(original);
    await expect(page.getByRole('img', { name: 'Documento allegato' })).toBeVisible();
    await p.shot(page, 'foto-ddt');
    p.taps++;
    await page.goBack();
    await expect(rows).toHaveCount(2);
    // Le differenze una per una: le mandorle sono 2 kg (la riga 11 del DDT era incerta), la panna 4 kg.
    for (const [name, quantity] of [['Mandorle pelate', '2'], ['Panna fresca', '4']] as const) {
      const row = rows.filter({ hasText: name });
      const field = row.getByLabel(/^Ricevuto/u);
      await p.tap(field);
      await p.fill(field, quantity);
      await p.tap(row.getByRole('button', { name: 'Salva' }));
      await expect(rows.filter({ hasText: name })).toHaveCount(0);
    }
    const fill = page.getByTestId('receipt-fill-as-document');
    await expect(fill).toHaveText('Le 12 righe arrivate come sul DDT');
    await p.tap(fill);
    await expect(page.getByRole('status').first()).toContainText('12 righe in bozza come sul DDT');
    const confirm = page.getByRole('button', { name: 'Conferma e aggiorna magazzino' });
    await expect(confirm).toBeEnabled();
    await p.shot(page, 'prima-della-conferma');
    await p.tap(confirm);
    // Dopo la conferma la pagina si ridisegna con la ricevuta del passaggio (il messaggio di esito può non
    // vedersi più): è lo stato stabile da fotografare, con ciò che è entrato a magazzino.
    const passage = page.getByTestId('passage-receipt');
    await expect(passage).toContainText('Ricevimento registrato');
    await expect(passage).toContainText('14 righe');
    await page.waitForLoadState('networkidle');
    await passage.scrollIntoViewIfNeeded();
    await expect(passage).toBeInViewport();
    await p.shot(page, 'confermato');
    const facts = ddtFacts(w, c.orderId);
    p.notes.push(`Ricevimenti ${facts.receipts}, movimenti ${facts.movements}, ricevuto ${facts.received}`);
    p.notes.push('I 0,5 kg di mandorle che il DDT riporta oltre l\'ordine non entrano sull\'ordine (P0046): se arrivati davvero, si registrano dal sito senza ordine.');
    if (Math.abs(facts.received - 77.1) > 1e-6) p.quantityErrors.push(`ricevuto sull'ordine ${facts.received} invece di 77,1`);
    const ok = counted && noStock && facts.receipts === 1 && facts.movements === 14 && p.quantityErrors.length === 0;
    p.finish(ok ? 'giusto' : (p.quantityErrors.length ? 'errore' : 'non completato'),
      `ricevimenti dell'ordine: ${facts.receipts}, movimenti ${facts.movements} (0 prima della conferma: ${noStock ? 'sì' : 'no'}); riepilogo 12 + 2: ${counted ? 'sì' : 'no'}`);
  });

  test('P4c-oltre l\'ordine: 2,5 kg di mandorle come sul DDT, il carico è rifiutato e decide la persona', async ({ page, request }, info) => {
    const w = turnoWorld({ plan: null });
    const c = ddtCase(w);
    await ownerPage(page);
    const p = new Path('P4c-ddt-oltre-ordine', sim, info.project.name);
    // Variante con la didascalia: «apri il ricevimento» scritto sotto la foto.
    p.typed++;
    let reply = await p.photo(request, c.reading, 'apri il ricevimento');
    reply = await p.press(request, confirmOf(reply));
    const link = textOf(reply).match(/https?:\/\/\S+\/receipts\/[0-9a-f-]{36}\?differenze=1/u)?.[0];
    expect(link, textOf(reply)).toBeTruthy();
    p.switches++;
    p.taps++;
    const target = new URL(link!);
    await page.goto(target.pathname + target.search);
    const rows = page.getByTestId('receipt-practice-differences').locator('li[data-practice="difference"]');
    await expect(rows).toHaveCount(2);
    for (const [name, quantity] of [['Mandorle pelate', '2,5'], ['Panna fresca', '4']] as const) {
      const row = rows.filter({ hasText: name });
      const field = row.getByLabel(/^Ricevuto/u);
      await p.tap(field);
      await p.fill(field, quantity);
      await p.tap(row.getByRole('button', { name: 'Salva' }));
      await expect(rows.filter({ hasText: name })).toHaveCount(0);
    }
    await p.tap(page.getByTestId('receipt-fill-as-document'));
    await expect(page.getByRole('status').first()).toContainText('12 righe in bozza come sul DDT');
    // Il riepilogo prima del tap legge il residuo dell'ordine: la riga oltre si legge qui, non solo nel rifiuto.
    const box = page.locator('#conferma');
    await expect(box.getByTestId('receipt-over-residual')).toContainText('Mandorle pelate · Ricevuti 2,5 kg, 0,5 kg oltre il residuo dell\'ordine');
    await expect(box).not.toContainText('tutto come atteso');
    await p.shot(page, 'riepilogo');
    p.notes.push(`Riepilogo prima del tap: ${(await box.innerText()).replace(/\s+/g, ' ').slice(0, 300)}`);
    await p.tap(page.getByRole('button', { name: 'Conferma e aggiorna magazzino' }));
    const refusal = page.getByRole('alert').filter({ hasText: /Mandorle pelate/u });
    await expect(refusal).toBeVisible();
    await p.shot(page, 'rifiuto');
    const said = (await refusal.innerText()).replace(/\s+/g, ' ');
    p.notes.push(`Rifiuto: ${said.slice(0, 300)}`);
    const facts = ddtFacts(w, c.orderId);
    p.notes.push(`Ricevimenti ${facts.receipts}, movimenti ${facts.movements}, ricevuto ${facts.received}`);
    p.notes.push('Decisione della persona: scrivere 2 kg sull\'ordine e registrare i 0,5 kg in più senza ordine, oppure chiamare il fornitore.');
    if (facts.movements !== 0) p.quantityErrors.push(`${facts.movements} movimenti dopo un rifiuto`);
    p.finish(facts.receipts === 1 && facts.movements === 0 ? 'decisione umana' : 'errore',
      `carico rifiutato (oltre l'ordine), ricevimenti ${facts.receipts}, movimenti ${facts.movements}`);
  });

  test('P4d «Ne sono uscite 54 invece di 60»: le brioche del piano di oggi, previsti e ottenuti prima del tocco', async ({ request }, info) => {
    const w = turnoWorld({ plan: null, todayPlan: { brioche: 3 } });
    const before = counterPieces(w, w.recipes.brioche);
    const p = new Path('P4d-sfornata', sim, info.project.name);
    let reply = await p.say(request, 'Ne sono uscite 54 invece di 60', { typed: 2, retyped: 0 });
    const said = textOf(reply);
    p.notes.push(`Riepilogo: ${said.replace(/\n/g, ' · ').slice(0, 500)}`);
    const shown = /Sfornata di oggi: Brioche, 3 dosi del piano/u.test(said) && /ottenuti 54 su 60 previsti: a banco carico 54/u.test(said);
    const save = confirmOf(reply);
    if (save) reply = await p.press(request, save);
    const posted = todayBriochePosted(w);
    const delta = counterPieces(w, w.recipes.brioche) - before;
    const outputs = briocheOutputsToday(w);
    if (delta !== 0 && delta !== 54) p.quantityErrors.push(`a banco +${delta} invece di +54`);
    if (outputs.length > 1) p.quantityErrors.push(`${outputs.length} carichi della stessa sfornata`);
    p.finish(delta === 54 && posted?.posted === 3 && shown ? 'giusto' : (p.quantityErrors.length ? 'errore' : 'non completato'),
      `banco +${delta}; infornate postate ${posted?.posted ?? '?'} su ${posted?.batches ?? '?'}; previsti e ottenuti prima del tocco: ${shown ? 'sì' : 'no'}`);
  });

  test('P4d-ritiri con le prenotazioni di oggi: i ritiri che cambiano prima del tocco, nessuna prenotazione toccata', async ({ request }, info) => {
    const w = turnoWorld({ plan: null, todayPlan: { brioche: 3 }, pickups: BY_NINE, pickupsDay: 'today' });
    const statuses = bookingStatuses(w);
    const p = new Path('P4d-sfornata-ritiri', sim, info.project.name);
    let reply = await p.say(request, 'Ne sono uscite 54 invece di 60', { typed: 2, retyped: 0 });
    const said = textOf(reply);
    p.notes.push(`Riepilogo: ${said.replace(/\n/g, ' · ').slice(0, 600)}`);
    const pickups = /Ritiri di oggi, [^:]+: 72 brioche prenotate; con 54 ne mancano 18 dai ritiri delle 08:30 in poi\./u.test(said)
      && /i 18 pezzi che mancano li assegni tu, nessun cliente viene tolto da solo/u.test(said);
    const save = confirmOf(reply);
    if (save) reply = await p.press(request, save);
    const unchanged = JSON.stringify(bookingStatuses(w)) === JSON.stringify(statuses);
    if (!unchanged) p.quantityErrors.push('la sfornata ha cambiato lo stato delle prenotazioni');
    p.finish(p.quantityErrors.length ? 'errore' : pickups && todayBriochePosted(w)?.posted === 3 ? 'giusto' : 'non completato',
      `ritiri nel riepilogo: ${pickups ? 'sì' : 'no'}; prenotazioni invariate: ${unchanged ? 'sì' : 'no'}`);
  });
});

// ── DOPO, punto 5: il forno per le 7:30 ─────────────────────────────────────────────────────────────
// Stessa domanda del «prima»; la simulazione non prenota il forno e non promette nulla al cliente.

test.describe('dopo · punto 5', () => {
  test.skip(MODE !== 'after', 'solo misura «dopo»');

  test('P5 «Riesco a consegnare per le 7:30?»: infornate, avvio, forno già occupato, ingredienti a parte', async ({ request }, info) => {
    const w = turnoWorld({ oven: OVEN_LAB });
    const statuses = bookingStatuses(w);
    const oven = ovenFacts(w);
    const p = new Path('P5-forno', sim, info.project.name);
    const reply = await p.say(request, 'Riesco a consegnare le brioche di domani per le 7:30?', { typed: 3, retyped: 0 });
    const said = textOf(reply);
    p.notes.push(`Risposta: ${said.replace(/\n/g, ' · ').slice(0, 1200)}`);
    const source = /^Brioche per le 7:30 di domani, [^:]+: 60 pezzi, dal piano di domani, [^(]+\(3 dosi\)\./u.test(said);
    const ingredients = /\nIngredienti: per 60 brioche gli ingredienti bastano/u.test(said);
    const time = /\nOrario: sì, se inizi la preparazione entro le 3:09 di domani/u.test(said);
    const loads = /• 3 infornate da 20 pezzi; il forno ne cuoce 2 insieme: 2 giri di forno da 18 min, 5:54–6:12 e 6:12–6:30\./u.test(said);
    const overlap = /• Forno già occupato dalle 6:30 alle 7:15 \(Pane \(prova\)\)\./u.test(said) && /l'avvio anticipa di 1 h\./u.test(said);
    const limits = /Semilavorati: il gestionale non registra se sono già pronti/u.test(said) && /non prenoto il forno e non prometto la consegna al cliente/u.test(said);
    const after = ovenFacts(w);
    const unchanged = JSON.stringify(bookingStatuses(w)) === JSON.stringify(statuses) && after.occupations === oven.occupations && after.ovens === oven.ovens && planIs(w, { Brioche: 3 });
    if (!loads) p.quantityErrors.push('infornate o giri di forno diversi da 3 infornate in 2 giri (5:54–6:30)');
    p.finish(source && ingredients && time && loads && overlap && limits && unchanged ? 'giusto' : (p.quantityErrors.length ? 'errore' : 'non completato'),
      `avvio entro le 3:09 di domani (4:09 senza l'occupazione delle 6:30–7:15); 3 infornate in 2 giri; ingredienti e orario su righe distinte: ${ingredients && time ? 'sì' : 'no'}; occupazioni ${oven.occupations} → ${after.occupations}; prenotazioni e piano invariati: ${unchanged ? 'sì' : 'no'}`);
  });

  test('P5-dato-mancante: il riposo non è dichiarato → una domanda, il conto solo per la simulazione, salvarlo è un gesto a parte', async ({ request }, info) => {
    const w = turnoWorld({ oven: { ...OVEN_LAB, brioche: { ...OVEN_LAB.brioche, rest: null }, occupations: [] } });
    const p = new Path('P5-forno-dato-mancante', sim, info.project.name);
    let reply = await p.say(request, 'Riesco a consegnare le brioche di domani per le 7:30?', { typed: 3, retyped: 0 });
    const question = textOf(reply);
    p.notes.push(`Domanda: ${question.replace(/\n/g, ' · ').slice(0, 400)}`);
    const asked = /Per rispondere mi manca un dato: riposo o lievitazione\./u.test(question) && /Vale solo per questa simulazione/u.test(question);
    if (asked) p.clarifications++;
    reply = await p.say(request, '2 ore', { typed: 1, retyped: 0 });
    const said = textOf(reply);
    p.notes.push(`Risposta: ${said.replace(/\n/g, ' · ').slice(0, 900)}`);
    const time = /\nOrario: sì, se inizi la preparazione entro le 4:09 di domani/u.test(said);
    const onlyNow = /• Detto ora, solo per questa simulazione: riposo o lievitazione 2 h\./u.test(said);
    const notSaved = ovenFacts(w).briocheRest === null;
    reply = await p.press(request, button(reply, 'Salva per il futuro'));
    const preview = textOf(reply);
    p.notes.push(`Anteprima: ${preview.replace(/\n/g, ' · ').slice(0, 400)}`);
    const previewOk = /Salvo per Brioche, per i prossimi lavori/u.test(preview) && /riposo o lievitazione 2 h \(finora: non dichiarato\)/u.test(preview);
    const stillNotSaved = ovenFacts(w).briocheRest === null;
    reply = await p.press(request, confirmOf(reply));
    const receipt = textOf(reply);
    p.notes.push(`Ricevuta: ${receipt.replace(/\n/g, ' · ').slice(0, 300)}`);
    const rest = ovenFacts(w).briocheRest;
    const saved = rest === 120 && /Salvato per Brioche: riposo o lievitazione 2 h\./u.test(receipt);
    if (rest !== null && rest !== 120) p.quantityErrors.push(`riposo salvato ${rest} min invece di 120`);
    p.finish(asked && time && onlyNow && notSaved && previewOk && stillNotSaved && saved ? 'giusto' : (p.quantityErrors.length ? 'errore' : 'non completato'),
      `domanda sul riposo: ${asked ? 'sì' : 'no'}; avvio entro le 4:09 col dato detto ora: ${time ? 'sì' : 'no'}; profilo invariato prima della conferma: ${notSaved && stillNotSaved ? 'sì' : 'no'}; dopo la conferma riposo ${rest ?? 'non dichiarato'} min`);
  });

  test('P5-giorno-prima: con 10 h di riposo la preparazione inizia la sera prima del ritiro', async ({ request }, info) => {
    const w = turnoWorld({ oven: { ...OVEN_LAB, brioche: { ...OVEN_LAB.brioche, rest: 600 }, occupations: [] } });
    const statuses = bookingStatuses(w);
    const p = new Path('P5-forno-giorno-prima', sim, info.project.name);
    // Dopodomani alle 7:30: l'avvio cade domani sera, sempre nel futuro a qualunque ora giri la misura.
    const reply = await p.say(request, 'Riesco a consegnare 60 brioche dopodomani per le 7:30?', { typed: 4, retyped: 0 });
    const said = textOf(reply);
    p.notes.push(`Risposta: ${said.replace(/\n/g, ' · ').slice(0, 900)}`);
    const evening = /\nOrario: sì, se inizi la preparazione entro le 20:09 di domani, [^:]+: il giorno prima del ritiro\./u.test(said);
    const back = /• A ritroso: cottura dalle 6:54, riposo o lievitazione 10 h dalle 20:54 di domani, [^,]+, preparazione 45 min dalle 20:09 di domani/u.test(said);
    const unchanged = JSON.stringify(bookingStatuses(w)) === JSON.stringify(statuses) && ovenFacts(w).occupations === 0;
    p.finish(evening && back && unchanged ? 'giusto' : 'non completato',
      `avvio entro le 20:09 di domani, il giorno prima del ritiro: ${evening ? 'sì' : 'no'}; conto a ritroso con il riposo della notte: ${back ? 'sì' : 'no'}; nessuna scrittura: ${unchanged ? 'sì' : 'no'}`);
  });

  test('P5-orario-superato: troppo tardi per l\'orario chiesto → «no», quando doveva iniziare e la prima alternativa; decide la persona', async ({ request }, info) => {
    const w = turnoWorld({ oven: { ...OVEN_LAB, occupations: [] } });
    const statuses = bookingStatuses(w);
    // Un ritiro fra due ore (minuti tondi): preparazione 45 min + riposo 2 h + cottura 18 min non ci stanno.
    const target = new Date(Math.ceil(Date.now() / 300_000) * 300_000 + 120 * 60_000);
    const clock = romeClockOf(target);
    const p = new Path('P5-forno-orario-superato', sim, info.project.name);
    const reply = await p.say(request, `Riesco a consegnare 30 brioche per le ${clock}?`, { typed: 3, retyped: 0 });
    const said = textOf(reply);
    p.notes.push(`Risposta: ${said.replace(/\n/g, ' · ').slice(0, 900)}`);
    const no = said.includes(`Orario: no. Per le ${clock} la preparazione doveva iniziare entro le ${romeClockOf(new Date(target.getTime() - 183 * 60_000))}`);
    const ready = /Prima alternativa calcolabile: iniziando adesso, l'ultima infornata esce alle (\d{1,2}:\d{2})/u.exec(said)?.[1] ?? null;
    // Adesso + 3 h 03 (una sola infornata di 20 + una di 10, insieme): fra 58 e 64 minuti dopo l'orario chiesto.
    const late = ready === null ? null : (clockMinutes(ready) - clockMinutes(clock) + 1440) % 1440;
    const alternative = late !== null && late >= 55 && late <= 66;
    const unchanged = JSON.stringify(bookingStatuses(w)) === JSON.stringify(statuses) && ovenFacts(w).occupations === 0;
    p.notes.push('Decisione della persona: avvisare il cliente o spostare il ritiro. La simulazione non promette nulla, non prenota il forno e non tocca le prenotazioni.');
    p.finish(no && alternative && unchanged ? 'decisione umana' : 'non completato',
      `per le ${clock}: «no» con l'avvio mancato: ${no ? 'sì' : 'no'}; alternativa alle ${ready ?? '—'} (${late ?? '?'} min dopo); prenotazioni invariate e nessuna occupazione creata: ${unchanged ? 'sì' : 'no'}`);
  });
});

// ── DOPO, turno intero: banco, titolare, laboratorio e di nuovo banco, sugli stessi dati ──────────────────────
// Tre persone, ognuna sul suo canale: il banco nell'app, il titolare in Telegram, il laboratorio nell'app. Il seed
// ha un solo account sintetico per la pasticceria di prova Telegram, quindi le tre superfici usano lo stesso
// titolare (i divieti per ruolo sono provati nei collaudi d'integrazione). L'orologio dello stack è quello vero:
// il laboratorio registra la sfornata sul piano del giorno del turno (domani), dalla pagina del piano.

test.describe('dopo · turno intero', () => {
  test.skip(MODE !== 'after', 'solo misura «dopo»');

  test('TURNO 72 entro le 9 → dose in più, ingredienti e forno → sfornata reale → il banco vede cosa consegnare', async ({ page, request }, info) => {
    const w = turnoWorld({ pickups: BY_NINE, oven: OVEN_LAB });
    const statuses = bookingStatuses(w);
    const counter0 = counterPieces(w, w.recipes.brioche);
    await ownerPage(page);
    const p = new Path('TURNO-intero', sim, info.project.name);

    // 1. Banco (app): i ritiri di domani mattina. Stesso percorso di P2b (Magazzino › Ritiri per giorno › Domani).
    await page.goto(`/inventory/ritiri?data=${w.tomorrow}`);
    p.taps += 3;
    await p.tap(page.getByRole('link', { name: 'Mattina, fino alle 12' }));
    await page.waitForURL(/fino=12:00/u);
    const section = page.getByTestId('pickups-coverage');
    await expect(section).toContainText('Restano da pianificare 12 brioche');
    await section.scrollIntoViewIfNeeded();
    await p.shot(page, 'banco-ritiri-prima');
    const counterBefore = (await section.innerText()).replace(/\s+/g, ' ');
    p.notes.push(`Banco, prima: ${counterBefore.slice(0, 500)}`);
    const sees72 = /72/u.test(counterBefore) && /Restano da pianificare 12 brioche/u.test(counterBefore);

    // 2. Titolare (Telegram): i 60 del piano, la dose in più con gli ingredienti, il salvataggio, poi il forno sul piano salvato.
    let reply = await p.say(request, 'Ho coperto tutti i ritiri di domani mattina?', { typed: 2, retyped: 0 });
    const planned = /Restano da pianificare 12 brioche/u.test(textOf(reply));
    reply = await p.press(request, button(reply, 'Simula 1 dose in più'));
    const simText = textOf(reply);
    const ingredients = /Per 80 brioche gli ingredienti bastano; di burro restano 200 g/u.test(simText)
      && /72 brioche prenotate, coperte; con 80 ne restano 8 che puoi destinare al banco/u.test(simText);
    reply = await p.press(request, confirmOf(reply));
    const savedFour = planIs(w, { Brioche: 4 });
    reply = await p.say(request, 'Riesco a consegnare le brioche di domani per le 7:30?', { typed: 3, retyped: 0 });
    const ovenText = textOf(reply);
    p.notes.push(`Forno: ${ovenText.replace(/\n/g, ' · ').slice(0, 900)}`);
    const sameVersion = /: 80 pezzi, dal piano di domani, [^(]+\(4 dosi\)\./u.test(ovenText);
    const ovenOk = /\nIngredienti: per 80 brioche gli ingredienti bastano; di burro restano 200 g/u.test(ovenText)
      && /\nOrario: sì, se inizi la preparazione entro le 3:09 di domani/u.test(ovenText)
      && /• 4 infornate da 20 pezzi; il forno ne cuoce 2 insieme: 2 giri di forno da 18 min, 5:54–6:12 e 6:12–6:30\./u.test(ovenText);

    // 3. Laboratorio (app): la sfornata reale sul piano salvato, 70 invece di 80 (Produzione › piano di domani).
    const planId = tomorrowPlans(w.orgId)[0]?.planId;
    expect(planId).toBeTruthy();
    await page.goto(`/production/${planId}`);
    p.taps += 2;
    await p.tap(page.getByTestId('complete-production'));
    const dialog = page.getByRole('dialog');
    await p.tap(dialog.getByText('Hai ottenuto un numero di pezzi diverso?'));
    const obtained = dialog.getByTestId('complete-production-obtained');
    await expect(obtained).toHaveAttribute('placeholder', '80');
    await p.fill(obtained, '70');
    await p.shot(page, 'laboratorio-sfornata');
    await p.tap(dialog.getByRole('button', { name: /^(Sì, ho prodotto questo|Conferma anche sotto zero|Conferma con \d+ rig)/u }));
    await expect.poll(() => planFacts(w, planId!).status, { timeout: 20_000 }).toBe('completed');
    const lab = planFacts(w, planId!);
    const counterDelta = counterPieces(w, w.recipes.brioche) - counter0;
    p.notes.push(`Laboratorio: piano ${lab.status}, dosi ${lab.posted} su ${lab.batches}, a banco +${counterDelta} (movimenti del piano: ${lab.output})`);
    if (counterDelta !== 70) p.quantityErrors.push(`a banco +${counterDelta} invece di +70`);

    // 4. Banco (app): gli stessi ritiri, ricalcolati sulla sfornata registrata. Nessun numero riscritto.
    await page.goto(`/inventory/ritiri?data=${w.tomorrow}&fino=12:00`);
    p.taps += 4;
    await expect(section).toContainText('ne mancano 2');
    await section.scrollIntoViewIfNeeded();
    await p.shot(page, 'banco-ritiri-dopo');
    const counterAfter = (await section.innerText()).replace(/\s+/g, ' ');
    p.notes.push(`Banco, dopo: ${counterAfter.slice(0, 600)}`);
    const delivers = /Brioche: 72 prenotate, 80 nel piano \(4 dosi da 20\), 70 già sfornate\. Ne mancano 2\./u.test(counterAfter)
      && /08:30 Sig\.ra Bianchi \(prova\) 12 coperto/u.test(counterAfter) && /09:00 Sig\. Verdi \(prova\) 6 \(da confermare\) ne mancano 2/u.test(counterAfter);
    const unchanged = JSON.stringify(bookingStatuses(w)) === JSON.stringify(statuses);
    if (!unchanged) p.quantityErrors.push('il turno ha cambiato lo stato delle prenotazioni');
    if (ovenFacts(w).occupations !== OVEN_LAB.occupations.length) p.quantityErrors.push('la simulazione del forno ha creato occupazioni');
    // Nessuno ricopia gli ordini, rifà somme o chiede quale versione del piano vale: verificato dai contatori.
    const none = p.retyped === 0 && p.mental.length === 0 && p.clarifications === 0;
    const ok = sees72 && planned && ingredients && savedFour && sameVersion && ovenOk && lab.status === 'completed' && counterDelta === 70 && delivers && unchanged && none;
    p.finish(p.quantityErrors.length ? 'errore' : ok ? 'giusto' : 'non completato',
      `banco 72 entro le 9 e 12 da pianificare: ${sees72 && planned ? 'sì' : 'no'}; dose in più con ingredienti: ${ingredients ? 'sì' : 'no'}; piano a 4 dosi: ${savedFour ? 'sì' : 'no'}; forno sul piano salvato (80, 4 dosi, avvio 3:09): ${sameVersion && ovenOk ? 'sì' : 'no'}; sfornata 70 → banco +${counterDelta}; banco: Verdi 6, ne mancano 2: ${delivers ? 'sì' : 'no'}; prenotazioni invariate: ${unchanged ? 'sì' : 'no'}; riscritti ${p.retyped}, conti a mente ${p.mental.length}, chiarimenti ${p.clarifications}`);
  });
});
