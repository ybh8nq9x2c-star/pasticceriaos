'use client';

// =============================================================================
// <CompleteCostFlow> — V6 «Completa il costo». Tre passi derivati dal DATO
// (non da uno stato locale che può divergere): finché il costo è incompleto si
// chiedono solo i prezzi mancanti; poi il prezzo di vendita; poi il risultato.
// Dopo ogni salvataggio la pagina server si rilegge (router.refresh).
// =============================================================================

import { formatUnitPrice } from '@/lib/price-format';
import { useMemo, useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AlertTriangle, CheckCircle2 } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { PriceOriginLine } from '@/components/catalog/PriceOriginLine';
import { completeRecipeCostAction, type CompleteCostState } from '@/modules/catalog/actions';
import {
  EXCLUDED_COSTS_NOTE,
  MARGIN_LABEL_TITLE,
  costStateLabel,
  type RecipeCostState,
} from '@/modules/reporting/cost-status';
import type { PriceOrigin } from '@/modules/catalog/price-origin';
import type { UnitOfMeasure } from '@/lib/database.types';
import { IDLE_STATE, UNIT_SHORT, formatCurrency } from '@/lib/utils';
import { formatQuantityFull } from '@/lib/units';

export interface CostFlowLine {
  key: string;
  ingredientProductId: string;
  name: string;
  quantity: number;
  unit: UnitOfMeasure;
  priceUnit: UnitOfMeasure;
  unitPrice: number | null;
  lineCost: number | null;
  origin: PriceOrigin | null;
}

type Step = 'prices' | 'sell' | 'result';


