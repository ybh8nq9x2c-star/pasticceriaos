// Magazzino: giacenze, scorte basse, scadenze, conteggi (quantità finale) e
// scarti. Ogni scrittura passa dal registro dei movimenti (RPC del modulo
// inventory): mai il saldo. La soglia minima è un'impostazione: qui non esiste.
import { z } from 'zod';
import { DatabaseError } from '@/lib/errors';
import * as inventory from '@/modules/inventory/service';
import type { ExpiringBatch } from '@/modules/inventory/types';
import { unitConversionFactor } from '@/modules/goods-receipts/units';
import { formatQuantityFull } from '@/lib/units';
import { romeTime } from '@/lib/source-status';
import { fold, formatDate, formatQty } from '../language';
import { channelLabel, WRITERS, READERS, blocked, type ReadAction, type WriteAction } from '../contract';

const uuid = z.string().uuid();
const unit = z.enum(['g', 'kg', 'ml', 'l', 'pz', 'bustina', 'foglio']);
const qty = (n: number, u: string) => `${formatQty(n)} ${u}`;
// Il saldo arriva per intero (`stockAnswer`, 7 decimali; l'atteso degli ordini a 4). La chat scrive al millesimo
// (formatQty) e decide sullo stesso numero che mostra, come prima: altrimenti lo scarto potrebbe rispondere
// «risultano 0,002 kg, meno dei 0,002 kg» e un atteso sotto il millesimo diventerebbe «in arrivo 0 kg».
// Per intero va solo il saldo visto del conteggio, che `record_inventory_count` confronta senza tolleranza.
const seen = (n: number) => Math.round(n * 1000) / 1000;

export const stock: ReadAction<{ ingredientProductIds: string[]; breakdown?: boolean; relatedExpired?: boolean; weightUnit?: 'kg' | 'g'; asOf?: string }> = {
  id: 'inventory.stock', kind: 'read', domain: 'magazzino', roles: READERS,
  effects: 'Nessuno: legge la giacenza dal registro dei movimenti, con lotti e merce attesa.',
  service: 'inventory.getIngredientAnswer / inventory.stockThrough',
  schema: z.object({
    ingredientProductIds: z.array(uuid).min(1).max(8), breakdown: z.boolean().optional(),
    relatedExpired: z.boolean().optional(), weightUnit: z.enum(['kg', 'g']).optional(),
    asOf: z.string().date().optional(),
  }).strict(),
  async answer({ ingredientProductIds, breakdown, relatedExpired, weightUnit, asOf }, ctx) {
    const source = 'Fonte · registro di magazzino, letto alle ' + romeTime(ctx.now.toISOString()) + '.';
    if (asOf) {
      if (asOf >= ctx.today) return ['La giornata richiesta non si è ancora conclusa.'];
      const balances = await inventory.stockThrough(ingredientProductIds, asOf);
      return [
        'Saldo alla fine del ' + asOf.split('-').reverse().join('/') + ' (ora italiana)',
        ...ingredientProductIds.map(id => {
          const item = ctx.catalog.ingredients.find(i => i.id === id);
          const balance = balances.get(id);
          const result = balance ? formatQuantityFull(balance.quantity) + ' ' + balance.unit
            : 'i movimenti registrati non bastano per ricostruire il saldo';
          return (item?.name ?? 'Ingrediente') + ' · ' + result + '.';
        }),
        source,
      ];
    }
    const lines: string[] = [];
    for (const id of ingredientProductIds) {
      const answer = await inventory.getIngredientAnswer(id);
      if (!answer) { lines.push('Non trovo questo ingrediente nel tuo magazzino.'); continue; }
      // Un errore di lettura non vale zero: senza un numero onesto lo si dice.
      if (answer.answer.quantity === null) {
        lines.push(`${answer.name}: giacenza non disponibile (${answer.answer.detail}).`);
        continue;
      }
      // Un saldo negativo non è merce: è un carico o un conteggio mancante. Lo si dice, con il gesto che lo sistema.
      if (answer.answer.quantity < 0) {
        lines.push(`⚠️ ${answer.name}: saldo negativo (${qty(seen(answer.answer.quantity), answer.unit)}). Manca un carico: scrivimi «ho contato … di ${answer.name.toLowerCase()}».`);
        continue;
      }
      const parts = [`${answer.name}: ${qty(seen(answer.answer.quantity), answer.unit)} in magazzino`];
      const incoming = answer.incoming ? seen(answer.incoming.quantity) : 0;
      if (answer.incoming && incoming > 0) {
        parts.push(`in arrivo ${qty(incoming, answer.unit)} da ${answer.incoming.orderCount} ordin${answer.incoming.orderCount === 1 ? 'e' : 'i'}`);
      }
      const expiring = answer.batches?.valid[0];
      if (expiring) parts.push(`primo lotto in scadenza il ${formatDate(expiring.expiryDate)}`);
      if (answer.batches && answer.batches.expired.length > 0) parts.push(`${answer.batches.expired.length} lott${answer.batches.expired.length === 1 ? 'o scaduto' : 'i scaduti'} con residuo`);
      lines.push(`${parts.join(' · ')}.`);
      if (breakdown || answer.batches?.expired.length) {
        const lots = answer.batches;
        if (!lots) { lines.push('Dettaglio dei lotti non disponibile.'); continue; }
        const sum = (rows: typeof lots.valid) => rows.reduce((total, batch) =>
          total + batch.quantityRemaining * (unitConversionFactor(batch.unit, answer.unit) ?? NaN), 0);
        const expired = sum(lots.expired);
        const valid = sum(lots.valid);
        const other = answer.answer.quantity - valid - expired;
        if (!Number.isFinite(other) || other < -1e-7) {
          lines.push('I lotti non tornano con il saldo. Controlla le quantità in Magazzino.');
          continue;
        }
        const factor = weightUnit ? unitConversionFactor(answer.unit, weightUnit) : null;
        const full = (n: number) => `${formatQuantityFull(n * (factor ?? 1))} ${factor ? weightUnit : answer.unit}`;
        lines.push(`Nel saldo di oggi sono inclusi ${full(expired)} con scadenza superata. Lotti non scaduti · ${full(valid)}.`);
        if (other > 1e-7) lines.push(`Per altri ${full(other)} non risulta una scadenza verificabile.`);
        // Una variante disattivata può avere ancora un lotto con residuo.
        // Si legge dai lotti e resta separata dal saldo della voce richiesta.
        if (relatedExpired && ingredientProductIds.length === 1) {
          lines.push(...lots.expired.slice(0, 10).map(b =>
            `${batchLine({ ...b, ingredientName: answer.name })} · scaduto ${formatDate(b.expiryDate, ctx.today)}`));
          const prefix = fold(answer.name.trim()) + ' ';
          const batches = await inventory.getExpiringBatches(0).catch(() => null);
          if (!batches) { lines.push('Non riesco a verificare i lotti delle altre voci.'); continue; }
          const related = batches.filter(b => b.ingredientProductId !== id && b.expiryDate < ctx.today
            && fold(b.ingredientName.trim()).startsWith(prefix));
          if (related.length) lines.push('Lotti scaduti di altre voci, esclusi da questo saldo:',
            ...related.slice(0, 10).map(b => `${batchLine(b)} · scaduto ${formatDate(b.expiryDate, ctx.today)}`));
        }
      }
    }
    return [...lines, source];
  },
};

