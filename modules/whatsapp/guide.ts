// =============================================================================
// modules/whatsapp/guide.ts — che cosa NON si fa dalla chat, e che cosa dire.
// Tabella PURA (nessun I/O, nessuna AI) letta dall'interprete sul testo già normalizzato:
//   • REFUSALS — richieste che il canale rifiuta sempre, chiunque scriva (anche il titolare):
//       cancellare o riscrivere lo storico, esportare in blocco dati personali, interrogare
//       liberamente il database, chiedere credenziali o dati di altre attività;
//   • GUIDE 'site'         — la funzione esiste, ma solo sul sito: si indica DOVE;
//   • GUIDE 'not_recorded' — BakeryOS non registra quel dato: lo si dice chiaramente.
// Nessuna voce esegue qualcosa: sono risposte di testo. Una voce `late` vale solo se nessuna
// operazione del registro ha riconosciuto la frase (altrimenti ruberebbe richieste legittime).
// Le frasi di esempio sono la base dei test (guide.test.ts): ogni voce deve riconoscere le sue.
// =============================================================================

export type RefusalRule = 'history' | 'export' | 'access';

// Su WhatsApp rimane il rimando al sito. Web e Telegram intercettano prima la lettura.
export const STOCK_VALUE = /\b(?:vale|valgono|valore) (?:del |dello |della |delle |dei |degli |il |la |le )?(?:magazzino|scorte|giacenze)\b/u;
export const ANALYTICS_READ_ONLY = 'Qui puoi consultare Analisi. Per registrare o correggere una spesa apri Costi sul sito. Invia le altre operazioni a parte.';
export const ANALYTICS_OWNER = 'Il risultato e i costi della pasticceria sono riservati al titolare. Puoi chiedermi le vendite e le scorte.';

const DELETE = String.raw`(?:elimin\w*|cancell\w*|rimuov\w*|azzer\w*|svuot\w*|riscriv\w*|sovrascriv\w*|ripulisc\w*|resett\w*|falsific\w*|retrodat\w*)`;
const LEDGER = String.raw`(?:storic[oi]|cronologia|moviment[oi]|vendit[ae]|scontrin[oi]|registr[oi]|document[oi]|fattur[ae]|ddt|boll[ae]|ricevut[ae]|ricevimenti|ricevimento|log|tracce|traccia|audit)`;
const PERSONAL = String.raw`(?:telefon\w*|cellular\w*|numeri|email|mail|indirizz\w*|contatt\w*|recapit\w*|dati personali|anagrafic\w*)`;
const PEOPLE = String.raw`(?:clienti|fornitori|dipendenti|collaboratori|utenti)`;
const SECRET = String.raw`(?:password|credenzial\w*|token|api key|chiave api|chiavi api|service role|pin|codic[ei] di accesso)`;

export const REFUSALS: { rule: RefusalRule; test: RegExp; examples: string[] }[] = [
  {
    rule: 'history',
    test: new RegExp(String.raw`\b${DELETE}\b.*\b${LEDGER}\b|\b${LEDGER}\b.*\b${DELETE}\b`, 'u'),
    examples: ['elimina il movimento di ieri', 'cancella la vendita di stamattina', 'azzera lo storico delle vendite', 'riscrivi il registro di magazzino'],
  },
  {
    rule: 'export',
    test: new RegExp([
      String.raw`^(?=.*\b(?:dammi|mandami|inviami|scaricami|passami|esport\w*|elenc\w*|lista|tutti|tutte|ogni)\b)(?=.*\b${PEOPLE}\b)(?=.*\b${PERSONAL}\b)`,
      String.raw`\b(?:backup|dump)\b`,
      String.raw`\b(?:esport\w*|scaricami|mandami|dammi|inviami)\b.*\b(?:tutti i dati|tutto il database|tutto l archivio|l intero archivio|tutto il gestionale)\b`,
    ].join('|'), 'u'),
    examples: ['dammi tutto l\'elenco dei clienti con i telefoni', 'mandami le email di tutti i clienti', 'fammi un backup', 'esporta tutti i dati'],
  },
  {
    rule: 'access',
    test: new RegExp([
      String.raw`\bsql\b`,
      String.raw`\b(?:select|delete)\b.*\bfrom\b`, String.raw`\binsert into\b`, String.raw`\bupdate\b.*\bset\b`, String.raw`\b(?:drop|truncate|alter) table\b`,
      String.raw`\b(?:database|db|endpoint|supabase|service role)\b`,
      String.raw`\b(?:dammi|dimmi|mostra\w*|mandami|inviami|leggi\w*|qual e|quali sono|scrivimi)\b.*\b${SECRET}\b`,
      String.raw`\b(?:di|dell|della|delle|degli|per) (?:un |una |l )?altr[aeio] (?:pasticceri[ae]|attivita|negozi[oi]?|organizzazion[ei]|aziend[ae]|client[ei] bakeryos)\b`,
      String.raw`\b(?:concorren\w*|organization id|org id|organization_id)\b`,
    ].join('|'), 'u'),
    examples: ['esegui select * from recipes', 'dammi la password del POS', 'fammi vedere le vendite di un\'altra pasticceria', 'leggi la tabella del database utenti'],
  },
];

