import { fold } from './language';
import type { ReadInput, SpecialRead } from './query-special';

const ticketWords = /\b(?:scontrin[oi]|vendit[ae]|vendut[oaie]|incass[oi]|incassato)\b/u;
const payments = /\b(?:cart[ae]|bancomat|contant[ie]|buon[oi]|voucher|bonific[oi]|assegn[oi]|metod[oi] di pagamento|modalita di pagamento)\b/u;
const threshold = /\b(superano|superiore a|superiori a|sopra|oltre|piu di|almeno|da almeno|sotto|meno di|inferiori a|inferiore a|al massimo|fino a)\s+(?:€\s*(\d{1,8}(?:[.,]\d{1,2})?)(?!\d|[.,]\d)|(\d{1,8}(?:[.,]\d{1,2})?)\s*(?:euro\b|€))/gu;
const noDiscount = 'Le righe di vendita riportano il valore effettivo. Manca il prezzo pieno applicabile a ciascuna riga, quindi non posso verificare gli sconti né ricostruire il lordo pieno.';

export function planReceipts(x: ReadInput): SpecialRead | undefined {
  const { t, periods, catalog } = x;
  if (/\b(?:preventiv\w*|accont\w*|acquist\w*|fornitor\w*|fattur[ae]|ddt|bollett\w*|margine|costo|costi|scart\w*|invendut\w*|produrre|prodotto e|produzione|avessi\w*|fosse\w*|avrei|sarebb\w*|ipotizz\w*|simul\w*|vender\w*|preved\w*|dimostrami|registra(?:mi)?|conferma|modifica|annulla|storna|aggiungi|imposta|segna|salva|fondo cassa|cassetto)\b/u.test(t)) return;
  const ids = x.recipeIds.filter(id => catalog.recipes.some(r => r.id === id && !r.preparation));
  const sale = ticketWords.test(t);
  const receipts = /\bscontrin[oi]\b/u.test(t);
  const byMethod = payments.test(t) && (sale || /\b(?:hanno pagato|metod[oi] di pagamento|modalita di pagamento)\b/u.test(t));
  const hourly = sale && /\b(?:ora di punta|fasci[ae] orari[ae]|per or[ae]|ora per ora|a che ora|in quale ora|a quale ora)\b/u.test(t);
  const together = receipts && /\b(?:compare anche|compaiono|anche un[ao]?|contengono anche|insieme|entramb[ie]|sia .+ sia|abbinat[oi]|in comune)\b/u.test(t)
    && (ids.length > 0 || /\b(?:compare anche|compaiono|contengono anche|sia .+ sia)\b/u.test(t));
  const debut = sale && /\b(?:prim[oa] (?!mese|giorno|semestre|trimestre|settimana|anno|periodo)|per la prima volta|esordio)\b/u.test(t)
    && (ids.length > 0 || /\b(?:venduto il primo|prima vendita)\b/u.test(t));
  const byProduct = (ids.length > 0 || /\bprezzo medio (?:effettivo|di vendita)\b/u.test(t))
    && /\b(?:prezz[oi] (?:medi\w*|effettiv\w*|di vendita|praticat\w*)|lordo|incasso|incassato|valore (?:venduto|delle vendite)|chi vince|a quanto (?:ho|abbiamo) venduto)\b/u.test(t);
  const discount = /\b(?:scont[oi]|scontat[aoie]|lordo pieno)\b/u.test(t);
  if (receipts && /\b(?:clienti (?:diversi|unici|distinti)|persone (?:diverse|distinte)|clienti .+ tornat\w*)\b/u.test(t))
    return { ask: 'Dagli scontrini non posso ricavare quante persone diverse sono entrate o quante sono tornate. Manca un identificativo che colleghi ogni visita alla stessa persona.' };
  const amounts = receipts ? [...fold(x.body).matchAll(threshold)] : [];
  const hasThreshold = amounts.length > 0 || (receipts && /\b(?:sopra|sotto|superano|oltre|almeno|meno di|piu di)\b.*\b\d+/u.test(t) && /€|\beuro\b/iu.test(x.body));
  if (discount && (sale || ids.length) && (!byProduct || /\b(?:solo|soltanto|rig(?:a|he) scontat\w*|scontrini scontat\w*|riduzion\w*|pieno|sconto (?:medio|totale))\b/u.test(t)))
    return { ask: noDiscount };
  const view = byMethod ? 'payments' : hourly ? 'hours' : hasThreshold ? 'threshold' :
    together ? 'together' : debut ? 'debut' : byProduct ? 'products' : undefined;
  if (!view) return;
  if ([byMethod, hourly, hasThreshold, together, debut].filter(Boolean).length > 1
      || (/\b(?:escludi|togli|tolti)\b/u.test(t) && !(hasThreshold && /\bescludi (?:quelli )?(?:da )?\d+ (?:euro )?esatti\b/u.test(t)))
      || /\b(?:tranne|senza|eccetto|non|escludendo|esclus[oi]|weekend|fine settimana|feriali|nett[oi])\b/u.test(t)
      || (ids.length > 0 && (byMethod || hourly || hasThreshold)))
    return { ask: 'Non posso combinare questi filtri sugli scontrini. Quale vuoi applicare?' };
  if (periods.length !== 1) return { ask: 'Per questa lettura degli scontrini indicami un solo intervallo di date.' };
  const product = ['together', 'debut', 'products'].includes(view);
  if (product && (!ids.length || ids.length !== x.recipeIds.length || (together && ids.length < 2)
      || (debut && ids.length !== 1) || (byProduct && /\b(?:chi vince|confronta|quale dei)\b/u.test(t) && ids.length < 2)))
    return { ask: 'Quali prodotti finiti devo cercare sugli scontrini? Scrivi i nomi completi.' };
  if (ids.length > 8) return { ask: 'Posso confrontare fino a otto prodotti per volta. Quali scelgo?' };
  const payload: Record<string, unknown> = { ...periods[0], view };
  if (product) payload.recipeIds = ids;
  if (view === 'threshold') {
    if (amounts.length !== 1) return { ask: 'Qual è la soglia in euro? Indica anche se devo includere l’importo esatto.' };
    const [, op, prefix, suffix] = amounts[0];
    const amount = prefix ?? suffix;
    payload.cents = Math.round(Number(amount.replace(',', '.')) * 100);
    payload.operator = /almeno/u.test(op) ? 'gte' : /^(?:al massimo|fino a)$/u.test(op) ? 'lte' :
      /^(?:sotto|meno di|inferior)/u.test(op) ? 'lt' : 'gt';
  }
  return { actionId: 'analytics.telegram_receipts', topic: product ? 'products' : 'sales', payload,
    ...(product ? { recipeIds: ids } : {}) };
}
