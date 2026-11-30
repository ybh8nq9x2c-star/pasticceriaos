import Anthropic from '@anthropic-ai/sdk';
import { PROVIDER_EXTRACTION_SCHEMA } from './contract';

// Stesso confine gated e no-throw dell'import ricette. Nessun tool viene esposto.
async function gemini(system: string, parts: object[], structured: boolean): Promise<string | null> {
  const key = process.env.GEMINI_API_KEY?.trim();
  if (!key) return null;
  try {
    const base = process.env.GEMINI_BASE_URL ?? 'https://generativelanguage.googleapis.com/v1beta';
    const model = process.env.AGENT_CAPTURE_GEMINI_MODEL?.trim() || 'gemini-3.8-flash';
    const response = await fetch(base + '/models/' + encodeURIComponent(model) + ':generateContent', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(25_000),
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: 'user', parts }],
        generationConfig: {
          maxOutputTokens: 4096,
          ...(structured ? { responseMimeType: 'application/json', responseJsonSchema: PROVIDER_EXTRACTION_SCHEMA } : {}),
        },
      }),
    });
    if (!response.ok) return null;
    const candidate = (await response.json())?.candidates?.[0];
    if (candidate?.finishReason !== 'STOP' || !Array.isArray(candidate?.content?.parts)) return null;
    return candidate.content.parts
      .filter((part: { thought?: boolean; text?: string }) => part.thought !== true && typeof part.text === 'string')
      .map((part: { text: string }) => part.text)
      .join('') || null;
  } catch {
    return null;
  }
}

export function isTranscriptionConfigured() {
  return Boolean(process.env.GEMINI_API_KEY?.trim());
}

export function transcribeWithGemini(system: string, audio: Buffer) {
  return gemini(system, [
    { text: 'Trascrivi la nota vocale allegata.' },
    { inlineData: { mimeType: 'audio/ogg', data: audio.toString('base64') } },
  ], false);
}

export async function requestExtraction(system: string, input: string): Promise<unknown> {
  try {
    if (process.env.GEMINI_API_KEY?.trim()) {
      const result = await gemini(system, [{ text: input }], true);
      return result ? JSON.parse(result) : null;
    }
    const key = process.env.ANTHROPIC_API_KEY?.trim();
    if (!key) return null;
    const client = new Anthropic({ apiKey: key, timeout: 25_000, maxRetries: 0 });
    const result = await client.messages.create({
      model: process.env.AGENT_CAPTURE_ANTHROPIC_MODEL?.trim() || 'claude-sonnet-5-5',
      max_tokens: 1200,
      system,
      messages: [{ role: 'user', content: input }],
      output_config: { format: { type: 'json_schema', schema: PROVIDER_EXTRACTION_SCHEMA } },
    });
    if (result.stop_reason !== 'end_turn') return null;
    const text = result.content.find((block) => block.type === 'text')?.text;
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
}
