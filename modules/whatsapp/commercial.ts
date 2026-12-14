// I prezzi dipendono dalle parole e dalle cifre originali del messaggio. Una proposta
// riguarda un unico cliente e un unico ritiro. Nessun importo affidato a un modello.
import type { Built, Catalog, Pending } from './frames';
import type { InterpretContext, Outcome } from './interpret';
import { fold, findDates, tokenize } from './language';
import { findMentions } from './resolve';

type CommercialItem = { description: string; recipeId: string | null; quantity: number; unitCents?: number };
export type CommercialFrame = {
  kind: 'commercial';
  quote: boolean;
  customer: string | null;
  date: string | null;
  time: string | null;
  items: CommercialItem[];
  /** Importi in centesimi fino al confine del servizio. */
  total: number | null;
  deposit: number;
  notes: string;
};

const read = (actionId: string, payload: Record<string, unknown> = {}): Outcome => ({ type: 'read', draft: { actionId, payload } });
const direct = (actionId: string, payload: Record<string, unknown>): Outcome =>
  ({ type: 'write', frame: { kind: 'direct' }, notes: [], draft: { actionId, payload } });
const explain = (said: string): Outcome => ({ type: 'unknown', explained: true, said });
const clean = (s: string) => s.replace(/\s+/gu, ' ').replace(/^[ .,;:!?]+|[ .,;:!?]+$/gu, '').trim();
const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/iu;
const quoteHint = 'Scrivi «Crea preventivo» per procedere un passo alla volta, oppure «Preventivo per Maria, 2 crostate per domani alle 17, totale 60 euro, acconto richiesto 20 euro».';
const paymentHint = 'Per registrare una somma già ricevuta scrivi «Registra acconto di 20 euro per Maria» o «Registra saldo di Maria». Per consultare il residuo scrivi «Saldo di Maria».';
const priceHint = 'Indica un solo totale in euro, con al massimo due decimali. Per più articoli separa le righe con un punto e virgola e specifica i prezzi a pezzo.';

export function commercialMessage(text: string) {
  const t = fold(text);
  return /\b(?:preventiv[oi]|accont[oi]|caparr[ae]|sald[oi]|registra (?:il )?rimborso|da incassare|devo (?:ancora )?incassare|deve (?:ancora )?pagare|quanto ha (?:gia )?(?:pagato|versato)|resta da pagare|aggiorna (?:il )?piano per (?:la )?prenotazione)\b/u.test(t)
    || (/\bprenot\w*/u.test(t) && /€|\b(?:eur[o]?|totale|prezzo|pagamento)\b/u.test(t))
    || /\b(?:ha pagato|ha versato|ha saldato|ho incassato|da saldare)\b/u.test(t) && /\b(?:cliente|ritiro|prenotazione)\b/u.test(t);
}

/** Una riformulazione esterna non può generare un movimento o un preventivo. */
export function commercialTurn(outcomes: Outcome[]) {
  return outcomes.some(o => o.type === 'ask' ? o.pending.frame.kind === 'commercial'
    : (o.type === 'write' || o.type === 'read') &&
      (/^(?:quotes\.|bookings\.(?:payment|balance|plan|reschedule)$)/u.test(o.draft.actionId) || (o.type === 'write' && o.frame.kind === 'commercial')));
}

function cents(input: string): number | null {
  const m = /^(?:€\s*)?(\d{1,7})(?:[,.](\d{1,2}))?\s*(?:€|euro|eur)?$/iu.exec(input.trim());
  return m ? Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0')) : null;
}

function customer(s: string) {
  const name = clean(s).replace(/^(?:a nome(?: di)?|cliente|di|per|da)\s+/iu, '');
  return name.length <= 120 && /^\p{L}[\p{L}'’.-]*(?:\s+[\p{L}'’.-]+){0,5}$/u.test(name)
    && !/\b(?:oppure|o|anche|non|ritir\w*|per|a nome|se|forse|esempio|registra|prenot\w*|preventiv\w*|accont\w*|caparra|saldo|fattur\w*|totale|pagat\w*|ricevut\w*|e|domani|oggi|alle)\b/iu.test(name)
    ? name : null;
}

