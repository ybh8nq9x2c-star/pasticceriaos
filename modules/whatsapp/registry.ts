// =============================================================================
// modules/whatsapp/registry.ts — REGISTRO ESPLICITO delle azioni ammesse da
// WhatsApp. È l'unica porta: un actionId che non è qui non si esegue, qualunque
// cosa dica il messaggio, un vecchio pulsante o una proposta alterata.
//
// Non esistono (e non devono esistere) voci per:
//   • fornitori: creare, modificare, disattivare, collegare — neppure
//     indirettamente (import DDT, «crea prodotto dalla riga», ordini). Dal 094 un
//     DDT può far nascere PRODOTTI a catalogo, mai un fornitore: se il fornitore
//     del documento non è in anagrafica il lavoro resta in attesa (dal 100 come
//     pratica, che l'app completa con «Aggiungi fornitore»). Scegliere QUALE
//     fornitore esistente ha consegnato un DDT non è scrivere il fornitore;
//   • impostazioni: ruoli e permessi, dati dell'organizzazione, integrazioni,
//     credenziali, POS, notifiche, soglie minime, listini, settimana tipo,
//     collegamento WhatsApp stesso.
// Il database applica gli stessi divieti al canale (088: P0260 / P0261), così
// anche un percorso indiretto dentro una RPC viene fermato.
// =============================================================================
import { createHash } from 'node:crypto';
import { ZodError } from 'zod';
import { BusinessRuleError } from '@/lib/errors';
import { currentChannelStore } from '@/lib/supabase/channel-context';
import { requireSession } from '@/modules/identity/service';
import { ANALYTICS_OWNER } from './guide';
import { telegramReport, telegramSales } from './handlers/telegram-report';
import { telegramProduction, telegramQuotes, telegramStockDelta } from './handlers/telegram-activity';
import { purchaseHistory } from './handlers/purchase-history';
import { periodResult, productionNeed, stockValue } from './handlers/analytics';
import type { Action, ActionContext, PreviewResult, ReadAction, ReadAnswer, Receipt, WriteAction } from './contract';
import { reasonOf } from './errors';
import { preparations, makePreparation } from './handlers/preparations';
import { allergens } from './handlers/allergens';
import * as production from './handlers/production';
import * as orders from './handlers/orders';
import { orderFromPlan } from './handlers/plan-orders';
import { placeShared } from './handlers/shared-orders';
import { prepareShared } from './handlers/prepare-shared';
import * as receipts from './handlers/receipts';
import * as receiving from './handlers/receiving';
import * as practice from './handlers/practice';
import * as documents from './handlers/documents';
import { confirmVat, invoiceSteps } from './handlers/invoice';
import * as inventory from './handlers/inventory';
import * as counter from './handlers/counter';
import * as bookings from './handlers/bookings';
import * as quotes from './handlers/quotes';
import * as recipes from './handlers/recipes';
import * as salesReads from './handlers/sales';
import * as insights from './handlers/insights';
import { coverage } from './handlers/coverage';
import { planCheck, simulateRead } from './handlers/simulation';
import { ovenAvailability, ovenCheckRead, ovenSave } from './handlers/oven';
import { ingredientInfo, movements, recipeMargin, recipeView } from './handlers/lookup';

import { grouped } from './handlers/telegram-groups';
import { receiptReads } from './handlers/telegram-receipts';
import { recipeReads } from './handlers/telegram-recipe';
import { scenarioReads } from './handlers/telegram-scenario';
import { historicalPrice } from './handlers/telegram-history';

