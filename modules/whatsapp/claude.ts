// =============================================================================
// modules/whatsapp/claude.ts — Claude (API diretta Anthropic) PER IL CANALE.
//
// Due usi, ciascuno acceso da una variabile sua e spento se manca:
//   • frasi libere che l'interprete non riconosce (`phrase.ts`): CHANNEL_PHRASE_PROVIDER=claude;
//   • foto dei documenti, in alternativa a MiMo: CHANNEL_PHOTO_PROVIDER=claude.
// I vocali restano a MiMo. Nessun ripiego silenzioso da un provider all'altro.
//
// PROVA (spenta per default): `CHANNEL_TEXT_AI` = sonnet | haiku_sonnet manda OGNI frase libera
// nuova di Telegram a un modello (`understand.ts`), con un contesto minimo scritto da BakeryOs
// (data, domanda aperta, ultime consultazioni con nomi del catalogo). È l'unica eccezione alla
// regola qui sotto, vale solo con la variabile accesa e non manda mai giacenze, prezzi,
// cronologia della chat o identità.
//
// La chiave è SOLO `CHANNEL_ANTHROPIC_API_KEY`: mai `ANTHROPIC_API_KEY`, che accende
// l'import ricette (modules/recipe-import/ai) e il pilota di acquisizione
// (modules/agent-capture). Così una scelta fatta per il canale non cambia quei moduli,
// e una chiave messa per quei moduli non accende il canale.
//
// Al modello va solo il contenuto della singola richiesta: il testo del messaggio
// (frasi) o la foto (documenti). Nessuno strumento, nessun catalogo, nessuna
// cronologia, nessun dato dell'organizzazione o della persona. La sua uscita è un
// JSON a schema chiuso che BakeryOs rilegge con le proprie regole.
// =============================================================================
import Anthropic from '@anthropic-ai/sdk';
import { MIMO_PROMPT, outputBudget, parseTranscript, type MimoMedia, type MimoResult, type MimoUsage } from './mimo';

export const DEFAULT_CHANNEL_MODEL = 'claude-sonnet-5-5';

/** Prezzi di listino dell'API Anthropic, in dollari per milione di token (ingresso, uscita). */
export const CLAUDE_PRICES: Record<string, { input: number; output: number }> = {
  'claude-haiku-5-5': { input: 0.1, output: 0.5 },
  'claude-sonnet-5-5': { input: 2, output: 10 },
  'claude-opus-5-5': { input: 4, output: 20 },
};

/** Costo di una chiamata dai token usati; null se il modello non è in listino (non si inventa un prezzo). */
export function claudeCost(model: string, inputTokens: number | null, outputTokens: number | null): number | null {
  const price = CLAUDE_PRICES[model];
  if (!price || inputTokens === null || outputTokens === null) return null;
  return (inputTokens * price.input + outputTokens * price.output) / 1_000_000;
}

export type ClaudeCreate = (
  body: Anthropic.MessageCreateParamsNonStreaming, options: { timeout: number },
) => Promise<Anthropic.Message>;

export interface ClaudeDeps {
  apiKey: string | undefined;
  /** Area di lavoro Anthropic: serve solo se la chiave non è già legata a un'area (intestazione anthropic-workspace-id). */
  workspaceId?: string;
  /** Frasi libere non riconosciute dall'interprete: spente se non è 'claude'. */
  phraseProvider: 'off' | 'claude';
  phraseModel: string;
  phraseTimeoutMs: number;
  /** Foto dei documenti: 'mimo' (predefinito) o 'claude'. */
  photoProvider: 'mimo' | 'claude';
  photoModel: string;
  photoTimeoutMs: number;
  /** Percorso del testo Telegram. 'off' ripristina la sola riformulazione delle frasi sconosciute. */
  textMode: 'off' | 'haiku' | 'hybrid' | 'sonnet' | 'haiku_sonnet';
  textFastModel: string;
  textDeepModel: string;
  /** Dopo la scadenza, vale il percorso diretto con i suoi controlli. */
  textTimeoutMs: number;
  /** Solo collaudi e banco di misura: sostituisce la chiamata all'API. */
  create?: ClaudeCreate;
}

const positive = (value: string | undefined, fallback: number): number => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