export const lowStock: ReadAction<Record<string, never>> = {
  id: 'inventory.low_stock', kind: 'read', domain: 'magazzino', roles: READERS,
  effects: 'Nessuno: elenca gli ingredienti sotto la soglia minima già impostata.',
  service: 'inventory.getLowStockAlerts',
  schema: z.object({}).strict(),
  async answer() {
    const all = await inventory.getLowStockAlerts();
    const alerts = all.filter(a => a.currentQuantity < a.minThreshold);
    const atMin = all.filter(a => a.currentQuantity === a.minThreshold);
    return [
      alerts.length ? `Sotto la scorta minima (${alerts.length})` : 'Nessun ingrediente sotto la scorta minima.',
      ...alerts.slice(0, 15).map((a) => `• ${a.ingredientName}: ${qty(a.currentQuantity, a.unit)} (minimo ${qty(a.minThreshold, a.unit)})${a.supplierName ? ` · ${a.supplierName}` : ''}`),
      ...(alerts.length > 15 ? [`…e altri ${alerts.length - 15}: l'elenco completo è nel sito, in Magazzino.`] : []),
      ...(atMin.length ? ['Alla scorta minima (' + atMin.length + ') · ' + atMin.slice(0, 5).map(a => a.ingredientName).join(', ')
        + (atMin.length > 5 ? '…' : '.')] : []),
    ];
  },
};

const batchLine = (b: Pick<ExpiringBatch, 'ingredientName' | 'lotNumber' | 'quantityRemaining' | 'unit'>) =>
  `• ${b.ingredientName}${b.lotNumber ? ` (lotto ${b.lotNumber})` : ''}: ${formatQuantityFull(b.quantityRemaining)} ${b.unit}`;