function dayAndTime(raw: string, today: string) {
  let s = raw;
  const times = [...s.matchAll(/\b(?:alle|ore|per le)\s+(\d{1,2})(?:[:.](\d{2}))?(?![\d.:])/giu)];
  if (times.length > 1 || (times[0] && (Number(times[0][1]) >= 24 || Number(times[0][2] ?? 0) >= 60))) return null;
  const time = times[0] ? times[0][1].padStart(2, '0') + ':' + (times[0][2] ?? '00') : null;
  if (times[0]) s = s.replace(times[0][0], ' ');
  const dates = findDates(tokenize(s, new Set()), today);
  if (dates.length > 1) return null;
  if (dates.length) {
    const date = dates[0];
    const i = s.indexOf(date.label);
    if (i < 0) return null;
    const prefix = s.slice(0, i).trimEnd().replace(/\b(?:(?:con )?ritiro\s*)?(?:per\s+)?(?:il\s*)?$|\bper$/iu, '');
    s = prefix + ' ' + s.slice(i + date.label.length);
  }
  if (/\b(?:ore|alle)\s+\d|(\d+[/:-])\d+/iu.test(s)) return null;
  return { date: dates[0]?.iso ?? null, time, rest: clean(s) };
}

/** Base e resa riguardano una dose. Con più torte non è chiaro se le porzioni
 * riguardino l'intero ordine o ciascuna torta, perciò serve un controllo. */
export function matchesServings(description: string, quantity: number, recipe: Catalog['recipes'][number]) {
  const size = /\s+(?:da|per) (\d+) (?:persone|porzioni)$/iu.exec(description);
  if (!size) return true;
  const pieces = recipe.piecesPerBatch;
  return quantity === 1 && Number(size[1]) > 0 && pieces !== null && Number.isInteger(pieces) && pieces > 0
    && recipe.basePortions === Number(size[1]) * pieces;
}

function article(raw: string, catalog: Catalog): CommercialItem | null {
  const m = /^(?:(\d{1,5}|una?|due|tre)\s+(?:pezzi (?:di )?)?)?(.+)$/iu.exec(clean(raw));
  if (!m) return null;
  const quantity = m[1] ? ({ un: 1, una: 1, due: 2, tre: 3 } as Record<string, number>)[fold(m[1])] ?? Number(m[1]) : 1;
  const name = clean(m[2]);
  if (!quantity || quantity > 10000 || !/^\p{L}/u.test(name) || name.length > 300 ||
      /€|\b(?:euro|eur|acconto|prezzo|totale|prenota\w*|preventiv\w*|pagat\w*|ritiro|cliente|oggi|domani|registra|fornitore|dosi|versat\w*|annulla|oppure)\b|[,;]|\be (?:un[ao]?|due|tre|\d+)\b/iu.test(name)) return null;
  // «Torta per 30 persone» è un pezzo. Le porzioni non si sommano ai pezzi.
  const articleName = name.replace(/\s+(?:da|per) \d+ (?:persone|porzioni)$/iu, '');
  const matched = (id: string | null) => {
    const recipe = catalog.recipes.find(r => r.id === id);
    const recipeId = recipe && matchesServings(name, quantity, recipe) ? recipe.id : null;
    return { recipeId, description: name, quantity };
  };
  const exact = catalog.recipes.filter(r => fold(r.name) === fold(articleName));
  if (exact.length === 1) return matched(exact[0].id);
  if (/\d/u.test(articleName)) return null;
  const tokens = tokenize(articleName, new Set());
  const { mentions, ambiguous } = findMentions(tokens, catalog.recipes);
  if (ambiguous.length || mentions.length > 1) return null;
  const hit = mentions[0];
  const recipeId = hit?.full && !hit.fuzzy && hit.start === 0 && hit.end === tokens.length ? hit.ref.id : null;
  return matched(recipeId);
}

