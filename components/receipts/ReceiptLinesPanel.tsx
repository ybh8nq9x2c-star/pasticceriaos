'use client';

// =============================================================================
// <ReceiptLinesPanel> — righe del ricevimento. V2: revisione SOLO delle
// eccezioni (review.ts): prima le righe da verificare con il motivo, poi le
// righe pulite raccolte in un gruppo. Per riga: «Tutta la riga», residuo
// «ordinato / già arrivato / ancora da ricevere», salvataggio progressivo
// (all'uscita dal campo) con esito visibile, associazione e cambio prodotto.
// Nessuna scrittura qui muove stock: tutto resta in bozza fino a
// «Conferma e aggiorna magazzino».
// Mobile-first: card per riga; nessuna tabella sotto md.
// =============================================================================

import { Fragment, useCallback, useEffect, useMemo, useRef, useState, useTransition } from 'react';
import Link from 'next/link';
import { AlertTriangle, CheckCheck, Layers, PackagePlus, Save } from 'lucide-react';
import { documentLineFacts } from '@/modules/goods-receipts/document-line';
import { gs1DetailRows } from '@/modules/goods-receipts/gs1';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Input, Select } from '@/components/ui/Input';
import { Modal } from '@/components/ui/Modal';
import { EmptyState } from '@/components/ui/EmptyState';
import {
  addManualLineAction,
  createProductFromLineAction,
  fillWholeLineAction,
  resolveLineProductAction,
  updateLineAction,
} from '@/modules/goods-receipts/actions';
import {
  LINE_STATUS_LABELS,
  type ReceiptDetail,
  type ReceiptLineView,
  type ReceiptMode,
} from '@/modules/goods-receipts/types';
import type { CatalogProductRef } from '@/modules/goods-receipts/matching';
import {
  ISSUE_COPY,
  arrivalFields,
  documentedQuantity,
  newLotLineIds,
  canFillExpected,
  lineShortage,
  orderLineResidual,
  orderResiduals,
  partitionForReview,
  partitionPractice,
  type LineIssue,
  type LineResidual,
  type PracticeCheck,
} from '@/modules/goods-receipts/review';
import { convertQty } from '@/modules/goods-receipts/units';
import { RECEIPT_LINE_BADGE } from '@/lib/status';
import { IDLE_STATE, UNIT_LABELS, UNIT_SHORT, cn, type ActionState } from '@/lib/utils';
import { receiptLineFacts } from '@/lib/fact-state';
import { QuantityFact } from '@/components/ui/QuantityFact';
import { formatQuantityFull } from '@/lib/units';
import { useReceiptDraft } from './ReceiptDraftContext';
import type { UnitOfMeasure } from '@/lib/database.types';
import { FACT_LABELS } from '@/lib/fact-state';

const UNITS: UnitOfMeasure[] = ['g', 'kg', 'ml', 'l', 'pz', 'bustina', 'foglio'];