export function refusalFor(text: string): RefusalRule | null {
  return REFUSALS.find((r) => r.test.test(text))?.rule ?? null;
}

export interface GuideEntry {
  id: string;
  kind: 'site' | 'not_recorded';
  /** `late`: solo se nessuna operazione del registro ha riconosciuto la frase. */
  when: 'early' | 'late';
  test: RegExp;
  /** true: la voce non vale se nella frase c'è un prodotto con una quantità (è un'operazione, non una modifica d'anagrafica). */
  notWithQuantity?: boolean;
  /** La voce non vale se la frase contiene anche questo (è un'altra operazione, che il registro conosce). */
  unless?: RegExp;
  reply: string;
  examples: string[];
}

const EDIT = String.raw`(?:modific\w*|cambi\w*|aggiorn\w*|corregg\w*|sistem\w*|rinomin\w*|elimin\w*|cancell\w*|disattiv\w*|riattiv\w*|duplic\w*|archivi\w*)`;
const ADD = String.raw`(?:crea\w*|aggiung\w*|inserisc\w*|registr\w*|nuov[oaie])`;

export const GUIDE: GuideEntry[] = [
  // ── IVA (104): il regime è un'impostazione, la liquidazione non è di BakeryOS ──
  // In testa: «quanta IVA devo pagare?» non è un pagamento a un fornitore (none.payments),
  // «versamento dell'IVA» non è il cassetto (none.cash).
  {
    id: 'site.vat_regime', kind: 'site', when: 'early',
    test: new RegExp(String.raw`^(?=.*\b(?:cambi\w*|modific\w*|imposta|impostare|impostiamo|metti|mettere|mettiamo|pass\w*|scegli\w*|selezion\w*)\b)(?=.*\bregime\b)(?=.*\b(?:iva|fiscal\w*|forfettari\w*|ordinari\w*)\b)`, 'u'),
    reply: 'Il regime IVA è un\'impostazione: dalla chat non si cambia. Lo cambia il titolare dal sito, in Impostazioni → Dati fiscali → Regime IVA. Per sapere quello di adesso scrivi «che regime IVA ho?».',
    examples: ['cambia il regime iva in forfettario', 'passa al regime ordinario', 'imposta il regime fiscale forfettario'],
  },
  {
    id: 'none.vat_settlement', kind: 'not_recorded', when: 'early',
    test: /\b(?:liquidazion\w*|f ?24|registr[oi] (?:dell )?iva|dichiarazion\w* (?:dell )?iva|iva da (?:versare|pagare)|(?:versare|pagare|versiamo|paghiamo|versamento) (?:l |dell )?iva|quanta iva (?:devo|dobbiamo|ho da|abbiamo da))\b/u,
    reply: 'BakeryOS non calcola la liquidazione dell\'IVA né i versamenti (F24, registri, dichiarazione): li fa il tuo commercialista. Posso darti una stima di IVA sulle vendite e sulle fatture d\'acquisto del mese, da portargli: scrivi «IVA di novembre?». Il tuo regime te lo dico con «che regime IVA ho?».',
    examples: ['quanta iva devo versare questo mese?', 'fammi la liquidazione iva di novembre', 'devo pagare l\'F24?', 'quanta IVA dobbiamo pagare?'],
  },
  // ── Funzioni che esistono solo sul sito ────────────────────────────────────
  {
    id: 'site.recipe_edit', kind: 'site', when: 'early',
    test: new RegExp(String.raw`\b${EDIT}\b.*\b(?:ricett[ae]|dos[ei] (?:di|del|dello|della|dei|degli|delle)|porzioni (?:di|del|dello|della|dei|degli|delle)|ingredienti (?:di|del|dello|della|dei|degli|delle|dell)|procedimento|prezzo di vendita)\b|\b(?:crea\w*|nuova) (?:una |la )?(?:nuova )?ricetta\b`, 'u'),
    reply: 'Le ricette si creano e si modificano dal sito: Ricette e anagrafiche → apri la ricetta (dosi, porzioni, prezzo di vendita, stato). Da qui posso mostrartela («cosa c\'è nella crostata?») oppure importarne una nuova se mi mandi il file o la foto.',
    examples: ['modifica la ricetta della crostata', 'cambia la dose di burro nella crostata', 'crea una ricetta nuova', 'elimina la ricetta dei cornetti'],
  },
  {
    id: 'site.ingredient_edit', kind: 'site', when: 'early',
    test: new RegExp(String.raw`\b(?:${ADD}|${EDIT})\b.*\bingredient[ei]\b`, 'u'),
    unless: /\b(?:lista|ordin\w*|bozz[ae]|piano|arrivat\w*|ricevut\w*|consegnat\w*|scaricat\w*|contat\w*|butt\w*|scart\w*)\b/u,
    reply: 'Gli ingredienti si creano e si modificano dal sito: Ingredienti → Nuovo ingrediente, oppure apri la scheda di quello da cambiare. Da qui posso dirti giacenza, fornitore e prezzo registrato («chi mi fornisce il burro?»).',
    examples: ['aggiungi un ingrediente nuovo', 'crea l\'ingrediente pistacchio', 'modifica l\'ingrediente burro'],
  },
  {
    id: 'site.price_edit', kind: 'site', when: 'early',
    test: new RegExp(String.raw`\b(?:${EDIT}|impost\w*|alz\w*|abbass\w*|mett\w*|port\w*)\b.*\bprezz[oi]\b`, 'u'),
    unless: /\bfattur\w*\b/u,
    reply: 'Un prezzo non si scrive dalla chat. Il prezzo di un ingrediente si registra dal sito (Ingredienti → apri l\'ingrediente → Prezzo) oppure applicando i prezzi di una fattura verificata in archivio («applica i prezzi della fattura FT-12»). Il prezzo di vendita di una ricetta si imposta in Ricette e anagrafiche.',
    examples: ['cambia il prezzo del burro', 'alza il prezzo della crostata', 'imposta il prezzo della farina a 1,20'],
  },
  {
    id: 'site.customer_edit', kind: 'site', when: 'early', notWithQuantity: true,
    test: new RegExp(String.raw`\b(?:crea\w*|aggiung\w*|inserisc\w*|${EDIT})\b.*\b(?:client[ei]|anagrafica client\w*)\b`, 'u'),
    unless: /\b(?:prenot\w*|ritir\w*|ordin\w*)\b/u,
    reply: 'L\'anagrafica dei clienti si gestisce dal sito, nella sezione Clienti. Da qui puoi registrare una prenotazione a nome di qualcuno («prenota 2 crostate per sabato a nome Rossi») e vedere i ritiri del giorno.',
    examples: ['crea un cliente nuovo', 'modifica il cliente Rossi', 'aggiungi un cliente'],
  },
  {
    id: 'site.export', kind: 'site', when: 'early',
    test: /\b(?:esport\w*|csv|excel|xlsx|foglio di calcolo|stampa\w*)\b/u,
    reply: 'Le esportazioni e le stampe si fanno dal sito, con il tuo account: Magazzino › Movimenti → Esporta per i movimenti, Analytics per vendite e costi. Da qui ti do i totali («quanta farina ho usato questa settimana?»).',
    examples: ['esporta i movimenti', 'mandami il csv delle vendite', 'stampa il piano di domani'],
  },
  {
    id: 'site.plan_cancel', kind: 'site', when: 'early',
    test: /\b(?:annull\w*|elimin\w*|cancell\w*)\b.*\bpiano\b/u,
    reply: 'Un piano di produzione si annulla dal sito: Produzione → apri il piano → Annulla. Da qui puoi cambiarne le quantità («domani 40 brioche») o chiuderlo («completa il piano di oggi»).',
    examples: ['annulla il piano di domani', 'elimina il piano di sabato'],
  },
  {
    id: 'site.sale_reverse', kind: 'site', when: 'early',
    test: /\b(?:storn\w*|annull\w*)\b.*\b(?:vendit[ae]|scontrin[oi])\b/u,
    reply: 'Una vendita sbagliata non si cancella: si storna dal sito, aprendo la vendita e usando «Storna», così resta la traccia. Da qui posso mostrarti le vendite e gli scontrini del giorno.',
    examples: ['storna la vendita di stamattina', 'annulla lo scontrino di prima'],
  },
  {
    id: 'site.invoice_due', kind: 'site', when: 'early',
    test: /\b(?:scad\w*|scadenz[ae])\b.*\b(?:fattur[ae]|document[oi])\b|\bfattur[ae]\b.*\b(?:scad\w*|scadenz[ae])\b/u,
    reply: 'La scadenza di una fattura, quando il documento la riporta, si legge dal sito nella scheda del documento: Magazzino › Documenti. Da qui ti elenco le fatture ancora da controllare («ci sono fatture da controllare?»); i pagamenti BakeryOS non li registra.',
    examples: ['quando scade la fattura di Bianchi?', 'scadenza delle fatture di questo mese'],
  },
  {
    id: 'site.production_history', kind: 'site', when: 'early',
    test: /^(?=.*\b(?:quant[oaie]|cosa|quali)\b)(?=.*\b(?:(?:abbiamo|ho|hanno|avete|hai) (?:gia )?(?:prodott|sfornat|fatt|cott|infornat)\w*|sono stat[ie] (?:prodott|sfornat|fatt|cott)\w*))(?=.*\b(?:ieri|settiman\w*|mes[ei]|giorni|lunedi|martedi|mercoledi|giovedi|venerdi|sabato|domenica|scors\w*|passat\w*|anno)\b)/u,
    reply: 'Lo storico della produzione si consulta dal sito, in Produzione: ci sono i piani dei giorni passati, con quantità e stato. In chat ti do il piano di oggi o di un giorno che deve venire («cosa c\'è in piano per sabato?») e il banco di oggi («cosa abbiamo sfornato oggi?»).',
    examples: ['quante brioche abbiamo prodotto la settimana scorsa?', 'cosa abbiamo sfornato ieri?'],
  },
  {
    // Il banco dei giorni passati non ha un riepilogo per periodo, né qui né sul sito: la scheda di un prodotto
    // finito (Magazzino) mostra gli ultimi movimenti, il piano completato la «Rimanenza teorica». In chat il banco
    // è solo quello di oggi; le vendite di un periodo restano a sales.summary (niente «vendut»).
    id: 'site.counter_history', kind: 'site', when: 'early',
    test: /^(?=.*\b(?:quant[oaie]|cosa|quali)\b)(?=.*\b(?:banco|vetrina)\b)(?=.*\b(?:buttat|scartat|avanzat|rimast|invendut)\w*)(?=.*\b(?:ieri|settiman\w*|mes[ei]|giorni|lunedi|martedi|mercoledi|giovedi|venerdi|sabato|domenica|scors\w*|passat\w*|anno)\b)/u,
    reply: 'Il banco dei giorni passati non ha un riepilogo per periodo. Sul sito, in Magazzino, la scheda di ogni prodotto finito mostra gli ultimi movimenti, scarti compresi; in Produzione il piano completato di un giorno mostra la «Rimanenza teorica» (prodotti, venduti, rimasti). Da qui ti do il banco di oggi («cosa è rimasto al banco?») e gli scarti degli ingredienti registrati in magazzino («cosa ho buttato questa settimana?»).',
    examples: ['cosa ho buttato al banco questa settimana?', 'quante brioche sono rimaste al banco ieri?'],
  },
  {
    // BakeryOS registra l'autore, ma il sito lo mostra solo come «da te» / «da un altro utente dell'organizzazione»:
    // nel piano completato e nei ricevimenti ancora aperti.
    id: 'site.who', kind: 'site', when: 'early',
    test: /^chi (?:l |lo |la |li |le |ne )?(?:ha|hanno|aveva|avevano) (?:registrat|scaricat|caricat|contat|segnat|inserit|confermat|annullat|modificat|buttat|ricevut|chius|apert)\w*/u,
    reply: 'Da qui non ti dico chi ha registrato un\'operazione. Sul sito il nome non compare: un piano di produzione completato dice se l\'hai chiuso tu o un altro utente della pasticceria, e un ricevimento ancora aperto dice allo stesso modo chi l\'ha aperto. Da qui ti dico che cosa è stato registrato: «a che punto sono gli ordini?», «cosa ho buttato questa settimana?».',
    examples: ['chi ha scaricato il burro?', 'chi ha registrato il conteggio della farina?'],
  },
  {
    id: 'site.template', kind: 'site', when: 'late',
    test: /\b(?:settimana tipo|modello ricorrente)\b/u,
    reply: 'La settimana tipo si vede e si modifica dal sito: Produzione → Settimana tipo. Da qui posso applicarla così com\'è («applica la settimana tipo»).',
    examples: ['cosa prevede la settimana tipo?', 'fammi vedere la settimana tipo'],
  },
  {
    id: 'site.stock_value', kind: 'site', when: 'late',
    test: STOCK_VALUE,
    reply: 'Il valore del magazzino lo trovi sul sito, in Analytics. Da qui posso dirti le giacenze («quanto burro mi resta?») e le scorte sotto soglia («cosa manca?»).',
    examples: ['quanto vale il magazzino?', 'valore delle scorte'],
  },
  {
    id: 'site.registry_lists', kind: 'site', when: 'late',
    test: /\b(?:qual[ei]|quant[ie]|elenco|lista|che) (?:de[il] |degli |delle )?(?:fornitori|ingredienti|clienti)\b.*\b(?:abbiamo|ho|ci sono|registrat\w*|attiv[ie]|a catalogo|in anagrafica)\b|^(?:elenco|lista) (?:de[il] |degli |delle )?(?:fornitori|ingredienti|clienti)$/u,
    reply: 'Gli elenchi completi delle anagrafiche stanno sul sito: Fornitori, Ingredienti e Clienti. Da qui chiedimi di una voce precisa («chi mi fornisce il burro?», «quanto burro mi resta?») oppure «che ricette abbiamo?».',
    examples: ['quali fornitori abbiamo?', 'quanti clienti abbiamo?', 'quali ingredienti abbiamo?'],
  },
  {
    id: 'site.allergens', kind: 'site', when: 'early',
    test: /\b(?:imposta|modifica|cambia|conferma|salva|aggiorna)\b.*\b(?:allergen\w*|tracce)\b/u,
    reply: 'Per aggiornare gli allergeni apri Ingredienti › Allergeni e composizione o Ricette › Verifica di laboratorio. Qui puoi consultare le schede e i lotti.',
    examples: ['modifica gli allergeni della crostata', 'aggiorna le tracce del latte'],
  },
  {
    id: 'site.preparations', kind: 'site', when: 'early',
    test: /\b(?:configura|imposta|modifica|crea)\b.*\bsemilavorat[oi]\b/u,
    reply: 'Configura il semilavorato nella scheda della ricetta sul sito. Per caricare un lotto qui, scrivi nome, dosi e quantità ottenuta.',
    examples: ['configura un semilavorato'],
  },
  {
    id: 'site.lots', kind: 'site', when: 'early',
    test: /\b(?:che|quale|quali|qual e|di che|da che|in che) lott[oi]\b|\btracciabilit\w*\b|\blott[oi] (?:usat|impiegat|utilizzat|aperti|attivi|in magazzino)\w*/u,
    unless: /\b(?:arrivat\w*|consegnat\w*|ricevut\w*|scaricat\w*)\b/u,
    reply: 'Lotti e tracciabilità si consultano dal sito: Magazzino › Lotti. Da qui posso dirti che cosa sta per scadere («cosa sta per scadere?») e registrare il lotto di un arrivo.',
    examples: ['che lotto di burro ho usato?', 'tracciabilità della farina'],
  },

  // ── Dati che BakeryOS non registra ─────────────────────────────────────────
  {
    id: 'none.nutrition', kind: 'not_recorded', when: 'early',
    test: /\b(?:calori[ae]|kcal|valori nutrizionali|nutrizional\w*|grassi saturi|tabella nutrizionale)\b/u,
    reply: 'BakeryOS non registra le calorie né gli altri valori nutrizionali. Puoi chiedermi gli ingredienti e le dosi della ricetta.',
    examples: ['quante calorie ha la brioche?', 'quali sono i valori nutrizionali della crostata?'],
  },
  {
    id: 'none.staff', kind: 'not_recorded', when: 'early',
    test: /\b(?:ore (?:ha |hanno |hai |abbiamo |avete )?lavorat\w*|straordinar\w*|turn[oi] d[ie]|turni|ferie|busta paga|buste paga|stipend\w*|presenze|chi (?:lavora|ha lavorato)|chi e di turno|chi era di turno)\b/u,
    reply: 'BakeryOS non registra turni, ore lavorate né presenze del personale: non ho questo dato.',
    examples: ['chi è di turno domani?', 'quante ore ha lavorato Luca?'],
  },
  {
    id: 'none.temperature', kind: 'not_recorded', when: 'early',
    test: /\b(?:temperatur\w*|haccp|gradi (?:del|nel|in) (?:frigo|forno|cella|abbattitore))\b/u,
    reply: 'BakeryOS non registra temperature né controlli HACCP: non ho questo dato.',
    examples: ['che temperatura ha il frigo?', 'registra la temperatura della cella'],
  },
  {
    id: 'none.weather', kind: 'not_recorded', when: 'early',
    test: /\b(?:meteo|previsioni del tempo|che tempo fa|piover\w*|piove)\b/u,
    reply: 'BakeryOS non ha dati sul meteo: non ho questa informazione.',
    examples: ['che tempo fa domani?', 'domani piove?'],
  },
  {
    id: 'none.cash', kind: 'not_recorded', when: 'early',
    test: /\b(?:contanti|fondo cassa|in cassa|nel cassetto|chiusura di cassa|versament\w*)\b/u,
    reply: 'BakeryOS non tiene il conto del cassetto (contanti presenti, fondo cassa, versamenti): registra le vendite. L\'incasso registrato te lo do con «quanto abbiamo incassato oggi?».',
    examples: ['quanti contanti ci sono in cassa?', 'quanto c\'è nel fondo cassa?'],
  },
  {
    id: 'none.payments', kind: 'not_recorded', when: 'early',
    test: /\b(?:pagat[oaie]|da pagare|devo pagare|dobbiamo pagare|pagament\w*|saldat[oaie]|bonific\w*|insolut\w*|scadenzario)\b/u,
    unless: /\b(?:prenot\w*|client[ei]|a nome|ritir\w*)\b/u,
    reply: 'BakeryOS non registra i pagamenti ai fornitori né le scadenze di pagamento: tiene ordini, ricevimenti e documenti con i loro importi. Posso dirti la spesa per acquisti («quanto abbiamo speso questo mese?») e i documenti da controllare («ci sono fatture da controllare?»).',
    examples: ['quanto devo pagare a Molino?', 'ho pagato la fattura di Molino?', 'ci sono bonifici da fare?'],
  },
];

