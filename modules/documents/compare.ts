// =============================================================================
// modules/documents/compare.ts — confronto ORDINATO · RICEVUTO · DOCUMENTATO.
// Modulo PURO e testato (`__tests__/compare.test.ts`). Reduction System R3.
//
// Tre dati restano distinti e ciascuno ha la sua fonte:
//   • ordinato     → riga d'ordine;
//   • ricevuto     → carichi contabilizzati dai ricevimenti (dichiarazione
//                    dell'operatore, mai il documento);
//   • documentato  → righe del DDT o della fattura.
//
// Regole:
//   1. Le quantità si confrontano NELL'UNITÀ DELLA RIGA D'ORDINE. 5 g e 5 kg non
//      sono uguali; kg e pezzi non si confrontano (anomalia di unità, mai un
//      confronto fra numeri nudi).
//   2. I prezzi si confrontano per la stessa unità: €/kg del documento contro
//      €/g dell'ordine si portano a €/g prima di guardare la differenza.
//   3. Consegne parziali: un DDT con MENO dell'ordinato non è un'anomalia, è una
//      consegna parziale (nota, con il residuo). È un'anomalia il TOTALE dei DDT
//      oltre l'ordinato, o un DDT diverso da ciò che è stato caricato dal suo
//      ricevimento.
//   4. Fatture cumulative: la fattura si confronta con il RICEVUTO complessivo
//      della riga d'ordine, sommando le altre fatture dello stesso ordine.
//   3b. Un DDT senza un ricevimento suo si confronta con il RICEVUTO dell'ordine:
//      se il totale dei DDT non coincide con ciò che risulta a magazzino (merce
//      non ancora registrata, o un altro DDT non ancora archiviato) il documento
//      non ha differenze sue ma NON è verificato. Il confronto si rifà da solo
//      quando arriva la merce o l'altro DDT (service.refreshOrderComparisons).
//   5. Una riga copiata dall'ordine non è una fonte indipendente: il documento
//      non può risultare «verificato» grazie a lei. Una lettura parziale (foto
//      tagliata) nemmeno, e non dichiara righe mancanti.
// =============================================================================

import { unitConversionFactor } from '@/lib/units';
import type { AnomalyType, DocumentLineSource, DocumentType, ReadingCoverage, UnitOfMeasure } from '@/lib/database.types';
import { commonItem } from './matching';

export interface CompareDocLine {
  id: string;
  orderLineItemId: string | null;
  ingredientProductId: string | null;
  description: string;
  quantity: number | null;
  unit: UnitOfMeasure | null;
  docQuantity?: number | null;
  docUnit?: string | null;
  unitPrice: number | null;
  source: DocumentLineSource;
}

export interface CompareOrderLine {
  id: string;
  ingredientProductId: string;
  name: string | null;
  ordered: number;
  unit: UnitOfMeasure;
  /** Prezzo per unità della riga d'ordine. */
  unitPrice: number | null;
  /** Totale caricato a magazzino dai ricevimenti dell'ordine, nell'unità della riga. */
  received: number;
}

export interface CompareInput {
  documentType: DocumentType;
  coverage: ReadingCoverage | null;
  totalAmount: number | null;
  lines: ReadonlyArray<CompareDocLine>;
  orderLines: ReadonlyArray<CompareOrderLine>;
  /** Quantità già dichiarate dagli ALTRI documenti dello stesso tipo sullo stesso ordine, per riga d'ordine (unità della riga). */
  otherDocumented: ReadonlyMap<string, number>;
  /**
   * Caricato dal ricevimento collegato a QUESTO documento, per riga d'ordine
   * (unità della riga). `null` = nessun ricevimento collegato, o ancora nulla
   * di contabilizzato: non c'è un ricevuto con cui confrontare questo DDT.
   */
  receivedOnOwnReceipt: ReadonlyMap<string, number> | null;
}

export type VerificationLimit = 'order_copy' | 'partial_reading' | 'received_differs' | 'unmatched_lines';

export interface CompareAnomaly {
  anomalyType: AnomalyType;
  description: string;
  expectedValue: string | null;
  actualValue: string | null;
}

export interface CompareLineResult {
  lineId: string;
  orderLineItemId: string | null;
  ingredientProductId: string | null;
  /** Differenza del documentato complessivo rispetto all'ordinato, nell'unità della riga d'ordine. */
  quantityVariance: number | null;
  /** Differenza di prezzo per unità della riga d'ordine. */
  priceVariance: number | null;
  matched: boolean;
}