export function ReceiptLinesPanel({
  receiptId,
  mode,
  lines,
  catalog,
  editable,
  orderLines = {},
  originalHref = null,
  invoice = false,
}: {
  receiptId: string;
  mode: ReceiptMode;
  lines: ReceiptLineView[];
  catalog: CatalogProductRef[];
  editable: boolean;
  orderLines?: ReceiptDetail['orderLines'];
  /** 4C — la foto del DDT archiviata (pagina del documento, link firmato lato server): accanto alle differenze. */
  originalHref?: string | null;
  invoice?: boolean;
}) {
  const productUnits = useMemo(() => new Map(catalog.map((p) => [p.id, p.unit] as const)), [catalog]);
  // 4C — pratica di un DDT letto: prima le differenze, poi le righe «come sul DDT»; il resto (righe non
  // da DDT o già toccate) con la revisione di sempre. Stessa definizione della chat e del servizio.
  const residuals = useMemo(() => orderResiduals(lines, orderLines), [lines, orderLines]);
  const { practice, review } = useMemo(() => {
    const practice = invoice ? null : partitionPractice(lines, orderLines, productUnits);
    return { practice, review: partitionForReview(practice ? practice.others : lines, productUnits, residuals) };
  }, [lines, orderLines, productUnits, residuals, invoice]);
  const newLots = useMemo(() => newLotLineIds(lines), [lines]);
  const [highlight, setHighlight] = useState<string | null>(null);
  const firstDifference = useRef(practice?.differences[0]?.line.id ?? null);

  // V7 — «Riprendi dalla riga» (ADR 011 D4: l'ultima riga è sul server, scritta
  // da touchReceipt a ogni salvataggio): arrivando con #receipt-line-<id> la riga può
  // stare nel gruppo «Pronte» chiuso; lo si apre e la si porta in vista.
  // 4C — `?differenze` (il collegamento della chat, che sopravvive al login): la PRIMA differenza,
  // calcolata adesso dalla pagina, non una riga decisa quando è partito il messaggio.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const hash = window.location.hash.slice(1);
    let id = hash.startsWith('receipt-line-') ? hash : '';
    if (!id && new URLSearchParams(window.location.search).has('differenze') && firstDifference.current) {
      id = `receipt-line-${firstDifference.current}`;
      setHighlight(firstDifference.current);
    }
    if (!id) return;
    const el = document.getElementById(id);
    const det = el?.closest('details');
    if (det && !det.open) det.open = true;
    el?.scrollIntoView({ block: 'center' });
    el?.focus({ preventScroll: true });
  }, []);

  const renderRow = (line: ReceiptLineView, issues: LineIssue[], check: PracticeCheck | null = null) => (
    <LineRow
      invoice={invoice}
      key={`${line.id}:${line.qtyPosted}`}
      line={line}
      issues={issues}
      isNewLot={newLots.has(line.id)}
      residual={line.orderLineItemId ? residuals.get(line.orderLineItemId) ?? null : null}
      orderLine={line.orderLineItemId ? orderLines[line.orderLineItemId] ?? null : null}
      check={check}
      highlight={highlight === line.id && check?.kind === 'difference'}
      receiptId={receiptId}
      mode={mode}
      catalog={catalog}
      editable={editable}
    />
  );

  return (
    <section id="receipt-lines" aria-label="Righe del ricevimento" className="scroll-mt-20 bg-surface-2 rounded-lg border border-border shadow-sm">
      <header className="flex items-center justify-between gap-3 px-4 py-3 border-b border-divider">
        <h2 className="text-md font-semibold text-ink">Righe</h2>
        <span className="text-xs text-ink-muted">
          {lines.length} rig{lines.length === 1 ? 'a' : 'he'}
          {editable && lines.length > 0 && practice && (
            <> · {practice.differences.length} {practice.differences.length === 1 ? 'differenza' : 'differenze'} · {practice.asDocument.length} come sul DDT</>
          )}
          {editable && lines.length > 0 && (!practice || review.exceptions.length > 0) && (
            <> · {review.exceptions.length} {FACT_LABELS.to_verify.toLowerCase()}</>
          )}
          {editable && lines.length > 0 && <> · {review.clean.length} pronte</>}
        </span>
      </header>

      {lines.length === 0 ? (
        <EmptyState
          title="Nessuna riga ancora"
          description="Scansiona i colli, aggiungi le righe a mano qui sotto oppure collega un ordine: le righe attese arrivano dall'ordine."
          bare
        />
      ) : !editable ? (
        <ul className="divide-y divide-divider">{lines.map((l) => renderRow(l, []))}</ul>
      ) : (
        <>
          {practice && practice.differences.length > 0 && (
            <div data-testid="receipt-practice-differences">
              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-4 pt-3 pb-1">
                <p className="text-xs font-semibold text-warning-strong">Differenze dal DDT · {practice.differences.length}</p>
                {originalHref && (
                  <Link href={originalHref} className="inline-flex min-h-[44px] items-center text-sm font-semibold text-primary link" data-testid="receipt-practice-original">
                    Foto del DDT →
                  </Link>
                )}
              </div>
              <ul className="divide-y divide-divider">
                {practice.differences.map((d) => renderRow(d.line, [], d.check))}
              </ul>
            </div>
          )}
          {practice && practice.asDocument.length > 0 && (
            <details open={practice.differences.length === 0} className="group border-t border-divider" data-testid="receipt-practice-as-document">
              <summary className="flex min-h-[44px] cursor-pointer select-none items-center gap-2 px-4 py-2 text-sm font-medium text-ink">
                <CheckCheck size={16} aria-hidden="true" className="text-info-strong" />
                Come sul DDT · {practice.asDocument.length} rig{practice.asDocument.length === 1 ? 'a' : 'he'}: il documento riporta ciò che l&apos;ordine aspetta
                <span className="ml-auto text-xs text-ink-muted group-open:hidden">Controlla</span>
              </summary>
              <ul className="divide-y divide-divider">{practice.asDocument.map((a) => renderRow(a.line, [], a.check))}</ul>
            </details>
          )}
          {review.exceptions.length > 0 && (
            <div>
              <p className="px-4 pt-3 pb-1 text-xs font-semibold text-warning-strong">
                {FACT_LABELS.to_verify} · {review.exceptions.length}
              </p>
              <ul className="divide-y divide-divider">
                {review.exceptions.map((e) => renderRow(e.line, e.issues))}
              </ul>
            </div>
          )}
          {review.clean.length > 0 && (
            <details open={review.exceptions.length === 0} className="group border-t border-divider">
              <summary className="flex min-h-[44px] cursor-pointer select-none items-center gap-2 px-4 py-2 text-sm font-medium text-ink">
                <CheckCheck size={16} aria-hidden="true" className="text-success-strong" />
                Pronte · {review.clean.length} rig{review.clean.length === 1 ? 'a' : 'he'} come attese
                <span className="ml-auto text-xs text-ink-muted group-open:hidden">Mostra</span>
              </summary>
              <ul className="divide-y divide-divider">{review.clean.map((l) => renderRow(l, []))}</ul>
            </details>
          )}
        </>
      )}

      {editable && <AddLineForm receiptId={receiptId} mode={mode} catalog={catalog} />}
    </section>
  );
}