export function CompleteCostFlow({
  recipeId,
  basePortions,
  sellPricePerPortion,
  sellPriceHint,
  state,
  lines,
  originsAvailable,
  returnTo = null,
}: {
  recipeId: string;
  basePortions: number;
  sellPricePerPortion: number | null;
  /** Come va scritto il prezzo per il regime IVA. */
  sellPriceHint: string;
  state: RecipeCostState;
  lines: CostFlowLine[];
  originsAvailable: boolean;
  /** Da dove si è arrivati (home o dettaglio costi): a costo calcolato si torna lì con un tocco. */
  returnTo?: { href: string; label: string } | null;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [skipSell, setSkipSell] = useState(false);
  const [editSell, setEditSell] = useState(false);

  const step: Step =
    state.kind !== 'complete' ? 'prices'
      : editSell || (sellPricePerPortion === null && !skipSell) ? 'sell'
      : 'result';

  function save(payload: Record<string, unknown>, after?: () => void) {
    setError(null);
    const fd = new FormData();
    fd.set('payload', JSON.stringify(payload));
    startTransition(async () => {
      const res: CompleteCostState = await completeRecipeCostAction(recipeId, IDLE_STATE, fd);
      if (res.status === 'error') setError(res.error);
      if (res.status === 'success') after?.();
      // anche con errore parziale: i prezzi salvati vanno riletti
      router.refresh();
    });
  }

  return (
    <div className="space-y-4" data-testid="cost-flow" data-step={step}>
      <ol className="flex gap-2 text-xs font-semibold" aria-label="Passi">
        {(['prices', 'sell', 'result'] as Step[]).map((s, i) => (
          <li
            key={s}
            aria-current={s === step ? 'step' : undefined}
            className={`flex-1 rounded-full px-3 py-1.5 text-center ${
              s === step ? 'bg-primary text-primary-fg' : 'bg-surface-offset text-ink-muted'
            }`}
          >
            {i + 1}. {s === 'prices' ? 'Prezzi mancanti' : s === 'sell' ? 'Prezzo di vendita' : 'Costo e margine'}
          </li>
        ))}
      </ol>

      {error && (
        <p role="alert" className="rounded-xl bg-danger-light px-4 py-2.5 text-sm text-danger" data-testid="cost-error">
          {error}
        </p>
      )}

      {returnTo && state.kind === 'complete' && (
        <p className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-xl bg-success-light px-4 py-2 text-sm text-success-strong" data-testid="cost-return">
          <span className="inline-flex items-center gap-1.5 font-semibold"><CheckCircle2 size={16} aria-hidden="true" /> Costo calcolato: €{formatCurrency(state.costPerPortion)} a porzione.</span>
          <Link href={returnTo.href} className="inline-flex min-h-[44px] items-center font-semibold underline">Torna a {returnTo.label}</Link>
        </p>
      )}

      {step === 'prices' && (
        <PricesStep
          state={state}
          lines={lines}
          basePortions={basePortions}
          recipeId={recipeId}
          pending={pending}
          onSave={(payload) => save(payload)}
        />
      )}
      {step === 'sell' && state.kind === 'complete' && (
        <SellStep
          sellPriceHint={sellPriceHint}
          costPerPortion={state.costPerPortion}
          initial={sellPricePerPortion}
          pending={pending}
          onSave={(v) => save({ sellPricePerPortion: v }, () => { setEditSell(false); setSkipSell(false); })}
          onSkip={() => { setEditSell(false); setSkipSell(true); }}
        />
      )}
      {step === 'result' && state.kind === 'complete' && (
        <ResultStep
          recipeId={recipeId}
          state={state}
          basePortions={basePortions}
          lines={lines}
          originsAvailable={originsAvailable}
          onEditSell={() => setEditSell(true)}
        />
      )}
    </div>
  );
}

// ── Passo 1: solo i prezzi che mancano (e la resa, se serve) ────────────────

function PricesStep({
  state,
  lines,
  basePortions,
  recipeId,
  pending,
  onSave,
}: {
  state: RecipeCostState;
  lines: CostFlowLine[];
  basePortions: number;
  recipeId: string;
  pending: boolean;
  onSave: (payload: Record<string, unknown>) => void;
}) {
  const missing = state.kind === 'incomplete' ? state.missingPrices : [];
  const unconvertible = state.kind === 'incomplete' ? state.unconvertible : [];
  const yieldInvalid = state.kind === 'invalid_yield';
  const priceUnitOf = useMemo(() => new Map(lines.map((l) => [l.ingredientProductId, l.priceUnit])), [lines]);
  const [prices, setPrices] = useState<Record<string, string>>({});
  const [changeYield, setChangeYield] = useState(yieldInvalid);
  const [portions, setPortions] = useState(yieldInvalid ? '' : String(basePortions));

  if (state.kind === 'empty') {
    return (
      <div className="rounded-xl border border-border bg-surface-2 p-5 text-sm text-ink-muted" data-testid="cost-empty">
        {costStateLabel(state)}.{' '}
        <Link href={`/recipes/${recipeId}/edit`} className="font-semibold text-primary link">
          Aggiungi gli ingredienti →
        </Link>
      </div>
    );
  }

  const filled = missing.filter((m) => (prices[m.ingredientProductId] ?? '').trim() !== '');
  const portionsChanged = changeYield && portions.trim() !== '' && portions.trim() !== String(basePortions);
  const canSave = !pending && (filled.length === missing.length) && (missing.length > 0 || portionsChanged) &&
    (!yieldInvalid || portions.trim() !== '');

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!canSave) return;
    onSave({
      prices: missing.map((m) => ({ ingredientProductId: m.ingredientProductId, unitPrice: prices[m.ingredientProductId] })),
      ...(portionsChanged || yieldInvalid ? { basePortions: portions.trim() } : {}),
    });
  }

  return (
    <form onSubmit={submit} className="rounded-xl border border-border bg-surface-2 p-5 space-y-4" data-testid="cost-prices-step">
      <div>
        <p className="text-sm font-bold text-ink" data-testid="cost-incomplete-label">{costStateLabel(state)}</p>
        {missing.length > 0 && (
          <p className="text-xs text-ink-muted mt-0.5">
            Scrivi quanto lo paghi, nell&apos;unità con cui lo compri. Il prezzo risulterà «inserito a mano da te»: quando
            verifichi la fattura potrai applicare il prezzo della fattura, e questo resterà nello storico.
          </p>
        )}
      </div>

      {missing.length > 0 && (
        <ul className="space-y-3">
          {missing.map((m) => {
            const u = priceUnitOf.get(m.ingredientProductId) ?? 'kg';
            return (
              <li key={m.ingredientProductId}>
                <Input
                  label={`${m.ingredientName} — € al ${UNIT_SHORT[u]}`}
                  inputMode="decimal"
                  autoComplete="off"
                  placeholder={`es. ${u === 'kg' || u === 'l' ? '1,20' : '0,30'}`}
                  value={prices[m.ingredientProductId] ?? ''}
                  onChange={(e) => setPrices((p) => ({ ...p, [m.ingredientProductId]: e.target.value }))}
                  data-testid={`cost-price-${m.ingredientProductId}`}
                  required
                />
              </li>
            );
          })}
        </ul>
      )}

      {unconvertible.length > 0 && (
        <div className="rounded-xl bg-warning-light px-3 py-2 text-sm text-warning-strong" data-testid="cost-unconvertible">
          <p className="font-semibold inline-flex items-center gap-1.5">
            <AlertTriangle size={14} aria-hidden="true" /> Unità da correggere nella ricetta
          </p>
          <p className="text-xs mt-0.5">
            {unconvertible.map((u) => u.ingredientName).join(', ')}: la quantità della ricetta non si converte
            nell&apos;unità del prezzo. Il costo resta incompleto finché non la correggi.{' '}
            <Link href={`/recipes/${recipeId}/edit`} className="font-semibold underline">Correggi la ricetta →</Link>
          </p>
        </div>
      )}

      <div className="rounded-xl border border-divider px-3 py-2.5" data-testid="cost-yield">
        {changeYield ? (
          <Input
            label="Resa: quante porzioni (pezzi) vengono da questa ricetta?"
            inputMode="numeric"
            value={portions}
            onChange={(e) => setPortions(e.target.value)}
            data-testid="cost-yield-input"
            required={yieldInvalid}
          />
        ) : (
          <p className="text-sm text-ink flex items-center justify-between gap-3">
            <span>
              Resa: <span className="font-semibold">{basePortions} {basePortions === 1 ? 'porzione' : 'porzioni'}</span>
            </span>
            <button
              type="button"
              onClick={() => setChangeYield(true)}
              className="min-h-[44px] px-2 text-xs font-semibold text-primary link"
            >
              Cambia
            </button>
          </p>
        )}
      </div>

      <Button type="submit" fullWidth loading={pending} disabled={!canSave} data-testid="cost-submit-prices">
        Calcola il costo
      </Button>
    </form>
  );
}