export const expiring: ReadAction<{ onlyExpired?: boolean }> = {
  id: 'inventory.expiring', kind: 'read', domain: 'magazzino', roles: READERS,
  effects: 'Nessuno: elenca i lotti già scaduti e, se richiesti, quelli in scadenza nei prossimi 7 giorni.',
  service: 'inventory.getExpiringBatches',
  schema: z.object({ onlyExpired: z.boolean().optional() }).strict(),
  async answer({ onlyExpired }, ctx) {
    const batches = await inventory.getExpiringBatches(onlyExpired ? 0 : 7);
    const active = new Set(ctx.catalog.ingredients.map(i => i.id));
    const batch = (b: ExpiringBatch) => batchLine(b) + (active.has(b.ingredientProductId) ? '' : ' · fuori dal catalogo attivo');
    // Un lotto già scaduto non è «in scadenza»: va buttato o controllato, e si dice per primo.
    const expired = batches.filter((b) => b.expiryDate < ctx.today);
    if (onlyExpired && !expired.length) return ['Nessun lotto già scaduto con quantità residua.'];
    if (!batches.length) return ['Nessun lotto in scadenza nei prossimi 7 giorni.'];
    const soon = onlyExpired ? [] : batches.filter((b) => b.expiryDate >= ctx.today);
    return [
      ...(expired.length > 0 ? [`⚠️ Già scaduti (${expired.length}):`, ...expired.slice(0, 10).map((b) => `${batch(b)} · scaduto ${formatDate(b.expiryDate, ctx.today)}`)] : []),
      ...(expired.length > 10 ? ['Gli altri lotti scaduti sono nel sito, in Magazzino › Lotti.'] : []),
      ...(soon.length > 0 ? ['Scadono entro 7 giorni:', ...soon.slice(0, 10).map((b) => `${batch(b)} · ${formatDate(b.expiryDate, ctx.today)}`)] : []),
      ...(soon.length > 10 ? ['Gli altri lotti in scadenza sono in Magazzino › Lotti.'] : []),
    ];
  },
};

// ── Conteggio: la quantità detta è quella FINALE ─────────────────────────────
interface CountResolved { ingredientProductId: string; name: string; countedQuantity: number; unit: string; previous: number; delta: number }
export const count: WriteAction<{ ingredientProductId: string; name: string; countedQuantity: number; unit: string }, CountResolved> = {
  id: 'inventory.count', kind: 'write', domain: 'magazzino', roles: WRITERS,
  effects: 'Porta la giacenza al conteggio reale con un movimento di rettifica nel registro. La differenza si calcola nel database sul saldo sotto lock; se il saldo è cambiato dopo il riepilogo il conteggio non si applica.',
  service: 'inventory.adjustStockToCount (record_inventory_count: saldo visto + requestKey)',
  idempotent: true,
  schema: z.object({ ingredientProductId: uuid, name: z.string(), countedQuantity: z.number().min(0).max(1_000_000), unit }).strict(),
  async preview(payload) {
    const answer = await inventory.getIngredientAnswer(payload.ingredientProductId);
    if (!answer) return blocked('Non trovo questo ingrediente nel tuo magazzino.');
    if (answer.answer.state === 'unavailable') return blocked(`Non riesco a leggere la giacenza di ${answer.name} (${answer.answer.detail}): senza il saldo corrente non registro un conteggio.`);
    const exact = answer.answer.quantity ?? 0;
    const previous = seen(exact);
    const delta = Math.round((payload.countedQuantity - previous) * 1000) / 1000;
    if (delta === 0) return { kind: 'done', message: `${answer.name}: il magazzino segna già ${qty(previous, answer.unit)}. Nessuna rettifica da registrare.` };
    return {
      kind: 'ready', title: `Conteggio di ${answer.name}`, confirmLabel: `Registra ${qty(payload.countedQuantity, answer.unit)}`.slice(0, 20),
      lines: [
        `Prima: ${qty(previous, answer.unit)}`,
        `Variazione: ${delta > 0 ? '+' : '−'}${qty(Math.abs(delta), answer.unit)}`,
        `Dopo: ${qty(payload.countedQuantity, answer.unit)}`,
        'È un conteggio: il magazzino viene portato a questo valore.',
      ],
      resolved: { ...payload, unit: answer.unit, previous: exact, delta },
      // Se il saldo cambia prima della conferma, la differenza mostrata non vale più.
      state: { previous: exact },
    };
  },
  async apply(resolved, ctx) {
    // Saldo visto nel riepilogo e chiave della proposta: il database respinge un saldo cambiato
    // e riconosce la ripetizione (risposta persa) senza un secondo movimento.
    const input = {
      ingredientProductId: resolved.ingredientProductId, countedQuantity: String(resolved.countedQuantity), unit: resolved.unit,
      expectedQuantity: String(resolved.previous), requestKey: ctx.requestKey,
    };
    const result = ctx.recovering
      ? await inventory.adjustStockToCount(input, ctx.recovering)
      : await inventory.adjustStockToCount(input);
    if (!result.replayed) {
      const level = await inventory.getLevelForIngredient(resolved.ingredientProductId);
      if (!level || Math.abs(level.currentQuantity - resolved.countedQuantity) > 0.0005) {
        throw new DatabaseError('La giacenza riletta non corrisponde al conteggio: controlla il magazzino dal sito.');
      }
    }
    return {
      lines: [
        `${resolved.name}: conteggio salvato.`,
        `Prima ${qty(result.previousQuantity, result.unit)} · variazione ${result.delta > 0 ? '+' : '−'}${qty(Math.abs(result.delta), result.unit)} · contato ${qty(result.newQuantity, result.unit)}.`,
      ],
    };
  },
};