export function buildCommercial(frame: CommercialFrame): Built {
  const ask = (field: string, question: string): Built => ({ type: 'ask', notes: [], question, pending: { field, frame } });
  if (!frame.customer) return ask('quote_customer', 'A nome di chi? Scrivi il nome del cliente.');
  const [first] = frame.items;
  if (!first) return ask('quote_article', 'Cosa prepariamo? Scrivi quantità e articolo, ad esempio «2 crostate».');
  if (!frame.date) return ask('quote_day', 'Quando ritira ' + frame.customer + '? Ad esempio «sabato alle 17».');
  if (!frame.total) return ask('quote_total', 'Qual è il totale per ' + first.quantity + ' ' + first.description +
    '? Scrivi ad esempio «60 euro»' + (frame.quote ? ' o «60 euro, acconto richiesto 20 euro».' : ' o «60 euro, acconto ricevuto 20 euro».'));
  if (frame.items.length === 1 && frame.total % first.quantity !== 0) return ask('quote_total', 'Il totale non si divide in prezzi unitari al centesimo. Indica un nuovo totale o crea righe separate nel sito.');
  if (frame.deposit > frame.total) return ask('quote_total', 'L’acconto supera il totale. Ripeti entrambi gli importi.');
  return {
    type: 'write', frame, notes: [],
    draft: {
      actionId: frame.quote ? 'quotes.save' : 'bookings.create',
      payload: {
        customerName: frame.customer, pickupDate: frame.date, pickupTime: frame.time,
        items: frame.items.map(({ unitCents, ...item }) => ({ ...item, unitPrice: (unitCents ?? frame.total! / item.quantity) / 100 })),
        ...(frame.notes ? { notes: frame.notes } : {}),
        ...(frame.quote ? { depositRequested: frame.deposit / 100 } : { depositPaid: frame.deposit / 100 }),
      },
    },
  };
}