// ── Passo 2: il prezzo di vendita ────────────────────────────────────────────

function SellStep({
  costPerPortion,
  initial,
  pending,
  onSave,
  onSkip,
  sellPriceHint,
}: {
  costPerPortion: number;
  initial: number | null;
  pending: boolean;
  onSave: (v: string) => void;
  onSkip: () => void;
  sellPriceHint: string;
}) {
  const [value, setValue] = useState(initial !== null ? String(initial).replace('.', ',') : '');
  return (
    <form
      onSubmit={(e) => { e.preventDefault(); if (value.trim()) onSave(value.trim()); }}
      className="rounded-xl border border-border bg-surface-2 p-5 space-y-4"
      data-testid="cost-sell-step"
    >
      <p className="text-sm text-ink">
        Costo degli ingredienti: <span className="font-mono font-bold">€{formatCurrency(costPerPortion)}</span> a pezzo.
      </p>
      <Input
        label={`A quanto vendi un pezzo (una porzione)? € — ${sellPriceHint}`}
        inputMode="decimal"
        autoComplete="off"
        placeholder="es. 3,50"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        data-testid="cost-sell-input"
        required
      />
      <div className="flex flex-col gap-2 sm:flex-row">
        <Button type="submit" loading={pending} disabled={pending || !value.trim()} className="sm:flex-1" data-testid="cost-submit-sell">
          Mostra il margine
        </Button>
        <Button type="button" variant="ghost" onClick={onSkip} disabled={pending}>
          Lo metto dopo
        </Button>
      </div>
    </form>
  );
}

// ── Passo 3: costo per pezzo + margine stimato sugli ingredienti ─────────────

