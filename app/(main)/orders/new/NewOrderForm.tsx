'use client';

// =============================================================================
// app/(main)/orders/new/NewOrderForm.tsx
// Form creazione ordine (Client Component). I dati (fornitori, ingredienti,
// eventuale prefill da shortage piano) arrivano dal Server Component padre:
// nessun fetch client, nessun dato statico.
// =============================================================================

import { businessToday } from '@/lib/business-calendar';
import { useEffect, useMemo, useState, useActionState } from 'react';
import Link from 'next/link';
import { ClipboardList, AlertTriangle, Link2, ArrowRight } from 'lucide-react';
import { IDLE_STATE } from '@/lib/utils';
import { createOrderAction } from '@/modules/ordering/actions';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { SupplierChannelBadge } from '@/components/suppliers/SupplierChannelBadge';
import { CHANNEL_COPY, type SupplierChannel } from '@/lib/supplier-channel';

export interface SupplierOption   {
  id: string;
  name: string;
  email?: string | null;
  channel: SupplierChannel;
  /** connectionId marketplace quando channel === 'bakeryos'. */
  connectionId?: string | null;
}
export interface IngredientOption { id: string; name: string; unit: string; unitPrice: number | null }
export interface PrefillRow {
  ingredientProductId: string;
  quantity: string;
  unitSnapshot: string;
  unitPriceSnapshot: string;
}

interface LineRow extends PrefillRow { key: number }

let keyCounter = 0;

function today() {
  return businessToday();
}

const EMPTY_ROW = (): LineRow => ({
  key: ++keyCounter, ingredientProductId: '', quantity: '', unitSnapshot: 'g', unitPriceSnapshot: '',
});