// ─────────────────────────────────────────────────────────────────────────────

type SaveState = 'idle' | 'saving' | 'saved' | 'failed';

function LineRow({
  invoice,
  line,
  issues,
  isNewLot,
  residual,
  orderLine = null,
  check = null,
  highlight = false,
  receiptId,
  mode,
  catalog,
  editable,
}: {
  line: ReceiptLineView;
  invoice: boolean;
  issues: LineIssue[];
  isNewLot: boolean;
  residual: LineResidual | null;
  /** 4C — la riga d'ordine che questa riga evade: «ordinato» viene da qui, non dall'atteso. */
  orderLine?: { ordered: number; received: number; unit: UnitOfMeasure } | null;
  /** 4C — esito della pratica del DDT (differenza o «come sul DDT»); null fuori dalla pratica. */
  check?: PracticeCheck | null;
  /** 4C — la prima differenza aperta dal collegamento della chat. */
  highlight?: boolean;
  receiptId: string;
  mode: ReceiptMode;
  catalog: CatalogProductRef[];
  editable: boolean;
}) {
  const draft = useReceiptDraft();
  const fields = arrivalFields(line);
  const [qty, setQty] = useState(fields.qty);
  const [lot, setLot] = useState(fields.lot);
  const [expiry, setExpiry] = useState(fields.expiry);
  const [changeProductOpen, setChangeProductOpen] = useState(false);
  const [discrepancyOpen, setDiscrepancyOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [state, setState] = useState<ActionState>(IDLE_STATE);
  const [saveState, setSaveState] = useState<SaveState>('idle');
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const inflight = useRef<{ key: string; promise: Promise<boolean> } | null>(null);

  // Il server ha cambiato la riga (Tutta la riga, scansione, «Segna tutto
  // arrivato»): riallinea i campi che l'operatore non stava modificando.
  const [prevLine, setPrevLine] = useState(line);
  if (prevLine !== line) {
    const previous = arrivalFields(prevLine);
    if (qty === previous.qty) setQty(fields.qty);
    if (lot === previous.lot) setLot(fields.lot);
    if (expiry === previous.expiry) setExpiry(fields.expiry);
    setPrevLine(line);
  }

  const shortage = lineShortage(line, residual);
  const facts = receiptLineFacts(line, shortage);
  const dirty = qty !== fields.qty || lot !== fields.lot || expiry !== fields.expiry;
  const amount = Number(qty.replace(',', '.'));
  const waitingForAmount = line.qtyPosted > 0 && !(amount > 0);
  const proposed = orderLine && amount > 0 && Number.isFinite(amount)
    ? orderLineResidual(orderLine, [{ qtyReceived: amount, qtyPosted: 0, unit: line.unit }])
    : null;
  const canFillWhole = editable && !!line.productId && canFillExpected(line, residual);

  function run(action: (prev: ActionState, fd: FormData) => Promise<ActionState>, fd: FormData) {
    fd.set('mode', mode);
    fd.set('receiptId', receiptId);
    startTransition(async () => setState(await action(IDLE_STATE, fd)));
  }

  // Salvataggio progressivo: all'uscita dal campo, con «Salva» e prima della
  // conferma (flush). Stesso payload in volo → stessa promessa (niente doppioni).
  const save = useCallback((): Promise<boolean> => {
    const key = `${qty}|${lot}|${expiry}`;
    if (inflight.current?.key === key) return inflight.current.promise;
    const fd = new FormData();
    fd.set('mode', mode);
    fd.set('receiptId', receiptId);
    fd.set('lineId', line.id);
    fd.set('qtyArrived', qty);
    fd.set('seenPosted', String(line.qtyPosted));
    fd.set('lotNumber', lot);
    fd.set('expiryDate', expiry);
    setSaveState('saving');
    const promise = updateLineAction(IDLE_STATE, fd).then((res) => {
      setState(res);
      const ok = res.status === 'success';
      setSaveState(ok ? 'saved' : 'failed');
      if (ok) setSavedAt(new Date().toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' }));
      inflight.current = null;
      return ok;
    });
    inflight.current = { key, promise };
    return promise;
  }, [qty, lot, expiry, mode, receiptId, line.id, line.qtyPosted]);

  // Solo le funzioni stabili del contesto nelle dipendenze: l'oggetto `draft`
  // cambia a ogni modifica del conteggio e farebbe girare gli effetti a vuoto.
  const { setDirty, registerFlush } = draft;
  useEffect(() => {
    setDirty(line.id, dirty);
  }, [setDirty, line.id, dirty]);
  useEffect(() => {
    registerFlush(line.id, save);
  }, [registerFlush, line.id, save]);
  useEffect(
    () => () => {
      registerFlush(line.id, null);
      setDirty(line.id, false);
    },
    [registerFlush, setDirty, line.id],
  );

  function onFieldBlur() {
    if (dirty) void save();
  }

  function fillWhole() {
    const fd = new FormData();
    fd.set('lineId', line.id);
    run(fillWholeLineAction, fd);
  }

  function associate(productId: string) {
    if (!productId) return;
    const fd = new FormData();
    fd.set('lineId', line.id);
    fd.set('productId', productId);
    run(resolveLineProductAction, fd);
    setChangeProductOpen(false);
  }

  const showProductPicker = editable && (!line.productId || changeProductOpen) && line.qtyPosted === 0;
  // 094: ciò che la riga dice del documento da cui viene (stessi fatti del riepilogo in chat).
  const doc = documentLineFacts(line, invoice);
  // 4C: ordinato · sul DDT · arrivato, sulla stessa riga (righe nate da un DDT letto).
  const compare = line.documentKey ? compareText(line, orderLine, invoice) : null;
  const whys = check?.kind === 'difference' ? check.why.filter((w) => w !== (line.openReason ?? '').trim()) : [];

  return (
    <li
      id={`receipt-line-${line.id}`}
      tabIndex={-1}
      className={cn(
        'px-4 py-3 space-y-2 scroll-mt-24 focus:outline-none target:ring-2 target:ring-inset target:ring-danger focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-danger',
        line.lineStatus === 'discrepancy' && 'bg-danger-light/50',
        highlight && 'ring-2 ring-inset ring-warning-strong bg-warning-light/40',
      )}
      data-practice={check?.kind}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-medium text-ink truncate">
            {line.productName ?? line.rawProductName}
          </p>
          <p className="text-xs text-ink-muted truncate">
            {[
              line.productName && line.productName !== line.rawProductName ? `${invoice ? 'In fattura' : 'DDT:'} ${line.rawProductName}` : null,
              line.sku ? `SKU ${line.sku}` : null,
              line.barcode ? `cod. ${line.barcode}` : null,
              line.lotNumber ? `lotto ${line.lotNumber}` : null,
            ]
              .filter(Boolean)
              .join(' · ') || '—'}
          </p>
          {(doc.documented || doc.basis) && (
            <p className="text-xs text-ink-muted" data-testid="receipt-line-document">
              {[doc.documented, doc.basis].filter(Boolean).join(' · ')}
            </p>
          )}
        </div>
        <Badge variant={RECEIPT_LINE_BADGE[line.lineStatus]} size="sm">
          {LINE_STATUS_LABELS[line.lineStatus]}
        </Badge>
      </div>

      {/* 094: riga rimasta aperta dal DDT. Resta visibile con il motivo, anche a ricevimento chiuso. */}
      {(doc.open || (doc.unlinked && doc.documented)) && (
        <p className="flex items-start gap-1.5 text-xs" data-testid="receipt-line-open">
          <AlertTriangle size={14} aria-hidden="true" className="shrink-0 mt-px text-warning-strong" />
          <span>
            <strong className="text-warning-strong">{doc.unlinked ? 'Da collegare.' : 'Riga aperta.'}</strong>{' '}
            <span className="text-ink-muted">
              {doc.open ?? 'Questa riga del documento non ha ancora un ingrediente: finché non la colleghi non entra a magazzino.'}
            </span>
          </span>
        </p>
      )}

      {compare && (
        <p className="text-xs text-ink" data-testid="receipt-line-compare">{compare}</p>
      )}
      {editable && whys.length > 0 && (
        <p className="flex items-start gap-1.5 text-xs" data-testid="receipt-line-difference">
          <AlertTriangle size={14} aria-hidden="true" className="shrink-0 mt-px text-warning-strong" />
          <span>
            <strong className="text-warning-strong">Differenza.</strong>{' '}
            <span className="text-ink-muted">{whys.join('; ')}. Scrivi quanto è arrivato davvero (0 se non è arrivato).</span>
          </span>
        </p>
      )}

      {isNewLot && (
        <p className="flex items-center gap-1.5 text-xs font-medium text-info-strong">
          <Layers size={14} aria-hidden="true" />
          Nuovo lotto per la stessa consegna · stessa riga d&apos;ordine
        </p>
      )}

      {/* V2: eccezioni della riga, con il motivo e il gesto successivo. */}
      {editable && issues.length > 0 && (
        <div className="space-y-1" role="group" aria-label="Da verificare su questa riga">
          {issues.map((i) => (
            <p key={i} className="flex items-start gap-1.5 text-xs">
              <AlertTriangle
                size={14}
                aria-hidden="true"
                className={cn('shrink-0 mt-px', ISSUE_COPY[i].blocking ? 'text-danger' : 'text-warning-strong')}
              />
              <span>
                <strong className={ISSUE_COPY[i].blocking ? 'text-danger' : 'text-warning-strong'}>
                  {ISSUE_COPY[i].label}.
                </strong>{' '}
                <span className="text-ink-muted">
                  {i === 'discrepancy' && line.discrepancyReason ? `${line.discrepancyReason}. ` : ''}
                  {ISSUE_COPY[i].hint}
                </span>
              </span>
            </p>
          ))}
        </div>
      )}

      {/* V1: atteso / ricevuto (bozza) / registrato come gruppi stabili
          quantità + unità + stato, cifre allineate; prossimo gesto accanto. */}
      <div className="grid grid-cols-3 gap-3 rounded-md bg-bg px-3 py-2">
        <QuantityFact
          caption={FACT_LABELS.expected}
          quantity={line.qtyExpected ?? 0}
          unit={UNIT_SHORT[line.unit]}
          fact={facts.expected}
          size="sm"
          showDetail={false}
          className={line.qtyExpected === null ? 'invisible' : undefined}
        />
        <QuantityFact
          caption="Da caricare"
          quantity={facts.pendingPost}
          unit={UNIT_SHORT[line.unit]}
          fact={facts.received}
          size="sm"
        />
        <QuantityFact
          caption="A magazzino"
          quantity={line.qtyPosted}
          unit={UNIT_SHORT[line.unit]}
          fact={facts.posted}
          size="sm"
          showDetail={false}
        />
      </div>

      {/* V2 (UX-04): residuo della riga d'ordine, su tutti i suoi lotti. */}
      {residual && !isNewLot && !compare && (
        <p className="text-xs text-ink-muted">
          Ordinato <span className="font-mono tnum text-ink">{formatQuantityFull(residual.ordered)} {UNIT_SHORT[residual.unit]}</span>
          {' · '}già arrivato <span className="font-mono tnum text-ink">{formatQuantityFull(residual.alreadyArrived)}</span>
          {residual.inDraft > 0 && (
            <>
              {' · '}in bozza <span className="font-mono tnum text-ink">{formatQuantityFull(residual.inDraft)}</span>
            </>
          )}
          {' · '}ancora da ricevere{' '}
          <span className={cn('font-mono tnum', residual.stillToReceive > 0 ? 'text-warning-strong font-semibold' : 'text-success-strong')}>
            {formatQuantityFull(residual.stillToReceive)} {UNIT_SHORT[residual.unit]}
          </span>
        </p>
      )}
      {line.qtyExpected === null && !isNewLot && (
        <p className="text-xs text-ink-muted">{line.orderLineItemId ? 'Questa riga fa parte dello stesso ordine.' : 'Riga fuori ordine: nessuna quantità attesa.'}</p>
      )}
      {!editable && line.discrepancyReason && (
        <p className="text-xs text-danger">Discrepanza: {line.discrepancyReason}</p>
      )}

      {editable && (
        <>
          {/* Associazione (riga non riconosciuta) o cambio prodotto (abbinamento
              sbagliato): la scelta salva subito, si può rifare finché nulla è a magazzino. */}
          {showProductPicker && (
            <div className="flex flex-wrap items-end gap-2 rounded-md bg-warning-light px-3 py-2">
              <Select
                label={line.productId ? 'Cambia prodotto' : 'Prodotto non riconosciuto — associa dal catalogo'}
                value=""
                onChange={(e) => associate(e.target.value)}
                disabled={pending}
                wrapClassName="flex-1 min-w-[200px]"
              >
                <option value="">Seleziona prodotto…</option>
                {catalog.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.unit})
                  </option>
                ))}
              </Select>
              {line.productId ? (
                <Button size="sm" variant="ghost" onClick={() => setChangeProductOpen(false)}>
                  Lascia com&apos;è
                </Button>
              ) : (
                <Button size="sm" variant="ghost" onClick={() => setCreateOpen(true)}>
                  <PackagePlus size={14} aria-hidden="true" /> Crea prodotto
                </Button>
              )}
            </div>
          )}

          {line.qtyPosted > 0 && (
            <p className="text-sm text-ink" data-testid="receipt-new-arrival">
              Già registrati <strong>{formatQuantityFull(line.qtyPosted)} {UNIT_SHORT[line.unit]}</strong>. Scrivi solo la nuova consegna.
              {amount > 0 && Number.isFinite(amount) && (
                <> Nuova consegna di <strong>{formatQuantityFull(amount)} {UNIT_SHORT[line.unit]}</strong>. Totale proposto {formatQuantityFull(line.qtyPosted + amount)} {UNIT_SHORT[line.unit]}.</>
              )}
              {proposed && proposed.overResidual > 0 && (
                <strong className="block text-warning-strong">
                  Restano {formatQuantityFull(proposed.inDraft - proposed.overResidual)} {UNIT_SHORT[proposed.unit]} sull’ordine.
                  {' '}{formatQuantityFull(proposed.overResidual)} {UNIT_SHORT[proposed.unit]} in più da registrare a parte.
                </strong>
              )}
            </p>
          )}
          {/* qty / lotto / scadenza. Colonne dalla larghezza della riga, non dello schermo: a 16 px sono le stesse
              di prima (4 da 768 in su, 2 a 375); con il testo grande del browser scendono invece di tagliare le etichette. */}
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,7rem),1fr))] gap-2 items-end">
            <Input
              label={`${line.qtyPosted > 0 ? 'Arrivati ora' : 'Ricevuto'} (${line.unit})`}
              inputMode="decimal"
              value={qty}
              onChange={(e) => setQty(e.target.value)}
              onBlur={onFieldBlur}
            />
            <Input label="Lotto" value={lot} disabled={waitingForAmount} onChange={(e) => setLot(e.target.value)} onBlur={onFieldBlur} placeholder="—" />
            <Input
              label="Scadenza"
              type="date"
              disabled={waitingForAmount}
              value={expiry}
              onChange={(e) => setExpiry(e.target.value)}
              onBlur={onFieldBlur}
            />
            {/* flex-1 invece di w-full: con il testo grande del browser il segnale va a capo invece di uscire dallo schermo. */}
            <div className="flex flex-wrap gap-2">
              {canFillWhole && !dirty ? (
                <Button size="sm" className="flex-1" loading={pending} onClick={fillWhole}>
                  {line.qtyPosted > 0 ? 'Tutto il residuo' : 'Tutta la riga'}
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="secondary"
                  className="flex-1"
                  disabled={!dirty}
                  loading={saveState === 'saving'}
                  onClick={() => void save()}
                >
                  <Save size={14} aria-hidden="true" /> Salva
                </Button>
              )}
              <Button
                size="sm"
                variant="ghost"
                className="text-danger"
                onClick={() => setDiscrepancyOpen(true)}
                aria-label="Segnala discrepanza su questa riga"
              >
                <AlertTriangle size={14} aria-hidden="true" />
              </Button>
            </div>
          </div>
          {line.productId && line.qtyPosted === 0 && !changeProductOpen && (
            <button
              type="button"
              onClick={() => setChangeProductOpen(true)}
              className="text-xs font-medium text-ink-muted hover:text-ink hover:underline"
            >
              Prodotto sbagliato? Cambia prodotto
            </button>
          )}
        </>
      )}

      {/* Esito al punto d'azione: Salvataggio… / Salvato / Da ritentare. */}
      {saveState === 'saving' && (
        <p role="status" className="text-xs text-ink-muted">Salvataggio…</p>
      )}
      {state.status === 'error' && (
        <p role="alert" className="text-xs text-danger">
          {saveState === 'failed' ? 'Da ritentare: non salvato. ' : ''}
          {state.error}
        </p>
      )}
      {state.status === 'success' && !dirty && saveState !== 'saving' && (
        <p role="status" className="text-xs text-success-strong">
          Salvato nella bozza{savedAt ? ` alle ${savedAt}` : ''}. Entra in magazzino quando confermi il ricevimento.
        </p>
      )}
      {dirty && saveState !== 'saving' && editable && (
        <p className="text-xs text-warning-strong">Modifiche non ancora salvate: si salvano quando esci dal campo.</p>
      )}

      {/* ── Dati GS1 rilevati (collapsible, leggera; visibile anche da chiusa) ── */}
      {(line.gs1Ai || line.sscc || line.gs1Raw) && (
        <details className="rounded-md bg-surface-offset/60 px-3 py-2">
          <summary className="cursor-pointer select-none text-xs font-medium text-ink-muted">
            Dati GS1 rilevati{line.sscc ? ' · SSCC (collo/pallet)' : ''}
          </summary>
          <dl className="mt-2 grid grid-cols-[auto,1fr] gap-x-3 gap-y-0.5 text-xs">
            {gs1DetailRows(line.gs1Ai).map((r) => (
              <Fragment key={r.code}>
                <dt className="text-ink-muted">{r.label}</dt>
                <dd className="font-mono text-ink break-all">{r.value}</dd>
              </Fragment>
            ))}
          </dl>
          {line.gs1Raw && (
            <p className="mt-2 text-xs text-ink-muted break-all">
              raw: <span className="font-mono">{line.gs1Raw}</span>
            </p>
          )}
        </details>
      )}

      {/* ── Dialog discrepanza ───────────────────────────────────────────── */}
      {/* Montati SOLO da aperti: niente N×2 istanze di Modal nel fiber tree per
          una lista lunga, e lo stato del dialog parte pulito a ogni apertura. */}
      {discrepancyOpen && (
        <DiscrepancyDialog
          onClose={() => setDiscrepancyOpen(false)}
          line={line}
          onSubmit={(reason, receivedQty) => {
            const fd = new FormData();
            fd.set('lineId', line.id);
            fd.set('qtyArrived', receivedQty);
            fd.set('seenPosted', String(line.qtyPosted));
            fd.set('discrepancyReason', reason);
            run(updateLineAction, fd);
            setDiscrepancyOpen(false);
          }}
        />
      )}

      {/* ── Modal crea prodotto al volo ──────────────────────────────────── */}
      {createOpen && (
        <CreateProductModal
          onClose={() => setCreateOpen(false)}
          line={line}
          pending={pending}
          onSubmit={(name, unit) => {
            const fd = new FormData();
            fd.set('lineId', line.id);
            fd.set('name', name);
            fd.set('unit', unit);
            if (line.barcode) fd.set('barcode', line.barcode);
            if (line.sku) fd.set('sku', line.sku);
            run(createProductFromLineAction, fd);
            setCreateOpen(false);
          }}
        />
      )}
    </li>
  );
}

