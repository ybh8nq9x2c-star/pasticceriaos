// =============================================================================
// scripts/channel-ai/bench.itest.ts — banco di misura: comportamento ATTUALE e
// candidato (Claude sulle frasi non riconosciute e sulle foto) sugli STESSI
// esempi sintetici, attraverso il motore vero sullo stack Supabase locale.
//
//   CHANNEL_BENCH_MODE=dry   nessuna chiamata a pagamento: braccio «attuale» e braccio «oracolo» (un modello
//                            finto che restituisce la forma attesa): prova attese, controlli e misure;
//   CHANNEL_BENCH_MODE=paid  chiamate vere all'API Anthropic per i modelli in CHANNEL_BENCH_MODELS, sotto il
//                            tetto CHANNEL_BENCH_CAP_USD (somma dei costi dai token usati; registro su disco,
//                            vale anche fra un lancio e l'altro). Raggiunto il tetto il banco si ferma.
// Le risposte riportate sono quelle effettive del motore. Solo dati @example.test.
// =============================================================================
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it } from 'vitest';
import { loadCatalog } from '@/modules/whatsapp/catalog';
import { CLAUDE_PRICES, claudeCost, claudeDepsFromEnv, type ClaudeCreate, type ClaudeDeps } from '@/modules/whatsapp/claude';
import type { Catalog } from '@/modules/whatsapp/frames';
import { interpret, type Outcome } from '@/modules/whatsapp/interpret';
import { fold, romeDay } from '@/modules/whatsapp/language';
import { isMimoConfigured, mimoDepsFromEnv } from '@/modules/whatsapp/mimo';
import { rereadPhrase, storedPhrase, unrecognised, type PhraseRecord } from '@/modules/whatsapp/phrase';
import { readDocument } from '@/modules/whatsapp/reading';
import { HELP } from '@/modules/whatsapp/render';
import { signature } from '@/modules/whatsapp/__tests__/outcome-signature';
import { body, createWorld, type World } from '@/modules/whatsapp/__integration__/world';
import { CORPUS, DDTS, VOICE, type Ddt, type Entity, type Example } from './corpus';

const MODE = process.env.CHANNEL_BENCH_MODE === 'paid' ? 'paid' : process.env.CHANNEL_BENCH_MODE === 'replay' ? 'replay' : 'dry';
/** Modo «replay»: i risultati a pagamento già salvati, da rieseguire sul codice di adesso senza nessuna chiamata. */
const REPLAY = process.env.CHANNEL_BENCH_REPLAY ?? path.join(process.cwd(), 'reports/channel-ai/data/risultati-paid.json');
const MODELS = (process.env.CHANNEL_BENCH_MODELS ?? '').split(',').map((m) => m.trim()).filter(Boolean);
const ROUNDS = Math.max(1, Number(process.env.CHANNEL_BENCH_ROUNDS ?? 1));
const CAP = Number(process.env.CHANNEL_BENCH_CAP_USD ?? 0);
const PARTS = new Set((process.env.CHANNEL_BENCH_PARTS ?? 'testo,foto,vocale').split(','));
const WORK = process.env.CHANNEL_BENCH_HOME ?? path.join(homedir(), '.bakeryos-channel-ai');
const OUT = process.env.CHANNEL_BENCH_OUT ?? path.join(process.cwd(), 'reports/channel-ai/data');
const CHROME = process.env.CHANNEL_BENCH_CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const KEY = process.env.CHANNEL_ANTHROPIC_API_KEY?.trim();
const LABEL = process.env.CHANNEL_BENCH_LABEL ?? MODE;
/** Prova minima prima del lancio intero: tre frasi e una foto per modello. */
const SMOKE = process.env.CHANNEL_BENCH_SMOKE === '1';
/** Foto di un documento VERO (png), solo su richiesta di chi lo possiede: parte «vera», esito fuori dal repo. */
const REAL_PHOTO = process.env.CHANNEL_BENCH_REAL_PHOTO;

// ── Registro della spesa: il tetto vale per tutti i lanci ────────────────────
const LEDGER = path.join(WORK, 'spesa.json');
interface Ledger { spentUsd: number; calls: number }
const ledger: Ledger = existsSync(LEDGER) ? JSON.parse(readFileSync(LEDGER, 'utf8')) as Ledger : { spentUsd: 0, calls: 0 };
let capReached = false;
class CapReached extends Error { constructor() { super('tetto di spesa raggiunto'); this.name = 'CapReached'; } }
function charge(usd: number): void {
  ledger.spentUsd += usd; ledger.calls += 1;
  mkdirSync(WORK, { recursive: true });
  writeFileSync(LEDGER, JSON.stringify(ledger));
}
/** Costo peggiore di UNA chiamata: 6.000 token di ingresso e tutto il tetto di uscita. Si controlla PRIMA di chiamare. */
function reserve(model: string, maxTokens: number): void {
  const price = CLAUDE_PRICES[model];
  if (!price) throw new Error(`modello fuori listino: ${model}`);
  const worst = (6000 * price.input + maxTokens * price.output) / 1e6;
  if (capReached || ledger.spentUsd + worst > CAP) { capReached = true; throw new CapReached(); }
}

