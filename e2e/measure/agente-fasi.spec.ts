// =============================================================================
// e2e/measure/agente-fasi.spec.ts — P3c «l'agente nelle pagine» scomposto per fasi (non è la suite).
//
// Stessi dati e stessi gesti di P3c in turno-paths (telefono): Oggi › «Chiedi all'agente» › «Verifica i ritiri di
// domani», poi il piano di domani › «Chiedi all'agente» › «Verifica cosa manca». Per ogni giro si registrano gli
// istanti dei gesti e di ciò che compare, e ogni richiesta partita dopo il tocco (azioni del server e script), con
// inizio e fine: così si vede che cosa aspetta che cosa. Gira identico su un codice senza la conversazione nel
// pannello (la risposta di Oggi allora sta in `agent-answer`).
//   HOME_PATHS_OUT=<cartella> E2E_PW_CONFIG=./measure/playwright.config.ts \
//     bash scripts/e2e/local.sh test agente-fasi --project=telefono      (scrive <cartella>/agente-fasi.jsonl)
// Con E2E_TEST_BASE_URL=http://localhost:<porta> si misura un'altra build locale sullo stesso stack.
// Tempi del collaudo automatico in locale, non di persone.
// =============================================================================
import * as fs from 'node:fs';
import * as path from 'node:path';
import { expect, test, type Browser, type Page, type Request } from '@playwright/test';
import { TELEGRAM_OWNER } from '../helpers/accounts';
import { login } from '../helpers/flows';
import { domaniAvailable, tomorrowPlans } from '../helpers/domani-fixtures';
import { turnoWorld } from '../helpers/turno-fixtures';

test.use({ storageState: { cookies: [], origins: [] } });
test.skip(!domaniAvailable, 'misure solo sullo stack locale');

const OUT = process.env.HOME_PATHS_OUT ? path.join(process.env.HOME_PATHS_OUT, 'agente-fasi.jsonl') : null;
const RUNS = 8;

interface Net { kind: 'azione' | 'script'; what: string; start: number; end: number | null; server: number | null }