export function claudeDepsFromEnv(env: NodeJS.ProcessEnv = process.env): ClaudeDeps {
  const textMode = env.CHANNEL_TEXT_AI?.trim() || (env.CHANNEL_PHRASE_PROVIDER?.trim() === 'claude' ? 'haiku' : 'off');
  return {
    apiKey: env.CHANNEL_ANTHROPIC_API_KEY?.trim() || undefined,
    workspaceId: env.CHANNEL_ANTHROPIC_WORKSPACE_ID?.trim() || undefined,
    phraseProvider: env.CHANNEL_PHRASE_PROVIDER?.trim() === 'claude' ? 'claude' : 'off',
    phraseModel: env.CHANNEL_PHRASE_MODEL?.trim() || DEFAULT_CHANNEL_MODEL,
    phraseTimeoutMs: positive(env.CHANNEL_PHRASE_TIMEOUT_MS, 12_000),
    photoProvider: env.CHANNEL_PHOTO_PROVIDER?.trim() === 'claude' ? 'claude' : 'mimo',
    photoModel: env.CHANNEL_PHOTO_MODEL?.trim() || DEFAULT_CHANNEL_MODEL,
    photoTimeoutMs: positive(env.CHANNEL_PHOTO_TIMEOUT_MS, 60_000),
    textMode: textMode === 'haiku' || textMode === 'hybrid' || textMode === 'sonnet' || textMode === 'haiku_sonnet' ? textMode : 'off',
    textFastModel: env.CHANNEL_TEXT_FAST_MODEL?.trim() || 'claude-haiku-5-5',
    textDeepModel: env.CHANNEL_TEXT_DEEP_MODEL?.trim() || DEFAULT_CHANNEL_MODEL,
    textTimeoutMs: positive(env.CHANNEL_TEXT_TIMEOUT_MS, 6_000),
  };
}

const callable = (deps: ClaudeDeps): boolean => Boolean(deps.apiKey || deps.create);
export const isTextAiActive = (deps: ClaudeDeps | undefined): deps is ClaudeDeps & { textMode: Exclude<ClaudeDeps['textMode'], 'off'> } =>
  Boolean(deps && deps.textMode && deps.textMode !== 'off' && callable(deps));
export const isPhraseActive = (deps: ClaudeDeps | undefined): deps is ClaudeDeps => Boolean(deps && deps.phraseProvider === 'claude' && callable(deps));
/** La foto va a Claude quando è stato scelto, anche se la chiave manca: allora l'esito è «non configurato», non MiMo. */
export const photoGoesToClaude = (deps: ClaudeDeps | undefined): deps is ClaudeDeps => Boolean(deps && deps.photoProvider === 'claude');

export interface ClaudeUsage { inputTokens: number | null; outputTokens: number | null; latencyMs: number; cost: number | null }

export type ClaudeCall =
  | { ok: true; text: string; usage: ClaudeUsage }
  | { ok: false; reason: 'non_configurato' | 'timeout' | 'rete' | 'http' | 'rifiuto' | 'troncata' | 'risposta_non_valida'; usage: ClaudeUsage };

/**
 * Una sola chiamata, senza nuovi tentativi: il chiamante decide che cosa fare di un errore, e nessuna lettura
 * viene pagata due volte per un ritentativo automatico. Il JSON di uscita è vincolato dallo schema.
 */