const LIST: Action[] = [
  ...recipeReads,
  ...scenarioReads,
  historicalPrice, grouped, ...receiptReads,
  periodResult, productionNeed, stockValue,
  telegramReport, telegramSales, telegramQuotes, telegramProduction, telegramStockDelta, purchaseHistory,
  production.planView, production.requirements, production.planSet, production.planMove, production.quickProduce, production.planComplete, production.applyTemplate,
  // «Ne sono uscite 54 invece di 60»: la sfornata del piano di oggi riconosciuta dai pezzi previsti (stesso servizio).
  production.outputActual, preparations, makePreparation, allergens,
  orders.status, orders.draftCreate, orders.send, orders.cancel, placeShared,
  // «Mancano ingredienti per il piano»: un tocco ordina e invia, un fornitore per ordine.
  orderFromPlan,
  prepareShared, receipts.query, receipts.record, receipts.recordWithoutOrder, receipts.receiveAll, receipts.open, receipts.openFromDocument,
  // 094: DDT → catalogo → ricevimento. Prodotti nuovi solo per un fornitore GIÀ in anagrafica.
  receiving.receiveDocument, receiving.addFromDocument,
  // 100: pratica del DDT da UNA foto. Il fornitore nuovo si aggiunge dall'app (link con i dati letti); dalla chat
  // la pratica si collega solo a un fornitore GIÀ in anagrafica, come la scelta del fornitore di un DDT.
  practice.openPractice, practice.practice,
  documents.query, documents.archiveSource, documents.archiveExisting, documents.match, documents.resolveAnomaly, documents.applyPrices, documents.applyDdtPrices,
  invoiceSteps, confirmVat,
  inventory.stock, inventory.lowStock, inventory.expiring, inventory.count, inventory.waste,
  counter.remaining, counter.wasteFinished, counter.close, counter.sale, counter.today,
  bookings.query, bookings.create, bookings.setStatus, bookings.reschedule,
  quotes.query, quotes.save, quotes.decide, quotes.balance, quotes.payment, quotes.plan,
  // «Ho coperto tutti i ritiri di domani mattina?»: ritiri per fascia contro il piano (sola lettura, con l'offerta
  // della simulazione); una voce di prenotazione senza ricetta si collega solo con la sua conferma.
  bookings.coverageRead, bookings.assignRecipe,
  recipes.importRecipe, recipes.setYield,
  salesReads.summary, salesReads.topProducts, salesReads.dayReceipts,
  // R5: solo letture (costo di una ricetta, spesa del periodo, coda per cause).
  insights.recipeCostChange, insights.purchaseSpend, insights.vatRegime, insights.vatMonthly, insights.decisionCauses,
  // Lettura trasversale ricette × magazzino: quali ricette coprono le giacenze registrate, che cosa manca.
  coverage,
  // «Per domani riesco a fare…?»: simulazione del piano di un giorno; alla conferma salva il piano in bozza
  // (nessun movimento, nessun ordine). Chi è in sola lettura riceve la stessa simulazione senza salvataggio.
  planCheck, simulateRead,
  // «Riesco a consegnare le brioche per le 7:30?»: forno e tempi a ritroso dal ritiro (sola lettura; il forno non
  // si prenota). Un dato mancante si chiede e vale per quella simulazione; salvarlo è un gesto a parte.
  ovenAvailability, ovenCheckRead, ovenSave,
  // Consultazioni trasversali emerse dall'inventario chat ↔ sito: scheda ed elenco ricette, fornitore e
  // prezzo di un ingrediente, movimenti del periodo, margine e classifica dei costi. Solo letture.
  recipeView, ingredientInfo, movements, recipeMargin,
];

export const ACTIONS: ReadonlyMap<string, Action> = new Map(LIST.map((a) => [a.id, a]));

export const FORBIDDEN_REPLY = {
  suppliers: 'Da questa chat non si possono aggiungere nuovi fornitori, neppure indirettamente. L\'anagrafica fornitori si gestisce dall\'app.',
  settings: 'Da questa chat non si possono modificare le impostazioni. Si cambiano dall\'app, nella sezione Impostazioni.',
  history: 'Da qui non si cancella e non si riscrive ciò che è già registrato: vendite, movimenti di magazzino, documenti e storico restano come sono. Un errore si corregge con un\'operazione tracciata: un conteggio per le giacenze («ho contato 8 kg di burro»), lo storno di una vendita dal sito.',
  export: 'Da qui non mando elenchi completi di dati personali (telefoni, email, indirizzi) né copie dell\'archivio, a nessuno. Le esportazioni previste si fanno dal sito, con il proprio account.',
  access: 'Da qui rispondo solo con le operazioni previste e solo sui dati della pasticceria collegata a questa chat: niente interrogazioni libere al database, credenziali o dati di altre attività.',
} as const;

export class ActionRefused extends BusinessRuleError {
  constructor(message: string, public readonly reason: 'unknown_action' | 'role' | 'schema' | 'channel_rule') {
    super(message);
    this.name = 'ActionRefused';
  }
}

export function getAction(actionId: string): Action {
  const action = ACTIONS.get(actionId);
  if (!action) throw new ActionRefused('Questa operazione non è tra quelle eseguibili da WhatsApp.', 'unknown_action');
  return action;
}