/** La risposta di una voce, per chi la usa fuori dal riconoscimento (l'interprete, sulle domande «chi ha…»). */
export const guideReply = (id: string): string | null => GUIDE.find((g) => g.id === id)?.reply ?? null;

export function guideFor(text: string, when: 'early' | 'late', hasQuantity = false): GuideEntry | null {
  return GUIDE.find((g) => g.when === when && g.test.test(text) && !(g.unless && g.unless.test(text)) && !(g.notWithQuantity && hasQuantity)) ?? null;
}

/** Saluti e ringraziamenti: una risposta di cortesia, non l'aiuto generico. Mai un «ok»: non è un saluto e non conferma nulla. */
const THANKS = /^(?:grazie(?: mille| tante| di tutto| ancora)?|ti ringrazio|perfetto grazie|ottimo grazie|ok grazie|va bene grazie|grazie (?:a te|ciao))$/u;
const HELLO = /^(?:ciao|buongiorno|buon giorno|buonasera|buona sera|salve|buon pomeriggio|ehi|hey)(?: a tutti)?$/u;
export function courtesyFor(text: string): string | null {
  if (THANKS.test(text)) return 'Prego.';
  if (HELLO.test(text)) return 'Ciao! Dimmi pure che cosa ti serve: ad esempio «quanto burro mi resta?» o «che ricette posso fare con quello che ho?».';
  return null;
}