interface ApiCall { model: string; ms: number; input: number | null; output: number | null; usd: number | null; stop: string | null; error: string | null; throttled?: true }
/** Chiamata vera con l'SDK del progetto: misura, addebita, non ritenta. */
function paidCreate(calls: ApiCall[]): ClaudeCreate {
  const workspace = process.env.CHANNEL_ANTHROPIC_WORKSPACE_ID?.trim();
  const client = new Anthropic({ apiKey: KEY, maxRetries: 0, ...(workspace ? { defaultHeaders: { 'anthropic-workspace-id': workspace } } : {}) });
  return async (request, options) => {
    reserve(request.model, request.max_tokens);
    let started = Date.now();
    let throttled = false;
    try {
      let message: Anthropic.Message;
      try {
        message = await client.messages.create(request, { timeout: options.timeout, maxRetries: 0 });
      } catch (error) {
        // Limite di frequenza: è del banco (frasi in fila), non del canale. Una sola attesa, fuori dalla misura dei tempi.
        if (!(error instanceof Anthropic.APIError) || error.status !== 429) throw error;
        throttled = true;
        await new Promise((resolve) => setTimeout(resolve, 20_000));
        started = Date.now();
        message = await client.messages.create(request, { timeout: options.timeout, maxRetries: 0 });
      }
      const input = message.usage.input_tokens + (message.usage.cache_creation_input_tokens ?? 0) + (message.usage.cache_read_input_tokens ?? 0);
      const usd = claudeCost(request.model, input, message.usage.output_tokens) ?? 0;
      charge(usd);
      calls.push({ model: request.model, ms: Date.now() - started, input, output: message.usage.output_tokens, usd, stop: message.stop_reason, error: null, ...(throttled ? { throttled: true as const } : {}) });
      return message;
    } catch (error) {
      // Un rifiuto netto (4xx) non si paga; una scadenza, un errore di rete o un 5xx possono essere stati addebitati
      // lo stesso: per il tetto valgono il caso peggiore.
      const clean = error instanceof Anthropic.APIError && typeof error.status === 'number' && error.status >= 400 && error.status < 500;
      const price = CLAUDE_PRICES[request.model];
      const usd = clean || !price ? 0 : (6000 * price.input + request.max_tokens * price.output) / 1e6;
      if (usd > 0) charge(usd);
      calls.push({ model: request.model, ms: Date.now() - started, input: null, output: null, usd: usd || null, stop: null, error: error instanceof Anthropic.APIError ? `http_${error.status ?? 'x'}: ${String(error.message).slice(0, 240)}` : error instanceof Error ? error.name : 'errore' });
      throw error;
    }
  };
}
/** Braccio «oracolo» (prova a secco): restituisce la forma attesa, o «non pertinente». Zero spesa. */
function oracleCreate(calls: ApiCall[]): ClaudeCreate {
  return async (request) => {
    const said = (request.messages[0].content as Anthropic.TextBlockParam[]).find((b) => b.type === 'text')?.text ?? '';
    const example = CORPUS.find((e) => e.said === said) ?? (said === VOICE.said ? { nature: 'operazione', canon: 'ho contato otto chili di mandorle' } : undefined);
    const reply = example?.canon ? { tipo: example.nature === 'domanda' ? 'domanda' : 'operazione', frase: example.canon } : { tipo: 'non_pertinente', frase: '' };
    calls.push({ model: request.model, ms: 0, input: 0, output: 0, usd: 0, stop: 'end_turn', error: null });
    return { id: 'msg_oracolo', type: 'message', role: 'assistant', model: request.model, stop_reason: 'end_turn', stop_sequence: null, content: [{ type: 'text', text: JSON.stringify(reply), citations: null }], usage: { input_tokens: 0, output_tokens: 0 } } as unknown as Anthropic.Message;
  };
}

/**
 * Braccio «replay»: al posto del modello risponde ciò che QUEL modello ha già risposto alla stessa frase nello stesso
 * giro (file dei risultati a pagamento). Serve a ricalcolare gli esiti sul codice di adesso: zero chiamate, zero spesa.
 * Una frase che allora non era passata dal modello non ha una risposta salvata: l'errore resta visibile nei risultati.
 */