// ─────────────────────────────────────────────────────────────────────────────

function DiscrepancyDialog({
  onClose,
  line,
  onSubmit,
}: {
  onClose: () => void;
  line: ReceiptLineView;
  onSubmit: (reason: string, qtyReceived: string) => void;
}) {
  const [reason, setReason] = useState('');
  const [qty, setQty] = useState(arrivalFields(line).qty);

  return (
    <Modal
      open
      onClose={onClose}
      title="Segnala discrepanza"
      footer={
        <div className="flex gap-2 justify-end">
          <Button variant="ghost" onClick={onClose}>Annulla</Button>
          <Button
            variant="danger"
            disabled={reason.trim().length < 3}
            onClick={() => onSubmit(reason.trim(), qty)}
          >
            Registra discrepanza
          </Button>
        </div>
      }
    >
      <div className="space-y-3">
        <p className="text-sm text-ink-muted">
          {line.qtyPosted > 0
            ? `Già registrati ${formatQuantityFull(line.qtyPosted)} ${line.unit}. Scrivi solo la nuova consegna.`
            : line.qtyExpected !== null
            ? `Attesi ${line.qtyExpected} ${line.unit}, ricevuti ${qty || 0} ${line.unit}.`
            : 'Indica cosa non corrisponde su questa riga.'}{' '}
          La discrepanza resta tracciata e visibile al completamento.
        </p>
        <Input
          label={`${line.qtyPosted > 0 ? 'Arrivati ora' : 'Quantità effettivamente ricevuta'} (${line.unit})`}
          inputMode="decimal"
          value={qty}
          onChange={(e) => setQty(e.target.value)}
        />
        <Input
          label="Motivo della discrepanza"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          placeholder="es. collo danneggiato, quantità mancante, prodotto errato…"
          required
        />
      </div>
    </Modal>
  );
}

