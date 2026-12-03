// Banco: rimanenze, invenduto, chiusura, vendite manuali, riepilogo del giorno.
// I prodotti finiti hanno il loro registro (finished_goods_movements): le
// materie prime non c'entrano.
import { createHash } from 'node:crypto';
import { z } from 'zod';
import * as inventory from '@/modules/inventory/service';
import * as reporting from '@/modules/reporting/service';
import * as sales from '@/modules/sales/service';
import * as salesAnalytics from '@/modules/sales/analytics';
import { formatQty } from '../language';
import { WRITERS, READERS, blocked, type ReadAction, type WriteAction } from '../contract';

const uuid = z.string().uuid();
const pieces = (n: number) => `${formatQty(n)} ${n === 1 ? 'pezzo' : 'pezzi'}`;

/** Chiave stabile derivata dalla proposta: un ritentativo non registra due volte. */
export function derivedKey(requestKey: string, part: string): string {
  const h = createHash('sha256').update(`${requestKey}:${part}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

export const remaining: ReadAction<Record<string, never>> = {
  id: 'counter.remaining', kind: 'read', domain: 'banco', roles: READERS,
  effects: 'Nessuno: legge prodotto, venduto, scartato e rimanenza teorica di oggi.',
  service: 'reporting.getTodayFinishedGoodsTheoreticalSummary',
  schema: z.object({}).strict(),
  async answer() {
    const rows = await reporting.getTodayFinishedGoodsTheoreticalSummary();
    if (rows.length === 0) return ['Oggi al banco non risultano prodotti: nessuna produzione o vendita registrata.'];
    return [
      'Banco di oggi (dai movimenti registrati):',
      ...rows.slice(0, 20).map((r) => `• ${r.productName}: prodotti ${formatQty(r.producedQty)}, venduti ${formatQty(r.soldQty)}, scartati ${formatQty(r.wastedQty)} → restano ${formatQty(r.remainingTheoretical)}`),
    ];
  },
};

export const wasteFinished: WriteAction<{ recipeId: string; name: string; quantity: number; reason: 'Invenduto' | 'Danneggiato' | 'Scaduto' | 'Altro' }> = {
  id: 'counter.waste', kind: 'write', domain: 'banco', roles: WRITERS,
  effects: 'Registra invenduto o scarto di un prodotto finito: movimento negativo nel registro dei prodotti finiti. Non si scarta più di quanto risulta a banco: la quantità si controlla nel database sotto lock, e un reinvio non scarica due volte.',
  service: 'inventory.recordFinishedGoodsWaste (requestKey)',
  idempotent: true,
  schema: z.object({ recipeId: uuid, name: z.string(), quantity: z.number().positive().max(100_000), reason: z.enum(['Invenduto', 'Danneggiato', 'Scaduto', 'Altro']) }).strict(),
  async preview(payload) {
    const row = (await reporting.getCounterCloseSnapshot()).find((r) => r.sellableProductId === payload.recipeId);
    const balance = row?.balance ?? 0;
    // R4 (092): lo scartabile è ciò che risulta a banco. Sopra quel numero non si scarta:
    // prima si dice quanti ce ne sono davvero (conteggio), poi si scarta.
    if (payload.quantity > balance + 0.0005) {
      return blocked(`${payload.name}: a banco ne risultano ${formatQty(balance)}, meno dei ${formatQty(payload.quantity)} da scartare. Se a banco ce ne sono di più, scrivimi prima quanti ne hai contati («sono rimaste ${formatQty(payload.quantity)} ${payload.name.toLowerCase()}»).`);
    }
    return {
      kind: 'ready', title: `${payload.reason} · ${payload.name}`, confirmLabel: `Registra ${pieces(payload.quantity)}`.slice(0, 20),
      lines: [
        `${pieces(payload.quantity)} di ${payload.name} da togliere dal banco (${payload.reason.toLowerCase()}).`,
        `A banco: prima ${formatQty(balance)}, dopo ${formatQty(balance - payload.quantity)}.`,
      ],
      resolved: payload, state: { balance },
    };
  },
  async apply(resolved, ctx) {
    await inventory.recordFinishedGoodsWaste({ recipeId: resolved.recipeId, quantity: resolved.quantity, reason: resolved.reason, note: 'da WhatsApp', requestKey: ctx.requestKey });
    const row = (await reporting.getCounterCloseSnapshot()).find((r) => r.sellableProductId === resolved.recipeId);
    return {
      lines: [
        `${resolved.name}: ${pieces(resolved.quantity)} salvati come ${resolved.reason.toLowerCase()}.`,
        ...(row ? [`A banco adesso: ${formatQty(row.balance)}.`] : []),
      ],
    };
  },
};

// ── Rilevazione e chiusura del banco (R4, 092) ───────────────────────────────
// Tre fatti distinti per prodotto: CONTATI (quanti ce ne sono davvero), SCARTATI
// (quanti se ne buttano) e CONSERVATI (contati − scartati, restano a banco).
// La differenza fra contati e registrati è una rettifica di conteggio: non è una
// vendita e non è uno scarto. «Sono rimaste 7 brioche» è solo la rilevazione.
interface CloseLine { key: string; recipeId: string; name: string; counted: number; waste: number; expectedBalance: number }
interface CloseResolved { closing: boolean; lines: CloseLine[] }
const signed = (n: number) => `${n > 0 ? '+' : '−'}${formatQty(Math.abs(n))}`;

export const close: WriteAction<{ date: string; nothingLeft: boolean; closing?: boolean; lines: { recipeId: string; name: string; counted: number; waste: number }[] }, CloseResolved> = {
  id: 'counter.close', kind: 'write', domain: 'banco', roles: WRITERS,
  effects: 'Rilevazione o chiusura del banco: per ogni prodotto registra i pezzi contati, quelli scartati e quelli conservati. La differenza fra contati e registrati è una rettifica di conteggio (né vendita né scarto); lo scarto non supera il contato. Una riga per prodotto, ciascuna ripetibile senza doppio scarico.',
  service: 'inventory.closeCounter (close_counter_batch v3: contati, scartati, saldo visto)',
  idempotent: true,
  schema: z.object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), nothingLeft: z.boolean(), closing: z.boolean().optional(),
    lines: z.array(z.object({ recipeId: uuid, name: z.string(), counted: z.number().min(0).max(100_000), waste: z.number().min(0).max(100_000) }).strict()).max(60),
  }).strict(),
  async preview(payload, ctx) {
    const closing = payload.closing !== false;
    if (payload.date !== ctx.today) return blocked('Il conteggio del banco vale solo per oggi.');
    const snapshot = await reporting.getCounterCloseSnapshot();
    const wanted = payload.nothingLeft ? [] : payload.lines;
    if (wanted.length === 0) return { kind: 'done', message: 'Nessun avanzo da registrare: il banco resta com\'è. Se è avanzato qualcosa, scrivimi quanti pezzi.' };
    const over = wanted.find((l) => l.waste > l.counted);
    if (over) return blocked(`${over.name}: non posso scartarne ${formatQty(over.waste)} se ne hai contati ${formatQty(over.counted)}.`);
    const lines = wanted.map((l) => {
      const balance = snapshot.find((s) => s.sellableProductId === l.recipeId)?.balance ?? 0;
      return { key: derivedKey(ctx.requestKey, l.recipeId), recipeId: l.recipeId, name: l.name, counted: l.counted, waste: l.waste, expectedBalance: balance };
    });
    // Solo rilevazione, e il banco segna già quel numero: non c'è niente da scrivere.
    if (!closing && lines.every((l) => l.waste === 0 && l.counted === l.expectedBalance)) {
      return { kind: 'done', message: lines.map((l) => `${l.name}: a banco ne risultano già ${formatQty(l.counted)}. Nessuna correzione da registrare.`).join('\n') };
    }
    const anyWaste = lines.some((l) => l.waste > 0);
    const anyDiff = lines.some((l) => l.counted !== l.expectedBalance);
    return {
      kind: 'ready',
      title: closing ? 'Chiusura del banco di oggi' : anyWaste ? 'Banco: contati e scartati' : 'Rimanenza a banco',
      confirmLabel: closing ? 'Chiudi banco' : anyWaste ? 'Registra' : 'Registra conteggio',
      lines: [
        ...lines.map((l) => {
          const diff = l.counted - l.expectedBalance;
          return [
            `• ${l.name}: registrati ${formatQty(l.expectedBalance)}, contati ${formatQty(l.counted)}`,
            diff !== 0 ? `differenza di conteggio ${signed(diff)}` : null,
            l.waste > 0 ? `da scartare ${formatQty(l.waste)}` : null,
            `restano a banco ${formatQty(l.counted - l.waste)}`,
          ].filter(Boolean).join(' · ');
        }),
        ...(anyDiff ? ['La differenza fra contati e registrati la segno come differenza di conteggio: non è una vendita e non è uno scarto.'] : []),
        anyWaste ? 'I pezzi da scartare escono dal banco come invenduto; gli altri restano per domani.' : 'Non scarto niente: i pezzi contati restano a banco.',
      ],
      resolved: { closing, lines },
      state: { balances: lines.map((l) => [l.recipeId, l.expectedBalance]) },
    };
  },
  async apply(resolved) {
    const outcomes = await inventory.closeCounter({ lines: resolved.lines.map((l) => ({ key: l.key, recipeId: l.recipeId, counted: l.counted, waste: l.waste, expectedBalance: l.expectedBalance })) });
    const byKey = new Map(outcomes.map((o) => [o.key, o]));
    const failed = resolved.lines.filter((l) => byKey.get(l.key)?.status === 'failed' || !byKey.has(l.key));
    const what = resolved.closing ? 'Chiusura del banco' : 'Conteggio del banco';
    return {
      lines: [
        failed.length === 0 ? `${what} salvat${resolved.closing ? 'a' : 'o'}:` : `${what} salvat${resolved.closing ? 'a' : 'o'} in parte: le righe NON salvate sono da riprendere.`,
        ...resolved.lines.map((l) => {
          const o = byKey.get(l.key);
          if (!o || o.status === 'failed') return `• ${l.name}: NON salvata${o?.message ? ` (${o.message})` : ''}`;
          const counted = o.counted ?? l.counted;
          const wasted = o.wasted ?? l.waste;
          const diff = o.difference ?? 0;
          return [
            `• ${l.name}: contati ${formatQty(counted)}`,
            wasted > 0 ? `scartati ${formatQty(wasted)}` : null,
            `restano a banco ${formatQty(o.kept ?? counted - wasted)}`,
            diff !== 0 ? `differenza di conteggio ${signed(diff)}` : null,
          ].filter(Boolean).join(' · ') + (o.status === 'replayed' ? ' (già salvati prima, non ripetuti)' : '');
        }),
      ],
    };
  },
};

interface SaleResolved { externalSaleId: string; lines: { recipeId: string; name: string; quantity: number }[] }
export const sale: WriteAction<{ lines: { recipeId: string; name: string; quantity: number }[] }, SaleResolved> = {
  id: 'sales.record', kind: 'write', domain: 'banco', roles: WRITERS,
  effects: 'Solo nel regime manuale: registra una vendita a mano e scala i prodotti finiti dal banco. Nel regime POS non registra nulla: risponde con ciò che la cassa ha già mandato.',
  service: 'sales.ingestSale (manual)',
  schema: z.object({ lines: z.array(z.object({ recipeId: uuid, name: z.string(), quantity: z.number().positive().max(100_000) }).strict()).min(1).max(40) }).strict(),
  async preview(payload, ctx) {
    // Regime POS: la vendita nasce dallo scontrino. Qui si consulta e si spiega, non si scrive
    // (il database la respingerebbe comunque: P0272).
    const regime = await salesAnalytics.getSalesRegime();
    if (regime.regime === 'pos') {
      const [days, sold] = await Promise.all([salesAnalytics.getSalesDaily(ctx.today, ctx.today), salesAnalytics.getTopProducts(ctx.today, ctx.today, 50)]);
      const today = days[0];
      return {
        kind: 'done',
        message: [
          'Qui le vendite arrivano dagli scontrini della cassa: non ne registro una a mano, sarebbe un doppione.',
          today.receipts > 0
            ? `Oggi dalla cassa ${today.receipts === 1 ? 'è arrivato 1 scontrino' : `sono arrivati ${today.receipts} scontrini`}.`
            : 'Oggi dalla cassa non è ancora arrivato nessuno scontrino.',
          ...payload.lines.map((l) => {
            const found = sold.find((p) => p.recipeId === l.recipeId);
            return found ? `• ${l.name}: ${pieces(found.quantity)} negli scontrini di oggi.` : `• ${l.name}: non ancora negli scontrini di oggi.`;
          }),
          ...(today.pendingEvents > 0 ? [`${today.pendingEvents} ${today.pendingEvents === 1 ? 'scontrino è arrivato ma non è ancora registrato' : 'scontrini sono arrivati ma non sono ancora registrati'}: si sistemano dal sito, in Analytics.`] : []),
          'Se lo scontrino è stato battuto, compare alla prossima sincronizzazione; se non compare va recuperato dalla cassa, non riscritto qui.',
        ].join('\n'),
      };
    }
    return {
      kind: 'ready', title: 'Vendita al banco', confirmLabel: 'Registra vendita',
      lines: [...payload.lines.map((l) => `• ${l.name}: ${pieces(l.quantity)}`), 'Alla conferma i pezzi escono dal banco come venduti.'],
      resolved: { externalSaleId: `whatsapp-${ctx.requestKey}`, lines: payload.lines }, state: null,
    };
  },
  async apply(resolved) {
    const summary = await sales.ingestSale('manual', {
      externalSaleId: resolved.externalSaleId, source: 'manual',
      lines: resolved.lines.map((l) => ({ externalProductRef: l.recipeId, productName: l.name, quantity: l.quantity, recipeId: l.recipeId })),
    });
    return {
      lines: [
        summary.linesDeducted === summary.linesTotal ? 'Vendita salvata:' : `Vendita salvata, ma ${summary.linesNeedingAttention} rig${summary.linesNeedingAttention === 1 ? 'a è' : 'he sono'} da sistemare dal sito:`,
        ...resolved.lines.map((l) => `• ${l.name}: ${pieces(l.quantity)}`),
      ],
    };
  },
};

export const today: ReadAction<Record<string, never>> = {
  id: 'summary.today', kind: 'read', domain: 'riepiloghi', roles: READERS,
  effects: 'Nessuno: riepilogo del giorno (piano, ordini aperti, scorte basse, banco).',
  service: 'reporting.getDashboardSummary',
  schema: z.object({}).strict(),
  async answer() {
    const s = await reporting.getDashboardSummary();
    return [
      'Riepilogo di oggi:',
      s.todayPlan ? `• Produzione: piano con ${s.todayPlan.itemsCount} ricett${s.todayPlan.itemsCount === 1 ? 'a' : 'e'}, ${formatQty(s.todayPlan.totalPortions)} porzioni.` : '• Produzione: nessun piano per oggi.',
      `• Ordini ai fornitori aperti: ${s.openOrdersCount}.`,
      `• Magazzino: ${s.lowStockCount} sotto scorta, ${s.outOfStockCount} esauriti.`,
    ];
  },
};
