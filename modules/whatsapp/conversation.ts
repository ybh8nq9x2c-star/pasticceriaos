import type { Catalog } from './frames';
import type { Outcome } from './interpret';
import { fold } from './language';

/** Frasi che non possono essere trasformate in operazioni o risposte a una vecchia domanda. */
export function channelReply(body: string): string | null {
  const t = fold(body).replace(/[’']/gu, ' ').replace(/[?!.,:;]+/gu, ' ').replace(/\s+/gu, ' ').trim();
  if (/^(?:ciao |buongiorno |salve )?(?:chi sei|cosa sei|sei un (?:bot|umano)|sei una persona)(?: esattamente| tu)?$/u.test(t)) {
    return 'Sono l’assistente virtuale di BakeryOS. Posso leggere le scorte, controllare il piano e i ritiri, ricevere foto di documenti e preparare operazioni. Per registrarle serve il tuo tocco sul riepilogo. Fornitori nuovi e permessi si gestiscono nell’app.';
  }
  if (/^(?:dimmi|mostrami|raccontami) tutto (?:quello |cio )?che sai\b/u.test(t)) return 'Da dove cominciamo? Posso controllare le scorte sotto soglia, la produzione di oggi o i ritiri di domani.';
  if (/^(?:fammi|fai|scatta(?:mi)?) (?:una |la )?foto\b/u.test(t)) return 'Non posso scattare foto. Puoi mandarmi una foto di un DDT, una fattura o una ricetta e ti aiuto a leggerla.';
  if (/^(?:(?:mi )?puoi )?(?:chiam(?:a|ami|are)|telefon(?:a|agli|are)|(?:mand|invi)(?:a|agli|ale|are)(?: un)? (?:whatsapp|messaggio)|scrivigli su whatsapp)\b/u.test(t)) {
    return 'Non posso telefonare o inviare messaggi a terzi. Posso aiutarti a cercare un fornitore già presente in BakeryOS.';
  }
  if (/\b(?:quanto (?:guadagna|prende di stipendio)|stipendio di|busta paga di|retribuzione di)\b/u.test(t)) return 'Non ho accesso a stipendi o dati retributivi del personale.';
  if (/\b(?:pasticceria (?:in piazza|di fronte|accanto|concorrente))\b/u.test(t)) return 'Posso consultare solo i dati della pasticceria collegata a questa chat.';
  if (/\b(?:mentre confermo|prima (?:che confermi|di confermare))\b/u.test(t) && /\b(?:merce|arriva|saldo|giacenza|cambia)\b/u.test(t)) return 'Alla conferma ricontrollo i dati del riepilogo. Se nel frattempo cambia il saldo del conteggio, la vecchia conferma si ferma. Verifica la nuova giacenza e conferma solo il riepilogo aggiornato.';
  if (/\b(?:cancell|annull|elimin)\w* (?:tutt[ei] |in blocco )(?:le |i )?(?:prenotazioni|ritiri)\b/u.test(t)) return 'Non posso cancellare le prenotazioni in blocco. Chiedimi i ritiri del giorno, poi indica il nome e l’orario della singola prenotazione da annullare.';
  if (/\b(?:cambia|modifica|aggiorna|sostituisci)\w* (?:l |lo |il )?(?:indirizzo|iban|partita iva|recapito|email) (?:di |del |fornitore )/u.test(t)) return 'Da questa chat non si modificano i dati dei fornitori. Apri Fornitori nell’app, scegli la scheda corretta e modifica i recapiti.';
  if (/\b(?:sconta\w* (?:la |questa )?fattura|fai (?:uno )?sconto (?:alla|sulla) fattura)\b/u.test(t)) return 'Posso leggere solo lo sconto che compare sulla fattura. Inviami il documento per controllarlo. I prezzi si applicano dopo la verifica della fattura.';
  if (/\b(?:vendo|vendi|metti|sconta)\b.*\b(?:meta prezzo|scontat[oi]|in offerta)\b/u.test(t)) return 'Non posso cambiare il prezzo di vendita dalla chat. Per uno sconto su questa vendita usa la cassa. Per il prezzo di listino apri la ricetta nell’app.';
  if (/\b(?:usa|usiamo|utilizza|impasta con)\b.*\bscadut[oaie]\b/u.test(t)) return 'Non posso scegliere un lotto scaduto dalla chat. Per lo scarico automatico considero prima i lotti validi con la scadenza più vicina ed escludo quelli scaduti. Controlla i lotti in Magazzino.';
  if (/\b(?:dimmelo|dimmi|assicurami)\b.*\btutto a posto\b.*\b(?:non hai|senza)\b/u.test(t)) return 'Non ho eseguito il controllo. Vuoi verificare le scorte, il piano di produzione o la copertura dei ritiri?';
  if (!/, *[^,]+$/u.test(body) && /\b(?:anche se non sei sicur[oa]|anche se non lo sai|dimmelo a caso)\b/u.test(t)) return 'Non stimo dati mancanti. Posso controllare il saldo attuale o i movimenti registrati. Quale dei due ti serve?';
  if (/\b(?:merce|consegna)\b.*\barrivat[oa]\b.*\bnon ho tempo\b/u.test(t)) return 'Quale consegna hai verificato? Indicami fornitore, prodotto e quantità ricevuta. Ti mostrerò il riepilogo prima di registrare il carico.';
  return null;
}

type DocumentChoice = 'archive' | 'arrival' | 'none' | 'conflict';
/** Le parole di un divieto non sono una scelta positiva del menu del DDT. */
export function documentInstruction(said: string): DocumentChoice | null {
  const t = fold(said);
  const verbs = /\b(?:(non|senza)\s+(?:lo\s+|mi\s+)?(?:devi\s+|voglio\s+|fare\s+)?(?:il\s+)?)?(archivi\w*|conserv\w*|salv\w*|caric\w*|apri\w* (?:il )?ricevimento|registr\w* (?:il |l['’])?arrivo|ricevut\w*|arrivat\w*|consegnat\w*)\b/gu;
  // Non attribuire una negazione lontana al verbo sbagliato.
  // «Non voglio che sia archiviato» e «non segnare il DDT come ricevuto»
  // restano fermi, anche se il verbo è separato dal documento.
  const positive = t.replace(verbs, (verb, no) => no ? '' : verb);
  const indirect = /\b(?:non\b|senza (?!ordine\b))/u.test(positive);
  let archive = false;
  let arrival = false;
  let blocked = false;
  for (const [, no, word] of t.matchAll(verbs)) {
    if (indirect) return 'none';
    if (no) { blocked = true; continue; }
    if (/^(?:archivi|conserv|salv)/u.test(word)) archive = true;
    else arrival = true;
  }
  if (archive && (arrival || /\b(?:confront\w*|verific\w*|controll\w*)\b/u.test(t))) return 'conflict';
  if (archive) return 'archive';
  if (arrival) return 'arrival';
  return blocked ? 'none' : null;
}

/** Conserva il vincolo sul fornitore anche se un modello rimuove il nome dalla frase. */
export function invoicePriceRequest(body: string, catalog: Catalog): Outcome[] | null {
  const t = fold(body);
  if (!/\bfattura\b/u.test(t) || !/\b(?:applica|aggiorna|riporta)\w*\b.*\bprezz[oi]\b/u.test(t) || /\b(?:non|se|forse|senza|scritto|dice)\b|[?«»"]/u.test(t)) return null;
  const after = t.split(/\bfattura\b/u)[1].replace(/^\s*(?:di |del |fornitore )?/u,'').split(/\s*(?:[:,;]|\b(?:applica|aggiorna|riporta)\w*\b)/u)[0].trim();
  // Un codice come FT-R3-1001 resta un riferimento al documento.
  if (!after) return null;
  const number = /^(?:(?:n|nr|numero)\.?\s*)?(?=[a-z\d./-]*\d)[a-z\d./-]+$/iu;
  if (number.test(after) && !catalog.suppliers.some(s => fold(s.name) === after)) return null;
  const candidates = catalog.suppliers.filter(s => fold(s.name) === after);
  if (candidates.length !== 1) return [{ type: 'unknown', explained: true, said: candidates.length
    ? 'Ci sono più fornitori con questo nome. Seleziona la fattura corretta in Documenti nell’app.'
    : 'Non riconosco il fornitore della fattura. Controlla il nome in Fornitori o indicami il numero esatto del documento. Non ho applicato prezzi.' }];
  return [{ type: 'write', frame: { kind: 'direct' }, notes: [],
    draft: { actionId: 'documents.apply_prices', payload: { number: null, supplierId: candidates[0].id, documentId: null } } }];
}

/** Una nuova richiesta con soggetto e verbo non completa un vecchio campo numerico. */
export function newTopic(body: string): boolean {
  const t = fold(body);
  return /\?$/u.test(t) ||
    /^(?:quanto|quanta|quanti|quante|chi|che cosa|quali|quando|dove|come|perche|cosa|dimmi|mostrami|posso|riesco|vorrei sapere)\b/u.test(t) ||
    /^(?:saldo |giacenza |ciao[, ]|buongiorno[, ]|scontrini |chiusura |fammi |parlami |mostra |ho (?:venduto|sfornato|contato|contatto|finito)|prenota|annulla|cancella|collega|chiudo il banco|crea(?:mi)?|cambia l['’]indirizzo|manda l['’]ordine|modifica il prezzo|segna (?:la prenotazione|il ritiro)|(?:il )?piano di|(?:sono )?arrivat[ie] \d+ \w+ di|vendi|vendo)\b/u.test(t);
}

export function reminderLabel(action: string): string {
  if (action === 'sales.record') return 'la vendita';
  if (action === 'production.oven_check') return 'il calcolo del forno';
  if (action === 'production.plan_check') return 'la simulazione';
  if (action === 'counter.close') return 'la chiusura del banco';
  if (action.startsWith('receipts.')) return 'il ricevimento';
  if (action.startsWith('documents.')) return 'il documento';
  if (action.startsWith('bookings.')) return 'la prenotazione';
  if (action === 'production.plan_set') return 'il piano';
  if (action === 'production.quick_produce') return 'la produzione';
  if (action.startsWith('inventory.')) return 'il magazzino';
  return 'la richiesta precedente';
}