function CreateProductModal({
  onClose,
  line,
  pending,
  onSubmit,
}: {
  onClose: () => void;
  line: ReceiptLineView;
  pending: boolean;
  onSubmit: (name: string, unit: UnitOfMeasure) => void;
}) {
  const [name, setName] = useState(line.rawProductName.replace(/^Codice\s+/i, ''));
  const [unit, setUnit] = useState<UnitOfMeasure>(line.unit);

  return (
    <Modal
      open
      onClose={onClose}
      title="Crea prodotto dal ricevimento"
      footer={
        <div className="flex gap-2 justify-end">
          <Button variant="ghost" onClick={onClose}>Annulla</Button>
          <Button loading={pending} disabled={name.trim().length < 2} onClick={() => onSubmit(name.trim(), unit)}>
            Crea e associa
          </Button>
        </div>
      }
    >
      <div className="space-y-3">
        <p className="text-sm text-ink-muted">
          Il prodotto viene aggiunto al catalogo dell&apos;organizzazione
          {line.barcode ? ` con il codice ${line.barcode} memorizzato per i prossimi scan` : ''}.
        </p>
        <Input label="Nome prodotto" value={name} onChange={(e) => setName(e.target.value)} required />
        <Select label="Unità di misura" value={unit} onChange={(e) => setUnit(e.target.value as UnitOfMeasure)}>
          {UNITS.map((u) => (
            <option key={u} value={u}>{UNIT_LABELS[u]}</option>
          ))}
        </Select>
      </div>
    </Modal>
  );
}