/** Le tre cifre di una riga d'ordine, come le mostra il sito e le dice l'agente. */
export interface CompareFigure {
  orderLineItemId: string;
  name: string;
  unit: UnitOfMeasure;
  ordered: number;
  received: number;
  /** Questo documento. */
  documented: number;
  /** Gli altri documenti dello stesso tipo sullo stesso ordine. */
  documentedElsewhere: number;
}

export interface CompareResult {
  status: 'matched' | 'anomaly' | 'unverified';
  limit: VerificationLimit | null;
  lines: CompareLineResult[];
  anomalies: CompareAnomaly[];
  notes: string[];
  figures: CompareFigure[];
}

const QTY_EPS = 0.0005;
const round4 = (n: number) => Math.round(n * 10000) / 10000;
const round8 = (n: number) => Math.round(n * 1e8) / 1e8;

function fmt(n: number): string {
  return String(round4(n)).replace('.', ',');
}
const q = (n: number, unit: string) => `${fmt(n)} ${unit}`;

/** Prezzo leggibile senza perdere le frazioni piccole (0,00045 €/g non diventa 0,0005). */
export function formatComparePrice(price: number, unit: string): string {
  const digits = price !== 0 && Math.abs(price) < 0.01 ? 6 : 4;
  return `€${price.toFixed(digits).replace('.', ',')}/${unit}`;
}

/** Soglia di anomalia sul prezzo: 1% del prezzo ordinato, minimo un centesimo NELL'UNITÀ DEL DOCUMENTO. */
function priceThreshold(orderedPrice: number, docToOrderFactor: number): number {
  return Math.max(0.01 / docToOrderFactor, Math.abs(orderedPrice) * 0.01);
}

const KIND: Partial<Record<DocumentType, string>> = { delivery_note: 'DDT', invoice: 'fattura' };