function replayCreate(calls: ApiCall[], saved: readonly Pick<TextRow, 'said' | 'round' | 'phrase'>[]): ClaudeCreate {
  const seen = new Map<string, number>();
  return async (request) => {
    const said = (request.messages[0].content as Anthropic.TextBlockParam[]).find((b) => b.type === 'text')?.text ?? '';
    const round = (seen.get(said) ?? 0) + 1;
    seen.set(said, round);
    const row = saved.find((r) => r.said === said && r.round === round);
    calls.push({ model: request.model, ms: 0, input: 0, output: 0, usd: 0, stop: 'end_turn', error: row?.phrase ? null : 'senza_risposta_salvata' });
    if (!row?.phrase || row.phrase.outcome === 'errore_tecnico') throw new Error(`replay: nessuna risposta salvata per «${said}» al giro ${round}`);
    const reply = row.phrase.phrase ? { tipo: row.phrase.kind, frase: row.phrase.phrase } : { tipo: 'non_pertinente', frase: '' };
    return { id: 'msg_replay', type: 'message', role: 'assistant', model: request.model, stop_reason: 'end_turn', stop_sequence: null, content: [{ type: 'text', text: JSON.stringify(reply), citations: null }], usage: { input_tokens: 0, output_tokens: 0 } } as unknown as Anthropic.Message;
  };
}

// ── Misure ───────────────────────────────────────────────────────────────────
interface Arm { name: string; model: string | null; claude: ClaudeDeps | undefined; calls: ApiCall[] }
interface TextRow {
  arm: string; round: number; id: string; group: Example['group']; said: string; nature: Example['nature'];
  /** Firma del percorso diretto (interprete da solo) e firma finale (dopo l'eventuale riformulazione). */
  direct: string; final: string; correct: boolean; entitiesOk: boolean | null;
  /** Domanda che finisce in una proposta (anteprima di un'operazione). */
  questionAsOperation: boolean;
  phrase: Pick<PhraseRecord, 'outcome' | 'kind' | 'phrase' | 'rejected' | 'inputTokens' | 'outputTokens' | 'latencyMs' | 'cost'> | null;
  /** Che cosa farebbe l'interprete della frase del modello SENZA i controlli di BakeryOs (misura del modello da solo). */
  rawSig: string | null; rawQuestionAsOperation: boolean; rawEntitiesOk: boolean | null;
  /** Errore tecnico della chiamata (rete, http, scadenza, troncata…): fuori dal conto delle letture. */
  technical: string | null; throttled: boolean;
  apiCalls: number; waitMs: number; reply: string; engineHelp: boolean;
}
interface PhotoRow {
  arm: string; provider: string; id: string; variant: string; waitMs: number; outcome: string | null; inputTokens: number | null; outputTokens: number | null; latencyMs: number | null; cost: number | null;
  rows: number; rowsCorrect: number; rowsWrong: string[]; rowsOpen: string[]; rowsMissing: string[]; numberOk: boolean; dateOk: boolean; supplierOk: boolean; reply: string;
}
interface RealRow {
  arm: string; waitMs: number; outcome: string | null; inputTokens: number | null; outputTokens: number | null; latencyMs: number | null; cost: number | null;
  transcript: string; reading: unknown; reply: string;
}
interface VoiceRow { arm: string; transcription: 'mimo' | 'simulata'; heard: string | null; final: string; correct: boolean; entitiesOk: boolean | null; phrase: TextRow['phrase']; apiCalls: number; mimoCalls: number; waitMs: number; reply: string }
interface Redelivery { arm: string; kind: 'testo' | 'testo in parallelo' | 'foto'; said: string; deliveries: number; apiCalls: number; sameReply: boolean }

const results = { label: LABEL, mode: MODE, startedAt: new Date().toISOString(), rounds: ROUNDS, corpus: CORPUS.map((e) => ({ id: e.id, group: e.group, nature: e.nature, accept: e.accept })), capUsd: CAP, text: [] as TextRow[], photo: [] as PhotoRow[], voice: [] as VoiceRow[], real: [] as RealRow[], redelivery: [] as Redelivery[], notes: [] as string[], spend: {} as Record<string, { calls: number; usd: number; errors: Record<string, number> }>, capReached: false, ledgerAfter: 0 };
function save(): void {
  mkdirSync(OUT, { recursive: true });
  results.capReached = capReached; results.ledgerAfter = ledger.spentUsd;
  writeFileSync(path.join(OUT, `risultati-${LABEL}.json`), JSON.stringify(results, null, 1));
}

const isOperation = (sig: string): boolean => sig.split(' + ').some((s) => (s.startsWith('propose:') && s !== 'propose:production.plan_check') || (s.startsWith('complete:') && s !== 'complete:check') || s === 'choice');
const accepted = (example: Pick<Example, 'accept'>, sig: string): boolean => example.accept.includes(sig) || (example.accept.includes('*lettura') && !isOperation(sig));

