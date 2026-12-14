'use client';

// =============================================================================
// app/(main)/sales/new/RecordSaleForm.tsx
// Form vendita manuale a righe dinamiche. Le righe vengono serializzate in JSON
// nel campo nascosto `lines`; il service risolve le ricette e scala i prodotti finiti (050).
// Selezionare una ricetta per riga è facoltativo: senza, il prodotto viene
// risolto per nome/mapping e — se non collegato — la vendita resta registrata
// ma non dedotta (la si collega poi da /sales).
// V5: bozza su QUESTO dispositivo con punto di ripresa (riga aperta) e retry
// con lo STESSO ID scontrino (ingest_sale è idempotente su org+sorgente+id:
// nessun doppio scarico). All'esito apre la ricevuta di passaggio della vendita.
// =============================================================================

import { saleAmount } from '@/modules/sales/amounts';
import { useEffect, useRef, useState, useActionState } from 'react';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { formatCurrency, IDLE_STATE } from '@/lib/utils';
import { recordSaleAction, type RecordSaleState } from '@/modules/sales/actions';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { StickyActionBar } from '@/components/ui/StickyActionBar';
import { PassageReceipt } from '@/components/shared/PassageReceipt';
import { DraftResumeBanner, DraftSavedNote } from '@/components/shared/DraftResume';
import { useDeviceDraft } from '@/components/shared/useDeviceDraft';
import { draftStorageKey, legacyDraftStorageKey, isMeaningfulSale, isSaleDraft, type SaleDraftData } from '@/lib/device-draft';
import type { PassageReceiptModel } from '@/lib/passage-receipt';

interface LineRow {
  key: number;
  externalProductRef: string;
  recipeId: string;
  quantity: string;
  unitPrice: string;
}

/** Riga di prefill (P0-C: vendita proposta dal ritiro di un ordine cliente). */
export interface InitialSaleLine {
  externalProductRef: string;
  recipeId: string;
  quantity: string;
  unitPrice: string;
}

let keyCounter = 0;
const newLine = (): LineRow => ({
  key: ++keyCounter, externalProductRef: '', recipeId: '', quantity: '1', unitPrice: '',
});

const labelClass = 'block text-sm font-medium text-ink mb-1.5';
const fieldClass =
  'min-h-[44px] w-full rounded-lg border border-border px-3 py-2.5 text-sm bg-surface-2 focus:outline-none focus:ring-2 focus:ring-focus-ring focus:border-focus';

