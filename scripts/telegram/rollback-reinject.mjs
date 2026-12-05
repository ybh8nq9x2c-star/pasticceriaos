#!/usr/bin/env node
// =============================================================================
// scripts/telegram/rollback-reinject.mjs — ripiego del RITORNO al codice di prima dell'acquisizione (ADR 017,
// runbook §34.6). Solo se lo svuotamento non è riuscito, cioè se il codice nuovo non ha potuto finire da sé.
//
// Il codice nuovo risponde 200 a Telegram appena un vocale, una foto o un documento è salvato
// (`transcript.acquired`) e lo legge dopo. Il codice di prima non ha il recupero e Telegram non riconsegna un
// aggiornamento a cui ha già avuto 200: dopo il ritorno quei media restano `received` per sempre. Questo script
// ricostruisce dal database l'aggiornamento di ciascuno, con lo STESSO `update_id` (quindi lo stesso evento), e lo
// manda al webhook del codice di prima, che lo rielabora: legge il media (o riusa la lettura già salvata),
// prepara la risposta e la proposta, risponde in chat.
//
// Prerequisiti (il runbook li fa verificare prima):
//   - il codice nuovo NON gira più da nessuna parte: il suo recupero riprenderebbe gli stessi eventi;
//   - il webhook punta al codice di prima.
//
// Uso (variabili dell'ambiente di produzione, mai stampate):
//   railway run node scripts/telegram/rollback-reinject.mjs                 # solo elenco, nessun invio
//   railway run node scripts/telegram/rollback-reinject.mjs --apply         # rielabora i media fermi
//   railway run node scripts/telegram/rollback-reinject.mjs --apply --resend   # anche le risposte non partite
//
// Regole:
//   - un invio alla volta, nessun nuovo tentativo automatico: il codice di prima non prende in carico l'evento e
//     legge prima di rispondere, quindi un secondo invio durante la lettura farebbe una seconda elaborazione.
//     Prima di ogni invio la riga si rilegge; a un errore o a una risposta diversa da 200 lo script si ferma;
//   - eventi con meno di 2 minuti: si salta (il codice di prima risponde «occupato»), si rilancia dopo;
//   - eventi che hanno già una proposta (`payload.origin_event_id`): si saltano. Il codice di prima ne creerebbe
//     una seconda; quella esistente si conferma o si annulla dal sito («Da confermare»);
//   - risposte salvate e non partite (`--resend`): solo se il nuovo invio automatico non è già stato usato
//     (`acquired.resends`); le altre si elencano e basta.
// Stampa solo l'inizio dell'id dell'evento, il tipo, l'età e gli stati: mai didascalie, letture, id di chat o
// di file, mai chiavi. Legge con la service role; le scritture le fa soltanto il codice di prima.
// =============================================================================

const args = process.argv.slice(2);
const has = (name) => args.includes(`--${name}`);
const flag = (name) => { const at = args.indexOf(`--${name}`); return at >= 0 ? args[at + 1] : null; };
const apply = has('apply');
const resend = has('resend');
const hours = Number(flag('hours') ?? 24);
const STALE_MS = 120_000; // il codice di prima rielabora un evento `received` solo dopo due minuti dall'arrivo
const POST_TIMEOUT_MS = 180_000; // oltre il timeout della lettura AI

const base = process.env.NEXT_PUBLIC_SUPABASE_URL?.replace(/\/+$/u, '');
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!base || !key) { console.error('NEXT_PUBLIC_SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY sono obbligatorie.'); process.exit(2); }
if (!Number.isFinite(hours) || hours <= 0 || hours > 72) { console.error('--hours fra 1 e 72.'); process.exit(2); }
const url = flag('url') ?? (process.env.NEXT_PUBLIC_APP_URL ? `${process.env.NEXT_PUBLIC_APP_URL.replace(/\/+$/u, '')}/api/webhooks/telegram` : null);
const secret = process.env.TELEGRAM_WEBHOOK_SECRET;
if (apply) {
  if (!url || !secret) { console.error('Per --apply servono TELEGRAM_WEBHOOK_SECRET e --url (o NEXT_PUBLIC_APP_URL).'); process.exit(2); }
  const target = new URL(url);
  const local = target.hostname === 'localhost' || target.hostname === '127.0.0.1';
  if (target.protocol !== 'https:' && !local) { console.error('Il webhook deve essere https.'); process.exit(2); }
  if (!target.pathname.endsWith('/api/webhooks/telegram')) { console.error('Indirizzo del webhook inatteso.'); process.exit(2); }
}

async function rest(path) {
  const res = await fetch(`${base}/rest/v1/${path}`, { headers: { apikey: key, authorization: `Bearer ${key}` } });
  if (!res.ok) throw new Error(`lettura non riuscita (${res.status})`);
  return res.json();
}

const COLUMNS = 'id,wamid,kind,media_id,media_mime,status,created_at,processed_at,reply_sent,acquired:transcript->acquired,reading:transcript->>status';
const since = new Date(Date.now() - hours * 3_600_000).toISOString();
const scope = `wamid=like.telegram:*&link_id=not.is.null&transcript->acquired=not.is.null&created_at=gt.${encodeURIComponent(since)}&order=created_at.asc`;