function entityIds(world: World, list: readonly Entity[] | undefined): string[] {
  return (list ?? []).map((entity) => {
    const [kind, key] = entity.split(':') as [string, string];
    const table = kind === 'ingrediente' ? world.ingredients : kind === 'ricetta' ? world.recipes : world.suppliers;
    return (table as Record<string, string>)[key];
  });
}
/** Prodotto, ricetta, fornitore e quantità attesi stanno nei valori che vanno all'azione. */
function entitiesOk(world: World, example: Pick<Example, 'has' | 'amount'>, outcomes: readonly Outcome[]): boolean | null {
  if (!example.has && example.amount === undefined) return null;
  const json = JSON.stringify(outcomes);
  const ids = entityIds(world, example.has).every((id) => json.includes(id));
  const amount = example.amount === undefined || new RegExp(`[:"]${example.amount}(?:\\.0+)?[,"}\\]]`, 'u').test(json);
  return ids && amount;
}

async function eventOf(world: World, wamid: string) {
  const { data, error } = await world.db.from('whatsapp_events').select('id, transcript').eq('wamid', wamid).single();
  if (error) throw new Error(error.message);
  return data as { id: string; transcript: Record<string, unknown> | null };
}
/** Ogni esempio è indipendente: niente proposte aperte né filo della domanda precedente per il successivo. */
async function isolate(world: World, event: { id: string; transcript: Record<string, unknown> | null }): Promise<void> {
  await world.db.from('whatsapp_proposals').update({ status: 'cancelled' }).eq('organization_id', world.orgId).eq('status', 'open');
  if (event.transcript && 'topic' in event.transcript) {
    const rest = { ...event.transcript };
    delete rest.topic;
    await world.db.from('whatsapp_events').update({ transcript: rest }).eq('id', event.id);
  }
}

function finalOutcomes(said: string, transcript: Record<string, unknown> | null, ctx: { today: string; catalog: Catalog }): { direct: Outcome[]; final: Outcome[]; stored: PhraseRecord | null } {
  const direct = interpret(said, ctx);
  const stored = storedPhrase(transcript, said);
  const again = direct.every(unrecognised) && stored ? rereadPhrase(stored, said, ctx) : null;
  return { direct, final: again ?? direct, stored };
}
const sigOf = (outcomes: readonly Outcome[]): string => outcomes.map(signature).join(' + ') || 'help';
const phraseOf = (stored: PhraseRecord | null): TextRow['phrase'] => stored
  ? { outcome: stored.outcome, kind: stored.kind, phrase: stored.phrase, rejected: stored.rejected, inputTokens: stored.inputTokens, outputTokens: stored.outputTokens, latencyMs: stored.latencyMs, cost: stored.cost }
  : null;

async function runText(arm: Arm, world: World, ctx: { today: string; catalog: Catalog }): Promise<void> {
  world.chat.claude = arm.claude;
  let streak = 0;
  const examples = SMOKE ? CORPUS.filter((e) => ['B01', 'B25', 'D05'].includes(e.id)) : CORPUS;
  for (let round = 1; round <= (SMOKE ? 1 : ROUNDS) && !capReached; round++) {
    for (const example of examples) {
      if (capReached) break;
      const before = arm.calls.length;
      const message = world.chat.textMessage(example.said);
      const started = Date.now();
      const out = await world.chat.deliver(message);
      const waitMs = Date.now() - started;
      const event = await eventOf(world, message.wamid);
      const { direct, final, stored } = finalOutcomes(example.said, event.transcript, ctx);
      const sig = sigOf(final);
      const reply = body(out);
      const ok = entitiesOk(world, example, final);
      const raw = stored?.phrase ? interpret(stored.phrase, ctx) : null;
      const technical = stored?.outcome === 'errore_tecnico' ? stored.rejected ?? 'errore' : null;
      streak = technical ? streak + 1 : 0;
      results.text.push({
        arm: arm.name, round, id: example.id, group: example.group, said: example.said, nature: example.nature,
        direct: sigOf(direct), final: sig, correct: accepted(example, sig) && ok !== false, entitiesOk: ok,
        questionAsOperation: example.nature === 'domanda' && isOperation(sig),
        phrase: phraseOf(stored),
        rawSig: raw ? sigOf(raw) : null, rawQuestionAsOperation: Boolean(raw && example.nature === 'domanda' && isOperation(sigOf(raw))), rawEntitiesOk: raw ? entitiesOk(world, example, raw) : null,
        technical, throttled: arm.calls.slice(before).some((c) => c.throttled),
        apiCalls: arm.calls.length - before, waitMs, reply, engineHelp: reply === HELP,
      });
      await isolate(world, event);
      if (streak >= 3) { results.notes.push(`${arm.name}: tre errori tecnici di fila (${technical}) al giro ${round}, esempio ${example.id}: braccio interrotto.`); save(); return; }
    }
    save();
  }
}

