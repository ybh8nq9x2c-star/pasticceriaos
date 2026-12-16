'use client';

// =============================================================================
// <StockAdjustPanel> — rettifica stock al volo dalla scheda ingrediente.
// Due modalità (audit/UX #3):
//  • "Aggiungi / Togli": il pasticcere pensa in DELTA ("ho messo +2 kg").
//    Registra un movimento manual_adjustment col delta firmato (no conversione mentale).
//  • "Conteggio" (default): "adesso conto X" → porta lo stock a X (delta calcolato server-side).
// Owner/baker possono rettificare; il viewer vede solo il valore. Mobile-first,
// conferma esplicita prima di scrivere.
// =============================================================================

import { cardPanelHref } from '@/lib/inventory-links';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { newRequestKey } from '@/lib/device-draft';
import { useRouter } from 'next/navigation';
import { Boxes, Plus, Minus } from 'lucide-react';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import { adjustStockAction, recordMovementAction } from '@/modules/inventory/actions';
import { IDLE_STATE, UNIT_LABELS, UNIT_SHORT } from '@/lib/utils';
import type { UnitOfMeasure } from '@/lib/database.types';
import { recordedStockFact, type ExpectedStock } from '@/lib/fact-state';
import { stockAdjustPreview } from '@/lib/stock-adjust';
import { QuantityFact } from '@/components/ui/QuantityFact';
import { ExpectedStockFacts } from '@/components/inventory/ExpectedStockFacts';

// Valori nell'unità di magazzino, a 4 decimali come il database: 0,0004 kg non si legge «0».
// Senza separatore delle migliaia, perché lo stesso testo fa da suggerimento nel campo del conteggio.
function fmt(n: number): string {
  return String(Math.round(n * 10000) / 10000).replace('.', ',');
}

type Mode = 'delta' | 'absolute';

// Motivi predefiniti della rettifica → finiscono nella nota del movimento
// manual_adjustment (audit trail semantico, zero campi obbligatori in più).
const REASONS = ['Conteggio fisico', 'Correzione'] as const;