export function compareDocument(input: CompareInput): CompareResult {
  const anomalies: CompareAnomaly[] = [];
  const notes: string[] = [];
  const lines: CompareLineResult[] = [];
  const used = new Set<string>();
  /** Documentato da QUESTO documento per riga d'ordine (più righe o più lotti si sommano). */
  const documented = new Map<string, number>();
  const kind = KIND[input.documentType] ?? 'documento';
  const isDelivery = input.documentType === 'delivery_note';
  const isInvoice = input.documentType === 'invoice';

  for (const line of input.lines) {
    const matches = (o: CompareOrderLine) => commonItem(line, o);
    const target =
      (line.orderLineItemId && input.orderLines.find(o => o.id === line.orderLineItemId && matches(o))) ||
      input.orderLines.find(o => !used.has(o.id) && matches(o)) ||
      (line.ingredientProductId && input.orderLines.find(matches)) ||
      null;

    // Una confezione non convertita e una quantità illeggibile non valgono zero.
    // La riga resta visibile senza entrare nella somma o generare una seconda mancanza.
    if (line.quantity === null || line.unit === null) {
      if (target) used.add(target.id);
      const printed = line.docQuantity ?? line.quantity;
      anomalies.push({
        anomalyType: target ? 'unit_mismatch' : 'extra_item',
        description: `${line.description} · ${printed === null ? 'Quantità da verificare' : 'Unità da verificare prima del confronto'}.`,
        expectedValue: target ? q(target.ordered, target.unit) : null,
        actualValue: printed === null ? null : q(printed, line.docUnit ?? line.unit ?? '').trim(),
      });
      lines.push({ lineId: line.id, orderLineItemId: target?.id ?? null, ingredientProductId: target?.ingredientProductId ?? line.ingredientProductId, quantityVariance: null, priceVariance: null, matched: false });
      continue;
    }
    if (!target) {
      anomalies.push({
        anomalyType: 'extra_item',
        description: `"${line.description}" non corrisponde ad alcuna riga dell'ordine.`,
        expectedValue: null,
        actualValue: q(line.quantity, line.unit),
      });
      lines.push({ lineId: line.id, orderLineItemId: null, ingredientProductId: line.ingredientProductId, quantityVariance: null, priceVariance: null, matched: false });
      continue;
    }
    used.add(target.id);

    const factor = unitConversionFactor(line.unit, target.unit);
    if (factor === null) {
      anomalies.push({
        anomalyType: 'unit_mismatch',
        description: `${line.description}: il documento è in ${line.unit}, l'ordine in ${target.unit}. Le due quantità non si possono confrontare.`,
        expectedValue: q(target.ordered, target.unit),
        actualValue: q(line.quantity, line.unit),
      });
      lines.push({ lineId: line.id, orderLineItemId: target.id, ingredientProductId: target.ingredientProductId, quantityVariance: null, priceVariance: null, matched: false });
      continue;
    }

    const inOrderUnit = round4(line.quantity * factor);
    documented.set(target.id, round4((documented.get(target.id) ?? 0) + inOrderUnit));

    let priceVariance: number | null = null;
    if (line.unitPrice !== null && target.unitPrice !== null) {
      const perOrderUnit = line.unitPrice / factor;
      priceVariance = round8(perOrderUnit - target.unitPrice);
      if (Math.abs(priceVariance) > priceThreshold(target.unitPrice, factor)) {
        const pct = target.unitPrice > 0 ? Math.round((priceVariance / target.unitPrice) * 1000) / 10 : null;
        // Il prezzo si mostra nell'unità del documento: è quella che l'operatore ha davanti.
        anomalies.push({
          anomalyType: 'price_mismatch',
          description: `${line.description}: prezzo documento diverso dallo snapshot ordine${pct !== null ? ` (${pct > 0 ? '+' : ''}${String(pct).replace('.', ',')}%)` : ''}.`,
          expectedValue: formatComparePrice(target.unitPrice * factor, line.unit),
          actualValue: formatComparePrice(line.unitPrice, line.unit),
        });
      }
    }
    lines.push({ lineId: line.id, orderLineItemId: target.id, ingredientProductId: target.ingredientProductId, quantityVariance: null, priceVariance, matched: true });
  }

  // Quantità: una valutazione per RIGA D'ORDINE, sul documentato complessivo.
  const figures: CompareFigure[] = [];
  const receivedDiffers: string[] = [];
  for (const o of input.orderLines) {
    const here = documented.get(o.id);
    const elsewhere = round4(input.otherDocumented.get(o.id) ?? 0);
    const label = o.name ?? 'Riga ordine';
    if (here === undefined) {
      if (!used.has(o.id)) {
        if (input.coverage === 'partial') continue; // fonte tagliata: una riga che non leggo non è una riga che manca
        if (isDelivery || isInvoice) {
          const residual = round4(o.ordered - (isDelivery ? elsewhere : o.received));
          if (isDelivery && residual > QTY_EPS) notes.push(`${label}: non è in questa consegna, restano attesi ${q(residual, o.unit)}.`);
          if (isInvoice && round4(o.received - elsewhere) > QTY_EPS) notes.push(`${label}: ricevuti ${q(o.received, o.unit)}, non ancora in fattura ${q(round4(o.received - elsewhere), o.unit)}.`);
        } else {
          anomalies.push({
            anomalyType: 'missing_item',
            description: `"${label}" ordinato ma assente dal documento.`,
            expectedValue: q(o.ordered, o.unit),
            actualValue: null,
          });
        }
      }
      continue;
    }

    const total = round4(here + elsewhere);
    figures.push({ orderLineItemId: o.id, name: label, unit: o.unit, ordered: o.ordered, received: o.received, documented: here, documentedElsewhere: elsewhere });
    const variance = round4(total - o.ordered);
    for (const l of lines) if (l.orderLineItemId === o.id && l.matched) l.quantityVariance = variance;

    if (isDelivery) {
      const own = input.receivedOnOwnReceipt?.get(o.id);
      if (own !== undefined && Math.abs(own - here) > QTY_EPS) {
        anomalies.push({
          anomalyType: 'received_mismatch',
          description: `${label}: il DDT dichiara una quantità diversa da quella caricata a magazzino dal suo ricevimento.`,
          expectedValue: `ricevuti ${q(own, o.unit)}`,
          actualValue: `sul DDT ${q(here, o.unit)}`,
        });
      } else if (input.receivedOnOwnReceipt === null && Math.abs(total - o.received) > QTY_EPS) {
        // Nessun ricevimento di questo DDT: resta il ricevuto dell'ordine. La causa
        // più comune è la merce non ancora registrata, quindi non è un'anomalia
        // del documento: è un confronto che non si può ancora chiudere.
        receivedDiffers.push(total > o.received
          ? `${label}: sui DDT ${q(total, o.unit)}, a magazzino risultano ricevuti ${q(o.received, o.unit)}. Registra l'arrivo e il confronto si aggiorna.`
          : `${label}: a magazzino risultano ricevuti ${q(o.received, o.unit)}, i DDT ne documentano ${q(total, o.unit)}. Manca un DDT?`);
      }
      if (variance > QTY_EPS) {
        anomalies.push({
          anomalyType: 'quantity_mismatch',
          description: `${label}: consegnato in totale più dell'ordinato${elsewhere > 0 ? ` (questo DDT ${q(here, o.unit)}, altri DDT ${q(elsewhere, o.unit)})` : ''}.`,
          expectedValue: q(o.ordered, o.unit),
          actualValue: q(total, o.unit),
        });
      } else if (variance < -QTY_EPS) {
        notes.push(`${label}: consegna parziale, ${q(total, o.unit)} di ${q(o.ordered, o.unit)}${elsewhere > 0 ? ` (questo DDT ${q(here, o.unit)})` : ''}. Restano attesi ${q(-variance, o.unit)}.`);
      }
    } else if (isInvoice) {
      if (total - o.received > QTY_EPS) {
        anomalies.push({
          anomalyType: 'received_mismatch',
          description: `${label}: fatturato più di quanto risulta ricevuto${elsewhere > 0 ? ` (questa fattura ${q(here, o.unit)}, altre fatture ${q(elsewhere, o.unit)})` : ''}.`,
          expectedValue: `ricevuti ${q(o.received, o.unit)}`,
          actualValue: `fatturati ${q(total, o.unit)}`,
        });
      } else if (variance > QTY_EPS) {
        anomalies.push({
          anomalyType: 'quantity_mismatch',
          description: `${label}: fatturato in totale più dell'ordinato.`,
          expectedValue: q(o.ordered, o.unit),
          actualValue: q(total, o.unit),
        });
      } else if (o.received - total > QTY_EPS) {
        notes.push(`${label}: fatturati ${q(total, o.unit)} su ${q(o.received, o.unit)} ricevuti. Restano da fatturare ${q(round4(o.received - total), o.unit)}.`);
      }
    } else if (Math.abs(variance) > QTY_EPS) {
      anomalies.push({
        anomalyType: 'quantity_mismatch',
        description: `${label}: quantità documento diversa dall'ordinato.`,
        expectedValue: q(o.ordered, o.unit),
        actualValue: q(total, o.unit),
      });
    }
  }

  // Coerenza interna: totale dichiarato contro somma delle righe (solo se tutte hanno un prezzo e la lettura è completa).
  if (input.totalAmount !== null && input.coverage !== 'partial' && input.lines.length > 0
      && input.lines.every((l): l is CompareDocLine & { quantity: number; unitPrice: number } =>
        l.quantity !== null && l.unit !== null && l.unitPrice !== null)) {
    const linesTotal = input.lines.reduce((s, l) => s + l.quantity * l.unitPrice, 0);
    if (Math.abs(linesTotal - input.totalAmount) > 0.01) {
      anomalies.push({
        anomalyType: 'total_mismatch',
        description: 'Il totale dichiarato non coincide con la somma delle righe.',
        expectedValue: `€${linesTotal.toFixed(2)}`,
        actualValue: `€${input.totalAmount.toFixed(2)}`,
      });
    }
  }

  // Limiti della verifica: valgono solo quando non ci sono già differenze da guardare.
  let limit: VerificationLimit | null = null;
  const matched = lines.filter((l) => l.matched);
  const copied = matched.length > 0 && matched.every((l) => input.lines.find((d) => d.id === l.lineId)?.source === 'order_copy');
  if (input.coverage === 'partial') {
    limit = 'partial_reading';
    notes.push(`La lettura di questo ${kind} è parziale: confronto solo le righe leggibili e non lo dichiaro verificato.`);
  } else if (copied) {
    limit = 'order_copy';
    notes.push(`Le righe di questo ${kind} sono copiate dall'ordine: il confronto non verifica nulla finché non vengono controllate sul documento.`);
  } else if (matched.length !== lines.length || !matched.length) {
    limit = 'unmatched_lines';
  } else if (receivedDiffers.length > 0) {
    limit = 'received_differs';
  }
  notes.push(...receivedDiffers);

  const status = anomalies.length > 0 ? 'anomaly' : limit ? 'unverified' : 'matched';
  return { status, limit, lines, anomalies, notes, figures };
}

export const VERIFICATION_LIMIT_LABEL: Record<VerificationLimit, string> = {
  order_copy: 'Righe copiate dall\'ordine: da controllare sul documento',
  partial_reading: 'Lettura parziale: documento non verificabile per intero',
  unmatched_lines: 'Abbinamento delle righe da completare',
  received_differs: 'I DDT di questo ordine non coincidono con il ricevuto a magazzino',
};
