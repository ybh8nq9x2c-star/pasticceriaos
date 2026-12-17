import { fold } from './language';
import type { EventRow } from './repository';

// Solo frasi complete. Non si taglia il testo dopo una virgola per riprovare
// come comando la seconda metà di un divieto, di una correzione o di una citazione.
const quoted = /[«»“”„"‘]|(?:^|\s)['’]\S|\x60/u;
function words(text: string) {
  return fold(text).replace(/[’']/gu, ' ').replace(/[?!.,;:…]+/gu, ' ').replace(/\s+/gu, ' ').trim();
}

const sent = '(?:scritt|inviat|mandat|dett|passat)[aoie]';
const before = '(?: prima| poco fa| qui| in chat| nel messaggio precedente)?';
const past = '(?:(?:ti |t )?(?:ho|avevo) (?:gia |appena )?(?:chiesto(?: di fare)?|indicato|domandato|' + sent + ')|volevo(?: dire)?|intendevo)';
const reference = '(?:quell[oaie] che|quest[oaie] che|cio che|cosa) ' + past + before;
const wrongRequest = new RegExp('^non (?:e|era|sono|erano) (?:(?:quest[oaie]|quell[oaie]) )?' + reference + '$', 'u');
const reversed = new RegExp('^non ' + past + ' (?:quest[oaie]|quell[oaie]|questo qui|questo qua|cosi)$', 'u');
const misunderstanding = new RegExp('^(?:non (?:mi )?(?:hai|avevi) (?:ancora )?capito|non (?:mi )?capisci|(?:mi )?hai (?:capito male|frainteso)|' +
  'continui a (?:non capire|capire male|fraintendere|sbagliare))(?: niente|nulla|bene|la (?:mia )?(?:domanda|richiesta)|il (?:mio )?messaggio| ' + reference + ')?$', 'u');
const reread = new RegExp('^(?:rileggi|(?:puoi|potresti) rileggere|riguarda|leggi bene) (?:bene |meglio |un attimo )?(?:' + reference +
  '|(?:il |i |gli |l )?(?:mio |miei )?(?:ultim[oi] )?messaggio?(?: di prima| precedent[ei]| che ' + past + before + ')?)$', 'u');

const modal = '(?:(?:(?:mi )?(?:puoi|potresti)|voglio|vorrei|devo|volevo) )?';
const action = '(?:registra|salva|inserisci|inseri|carica|importa|aggiungi|aggiunge)';
const earlier = '(?:che (?:ti |t )?(?:ho|avevo) (?:gia |appena )?' + sent + before + '|di prima|del messaggio precedente)';
const subject = '(?:(?:la|le|una|queste|questa|quelle|quella) )?(?:(?:mie|mia|due|tre) )?ricett[ae]';
const recipes = new RegExp('^' + modal + action + '(?:re|mi)? (?:' + subject + '|quell[ae]) ' + earlier + '$', 'u');
const pronoun = new RegExp('^' + modal + action + 'r?l[ae] (?:te l[ae]? (?:ho|avevo) (?:gia |appena )?' + sent + before + '|(?:' + subject + ' )?' + earlier + ')$', 'u');

export function correctionSignal(text: string): 'repair' | 'recipes' | null {
  if (quoted.test(text)) return null;
  const t = words(text).replace(/^(?:no |ma |scusa |guarda che |per favore ){1,2}/u, '').replace(/ (?:per favore|grazie)$/u, '');
  if (recipes.test(t) || pronoun.test(t)) return 'recipes';
  if (wrongRequest.test(t) || reversed.test(t) || misunderstanding.test(t) || reread.test(t) ||
      /^non (?:e|era) (?:questo|quello|cosi)$/u.test(t)) return 'repair';
  return null;
}

const refuse = /^non (?:mi |lo |la |le |li )?(?:devi |voglio |voglio piu )?(?:registra|ordina|riordina|modifica|cambia|salva|inseri|carica|scarica|aggiunge|conferma|archivia|cancella|elimina|invia|manda|applica|aggiorna|crea|importa|segna|scarta|butta|vende|annulla|sposta|prenota|corregge|apri)(?:re|rl[aeio])\b/u;
const contrast = /[!;:]|[.,](?!\d)|\b(?:ma|pero|invece|se|forse|poi|anzi|oppure|perche|quanto|quando|quali|cosa|dimmi|mostrami|voglio solo)\b/u;
const anotherAction = /\b(?:e|ed) (?:\w+mi|registra\w*|ordina\w*|modifica\w*|carica\w*|salva\w*|archivia\w*|conserva\w*|conferma\w*|aggiungi\w*|manda\w*|apri\w*|fai|mostra\w*|crea\w*|correggi\w*|controlla\w*|annulla\w*|cancella\w*|invia\w*)\b/u;

/** Un «non» riferito all'azione, senza ipotesi o altre istruzioni nella stessa frase. */
export function operationalRefusal(text: string): boolean {
  if (quoted.test(text) || /[?\n]/u.test(text)) return false;
  const t = fold(text).replace(/^(?:no|per favore|ti prego|grazie)[, ]+/u, '')
    .replace(/[.!…,:; ]+$/u, '').replace(/[, ]+(?:per favore|grazie)$/u, '');
  // «Non caricarlo, conservalo» e «non ordinare ma dimmi il saldo» hanno una seconda richiesta.
  return refuse.test(t) && !contrast.test(t) && !anotherAction.test(t);
}

type HistoryEvent = Pick<EventRow, 'kind' | 'status' | 'link_id' | 'organization_id' | 'created_at' | 'transcript'>;
type Scope = { linkId: string; userId: string; orgId: string; now: Date };

// Un collegamento appartiene a una sola persona (095). L'evento non ha user_id.
// Se una consultazione conserva anche l'identità, deve coincidere con quella attuale.
function sameIdentity(value: unknown, scope: Scope) {
  if (value == null) return true;
  if (typeof value !== 'object' || Array.isArray(value)) return false;
  return (!('userId' in value) || value.userId === scope.userId)
    && (!('organizationId' in value) || value.organizationId === scope.orgId);
}

const stop = /^(?:no|stop|basta|ferma|fermati|annulla\w*|lascia (?:stare|perdere)|niente|cancella\w*|riprendi\w*|collega|cambi(?:a|amo) (?:argomento|discorso)|altra (?:domanda|cosa)|passiamo a|dimentica\w*)\b/u;
const veto = /\b(?:non|forse|se|senza (?:salvare|registrare|modificare|confermare)|nel messaggio|c e scritto|nella frase|il testo dice)\b/u;
const shortReply = /^(?:ok|okay|si|certo|va bene|perfetto|grazie|scusa|ciao|confermo|procedi|fatto|il primo|il secondo|la prima|la seconda|domani|oggi|riprova|ancora|ho capito|\d+(?: \d+)?(?: kg| g| gr| ml| l| pz| dosi| porzioni| pezzi)?)$/u;
const adjustment = /^(?:anzi|invece|intendevo|volevo dire|corregg[io]|rettific[ao]|modifica|cambia|riga \d+)\b/u;
const request = /^(?:come|chi|cosa|che|dove|quant[oaie]|qual[ei]?|quando|mostra\w*|dimmi|fammi|ho|abbiamo|sono|ordina\w*|registra\w*|inserisci\w*|vorrei|voglio|puoi|controlla|saldo|giacenza|scorte|piano|ritiri|vendite|ordini|moviment[oi]|prenota\w*)\b/u;

function possibleRecipe(raw: string, t: string) {
  if (raw.includes('?') || /\b(?:ordina\w*|scorte|saldo|ritiri|piano|fattura|ddt|vendit[ae]|magazzino|arrivat[oaie]|sfornat[oaie]|contat[oaie])\b/u.test(t)) return false;
  if (/\b(?:ricett[ae]|porzion[ei]|ingredienti)\b/u.test(t)) return true;
  // Distinta con titolo, anche su una riga. Una virgola decimale non separa due ingredienti.
  return /\d\s*(?:kg|g|gr|ml|l|lt|pz|pezz[oi]|gramm[oi]|(?:milli)?litr[oi]|chil[oi]|(?:chilo|kilo)gramm[oi])\b/u.test(t) && /[\n:;|]|,(?!\d)/u.test(raw);
}

/**
 * recentEvents fornisce prima il più recente ed esclude il turno corrente.
 * Una ricetta può occupare più messaggi. Non unire le dosi tra schede, né
 * rieseguire in automatico quanto scritto: il chiamante verifica i singoli candidati.
 */
export function previousRequests(events: readonly HistoryEvent[], scope: Scope): string[] {
  const found: string[] = [];
  const now = scope.now.getTime();
  for (const event of events.slice(0, 6)) {
    const age = now - Date.parse(event.created_at);
    const tr = event.transcript;
    if (event.status !== 'done' || event.kind !== 'text' || event.link_id !== scope.linkId || event.organization_id !== scope.orgId ||
        !Number.isFinite(age) || age < 0 || age > 10 * 60_000 || tr?.source !== 'typed' || typeof tr.text !== 'string' ||
        !sameIdentity(tr, scope) || !sameIdentity(tr.topic, scope) || !sameIdentity(tr.scenario, scope)) break;

    const raw = tr.text.trim();
    const t = words(raw);
    if (!t || quoted.test(raw) || /^[/#]/u.test(raw)) break;
    if (correctionSignal(raw)) continue;
    if (stop.test(t) || veto.test(t)) break;
    if (shortReply.test(t) || adjustment.test(t)) continue;

    if (!tr.topic && !tr.scenario && possibleRecipe(raw, t)) {
      if (!found.includes(raw)) found.push(raw);
      continue;
    }
    // Un nome isolato può rispondere a una domanda. Una consultazione o un
    // altro ambito chiude la ricerca verso il passato.
    const independent = tr.topic || tr.scenario || raw.includes('?') || request.test(t);
    if (!independent && t.split(' ').length <= 2) continue;
    if (!found.length && independent) found.push(raw);
    break;
  }
  return found;
}