function watch(page: Page) {
  const net: Net[] = [];
  const open = new Map<Request, Net>();
  page.on('request', (r) => {
    const action = r.method() === 'POST' && Boolean(r.headers()['next-action']);
    const script = r.resourceType() === 'script';
    if (!action && !script) return;
    // Dell'azione si tiene solo la forma dell'argomento (dati sintetici): basta a dire quale azione è.
    const body = action ? (r.postData() ?? '').replace(/[0-9a-f]{8}-[0-9a-f-]{27}/gu, '<id>').slice(0, 70) : '';
    const entry: Net = { kind: action ? 'azione' : 'script', what: action ? body || '(senza argomenti)' : r.url().replace(/^.*\/_next\//u, ''), start: Date.now(), end: null, server: null };
    open.set(r, entry); net.push(entry);
  });
  page.on('requestfinished', (r) => {
    const entry = open.get(r);
    if (!entry) return;
    entry.end = Date.now();
    const t = r.timing();
    entry.server = t.responseStart >= 0 && t.requestStart >= 0 ? Math.round(t.responseStart - t.requestStart) : null;
  });
  return net;
}

test('P3c per fasi: Oggi e piano di domani, telefono', async ({ page }, info) => {
  test.setTimeout(600_000);
  const w = turnoWorld();
  await login(page, TELEGRAM_OWNER!.email, TELEGRAM_OWNER!.password);
  const planId = tomorrowPlans(w.orgId)[0]?.planId;
  expect(planId).toBeTruthy();
  const net = watch(page);
  const rows: unknown[] = [];
  for (let run = 0; run < RUNS; run++) {
    // ── Oggi ──
    await page.goto('/dashboard');
    const card = page.getByTestId('home-tomorrow');
    await card.scrollIntoViewIfNeeded();
    await page.waitForLoadState('networkidle');
    const panel = page.getByTestId('agent-panel');
    net.length = 0;
    const t0 = Date.now();
    await card.getByTestId('agent-entry').click();
    await expect(panel.getByTestId('agent-subject')).toBeVisible();
    const tPanel = Date.now();
    const question = panel.getByRole('button', { name: 'Verifica i ritiri di domani' });
    await expect(question).toBeVisible();
    const tQuestion = Date.now();
    // Con la conversazione nel pannello la risposta è un messaggio NUOVO (quelli dei giri prima restano in vista):
    // si aspetta la risposta dell'azione che porta la frase, poi il testo nell'ultimo messaggio.
    const chat = await panel.getByTestId('agent-chat').count() > 0;
    const sent = chat ? page.waitForResponse((r) => r.request().method() === 'POST' && (r.request().postData() ?? '').includes('"kind":"text"'), { timeout: 45_000 }) : null;
    await question.click();
    const tTap = Date.now();
    if (sent) { await sent; await expect(panel.getByTestId('agent-msg-agent').last()).toContainText('Restano da pianificare', { timeout: 45_000 }); }
    else await expect(panel.getByText('Restano da pianificare').last()).toBeVisible({ timeout: 45_000 });
    const tAnswer = Date.now();
    await page.waitForTimeout(50); // le richieste appena finite entrano nel registro
    const oggi = { panel: tPanel - t0, question: tQuestion - t0, tap: tTap - t0, answer: tAnswer - t0, net: net.map((n) => ({ ...n, start: n.start - t0, end: n.end === null ? null : n.end - t0 })) };
    await page.keyboard.press('Escape');
    // ── Piano di domani ──
    await page.goto(`/production/${planId}`);
    await page.waitForLoadState('networkidle');
    net.length = 0;
    const p0 = Date.now();
    await page.getByTestId('agent-entry').click();
    await expect(panel.getByTestId('agent-subject')).toContainText('Piano di produzione');
    const pPanel = Date.now();
    await panel.getByRole('button', { name: 'Verifica cosa manca' }).click();
    const pTap = Date.now();
    await expect(panel.getByTestId('agent-answer')).toContainText(/brioche/iu);
    const pAnswer = Date.now();
    await page.waitForTimeout(50);
    const piano = { panel: pPanel - p0, tap: pTap - p0, answer: pAnswer - p0, net: net.map((n) => ({ ...n, start: n.start - p0, end: n.end === null ? null : n.end - p0 })) };
    await page.keyboard.press('Escape');
    await expect(panel).toBeHidden();
    rows.push({ run, project: info.project.name, oggi, piano });
  }
  if (OUT) fs.mkdirSync(path.dirname(OUT), { recursive: true });
  if (OUT) fs.writeFileSync(OUT, rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  else console.log(JSON.stringify(rows));
});

// Gli STESSI passi di P3c in turno-paths, uno per uno, con l'istante di fine di ciascuno: dice dove sta il tempo
// del percorso intero (pagine, schermate, accesso dal desktop), non solo domanda e risposta.
async function p3cSteps(page: Page, browser: Browser, shots: string): Promise<Record<string, number>> {
  const w = turnoWorld();
  await login(page, TELEGRAM_OWNER!.email, TELEGRAM_OWNER!.password);
  const steps: Record<string, number> = {};
  let last = Date.now();
  const mark = (name: string) => { const now = Date.now(); steps[name] = now - last; last = now; };
  await page.goto('/dashboard'); mark('01 apre Oggi');
  const card = page.getByTestId('home-tomorrow');
  await card.scrollIntoViewIfNeeded();
  await card.getByTestId('agent-entry').click(); mark('02 tocco «Chiedi all\'agente»');
  const panel = page.getByTestId('agent-panel');
  await expect(panel).toBeVisible();
  await expect(panel.getByTestId('agent-subject')).toContainText(/^Domani, .+ · Ritiri e piano di domani$/u); mark('03 pannello in vista');
  await panel.getByRole('button', { name: 'Verifica i ritiri di domani' }).click(); mark('04 tocco sulla domanda');
  const chat = await panel.getByTestId('agent-chat').count() > 0;
  if (chat) await expect(panel.getByTestId('agent-msg-agent').last()).toContainText('Restano da pianificare', { timeout: 45_000 });
  else await expect(panel.getByTestId('agent-answer')).toContainText('Restano da pianificare', { timeout: 45_000 });
  mark('05 risposta in vista');
  await page.screenshot({ path: path.join(shots, 'oggi.png') }); mark('06 schermata');
  await (chat ? panel.getByTestId('agent-msg-agent').last() : panel.getByTestId('agent-answer')).innerText(); mark('07 lettura del testo');
  await page.keyboard.press('Escape'); mark('08 chiude');
  const planId = tomorrowPlans(w.orgId)[0]?.planId;
  await page.goto(`/production/${planId}`); mark('09 apre il piano');
  await page.getByTestId('agent-entry').click(); mark('10 tocco «Chiedi all\'agente»');
  await expect(panel.getByTestId('agent-subject')).toContainText('Piano di produzione'); mark('11 pannello in vista');
  await panel.getByRole('button', { name: 'Verifica cosa manca' }).click(); mark('12 tocco sulla domanda');
  await expect(panel.getByTestId('agent-answer')).toContainText(/brioche/iu); mark('13 risposta in vista');
  await page.screenshot({ path: path.join(shots, 'piano.png') }); mark('14 schermata');
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden(); mark('15 chiude');
  const desk = await browser.newContext({ storageState: { cookies: [], origins: [] }, viewport: { width: 1280, height: 860 } });
  try {
    const d = await desk.newPage();
    await login(d, TELEGRAM_OWNER!.email, TELEGRAM_OWNER!.password); mark('16 desktop: accesso');
    await d.goto(`/production/${planId}`); mark('17 desktop: apre il piano');
    await d.getByTestId('agent-entry').click();
    const side = d.getByTestId('agent-panel');
    await expect(side).toBeVisible(); mark('18 desktop: pannello in vista');
    await d.getByRole('button', { name: 'Verifica cosa manca' }).click(); mark('19 desktop: tocco sulla domanda');
    await expect(side.getByTestId('agent-answer')).toContainText(/brioche/iu); mark('20 desktop: risposta in vista');
    await d.getByRole('heading', { level: 1 }).boundingBox();
    await side.boundingBox();
    await d.screenshot({ path: path.join(shots, 'desktop.png') }); mark('21 desktop: schermata');
  } finally {
    await desk.close();
  }
  return steps;
}

for (let run = 1; run <= 6; run++) {
  test(`P3c passo per passo · giro ${run}`, async ({ page, browser }, info) => {
    const steps = await p3cSteps(page, browser, info.outputDir);
    if (OUT) { fs.mkdirSync(path.dirname(OUT), { recursive: true }); fs.appendFileSync(OUT.replace(/\.jsonl$/u, '-passi.jsonl'), JSON.stringify(steps) + '\n'); }
    else console.log(JSON.stringify(steps));
  });
}
