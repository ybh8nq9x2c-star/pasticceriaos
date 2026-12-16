'use client';

// =============================================================================
// app/(main)/production/new/NewPlanForm.tsx
// Form piano di produzione. I dati iniziali (ricette, suggerimenti, ordini di
// oggi) arrivano dal SERVER via props (P0-1: niente fetch client mute). Le due
// letture dinamiche — ordini per data e fabbisogno live — passano da server
// action tipizzate: o dati, o errore visibile con "Riprova". Mai liste vuote
// ambigue.
// V5: bozza su QUESTO dispositivo (ripresa dopo «Ordina →» o una telefonata),
// conferma prima di sostituire le ricette con «Riparti», ricevuta del passaggio
// prenotazioni → piano (proposto / inserito / già coperto), chiave di richiesta
// (ADR 008): un ritentativo non crea un secondo piano né urta la data.
// =============================================================================

import { useEffect, useRef, useState, useTransition, useActionState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { Cake } from 'lucide-react';
import { formatQuantityFull, orderQuantityFor } from '@/lib/units';
import { outputText } from '@/modules/production/simulation';
import { IDLE_STATE, UNIT_LABELS, cn } from '@/lib/utils';
import {
  createPlanAction,
  ordersForPlanDateAction,
  previewRequirementsAction,
  type CreatePlanState,
} from '@/modules/production/actions';
import type { PlanPickups } from '@/modules/production/service';
import { ReservationFacts } from '@/components/production/ReservationFacts';
import { SourceStamp } from '@/components/ui/SourceStamp';
import { PassageReceipt } from '@/components/shared/PassageReceipt';
import { DraftResumeBanner, DraftSavedNote, DraftUnavailableGate } from '@/components/shared/DraftResume';
import { useWorkDraft, type ServerDraftSnapshot } from '@/components/shared/useWorkDraft';
import { legacyDraftStorageKey, isMeaningfulPlan, isPlanDraft, type PlanDraftData } from '@/lib/device-draft';
import { applyBookingsToPlan, bookingToPlanPassage, type PassageReceiptModel } from '@/lib/passage-receipt';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { QuantityStepper } from '@/components/ui/QuantityStepper';
import { StickyActionBar } from '@/components/ui/StickyActionBar';
import type { UnitOfMeasure } from '@/lib/database.types';

export interface RecipeOption { id: string; name: string; emoji: string | null; basePortions: number; piecesPerBatch?: number | null }
export interface PlanSuggestionOption {
  kind: 'last' | 'sameWeekday';
  planDate: string;
  label: string;
  items: { recipeId: string; recipeName: string; batchCount: number }[];
}
interface PlanRow { key: number; recipeId: string; batchCount: string; notes: string }
interface LiveRequirement {
  ingredientProductId: string;
  ingredientName: string;
  unit: UnitOfMeasure;
  totalRequired: number;
  currentStock: number;
  shortage: number;
  status: 'ok' | 'warn' | 'danger' | 'unit_incompatible';
  excluded: { recipeId: string; quantity: number; recipeUnit: UnitOfMeasure }[];
}

let keyCounter = 0;

export function NewPlanForm({
  orgId,
  recipes,
  suggestions,
  initialPickups,
  initialDate,
  loadErrors,
  initialDraft,
  draftUnavailable = false,
}: {
  /** ADR 011: bozza del piano letta dal server per questo utente. */
  initialDraft?: ServerDraftSnapshot | null;
  /** P3: la lettura della bozza sul server è fallita (≠ nessuna bozza). */
  draftUnavailable?: boolean;
  orgId: string;
  recipes: RecipeOption[];
  suggestions: PlanSuggestionOption[];
  initialPickups: PlanPickups | null;
  initialDate: string;
  loadErrors: string[];
}) {
  const router = useRouter();
  // Precompila dall'ultimo piano (se esiste): mai partire da una tela bianca.
  const [rows, setRows] = useState<PlanRow[]>(() =>
    suggestions.length > 0
      ? suggestions[0].items.map((it) => ({ key: ++keyCounter, recipeId: it.recipeId, batchCount: String(it.batchCount), notes: '' }))
      : [{ key: ++keyCounter, recipeId: '', batchCount: '1', notes: '' }],
  );
  const [planDate, setPlanDate] = useState(initialDate);
  const [pickups, setPickups] = useState(initialPickups);
  const customerOrders = pickups?.orders ?? [];
  const reservations = pickups?.reservations;
  const [ordersError, setOrdersError] = useState<string | null>(initialPickups ? null : 'lettura non riuscita');
  const ordersSeq = useRef(0);
  const [ordersPending, startOrdersTransition] = useTransition();
  const [requirements, setRequirements] = useState<LiveRequirement[]>([]);
  const [reqLoading, setReqLoading] = useState(false);
  const [reqError, setReqError] = useState<string | null>(null);

  const [state, formAction] = useActionState<CreatePlanState, FormData>(createPlanAction, IDLE_STATE);
  const [notes, setNotes] = useState('');
  const [openKey, setOpenKey] = useState<number | null>(null);
  const [bookingPassage, setBookingPassage] = useState<PassageReceiptModel | null>(null);
  const [confirmReplace, setConfirmReplace] = useState<PlanSuggestionOption | 'blank' | null>(null);

  // ADR 011 (D2 = C): bozza del piano sul server, ripresa da qualsiasi dispositivo.
  const draft = useWorkDraft<PlanDraftData>({
    kind: 'plan',
    initial: initialDraft ?? null,
    serverState: draftUnavailable ? 'unavailable' : 'loaded',
    legacyStorageKey: legacyDraftStorageKey('plan', orgId),
    isData: isPlanDraft,
    isMeaningful: isMeaningfulPlan,
  });
  const recipeName = (id: string) => recipes.find((r) => r.id === id)?.name ?? '';
  const openIdx = rows.findIndex((r) => r.key === openKey);
  const openLabel = openIdx >= 0 ? `riga ${openIdx + 1}${rows[openIdx].recipeId ? ` · ${recipeName(rows[openIdx].recipeId)}` : ''}` : null;
  const draftRows = rows.map((r) => ({ recipeId: r.recipeId, batchCount: r.batchCount, notes: r.notes }));
  const rowsKey = JSON.stringify(draftRows);
  useEffect(() => {
    draft.save({ planDate, notes, rows: draftRows }, openLabel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [planDate, notes, rowsKey, openLabel]);

  function resumeDraft() {
    const d = draft.resume();
    if (!d) return;
    const restored = d.data.rows.map((r) => ({ key: ++keyCounter, ...r }));
    setRows(restored.length > 0 ? restored : [{ key: ++keyCounter, recipeId: '', batchCount: '1', notes: '' }]);
    setNotes(d.data.notes);
    if (d.data.planDate && d.data.planDate !== planDate) onDateChange(d.data.planDate);
    const m = d.openRow?.match(/^riga (\d+)/);
    const row = m ? restored[Number(m[1]) - 1] : undefined;
    if (row) {
      setOpenKey(row.key);
      setTimeout(() => document.getElementById(`plan-row-${row.key}`)?.focus(), 50);
    }
  }

  /** Le ricette attuali sono lavoro dell'operatore (non la riga vuota iniziale)? */
  const hasWork = rows.some((r) => r.recipeId !== '');

  // Ordini clienti REALI per la data scelta: server action, errore visibile.
  function loadOrdersFor(date: string) {
    const seq = ++ordersSeq.current;
    setBookingPassage(null);
    setPickups(null);
    setOrdersError(null);
    if (!date) return;
    startOrdersTransition(async () => {
      const res = await ordersForPlanDateAction(date);
      if (seq !== ordersSeq.current) return;
      if (res.ok) {
        setPickups(res.pickups);
      } else {
        setOrdersError(res.error);
      }
    });
  }

  function onDateChange(date: string) {
    setPlanDate(date);
    loadOrdersFor(date);
  }

  function applySuggestion(s: PlanSuggestionOption) {
    setRows(s.items.map((it) => ({ key: ++keyCounter, recipeId: it.recipeId, batchCount: String(it.batchCount), notes: '' })));
    setConfirmReplace(null);
    setBookingPassage(null);
  }
  function startBlank() {
    setRows([{ key: ++keyCounter, recipeId: '', batchCount: '1', notes: '' }]);
    setConfirmReplace(null);
    setBookingPassage(null);
  }
  /** UX-15: «Riparti» sostituisce le ricette → conferma se c'è già lavoro. */
  function askReplace(target: PlanSuggestionOption | 'blank') {
    if (!hasWork) {
      if (target === 'blank') startBlank();
      else applySuggestion(target);
      return;
    }
    setConfirmReplace(target);
  }

  /**
   * Aggiunge al piano le ricette degli ordini clienti (infornate per coprire i
   * pezzi) e mostra la ricevuta del passaggio: proposto / inserito / alzato /
   * già coperto, con le personalizzate da pianificare a mano.
   */
  function addFromCustomerOrders() {
    if (!reservations) return;
    const outcome = applyBookingsToPlan(customerOrders, recipes, rows, () => ++keyCounter, reservations);
    if (outcome.lines.length > 0) setRows(outcome.rows);
    setBookingPassage(bookingToPlanPassage(outcome, customerOrders.length, new Date()));
  }

  useEffect(() => {
    if (state.status === 'success' && 'planId' in state) {
      // P3 round 3: clear() chiude sul server solo la bozza usata da questo form
      // (ripresa o salvata qui); una bozza proposta e mai ripresa resta.
      draft.clear();
      router.push(`/production/${state.planId}${state.replayed ? '?gia=1' : '?creato=1'}`);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, router]);

  // FABBISOGNO LIVE: server action debounced; le risposte stale si scartano
  // con un contatore di richiesta (le action non sono abortabili).
  const reqSeq = useRef(0);
  const itemsKey = rows.map((r) => `${r.recipeId}:${r.batchCount}`).join('|');
  useEffect(() => {
    const items = rows
      .filter((r) => r.recipeId && (Number(r.batchCount) || 0) > 0)
      .map((r) => ({ recipeId: r.recipeId, batchCount: Number(r.batchCount) || 1 }));
    const seq = ++reqSeq.current;
    if (items.length === 0 || !planDate) {
      setRequirements([]);
      setReqLoading(false);
      setReqError(null);
      return;
    }
    setReqLoading(true);
    setRequirements([]);
    const t = setTimeout(async () => {
      const res = await previewRequirementsAction(items, planDate);
      if (seq !== reqSeq.current) return; // risposta stale: ignora
      if (res.ok) {
        setRequirements(res.requirements as LiveRequirement[]);
        setReqError(null);
      } else {
        setReqError(res.error);
      }
      setReqLoading(false);
    }, 350);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itemsKey, planDate]);

  function addRow() {
    setRows((p) => [...p, { key: ++keyCounter, recipeId: '', batchCount: '1', notes: '' }]);
  }
  function removeRow(key: number) {
    setRows((p) => p.filter((r) => r.key !== key));
  }
  function updateRow(key: number, field: keyof PlanRow, value: string) {
    setRows((p) => p.map((r) => (r.key === key ? { ...r, [field]: value } : r)));
  }

  function handleSubmit(formData: FormData) {
    const items = rows.map((r, i) => ({
      recipeId: r.recipeId,
      batchCount: Number(r.batchCount),
      notes: r.notes || null,
      sortOrder: i,
    }));
    formData.set('items', JSON.stringify(items));
    formData.set('requestKey', draft.requestKey);
    formAction(formData);
  }

  return (
    // data-draft-state: «checking» finché il hook non ha controllato se c'è una bozza da proporre (prima
    // dell'idratazione il banner non c'è ancora anche se la bozza esiste); poi «pending», «unavailable» o «none».
    <form
      action={handleSubmit}
      className="space-y-6"
      data-draft-state={!draft.ready ? 'checking' : draft.pending ? 'pending' : draft.unavailablePending ? 'unavailable' : 'none'}
    >
      {/* Sorgenti server non disponibili: dirlo chiaramente, mai liste mute. */}
      {loadErrors.length > 0 && (
        <div role="alert" className="rounded-xl bg-warning-light border border-warning-soft p-3 text-sm text-warning-strong">
          {loadErrors.join(' ')}{' '}
          <button type="button" onClick={() => router.refresh()} className="font-semibold underline">
            Ricarica
          </button>
        </div>
      )}
      {draft.pending && (
        <DraftResumeBanner
          where={draft.pendingFrom === 'server' ? 'server' : 'device'}
          origin={draft.pendingOrigin ?? 'mine'}
          savedAt={draft.pending.savedAt}
          summary={`Piano del ${draft.pending.data.planDate} · ${draft.pending.data.rows.filter((r) => r.recipeId).length} ricette: ${draft.pending.data.rows
            .map((r) => recipeName(r.recipeId))
            .filter(Boolean)
            .slice(0, 3)
            .join(', ')}`}
          openRow={draft.pending.openRow}
          onResume={resumeDraft}
          onDiscard={draft.discard}
          discardFailed={draft.discardFailed}
          locksForm
        />
      )}
      {draft.unavailablePending && <DraftUnavailableGate onContinue={draft.continueWithoutDraft} />}
      {/* Residuo 1: niente da scrivere finché la bozza salvata non è risolta (anche prima dell'idratazione). */}
      <fieldset
        disabled={draft.locked}
        data-testid="draft-locked-area"
        className={cn('m-0 min-w-0 space-y-6 border-0 p-0', (draft.pending || draft.unavailablePending) && 'opacity-60')}
      >
      {state.status === 'error' && (
        <div role="alert" className="rounded-xl bg-danger-light border border-danger-soft p-3 text-sm text-danger">
          {state.error}{' '}
          {/* P3: la promessa segue l'esito reale del salvataggio della bozza (prima diceva «su questo dispositivo»). */}
          <span className="text-ink">
            {draft.savedAt && draft.available
              ? 'La bozza è salvata sul server: riprova, non verrà creato un secondo piano.'
              : 'Riprova: non verrà creato un secondo piano. La bozza non risulta salvata, quindi non uscire dalla pagina.'}
          </span>
        </div>
      )}

      {/* Dati piano */}
      <div className="bg-surface-2 rounded-xl border border-border p-6 space-y-5">
        <h2 className="text-base font-bold text-ink">Dettagli piano</h2>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label htmlFor="plan-new-planDate" className="block text-sm font-medium text-ink mb-1.5">
              Data produzione <span className="text-danger">*</span>
            </label>
            <input
              id="plan-new-planDate"
              name="planDate"
              type="date"
              required
              value={planDate}
              onChange={(e) => onDateChange(e.target.value)}
              className="min-h-[44px] w-full rounded-lg border border-border px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-focus-ring focus:border-focus"
            />
          </div>
        </div>

        <div>
          <label htmlFor="plan-new-notes" className="block text-sm font-medium text-ink mb-1.5">
            Note <span className="text-ink-muted font-normal">(opz.)</span>
          </label>
          <textarea
            id="plan-new-notes"
            name="notes"
            rows={2}
            maxLength={2000}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            className="w-full rounded-xl border border-border px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-focus-ring focus:border-focus resize-none"
          />
        </div>
      </div>

      {/* Ordini clienti per la data scelta */}
      {ordersError ? (
        <div role="alert" className="rounded-xl border border-warning-soft bg-warning-light/50 p-4 text-sm text-warning-strong">
          Non riesco a leggere gli ordini clienti per questa data ({ordersError}).{' '}
          <button type="button" onClick={() => loadOrdersFor(planDate)} className="font-semibold underline">
            Riprova
          </button>
        </div>
      ) : ordersPending ? (
        <p className="text-xs text-ink-muted px-1">Controllo gli ordini clienti per questa data…</p>
      ) : customerOrders.length > 0 ? (
        <div className="rounded-xl border border-primary-soft bg-primary-light p-5">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="inline-flex items-center gap-1.5 text-sm font-semibold text-primary-hover">
                <Cake size={15} aria-hidden="true" className="shrink-0" />
                {customerOrders.length} {customerOrders.length === 1 ? 'ordine cliente' : 'ordini clienti'} con ritiro in questa data
              </p>
              <ul className="mt-2 space-y-1 text-xs text-ink-muted">
                {customerOrders.map((o) => (
                  <li key={o.id}>
                    <span className="font-medium text-ink">{o.customerName}</span>
                    {o.pickupTime && ` (${o.pickupTime.slice(0, 5)})`}
                    {' — '}
                    {o.items.map((i) => `${i.quantity}× ${i.recipeName ?? i.description}`).join(', ')}
                  </li>
                ))}
              </ul>
            </div>
            {reservations && customerOrders.some((o) => o.items.some((i) => i.recipeId)) && (
              <button
                type="button"
                onClick={addFromCustomerOrders}
                className="min-h-11 shrink-0 px-3 py-2 bg-primary text-primary-fg rounded-lg text-xs font-semibold hover:bg-primary-hover"
              >
                + Aggiungi al piano
              </button>
            )}
          </div>
          {reservations === null && (
            <p role="alert" className="mt-2 text-sm text-warning-strong">
              Banco non disponibile. Per calcolare i pezzi da produrre servono le quantità riservate.{' '}
              <button type="button" className="min-h-11 font-semibold underline" onClick={() => loadOrdersFor(planDate)}>Riprova</button>
            </p>
          )}
          {reservations && reservations.length > 0 && (
            <div className="mt-3 border-t border-divider pt-2">
              <p className="text-sm">Il piano aggiunge solo le dosi che mancano per i ritiri di oggi.</p>
              <ul className="divide-y divide-divider">{reservations.map(r => <li key={r.recipeId} className="break-words py-2">
                <strong className="text-sm">{r.name}</strong>
                <ReservationFacts balance={r} />
              </li>)}</ul>
              <button type="button" className="min-h-11 text-sm font-semibold underline" onClick={() => loadOrdersFor(planDate)}>
                Aggiorna ritiri e banco
              </button>
            </div>
          )}
          {customerOrders.some((o) => o.items.some((i) => !i.recipeId)) && (
            <p className="mt-2 text-xs text-primary-hover">
              Gli articoli fuori ricettario non hanno distinta base: vanno pianificati a mano.
            </p>
          )}
          {pickups && <SourceStamp className="mt-2" section="ritiri-nuovo-piano" source={reservations === null
            ? { state: 'partial', at: pickups.readAt, missing: ['registro del banco'] }
            : { state: 'ok', at: pickups.readAt }} />}
        </div>
      ) : null}

      {bookingPassage && <PassageReceipt model={bookingPassage} />}

      {/* Template ricorrenti: riparti da un piano sensato, non da zero */}
      {suggestions.length > 0 && (
        <div className="rounded-xl border border-border bg-surface-2 p-4">
          <p className="text-xs font-semibold text-ink-muted mb-2">Riparti da un piano</p>
          <div className="flex flex-wrap gap-2">
            {suggestions.map((s) => (
              <button
                key={s.kind}
                type="button"
                onClick={() => askReplace(s)}
                className="px-3 py-1.5 rounded-full border border-border bg-bg text-xs font-semibold text-ink hover:bg-surface-offset transition-colors"
              >
                {s.kind === 'last' ? '↺ ' : '📅 '}
                {s.label} · {s.items.length} ricett{s.items.length === 1 ? 'a' : 'e'}
              </button>
            ))}
            <button
              type="button"
              onClick={() => askReplace('blank')}
              className="px-3 py-1.5 rounded-full border border-dashed border-border text-xs font-semibold text-ink-muted hover:text-ink transition-colors"
            >
              Da capo
            </button>
          </div>
          {confirmReplace && (
            <div role="alert" className="mt-3 flex flex-wrap items-center gap-2 rounded-lg bg-warning-light px-3 py-2 text-xs text-warning-strong">
              <span className="flex-1 min-w-[12rem]">
                {confirmReplace === 'blank'
                  ? 'Ripartire da capo toglie le ricette che hai inserito.'
                  : `Sostituire le ${rows.filter((r) => r.recipeId).length} ricette attuali con «${confirmReplace.label}»?`}
              </span>
              <button
                type="button"
                onClick={() => (confirmReplace === 'blank' ? startBlank() : applySuggestion(confirmReplace))}
                className="min-h-[44px] rounded-lg bg-warning px-3 font-semibold text-ink"
              >
                Sì, sostituisci
              </button>
              <button type="button" onClick={() => setConfirmReplace(null)} className="min-h-[44px] px-2 font-semibold text-ink">
                No, tieni le mie
              </button>
            </div>
          )}
        </div>
      )}

      {/* Ricette nel piano */}
      <div id="piano-ricette" className="bg-surface-2 rounded-xl border border-border p-6 scroll-mt-24">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-base font-bold text-ink">
            Ricette <span className="text-danger">*</span>
            {(() => {
              const n = rows.filter((r) => r.recipeId && (Number(r.batchCount) || 0) > 0).length;
              return n > 0 ? (
                <span className="ml-2 text-xs font-semibold text-primary align-middle">
                  {n} selezionat{n === 1 ? 'a' : 'e'}
                </span>
              ) : null;
            })()}
          </h2>
          <button
            type="button"
            onClick={addRow}
            className="min-h-[44px] px-2 text-xs font-semibold text-primary link"
          >
            + Aggiungi ricetta
          </button>
        </div>

        <div className="space-y-3">
          {rows.map((row, idx) => {
            const recipe = recipes.find((r) => r.id === row.recipeId);
            const selected = row.recipeId !== '' && (Number(row.batchCount) || 0) > 0;
            // Ciò che esce dalle dosi, con pezzi e porzioni distinti («3 crostate (24 porzioni)»): mai porzioni come pezzi.
            const output = recipe && (Number(row.batchCount) || 0) > 0
              ? outputText({ recipeName: recipe.name, batches: Number(row.batchCount) || 0, piecesPerBatch: recipe.piecesPerBatch ?? null, portionsPerBatch: recipe.basePortions })
              : null;
            return (
              <div
                key={row.key}
                onFocus={() => setOpenKey(row.key)}
                className={`rounded-xl border p-3 sm:p-2 flex flex-wrap gap-2 items-center transition-colors ${
                  selected ? 'border-primary-soft bg-primary-light/30' : 'border-border'
                }`}
              >
                <span className="text-xs text-ink-muted w-5 text-center font-mono">{idx + 1}</span>

                <select
                  id={`plan-row-${row.key}`}
                  aria-label={`Ricetta riga ${idx + 1}`}
                  value={row.recipeId}
                  onChange={(e) => updateRow(row.key, 'recipeId', e.target.value)}
                  className="min-h-[44px] min-w-full sm:min-w-0 sm:flex-1 rounded-lg border border-border px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-focus-ring bg-surface-2"
                >
                  <option value="">Seleziona ricetta…</option>
                  {recipes.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.emoji ?? '📖'} {r.name}
                    </option>
                  ))}
                </select>

                <QuantityStepper
                  value={row.batchCount}
                  onChange={(v) => updateRow(row.key, 'batchCount', v)}
                  min={0.5} fractional
                  label={recipe ? `dosi di ${recipe.name}` : 'dosi'}
                />
                <span className="text-xs text-ink-muted min-w-[64px]" data-testid={`plan-row-output-${idx}`}>
                  {!recipe ? '' : !output ? 'dosi' : recipe.piecesPerBatch ? `dosi → ${output}` : `dosi (${output})`}
                </span>

                {rows.length > 1 && (
                  <button
                    type="button"
                    onClick={() => removeRow(row.key)}
                    aria-label={`Rimuovi riga ${idx + 1}`}
                    className="ml-auto flex items-center justify-center w-11 h-11 rounded-md text-ink-muted hover:text-danger hover:bg-danger-light transition-colors text-lg leading-none"
                  >
                    ×
                  </button>
                )}
              </div>
            );
          })}
        </div>

        {recipes.length === 0 && (
          <p className="mt-3 text-xs text-primary-hover bg-primary-light rounded-xl p-3">
            Nessuna ricetta disponibile.{' '}
            <Link href="/recipes/new" className="underline">Crea una ricetta</Link>{' '}
            prima di pianificare.
          </p>
        )}
      </div>

      {/* Fabbisogno LIVE — si aggiorna da solo; se il calcolo fallisce, LO DICE. */}
      {reqError && (
        <div role="alert" className="rounded-xl border border-warning-soft bg-warning-light/50 p-4 text-sm text-warning-strong">
          Fabbisogno non disponibile ({reqError}). Riprova
          modificando una quantità.
        </div>
      )}
      {(requirements.length > 0 || reqLoading) && (
        <div id="fabbisogno" className="bg-surface-2 rounded-xl border border-border p-6 scroll-mt-24">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-base font-bold text-ink">Fabbisogno ingredienti</h2>
            <span className="text-xs text-ink-muted">{reqLoading ? 'Aggiorno…' : 'Aggiornato'}</span>
          </div>
          {/* Row-stack (come il dettaglio piano): nome + stato su una riga,
              i numeri e la CTA su una seconda riga → il nome ingrediente non
              viene MAI sacrificato dalla truncation su schermo stretto. */}
          <div className="space-y-2">
            {requirements.map((req) => {
              const cfg =
                req.status === 'danger' || req.status === 'unit_incompatible'
                  ? { dot: 'bg-danger', txt: 'text-danger' }
                  : req.status === 'warn'
                    ? { dot: 'bg-warning', txt: 'text-warning-strong' }
                    : { dot: 'bg-success', txt: 'text-success-strong' };
              return (
                <div key={req.ingredientProductId} className="border-b border-divider pb-2 last:border-0 last:pb-0">
                  <div className="flex items-center gap-2">
                    <span className={`w-2 h-2 rounded-full shrink-0 ${cfg.dot}`} />
                    <span className="flex-1 min-w-0 text-sm font-medium text-ink [overflow-wrap:anywhere]">{req.ingredientName}</span>
                    {req.status === 'unit_incompatible' ? (
                      <span className="shrink-0 inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-danger-light text-danger">
                        unità da correggere
                      </span>
                    ) : req.shortage > 0 ? (
                      <span className={`shrink-0 inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-danger-light ${cfg.txt}`}>
                        manca {formatQuantityFull(req.shortage)} {UNIT_LABELS[req.unit]}
                      </span>
                    ) : (
                      <span className="shrink-0 inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-semibold bg-success-light text-success-strong">
                        OK
                      </span>
                    )}
                  </div>
                  {req.excluded.length > 0 && (
                    <p className="mt-1 pl-4 text-xs text-danger" data-testid="requirement-unit-exception">
                      {req.excluded.map((x) => `${formatQuantityFull(x.quantity)} ${x.recipeUnit} in «${recipeName(x.recipeId) || 'ricetta'}»`).join(', ')}: unità non
                      convertibile in {req.unit}, <strong>esclusa dal calcolo</strong> e non verrà scaricata alla conferma.{' '}
                      <Link href={`/recipes/${req.excluded[0].recipeId}/edit`} className="font-semibold underline">
                        Correggi ricetta →
                      </Link>
                    </p>
                  )}
                  <div className="mt-1 flex items-center justify-between gap-3 pl-4">
                    {/* Numeri per intero (fino a 7 decimali): 0,4 g su una scorta in kg sono «0,0004 kg», mai «0». */}
                    <span className="text-xs font-mono text-ink-muted">
                      serve {formatQuantityFull(req.totalRequired)} {UNIT_LABELS[req.unit]} · disponibili {formatQuantityFull(req.currentStock)} {UNIT_LABELS[req.unit]}
                    </span>
                    {req.shortage > 0 && (
                      <Link
                        // La pagina ordini accetta il millesimo: per eccesso, così una mancanza di 0,0004 kg non diventa un ordine da 0.
                        href={`/orders/new?ingredient=${req.ingredientProductId}&qty=${orderQuantityFor(req.shortage)}`}
                        className={`shrink-0 text-xs font-semibold ${cfg.txt} hover:underline whitespace-nowrap`}
                      >
                        Ordina →
                      </Link>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
          {requirements.some((r) => r.shortage > 0) && (
            <p className="mt-3 text-xs text-ink-muted">
              Gli ingredienti in rosso/giallo non bastano per questo piano: ordina prima di produrre. Aprendo «Ordina →» la
              bozza del piano resta su questo dispositivo e la ritrovi qui.
            </p>
          )}
        </div>
      )}

      <DraftSavedNote savedAt={draft.savedAt} available={draft.available} where="server" error={draft.error} saving={draft.saving} />

      {/* CTA primaria SEMPRE visibile su mobile (niente scroll fino in fondo). */}
      <StickyActionBar>
        {(() => {
          const shortageCount = requirements.filter((r) => r.shortage > 0).length;
          return shortageCount > 0 ? (
            <p className="mb-1.5 text-xs font-medium text-warning-strong">
              Mancano {shortageCount} ingredient{shortageCount === 1 ? 'e' : 'i'} per questo piano —{' '}
              <a href="#fabbisogno" className="underline">vedi e ordina</a>. Puoi comunque salvare.
            </p>
          ) : null;
        })()}
        <div className="flex gap-3">
          <Link
            href="/production"
            className="inline-flex items-center justify-center gap-2 min-h-[44px] flex-1 py-3 text-center rounded-lg border border-border text-sm font-semibold text-ink bg-surface-2 hover:bg-surface-offset"
          >
            Annulla
          </Link>
          <SubmitButton
            pendingLabel="Creazione…"
            className="inline-flex items-center justify-center gap-2 min-h-[44px] flex-1 py-3 bg-primary text-primary-fg rounded-lg text-sm font-semibold hover:bg-primary-hover transition-colors"
          >
            Crea piano
          </SubmitButton>
        </div>
      </StickyActionBar>
      </fieldset>
    </form>
  );
}