// ─────────────────────────────────────────────────────────────────────────────

function AddLineForm({
  receiptId,
  mode,
  catalog,
}: {
  receiptId: string;
  mode: ReceiptMode;
  catalog: CatalogProductRef[];
}) {
  const [productId, setProductId] = useState('');
  const [freeName, setFreeName] = useState('');
  const [qty, setQty] = useState('');
  const [state, setState] = useState<ActionState>(IDLE_STATE);
  const [pending, startTransition] = useTransition();

  const picked = catalog.find((p) => p.id === productId) ?? null;
  const canSubmit = (picked || freeName.trim().length >= 2) && parseFloat(qty.replace(',', '.')) > 0;

  function submit() {
    const fd = new FormData();
    fd.set('mode', mode);
    fd.set('receiptId', receiptId);
    if (picked) {
      fd.set('productId', picked.id);
      fd.set('rawProductName', picked.name);
      fd.set('unit', picked.unit);
    } else {
      fd.set('rawProductName', freeName.trim());
      fd.set('unit', 'pz');
    }
    fd.set('qtyReceived', qty);
    startTransition(async () => {
      const res = await addManualLineAction(IDLE_STATE, fd);
      setState(res);
      if (res.status === 'success') {
        setProductId('');
        setFreeName('');
        setQty('');
      }
    });
  }

  return (
    <div className="border-t border-divider px-4 py-3 space-y-2">
      <p className="text-xs font-medium text-ink-muted">
        Aggiungi riga manualmente
      </p>
      <div className="grid grid-cols-1 sm:grid-cols-[1fr,1fr,auto] gap-2 items-end">
        <Select
          label="Prodotto a catalogo"
          value={productId}
          onChange={(e) => { setProductId(e.target.value); if (e.target.value) setFreeName(''); }}
        >
          <option value="">— Fuori catalogo —</option>
          {catalog.map((p) => (
            <option key={p.id} value={p.id}>{p.name} ({p.unit})</option>
          ))}
        </Select>
        {!picked && (
          <Input
            label="Descrizione (fuori catalogo)"
            value={freeName}
            onChange={(e) => setFreeName(e.target.value)}
            placeholder="es. Amarene sciroppate 3kg"
          />
        )}
        <Input
          label={`Quantità${picked ? ` (${picked.unit})` : ''}`}
          inputMode="decimal"
          value={qty}
          onChange={(e) => setQty(e.target.value)}
          wrapClassName={picked ? 'sm:col-start-2' : undefined}
        />
        <Button onClick={submit} disabled={!canSubmit} loading={pending} className="sm:mb-0">
          Aggiungi
        </Button>
      </div>
      {state.status === 'error' && (
        <p role="alert" className="text-xs text-danger">{state.error}</p>
      )}
      {state.status === 'success' && (
        <p role="status" className="text-xs text-success-strong">
          Riga aggiunta alla bozza. Entra in magazzino quando confermi il ricevimento.
        </p>
      )}
    </div>
  );
}