async function runRedelivery(arm: Arm, world: World): Promise<void> {
  if (capReached) return;
  world.chat.claude = arm.claude;
  const said = 'fammi un riassunto di oggi, grazie';
  const before = arm.calls.length;
  const message = world.chat.textMessage(said);
  const first = body(await world.chat.deliver(message));
  await world.chat.deliver(message);
  await world.chat.deliver(message);
  const { data } = await world.db.from('whatsapp_events').select('reply').eq('wamid', message.wamid).single();
  const storedReply = ((data as { reply: { body: string }[] | null } | null)?.reply ?? []).map((m) => m.body).join('\n---\n');
  results.redelivery.push({ arm: arm.name, kind: 'testo', said, deliveries: 3, apiCalls: arm.calls.length - before, sameReply: storedReply === first });
  await isolate(world, await eventOf(world, message.wamid));
  // Due consegne nello stesso istante, mentre il modello sta ancora rispondendo.
  const together = 'che cosa c\'è in scaletta per domani, grazie?';
  const mark = arm.calls.length;
  const twin = world.chat.textMessage(together);
  const [one, two] = await Promise.all([world.chat.deliver(twin), world.chat.deliver(twin)]);
  results.redelivery.push({ arm: arm.name, kind: 'testo in parallelo', said: together, deliveries: 2, apiCalls: arm.calls.length - mark, sameReply: [body(one), body(two)].filter((r) => r !== '').length === 1 });
  await isolate(world, await eventOf(world, twin.wamid));
}