export function StockAdjustPanel({
  ingredientId,
  ingredientName,
  unit,
  initialQuantity,
  hasLevel = true,
  expected,
  canAdjust,
}: {
  ingredientId: string;
  ingredientName: string;
  unit: UnitOfMeasure;
  /** Giacenza corrente caricata dal SERVER (P0-1: niente fetch client muta). */
  initialQuantity: number;
  /** false = nessun livello ancora registrato per l'ingrediente (mai movimentato). */
  hasLevel?: boolean;
  /** V1 — residuo degli ordini aperti; null = non leggibile; undefined = non mostrato. */
  expected?: ExpectedStock | null;
  /** Ruolo verificato dal server: viewer = sola lettura. */
  canAdjust: boolean;
}) {
  const [current, setCurrent] = useState<number | null>(initialQuantity);
  const [mode, setMode] = useState<Mode>('absolute');
  const [sign, setSign] = useState<1 | -1>(1); // delta: aggiungi (+) / togli (−)
  const [reason, setReason] = useState<string>(REASONS[1]); // motivo rettifica (audit trail)
  const [note, setNote] = useState(''); // nota libera, solo se serve
  const [value, setValue] = useState(''); // magnitudine (delta) o conteggio (absolute)
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'success' | 'error'; text: string } | null>(null);
  const router = useRouter();
  // Identità del conteggio in corso: resta la stessa finché non riesce (un nuovo conteggio ne prende una nuova).
  const [countKey, setCountKey] = useState(newRequestKey);
  // Il saldo riletto dal server (dopo un rifiuto o un aggiornamento) sostituisce quello in pagina.
  useEffect(() => { setCurrent(initialQuantity); }, [initialQuantity]);

  const { valid, delta, newStock, willChange } = stockAdjustPreview({ mode, value, sign, current });

  function reset() {
    setValue('');
  }

  async function submit() {
    setPending(true);
    setFeedback(null);
    const fd = new FormData();
    fd.set('requestKey', countKey);
    if (mode === 'delta') {
      // Delta diretto come movimento di rettifica (manual_adjustment richiede una nota).
      fd.set('ingredientProductId', ingredientId);
      fd.set('movementType', 'manual_adjustment');
      fd.set('quantityDelta', String(delta));
      fd.set('unit', unit);
      fd.set('notes', `${reason} · ${delta > 0 ? '+' : ''}${fmt(delta)} ${UNIT_LABELS[unit]}${note.trim() ? ` · ${note.trim()}` : ''}`);
    } else {
      fd.set('ingredientProductId', ingredientId);
      fd.set('countedQuantity', value.replace(',', '.'));
      fd.set('unit', unit);
      // 089: il saldo che ho davanti e l'identità di questo conteggio. Se il saldo è cambiato
      // il server lo dice; se la risposta si perde, riprovare non scrive due volte.
      if (current !== null) fd.set('expectedQuantity', String(current));
    }
    let res;
    try {
      const action = mode === 'delta' ? recordMovementAction : adjustStockAction;
      res = await action(IDLE_STATE, fd);
    } catch {
      setFeedback({ kind: 'error', text: 'Esito non disponibile. Riprova con gli stessi dati o controlla i movimenti.' });
      return;
    } finally {
      setPending(false);
    }
    if (res.status === 'success') {
      // Al reinvio la variazione potrebbe essere già inclusa nel saldo riletto.
      router.refresh();
      setCountKey(newRequestKey());
      reset();
      setFeedback({ kind: 'success', text: res.status === 'success' ? (res.message ?? 'Stock aggiornato.') : '' });
    } else if (res.status === 'error') {
      setFeedback({ kind: 'error', text: res.error });
      // Saldo cambiato o altro rifiuto: rileggo dal server, così il prossimo conteggio parte dal saldo vero.
      router.refresh();
    }
  }

  const tab = (m: Mode, label: string) => (
    <button
      type="button"
      onClick={() => {
        setMode(m);
        reset();
      }}
      aria-pressed={mode === m}
      className={`flex-1 min-h-[40px] coarse:min-h-[44px] text-sm rounded-lg transition-colors ${
        mode === m ? 'bg-surface-2 font-bold text-ink shadow-sm' : 'font-semibold text-ink-muted hover:text-ink'
      }`}
    >
      {label}
    </button>
  );

  return (
    <div className="mt-8 rounded-xl border border-border bg-surface-2 p-6">
      <h3 className="text-base font-bold text-ink mb-1 flex items-center gap-2">
        <Boxes size={18} aria-hidden="true" /> Rettifica stock
      </h3>
      <p className="text-xs text-ink-muted mb-4">
        Aggiungi o togli quantità, oppure allinea al conteggio fisico. Viene registrato un movimento tracciato.
      </p>

      <>
          {/* V1: gruppo stabile quantità + unità + stato; l'atteso accanto, mai sommato. */}
          <div className="flex items-start justify-between gap-4 rounded-xl bg-bg border border-divider px-4 py-3 mb-4">
            <span className="text-sm text-ink-muted pt-1">In magazzino</span>
            <div className="flex flex-col items-end gap-2">
              {current !== null && (hasLevel || current !== initialQuantity) ? (
                <QuantityFact
                  quantity={current}
                  unit={UNIT_SHORT[unit]}
                  fact={recordedStockFact(current)}
                  danger={current < 0}
                  size="lg"
                />
              ) : (
                <span className="text-sm text-ink-muted">Inventario ancora da inizializzare · nessun movimento registrato</span>
              )}
              {expected !== undefined && <ExpectedStockFacts expected={expected} unit={UNIT_SHORT[unit]} />}
            </div>
          </div>

          {feedback && (
            <p
              role={feedback.kind === 'error' ? 'alert' : 'status'}
              className={`mb-3 rounded-md px-3 py-2 text-sm ${
                feedback.kind === 'error' ? 'bg-danger-light text-danger' : 'bg-success-light text-success-strong'
              }`}
            >
              {feedback.text}
              {feedback.kind === 'success' && (
                <Link className="link ml-2" href={`/inventory/lotti?ingrediente=${ingredientId}`}>
                  Verifica i residui dei lotti
                </Link>
              )}
            </p>
          )}

          {canAdjust ? (
            <div>
              {/* Toggle modalità */}
              <div className="flex gap-1 p-1 rounded-xl bg-surface-offset mb-3">
                {tab('delta', 'Aggiungi / Togli')}
                {tab('absolute', 'Conteggio')}
              </div>

              {mode === 'delta' ? (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-stretch gap-2">
                    <div className="flex min-h-[44px] rounded-lg border border-border overflow-hidden shrink-0">
                      <button
                        type="button"
                        aria-label="Togli"
                        onClick={() => setSign(-1)}
                        className={`min-w-[44px] min-h-[44px] px-3 ${sign === -1 ? 'bg-danger text-danger-fg' : 'bg-surface-2 text-ink-muted hover:text-ink'}`}
                      >
                        <Minus size={16} />
                      </button>
                      <button
                        type="button"
                        aria-label="Aggiungi"
                        onClick={() => setSign(1)}
                        className={`min-w-[44px] min-h-[44px] px-3 ${sign === 1 ? 'bg-success text-success-fg' : 'bg-surface-2 text-ink-muted hover:text-ink'}`}
                      >
                        <Plus size={16} />
                      </button>
                    </div>
                    <input
                      value={value}
                      onChange={(e) => setValue(e.target.value)}
                      inputMode="decimal"
                      placeholder="0"
                      aria-label="Quantità da aggiungere o togliere"
                      className="w-28 min-h-[44px] rounded-lg border border-border px-3 py-2.5 text-sm font-mono text-center bg-surface-2 focus:outline-none focus:ring-2 focus:ring-focus-ring"
                    />
                    <span className="flex items-center px-1 text-sm text-ink-muted shrink-0">{UNIT_LABELS[unit]}</span>
                    <button
                      type="button"
                      disabled={!willChange || pending}
                      onClick={() => setConfirmOpen(true)}
                      className="inline-flex items-center justify-center gap-2 min-h-[44px] min-w-[8rem] flex-1 py-2.5 bg-primary text-primary-fg rounded-lg text-sm font-semibold hover:bg-primary-hover disabled:opacity-60 transition-colors"
                    >
                      {pending ? 'Registro…' : 'Registra'}
                    </button>
                  </div>

                  {/* Motivo (audit trail) — chip predefinite + nota libera solo se serve */}
                  <div className="flex flex-wrap gap-1.5">
                    {REASONS.map((r) => (
                      <button
                        key={r}
                        type="button"
                        onClick={() => setReason(r)}
                        aria-pressed={reason === r}
                        className={`inline-flex min-h-[36px] coarse:min-h-[44px] items-center px-3 rounded-full text-sm font-semibold border transition-colors ${
                          reason === r ? 'bg-primary-light text-ink font-bold border-[color:var(--color-primary-soft)]' : 'bg-surface-2 border-border text-ink-muted hover:text-ink'
                        }`}
                      >
                        {r}
                      </button>
                    ))}
                    <input
                      value={note}
                      onChange={(e) => setNote(e.target.value)}
                      placeholder="nota (opz.)"
                      aria-label="Nota rettifica"
                      className="flex-1 min-w-[6rem] min-h-[36px] coarse:min-h-[44px] rounded-full border border-border bg-surface-2 px-3 py-1 text-sm focus:outline-none focus:ring-2 focus:ring-focus-ring"
                    />
                  </div>
                  <Link className="link inline-flex min-h-[44px] items-center text-sm" href={cardPanelHref(`/ingredients/${ingredientId}`, 'nuovo-movimento', { tipo: 'waste' })}>
                    Registra uno scarto indicando il lotto
                  </Link>
                </div>
              ) : (
                <div className="flex flex-wrap items-stretch gap-2">
                  <input
                    value={value}
                    onChange={(e) => setValue(e.target.value)}
                    inputMode="decimal"
                    placeholder={current !== null ? fmt(current) : '0'}
                    aria-label="Conteggio reale"
                    className="min-h-[44px] w-36 rounded-lg border border-border px-3 py-2.5 text-sm font-mono text-center bg-surface-2 focus:outline-none focus:ring-2 focus:ring-focus-ring"
                  />
                  <span className="flex items-center px-2 text-sm text-ink-muted shrink-0">{UNIT_LABELS[unit]}</span>
                  <button
                    type="button"
                    disabled={!willChange || pending}
                    onClick={() => setConfirmOpen(true)}
                    className="inline-flex items-center justify-center gap-2 min-h-[44px] flex-1 py-2.5 bg-primary text-primary-fg rounded-lg text-sm font-semibold hover:bg-primary-hover disabled:opacity-60 transition-colors"
                  >
                    {pending ? 'Allineo…' : 'Allinea'}
                  </button>
                </div>
              )}

              {valid && current !== null && newStock !== null && (
                <p className="mt-1.5 text-xs text-ink-muted">
                  {willChange ? (
                    <>
                      Nuovo stock:{' '}
                      <strong className="text-ink">
                        {fmt(newStock)} {UNIT_LABELS[unit]}
                      </strong>{' '}
                      <span className={delta > 0 ? 'text-success-strong' : 'text-danger'}>
                        ({delta > 0 ? '+' : ''}
                        {fmt(delta)})
                      </span>
                    </>
                  ) : (
                    'Nessun movimento da registrare.'
                  )}
                </p>
              )}
            </div>
          ) : (
            <p className="text-xs text-ink-muted">Solo il titolare o il responsabile possono rettificare lo stock.</p>
          )}
      </>

      <ConfirmDialog
        open={confirmOpen}
        onClose={() => setConfirmOpen(false)}
        title="Confermi la rettifica?"
        description={
          current !== null && valid && newStock !== null
            ? mode === 'delta'
              ? `Registri ${delta > 0 ? '+' : ''}${fmt(delta)} ${UNIT_LABELS[unit]} su ${ingredientName}: da ${fmt(current)} a ${fmt(newStock)}.`
              : `Stai portando lo stock di ${ingredientName} da ${fmt(current)} a ${fmt(newStock)} ${UNIT_LABELS[unit]}.`
            : undefined
        }
        confirmLabel={mode === 'delta' ? 'Registra' : 'Allinea stock'}
        confirmVariant="primary"
        onConfirm={submit}
      />
    </div>
  );
}
