'use client';

// =============================================================================
// app/(main)/inventory/movement/MovementForm.tsx
// Movimento manuale di magazzino MATERIE PRIME. Gli ingredienti arrivano dal
// SERVER via props (P0-1). Per l'invenduto dei PRODOTTI FINITI c'è il flusso
// dedicato sulla dashboard (dominio separato: mai mischiare i due ledger).
// R4 (092): scarto e reso al fornitore passano da `record_stock_exit`: registro e
// lotti nella stessa transazione. Si sceglie il lotto (o lo sceglie la scadenza),
// e la merce che nel registro c'è ma nei lotti no resta dichiarata.
// =============================================================================

import { useEffect, useState, useActionState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { IDLE_STATE } from '@/lib/utils';
import { recordMovementAction, recordStockExitAction } from '@/modules/inventory/actions';
import { newRequestKey } from '@/lib/device-draft';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { HelpInlineHint } from '@/components/help/HelpInlineHint';
import { formatQuantityFull } from '@/lib/units';

export interface IngredientOption { id: string; name: string; unit: string }
export interface LotOption { id: string; ingredientId: string; lotNumber: string | null; expiryDate: string; remaining: number; unit: string; expired: boolean }
export interface CoverageOption { ingredientId: string; unit: string; ledger: number; inLots: number; unattributed: number; lotsExcess: number; expired: number }

const EXIT_TYPES = ['waste', 'return_to_supplier'];
// Lotti e copertura per intero: un residuo di 0,0004 kg non si legge «0».
const n = (v: number) => formatQuantityFull(v);
const day = (iso: string) => iso.split('-').reverse().join('/');

const MOVEMENT_TYPES = [
  { value: 'purchase_receipt', label: 'Acquisto fuori ciclo' },
  { value: 'waste',             label: 'Scarico / Scarto' },
  { value: 'return_to_supplier', label: 'Reso al fornitore' },
  { value: 'manual_adjustment', label: 'Rettifica manuale' },
  { value: 'initial_stock',     label: 'Stock iniziale' },
] as const;

const fieldClass = 'min-h-[44px] w-full rounded-lg border border-border px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-focus-ring focus:border-focus bg-surface-2';
const labelClass = 'block text-sm font-medium text-ink mb-1.5';

export function MovementForm({ ingredients, lots = [], coverage = [], initialType, initialIngredientId }: {
  ingredients: IngredientOption[]; lots?: LotOption[]; coverage?: CoverageOption[];
  /** R5: chi arriva dalla coda «Da confermare» trova tipo e ingrediente già scelti. Solo valori noti. */
  initialType?: string; initialIngredientId?: string;
}) {
  const router = useRouter();
  const [movType, setMovType] = useState(initialType ?? '');
  const [ingredientId, setIngredientId] = useState(initialIngredientId ?? '');
  // R5: l'unità parte da quella dell'ingrediente scelto (prima era sempre «g»: su un prodotto in litri
  // il primo invio veniva rifiutato). Quantità e note sono stato del componente: un errore non le cancella.
  const unitOf = (id: string) => ingredients.find((i) => i.id === id)?.unit ?? null;
  const [unit, setUnit] = useState(() => unitOf(initialIngredientId ?? '') ?? 'g');
  const [quantity, setQuantity] = useState('');
  const [notes, setNotes] = useState('');
  // Dopo ogni esito React azzera il form: i menu a tendina controllati restavano a schermo sul primo valore
  // («Acquisto ricevuto», nessun ingrediente) mentre lo stato diceva altro. Si rimontano con il valore vero.
  const [tick, setTick] = useState(0);
  const [state, formAction] = useActionState(recordMovementAction, IDLE_STATE);
  const [exitState, exitAction] = useActionState(recordStockExitAction, IDLE_STATE);
  // Identità del movimento: resta la stessa finché non riesce, poi se ne prende una nuova.
  const [requestKey, setRequestKey] = useState(() => newRequestKey());
  const isExit = EXIT_TYPES.includes(movType);
  const ownLots = lots.filter((l) => l.ingredientId === ingredientId);
  const cover = coverage.find((c) => c.ingredientId === ingredientId) ?? null;
  const mustPickLot = movType === 'return_to_supplier' && ownLots.length > 1;

  useEffect(() => {
    if (state.status === 'success') router.push('/inventory');
    if (state.status !== 'idle') setTick((t) => t + 1);
  }, [state, router]);
  useEffect(() => {
    if (exitState.status === 'success') { setRequestKey(newRequestKey()); setQuantity(''); setNotes(''); router.refresh(); }
    if (exitState.status !== 'idle') setTick((t) => t + 1);
  }, [exitState, router]);

  return (
    <form action={isExit ? exitAction : formAction} className="space-y-6">
      {!isExit && state.status === 'error' && (
        <div className="rounded-xl bg-danger-light border border-danger-soft p-3 text-sm text-danger">
          {state.error}
        </div>
      )}
      {isExit && exitState.status === 'error' && (
        <div role="alert" data-testid="stock-exit-error" className="rounded-xl bg-danger-light border border-danger-soft p-3 text-sm text-danger">
          {exitState.error}
        </div>
      )}
      {isExit && exitState.status === 'success' && (
        <div role="status" data-testid="stock-exit-outcome" className="rounded-xl bg-success-light border border-success-soft p-3 text-sm text-success-strong">
          {exitState.message}{' '}
          <Link href="/inventory" className="font-semibold underline">Torna al magazzino</Link>
        </div>
      )}
      <Link className="link inline-flex min-h-[44px] items-center" href="/receipts">Consegna del fornitore? Apri Ricevimenti →</Link>
      <input type="hidden" name="requestKey" value={requestKey} />

      <div className="bg-surface-2 rounded-xl border border-border p-6 space-y-5">
        <div>
          <label htmlFor="movement-movementType" className={labelClass}>
            Tipo movimento <span className="text-danger">*</span>
          </label>
          <select
            key={`type-${tick}`}
            id="movement-movementType"
            name="movementType"
            required
            value={movType}
            onChange={(e) => setMovType(e.target.value)}
            className={fieldClass}
          >
            <option value="" disabled>Scegli il movimento</option>
            {MOVEMENT_TYPES.map((t) => (
              <option key={t.value} value={t.value}>{t.label}</option>
            ))}
          </select>
          {movType === 'purchase_receipt' && (
            <HelpInlineHint tone="warning" className="mt-1.5">
              Per una consegna vera del fornitore usa <Link href="/receipts/new" className="underline font-semibold">Ricevimenti</Link>:
              registra lotti, scadenza e collega l’ordine. Qui è solo per correzioni fuori ciclo.
            </HelpInlineHint>
          )}
        </div>

        <div>
          <label htmlFor="movement-ingredientProductId" className={labelClass}>
            Ingrediente <span className="text-danger">*</span>
          </label>
          <select
            key={`ingredient-${tick}`}
            id="movement-ingredientProductId"
            name="ingredientProductId"
            required
            value={ingredientId}
            onChange={(e) => { setIngredientId(e.target.value); const u = unitOf(e.target.value); if (u) setUnit(u); }}
            className={fieldClass}
          >
            <option value="">Seleziona ingrediente…</option>
            {ingredients.map((i) => (
              <option key={i.id} value={i.id}>
                {i.name} ({i.unit})
              </option>
            ))}
          </select>
        </div>

        {isExit && ingredientId && (
          <div data-testid="stock-exit-lots">
            <label htmlFor="movement-batchId" className={labelClass}>
              Lotto {mustPickLot ? <span className="text-danger">*</span> : <span className="text-ink-muted font-normal text-xs"> (opz.)</span>}
            </label>
            {ownLots.length === 0 ? (
              <p className="text-sm text-ink-muted" data-testid="stock-exit-no-lots">
                Nessun lotto con residuo per questo ingrediente: l’uscita resta nel registro come quantità senza lotto.
              </p>
            ) : (
              <select id="movement-batchId" name="batchId" required={mustPickLot} defaultValue="" key={`${ingredientId}-${movType}-${tick}`} className={fieldClass}>
                <option value="">{mustPickLot ? 'Scegli il lotto da rendere…' : 'Scelgo io: prima il lotto che scade prima'}</option>
                {ownLots.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.lotNumber ?? 'Senza numero'} · scade il {day(l.expiryDate)}{l.expired ? ' (SCADUTO)' : ''} · restano {n(l.remaining)} {l.unit}
                  </option>
                ))}
              </select>
            )}
            {cover && (cover.unattributed > 0 || cover.lotsExcess > 0 || cover.expired > 0) && (
              <p className="mt-1.5 text-xs text-warning-strong" data-testid="stock-exit-coverage">
                In magazzino {n(cover.ledger)} {cover.unit}, nei lotti {n(cover.inLots)} {cover.unit}.
                {cover.unattributed > 0 && <> {n(cover.unattributed)} {cover.unit} non hanno un lotto.</>}
                {cover.lotsExcess > 0 && <> I lotti superano il registro di {n(cover.lotsExcess)} {cover.unit}: va ricontato.</>}
                {cover.expired > 0 && <> {n(cover.expired)} {cover.unit} sono in lotti scaduti.</>}
              </p>
            )}
            {mustPickLot && (
              <p className="mt-1.5 text-xs text-ink-muted">Un reso riguarda una consegna precisa: con più lotti aperti va indicato quale.</p>
            )}
          </div>
        )}

        <div className="grid grid-cols-2 gap-4">
          <div>
            <label htmlFor="movement-quantityDelta" className={labelClass}>
              Quantità <span className="text-danger">*</span>
            </label>
            <input
              id="movement-quantityDelta"
              name="quantityDelta"
              type="number"
              step="0.001"
              min={isExit ? '0.001' : undefined}
              required
              value={quantity}
              onChange={(e) => setQuantity(e.target.value)}
              placeholder="0.00"
              className={`${fieldClass} font-mono`}
            />
          </div>
          <div>
            <label htmlFor="movement-unit" className={labelClass}>
              Unità <span className="text-danger">*</span>
            </label>
            <select key={`unit-${tick}`} id="movement-unit" name="unit" value={unit} onChange={(e) => setUnit(e.target.value)} className={fieldClass}>
              {['g','kg','ml','l','pz','bustina','foglio'].map((u) => (
                <option key={u} value={u}>{u}</option>
              ))}
            </select>
          </div>
        </div>

        <div>
          <label htmlFor="movement-notes" className={labelClass}>
            Note
            {movType === 'manual_adjustment'
              ? <span className="text-danger"> *</span>
              : <span className="text-ink-muted font-normal text-xs"> (opz.)</span>
            }
          </label>
          <textarea
            id="movement-notes"
            name="notes"
            rows={2}
            maxLength={500}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            required={movType === 'manual_adjustment'}
            placeholder={movType === 'manual_adjustment' ? 'Motivo della rettifica (obbligatorio)' : ''}
            className={`${fieldClass} resize-none`}
          />
        </div>
      </div>

      <div className="flex gap-3">
        <Link
          href="/inventory"
          className="inline-flex items-center justify-center gap-2 min-h-[44px] flex-1 py-3 text-center rounded-lg border border-border text-sm font-semibold text-ink hover:bg-surface-offset transition-colors"
        >
          Annulla
        </Link>
        <SubmitButton
          pendingLabel="Registrazione…"
          className="inline-flex items-center justify-center gap-2 min-h-[44px] flex-1 py-3 bg-primary text-primary-fg rounded-lg text-sm font-semibold hover:bg-primary-hover transition-colors"
        >
          {movType === 'return_to_supplier' ? 'Registra reso' : movType === 'waste' ? 'Registra scarto' : 'Registra movimento'}
        </SubmitButton>
      </div>
    </form>
  );
}
