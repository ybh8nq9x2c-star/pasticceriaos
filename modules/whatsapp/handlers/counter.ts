// Banco: rimanenze, invenduto, chiusura, vendite manuali, riepilogo del giorno.
// I prodotti finiti hanno il loro registro (finished_goods_movements): le
// materie prime non c'entrano.
import { createHash } from 'node:crypto';
import { z } from 'zod';
import * as inventory from '@/modules/inventory/service';
import { PHYSICAL_CHECK } from '@/modules/reporting/shift';
import { readShift } from '@/modules/reporting/shift-service';
import { siteLink } from '../site-link';
import * as reporting from '@/modules/reporting/service';
import { BusinessRuleError } from '@/lib/errors';
import { formatCurrency } from '@/lib/utils';
import { saleAmount } from '@/modules/sales/amounts';
import { availabilityNote, counterReservations, freeLabel, saleWarning, uncertaintyNotes, unlinkedNote } from '@/modules/sales/counter-availability';
import { counterSaleDecision, getCounterPrices, readCounterAvailability, readCounterSnapshot, recordCounterSale } from '@/modules/sales/counter-service';
import * as salesAnalytics from '@/modules/sales/analytics';
import { formatQty, soldQuantity } from '../language';
import { channelLabel, WRITERS, READERS, blocked, type ReadAction, type WriteAction } from '../contract';

const uuid = z.string().uuid();
const pieces = (n: number) => `${formatQty(n)} ${n === 1 ? 'pezzo' : 'pezzi'}`;

