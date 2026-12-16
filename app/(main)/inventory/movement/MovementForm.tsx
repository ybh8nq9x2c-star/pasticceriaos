'use client';

// =============================================================================
// app/(main)/inventory/movement/MovementForm.tsx
// Movimento manuale della sola materia prima della scheda. L'invenduto dei prodotti
// finiti ha un registro separato e resta nel flusso del Banco.
// R4 (092): scarto e reso al fornitore passano da `record_stock_exit`: registro e
// lotti nella stessa transazione. Si sceglie il lotto (o lo sceglie la scadenza),
// e la merce che nel registro c'è ma nei lotti no resta dichiarata.
// =============================================================================

import { Fragment, useEffect, useMemo, useRef, useState, useActionState } from 'react';
import { Boxes, Check, CircleAlert, CircleCheck, Layers3, PackagePlus, RefreshCw, SlidersHorizontal, Trash2, Undo2 } from 'lucide-react';
import { Button, ButtonLink, Spinner } from '@/components/ui/Button';
import { Card, CardFooter, CardHeader, CardTitle } from '@/components/ui/Card';
import { LinkPending } from '@/components/ui/LinkPending';
import { cn, IDLE_STATE, UNIT_SHORT } from '@/lib/utils';
import { loadStockExitLotsAction, recordMovementAction, recordStockExitAction } from '@/modules/inventory/actions';
import { stockExitLotSelection } from '@/modules/inventory/lot-selection';
import type { AnswerBatch } from '@/modules/inventory/types';
import { newRequestKey } from '@/lib/device-draft';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { HelpInlineHint } from '@/components/help/HelpInlineHint';
import { stockAdjustPreview } from '@/lib/stock-adjust';
import { formatQuantityFull, unitConversionFactor } from '@/lib/units';
import type { UnitOfMeasure } from '@/lib/database.types';

interface IngredientOption { id: string; name: string; unit: UnitOfMeasure }
const units = Object.keys(UNIT_SHORT) as UnitOfMeasure[];
type LotRead = Awaited<ReturnType<typeof loadStockExitLotsAction>>;

const EXIT_TYPES = ['waste', 'return_to_supplier'];
// Lotti e copertura per intero: un residuo di 0,0004 kg non si legge «0».
const n = (v: number) => formatQuantityFull(v);
const day = (iso: string) => iso.split('-').reverse().join('/');

const MOVEMENT_TYPES = [
  { value: 'waste', label: 'Scarico / Scarto', short: 'Scarto', icon: Trash2 },
  { value: 'return_to_supplier', label: 'Reso al fornitore', short: 'Reso', icon: Undo2 },
  { value: 'manual_adjustment', label: 'Rettifica manuale', short: 'Rettifica', icon: SlidersHorizontal },
  { value: 'purchase_receipt', label: 'Acquisto fuori ciclo', short: 'Acquisto fuori ciclo', icon: PackagePlus },
  { value: 'initial_stock', label: 'Stock iniziale', short: 'Stock iniziale', icon: Boxes },
] as const;

// Su iOS il select nativo ignora la sola min-height.
const fieldClass = 'block min-h-11 [&:is(select)]:h-11 w-full min-w-0 rounded-lg border border-border bg-surface-2 px-3 py-2 text-base text-ink focus:ring-2 focus:ring-focus-ring focus:border-focus disabled:opacity-60';
const labelClass = 'block text-xs font-bold text-ink mb-1';
const warningClass = 'rounded-lg border border-warning-soft bg-warning-light p-3 text-xs text-warning-strong';
const required = <span className="text-danger" aria-hidden="true">*</span>;

// Il formato decimale arrotonda anche i mezzi passi esatti come il registro:
// 0,15 g = 0,00015 kg diventa 0,0002 kg, senza il rumore del prodotto in virgola mobile.
const registerAmount = new Intl.NumberFormat('en-US', { useGrouping: false, maximumFractionDigits: 4 });