function parse<P>(action: Action, payload: unknown): P {
  try {
    return action.schema.parse(payload) as P;
  } catch (error) {
    if (error instanceof ZodError) throw new ActionRefused('I dati della proposta non sono validi: riscrivimi la richiesta.', 'schema');
    throw error;
  }
}

function assertRole(action: Action, role: string): void {
  if (!(action.roles as readonly string[]).includes(role)) {
    if ([periodResult.id,telegramReport.id,telegramQuotes.id,purchaseHistory.id].includes(action.id)) throw new ActionRefused(ANALYTICS_OWNER, 'role');
    throw new ActionRefused(role === 'viewer'
      ? 'Il tuo profilo è in sola lettura: posso risponderti, ma questa operazione non la registro.'
      : 'Con il tuo profilo questa operazione non si può fare.', 'role');
  }
}

/** I divieti del canale applicati dal database: stesso testo dei rifiuti dell'interprete. */
export function channelRule(error: unknown): 'suppliers' | 'settings' | null {
  const code = (error as { pgCode?: string })?.pgCode;
  if (code === 'P0260') return 'suppliers';
  if (code === 'P0261') return 'settings';
  return null;
}

export function userMessage(error: unknown): string {
  const rule = channelRule(error);
  if (rule) return FORBIDDEN_REPLY[rule];
  // Il testo di un guasto del database (colonne, tabelle, rete) non arriva in chat: vedi errors.ts.
  return reasonOf(error);
}

export async function runRead(actionId: string, payload: unknown, role: string, ctx: ActionContext): Promise<string[]> {
  return (await readAnswer(actionId, payload, role, ctx)).lines;
}

/** La consultazione con i passi successivi che propone (pulsanti verso altre azioni del registro). */
export async function readAnswer(actionId: string, payload: unknown, role: string, ctx: ActionContext): Promise<ReadAnswer> {
  const action = getAction(actionId);
  if (action.kind !== 'read') throw new ActionRefused('Questa operazione richiede una conferma.', 'unknown_action');
  assertRole(action, role);
  const parsed = parse(action, payload);
  const analytics = action.id.startsWith('analytics.') || action.id === purchaseHistory.id;
  if (analytics) {
    if ((ctx.channel !== 'web' && ctx.channel !== 'telegram') || currentChannelStore()?.surface !== ctx.channel) {
      throw new ActionRefused('Consulta Analisi dal sito o dalla chat Telegram collegata.', 'channel_rule');
    }
    // Rilettura con la sessione realmente firmata, anche se il ruolo è cambiato durante il messaggio.
    const who = await requireSession();
    if (who.userId !== ctx.userId || who.organizationId !== ctx.organizationId || who.role !== role) {
      throw new ActionRefused('L’accesso è cambiato. Ripeti la domanda.', 'role');
    }
  }
  const out = await (action as ReadAction<unknown>).answer(parsed, ctx, role);
  if (Array.isArray(out)) return { lines: out, offers: [] };
  if (analytics) return { lines: out.lines, offers: [] };
  // Un'offerta porta solo a un'azione del registro: un id sconosciuto non diventa un pulsante.
  return { lines: out.lines, offers: out.offers.filter((o) => ACTIONS.has(o.actionId)), ...(out.ask ? { ask: out.ask } : {}) };
}

export interface Prepared {
  result: PreviewResult<unknown>;
  /** Impronta di ciò che è stato mostrato e dello stato letto: cambia se cambia il gestionale. */
  fingerprint: string | null;
}

export function fingerprintOf(resolved: unknown, state: unknown): string {
  return createHash('sha256').update(JSON.stringify({ resolved, state })).digest('hex');
}

export async function previewWrite(actionId: string, payload: unknown, role: string, ctx: ActionContext): Promise<Prepared> {
  const action = getAction(actionId);
  if (action.kind !== 'write') throw new ActionRefused('Questa è una consultazione: non ha nulla da confermare.', 'unknown_action');
  assertRole(action, role);
  const result = await (action as WriteAction<unknown>).preview(parse(action, payload), ctx);
  return { result, fingerprint: result.kind === 'ready' ? fingerprintOf(result.resolved, result.state) : null };
}

export async function applyWrite(actionId: string, resolved: unknown, role: string, ctx: ActionContext): Promise<Receipt> {
  const action = getAction(actionId);
  if (action.kind !== 'write') throw new ActionRefused('Questa è una consultazione: non ha nulla da confermare.', 'unknown_action');
  assertRole(action, role);
  return (action as WriteAction<unknown>).apply(resolved, ctx);
}
