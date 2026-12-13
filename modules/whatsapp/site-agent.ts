// =============================================================================
// modules/whatsapp/site-agent.ts — l'agente dentro le pagine (ingresso contestuale).
//
// Domande PREDEFINITE, legate al record della pagina (giorno e oggetto li mostra il pannello): nessun testo
// libero, nessuna chiamata AI. Le risposte sono quelle della chat: le consultazioni del registro (`readAnswer`)
// girano con la sessione del sito e il ruolo corrente (RLS e ruoli come in chat); le offerte diventano
// collegamenti a pagine esistenti dell'app, dove la scrittura ha la sua conferma. Nessuna scrittura da qui.
// =============================================================================
import 'server-only';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { formatQuantityFull } from '@/lib/units';
import { orderLineResidual } from '@/modules/goods-receipts/review';
import { getReceipt } from '@/modules/goods-receipts/service';
import { requireSession } from '@/modules/identity/service';
import { getPlan } from '@/modules/production/service';
import { loadCatalog } from './catalog';
import type { ActionContext } from './contract';
import { PLAN_CHECK, SIMULATE, type CheckPayload } from './handlers/simulation';
import { formatDate, romeDay } from './language';
import { readAnswer } from './registry';
import type { AgentAsk, AgentReply } from './site-agent-types';

const uuid = z.string().uuid();
const askSchema = z.discriminatedUnion('question', [
  z.object({ question: z.literal('allergeni.ricetta'), recipeId: uuid }).strict(),
  z.object({ question: z.literal('allergeni.ingrediente'), ingredientProductId: uuid }).strict(),
  z.object({ question: z.literal('ritiri.domani') }).strict(),
  z.object({ question: z.literal('ritiri.oggi') }).strict(),
  z.object({ question: z.literal('piano.manca'), planId: uuid }).strict(),
  z.object({ question: z.literal('ricevimento.ordine'), receiptId: uuid }).strict(),
]);