function ResultStep({
  recipeId,
  state,
  basePortions,
  lines,
  originsAvailable,
  onEditSell,
}: {
  recipeId: string;
  state: Extract<RecipeCostState, { kind: 'complete' }>;
  basePortions: number;
  lines: CostFlowLine[];
  originsAvailable: boolean;
  onEditSell: () => void;
}) {
  return (
    <div className="space-y-4" data-testid="cost-result">
      <div className="rounded-xl border border-border bg-surface-2 p-5">
        <p className="inline-flex items-center gap-1.5 text-xs font-semibold text-success-strong">
          <CheckCircle2 size={14} aria-hidden="true" /> Costo calcolato
        </p>
        <p className="mt-2 text-xs font-semibold text-ink-muted">Costo per pezzo</p>
        <p className="text-3xl font-bold text-ink tnum" data-testid="cost-per-portion">
          €{formatCurrency(state.costPerPortion)}
          <span className="text-sm font-normal text-ink-muted"> a porzione · resa {basePortions}</span>
        </p>
        <p className="text-xs text-ink-muted mt-1">
          Ingredienti della ricetta intera: €{formatCurrency(state.batchCost)} ÷ {basePortions}{' '}
          {basePortions === 1 ? 'porzione' : 'porzioni'}.
        </p>

        <div className="mt-4 border-t border-divider pt-3" data-testid="cost-margin">
          <p className="text-xs font-semibold text-ink-muted">{MARGIN_LABEL_TITLE}</p>
          {state.marginPct !== null && state.sellPricePerPortion !== null ? (
            <>
              <p className={`text-2xl font-bold tnum ${
                state.marginPct >= 60 ? 'text-success-strong' : state.marginPct >= 30 ? 'text-warning-strong' : 'text-danger'
              }`}>
                {state.marginPct.toLocaleString('it-IT')}%
                <span className="text-sm font-normal text-ink-muted">
                  {' '}· €{formatCurrency(state.marginPerPortion ?? 0)} a pezzo su €{formatCurrency(state.sellPricePerPortion)}
                </span>
              </p>
              <button type="button" onClick={onEditSell} className="min-h-[44px] text-xs font-semibold text-primary link">
                Cambia prezzo di vendita
              </button>
            </>
          ) : state.marginBasis === 'sell_vat_rate_missing' || state.marginBasis === 'purchase_vat_missing' ? (
            <p className="text-sm font-semibold text-warning-strong" data-testid="cost-margin-blocked">
              {state.marginBasis === 'sell_vat_rate_missing'
                ? 'Per il margine manca l’aliquota IVA di vendita di questa ricetta.'
                : `Per il margine manca l’aliquota IVA di ${state.vatMissing.length} ${state.vatMissing.length === 1 ? 'ingrediente' : 'ingredienti'}.`}{' '}
              <a href={state.marginBasis === 'sell_vat_rate_missing' ? `/recipes/${recipeId}/edit` : '/ingredients'} className="link font-semibold text-primary">Indicala</a>
            </p>
          ) : (
            <p className="text-sm text-ink-muted">
              Serve il prezzo di vendita.{' '}
              <button type="button" onClick={onEditSell} className="min-h-[44px] font-semibold text-primary link">
                Imposta il prezzo di vendita
              </button>
            </p>
          )}
          <p className="mt-1 text-xs text-ink-muted" data-testid="cost-exclusions">
            È un margine stimato sugli ingredienti: {EXCLUDED_COSTS_NOTE}.
          </p>
        </div>
      </div>

      <details className="rounded-xl border border-border bg-surface-2 p-5" data-testid="cost-sources">
        <summary className="cursor-pointer text-sm font-semibold text-ink min-h-[44px] flex items-center">
          Da dove vengono i prezzi ({lines.length} ingredienti)
        </summary>
        <ul className="mt-2 divide-y divide-divider">
          {lines.map((l) => (
            <li key={l.key} className="py-2.5 flex items-start justify-between gap-3 text-sm">
              <span className="min-w-0">
                <Link href={`/ingredients/${l.ingredientProductId}#prezzo`} className="font-medium text-ink hover:text-primary link">
                  {l.name}
                </Link>
                <span className="block text-xs text-ink-muted font-mono">
                  {formatQuantityFull(l.quantity)} {UNIT_SHORT[l.unit]}
                  {l.unitPrice !== null && ` × ${formatUnitPrice(l.unitPrice, l.priceUnit)}`}
                </span>
                {l.origin ? (
                  <PriceOriginLine origin={l.origin} compact className="mt-0.5" />
                ) : (
                  <span className="block text-xs text-warning-strong">
                    {originsAvailable ? 'origine del prezzo non disponibile' : 'origine dei prezzi non leggibile in questo momento'}
                  </span>
                )}
              </span>
              <span className="font-mono text-ink shrink-0">{l.lineCost !== null ? `€${formatCurrency(l.lineCost)}` : '—'}</span>
            </li>
          ))}
        </ul>
      </details>

      <div className="flex flex-col gap-2 sm:flex-row">
        <Link
          href={`/recipes/${recipeId}`}
          className="flex-1 inline-flex items-center justify-center min-h-[44px] rounded-lg bg-primary text-primary-fg text-sm font-semibold hover:bg-primary-hover"
          data-testid="cost-open-recipe"
        >
          Vai alla ricetta
        </Link>
        <Link
          href="/dashboard"
          className="flex-1 inline-flex items-center justify-center min-h-[44px] rounded-lg border border-border text-ink text-sm font-semibold hover:bg-surface-offset"
        >
          Torna a Oggi
        </Link>
      </div>
    </div>
  );
}