export function NewOrderForm({
  suppliers,
  ingredients,
  initialReview = false,
  initialSupplierId,
  initialRows,
  prefillNote,
}: {
  suppliers: SupplierOption[];
  ingredients: IngredientOption[];
  initialReview?: boolean;
  initialSupplierId?: string;
  initialRows?: PrefillRow[];
  prefillNote?: string;
}) {
  const [rows, setRows] = useState<LineRow[]>(
    initialRows && initialRows.length > 0
      ? initialRows.map((r) => ({ ...r, key: ++keyCounter }))
      : [EMPTY_ROW()],
  );
  const [supplierId, setSupplierId] = useState(initialSupplierId ?? '');

  const [state, formAction] = useActionState(createOrderAction, IDLE_STATE);
  // Caso standard (Task 2): solo i campi indispensabili. Data/consegna/note e
  // unità/prezzo per riga (auto-compilati dall'ingrediente) stanno dietro "dettagli".
  const [showDetails, setShowDetails] = useState(false);

  // Flusso onesto (Task 2): comporre → RIVEDERE → creare bozza. Nessun invio
  // cieco: il primo pulsante porta alla preview, non alla creazione.
  const [reviewing, setReviewing] = useState(initialReview);
  const [localError, setLocalError] = useState<string | null>(null);

  // Se il server torna un errore (validazione lato service), esci dalla review
  // così l'utente rivede il form con il messaggio in cima.
  useEffect(() => {
    if (state.status === 'error') setReviewing(false);
  }, [state]);

  const ingName = useMemo(() => {
    const m = new Map(ingredients.map((i) => [i.id, i.name]));
    return (id: string) => m.get(id) ?? '—';
  }, [ingredients]);

  // Righe valide = ingrediente scelto E quantità > 0. Solo queste finiranno in bozza.
  const validRows = useMemo(
    () => rows.filter((r) => r.ingredientProductId && (parseFloat(r.quantity) || 0) > 0),
    [rows],
  );
  // Righe compilate a metà (ingrediente senza qtà, o qtà senza ingrediente): da segnalare.
  const partialRows = useMemo(
    () =>
      rows.filter((r) => {
        const hasIng = !!r.ingredientProductId;
        const hasQty = (parseFloat(r.quantity) || 0) > 0;
        return hasIng !== hasQty; // esattamente uno dei due
      }),
    [rows],
  );
  const missingPriceCount = useMemo(
    () => validRows.filter((r) => !((parseFloat(r.unitPriceSnapshot) || 0) > 0)).length,
    [validRows],
  );
  const chosenSupplier = suppliers.find((s) => s.id === supplierId);
  // Fornitore collegato a BakeryOS → l'ordine è INTERNO condiviso (marketplace),
  // non un PO email/manuale: instradiamo al composer del catalogo del fornitore.
  const connectedSupplier =
    chosenSupplier && chosenSupplier.channel === 'bakeryos' && chosenSupplier.connectionId
      ? chosenSupplier
      : null;

  function goToReview() {
    setLocalError(null);
    if (!supplierId) {
      setLocalError('Scegli un fornitore prima di continuare.');
      return;
    }
    if (validRows.length === 0) {
      setLocalError('Aggiungi almeno una riga con ingrediente e quantità.');
      return;
    }
    setReviewing(true);
  }

  function addRow() {
    setRows((p) => [...p, EMPTY_ROW()]);
  }

  function removeRow(key: number) {
    setRows((p) => p.filter((r) => r.key !== key));
  }

  function updateRow(key: number, field: keyof PrefillRow, value: string) {
    setRows((p) => p.map((r) => {
      if (r.key !== key) return r;
      const updated = { ...r, [field]: value };
      // Precompila unità e prezzo dall'ingrediente selezionato
      if (field === 'ingredientProductId') {
        const ing = ingredients.find((i) => i.id === value);
        if (ing) {
          updated.unitSnapshot = ing.unit;
          updated.unitPriceSnapshot = ing.unitPrice !== null ? String(ing.unitPrice) : '';
        }
      }
      return updated;
    }));
  }

  function handleSubmit(formData: FormData) {
    // Invia SOLO le righe valide (ingrediente + quantità): coerente con la
    // preview, che promette l'esclusione delle righe incomplete, ed evita il
    // rifiuto server per quantità 0 / ingrediente mancante.
    const lineItems = validRows.map((r) => ({
      ingredientProductId: r.ingredientProductId,
      quantity:            r.quantity,
      unitSnapshot:        r.unitSnapshot,
      unitPriceSnapshot:   r.unitPriceSnapshot || '',
    }));
    formData.set('lineItems', JSON.stringify(lineItems));
    formAction(formData);
  }

  const lineTotal = rows.reduce((sum, r) => {
    const q = parseFloat(r.quantity) || 0;
    const p = parseFloat(r.unitPriceSnapshot) || 0;
    return q && p ? sum + q * p : sum;
  }, 0);

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-2xl mx-auto">
      <div className="mb-6">
        <Link href="/orders" className="text-sm text-ink-muted hover:text-ink transition-colors">
          ← Ordini
        </Link>
        <h1 className="text-2xl sm:text-3xl font-bold text-ink mt-3">Nuovo ordine d'acquisto</h1>
      </div>

      {prefillNote && (
        <div className="mb-6 rounded-xl bg-primary-light border border-primary-soft p-4">
          <p className="inline-flex items-center gap-1.5 text-sm font-semibold text-primary-hover">
            <ClipboardList size={15} aria-hidden="true" className="shrink-0" /> {initialReview ? 'Ripeti ultimo ordine' : 'Bozza generata dal fabbisogno'}
          </p>
          <p className="text-xs text-ink-muted mt-1">{prefillNote}</p>
        </div>
      )}

      <form action={handleSubmit} className="space-y-6">
        {(state.status === 'error' || localError) && (
          <div className="rounded-xl bg-danger-light border border-danger-soft p-3 text-sm text-danger">
            {state.status === 'error' ? state.error : localError}
          </div>
        )}

        {/* --- FASE COMPOSIZIONE: nascosta (non smontata) durante la review, così
            i campi restano nel DOM e vengono inviati col submit finale. --- */}
        <div className={reviewing ? 'hidden' : 'space-y-6'}>
        {/* Testata ordine */}
        <div className="bg-surface-2 rounded-xl border border-border p-6 space-y-5">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold text-ink">Dettagli ordine</h2>
            <button
              type="button"
              onClick={() => setShowDetails((v) => !v)}
              className="inline-flex min-h-[44px] items-center text-sm font-semibold text-primary link"
            >
              {showDetails ? 'Nascondi dettagli' : 'Mostra dettagli'}
            </button>
          </div>

          <div>
            <label htmlFor="order-new-supplierId" className="block text-sm font-medium text-ink mb-1.5">
              Fornitore <span className="text-danger">*</span>
            </label>
            <select
              id="order-new-supplierId"
              name="supplierId"
              required
              value={supplierId}
              onChange={(e) => setSupplierId(e.target.value)}
              className="min-h-[44px] w-full rounded-lg border border-border px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-focus-ring bg-surface-2"
            >
              <option value="">Seleziona fornitore…</option>
              {suppliers.map((s) => (
                <option key={s.id} value={s.id}>{s.email ? `${s.name} — ${s.email}` : s.name}</option>
              ))}
            </select>
            {suppliers.length === 0 && (
              <p className="text-xs text-danger mt-1.5">
                Nessun fornitore in anagrafica.{' '}
                <Link href="/suppliers/new" className="underline">Creane uno</Link> prima di ordinare.
              </p>
            )}

            {/* Canale visibile SUBITO alla selezione, prima di comporre l'ordine.
                Solo-email: riga sobria. Collegato: banner (il flusso cambia). */}
            {chosenSupplier && chosenSupplier.channel === 'email' && (
              <p className="mt-2 flex items-center gap-2 text-xs text-ink-muted">
                <SupplierChannelBadge channel="email" />
                {CHANNEL_COPY.email.sub}
              </p>
            )}
            {connectedSupplier && (
              <div className="mt-2 flex items-start gap-2.5 rounded-xl border border-primary-soft bg-primary-light px-3.5 py-3">
                <Link2 size={16} aria-hidden="true" className="mt-0.5 shrink-0 text-primary" />
                <p className="text-sm text-ink">
                  <strong className="font-semibold">{connectedSupplier.name}</strong> è collegato a BakeryOS:
                  l&apos;ordine sarà <strong>condiviso internamente</strong> e comparirà subito nella sua coda,
                  non inviato via email.
                </p>
              </div>
            )}
          </div>

          {/* Avanzati: restano nel DOM (la data di default si invia comunque) ma
              visibili solo su "Mostra dettagli". Caso standard = data oggi + niente note. */}
          <div className={showDetails ? 'space-y-5' : 'hidden'}>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label htmlFor="order-new-orderDate" className="block text-sm font-medium text-ink mb-1.5">
                  Data ordine <span className="text-danger">*</span>
                </label>
                <input
                  id="order-new-orderDate"
                  name="orderDate"
                  type="date"
                  required
                  defaultValue={today()}
                  className="min-h-[44px] w-full rounded-lg border border-border px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-focus-ring focus:border-focus"
                />
              </div>
              <div>
                <label htmlFor="order-new-expectedDate" className="block text-sm font-medium text-ink mb-1.5">
                  Consegna prevista <span className="text-ink-muted font-normal">(opz.)</span>
                </label>
                <input
                  id="order-new-expectedDate"
                  name="expectedDate"
                  type="date"
                  className="min-h-[44px] w-full rounded-lg border border-border px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-focus-ring focus:border-focus"
                />
              </div>
            </div>

            <div>
              <label htmlFor="order-new-notes" className="block text-sm font-medium text-ink mb-1.5">
                Note <span className="text-ink-muted font-normal">(opz.)</span>
              </label>
              <textarea
                id="order-new-notes"
                name="notes"
                rows={2}
                maxLength={2000}
                defaultValue={prefillNote && !initialReview ? `Riordino da fabbisogno piano produzione.` : undefined}
                className="w-full rounded-xl border border-border px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-focus-ring focus:border-focus resize-none"
              />
            </div>
          </div>
        </div>

        {/* Righe ordine — solo per fornitori NON collegati (ordine standard con
            ingredienti locali). Per i collegati si compone dal catalogo (sotto). */}
        {!connectedSupplier && (
        <div className="bg-surface-2 rounded-xl border border-border p-6">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-base font-bold text-ink">
              Prodotti <span className="text-danger">*</span>
            </h2>
            <button
              type="button"
              onClick={addRow}
              className="inline-flex min-h-[44px] items-center text-sm font-semibold text-primary link"
            >
              + Aggiungi riga
            </button>
          </div>

          <div className="space-y-3">
            {rows.map((row, idx) => (
              <div key={row.key} className="grid grid-cols-12 gap-2 items-center">
                <span className="col-span-1 text-xs text-ink-muted text-center font-mono">{idx + 1}</span>

                {/* Ingrediente (essenziale; più largo quando i dettagli sono nascosti) */}
                <select
                  aria-label={`Ingrediente riga ${idx + 1}`}
                  value={row.ingredientProductId}
                  onChange={(e) => updateRow(row.key, 'ingredientProductId', e.target.value)}
                  className={`${showDetails ? 'col-span-5' : 'col-span-7'} min-h-[44px] rounded-lg border border-border px-2 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-focus-ring bg-surface-2`}
                >
                  <option value="">Ingrediente…</option>
                  {ingredients.map((i) => (
                    <option key={i.id} value={i.id}>{i.name}</option>
                  ))}
                </select>

                {/* Quantità (essenziale) */}
                <input
                  type="number"
                  step="0.001"
                  min="0"
                  placeholder="Qtà"
                  aria-label={`Quantità riga ${idx + 1}`}
                  value={row.quantity}
                  onChange={(e) => updateRow(row.key, 'quantity', e.target.value)}
                  className={`${showDetails ? 'col-span-2' : 'col-span-3'} min-h-[44px] rounded-lg border border-border px-2 py-2 text-sm text-center font-mono focus:outline-none focus:ring-2 focus:ring-focus-ring`}
                />

                {/* Unità + Prezzo: auto-compilati dall'ingrediente, visibili solo nei dettagli */}
                {showDetails && (
                  <>
                    <select
                      value={row.unitSnapshot}
                      onChange={(e) => updateRow(row.key, 'unitSnapshot', e.target.value)}
                      className="min-h-[44px] col-span-2 rounded-lg border border-border px-2 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-focus-ring bg-surface-2"
                    >
                      {['g','kg','ml','l','pz','bustina','foglio'].map((u) => (
                        <option key={u} value={u}>{u}</option>
                      ))}
                    </select>
                    <input
                      type="number"
                      step="0.0001"
                      min="0"
                      placeholder="€/u"
                      value={row.unitPriceSnapshot}
                      onChange={(e) => updateRow(row.key, 'unitPriceSnapshot', e.target.value)}
                      className="min-h-[44px] col-span-1 rounded-lg border border-border px-2 py-2 text-sm text-center font-mono focus:outline-none focus:ring-2 focus:ring-focus-ring"
                    />
                  </>
                )}

                {/* Rimuovi */}
                {rows.length > 1 && (
                  <button
                    type="button"
                    onClick={() => removeRow(row.key)}
                    className="col-span-1 text-ink-muted hover:text-danger transition-colors text-lg leading-none text-center"
                  >
                    ×
                  </button>
                )}
              </div>
            ))}
          </div>

          {/* Totale stimato */}
          {lineTotal > 0 && (
            <div className="mt-4 pt-4 border-t border-divider flex justify-end">
              <span className="text-sm text-ink-muted">Totale stimato:&nbsp;</span>
              <span className="text-sm font-mono font-semibold text-ink">
                {new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR' }).format(lineTotal)}
              </span>
            </div>
          )}
        </div>
        )}

        {/* Fornitore collegato: l'ordine interno si compone dal CATALOGO pubblicato
            dal fornitore, non dagli ingredienti locali. CTA che porta al composer
            marketplace (già preselezionato sulla connessione). */}
        {connectedSupplier && (
          <div className="rounded-xl border border-primary-soft bg-primary-light/60 p-6">
            <p className="text-sm text-ink">
              Ordine interno condiviso con <strong>{connectedSupplier.name}</strong>: componi le righe
              scegliendo dal suo catalogo. Il fornitore lo vedrà subito nella sua coda ordini.
            </p>
            <Link
              href={`/marketplace/orders/new?connection=${connectedSupplier.connectionId}`}
              className="min-h-[44px] mt-4 inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-primary px-4 py-3 text-sm font-semibold text-primary-fg hover:bg-primary-hover transition-colors sm:w-auto"
            >
              Crea ordine condiviso <ArrowRight size={16} aria-hidden="true" />
            </Link>
          </div>
        )}
        </div>
        {/* --- fine FASE COMPOSIZIONE --- */}

        {/* --- FASE REVIEW: riepilogo prima della scrittura. Nessuna bozza è
            ancora stata salvata. --- */}
        {reviewing && (
          <div className="bg-surface-2 rounded-xl border border-border p-6 space-y-4">
            <div>
              <h2 className="text-base font-bold text-ink">Rivedi prima di creare la bozza</h2>
              <p className="text-xs text-ink-muted mt-1">
                Niente è ancora stato salvato. Controlla e poi crea la bozza — l&apos;invio al
                fornitore avverrà dopo, dal dettaglio ordine.
              </p>
            </div>

            <dl className="text-sm">
              <div className="flex justify-between py-1.5 border-b border-divider">
                <dt className="text-ink-muted">Fornitore</dt>
                <dd className="font-semibold text-ink">{chosenSupplier?.name ?? '—'}</dd>
              </div>
            </dl>

            <ul className="divide-y divide-divider rounded-xl border border-border">
              {validRows.map((r) => {
                const q = parseFloat(r.quantity) || 0;
                const p = parseFloat(r.unitPriceSnapshot) || 0;
                return (
                  <li key={r.key} className="flex items-center justify-between gap-3 px-3 py-2.5 text-sm">
                    <span className="font-medium text-ink">{ingName(r.ingredientProductId)}</span>
                    <span className="font-mono text-ink-muted whitespace-nowrap">
                      {q} {r.unitSnapshot}
                      {p > 0 && (
                        <span className="text-ink-muted"> · {new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR' }).format(q * p)}</span>
                      )}
                    </span>
                  </li>
                );
              })}
            </ul>

            {/* Avvisi onesti su cosa NON entrerà o è incompleto */}
            {(partialRows.length > 0 || missingPriceCount > 0) && (
              <div className="rounded-xl bg-warning-light border border-warning-soft p-3 text-xs text-warning-strong space-y-1">
                {partialRows.length > 0 && (
                  <p className="flex items-start gap-1.5">
                    <AlertTriangle size={13} aria-hidden="true" className="shrink-0 mt-0.5" />
                    {partialRows.length} rig{partialRows.length === 1 ? 'a' : 'he'} incomplet{partialRows.length === 1 ? 'a' : 'e'} (senza ingrediente o quantità): {partialRows.length === 1 ? 'sarà esclusa' : 'saranno escluse'}.
                  </p>
                )}
                {missingPriceCount > 0 && (
                  <p className="flex items-start gap-1.5">
                    <AlertTriangle size={13} aria-hidden="true" className="shrink-0 mt-0.5" />
                    {missingPriceCount} rig{missingPriceCount === 1 ? 'a' : 'he'} senza prezzo: la bozza si crea comunque, il totale sarà parziale.
                  </p>
                )}
              </div>
            )}

            {lineTotal > 0 && (
              <div className="flex justify-end text-sm">
                <span className="text-ink-muted">Totale stimato:&nbsp;</span>
                <span className="font-mono font-semibold text-ink">
                  {new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR' }).format(lineTotal)}
                </span>
              </div>
            )}
          </div>
        )}

        {/* Azioni standard (solo fornitore NON collegato): in composizione → "Rivedi";
            in review → "Torna a modificare" + "Crea bozza". Per il collegato l'azione
            è la CTA "Crea ordine condiviso" sopra. */}
        {!connectedSupplier && (reviewing ? (
          <div className="flex gap-3">
            <button
              type="button"
              onClick={() => setReviewing(false)}
              className="inline-flex items-center justify-center gap-2 min-h-[44px] flex-1 py-3 text-center rounded-lg border border-border text-sm font-semibold text-ink hover:bg-surface-offset"
            >
              ← Torna a modificare
            </button>
            <SubmitButton
              pendingLabel="Creazione…"
              className="inline-flex items-center justify-center gap-2 min-h-[44px] flex-1 py-3 bg-primary text-primary-fg rounded-lg text-sm font-semibold hover:bg-primary-hover transition-colors"
            >
              Crea bozza
            </SubmitButton>
          </div>
        ) : (
          <div className="flex gap-3">
            <Link
              href="/orders"
              className="inline-flex items-center justify-center gap-2 min-h-[44px] flex-1 py-3 text-center rounded-lg border border-border text-sm font-semibold text-ink hover:bg-surface-offset"
            >
              Annulla
            </Link>
            <button
              type="button"
              onClick={goToReview}
              className="inline-flex items-center justify-center gap-2 min-h-[44px] flex-1 py-3 bg-primary text-primary-fg rounded-lg text-sm font-semibold hover:bg-primary-hover transition-colors"
            >
              Rivedi ordine
            </button>
          </div>
        ))}
      </form>
    </div>
  );
}