function prices(input: string, quote: boolean, reply = false) {
  let s = input;
  const deposits = [...s.matchAll(/\b(?:con\s+|e\s+)?(?:acconto|caparra)\s*(richiest[oa]|da richiedere|da versare|ricevut[oa]|incassat[oa]|versat[oa]|pagat[oa])?\s*(?:di\s+)?[:=]?\s*((?:€\s*)?\d+(?:[.,]\d+)?\s*(?:€|euro|eur)?)(?=$|[\s,;])/giu)];
  if (deposits.length > 1) return null;
  const deposit = deposits[0] ? cents(deposits[0][2]) : undefined;
  if (deposit === null) return null;
  if (deposits[0]) {
    const paid = /^(?:ricevut|incassat|versat|pagat)/iu.test(deposits[0][1] ?? '');
    // Nel preventivo si chiede un acconto. Nella prenotazione l’operatore deve dichiarare di averlo ricevuto.
    if (quote ? paid : !paid) return null;
    s = clean(s.replace(deposits[0][0], ' '));
  }
  const totals = [...s.matchAll(/\b(?:in\s+)?(?:totale|prezzo(?: totale)?|importo)(?:\s+di)?\s*[:=]?\s*((?:€\s*)?\d+(?:[.,]\d+)?\s*(?:€|euro|eur)?)(?=$|[\s,;])/giu)];
  if (totals.length > 1) return null;
  let total: number | null = null;
  let kind: 'total' | 'unit' | 'unspecified' = 'total';
  if (totals[0]) {
    total = cents(totals[0][1]);
    s = clean(s.replace(totals[0][0], ' '));
    if (!total) return null;
  } else {
    const m = /(?:^|[\s,;:])(?:a |da )?((?:€\s*\d+(?:[.,]\d+)?|\d+(?:[.,]\d+)?\s*(?:€|eur|euro)))(?:\s+(totali|in totale|ciascun[oa]|l['’]un[oa]|a pezzo))?$/iu.exec(s);
    if (m) {
      kind = m[2] ? (/total/iu.test(m[2]) ? 'total' : 'unit') : reply ? 'total' : 'unspecified';
      total = cents(m[1]);
      if (!total) return null;
      s = clean(s.slice(0, m.index));
    } else if (reply && cents(s) !== null) {
      total = cents(s);
      s = '';
      if (!total) return null;
    }
  }
  if (/€|\b(?:euro|eur|totale|prezzo|acconto|caparra|pagat\w*|versat\w*|ricevut\w*|incassat\w*)\b/iu.test(s)) return null;
  return { rest: s, total, kind, deposit };
}

function extractCustomer(s: string) {
  const named = /\b(?:a nome(?: di)?|cliente|per)\s+(\p{L}[\p{L}'’.-]*(?:\s+[\p{L}'’.-]+){0,5})(?=$|[,;:]|\s+\d)/iu.exec(s);
  const name = named ? customer(named[1]) : null;
  if (named && !name) return null;
  if (named) s = clean(s.replace(named[0], ' '));
  return { name, rest: s };
}

// I punti e virgola separano gli articoli. Nessuna ripartizione del prezzo o
// dell'acconto tra le righe. Un solo cliente, una data e una valuta.
function multiQuote(when: NonNullable<ReturnType<typeof dayAndTime>>, notes: string, ctx: InterpretContext): Outcome {
  const hint = 'Per più articoli separa le righe con un punto e virgola. Scrivi quantità e prezzo a pezzo, ad esempio «2 crostate a 30 euro ciascuna; 1 torta a 60 euro». Indica un solo acconto alla fine.';
  const rows = when.rest.split(';');
  if (rows.length > 8) return explain('Per più di 8 articoli crea il preventivo dal sito.');
  const items: CommercialItem[] = [];
  let total = 0, deposit = 0, name: string | null = null;
  for (const [i, row] of rows.entries()) {
    const amounts = prices(clean(row), true);
    if (!amounts?.total || amounts.kind === 'total' || (amounts.deposit != null && i !== rows.length - 1)) return explain(hint);
    let s = amounts.rest;
    if (i === 0) {
      const first = extractCustomer(s);
      if (!first) return explain(quoteHint);
      name = first.name;
      s = first.rest;
    }
    if (!/^\d+\s+\p{L}/u.test(s) || /\b(?:per(?! \d+ (?:persone|porzioni)$)|a nome|cliente)\b/iu.test(s)) return explain(hint);
    const item = article(s, ctx.catalog);
    if (!item || (item.quantity > 1 && amounts.kind !== 'unit')) return explain(hint);
    items.push({ ...item, unitCents: amounts.total });
    total += item.quantity * amounts.total;
    deposit = amounts.deposit ?? 0;
  }
  if (total > 9999999999 || deposit > total) return explain('Controlla i prezzi e l’acconto richiesto. Il totale deve coprire l’acconto ed essere inferiore a 100 milioni di euro.');
  return buildCommercial({ kind: 'commercial', quote: true, customer: name, items, date: when.date, time: when.time, total, deposit, notes });
}

function create(raw: string, quote: boolean, ctx: InterpretContext): Outcome {
  const note = /(?:^|[\s,;])(?:note?|scritta)\s*:\s*(.+)$/iu.exec(raw);
  if (note) raw = clean(raw.slice(0, note.index));
  const when = dayAndTime(raw, ctx.today);
  if (!when) return explain('Scrivi una sola data di ritiro e un orario valido, ad esempio «domani alle 17».');
  if (quote && when.rest.includes(';')) return multiQuote(when, note?.[1] ?? '', ctx);
  const amounts = prices(when.rest, quote);
  if (!amounts) return explain(priceHint + (quote ? ' In un preventivo puoi indicare «acconto richiesto 20 euro». Le somme ricevute vanno registrate sulla prenotazione.'
    : ' Per un acconto già versato specifica «acconto ricevuto 20 euro».'));
  const named = extractCustomer(amounts.rest);
  if (!named) return explain(quoteHint);
  const name = named.name;
  let s = named.rest;
  const details = /[,;]\s*(con .+)$/iu.exec(s);
  if (details) s = clean(s.slice(0, details.index));
  const item = s ? article(s, ctx.catalog) : null;
  if (s && !item) return explain('Indica un solo articolo col nome completo. ' + quoteHint);
  if (item && !item.recipeId && !quote) return explain('Per prenotare dalla chat indica il nome completo di una ricetta. Puoi inserire una voce libera dal sito.');
  if (amounts.kind !== 'total' && (!item || (item.quantity > 1 && amounts.kind === 'unspecified'))) return explain('Indica il totale per tutti i pezzi oppure il prezzo di ciascuno, ad esempio «totale 60 euro» o «30 euro a pezzo».');
  return buildCommercial({
    kind: 'commercial', quote, customer: name, items: item ? [item] : [], date: when.date, time: when.time,
    total: amounts.total && amounts.kind === 'unit' && item ? amounts.total * item.quantity : amounts.total,
    deposit: amounts.deposit ?? 0, notes: [details?.[1], note?.[1]].filter(Boolean).join('. '),
  });
}

export function commercialReply({ frame, field }: Pending, text: string, ctx: InterpretContext): Built | null {
  if (frame.kind !== 'commercial' || text.includes('?') || /\b(?:non|forse|annulla|se|invece|oppure)\b/iu.test(text)) return null;
  const s = clean(text);
  if ((field === 'quote_customer' || field === 'quote_article') && commercialMessage(s)) return null;
  if (field === 'quote_customer' || (field === 'amend' && /^a nome /iu.test(s))) {
    const name = customer(s);
    return name && !/\b(?:quanto|come|mostra|domani|imposta|ordina|salva|piano|cambia|magazzino|grazie)\b/iu.test(name)
      ? buildCommercial({ ...frame, customer: name }) : null;
  }
  if (field === 'quote_article') {
    const item = article(s, ctx.catalog);
    return item && (item.recipeId || frame.quote) ? buildCommercial({ ...frame, items: [item] }) : null;
  }
  if (field === 'quote_day' || field === 'amend') {
    const when = dayAndTime(s, ctx.today);
    if (when && !when.rest && (when.date || when.time)) return buildCommercial({ ...frame, date: when.date ?? frame.date, time: when.time ?? frame.time });
  }
  if (field === 'quote_total' || field === 'amend') {
    const amounts = prices(s, frame.quote, true);
    if (!amounts || amounts.rest || (!amounts.total && amounts.deposit == null)) return null;
    if (frame.items.length > 1 && (amounts.total || (amounts.deposit ?? 0) > frame.total!)) return null;
    const total = amounts.total && amounts.kind === 'unit' && frame.items.length === 1 ? amounts.total * frame.items[0].quantity : amounts.total;
    return buildCommercial({ ...frame, total: total ?? frame.total, deposit: amounts.deposit ?? frame.deposit });
  }
  return null;
}

function quoteTarget(raw: string): Record<string, unknown> | null {
  const s = clean(raw);
  if (uuid.test(s)) return { id: s.toLowerCase() };
  const n = /^(?:(?:numero|n\.?|#|P-)\s*)?(\d{1,9})$/iu.exec(s);
  if (n && Number(n[1])) return { number: Number(n[1]) };
  const name = customer(s);
  return name ? { customerName: name } : null;
}

function payments(text: string, ctx: InterpretContext): Outcome {
  const byId = /^saldo prenotazione (.+)$/iu.exec(text);
  if (byId && uuid.test(byId[1])) return read('bookings.balance', { orderId: byId[1].toLowerCase() });
  const when = dayAndTime(text, ctx.today);
  if (!when || when.time) return explain('Indica il giorno di ritiro e il nome del cliente. Per gli omonimi scegli la prenotazione dal riepilogo.');
  const s = when.rest;
  const day = when.date ? { date: when.date } : {};
  const plan = /^aggiorna (?:il )?piano per (?:la )?prenotazione (.+)$/iu.exec(s);
  if (plan && customer(plan[1])) return direct('bookings.plan', { customerName: customer(plan[1]), ...day });
  const command = /^(?:registra|segna|annota|ho incassato|ho ricevuto)\s+(?:un |l['’] ?|il )?(acconto|caparra|saldo|rimborso)(?:\s+(?:di )?((?:€\s*)?\d+(?:[.,]\d+)?\s*(?:€|eur|euro)?))?\s+(?:a nome(?: di)?|di|da|per)\s+(.+)$/iu.exec(s);
  if (command) {
    const name = customer(command[3]);
    const amount = command[2] ? cents(command[2]) : null;
    const kind = fold(command[1]) === 'saldo' ? 'balance' : fold(command[1]) === 'rimborso' ? 'refund' : 'deposit';
    if (!name || (!amount && (kind !== 'balance' || command[2]))) return explain(paymentHint);
    return direct('bookings.payment', { customerName: name, kind, ...(amount ? { amount: amount / 100 } : {}), ...day });
  }
  if (/^(?:registra|segna|annota|ho incassato|ho ricevuto|aggiorna)\b/iu.test(s)) return explain(paymentHint);
  if (/^(?:(?:quali )?clienti devono|chi deve) (?:ancora )?(?:versare|pagare) (?:l['’] ?|un )?(?:acconto|caparra)$/iu.test(s)) {
    return read('bookings.balance', { depositsOnly: true, ...day });
  }
  const list = /^(?:quanto (?:resta da|devo(?: ancora)?|c['’]è da|manca da) incassare|(?:saldi|acconti|caparre)(?: da (?:incassare|versare|pagare))?|chi deve ancora pagare)(?: (?:per |dei |dai |per i |sui )?(?:ritiri|clienti|prenotazioni))?$/iu;
  if (list.test(s)) return read('bookings.balance', {
    date: when.date ?? ctx.defaultDay ?? ctx.today,
    ...(/^acconti|^caparre/iu.test(s) ? { depositsOnly: true } : {}),
    ...(/^chi deve ancora pagare/iu.test(s) ? { unpaidOnly: true } : {}),
  });
  const match = /^(?:(?:mostra(?:mi)?|quanto è|qual è) (?:il |l['’])?)?(?:saldo|acconto|caparra|quanto (?:deve (?:ancora )?pagare|resta da pagare|resta da incassare|devo (?:ancora )?incassare|ha (?:già )?(?:pagato|versato)))(?: (?:della |per la )?prenotazione)?\s+(.+)$/iu.exec(s);
  const name = match && customer(match[1].replace(/^(?:per )?(?:la )?torta di /iu, ''));
  if (name) return read('bookings.balance', { customerName: name, ...day });
  return explain(paymentHint);
}

// Il cliente è già atteso. Né un rinvio né un mancato ritiro sono una
// nuova prenotazione, una consegna al magazzino o un incasso.
function existingPickup(text: string): Outcome | null {
  const t = fold(text);
  if (!/\b(?:torta|ritir\w*|acconto|prenotazione|saldo)\b/u.test(t)) return null;
  const review = /\b(?:non (?:si e presentat[oa]|e venut[oa]|e passat[oa]|ha ritirato)|mancato ritiro|rimast[oa] qui|rimane qui|rimasto in sospeso|rinvia\w*|sposta\w*|invece di oggi|in ritardo|fa tardi|risulta ancora pronta|gia passat[oa] a (?:prendere|ritirare)|ha gia ritirato|quanto (?:mi )?deve ancora|ripassa domani|torta (?:pronta )?consegnata|consegnato la torta|gia confermata|torta prenotata)\b/u.test(t);
  if (!review) return null;
  const named = /\b(?:torta(?: pronta| già confermata| prenotata)?|ritiro|prenotazione|saldo) di ([\p{L}.'’ -]+?)(?=,|[.?!]|$| (?:è|risulta|rimane|rimasta|non|per|va|alle|domani)(?:\s|$))/iu.exec(text)
    ?? /^([\p{L}.'’ -]+?) (?:non |ritira |fa tardi|ha lasciato|ha già ritirato|è (?:già )?passat[ao])/iu.exec(text)
    ?? /\b(?:torta pronta|acconto) a ([\p{L}.'’ -]+?)(?=,|[.?!]|$)/iu.exec(text);
  const name = named && customer(named[1]);
  return name ? read('bookings.balance', { customerName: name, reviewOnly: true })
    : explain('Il ritiro e i pagamenti restano invariati. Apri Prenotazioni nel sito e cerca il cliente, oppure chiedimi «Saldo di» seguito dal nome.');
}

/** Opera prima della separazione delle frasi. Il dato monetario resta associato al suo cliente. */
export function commercialIntent(raw: string, ctx: InterpretContext): Outcome | null {
  const text = clean(raw);
  const t = fold(text);
  // Si cambia solo l'ora di un ritiro già aperto. Il giorno identifica il ritiro, non si sposta.
  const move = /^(?:sposta|posticipa|anticipa)\s+(?:la prenotazione|il ritiro) (?:di|per) (.+)$/iu.exec(text);
  if (move && !raw.includes('?') && /\b(?:alle|ore|per le)\s+\d/iu.test(text)) {
    const when = dayAndTime(move[1].replace(/\bdi (?=oggi\b|domani\b|dopodomani\b)/giu, ''), ctx.today);
    const name = when && customer(when.rest);
    if (!when?.time || !name) return explain('Indica nome e nuovo orario, ad esempio «Sposta il ritiro di Maria Bruni alle 18 di oggi».');
    return direct('bookings.reschedule', { customerName: name, time: when.time, ...(when.date ? { date: when.date } : {}) });
  }
  const pickup = existingPickup(text);
  if (pickup) return pickup;
  if (!commercialMessage(raw)) return null;
  if (/\bsaldo\b/u.test(t) && ctx.catalog.ingredients.some(i => t.includes(fold(i.name)))
      && !/\b(?:client\w*|pag\w*|ritir\w*|prenot\w*|incass\w*|accont\w*|preventiv\w*|euro)\b/u.test(t)) return null;
  if (/\b(?:magazzino|scorte|giacenz\w*|fornitor\w*|cassetto|fattur\w*|bonific\w*|ddt)\b/u.test(t) && !/\b(?:preventiv\w*|prenot\w*)\b/u.test(t)) return null;
  if (/\b(?:non|se|forse|potrei|esempio|dovrei|ricorda\w*|ipotizza\w*|simula\w*|oppure|circa|annulla|inaudibile|illeggibile)\b/u.test(t) ||
      /[−–+]|-\s*\d/u.test(raw.replace(/\b(?:\d{4}-\d\d-\d\d|p-\d+|[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12})\b/giu, ''))) {
    return explain('Non ho registrato nulla. Indica una sola operazione e gli importi esatti.');
  }
  const question = raw.includes('?');
  const quote = /\bpreventiv[oi]\b/u.test(t);
  if (!quote && !/^prenota\b/u.test(t)) {
    if (question && /^(?:registra|segna|annota|ho incassato|ho ricevuto|aggiorna)\b/u.test(t)) return explain(paymentHint);
    return payments(text, ctx);
  }
  const decide = /^(accetta|conferma|rifiuta|declina)\s+(?:il )?preventivo\s+(.+)$/iu.exec(text);
  if (decide && !question) {
    const target = quoteTarget(decide[2]);
    if (target) return direct('quotes.decide', { ...target, accept: /^(accetta|conferma)$/iu.test(decide[1]) });
    return explain('Quale preventivo? Indica il numero, ad esempio «Accetta preventivo 42».');
  }
  // Apri il preventivo esistente. Una modifica non deve mai creare una seconda bozza.
  const existing = /\bpreventivo (?:di|per|a nome(?: di)?) ([\p{L}.'’ -]+?)(?=,|$| (?:porta|modifica|cambia|è|e ancora|da \d|a \d))/iu.exec(text);
  if (existing && (question || /\b(?:modifica|aggiorna|cambia|porta|mostri|vedere)\b/u.test(t))) {
    const name = customer(existing[1]);
    if (name) return read('quotes.query', { customerName: name,
      ...(/\b(?:modifica|aggiorna|cambia|porta)\b/u.test(t) ? { reviewOnly: true } : {}) });
  }
  const lookup = /^(?:(?:mostra(?:mi)?|mi mostri|vedi|cerca|elenca|quali sono|quali|vediamo) (?:i |il )?)?preventiv[oi](?: (.+))?$/iu.exec(text);
  if (lookup) {
    const rest = lookup[1] ?? '';
    if (!rest || /^(?:aperti|in bozza|da confermare|in attesa|ho)$/iu.test(rest)) return read('quotes.query', { open: true });
    if (/^(?:tutti|recenti)$/iu.test(rest)) return read('quotes.query');
    const target = quoteTarget(rest);
    if (target && (!('customerName' in target) || /^(di |per |a nome )/iu.test(rest))) return read('quotes.query', target);
  }
  if (question) return explain(quote ? quoteHint : paymentHint);
  const start = quote ? /^(?:(?:crea|prepara|fammi|fai|salva|nuovo)\s+(?:un |il )?)?preventivo\b/iu : /^prenota\b/iu;
  if (start.test(text)) return create(clean(text.replace(start, '')), quote, ctx);
  return explain(quoteHint);
}