function MovementPreview({ quantity, unit, stockUnit, current, isExit, isAdjustment }: {
  quantity: string; unit: string; stockUnit: string; current: number | null; isExit: boolean; isAdjustment: boolean;
}) {
  const amount = Number(quantity);
  if (!quantity || !Number.isFinite(amount)) return null;
  const factor = unitConversionFactor(unit as UnitOfMeasure, stockUnit as UnitOfMeasure);
  const symbol = UNIT_SHORT[stockUnit as UnitOfMeasure] ?? stockUnit;
  if (factor === null) return <p className="text-sm text-warning-strong">Scegli un’unità compatibile con {symbol}.</p>;
  if (!amount || (isExit && amount < 0)) return <p className="text-sm text-warning-strong">
    {isAdjustment ? 'Indica di quanto cambia la giacenza.' : 'Inserisci una quantità maggiore di zero.'}
  </p>;
  // Solo anteprima. Le action ricevono sempre quantità e unità originali, anche per le uscite.
  const converted = Number((Math.abs(amount) * factor).toFixed(7));
  if (!Number.isFinite(converted)) return null;
  const { delta, newStock, valid } = stockAdjustPreview({
    mode: 'delta', sign: isExit || (isAdjustment && amount < 0) ? -1 : 1, value: registerAmount.format(converted), current,
  });
  if (!valid) return <p className="text-sm text-warning-strong">Quantità troppo piccola per il registro in {symbol}.</p>;
  if (current !== null && newStock !== null && isExit && newStock < 0) {
    return <p className="text-sm text-warning-strong tnum">Giacenza insufficiente per questa uscita. Saldo attuale {n(current)}&nbsp;{symbol}.</p>;
  }
  return <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 rounded-lg bg-surface-offset px-3 py-2 text-sm tnum [overflow-wrap:anywhere]">
    <span>{converted === Math.abs(delta) ? 'Variazione' : 'Variazione arrotondata'} <strong>{delta > 0 ? '+' : ''}{n(delta)}&nbsp;{symbol}</strong></span>
    {current !== null && newStock !== null && <span>
      <span className="sr-only">Giacenza prima e dopo </span>{n(current)} → <strong>{n(newStock)}&nbsp;{symbol}</strong>
    </span>}
  </div>;
}