// ── Scarto di materia prima ──────────────────────────────────────────────────
interface WasteResolved { ingredientProductId: string; name: string; quantity: number; unit: string; reason: string; previous: number }
export const waste: WriteAction<{ ingredientProductId: string; name: string; quantity: number; unit: string; reason: string }, WasteResolved> = {
  id: 'inventory.waste', kind: 'write', domain: 'magazzino', roles: WRITERS,
  effects: 'Registra uno scarto di materia prima: movimento negativo nel registro del magazzino e scarico dai lotti (prima quelli che scadono prima, scaduti inclusi) nella stessa transazione. La quota senza lotto resta dichiarata.',
  service: 'inventory.recordStockExit (record_stock_exit: registro + lotti, requestKey)',
  idempotent: true,
  schema: z.object({ ingredientProductId: uuid, name: z.string(), quantity: z.number().positive().max(1_000_000), unit, reason: z.enum(['Danneggiato', 'Scaduto', 'Altro']) }).strict(),
  async preview(payload) {
    const answer = await inventory.getIngredientAnswer(payload.ingredientProductId);
    if (!answer) return blocked('Non trovo questo ingrediente nel tuo magazzino.');
    if (answer.answer.quantity === null) return blocked(`${answer.name}: giacenza non disponibile (${answer.answer.detail}). Non registro uno scarto senza un saldo di partenza.`);
    const previous = seen(answer.answer.quantity);
    if (payload.quantity > previous + 0.0005) {
      return blocked(`${answer.name}: in magazzino risultano ${qty(previous, answer.unit)}, meno dei ${qty(payload.quantity, answer.unit)} da scartare. Se il magazzino è sbagliato, dimmi prima quanto ne hai contato.`);
    }
    return {
      kind: 'ready', title: `Scarto di ${answer.name}`, confirmLabel: `Scarta ${qty(payload.quantity, answer.unit)}`.slice(0, 20),
      lines: [
        `Motivo: ${payload.reason.toLowerCase()}`,
        `Prima: ${qty(previous, answer.unit)}`,
        `Variazione: −${qty(payload.quantity, answer.unit)}`,
        `Dopo: ${qty(Math.round((previous - payload.quantity) * 1000) / 1000, answer.unit)}`,
      ],
      resolved: { ...payload, unit: answer.unit, previous },
      state: { previous },
    };
  },
  async apply(resolved, ctx) {
    // R4 (092): registro e lotti nella stessa transazione, con la chiave della proposta
    // (un reinvio non scarta due volte). I lotti toccati e la quota senza lotto si dichiarano.
    const input = {
      ingredientProductId: resolved.ingredientProductId, kind: 'waste',
      quantity: resolved.quantity, unit: resolved.unit, notes: `Scarto da ${channelLabel(ctx)}: ${resolved.reason}`, requestKey: ctx.requestKey,
    };
    const exit = ctx.recovering
      ? await inventory.recordStockExit(input, ctx.recovering)
      : await inventory.recordStockExit(input);
    return {
      lines: [
        `${resolved.name}: scarto di ${qty(exit.quantity, exit.unit)} salvato (${resolved.reason.toLowerCase()})${exit.replayed ? ' — già registrato prima, non ripetuto' : ''}.`,
        ...exit.lots.map((l) => `• dal lotto ${l.lotNumber ?? 'senza numero'} (scade il ${formatDate(l.expiryDate)}): ${qty(l.quantity, l.unit)}`),
        ...(exit.untrackedQuantity > 0 ? [`• ${qty(exit.untrackedQuantity, exit.unit)} senza lotto: nel registro la quantità c'era, nei lotti no.`] : []),
        `${exit.replayed ? 'Dopo questo scarto' : 'Adesso in magazzino'}: ${qty(exit.qtyAfter, exit.unit)}.`,
      ],
    };
  },
};
