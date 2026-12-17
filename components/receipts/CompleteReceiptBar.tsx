'use client';

// =============================================================================
// <CompleteReceiptBar> — V2: un solo comando che muove il magazzino,
// «Conferma e aggiorna magazzino» (RPC complete_purchase_receipt).
//   • Prima salva le righe con modifiche in sospeso (ReceiptDraftContext): la
//     conferma lavora sempre sulla versione salvata (UX-04).
//   • La revisione delle eccezioni sta sopra (ReceiptLinesPanel); qui c'è il
//     riepilogo dell'effetto: cosa entra, cosa resta da ricevere, cosa blocca.
//     Niente dialog in più: il riepilogo è sempre visibile prima del tap.
//   • «Segna tutto arrivato» riempie solo la bozza: non contabilizza.
//   • 4C — su un ricevimento nato da un DDT letto il suo posto lo prende «Le altre righe arrivate
//     come sul DDT» (review.partitionPractice, ricalcolata dal servizio): le differenze no.
//   • Il riepilogo legge il residuo EFFETTIVO dell'ordine (review.overResidualLines: ordinato − già
//     arrivato in tutte le sessioni), non l'atteso della riga: dopo un ricevimento parziale la bozza
//     oltre il residuo si legge prima del tap («Ricevuti 10 kg, 2 kg oltre il residuo dell'ordine»),
//     perché alla conferma il database rifiuta il carico intero (P0046). Il pulsante resta: decide la persona.
// Sticky in basso su mobile per chiudere il giro col telefono in mano.
// =============================================================================

