import 'server-only';
import type { Inbound } from './meta';
import { claimChannelCode } from './engine';
import * as repo from './repository';

export const LINK_UNCERTAIN = 'Non posso verificare il collegamento in questo momento. Controlla Impostazioni → Telegram sul sito oppure invia /start tra poco.';
const FORMAT = 'Per collegarti, invia in un solo messaggio COLLEGA seguito dal codice di otto cifre che trovi in Impostazioni → Telegram.';

// Solo il comando esatto permette di usare il codice. Nei casi dubbi offriamo
// istruzioni prima di qualsiasi trascrizione, inferenza o copia Learning.
type LinkIntent = { digits: string | null };
const malformed: LinkIntent = { digits: null };
const verb = 'collega';

function resemblesVerb(word: string) {
  if (word === verb) return true;
  // Una lettera mancante, scambiata, sostituita o in più. Mai autocorreggere.
  for (let i = 0; i <= verb.length; i++) {
    const rest = verb.slice(i + 1);
    if (word.slice(0, i) !== verb.slice(0, i)) continue;
    if (word.slice(i) === rest || word.slice(i + 1) === rest || word.slice(i + 1) === verb.slice(i)) return true;
    if (i + 1 < verb.length && word.slice(i) === verb[i + 1] + verb[i] + rest.slice(1)) return true;
  }
  return false;
}

export function linkIntent(value?: string | null): LinkIntent | null {
  const body = value?.trim().toLowerCase();
  if (!body) return null;
  const exact = /^\/?collega\s+(\d{4})\s*(\d{4})$/u.exec(body);
  if (exact) return { digits: exact[1] + exact[2] };
  const compact = body.replace(/[\s\u200b-\u200d\ufeff]/gu, '');
  if (/^\d{8}$/u.test(compact)) return malformed;
  const first = /^\/?([a-z]{6,8})(?![a-z])/u.exec(body);
  if (first && resemblesVerb(first[1])) {
    const tail = body.slice(first[0].length).trim();
    if (!tail || !tail.includes(' ') || /^[^\p{L}]|^codice\b/iu.test(tail)) return malformed;
  }
  // Anche un comando incollato in prosa o seguito da altro testo rimane privato.
  if (/\d{8}/u.test(compact) && (/(?:collega|codicetelegram)/u.test(compact)
    || body.split(/[^a-z]+/u).some(word => word.length >= 6 && word.length <= 8 && resemblesVerb(word)))) return malformed;
  return null;
}

const alreadyLinked = 'Questa chat è già collegata. Controlla Impostazioni → Telegram sul sito prima di cambiare collegamento.';

// L'aggiornamento è già stato riservato da acceptTelegramUpdate.
export async function linkNotice(message: Inbound, intent: LinkIntent, now: Date): Promise<string> {
  if (!intent.digits) return FORMAT;
  if (await repo.findActiveLink({ channel: 'telegram', waUserId: message.userId, waPhone: null })) return alreadyLinked;
  const result = await claimChannelCode(message, 'telegram', intent.digits, now);
  switch (result.outcome) {
    case 'linked': return 'Collegamento riuscito. Puoi usare BakeryOs da questa chat. Per le modifiche ti chiederò conferma.';
    case 'sender_already_linked': return alreadyLinked;
    case 'expired_code': return 'Codice scaduto. Generane uno nuovo in Impostazioni → Telegram.';
    case 'too_many_attempts': return 'Troppi tentativi. Attendi dieci minuti e genera un nuovo codice in Impostazioni → Telegram.';
    case 'unknown_code':
    case 'not_member': return 'Codice non valido o già utilizzato. Controlla Impostazioni → Telegram sul sito.';
    default: return LINK_UNCERTAIN;
  }
}
