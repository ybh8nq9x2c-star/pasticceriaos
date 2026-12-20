import { fold, numberWord } from './language';
import type { Outcome } from './interpret';

// La forma interrogativa da sola non esclude un incarico esplicito.
const REQUEST = /^(?:(?:oggi|domani) )?(?:(?:per favore|mi) )?(?:(?:puoi|potresti) (?:mettere|aggiungere|segnare|prenotare|registrare|ordinare|creare|preparare|proporre)|(?:mi )?(?:crei|prepari|proponi) (?:un |il )?piano)\b/u;
const QUESTION = /\b(?:quant[oaie]|qual[ei]|qual e|come mai|perche|che (?:quota|percentuale|valore|prezzo|margine|differenza)|a quanto|di quanto|in che (?:modo|mese)|vorrei sapere|mi sai dire)\b/u;
const ANALYSIS = /\b(?:confronta(?:mi)?|confronto (?:tra|fra|con)|paragona|ricalcola|calcola(?:mi)?|mostra(?:mi)?|fammi vedere|dimmi|dammi (?:il |la |i |le |gli |un )?(?:kg|chili|pezzi|valore|totale|costo|differenz\w*|elenco|dettagli\w*)|in percentuale|ai prezzi dei lotti|per (?:fare )?(?:un )?(?:conto|calcolo)|solo (?:una )?simulazione)\b/u;
const READ_PREFIX = /^(?:e )?(?:giacenz[ae]|saldo storico|(?:valore|costo|prezzo) (?:di|dei|delle|del|della|degli)|vendite (?:del|di|a)|nello stesso (?:periodo|mese|semestre)|sempre (?:a|su)|per (?:gli stessi|le stesse)|solo (?:quelli|quelle)|se (?:avessi|avessimo|fosse|fossero|potessi))\b/u;

export function consultation(body: string): boolean {
  const raw = fold(body);
  const t = raw.replace(/[^\p{L}\d]+/gu, ' ').trim();
  // Anche una lettura può essere affiancata da un ordine esplicito.
  // Non basta «ordini» né il solo numero di pezzi.
  if (!/\b(?:se|senza|ipotizza\w*|non|simula\w*|quanto cost\w*|esempio|scritto|dice)\b|[«»"“”]/u.test(raw)) {
    if (/^ordina \d.*\be (?:dimmi|mostrami)\b/u.test(t) ||
        /\?\s*(?:e )?ordina \d[^?]*$/u.test(raw) ||
        /^chi [^?\d]+\? (?:oggi|domani) \d+ (?!kg\b|g\b|l\b|ml\b|litri\b|chili\b)[\p{L} ]+$/u.test(raw) && !ANALYSIS.test(t) && !QUESTION.test(t)) return false;
  }
  if (/^confronta (?:la )?fattura (?=[a-z\d./-]*\d)[a-z\d./-]+ con l['’ ]ordine[.!]?$/u.test(raw)) return false;
  // «Solo i tre ...» delimita un insieme. Non è «3 kg di ...».
  const selection = /^(?:e )?(?:solo|soltanto|esclusivamente) (?:i|le|gli|quei|quelle|questi|queste|quegli) (\w+)\b/u.exec(t);
  if (selection && (/^\d+$/u.test(selection[1]) || numberWord(selection[1]) !== null)) return true;
  if (ANALYSIS.test(t) || READ_PREFIX.test(t) || QUESTION.test(t)) return true;
  return body.includes('?') && !REQUEST.test(t);
}

export const CLARIFY_READ = 'Sto trattando la richiesta come una consultazione. Quale dato vuoi verificare e per quali prodotti? Non ho aperto operazioni.';

// Scartare l'intero gruppo evita anche una risposta parziale su un altro periodo.
// Il controllo del piano ha un percorso di simulazione senza salvataggio.
export function protectConsultation(outcomes: Outcome[]): Outcome[] {
  const unsafe = outcomes.some(o => o.type === 'choice' || o.type === 'reported'
    || (o.type === 'write' && (o.frame.kind !== 'check' || o.draft.actionId !== 'production.plan_check'))
    || (o.type === 'ask' && o.pending.frame.kind !== 'check' && o.pending.frame.kind !== 'oven'));
  if (!unsafe) return outcomes;
  const refused = outcomes.filter(o => o.type === 'forbidden' || (o.type === 'unknown' && o.citedCommand));
  return refused.length ? refused : [{ type: 'unknown', explained: true, said: CLARIFY_READ }];
}
