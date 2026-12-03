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
  effects: 'Registra invenduto o scarto di un prodotto finito: movimento negativo nel registro dei prodotti finiti.',
  service: 'inventory.recordFinishedGoodsWaste',
  schema: z.object({ recipeId: uuid, name: z.string(), quantity: z.number().positive().max(100_000), reason: z.enum(['Invenduto', 'Danneggiato', 'Scaduto', 'Altro']) }).strict(),
  async preview(payload) {
    const rows = await reporting.getTodayFinishedGoodsTheoreticalSummary();
    const row = rows.find((r) => r.sellableProductId === payload.recipeId);
    const left = row?.remainingTheoretical ?? null;
    return {
      kind: 'ready', title: `${payload.reason} · ${payload.name}`, confirmLabel: `Registra ${pieces(payload.quantity)}`.slice(0, 20),
      lines: [
        `${pieces(payload.quantity)} di ${payload.name} da togliere dal banco (${payload.reason.toLowerCase()}).`,
        left === null ? 'Oggi per questo prodotto non risultano movimenti al banco.' : `Rimanenza teorica: prima ${formatQty(left)}, dopo ${formatQty(left - payload.quantity)}.`,
        ...(left !== null && payload.quantity > left ? ['Attenzione: è più della rimanenza che risulta dai movimenti.'] : []),
      ],
      resolved: payload, state: { left },
    };
  },
  async apply(resolved) {
    const before = (await reporting.getTodayFinishedGoodsTheoreticalSummary()).find((r) => r.sellableProductId === resolved.recipeId)?.wastedQty ?? 0;
    await inventory.recordFinishedGoodsWaste({ recipeId: resolved.recipeId, quantity: resolved.quantity, reason: resolved.reason, note: 'da WhatsApp' });
    const row = (await reporting.getTodayFinishedGoodsTheoreticalSummary()).find((r) => r.sellableProductId === resolved.recipeId);
    const ok = row && row.wastedQty >= before + resolved.quantity - 0.0005;
    return {
      lines: [
        ok ? `${resolved.name}: ${pieces(resolved.quantity)} salvati come ${resolved.reason.toLowerCase()}.` : `${resolved.name}: ${resolved.reason.toLowerCase()} salvato.`,
        ...(row ? [`Rimanenza teorica adesso: ${formatQty(row.remainingTheoretical)}.`] : []),
      ],
    };
  },
};

interface CloseResolved { lines: { key: string; recipeId: string; name: string; quantity: number; expectedBalance: number }[] }
export const close: WriteAction<{ date: string; nothingLeft: boolean; lines: { recipeId: string; name: string; quantity: number }[] }, CloseResolved> = {
  id: 'counter.close', kind: 'write', domain: 'banco', roles: WRITERS,
  effects: 'Chiusura del banco: registra come invenduto gli avanzi dichiarati, una riga per prodotto, ciascuna ripetibile senza doppio scarico.',
  service: 'inventory.closeCounter',
  schema: z.object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), nothingLeft: z.boolean(),
    lines: z.array(z.object({ recipeId: uuid, name: z.string(), quantity: z.number().min(0).max(100_000) }).strict()).max(60),
  }).strict(),
  async preview(payload, ctx) {
    if (payload.date !== ctx.today) return blocked('La chiusura del banco vale solo per oggi.');
    const snapshot = await reporting.getCounterCloseSnapshot();
    const wanted = payload.nothingLeft ? [] : payload.lines;
    if (wanted.length === 0) return { kind: 'done', message: 'Nessun avanzo da registrare: il banco resta com\'è. Se è avanzato qualcosa, scrivimi quanti pezzi.' };
    const lines = wanted.map((l) => {
      const row = snapshot.find((s) => s.sellableProductId === l.recipeId);
      return { key: derivedKey(ctx.requestKey, l.recipeId), recipeId: l.recipeId, name: l.name, quantity: l.quantity, expectedBalance: row?.balance ?? 0, left: row?.remainingTheoretical ?? null };
    });
    return {
      kind: 'ready', title: 'Chiusura del banco di oggi', confirmLabel: 'Chiudi banco',
      lines: [
        ...lines.map((l) => `• ${l.name}: ${pieces(l.quantity)} avanzati${l.left === null ? ' (oggi nessun movimento al banco)' : ` · rimanenza teorica ${formatQty(l.left)}`}`),
        'Gli avanzi vengono registrati come invenduto di oggi.',
      ],
      resolved: { lines: lines.map(({ left: _left, ...rest }) => rest) },
      state: { balances: lines.map((l) => [l.recipeId, l.expectedBalance]) },
    };
  },
  async apply(resolved) {
    const outcomes = await inventory.closeCounter({ lines: resolved.lines.map((l) => ({ key: l.key, recipeId: l.recipeId, quantity: l.quantity, expectedBalance: l.expectedBalance })) });
    const byKey = new Map(outcomes.map((o) => [o.key, o]));
    const failed = resolved.lines.filter((l) => byKey.get(l.key)?.status === 'failed' || !byKey.has(l.key));
    return {
      lines: [
        failed.length === 0 ? 'Chiusura del banco salvata:' : 'Chiusura del banco salvata in parte:',
        ...resolved.lines.map((l) => {
          const o = byKey.get(l.key);
          if (!o || o.status === 'failed') return `• ${l.name}: NON salvata${o?.message ? ` (${o.message})` : ''}`;
          return `• ${l.name}: ${pieces(l.quantity)} di invenduto${o.status === 'replayed' ? ' (già salvati prima, non ripetuti)' : ''}`;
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