/** L'aggiornamento Telegram di allora, ricostruito dalla riga: stesso update_id, stessa chat, stesso file. */
function updateFromRow(row) {
  const m = /^telegram:(\d{1,20}):(\d{1,20})$/u.exec(row.wamid ?? '');
  if (!m || !row.media_id) return null;
  const chatId = Number(m[1]);
  const updateId = Number(m[2]);
  if (!Number.isSafeInteger(chatId) || chatId <= 0 || !Number.isSafeInteger(updateId)) return null;
  const caption = typeof row.acquired?.caption === 'string' && row.acquired.caption ? row.acquired.caption.slice(0, 1024) : undefined;
  const filename = typeof row.acquired?.filename === 'string' && row.acquired.filename ? row.acquired.filename.slice(0, 300) : undefined;
  const message = { chat: { id: chatId, type: 'private' }, from: { id: chatId, is_bot: false } };
  if (row.kind === 'audio') return { update_id: updateId, message: { ...message, voice: { file_id: row.media_id, duration: 0 } } };
  if (row.kind === 'image' && !filename && (row.media_mime ?? 'image/jpeg') === 'image/jpeg') {
    return { update_id: updateId, message: { ...message, caption, photo: [{ file_id: row.media_id, width: 0, height: 0 }] } };
  }
  if (row.kind === 'image' || row.kind === 'document') {
    // Una foto mandata «come file» torna documento: il codice di prima la riconosce come immagine dal tipo.
    return { update_id: updateId, message: { ...message, caption, document: { file_id: row.media_id, mime_type: row.media_mime ?? undefined, file_name: filename } } };
  }
  return null;
}

/** Il tipo che il codice di prima ricaverà da quell'aggiornamento (stessa regola di `telegramToInbound`). */
function kindOf(update) {
  const m = update.message;
  if (m.voice) return 'audio';
  if (m.photo) return 'image';
  const mime = m.document?.mime_type?.split(';')[0].trim().toLowerCase();
  return mime && /^image\/(?:jpeg|png|webp)$/u.test(mime) ? 'image' : 'document';
}

const age = (iso) => { const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000); return s < 120 ? `${s}s` : s < 7200 ? `${Math.round(s / 60)}min` : `${(s / 3600).toFixed(1)}h`; };
const short = (id) => String(id).slice(0, 8);

const received = await rest(`whatsapp_events?select=${COLUMNS}&status=eq.received&${scope}`);
const unsent = resend || !apply ? await rest(`whatsapp_events?select=${COLUMNS}&status=eq.done&reply_sent=is.false&reply=not.is.null&${scope}`) : [];
const ids = [...received, ...unsent].map((r) => r.id);
const proposals = ids.length > 0 ? await rest(`whatsapp_proposals?select=id,status,origin:payload->>origin_event_id&payload->>origin_event_id=in.(${ids.join(',')})`) : [];
const proposalsOf = (id) => proposals.filter((p) => p.origin === id);

const plan = [];
for (const row of received) {
  const update = updateFromRow(row);
  const own = proposalsOf(row.id);
  const state = `received, ${row.processed_at ? 'presa in carico' : 'mai presa'}, ${row.reading ? `lettura salvata (${row.reading})` : 'senza lettura'}`;
  let action = 'rielaborare';
  if (!update) action = 'SALTATO: aggiornamento non ricostruibile';
  else if (kindOf(update) !== row.kind) action = `SALTATO: tipo ricostruito ${kindOf(update)} ≠ ${row.kind}`;
  else if (own.length > 0) action = `SALTATO: ha già ${own.length} proposta/e (${own.map((p) => `${short(p.id)} ${p.status}`).join(', ')}): gestire dal sito`;
  else if (Date.now() - new Date(row.created_at).getTime() < STALE_MS) action = 'ATTENDERE: meno di 2 minuti, rilanciare';
  plan.push({ row, update, state, action });
}
for (const row of unsent) {
  const spent = Number(row.acquired?.resends ?? 0) >= 1;
  const update = updateFromRow(row);
  const action = !resend ? 'risposta non partita (serve --resend)'
    : spent ? 'SALTATO: nuovo invio automatico già usato; avvisare la persona o rimandare a mano'
      : !update ? 'SALTATO: aggiornamento non ricostruibile' : 'rimandare la risposta salvata';
  plan.push({ row, update, state: `done, risposta non partita${spent ? ', nuovo invio già usato' : ''}`, action });
}

console.log(`${apply ? 'INVIO' : 'ELENCO (nessun invio)'} — finestra ${hours} h, ${plan.length} eventi`);
for (const p of plan) console.log(`${short(p.row.id)} ${p.row.kind.padEnd(8)} ${age(p.row.created_at).padStart(6)}  ${p.state} → ${p.action}`);
if (!apply) process.exit(0);

let done = 0;
for (const p of plan) {
  if (p.action !== 'rielaborare' && p.action !== 'rimandare la risposta salvata') continue;
  // La riga si rilegge subito prima: se qualcuno l'ha già conclusa (o presa) non si manda nulla.
  const [now] = await rest(`whatsapp_events?select=id,status,reply_sent&id=eq.${p.row.id}`);
  const still = p.row.status === 'received' ? now?.status === 'received' : now?.status === 'done' && now.reply_sent === false;
  if (!still) { console.log(`${short(p.row.id)} cambiato nel frattempo (${now?.status ?? 'sparito'}): non inviato`); continue; }
  let status;
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': secret },
      body: JSON.stringify(p.update),
      signal: AbortSignal.timeout(POST_TIMEOUT_MS),
    });
    status = res.status;
    await res.arrayBuffer();
  } catch (error) {
    console.error(`${short(p.row.id)} invio interrotto (${error?.name ?? 'errore'}): mi fermo. Ricontrolla la riga prima di rilanciare.`);
    process.exit(1);
  }
  const [after] = await rest(`whatsapp_events?select=status,reply_sent&id=eq.${p.row.id}`);
  console.log(`${short(p.row.id)} HTTP ${status} → ${after?.status}, reply_sent=${after?.reply_sent}`);
  if (status !== 200) { console.error('Risposta diversa da 200: mi fermo. Ricontrolla la riga prima di rilanciare.'); process.exit(1); }
  done += 1;
}
console.log(`fatto: ${done} invii`);