import { useMemo, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { CheckCircle2, XCircle, AlertTriangle, ListChecks } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import {
  cancelReceiptAction,
  completeReceiptAction,
  fillAllExpectedAction,
  fillAsDocumentedAction,
} from '@/modules/goods-receipts/actions';
import {
  computeReceiptStatus,
  type ReceiptDetail,
  type ReceiptMode,
} from '@/modules/goods-receipts/types';
import type { ManualDdtAdvice } from '@/modules/goods-receipts/manual-ddt';
import type { CatalogProductRef } from '@/modules/goods-receipts/matching';
import {
  ISSUE_COPY,
  canFillExpected,
  lineShortage,
  orderResiduals,
  overResidualLines,
  overResidualText,
  partitionForReview,
  partitionPractice,
} from '@/modules/goods-receipts/review';
import { IDLE_STATE, cn, type ActionState } from '@/lib/utils';
import { useReceiptDraft } from './ReceiptDraftContext';

// Su telefono l'etichetta lunga va a capo invece di uscire dal bordo (redesign D2).
// `!` perché Button ha `whitespace-nowrap` nella base e `cn` non fonde le classi (nowrap vince in CSS).
const WRAP = 'h-auto coarse:h-auto min-h-[44px] min-w-0 !whitespace-normal py-2 text-center leading-tight';

export function CompleteReceiptBar({
  receipt,
  mode,
  catalog = [],
  advice,
}: {
  advice?: ManualDdtAdvice;
  receipt: ReceiptDetail;
  mode: ReceiptMode;
  catalog?: CatalogProductRef[];
}) {
  const router = useRouter();
  const draft = useReceiptDraft();
  const [cancelOpen, setCancelOpen] = useState(false);
  const [state, setState] = useState<ActionState>(IDLE_STATE);
  const [phase, setPhase] = useState<'idle' | 'saving' | 'posting'>('idle');
  const [pending, startTransition] = useTransition();

  const editable = ['draft', 'expected', 'partial'].includes(receipt.status);

  const productUnits = useMemo(() => new Map(catalog.map((p) => [p.id, p.unit] as const)), [catalog]);
  const residuals = useMemo(() => orderResiduals(receipt.lines, receipt.orderLines), [receipt.lines, receipt.orderLines]);
  const review = useMemo(() => partitionForReview(receipt.lines, productUnits, residuals), [receipt.lines, productUnits, residuals]);
  const toPost = receipt.lines.filter((l) => l.qtyReceived > l.qtyPosted);
  const unmatched = toPost.filter((l) => !l.productId);
  const blocking = review.exceptions.filter(
    (e) => e.line.qtyReceived > e.line.qtyPosted && e.issues.some((i) => ISSUE_COPY[i].blocking),
  );
  const residualOf = (line: ReceiptDetail['lines'][number]) => line.orderLineItemId ? residuals.get(line.orderLineItemId) : null;
  const stillOpen = receipt.lines.filter((l) => lineShortage(l, residualOf(l)) > 0);
  const preview = useMemo(() => computeReceiptStatus(receipt.lines), [receipt.lines]);
  // Righe d'ordine oltre il residuo dell'ordine (stessa regola del rifiuto P0046): sulle righe salvate.
  const overOrder = useMemo(() => overResidualLines(receipt.lines, receipt.orderLines), [receipt.lines, receipt.orderLines]);
  // I DDT (numero nella chiave della riga, «5912·code:…») da cui vengono le righe oltre il residuo.
  // Le righe in bozza della riga d'ordine (non la prima: può essere quella di un altro DDT, già caricata).
  const fromDdt = useMemo(() => [...new Set(overOrder.flatMap((o) => receipt.lines
    .filter((l) => l.orderLineItemId === o.orderLineItemId && l.qtyReceived > l.qtyPosted && (l.documentKey ?? '').includes('·'))
    .map((l) => l.documentKey!.split('·')[0])))], [overOrder, receipt.lines]);
  const hasWork = toPost.length > 0 || draft.dirtyCount > 0;
  const usePractice = advice?.kind === 'practice';
  const canComplete = editable && !usePractice && hasWork && blocking.length === 0;
  const canCancel = editable && receipt.lines.every((l) => l.qtyPosted === 0);
  // «Segna tutto arrivato»: righe associate attese non ancora piene → in bozza.
  const fillable = receipt.lines.filter(
    (l) => l.productId && l.qtyExpected !== null && l.qtyReceived < (l.qtyExpected ?? 0),
  );
  // 4C — pratica di un DDT letto: niente «Segna tutto arrivato» (l'atteso è l'ordine, non il documento).
  const practice = useMemo(
    () => partitionPractice(receipt.lines, receipt.orderLines, productUnits),
    [receipt.lines, receipt.orderLines, productUnits],
  );
  // L'azione riempie le quantità originarie. Evita di proporla se altri lotti ne hanno già coperto una parte.
  const canFillAll = editable && !practice && fillable.length > 0 &&
    fillable.every(l => canFillExpected(l, residualOf(l)));
  const asDocument = practice?.asDocument.length ?? 0;
  const canFillDoc = editable && !usePractice && asDocument > 0;
  const fillDocLabel = `${practice && practice.differences.length > 0 ? (asDocument === 1 ? 'L\'altra riga arrivata' : `Le altre ${asDocument} righe arrivate`) : (asDocument === 1 ? 'La riga arrivata' : `Le ${asDocument} righe arrivate`)} come sul DDT`;

  // U1.4: P0212 indica la riga da correggere (fieldErrors.line = nome dal DDT).
  const repeatReview = state.status === 'error' && !draft.dirtyCount ? state.fieldErrors?.repeatReview?.[0] : undefined;
  const errorLineName = state.status === 'error' ? state.fieldErrors?.line?.[0] : undefined;
  const errorLine = errorLineName
    ? receipt.lines.find((l) => l.rawProductName === errorLineName) ?? null
    : null;
  const firstBlocking = blocking[0]?.line ?? null;

  function goToLine(lineId: string) {
    const el = document.getElementById(`receipt-line-${lineId}`);
    if (!el) return;
    // Hash reale → :target evidenzia la riga (CSS), senza stato condiviso.
    window.location.hash = `receipt-line-${lineId}`;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    el.focus({ preventScroll: true });
  }

  function form(): FormData {
    const fd = new FormData();
    fd.set('mode', mode);
    fd.set('receiptId', receipt.id);
    return fd;
  }

  function complete() {
    startTransition(async () => {
      // 1) Salva le righe in sospeso: si conferma la versione salvata.
      if (draft.dirtyCount > 0) {
        setPhase('saving');
        const saved = await draft.flushAll();
        if (!saved) {
          setPhase('idle');
          setState({
            status: 'error',
            error: 'Una riga non è stata salvata: correggila (vedi l’avviso sulla riga) e conferma di nuovo. Il magazzino non è cambiato.',
          });
          return;
        }
      }
      // 2) Unico punto che muove il magazzino.
      setPhase('posting');
      const fd = form();
      if (repeatReview) fd.set('repeatReview', repeatReview);
      const res = await completeReceiptAction(IDLE_STATE, fd);
      setPhase('idle');
      setState(res);
      if (res.status === 'success') router.refresh();
    });
  }

  function fillAll() {
    startTransition(async () => {
      const res = await fillAllExpectedAction(IDLE_STATE, form());
      setState(res);
      if (res.status === 'success') router.refresh();
    });
  }

  function fillDoc() {
    startTransition(async () => {
      // Prima le righe con modifiche in sospeso: il servizio ricalcola i gruppi sulla versione salvata.
      if (draft.dirtyCount > 0 && !(await draft.flushAll())) {
        setState({ status: 'error', error: 'Una riga non è stata salvata: correggila (vedi l’avviso sulla riga) e riprova.' });
        return;
      }
      const res = await fillAsDocumentedAction(IDLE_STATE, form());
      setState(res);
      if (res.status === 'success') router.refresh();
    });
  }

  function cancel() {
    startTransition(async () => {
      const res = await cancelReceiptAction(IDLE_STATE, form());
      // in caso di successo la action fa redirect; qui arriva solo l'errore
      if (res?.status === 'error') setState(res);
    });
  }

  if (!editable) return null;

  const outcomeText =
    preview === 'discrepancy'
      ? 'con discrepanze tracciate'
      : preview === 'partial' || stillOpen.length > 0
        ? `carico parziale: ${stillOpen.length} rig${stillOpen.length === 1 ? 'a resta' : 'he restano'} da ricevere`
        : 'tutto come atteso';

  return (
    <>
      <div
        id="conferma"
        className={cn(
          // UX-11: SOPRA la tab bar mobile (--tabbar-h, 56 px a 16 px, + safe area), come StickyActionBar:
          // con bottom-0 la CTA finiva sotto la barra fissa (z-40).
          'sticky bottom-[calc(var(--tabbar-h,56px)+env(safe-area-inset-bottom))] lg:static lg:bottom-auto z-30 -mx-4 px-4 sm:mx-0 sm:px-0 py-3',
          'bg-glass backdrop-blur lg:bg-transparent lg:backdrop-blur-0 border-t border-divider lg:border-0',
        )}
      >
        {state.status === 'error' && (
          <div role="alert" className="mb-2 flex flex-wrap items-center gap-2 rounded-md bg-danger-light px-3 py-2 text-sm text-danger">
            <span className="flex-1 min-w-[min(12rem,100%)]">{state.error}</span>
            {errorLine && (
              <button
                type="button"
                onClick={() => goToLine(errorLine.id)}
                className="min-h-[44px] shrink-0 rounded-lg border border-danger-soft bg-surface-2 px-3 text-sm font-semibold text-danger hover:bg-danger-light"
              >
                Vai alla riga
              </button>
            )}
          </div>
        )}
        {state.status === 'success' && (
          <p role="status" className="mb-2 rounded-md bg-success-light px-3 py-2 text-sm text-success-strong">
            {state.message}
          </p>
        )}

        {/* Riepilogo dell'effetto, sempre visibile prima del tap (principio 8). */}
        {advice && (
          <p data-testid="receipt-manual-ddt" className="mb-2 rounded-md bg-warning-light px-3 py-2 text-sm text-warning-strong">
            {advice.message}
          </p>
        )}
        {hasWork && !usePractice && (
          <div className="mb-2 rounded-md bg-warning-light px-3 py-2 text-xs text-warning-strong">
            <p className="flex items-start gap-1.5 font-medium">
              <AlertTriangle size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
              <span>
                Il magazzino <strong>non è ancora aggiornato</strong>.{' '}
                {toPost.length > 0 && overOrder.length === 0 && (
                  <>
                    Alla conferma entrano {toPost.length} rig{toPost.length === 1 ? 'a' : 'he'} · {outcomeText}.
                  </>
                )}
                {toPost.length > 0 && overOrder.length > 0 && (
                  <>
                    Così la conferma viene rifiutata e non entra nulla:{' '}
                    {overOrder.length === 1 ? 'una riga va' : `${overOrder.length} righe vanno`} oltre il residuo dell&apos;ordine.
                  </>
                )}
                {draft.dirtyCount > 0 && (
                  <> {draft.dirtyCount} rig{draft.dirtyCount === 1 ? 'a ha' : 'he hanno'} modifiche da salvare: le salvo prima di confermare.</>
                )}
              </span>
            </p>
            {overOrder.length > 0 && (
              <div className="mt-1 text-danger" data-testid="receipt-over-residual">
                <ul className="space-y-1">
                  {overOrder.slice(0, 3).map((o) => (
                    <li key={o.orderLineItemId} className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span>
                        <strong>{o.name}</strong> · {overResidualText(o)}.
                      </span>
                      <button
                        type="button"
                        onClick={() => goToLine(o.lineId)}
                        className="min-h-[36px] coarse:min-h-[44px] rounded-md border border-danger-soft bg-surface-2 px-2.5 font-semibold"
                      >
                        Vai alla riga
                      </button>
                    </li>
                  ))}
                  {overOrder.length > 3 && <li>e altre {overOrder.length - 3}.</li>}
                </ul>
                <p className="mt-1 text-warning-strong">
                  Correggi la quantità, oppure registra la merce in più in un ricevimento senza ordine.
                </p>
                {fromDdt.length > 0 && (
                  // 100: la riga viene da una pratica del DDT: «Registra questo DDT» nel suo pannello divide da sola la parte
                  // in più (fuori ordine, lotto per lotto), senza foto nuova né lotti da ricopiare. Anche in chat.
                  <p className="mt-1 text-ink-muted" data-testid="receipt-over-residual-practice">
                    Dal DDT {fromDdt.join(', ')}: usa «Registra questo DDT» nel pannello della pratica (o in chat «riprendi DDT {fromDdt[0]}»):
                    carica il residuo dell&apos;ordine e mette il resto fuori ordine, con i suoi lotti e le scadenze.
                  </p>
                )}
              </div>
            )}
            {blocking.length > 0 && (
              <p className="mt-1 flex flex-wrap items-center gap-2 text-danger">
                <span>
                  {blocking.length} rig{blocking.length === 1 ? 'a blocca' : 'he bloccano'} il carico (
                  {blocking[0].issues.filter((i) => ISSUE_COPY[i].blocking).map((i) => ISSUE_COPY[i].label.toLowerCase()).join(', ')}).
                </span>
                {firstBlocking && (
                  <button
                    type="button"
                    onClick={() => goToLine(firstBlocking.id)}
                    className="min-h-[36px] coarse:min-h-[44px] rounded-md border border-danger-soft bg-surface-2 px-2.5 font-semibold"
                  >
                    Vai alla riga
                  </button>
                )}
              </p>
            )}
          </div>
        )}

        {/* Azioni opposte (Annulla / Conferma) distanziate: niente tap sbagliato. */}
        {/* basis-40: se accanto ad «Annulla» non c'è posto per 10rem (testo grande), la conferma va a capo intera. */}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          {canCancel && (
            <Button variant="ghost" className="text-danger" onClick={() => setCancelOpen(true)}>
              <XCircle size={16} aria-hidden="true" /> Annulla
            </Button>
          )}
          {canFillDoc && (
            <Button variant="secondary" loading={pending} onClick={fillDoc} className={cn(WRAP, 'grow basis-40')} data-testid="receipt-fill-as-document">
              <ListChecks size={16} aria-hidden="true" />
              {fillDocLabel}
            </Button>
          )}
          {usePractice ? (
            <a className="inline-flex min-h-11 items-center font-semibold text-primary link" href="#pratica">
              Vai alla pratica del DDT
            </a>
          ) : !hasWork && canFillDoc ? null : !hasWork && canFillAll ? (
            <Button variant="secondary" loading={pending} onClick={fillAll} className={cn(WRAP, 'grow basis-40')}>
              <ListChecks size={16} aria-hidden="true" />
              Segna tutto arrivato
            </Button>
          ) : (
            <Button loading={pending} disabled={!canComplete} onClick={complete} className={cn(WRAP, 'grow basis-40')}>
              <CheckCircle2 size={16} aria-hidden="true" />
              {phase === 'saving' ? 'Salvo le righe…' : repeatReview ? 'È un’altra consegna, registra il carico' : advice?.kind === 'arrival' ? 'Registra come arrivo' : 'Conferma e aggiorna magazzino'}
            </Button>
          )}
        </div>
        {canFillDoc && (
          <p className="mt-1.5 text-xs text-ink-muted">
            Solo le righe in cui il DDT riporta ciò che l&apos;ordine aspetta: vanno in bozza «come da DDT», le controlli e poi confermi.
            {practice && practice.differences.length > 0 && ' Le differenze restano da scrivere una per una.'}
          </p>
        )}
        {!hasWork && canFillAll && (
          <p className="mt-1.5 text-xs text-ink-muted">
            Tutto arrivato? Mette in bozza le quantità attese: le controlli e poi confermi. Quantità diverse? Usa «Tutta la riga» o scrivi il contato.
          </p>
        )}
        {hasWork && canFillAll && (
          <button type="button" onClick={fillAll} className="mt-1.5 text-xs font-semibold text-primary link">
            Segna in bozza anche le altre righe come attese →
          </button>
        )}
        {!usePractice && !hasWork && !canFillAll && !canFillDoc && (
          <p className="mt-1.5 text-xs text-ink-muted">
            {unmatched.length > 0
              ? `${unmatched.length} rig${unmatched.length === 1 ? 'a' : 'he'} da associare a un prodotto prima di completare.`
              : 'Registra le quantità ricevute (scansione, «Tutta la riga» o a mano) per completare.'}
          </p>
        )}
      </div>

      <ConfirmDialog
        open={cancelOpen}
        onClose={() => setCancelOpen(false)}
        title="Annullare il ricevimento?"
        description="Il ricevimento verrà archiviato come annullato. Nessun movimento di magazzino è stato registrato: l'operazione non tocca le giacenze."
        confirmLabel="Annulla ricevimento"
        onConfirm={cancel}
      />
    </>
  );
}