export async function callClaude(
  deps: ClaudeDeps,
  request: { model: string; system: string; content: Anthropic.ContentBlockParam[]; schema: Record<string, unknown>; maxTokens: number; timeoutMs: number },
): Promise<ClaudeCall> {
  const started = Date.now();
  const usage = (message?: Anthropic.Message): ClaudeUsage => {
    const input = message ? message.usage.input_tokens + (message.usage.cache_creation_input_tokens ?? 0) + (message.usage.cache_read_input_tokens ?? 0) : null;
    const output = message ? message.usage.output_tokens : null;
    return { inputTokens: input, outputTokens: output, latencyMs: Date.now() - started, cost: claudeCost(request.model, input, output) };
  };
  if (!callable(deps)) return { ok: false, reason: 'non_configurato', usage: usage() };
  const create: ClaudeCreate = deps.create ?? ((body, options) =>
    new Anthropic({ apiKey: deps.apiKey, maxRetries: 0, ...(deps.workspaceId ? { defaultHeaders: { 'anthropic-workspace-id': deps.workspaceId } } : {}) }).messages.create(body, { timeout: options.timeout, maxRetries: 0 }));
  let message: Anthropic.Message;
  try {
    message = await create({
      model: request.model,
      max_tokens: request.maxTokens,
      system: request.system,
      messages: [{ role: 'user', content: request.content }],
      // Sforzo basso: è una riformulazione o una trascrizione, e chi scrive in chat aspetta.
      output_config: { effort: 'low', format: { type: 'json_schema', schema: request.schema } },
    }, { timeout: request.timeoutMs });
  } catch (error) {
    if (error instanceof Anthropic.APIConnectionTimeoutError) return { ok: false, reason: 'timeout', usage: usage() };
    if (error instanceof Anthropic.APIConnectionError) return { ok: false, reason: 'rete', usage: usage() };
    if (error instanceof Anthropic.APIError) return { ok: false, reason: 'http', usage: usage() };
    const timeout = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
    return { ok: false, reason: timeout ? 'timeout' : 'rete', usage: usage() };
  }
  if (message.stop_reason === 'refusal') return { ok: false, reason: 'rifiuto', usage: usage(message) };
  if (message.stop_reason === 'max_tokens') return { ok: false, reason: 'troncata', usage: usage(message) };
  const text = message.content.find((block): block is Anthropic.TextBlock => block.type === 'text')?.text;
  if (message.stop_reason !== 'end_turn' || !text) return { ok: false, reason: 'risposta_non_valida', usage: usage(message) };
  return { ok: true, text, usage: usage(message) };
}

// ── Foto dei documenti: stesso incarico e stessi esiti di MiMo ───────────────
const TRANSCRIPT_SCHEMA = {
  type: 'object', additionalProperties: false, required: ['text', 'issues', 'status'],
  properties: {
    text: { type: 'string' },
    issues: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false, required: ['where', 'kind', 'zone'],
        properties: {
          where: { type: 'string' },
          kind: { type: 'string', enum: ['inaudibile', 'illeggibile', 'associazione_incerta', 'fonte_tagliata'] },
          // «non_indicata» vale assente: lo schema di MiMo la legge come zona non dichiarata.
          zone: { type: 'string', enum: ['tabella', 'intestazione', 'piede', 'fuori_dal_documento', 'non_indicata'] },
        },
      },
    },
    status: { type: 'string', enum: ['leggibile', 'parziale', 'senza_contenuto_leggibile'] },
  },
} as const;

const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
type ImageType = (typeof IMAGE_TYPES)[number];

/** Legge una foto con Claude: prompt di MiMo alla lettera, stessa validazione, stessi cinque esiti. */
export async function transcribePhoto(media: MimoMedia, deps: ClaudeDeps): Promise<MimoResult> {
  const mime = (IMAGE_TYPES as readonly string[]).includes(media.mime) ? media.mime as ImageType : 'image/jpeg';
  const call = await callClaude(deps, {
    model: deps.photoModel, system: MIMO_PROMPT, schema: TRANSCRIPT_SCHEMA,
    // Solo modalità e foto: niente catalogo, cronologia o dati dell'organizzazione.
    content: [
      { type: 'image', source: { type: 'base64', media_type: mime, data: media.bytes.toString('base64') } },
      { type: 'text', text: 'Modalità: immagine' },
    ],
    // Il tetto di MiMo più lo spazio del ragionamento, che su questi modelli conta nei token di uscita.
    maxTokens: outputBudget(media) + 2000, timeoutMs: deps.photoTimeoutMs,
  });
  const usage: MimoUsage = call.usage;
  if (!call.ok) {
    if (call.reason === 'troncata') return { outcome: 'troncata', usage };
    return { outcome: 'errore_tecnico', reason: call.reason === 'rifiuto' ? 'risposta_non_valida' : call.reason, usage };
  }
  const transcript = parseTranscript(call.text);
  if (!transcript) return { outcome: 'errore_tecnico', reason: 'risposta_non_valida', usage };
  if (transcript.status === 'senza_contenuto_leggibile' || transcript.text.trim() === '') return { outcome: 'senza_contenuto_leggibile', usage };
  return { outcome: transcript.status === 'parziale' || transcript.issues.length > 0 ? 'parziale' : 'leggibile', transcript, usage };
}