// 4C — «Ordinato 2 kg · sul DDT 2,5 kg · arrivato: da verificare», nell'unità della riga.
function compareText(line: ReceiptLineView, orderLine: { ordered: number; received: number; unit: UnitOfMeasure } | null, invoice: boolean): string {
  const unit = UNIT_SHORT[line.unit];
  const q = (n: number) => `${formatQuantityFull(n)} ${unit}`;
  const ordered = orderLine ? convertQty(orderLine.ordered, orderLine.unit, line.unit) : null;
  const documented = documentedQuantity(line);
  const row = line.documentPosition ? ` r.${line.documentPosition}` : '';
  // 100: una parte derivata non ha una quantità propria sul DDT: viene dalla sua riga (lotto o parte fuori ordine).
  // «sul DDT non si legge» resta solo per una quantità davvero illeggibile.
  const onDocument = invoice
    ? line.qtyDocumented === null ? 'quantità in fattura da verificare' : `in fattura ${formatQuantityFull(line.qtyDocumented)} ${line.documentUnit ?? ''}`.trim()
    : line.partOf
    ? (line.offOrder ? `${q(line.qtyReceived)} fuori ordine, dalla riga del DDT${row}` : `${line.lotNumber ? `lotto ${line.lotNumber}` : 'altro lotto'}, dalla riga del DDT${row}`)
    : line.qtyDocumented === null
    ? 'sul DDT non si legge'
    : documented !== null ? `sul DDT ${q(documented)}` : `sul DDT ${formatQuantityFull(line.qtyDocumented)} ${line.documentUnit ?? ''}`.trim();
  const draft = Math.max(0, line.qtyReceived - line.qtyPosted);
  const arrived = line.qtyPosted > 0
    ? `arrivato ${q(line.qtyPosted)} a magazzino${draft > 0 ? ` + ${q(draft)} in bozza` : ''}`
    : line.receivedBasis !== null || line.qtyReceived > 0 ? `arrivato ${q(line.qtyReceived)} in bozza` : `arrivato: ${FACT_LABELS.to_verify.toLowerCase()}`;
  if (line.partOf && line.offOrder) return [onDocument, arrived].join(' · ');
  return [orderLine ? (ordered !== null ? `Ordinato ${q(ordered)}` : `Ordinato ${formatQuantityFull(orderLine.ordered)} ${UNIT_SHORT[orderLine.unit]}`) : 'Fuori ordine', onDocument, arrived].join(' · ');
}