const nextDay = (iso: string) => new Date(new Date(`${iso}T12:00:00Z`).getTime() + 86_400_000).toISOString().slice(0, 10);
/** I collegamenti della chat (indirizzo pubblico) qui non servono: il pannello ha i suoi, relativi. */
const withoutUrls = (lines: string[]) => lines.filter((l) => !/https?:\/\//u.test(l));

/** La simulazione con quelle quantità, nella pagina «Cosa riesco a produrre» (stato nell'indirizzo). */
function simulaHref(p: CheckPayload): string {
  const r = p.items.map((i) => (i.requestedPieces ? `${i.recipeId}.${i.requestedPieces}p` : `${i.recipeId}.${i.batchCount}b`)).join(',');
  const params = new URLSearchParams({ data: p.planDate, r });
  if (p.existing) params.set('m', p.existing);
  return `/production/simula?${params.toString()}`;
}

async function pickups(date: string, role: string, ctx: ActionContext): Promise<AgentReply> {
  const answer = await readAnswer('bookings.coverage', { date, until: null }, role, ctx);
  const actions: AgentReply['actions'] = [];
  for (const o of answer.offers) {
    // «Simula 1 dose in più»: la stessa simulazione, nella pagina (chi consulta la vede in sola lettura).
    if (o.actionId === PLAN_CHECK || o.actionId === SIMULATE) actions.push({ label: o.label, href: simulaHref(o.payload as CheckPayload) });
  }
  // «È Brioche»: il collegamento della voce si conferma dalla chat; qui la pagina dei ritiri mostra la voce.
  actions.push({ label: date === ctx.today ? 'Apri i ritiri di oggi' : 'Apri i ritiri del giorno', href: `/inventory/ritiri?data=${date}` });
  return { lines: withoutUrls(answer.lines), actions };
}

async function planGaps(planId: string, role: string, ctx: ActionContext): Promise<AgentReply> {
  const plan = await getPlan(planId);
  const open = { label: 'Apri la verifica completa', href: `/production/simula?piano=${plan.id}` };
  if (plan.status !== 'draft') {
    return { lines: [`Il piano di ${formatDate(plan.planDate, ctx.today)} non è più una bozza: la verifica vale per i piani da preparare.`], actions: [] };
  }
  const yields = new Map(ctx.catalog.recipes.map((r) => [r.id, r.piecesPerBatch]));
  const payload: CheckPayload = {
    planDate: plan.planDate, existing: 'replace',
    items: plan.items.map((i) => ({
      recipeId: i.recipeId, recipeName: i.recipeName, batchCount: i.batchCount, requestedPieces: null,
      piecesPerBatch: yields.get(i.recipeId) ?? null, line: `${i.recipeName} · ${formatQuantityFull(i.batchCount)} ${i.batchCount === 1 ? 'dose' : 'dosi'}`,
    })),
  };
  // Stessa simulazione della chat in sola lettura (registro: production.simulate), con le righe del piano.
  const answer = await readAnswer(SIMULATE, payload, role, ctx);
  const lines = answer.lines.filter((l) => role === 'viewer' || !/^Il tuo profilo è in sola lettura/u.test(l));
  return { lines: withoutUrls(lines), actions: [open] };
}

async function orderCompare(receiptId: string): Promise<AgentReply> {
  const receipt = await getReceipt(receiptId);
  const href = `/receipts/${receipt.id}`;
  if (!receipt.purchaseOrderId) {
    return { lines: ['Questo ricevimento non è collegato a un ordine: le righe vengono dal DDT o sono scritte a mano, non c\'è un ordinato da confrontare.'], actions: [] };
  }
  const q = (n: number, unit: string) => `${formatQuantityFull(n)} ${unit}`;
  const lines: string[] = [];
  let open = 0;
  for (const ol of Object.values(receipt.orderLines)) {
    const group = receipt.lines.filter((l) => l.orderLineItemId === ol.id);
    const name = group[0] ? (group[0].productName ?? group[0].rawProductName) : 'Riga d’ordine';
    const res = orderLineResidual(ol, group);
    if (!res) { lines.push(`• ${name}: unità diverse fra ordine e ricevimento, il confronto va fatto a mano.`); open++; continue; }
    const arrived = res.alreadyArrived + res.inDraft;
    if (res.stillToReceive > 0) open++;
    lines.push(`• ${name}: ordinati ${q(res.ordered, res.unit)} · arrivati ${q(arrived, res.unit)}${res.inDraft > 0 ? ` (${q(res.inDraft, res.unit)} in questa bozza)` : ''} · ${res.stillToReceive > 0 ? `ne restano ${q(res.stillToReceive, res.unit)}` : 'completa'}`);
  }
  const head = lines.length === 0 ? 'L\'ordine collegato non ha righe da confrontare.'
    : open === 0 ? 'Rispetto all\'ordine è arrivato tutto.' : `Rispetto all'ordine restano aperte ${open} ${open === 1 ? 'riga' : 'righe'}.`;
  return { lines: [head, ...lines], actions: [{ label: 'Apri l’ordine', href: `/orders/${receipt.purchaseOrderId}` }, { label: 'Torna alle righe', href: `${href}#receipt-lines` }] };
}

export async function askAgent(raw: AgentAsk): Promise<AgentReply> {
  const input = askSchema.parse(raw);
  const session = await requireSession();
  const now = new Date();
  const today = romeDay(now);
  const ctx: ActionContext = {
    today, now, userId: session.userId, organizationId: session.organizationId, catalog: await loadCatalog(), source: null, requestKey: randomUUID(),
  };
  switch (input.question) {
    case 'allergeni.ricetta':
    case 'allergeni.ingrediente': {
      // Uso l’identificativo della pagina. Un nome a catalogo non va mai interpretato come una frase.
      const payload = input.question === 'allergeni.ricetta'
        ? { recipeId: input.recipeId } : { ingredientProductId: input.ingredientProductId };
      const { lines } = await readAnswer('production.allergens', payload, session.role, ctx);
      return {
        lines: lines.filter(line => !/^(?:Ingredienti|Ricette) › /u.test(line)),
        actions: [{ label: 'Cerca un lotto in Produzione', href: '/production#etichette' }],
      };
    }
    case 'ritiri.domani': return pickups(nextDay(today), session.role, ctx);
    case 'ritiri.oggi': return pickups(today, session.role, ctx);
    case 'piano.manca': return planGaps(input.planId, session.role, ctx);
    case 'ricevimento.ordine': return orderCompare(input.receiptId);
  }
}