export function MovementForm({ ingredient, initialType, backHref, currentQuantity = null, onCancel, onSavingChange, onDirtyChange }: {
  ingredient: IngredientOption;
  initialType: '' | 'waste' | 'return_to_supplier' | 'initial_stock';
  backHref: string;
  currentQuantity?: number | null;
  onCancel?: () => void;
  onSavingChange?: (saving: boolean) => void;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const ingredientId = ingredient.id;
  const [movType, setMovType] = useState<string>(initialType);
  const [choosing, setChoosing] = useState(!onCancel || !initialType);
  const preset = MOVEMENT_TYPES.find(t => t.value === movType);
  const compatible = units.filter(u => unitConversionFactor(u, ingredient.unit) !== null);
  const [selected, setSelected] = useState<AnswerBatch | null>(null);
  const [unit, setUnit] = useState(ingredient.unit);
  const [quantity, setQuantity] = useState('');
  const quantityInput = useRef<HTMLInputElement>(null);
  const [notes, setNotes] = useState('');
  // React azzera il form dopo l'invio. I menu controllati ripartono dai valori effettivi.
  const [tick, setTick] = useState(0);
  const isExit = EXIT_TYPES.includes(movType);
  const [outcome, formAction, saving] = useActionState(isExit ? recordStockExitAction : recordMovementAction, IDLE_STATE);
  const [showOutcome, setShowOutcome] = useState(false);
  // Identità del movimento: resta la stessa finché non riesce, poi se ne prende una nuova.
  const [requestKey, setRequestKey] = useState(() => newRequestKey());
  const [retry, setRetry] = useState(0);
  const [read, setRead] = useState<{ key: string; result: LotRead; outcome: typeof outcome } | null>(null);
  const key = isExit ? `${ingredientId}-${movType}-${retry}` : '';
  const result = read?.key === key && read.outcome === outcome ? read.result : null;
  const ready = result?.status === 'ready' ? result : null;
  const ownLots = ready?.lots ?? [];
  const cover = ready?.coverage;
  const choice = stockExitLotSelection(ownLots, selected, movType === 'return_to_supplier');
  const currentLot = choice.current;
  const blocked = !movType || (isExit && (!ready || choice.blocked));
  const dirty = Boolean(quantity || notes || selected);
  useEffect(() => { onSavingChange?.(saving); }, [saving, onSavingChange]);
  useEffect(() => { onDirtyChange?.(dirty); }, [dirty, onDirtyChange]);

  function chooseType(type: string) {
    if (type === movType) return;
    setMovType(type);
    setShowOutcome(false);
    setRead(null);
    setSelected(null);
  }

  useEffect(() => {
    if (!key) return;
    let active = true;
    loadStockExitLotsAction(ingredientId).then(
      result => { if (active) setRead({ key, result, outcome }); },
      () => { if (active) setRead({ key, outcome, result: { status: 'error', error: 'Non riesco a leggere i lotti.' } }); },
    );
    return () => { active = false; };
  }, [ingredientId, key, outcome]);

  useEffect(() => {
    if (outcome.status === 'idle') return;
    setShowOutcome(true);
    if (outcome.status === 'success') {
      setRequestKey(newRequestKey());
      setQuantity('');
      setNotes('');
      setSelected(null);
      setUnit(ingredient.unit);
      // Entrambe le action aggiornano scheda e anagrafica con revalidatePath.
    }
    // Rileggiamo i lotti dopo ogni tentativo, mantenendo la scelta in caso di rifiuto.
    setTick((t) => t + 1);
  }, [outcome, ingredient.unit]);

  // Digitare quantità o note non ricostruisce l'elenco dei lotti.
  const lotOptions = useMemo(() => ready?.lots.map(l => (
    <option key={l.id} value={l.id}>
      {l.lotNumber ?? 'Senza numero'} · scade il {day(l.expiryDate)}{l.expiryDate < ready.today ? ' (SCADUTO)' : ''} · restano {n(l.quantityRemaining)} {l.unit}
    </option>
  )), [ready]);
  const hasCoverageWarning = cover && (cover.unattributedQuantity > 0 || cover.lotsExcessQuantity > 0 || cover.expiredQuantity > 0);
  const isAdjustment = movType === 'manual_adjustment';
  const saved = showOutcome && outcome.status === 'success';
  const Container = onCancel ? Fragment : Card;
  const current = cover?.unit === ingredient.unit ? cover.ledgerQuantity : currentQuantity;

  return (
    <form action={formAction} aria-busy={saving}
      onChange={() => setShowOutcome(false)}
      onSubmit={event => { if (blocked || saving) event.preventDefault(); else setShowOutcome(false); }}>
      <input type="hidden" name="requestKey" value={requestKey} />
      <input type="hidden" id="movement-ingredientProductId" name="ingredientProductId" value={ingredientId} />
      <Container>
        {!onCancel && <CardHeader>
          <CardTitle className="[overflow-wrap:anywhere]">Nuovo movimento · {ingredient.name}</CardTitle>
        </CardHeader>}
        <fieldset disabled={saving} className={cn('min-w-0 space-y-3', onCancel ? 'pb-3' : 'p-4 sm:p-5')}>
          <legend className="sr-only">Dati del movimento</legend>
          <div className="min-w-0">
            <label id="movement-type-label" htmlFor="movement-movementType" className={choosing ? labelClass : 'sr-only'}>Tipo movimento {required}</label>
            <div className="hidden [@media(scripting:none)]:block">
              <select key={`type-${tick}`} id="movement-movementType" name="movementType" required
                value={movType} onChange={event => chooseType(event.target.value)} className={fieldClass}>
                <option value="" disabled>Scegli il movimento</option>
                {MOVEMENT_TYPES.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
              </select>
            </div>
            {!choosing && preset ? (
              <div className="flex items-center justify-between gap-2 rounded-lg bg-surface-offset px-3">
                <strong className="inline-flex items-center gap-2 text-sm"><preset.icon size={18} aria-hidden />
                  {preset.value === 'waste' ? preset.short : preset.label}
                </strong>
                <Button variant="ghost" size="sm" className="min-h-11" aria-label="Cambia tipo di movimento"
                  onClick={() => setChoosing(true)}>Cambia</Button>
              </div>
            ) : <div role="group" aria-labelledby="movement-type-label"
              className="grid grid-cols-6 gap-2 md:grid-cols-5 bigtext:grid-cols-2 [@media(scripting:none)]:hidden">
              {MOVEMENT_TYPES.map(({ value, label, short, icon: Icon }, index) => {
                const active = movType === value;
                return <Button key={value} type="button" variant="secondary" aria-pressed={active}
                  aria-label={value === 'waste' ? short : label}
                  data-dialog-focus={!initialType && index === 0 ? '' : undefined}
                  onClick={() => { chooseType(value); if (onCancel) setChoosing(false); quantityInput.current?.focus(); }}
                  className={cn('!h-auto min-h-11 flex-col !gap-1 !whitespace-normal !px-1 py-2 text-center [overflow-wrap:anywhere]',
                    index < 3 ? 'col-span-2' : 'col-span-3', 'md:col-span-1 bigtext:col-span-1',
                    active ? '!border-primary !bg-primary-light !font-bold' : '!font-normal')}>
                  {active ? <Check size={18} aria-hidden /> : <Icon size={18} aria-hidden />}
                  {short}
                </Button>;
              })}
            </div>}
          </div>

          <div>
            <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,1fr)] gap-3 bigtext:grid-cols-1">
              <div>
                <label htmlFor="movement-quantityDelta" className={labelClass}>
                  Quantità {required}{movType && <span className="ml-1 text-ink-muted">
                    {isAdjustment ? '± rettifica' : isExit ? '− uscita' : '+ entrata'}
                  </span>}
                </label>
                <input ref={quantityInput} data-dialog-focus={initialType ? '' : undefined}
                  id="movement-quantityDelta" name="quantityDelta" type="number" step="0.0001"
                  inputMode={isAdjustment ? undefined : 'decimal'} min={isAdjustment ? undefined : '0.0001'} required
                  value={quantity} onChange={(e) => setQuantity(e.target.value)}
                  aria-describedby={isAdjustment || isExit ? 'movement-quantity-help movement-preview' : 'movement-preview'}
                  placeholder="0,00" className={`${fieldClass} tnum font-bold !text-xl !py-1`} />
              </div>
              <div>
                <label htmlFor="movement-unit" className={labelClass}>Unità {required}</label>
                <select key={`unit-${tick}`} id="movement-unit" name="unit" value={unit} onChange={(e) => setUnit(e.target.value as UnitOfMeasure)} className={fieldClass}>
                  {compatible.map(u => <option key={u} value={u}>{u}</option>)}
                </select>
              </div>
            </div>
            {(isAdjustment || isExit) && (
              <p id="movement-quantity-help" className="mt-1 text-xs text-ink-muted">
                {isAdjustment ? 'Per togliere merce usa il segno meno.' : 'Scrivi la quantità da togliere senza il segno meno.'}
              </p>
            )}
            <div id="movement-preview" role="status" aria-atomic="true" className="mt-2 empty:hidden">
              {movType && (!isExit || ready) && <MovementPreview quantity={quantity} unit={unit}
                stockUnit={ingredient.unit} current={current} isExit={isExit} isAdjustment={isAdjustment} />}
            </div>
          </div>

          {movType === 'purchase_receipt' && (
            <HelpInlineHint tone="warning" className={warningClass}>
              Solo per acquisti fuori ciclo. Il movimento aggiorna la giacenza senza collegare un ordine o registrare lotti e scadenze.
            </HelpInlineHint>
          )}

          {key && !result && (
            <p role="status" className="flex min-h-11 items-center gap-2 text-sm text-ink-muted">
              <Spinner /> Carico i lotti e le giacenze…
            </p>
          )}
          {result?.status === 'error' && (
            <div role="alert" className={warningClass}>
              <p>{result.error}</p>
              <Button variant="secondary" className="mt-2" onClick={() => setRetry(t => t + 1)}>
                <RefreshCw size={16} aria-hidden="true" /> Ricarica i lotti
              </Button>
            </div>
          )}
          {ready && (
            <div data-testid="stock-exit-lots" className="space-y-2 rounded-lg bg-bg p-3">
              <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                <div className="inline-flex items-center gap-1.5 text-xs font-bold">
                  <Layers3 size={16} aria-hidden="true" />
                  {ownLots.length || choice.missing ? (
                    <label htmlFor="movement-batchId">
                      Lotto {choice.required ? required : <span className="font-normal text-ink-muted">(opz.)</span>}
                    </label>
                  ) : 'Lotti'}
                </div>
                {cover && !hasCoverageWarning && (
                  <span className="tnum text-xs text-ink-muted">In magazzino <strong className="text-ink">{n(cover.ledgerQuantity)} {cover.unit}</strong></span>
                )}
              </div>

              {ownLots.length === 0 && !choice.missing ? (
                <p className="text-xs text-ink-muted" data-testid="stock-exit-no-lots">
                  Nessun lotto con residuo per questo ingrediente. L’uscita resta nel registro come quantità senza lotto.
                </p>
              ) : (
                <select id="movement-batchId" name="batchId" required={choice.required} value={selected?.id ?? ''}
                  aria-describedby="movement-lot-info" aria-invalid={choice.missing || choice.changed || undefined}
                  onChange={e => setSelected(ownLots.find(l => l.id === e.target.value) ?? null)} key={key} className={fieldClass}>
                  {choice.missing && <option value={selected?.id} disabled>Lotto non disponibile</option>}
                  <option value="" disabled={choice.required}>{choice.required ? 'Scegli un lotto…' : 'Usa il lotto con la scadenza più vicina'}</option>
                  {lotOptions}
                </select>
              )}

              <div id="movement-lot-info" className="space-y-2 text-xs text-ink-muted empty:hidden">
                {choice.missing && (
                  <div role="alert" className={warningClass}>
                    <p>Il lotto scelto non è più disponibile. {ownLots.length ? 'Scegli un altro lotto.' : 'Non ci sono altri lotti aperti.'}</p>
                    <Button variant="secondary" className="mt-2" onClick={() => setRetry(t => t + 1)}>
                      <RefreshCw size={16} aria-hidden="true" /> Ricarica i lotti
                    </Button>
                  </div>
                )}
                {choice.changed && selected && currentLot && (
                  <div role="alert" className={warningClass}>
                    <p>Il residuo del lotto è cambiato da {n(selected.quantityRemaining)} {selected.unit} a {n(currentLot.quantityRemaining)} {currentLot.unit}.</p>
                    <Button variant="secondary" className="mt-2 !h-auto min-h-11 !whitespace-normal py-2" onClick={() => setSelected(currentLot)}>
                      <Check size={16} aria-hidden="true" /> Ho verificato il nuovo residuo
                    </Button>
                  </div>
                )}
                {currentLot && !choice.changed && (
                  <p className="tnum md:hidden">
                    {currentLot.expiryDate < ready.today ? 'Scaduto il' : 'Scade il'} {day(currentLot.expiryDate)}
                    {' · '}Restano <strong className="text-ink">{n(currentLot.quantityRemaining)} {currentLot.unit}</strong>
                  </p>
                )}
                {movType === 'return_to_supplier' && ownLots.length > 1 && !selected && (
                  <p>Indica da quale lotto proviene il reso.</p>
                )}
                {cover && hasCoverageWarning && (
                  <p className="tnum text-warning-strong" data-testid="stock-exit-coverage">
                    In magazzino {n(cover.ledgerQuantity)} {cover.unit}, nei lotti {n(cover.lotsQuantity)} {cover.unit}.
                    {cover.unattributedQuantity > 0 && <> {n(cover.unattributedQuantity)} {cover.unit} non hanno un lotto.</>}
                    {cover.lotsExcessQuantity > 0 && <> I lotti superano il registro di {n(cover.lotsExcessQuantity)} {cover.unit}. Verifica il conteggio.</>}
                    {cover.expiredQuantity > 0 && <> {n(cover.expiredQuantity)} {cover.unit} sono in lotti scaduti.</>}
                  </p>
                )}
              </div>
            </div>
          )}

          <div>
            <label htmlFor="movement-notes" className={labelClass}>
              {isAdjustment ? <>Motivo della rettifica {required}</> : <>Note <span className="font-normal text-ink-muted">(opz.)</span></>}
            </label>
            <textarea id="movement-notes" name="notes" rows={isAdjustment ? 2 : 1} maxLength={500}
              value={notes} onChange={(e) => setNotes(e.target.value)} required={isAdjustment}
              placeholder={isAdjustment ? 'Perché correggi la giacenza?' : ''}
              className={`${fieldClass} resize-y`} />
          </div>
        </fieldset>

        {showOutcome && outcome.status === 'error' && (
          <div role="alert" data-testid={isExit ? 'stock-exit-error' : undefined}
            className={cn('mb-3 flex items-start gap-2 rounded-lg border border-danger-soft bg-danger-light p-3 text-sm text-danger', !onCancel && 'mx-4 sm:mx-5')}>
            <CircleAlert size={18} aria-hidden="true" className="mt-0.5 shrink-0" />
            <p className="[overflow-wrap:anywhere]">{outcome.error}</p>
          </div>
        )}
        {saved && (
          <div role="status" data-testid={isExit ? 'stock-exit-outcome' : 'movement-outcome'}
            className={cn('mb-3 flex items-start gap-2 rounded-lg border border-success-soft bg-success-light p-3 text-sm text-success-strong', !onCancel && 'mx-4 sm:mx-5')}>
            <CircleCheck size={18} aria-hidden="true" className="mt-0.5 shrink-0" />
            <p className="[overflow-wrap:anywhere]">{outcome.message}</p>
          </div>
        )}

        <CardFooter className={cn('flex-wrap justify-end', onCancel && 'sticky bottom-0 z-10 bg-surface-2 !px-0 !pb-0')}>
          {onCancel ? <Button type="button" variant="ghost" disabled={saving} onClick={onCancel} className="min-h-11">
            {saved ? 'Torna alla scheda' : 'Annulla'}
          </Button> : !saving && <ButtonLink href={backHref} replace prefetch={false} variant="ghost" className="relative min-h-11">
            {saved ? 'Torna alla scheda' : 'Annulla'} <LinkPending />
          </ButtonLink>}
          <SubmitButton disabled={blocked} pendingLabel="Registrazione…"
            className="min-h-11 flex-1 rounded-lg bg-primary px-3 py-2 text-sm font-bold text-primary-fg transition-colors hover:bg-primary-hover disabled:cursor-not-allowed sm:flex-none sm:px-5">
            <Check size={18} className="shrink-0" aria-hidden="true" />
            {movType === 'return_to_supplier' ? 'Registra reso' : movType === 'waste' ? 'Registra scarto' : 'Registra movimento'}
          </SubmitButton>
        </CardFooter>
      </Container>
    </form>
  );
}