/** Chiave stabile derivata dalla proposta: un ritentativo non registra due volte. */
export function derivedKey(requestKey: string, part: string): string {
  const h = createHash('sha256').update(`${requestKey}:${part}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

export const remaining: ReadAction<{ recipeIds?: string[] }> = {
  id: 'counter.remaining', kind: 'read', domain: 'banco', roles: READERS,
  effects: 'Legge saldo, ritiri e pezzi liberi adesso. Nessuna scrittura.',
  service: 'sales.readCounterSnapshot',
  schema: z.object({ recipeIds: z.array(uuid).min(1).max(20).optional() }).strict(),
  async answer({ recipeIds }, ctx) {
    const { stock, availability } = await readCounterSnapshot(ctx.today);
    if (!stock) return ['Non riesco a leggere il banco. Non so quanti pezzi sono liberi.'];
    const rows = availability.products.filter(p => !recipeIds || recipeIds.includes(p.recipeId));
    const requested = recipeIds?.length === 1 ? ctx.catalog.recipes.find(r => r.id === recipeIds[0])?.name : null;
    const unlinked = unlinkedNote(availability.unlinked);
    const reservations = new Map(counterReservations(availability)?.map(r => [r.recipeId, r]));
    const movements = new Map(stock.map(row => [row.sellableProductId, row]));
    return [
      rows.length ? 'Banco di oggi' : requested ? requested + ' · Oggi non risultano pezzi a banco per questo prodotto.'
        : 'Oggi non risultano pezzi a banco per i prodotti richiesti.',
      ...rows.slice(0, 20).flatMap(p => {
        const m = movements.get(p.recipeId);
        const held = reservations.get(p.recipeId);
        const pickups = held ? `riservati ${formatQty(held.reservedNow)} su ${formatQty(held.reserved)} per i ritiri`
          : p.reserved === null ? 'ritiri da verificare' : 'per i ritiri 0';
        const facts = `• ${p.name} · a banco ${formatQty(p.onHand)} · ${pickups} · liberi ora ${freeLabel(p)}`;
        const note = availabilityNote(p);
        const totals = m ? [`Prodotti ${formatQty(m.producedQty)}, venduti ${formatQty(m.soldQty)}, scartati ${formatQty(m.wastedQty)}.`] : [];
        return [facts, ...(note ? [note] : []), ...uncertaintyNotes(p), ...totals];
      }),
      ...(rows.length > 20 ? ['Ti mostro i primi 20 prodotti. Puoi chiedermi un prodotto per nome.'] : []),
      ...(!availability.pickupsKnown && !rows.length ? ['Non riesco a leggere i ritiri di oggi.'] : []),
      ...(unlinked ? [unlinked] : []),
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
    await inventory.recordFinishedGoodsWaste({ recipeId: resolved.recipeId, quantity: resolved.quantity, reason: resolved.reason, note: `da ${channelLabel(ctx)}`, requestKey: ctx.requestKey });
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

export const close: WriteAction<{ date: string; nothingLeft: boolean; closing?: boolean; countedExplicitly?: boolean; lines: { recipeId: string; name: string; counted: number | null; waste: number }[] }, CloseResolved> = {
  id: 'counter.close', kind: 'write', domain: 'banco', roles: WRITERS,
  effects: 'Rilevazione o chiusura del banco: per ogni prodotto registra i pezzi contati, quelli scartati e quelli conservati. La differenza fra contati e registrati è una rettifica di conteggio (né vendita né scarto); lo scarto non supera il contato. Una riga per prodotto, ciascuna ripetibile senza doppio scarico.',
  service: 'inventory.closeCounter (close_counter_batch v3: contati, scartati, saldo visto)',
  idempotent: true,
  schema: z.object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), nothingLeft: z.boolean(), closing: z.boolean().optional(),
    countedExplicitly: z.boolean().optional(),
    lines: z.array(z.object({ recipeId: uuid, name: z.string(), counted: z.number().min(0).max(100_000).nullable(), waste: z.number().min(0).max(100_000) }).strict()).max(60),
  }).strict(),
  async preview(payload, ctx) {
    const closing = payload.closing !== false;
    if (payload.date !== ctx.today) return blocked('Il conteggio del banco vale solo per oggi.');
    const snapshot = await reporting.getCounterCloseSnapshot();
    const wanted = payload.nothingLeft ? snapshot.filter(s => s.balance !== 0)
      .map(s => ({ recipeId: s.sellableProductId, name: s.productName, counted: 0, waste: 0 })) : payload.lines;
    if (wanted.length > 60) return blocked('Ci sono più di 60 prodotti da controllare. Apri la chiusura del banco e verifica le righe.');
    if (wanted.length === 0) return { kind: 'done', message: 'Nessun avanzo da registrare: il banco resta com\'è. Se è avanzato qualcosa, scrivimi quanti pezzi.' };
    // Il saldo è riletto anche alla conferma. Se cambia, l'impronta blocca il pulsante precedente.
    const lines = wanted.map((l) => {
      const balance = snapshot.find((s) => s.sellableProductId === l.recipeId)?.balance ?? 0;
      return { key: derivedKey(ctx.requestKey, l.recipeId), recipeId: l.recipeId, name: l.name, counted: l.counted ?? balance, waste: l.waste, expectedBalance: balance };
    });
    // Nei vecchi riepiloghi «butto 4» e «contati 4, li butto tutti» avevano gli stessi dati.
    // Se comporterebbero anche una rettifica, la conferma in chat o dal sito deve fermarsi.
    if (closing && !payload.countedExplicitly && lines.some((l, i) => wanted[i].counted !== null
      && l.waste > 0 && l.waste === l.counted && l.counted !== l.expectedBalance)) {
      return blocked('In questo vecchio riepilogo non è chiaro quanti pezzi hai contato. Ripeti la chiusura indicando i pezzi da scartare e, se li hai contati, il totale.');
    }
    const over = lines.findIndex((l) => l.waste > l.counted);
    if (over >= 0) {
      const l = lines[over];
      return blocked(wanted[over].counted === null
        ? `${l.name} · A banco risultano ${formatQty(l.counted)} pezzi. Prima di scartarne ${formatQty(l.waste)}, indica quanti ne hai contati.`
        : `${l.name}: non posso scartarne ${formatQty(l.waste)} se ne hai contati ${formatQty(l.counted)}.`);
    }
    // Solo rilevazione, e il banco segna già quel numero: non c'è niente da scrivere.
    if (!closing && lines.every((l) => l.waste === 0 && l.counted === l.expectedBalance)) {
      return { kind: 'done', message: lines.map((l) => `${l.name}: a banco ne risultano già ${formatQty(l.counted)}. Nessuna correzione da registrare.`).join('\n') };
    }
    const anyWaste = lines.some((l) => l.waste > 0);
    const anyDiff = lines.some((l) => l.counted !== l.expectedBalance);
    return {
      kind: 'ready',
      title: payload.nothingLeft ? 'Hai contato zero pezzi per tutti questi prodotti?' : closing ? 'Chiusura del banco di oggi' : anyWaste ? 'Banco: contati e scartati' : 'Rimanenza a banco',
      confirmLabel: payload.nothingLeft ? 'Ho contato zero' : closing ? 'Chiudi banco' : anyWaste ? 'Registra' : 'Registra conteggio',
      lines: [
        ...(payload.nothingLeft ? ['Se vuoi lasciare il saldo invariato, scegli Annulla.'] : []),
        ...lines.map((l, index) => {
          if (wanted[index].counted === null) {
            return `• ${l.name} · A banco risultano ${formatQty(l.counted)} pezzi. Confermi che ne scarti ${formatQty(l.waste)} e ne conservi ${formatQty(l.counted - l.waste)}?`;
          }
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

interface SaleResolved {
  day: string;
  externalSaleId: string;
  confirmed?: string;
  lines: { recipeId: string; name: string; quantity: number; shownPrice: number | null }[];
}

function saleLines(lines: SaleResolved['lines']): string[] {
  const amount = saleAmount(lines.map(l => ({ quantity: l.quantity, unitPrice: l.shownPrice })));
  return [
    ...lines.map(l => `• ${l.name} · ${pieces(l.quantity)} · ${l.shownPrice === null ? 'prezzo mancante' : '€' + formatCurrency(l.shownPrice) + ' al pezzo'}`),
    amount === null ? 'Totale non disponibile. Manca almeno un prezzo al pezzo.' : `Totale €${formatCurrency(amount)}`,
  ];
}
export const sale: WriteAction<{ lines: { recipeId: string; name: string; quantity: number }[] }, SaleResolved> = {
  id: 'sales.record', kind: 'write', domain: 'banco', roles: WRITERS,
  effects: 'Solo nel regime manuale: registra una vendita a mano e scala i prodotti finiti dal banco. Nel regime POS non registra nulla: risponde con ciò che la cassa ha già mandato.',
  service: 'sales.recordCounterSale (manual)',
  idempotent: true,
  schema: z.object({ lines: z.array(z.object({ recipeId: uuid, name: z.string(), quantity: z.number().positive().max(100_000) }).strict()).min(1).max(40) }).strict(),
  async preview(payload, ctx) {
    // Regime POS: la vendita nasce dallo scontrino. Qui si consulta e si spiega, non si scrive
    // (il database la respingerebbe comunque: P0272).
    const regime = await salesAnalytics.getSalesRegime();
    if (regime.regime === 'pos') {
      const [days, sold] = await Promise.all([
        salesAnalytics.getSalesDaily(ctx.today, ctx.today),
        salesAnalytics.getProductsByRecipeIds(ctx.today, ctx.today, payload.lines.map(l => l.recipeId)),
      ]);
      const today = days[0];
      return {
        kind: 'done',
        message: [
          'Qui le vendite arrivano dagli scontrini della cassa: non ne registro una a mano, sarebbe un doppione.',
          today.receipts > 0
            ? `Oggi dalla cassa ${today.receipts === 1 ? 'è arrivato 1 scontrino' : `sono arrivati ${today.receipts} scontrini`}.`
            : 'Oggi dalla cassa non è ancora arrivato nessuno scontrino.',
          ...payload.lines.map((l) => {
            const found = sold.filter(p => p.recipeId === l.recipeId).map(p => soldQuantity(p.quantity, p.unit));
            return found.length ? `• ${l.name}: ${found.join(' e ')} negli scontrini di oggi.` : `• ${l.name}: non ancora negli scontrini di oggi.`;
          }),
          ...(today.pendingEvents > 0 ? [`${today.pendingEvents} ${today.pendingEvents === 1 ? 'scontrino è arrivato ma non è ancora registrato' : 'scontrini sono arrivati ma non sono ancora registrati'}: si sistemano dal sito, in Analytics.`] : []),
          'Se lo scontrino è stato battuto, compare alla prossima sincronizzazione; se non compare va recuperato dalla cassa, non riscritto qui.',
        ].join('\n'),
      };
    }
    const [availability, prices] = await Promise.all([
      readCounterAvailability(ctx.today), getCounterPrices(payload.lines.map(l => l.recipeId)),
    ]);
    if (payload.lines.some(l => !prices.has(l.recipeId))) return blocked('Un prodotto non è più disponibile. Controlla la ricetta.');
    const { check, fingerprint } = counterSaleDecision(availability, payload.lines, ctx.today);
    const lines = payload.lines.map(l => ({ ...l, shownPrice: prices.get(l.recipeId) ?? null }));
    const warning = check.needsConfirm ? saleWarning(check) : null;
    const unlinked = unlinkedNote(check.unlinked);
    return {
      kind: 'ready', title: warning?.title ?? 'Vendita al banco', confirmLabel: warning ? 'Vendi comunque' : 'Registra vendita',
      lines: [
        ...saleLines(lines),
        ...(warning ? warning.lines : check.lines.map(l => `${l.name} · liberi ${l.uncertain ? 'certi' : 'ora'} ${formatQty(l.sureFree!)} · dopo la vendita ${formatQty(l.sureFree! - l.quantity)}`)),
        ...(!warning && unlinked ? [unlinked] : []),
      ],
      resolved: { externalSaleId: `whatsapp-${ctx.requestKey}`, day: ctx.today, lines, ...(warning ? { confirmed: fingerprint } : {}) },
      state: { fingerprint, free: check.lines.map(l => l.sureFree) },
    };
  },
  async apply(resolved) {
    const result = await recordCounterSale(resolved, 'chat');
    if (result.kind === 'day_changed') throw new BusinessRuleError('La giornata è cambiata. Verifica la vendita di oggi.');
    if (result.kind === 'confirm') throw new BusinessRuleError(`Il banco è cambiato. ${saleWarning(result.check).lines.join(' ')} Controlla la vendita.`);
    const summary = result.summary;
    return {
      lines: [
        !summary || summary.linesDeducted === summary.linesTotal ? 'Vendita salvata.' : `Vendita salvata, ma ${summary.linesNeedingAttention} rig${summary.linesNeedingAttention === 1 ? 'a è' : 'he sono'} da sistemare dal sito.`,
        ...saleLines(resolved.lines),
      ],
    };
  },
};

export const today: ReadAction<Record<string, never>> = {
  id: 'summary.today', kind: 'read', domain: 'riepiloghi', roles: READERS,
  effects: 'Nessuno: riepilogo del giorno (piano, ordini aperti, scorte basse, banco).',
  service: 'reporting.getDashboardSummary',
  schema: z.object({}).strict(),
  async answer(_, ctx) {
    const [s, shift] = await Promise.all([reporting.getDashboardSummary().catch(() => null), readShift(ctx.today)]);
    const queue = siteLink('/activity?coda=oggi');
    const detail = siteLink('/dashboard#turno');
    const sales = shift.canWrite ? shift.pending.slice(0, 2).flatMap(({ order }) => {
      const url = siteLink('/sales/new?ordine=' + order.id);
      return url ? [`Verifica la vendita di ${order.customerName}`, url] : [];
    }) : [];
    const lines = [
      'Riepilogo di oggi:', ...shift.alerts, shift.status, ...shift.tasks, ...sales,
      ...(s ? [`• Ordini ai fornitori aperti: ${s.openOrdersCount}.`, `• Magazzino: ${s.lowStockCount} sotto scorta, ${s.outOfStockCount} esauriti.`]
        : ['Ordini e scorte da verificare.']),
      ...shift.products,
    ];
    const out: string[] = [];
    let left = 3000;
    for (const line of lines) {
      if (line.length > left) { out.push('Altre voci in Oggi, Stato del turno.'); break; }
      left -= line.length + 1;
      out.push(line);
    }
    return [...out, PHYSICAL_CHECK, ...(detail ? [detail] : []), ...(shift.tasks.length && queue ? [queue] : [])];
  },
};