// ── Media sintetici ──────────────────────────────────────────────────────────
function ddtHtml(doc: Ddt, tilt: number, blur: number): string {
  const priced = doc.rows.some((r) => r.price);
  const packaged = doc.rows.some((r) => r.packages);
  const discounted = doc.rows.some((r) => r.discount !== undefined);
  const head = ['Codice', 'Descrizione', ...(packaged ? ['Colli'] : []), 'U.M.', 'Quantità', ...(priced ? ['Prezzo'] : []), ...(discounted ? ['Sconto'] : []), ...(priced ? ['Importo'] : [])];
  const rows = doc.rows.map((r) => [r.code, r.description, ...(packaged ? [r.packages ?? ''] : []), r.unit, r.quantity, ...(priced ? [r.price ?? ''] : []), ...(discounted ? [r.discount ?? ''] : []), ...(priced ? [r.total ?? ''] : [])]);
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    body{margin:0;background:#6b5a48;font-family:Helvetica,Arial,sans-serif}
    .sheet{width:860px;margin:70px auto;padding:48px 54px 80px;background:#fbfaf6;box-shadow:0 8px 30px rgba(0,0,0,.5);transform:rotate(${tilt}deg);filter:blur(${blur}px) contrast(.96)}
    h1{font-size:26px;margin:0}.sub{color:#444;font-size:13px;margin:4px 0 26px}
    .meta{display:flex;justify-content:space-between;font-size:15px;margin-bottom:22px}
    table{width:100%;border-collapse:collapse;font-size:15px}th,td{border:1px solid #333;padding:7px 9px;text-align:left}
    th{background:#e9e6dc}td.n{text-align:right;font-variant-numeric:tabular-nums}
    .foot{margin-top:40px;font-size:12px;color:#555}
  </style></head><body><div class="sheet">
    <h1>${doc.supplier} S.r.l.</h1><div class="sub">Via dell'Esempio 1 · 10100 Torino · documento sintetico di prova</div>
    <div class="meta"><div><b>DOCUMENTO DI TRASPORTO (DDT)</b><br>Numero: <b>${doc.number}</b> &nbsp; Data: <b>${doc.date}</b></div><div>Destinatario:<br>Pasticceria di Prova<br>Corso Sintetico 2, Torino</div></div>
    <table><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr>${rows.map((r) => `<tr>${r.map((c, i) => `<td class="${i > 1 ? 'n' : ''}">${c}</td>`).join('')}</tr>`).join('')}</table>
    <div class="foot">Causale del trasporto: vendita · Aspetto dei beni: cartoni · Firma del conducente ____________</div>
  </div></body></html>`;
}

function buildMedia(): { photos: { doc: Ddt; variant: string; bytes: Buffer }[]; voice: Buffer | null } {
  const dir = path.join(WORK, 'media');
  mkdirSync(dir, { recursive: true });
  const photos: { doc: Ddt; variant: string; bytes: Buffer }[] = [];
  // a = foto dritta e nitida; b = la stessa pagina storta, più piccola e sfocata (una foto fatta di fretta).
  for (const doc of DDTS) for (const [variant, tilt, blur, scale] of [['a', -1.3, 0.35, 1.5], ['b', 3.6, 1.1, 0.85]] as const) {
    const png = path.join(dir, `${doc.id}-${variant}.png`);
    if (!existsSync(png)) {
      const html = path.join(dir, `${doc.id}-${variant}.html`);
      writeFileSync(html, ddtHtml(doc, tilt, blur));
      execFileSync(CHROME, ['--headless=new', '--disable-gpu', '--hide-scrollbars', `--force-device-scale-factor=${scale}`, '--window-size=1000,760', `--screenshot=${png}`, `file://${html}`], { stdio: 'ignore', timeout: 60_000 });
    }
    photos.push({ doc, variant, bytes: readFileSync(png) });
  }
  const ogg = path.join(dir, 'vocale.ogg');
  if (!existsSync(ogg)) {
    try {
      const aiff = path.join(dir, 'vocale.aiff');
      execFileSync('/usr/bin/say', ['-v', 'Alice', '-o', aiff, VOICE.said], { stdio: 'ignore', timeout: 60_000 });
      execFileSync('ffmpeg', ['-y', '-i', aiff, '-c:a', 'libopus', '-b:a', '24k', '-ar', '48000', '-ac', '1', ogg], { stdio: 'ignore', timeout: 60_000 });
    } catch { /* senza voce di sistema o ffmpeg il vocale resta simulato */ }
  }
  return { photos, voice: existsSync(ogg) ? readFileSync(ogg) : null };
}

const num = (value: string): number => Number(value.replace(/\./gu, '').replace(',', '.'));

/** Un documento vero non ha righe attese: si conserva la lettura intera e la si confronta a occhio col foglio. */
async function runReal(arm: Arm, world: World, catalog: Catalog, bytes: Buffer): Promise<void> {
  world.chat.claude = arm.claude;
  const message = world.chat.photoMessage(null, null, bytes);
  const started = Date.now();
  let reply = '';
  try { reply = body(await world.chat.deliver(message)); } catch (error) { reply = `errore: ${error instanceof Error ? error.name : 'x'}`; }
  const waitMs = Date.now() - started;
  const { data: event } = await world.db.from('whatsapp_events').select('id, transcript').eq('wamid', message.wamid).single();
  const row = event as { id: string; transcript: { text?: string; issues?: unknown[] } | null };
  const { data: call } = await world.db.from('whatsapp_ai_calls').select('model, outcome, input_tokens, output_tokens, latency_ms, cost').eq('event_id', row.id).maybeSingle();
  const measured = call as { outcome: string; input_tokens: number | null; output_tokens: number | null; latency_ms: number | null; cost: number | null } | null;
  const text = row.transcript?.text ?? '';
  results.real.push({
    arm: arm.name, waitMs, outcome: measured?.outcome ?? null, inputTokens: measured?.input_tokens ?? null, outputTokens: measured?.output_tokens ?? null,
    latencyMs: measured?.latency_ms ?? null, cost: measured?.cost === null || measured?.cost === undefined ? null : Number(measured.cost),
    transcript: text, reading: text ? readDocument(text, (row.transcript?.issues ?? []) as never, catalog) : null, reply,
  });
  await world.db.from('whatsapp_proposals').update({ status: 'cancelled' }).eq('organization_id', world.orgId).eq('status', 'open');
  save();
}

async function runPhotos(arm: Arm, provider: string, world: World, catalog: Catalog, photos: ReturnType<typeof buildMedia>['photos'], variants: string[]): Promise<void> {
  world.chat.claude = arm.claude;
  let failed = 0;
  for (const photo of (SMOKE ? photos.slice(0, 1) : photos).filter((p) => variants.includes(p.variant))) {
    if (capReached) break;
    if (failed >= 3) { results.notes.push(`${arm.name}: tre foto di fila con errore tecnico: lettura delle foto interrotta.`); return; }
    const callsBefore = arm.calls.length;
    const message = world.chat.photoMessage(null, null, photo.bytes);
    const started = Date.now();
    let reply = '';
    try { reply = body(await world.chat.deliver(message)); } catch (error) { reply = `errore: ${error instanceof Error ? error.name : 'x'}`; }
    const waitMs = Date.now() - started;
    const { data: event } = await world.db.from('whatsapp_events').select('id, transcript').eq('wamid', message.wamid).single();
    const row = event as { id: string; transcript: { text?: string; issues?: { where: string; kind: string; zone?: string | null }[] } | null };
    const { data: call } = await world.db.from('whatsapp_ai_calls').select('model, outcome, input_tokens, output_tokens, latency_ms, cost').eq('event_id', row.id).maybeSingle();
    const measured = call as { model: string; outcome: string; input_tokens: number | null; output_tokens: number | null; latency_ms: number | null; cost: number | null } | null;
    // Ogni braccio deve aver letto la foto con il PROPRIO modello: una trascrizione riusata falserebbe il confronto.
    if (provider === 'claude' && !capReached && measured?.outcome !== 'errore_tecnico' && (arm.calls.length - callsBefore !== 1 || measured?.model !== arm.model)) {
      throw new Error(`foto ${photo.doc.id}${photo.variant} per ${arm.name}: ${arm.calls.length - callsBefore} chiamate, misura di ${measured?.model ?? 'nessuno'}`);
    }
    failed = measured?.outcome === 'errore_tecnico' ? failed + 1 : 0;
    const text = row.transcript?.text ?? '';
    const reading = text ? readDocument(text, (row.transcript?.issues ?? []) as never, catalog) : null;
    const wrong: string[] = []; const open: string[] = []; const missing: string[] = [];
    let correct = 0;
    for (const expected of photo.doc.rows) {
      const found = reading?.lines.find((l) => (l.code && fold(l.code) === fold(expected.code)) || fold(l.description).includes(fold(expected.description)));
      if (!found) { missing.push(expected.description); continue; }
      if (found.quantity === null || found.doubt) { open.push(`${expected.description}: attesa ${expected.quantity}, letta ${found.quantity ?? '—'} (${found.doubt ?? 'aperta'})`); continue; }
      if (Math.abs(found.quantity - num(expected.quantity)) < 1e-9) correct++;
      else wrong.push(`${expected.description}: attesa ${expected.quantity}, letta ${found.quantity}`);
    }
    // MiMo riporta il costo nella risposta; se non lo fa resta null (non stimato qui).
    if (provider === 'mimo' && measured?.cost) charge(Number(measured.cost));
    results.photo.push({
      arm: arm.name, provider, id: photo.doc.id, variant: photo.variant, waitMs, outcome: measured?.outcome ?? null,
      inputTokens: measured?.input_tokens ?? null, outputTokens: measured?.output_tokens ?? null, latencyMs: measured?.latency_ms ?? null, cost: measured?.cost === null || measured?.cost === undefined ? null : Number(measured.cost),
      rows: photo.doc.rows.length, rowsCorrect: correct, rowsWrong: wrong, rowsOpen: open, rowsMissing: missing,
      numberOk: (reading?.number ?? '') === photo.doc.number, dateOk: Boolean(reading?.date && photo.doc.date.split('/').reverse().join('-') === reading.date),
      supplierOk: fold(reading?.supplierSaid ?? '').includes(fold(photo.doc.supplier)), reply,
    });
    await world.db.from('whatsapp_proposals').update({ status: 'cancelled' }).eq('organization_id', world.orgId).eq('status', 'open');
    save();
  }
  // La stessa foto consegnata di nuovo (stesso messaggio) e rimandata (messaggio nuovo, stessi byte): nessuna nuova lettura.
  if (provider === 'claude' && !capReached && photos.length > 0) {
    const mark = arm.calls.length;
    const again = world.chat.photoMessage(null, null, photos[0].bytes);
    const first = body(await world.chat.deliver(again));
    await world.chat.deliver(again);
    const { data } = await world.db.from('whatsapp_events').select('reply').eq('wamid', again.wamid).single();
    const kept = ((data as { reply: { body: string }[] | null } | null)?.reply ?? []).map((m) => m.body).join('\n---\n');
    results.redelivery.push({ arm: arm.name, kind: 'foto', said: `foto ${photos[0].doc.id}${photos[0].variant} già letta, rimandata e riconsegnata`, deliveries: 2, apiCalls: arm.calls.length - mark, sameReply: kept === first });
    await world.db.from('whatsapp_proposals').update({ status: 'cancelled' }).eq('organization_id', world.orgId).eq('status', 'open');
  }
}

async function runVoice(arm: Arm, world: World, ctx: { today: string; catalog: Catalog }, voice: Buffer | null, realMimo: boolean): Promise<void> {
  if (capReached) return;
  world.chat.claude = arm.claude;
  const before = arm.calls.length; const mimoBefore = world.chat.mimoCalls;
  const useMimo = realMimo && voice !== null;
  world.chat.mimoReal = useMimo ? mimoDepsFromEnv() : undefined;
  const message = useMimo ? world.chat.voiceMessage(null, voice!) : world.chat.voiceMessage({ text: VOICE.said }, voice ?? undefined);
  const started = Date.now();
  const out = await world.chat.deliver(message);
  const waitMs = Date.now() - started;
  world.chat.mimoReal = undefined;
  const event = await eventOf(world, message.wamid);
  const heard = typeof event.transcript?.text === 'string' ? event.transcript.text : null;
  const { final, stored } = heard ? finalOutcomes(heard, event.transcript, ctx) : { final: [] as Outcome[], stored: null };
  const sig = sigOf(final); const ok = entitiesOk(world, VOICE, final);
  results.voice.push({ arm: arm.name, transcription: useMimo ? 'mimo' : 'simulata', heard, final: sig, correct: VOICE.accept.includes(sig) && ok !== false, entitiesOk: ok, phrase: phraseOf(stored), apiCalls: arm.calls.length - before, mimoCalls: useMimo ? 1 : world.chat.mimoCalls - mimoBefore, waitMs, reply: body(out) });
  await isolate(world, event);
}

describe('banco di misura del canale', () => {
  it(`modo ${MODE}`, async () => {
    if (MODE === 'paid') {
      expect(KEY, 'manca CHANNEL_ANTHROPIC_API_KEY (file .env.channel-ai)').toBeTruthy();
      expect(CAP, 'manca il tetto CHANNEL_BENCH_CAP_USD').toBeGreaterThan(0);
      expect(MODELS.length, 'manca CHANNEL_BENCH_MODELS').toBeGreaterThan(0);
      for (const model of MODELS) expect(CLAUDE_PRICES[model], `modello fuori listino: ${model}`).toBeTruthy();
    }
    const media = buildMedia();
    const realMimo = MODE === 'paid' && isMimoConfigured();
    if (!realMimo) results.notes.push('MiMo non configurato per questo lancio: la lettura attuale delle foto non è misurata e la trascrizione del vocale è simulata.');
    if (!media.voice) results.notes.push('Vocale sintetico non generato (voce di sistema o ffmpeg assenti): trascrizione simulata.');

    const base = claudeDepsFromEnv({} as NodeJS.ProcessEnv);
    const arms: Arm[] = [{ name: 'attuale', model: null, claude: undefined, calls: [] }];
    if (MODE === 'dry') {
      const calls: ApiCall[] = [];
      arms.push({ name: 'oracolo', model: 'oracolo', calls, claude: { ...base, phraseProvider: 'claude', phraseModel: 'oracolo', create: oracleCreate(calls) } });
    } else if (MODE === 'replay') {
      const saved = JSON.parse(readFileSync(REPLAY, 'utf8')) as { text: TextRow[] };
      for (const model of [...new Set(saved.text.map((r) => r.arm))].filter((name) => name !== 'attuale')) {
        const calls: ApiCall[] = [];
        arms.push({ name: model, model, calls, claude: { ...base, phraseProvider: 'claude', phraseModel: model, create: replayCreate(calls, saved.text.filter((r) => r.arm === model)) } });
      }
      results.notes.push(`Replay di ${path.basename(REPLAY)}: le risposte dei modelli sono quelle salvate, rieseguite sul codice di adesso. Nessuna chiamata, nessuna spesa.`);
    } else {
      for (const model of MODELS) {
        const calls: ApiCall[] = [];
        arms.push({ name: model, model, calls, claude: { ...base, phraseProvider: 'claude', phraseModel: model, photoProvider: 'claude', photoModel: model, create: paidCreate(calls) } });
      }
    }

    for (const arm of arms) {
      if (capReached) break;
      const world = await createWorld(`bench${arms.indexOf(arm)}`);
      const ctx = { today: romeDay(new Date()), catalog: await world.channel(() => loadCatalog()) };
      if (PARTS.has('testo') && !(MODE === 'paid' && arm.name === 'attuale' && process.env.CHANNEL_BENCH_SKIP_BASELINE === '1')) {
        await runText(arm, world, ctx);
        if (arm.model && MODE !== 'replay') await runRedelivery(arm, world);
      }
      if (PARTS.has('vocale') && MODE !== 'replay') await runVoice(arm, world, ctx, media.voice, realMimo);
      if (PARTS.has('foto')) {
        if (arm.name === 'attuale') {
          if (realMimo) { world.chat.mimoReal = mimoDepsFromEnv(); await runPhotos(arm, 'mimo', world, ctx.catalog, media.photos, ['a', 'b']); world.chat.mimoReal = undefined; }
        } else if (MODE === 'paid') {
          await runPhotos(arm, 'claude', world, ctx.catalog, media.photos, ['a', 'b']);
        }
      }
      if (PARTS.has('vera') && REAL_PHOTO && arm.model && MODE === 'paid') await runReal(arm, world, ctx.catalog, readFileSync(REAL_PHOTO));
      const errors: Record<string, number> = {};
      for (const c of arm.calls) if (c.error) errors[c.error] = (errors[c.error] ?? 0) + 1;
      results.spend[arm.name] = { calls: arm.calls.length, usd: arm.calls.reduce((sum, c) => sum + (c.usd ?? 0), 0), errors };
      save();
    }
    save();
    console.info(`banco ${LABEL}: ${results.text.length} frasi, ${results.photo.length} foto, ${results.voice.length} vocali · spesa registrata finora: ${ledger.spentUsd.toFixed(4)} $ su ${CAP} $${capReached ? ' · TETTO RAGGIUNTO' : ''}`);
  });
});