// Default leggibile per l'ID scontrino (l'idempotenza è su org+source+id).
const defaultSaleId = () => {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `SC-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
};

export function RecordSaleForm({
  orgId,
  userId,
  recipes,
  initialLines,
  contextBanner,
  originPassage,
  draftScope,
  pickup,
  initialNotes = '',
}: {
  orgId: string;
  /** P3: la bozza del dispositivo è per utente. */
  userId: string;
  recipes: { id: string; name: string }[];
  initialLines?: InitialSaleLine[];
  contextBanner?: string;
  /** V5: ricevuta del passaggio prenotazione → consegna (arrivo da «Consegnato»). */
  originPassage?: PassageReceiptModel | null;
  /** Bozza separata per la vendita di un ritiro (id prenotazione). */
  draftScope?: string;
  pickup?: { saleId: string | null; previousSales: number; orderId: string; paid: number; requestKey: string };
  initialNotes?: string;
}) {
  const router = useRouter();
  const [state, formAction] = useActionState<RecordSaleState, FormData>(recordSaleAction, IDLE_STATE);
  const confirmButton = useRef<HTMLButtonElement>(null);
  const [dismissed, setDismissed] = useState<RecordSaleState | null>(null);
  const warning = state.status === 'confirm' && state !== dismissed ? state : null;
  const [lines, setLines] = useState<LineRow[]>(() =>
    initialLines && initialLines.length > 0
      ? initialLines.map((l) => ({ key: ++keyCounter, ...l }))
      : [newLine()],
  );
  const [externalSaleId, setExternalSaleId] = useState<string>(() => defaultSaleId());
  const [soldAt, setSoldAt] = useState('');
  const [notes, setNotes] = useState(initialNotes);
  const [openKey, setOpenKey] = useState<number | null>(null);

  const draft = useDeviceDraft<SaleDraftData>({
    kind: 'sale',
    storageKey: draftStorageKey('sale', orgId, userId, draftScope),
    legacyStorageKey: legacyDraftStorageKey('sale', orgId, draftScope),
    isData: isSaleDraft,
    isMeaningful: isMeaningfulSale,
  });

  const openIdx = lines.findIndex((l) => l.key === openKey);
  const openLabel = openIdx >= 0 ? `riga ${openIdx + 1}${lines[openIdx].externalProductRef ? ` · ${lines[openIdx].externalProductRef}` : ''}` : null;
  const draftLines = lines.map((l) => ({ externalProductRef: l.externalProductRef, recipeId: l.recipeId, quantity: l.quantity, unitPrice: l.unitPrice }));
  const linesKey = JSON.stringify(draftLines);
  useEffect(() => {
    if (pickup?.saleId) return;
    draft.save({ externalSaleId, soldAt, notes, lines: draftLines }, openLabel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [externalSaleId, soldAt, notes, linesKey, openLabel]);

  // Esito positivo: la bozza è registrata → si cancella e si apre la ricevuta.
  useEffect(() => {
    if (state.status === 'success' && 'saleId' in state) {
      draft.clear();
      router.push(`/sales/${state.saleId}?registrata=1`);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state]);

  function resumeDraft() {
    const d = draft.resume();
    if (!d) return;
    setExternalSaleId(d.data.externalSaleId);
    setSoldAt(d.data.soldAt);
    setNotes(d.data.notes);
    if (pickup) return; // il browser non può sostituire i prezzi e le quantità del ritiro
    const restored = d.data.lines.map((l) => ({ key: ++keyCounter, ...l }));
    setLines(restored.length > 0 ? restored : [newLine()]);
    const m = d.openRow?.match(/^riga (\d+)/);
    if (m) {
      const idx = Number(m[1]) - 1;
      const row = restored[idx];
      if (row) {
        setOpenKey(row.key);
        setTimeout(() => document.getElementById(`sale-line-${row.key}`)?.focus(), 50);
      }
    }
  }

  function update(key: number, field: keyof LineRow, value: string) {
    setLines((prev) =>
      prev.map((l) => {
        if (l.key !== key) return l;
        const next = { ...l, [field]: value };
        // Scegliendo una ricetta, precompila il nome prodotto se vuoto.
        if (field === 'recipeId' && value && !l.externalProductRef) {
          const r = recipes.find((x) => x.id === value);
          if (r) next.externalProductRef = r.name;
        }
        return next;
      }),
    );
  }

  function handleSubmit(formData: FormData) {
    formData.set(
      'lines',
      JSON.stringify(
        lines
          .filter((l) => l.externalProductRef.trim())
          .map((l) => ({
            externalProductRef: l.externalProductRef.trim(),
            productName: l.externalProductRef.trim(),
            recipeId: l.recipeId || undefined,
            quantity: l.quantity,
            unitPrice: l.unitPrice ? l.unitPrice.replace(',', '.') : undefined,
          })),
      ),
    );
    formAction(formData);
  }

  const filled = lines.filter(l => l.externalProductRef.trim());
  const total = saleAmount(filled.map(l => ({
    quantity: Number(l.quantity.replace(',', '.')),
    unitPrice: l.unitPrice.trim() ? Number(l.unitPrice.replace(',', '.')) : null,
  })));

  // L'azione aggiorna anche questa pagina. Mantieni montato il form finché
  // l'effetto di successo ha svuotato la bozza e aperto la ricevuta.
  if (pickup?.saleId) return (
    <div className="mx-auto max-w-2xl p-6 space-y-3">
      <h1 className="text-xl font-bold">Vendita del ritiro già registrata</h1>
      <Link className="link" href={'/sales/' + pickup.saleId}>Apri la vendita</Link>
      <Link className="link block" href={'/customers/' + pickup.orderId}>Controlla i pagamenti</Link>
    </div>
  );
  const due = !pickup || total == null || !Number.isFinite(total)
    ? null : Math.max(0, Math.round(total * 100) - Math.round(pickup.paid * 100)) / 100;
  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-2xl mx-auto">
      <div className="mb-6">
        <Link href="/analytics?vista=conti#vendite" className="text-sm text-ink-muted hover:text-ink transition-colors">
          ← Vendite
        </Link>
        <h1 className="text-3xl font-bold text-ink mt-3">Registra vendita</h1>
        <p className="text-sm text-ink-muted mt-1">
          Alla conferma, i prodotti finiti vengono scalati automaticamente (le materie prime si consumano in produzione).
        </p>
      </div>

      {/* V5: ricevuta del passaggio prenotazione → consegna (sostituisce il banner P0-C). */}
      {originPassage ? (
        <PassageReceipt model={originPassage} className="mb-4" />
      ) : contextBanner ? (
        <div role="status" className="mb-4 rounded-xl bg-primary-light border border-primary-soft p-3 text-sm text-ink">
          🎂 {contextBanner}
        </div>
      ) : null}

      {draft.pending && (
        <div className="mb-4">
          <DraftResumeBanner
          origin={draft.pendingOrigin ?? 'mine'}
            savedAt={draft.pending.savedAt}
            summary={`Scontrino ${draft.pending.data.externalSaleId} · ${draft.pending.data.lines.filter((l) => l.externalProductRef.trim()).length} righe: ${draft.pending.data.lines
              .map((l) => l.externalProductRef.trim())
              .filter(Boolean)
              .slice(0, 3)
              .join(', ')}`}
            openRow={draft.pending.openRow}
            onResume={resumeDraft}
            onDiscard={draft.discard}
          />
        </div>
      )}

      {state.status === 'success' && (
        <div role="status" className="mb-4 rounded-xl bg-success-light border border-success-soft p-3 text-sm text-success-strong">
          {state.message} Apro la ricevuta della vendita…
        </div>
      )}

      <form action={handleSubmit} id="registra-vendita" className="space-y-6 scroll-mt-24">
        {warning && <button hidden type="submit" name="confirmed" value={warning.fingerprint} ref={confirmButton}>Vendi comunque</button>}
        {pickup && (
          <section aria-label="Pagamenti della prenotazione" className="rounded-xl border border-border p-4 space-y-3">
            {pickup.previousSales > 0 && <p>Vendita precedente stornata. Verifica gli incassi prima di registrare la nuova vendita.</p>}
            <input type="hidden" name="previousSales" value={pickup.previousSales} />
            <input type="hidden" name="orderId" value={pickup.orderId} />
            <input type="hidden" name="requestKey" value={pickup.requestKey} />
            <input type="hidden" name="expectedPaid" value={pickup.paid} />
            <p className="text-sm">Già ricevuti <strong>€{formatCurrency(pickup.paid)}</strong></p>
            <p data-testid="pickup-sale-due" className="text-xl font-bold">{due == null ? 'Completa i prezzi per conoscere il saldo'
              : due > 0 ? 'Da incassare €' + formatCurrency(due) : 'Nessun saldo da incassare'}</p>
            {due != null && due > 0 && (
              <label className="flex items-start gap-3 py-2 text-sm font-semibold" key={due}>
                <input type="checkbox" className="h-5 w-5 shrink-0" name="collect" value={due} />
                Ho ricevuto €{formatCurrency(due)}. Registra anche il saldo.
              </label>
            )}
            <p className="text-sm text-ink-muted">La vendita comprende l’intero prezzo concordato. Il saldo si registra solo se lo confermi.</p>
            <Link href={'/customers/' + pickup.orderId} className="text-sm link">Controlla i pagamenti</Link>
          </section>
        )}
        {state.status === 'error' && (
          <div role="alert" className="rounded-xl bg-danger-light border border-danger-soft p-3 text-sm text-danger">
            {state.error}{' '}
            <span className="text-ink">
              La bozza è salvata su questo dispositivo: riprova con lo stesso scontrino {externalSaleId}, non verrà registrato due volte.
            </span>
          </div>
        )}

        <div className="bg-surface-2 rounded-xl border border-border p-4 sm:p-6 space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="sale-externalSaleId" className={labelClass}>ID scontrino <span className="text-danger">*</span></label>
              <input id="sale-externalSaleId" name="externalSaleId" type="text" required value={externalSaleId} onChange={(e) => setExternalSaleId(e.target.value)} className={fieldClass} />
            </div>
            <div>
              <label htmlFor="sale-soldAt" className={labelClass}>Data e ora italiana</label>
              <input id="sale-soldAt" name="soldAt" type="datetime-local" value={soldAt} onChange={(e) => setSoldAt(e.target.value)} className={fieldClass} />
            </div>
          </div>
          <div>
            <label htmlFor="sale-notes" className={labelClass}>Note</label>
            <textarea id="sale-notes" name="notes" rows={2} maxLength={2000} value={notes} onChange={(e) => setNotes(e.target.value)} className={`${fieldClass} resize-none`} />
          </div>
        </div>

        {/* Righe vendita */}
        <div className="bg-surface-2 rounded-xl border border-border p-6">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-base font-bold text-ink">Prodotti venduti <span className="text-danger">*</span></h2>
            {!pickup && <button
              type="button"
              onClick={() => setLines((p) => [...p, newLine()])}
              className="inline-flex min-h-[44px] items-center px-3 -my-2 -mr-3 text-sm font-semibold text-primary link"
            >
              + Aggiungi riga
            </button>}
          </div>

          <div className="space-y-3">
            {lines.map((line, idx) => (
              <div key={line.key} className="rounded-xl border border-divider p-3 space-y-2" onFocus={() => setOpenKey(line.key)}>
                {/* Riga 1: prodotto + rimuovi (tap target 44px) */}
                <div className="flex items-center gap-2">
                  <span className="w-5 font-mono text-xs text-ink-muted">{idx + 1}</span>
                  <input
                    id={`sale-line-${line.key}`}
                    type="text"
                    placeholder="Nome/codice prodotto — es. Cannoncino"
                    readOnly={!!pickup}
                    value={line.externalProductRef}
                    onChange={(e) => update(line.key, 'externalProductRef', e.target.value)}
                    className="flex-1 min-w-0 h-11 rounded-lg border border-border px-3 text-sm bg-surface-2 focus:outline-none focus:ring-2 focus:ring-focus-ring"
                  />
                  {!pickup && lines.length > 1 && (
                    <button
                      type="button"
                      onClick={() => setLines((p) => p.filter((l) => l.key !== line.key))}
                      aria-label={`Rimuovi riga ${idx + 1}`}
                      className="shrink-0 w-11 h-11 -mr-1 flex items-center justify-center rounded-lg text-ink-muted hover:text-danger hover:bg-danger-light text-xl leading-none transition-colors"
                    >
                      ×
                    </button>
                  )}
                </div>
                {/* Riga 2: quantità + prezzo unitario */}
                <div className="flex items-center gap-2 pl-7">
                  <input
                    type="number" min="0" step="0.001" inputMode="decimal"
                    aria-label="Quantità"
                    readOnly={!!pickup}
                    value={line.quantity}
                    onChange={(e) => update(line.key, 'quantity', e.target.value)}
                    className="w-24 h-11 rounded-lg border border-border px-2 text-sm text-center font-mono focus:outline-none focus:ring-2 focus:ring-focus-ring"
                  />
                  <input
                    type="number" step="0.01" min="0" inputMode="decimal" placeholder="€ unitario"
                    aria-label="Prezzo unitario" required={!!pickup}
                    readOnly={!!pickup && !!initialLines?.[idx]?.unitPrice}
                    value={line.unitPrice}
                    onChange={(e) => update(line.key, 'unitPrice', e.target.value)}
                    className="flex-1 min-w-0 h-11 rounded-lg border border-border px-2 text-sm text-center font-mono focus:outline-none focus:ring-2 focus:ring-focus-ring"
                  />
                </div>
                <select
                  disabled={!!pickup && !!initialLines?.[idx]?.recipeId}
                  value={line.recipeId}
                  onChange={(e) => update(line.key, 'recipeId', e.target.value)}
                  className="w-full h-11 rounded-lg border border-border px-2 text-sm bg-surface-2 text-ink-muted focus:outline-none focus:ring-2 focus:ring-focus-ring"
                >
                  <option value="">Ricetta: auto (per nome/collegamento)…</option>
                  {recipes.map((r) => (
                    <option key={r.id} value={r.id}>{r.name}</option>
                  ))}
                </select>
              </div>
            ))}
          </div>

          {filled.length > 0 && total == null && (
            <p className="mt-3 text-sm text-warning-strong">Manca un prezzo. Per conteggiare l’incasso inserisci il prezzo di ogni riga.</p>
          )}
          {total != null && Number.isFinite(total) && (
            <div className="mt-4 pt-4 border-t border-divider flex justify-end text-sm">
              <span className="text-ink-muted">Totale:&nbsp;</span>
              <span className="font-mono font-semibold text-ink">
                {new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR' }).format(total)}
              </span>
            </div>
          )}
        </div>

        <DraftSavedNote savedAt={draft.savedAt} available={draft.available} />

        {/* CTA sempre visibile su mobile (sopra la tab bar), statica su desktop */}
        <StickyActionBar>
          <div className="flex gap-3">
            <Link href="/analytics?vista=conti#vendite" className="flex-1 h-12 flex items-center justify-center rounded-lg border border-border text-sm font-semibold text-ink bg-surface-2 hover:bg-surface-offset">
              Annulla
            </Link>
            <SubmitButton
              disabled={!!pickup && due == null}
              pendingLabel="Registrazione…"
              className="inline-flex items-center justify-center flex-[2] h-12 bg-primary text-primary-fg rounded-lg text-sm font-semibold hover:bg-primary-hover transition-colors"
            >
              Registra vendita
            </SubmitButton>
          </div>
        </StickyActionBar>
      </form>
      <ConfirmDialog
        open={!!warning}
        title={warning?.warning.title ?? ''}
        onClose={() => setDismissed(state)}
        onConfirm={() => { const button = confirmButton.current; if (button) button.form?.requestSubmit(button); }}
        confirmLabel="Vendi comunque"
        confirmVariant="secondary"
        size="md"
      >
        <div className="space-y-2" data-testid="manual-sale-warning">
          {warning?.changed && <p className="font-semibold">Il banco è cambiato. Controlla i nuovi numeri.</p>}
          {warning?.warning.lines.map(line => <p key={line}>{line}</p>)}
          <p>Se stai consegnando un ritiro, annulla e registra la vendita dalla prenotazione.</p>
        </div>
      </ConfirmDialog>
    </div>
  );
}
