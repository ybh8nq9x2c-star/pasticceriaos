#!/usr/bin/env node
// =============================================================================
// scripts/whatsapp/mimo-probe.mjs — verifica MANUALE dell'endpoint OpenCode
// realmente configurato, prima di accendere vocali e foto (ADR 014).
//
// Risponde a due domande che i collaudi locali NON possono risolvere, perché
// lì OpenCode è simulato:
//   1. l'endpoint accetta un'immagine come `image_url` (data URI)?
//   2. con quale `format` accetta l'audio di WhatsApp (Ogg/Opus) in `input_audio`?
//
// Uso (file SINTETICI, mai un vocale o un documento reale):
//   OPENCODE_BASE_URL=… OPENCODE_API_KEY=… node scripts/whatsapp/mimo-probe.mjs \
//     --image prova.jpg --audio prova.ogg
//
// Stampa solo esito HTTP, forma della risposta, token e latenza: mai il
// contenuto trascritto, mai la chiave. Non scrive nulla da nessuna parte.
// Non è eseguito da nessun test né dalla build.
// =============================================================================
import { readFile } from 'node:fs/promises';

const args = process.argv.slice(2);
const flag = (name) => { const at = args.indexOf(`--${name}`); return at >= 0 ? args[at + 1] : null; };
const base = process.env.OPENCODE_BASE_URL?.replace(/\/+$/u, '');
const key = process.env.OPENCODE_API_KEY;
if (!base || !key) { console.error('OPENCODE_BASE_URL e OPENCODE_API_KEY sono obbligatorie (nessun endpoint predefinito).'); process.exit(2); }
if (!flag('image') && !flag('audio')) { console.error('Indica almeno --image <file> o --audio <file>.'); process.exit(2); }

const MODEL = 'mimo-v2.6-flash';
const PROMPT = 'Trascrivi fedelmente. Restituisci solo JSON {"text":string,"issues":[],"status":"leggibile"|"parziale"|"senza_contenuto_leggibile"}.';

async function attempt(label, part) {
  const started = Date.now();
  try {
    const response = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify({ model: MODEL, temperature: 0, max_tokens: 400, response_format: { type: 'json_object' }, messages: [{ role: 'system', content: PROMPT }, { role: 'user', content: [{ type: 'text', text: 'Modalità: prova' }, part] }] }),
      signal: AbortSignal.timeout(60_000),
    });
    const ms = Date.now() - started;
    if (!response.ok) { console.log(`${label}: HTTP ${response.status} in ${ms} ms — rifiutato`); await response.body?.cancel(); return false; }
    const body = await response.json();
    const choice = body.choices?.[0];
    let shape = 'contenuto non JSON';
    try { const parsed = JSON.parse(String(choice?.message?.content ?? '').replace(/^```(?:json)?\s*|\s*```$/gu, '')); shape = `JSON con chiavi [${Object.keys(parsed).join(', ')}], status=${parsed.status}, ${String(parsed.text ?? '').length} caratteri`; } catch { /* resta «non JSON» */ }
    console.log(`${label}: HTTP 200 in ${ms} ms · finish=${choice?.finish_reason} · ${shape} · token in/out ${body.usage?.prompt_tokens ?? '?'}/${body.usage?.completion_tokens ?? '?'}`);
    return true;
  } catch (error) {
    console.log(`${label}: ${error?.name === 'TimeoutError' ? 'timeout' : 'errore di rete'} dopo ${Date.now() - started} ms`);
    return false;
  }
}

if (flag('image')) {
  const bytes = await readFile(flag('image'));
  const mime = /\.png$/iu.test(flag('image')) ? 'image/png' : 'image/jpeg';
  await attempt('immagine image_url (data URI)', { type: 'image_url', image_url: { url: `data:${mime};base64,${bytes.toString('base64')}` } });
}
if (flag('audio')) {
  const data = (await readFile(flag('audio'))).toString('base64');
  const accepted = [];
  for (const format of ['ogg', 'opus', 'oga', 'mp3', 'wav']) {
    if (await attempt(`audio input_audio format=${format}`, { type: 'input_audio', input_audio: { data, format } })) accepted.push(format);
  }
  console.log(accepted.length > 0
    ? `→ imposta OPENCODE_AUDIO_FORMAT=${accepted[0]} (accettati: ${accepted.join(', ')}). I formati mp3/wav valgono solo se il file di prova era davvero in quel formato.`
    : '→ nessuna forma di input_audio accettata: i vocali richiedono una conversione o un altro endpoint. Il canale resta utilizzabile a testo e foto.');
}
