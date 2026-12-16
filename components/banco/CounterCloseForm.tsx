'use client';

// =============================================================================
// <CounterCloseForm> — V7 «Chiudi il banco · sera» (tavola Invenduto-telefono).
// Se dopo la chiusura mancano pezzi per i ritiri di oggi, il server richiede
// una conferma esplicita sul riepilogo aggiornato.
//   * una riga per prodotto a banco: inclusa sì/no, «Registrati N pz (con
//     riporto da ieri X)», campo «Avanzati» precompilato con la rimanenza
//     registrata (si corregge solo dove il conteggio è diverso);
//   * riepilogo prima del tap: prodotti selezionati e pezzi da scaricare;
//   * UNA conferma → esito PER RIGA (registrato / nessuno scarto / non riuscito
//     · riprova): la riprova rimanda solo le righe fallite, con la stessa
//     chiave (072: nessun secondo scarico);
//   * bozza su QUESTO dispositivo (interruzione e ripresa): conteggi e chiavi
//     restano dopo una telefonata o un cambio di schermata.
//   * P5 round 2: il saldo atteso (077) viaggia CON il conteggio. Si legge con la
//     quantità proposta (una sola lettura, 083), si salva nella bozza e si cambia
//     solo con una revisione («Ho ricontrollato» o una correzione del conteggio).
//     Alla ripresa, se il banco è cambiato, la riga va rivista prima di confermare.
//   * R4 (092): tre fatti distinti per riga. «Contati» = quanti ce ne sono davvero;
//     «Conservo» = quanti restano per domani; gli altri si scartano. Se i contati
//     non coincidono con i registrati, la differenza è una RETTIFICA DI CONTEGGIO
//     (né vendita né scarto) e l'esito lo dice. Un saldo negativo si vede.
// I prodotti non selezionati restano a banco e passano come riporto a domani.
// =============================================================================

import { useEffect, useMemo, useRef, useState, useTransition } from 'react';
import Link from 'next/link';
import { producedHref } from '@/lib/production-links';
import { closeCounterAction, type CloseCounterState } from '@/modules/inventory/actions';
import { useDeviceDraft } from '@/components/shared/useDeviceDraft';
import { DraftResumeBanner } from '@/components/shared/DraftResume';
import {
  draftStorageKey,
  legacyDraftStorageKey,
  isCounterCloseDraft,
  newRequestKey,
  type CounterCloseDraftData,
} from '@/lib/device-draft';
import {
  COUNTER_OUTCOME_COPY,
  counterCloseLines,
  counterCloseSummary,
  counterOutcomeDetail,
  counterRowSplit,
  initialCounterRows,
  parseCount,
  resumeCounterRows,
  reviewCounterRow,
  type CounterClosePickups,
  type CounterOutcomeStatus,
  type CounterRow,
} from '@/lib/counter-close';
import { cn } from '@/lib/utils';
import { formatQuantity } from '@/components/ui/QuantityFact';

export interface CounterProduct {
  recipeId: string;
  name: string;
  /** Registrato a banco oggi (riporto + prodotto − venduto − scartato). */
  registered: number;
  openingQty: number;
  /** P5 (077): saldo della proiezione, letto nella STESSA riga di `registered` (083). */
  balance: number;
}

type Row = CounterRow;

export function CounterCloseForm({
  orgId,
  userId,
  day,
  products: initialProducts,
  pickups: initialPickups,
  canWrite,
}: {
  orgId: string;
  /** P3: la bozza del dispositivo è per utente. */
  userId: string;
  day: string;
  products: CounterProduct[];
  pickups: CounterClosePickups | null;
  canWrite: boolean;
}) {
  // Elenco fissato all'apertura: dopo la conferma il server ricarica la pagina e i
  // prodotti scaricati a zero uscirebbero dalla lista, portandosi via il loro esito.
  const [products] = useState<CounterProduct[]>(initialProducts);
  const [rows, setRows] = useState<Record<string, Row>>(() => initialCounterRows(products, newRequestKey));
  /** Righe riprese da una bozza su un banco che nel frattempo è cambiato: da rivedere. */
  const [stale, setStale] = useState<string[]>([]);
  const [outcomes, setOutcomes] = useState<Record<string, {
    status: CounterOutcomeStatus; message: string | null;
    counted: number | null; wasted: number | null; kept: number | null; difference: number | null;
  }>>({});
  // `unchanged`: si sa che il banco non è cambiato (si dice); false = esito non noto.
  const [error, setError] = useState<{ text: string; unchanged: boolean } | null>(null);
  const [pending, startTransition] = useTransition();
  const [pickups, setPickups] = useState(initialPickups);
  const [warning, setWarning] = useState<Extract<CloseCounterState, { status: 'confirm' }> | null>(null);
  const warningPanel = useRef<HTMLDivElement>(null);
  useEffect(() => { if (warning) warningPanel.current?.focus(); }, [warning]);

  const draft = useDeviceDraft<CounterCloseDraftData>({
    kind: 'counter-close',
    storageKey: draftStorageKey('counter-close', orgId, userId),
    legacyStorageKey: legacyDraftStorageKey('counter-close', orgId),
    isData: isCounterCloseDraft,
    isMeaningful: (d) => d.day === day && Object.keys(d.rows).length > 0,
  });

  // salva la bozza a ogni modifica (debounce nel hook)
  const { save } = draft;
  useEffect(() => {
    if (!canWrite) return;
    const changed = Object.entries(rows).find(([id, r]) => {
      const p = products.find((x) => x.recipeId === id);
      return p && (r.qty !== String(Math.max(0, p.registered)) || (r.keep ?? '0') !== '0');
    });
    save({ day, rows }, changed ? products.find((p) => p.recipeId === changed[0])?.name ?? null : null);
  }, [rows, day, products, save, canWrite]);

  function resume() {
    setWarning(null);
    const d = draft.resume();
    if (!d || d.data.day !== day) return;
    // quantità, chiave e saldo atteso dalla bozza; mai il saldo della nuova apertura
    const r = resumeCounterRows(products, rows, d.data.rows);
    setRows(r.rows);
    setStale(r.stale);
  }

  function review(id: string) {
    setWarning(null);
    const p = products.find((x) => x.recipeId === id);
    if (!p) return;
    setRows((r) => ({ ...r, [id]: reviewCounterRow(r[id], p) }));
    setStale((s) => s.filter((x) => x !== id));
  }

  const summary = useMemo(() => counterCloseSummary(products, rows), [products, rows]);
  const discardAll = products.filter(p => {
    const row = rows[p.recipeId];
    const split = row?.include ? counterRowSplit(row) : null;
    return split && split.waste > 0 && split.kept === 0 && !outcomes[p.recipeId];
  });
  const firstStale = products.find((product) => stale.includes(product.recipeId) && !outcomes[product.recipeId]);
  const allIncluded = products.length > 0 && products.every((p) => rows[p.recipeId]?.include);
  const failedIds = Object.entries(outcomes).filter(([, o]) => o.status === 'failed').map(([id]) => id);
  const selectedIds = failedIds.length
    ? failedIds.filter(id => rows[id].include)
    : products.filter(p => rows[p.recipeId].include).map(p => p.recipeId);

  function setRow(id: string, patch: Partial<Row>) {
    setWarning(null);
    setRows((r) => ({ ...r, [id]: { ...r[id], ...patch } }));
  }

  function send(confirmed?: string) {
    if (!canWrite) return;
    setError(null);
    const built = counterCloseLines(selectedIds, rows, stale);
    if (!built.ok) {
      const names = built.needReview.map((id) => products.find((p) => p.recipeId === id)?.name ?? id).join(', ');
      setError({ text: `Ricontrolla prima ${names}: il banco è cambiato dal conteggio salvato.`, unchanged: true });
      return;
    }
    const fd = new FormData();
    fd.set('lines', JSON.stringify(built.lines));
    fd.set('day', day);
    if (confirmed) fd.set('confirmed', confirmed);
    startTransition(async () => {
      let res: CloseCounterState;
      try {
        res = await closeCounterAction(fd);
      } catch {
        // Nessuna risposta (rete giù, server irraggiungibile): il modulo resta con i conteggi, non la pagina
        // d'errore generica. Non si sa se la chiusura è arrivata: si dice così, e come verificarlo.
        setError({ text: 'Nessuna risposta dal server: la chiusura potrebbe non essere stata registrata. I conteggi restano qui; controlla il Banco prima di riprovare.', unchanged: false });
        return;
      }
      if (res.status === 'confirm') {
        setPickups(res.pickups);
        setWarning(res);
        return;
      }
      setWarning(null);
      if (res.status === 'error') {
        setError({ text: res.error, unchanged: res.unchanged });
        return;
      }
      if (res.status === 'done') {
        setOutcomes((cur) => {
          const next = { ...cur };
          for (const o of res.outcomes) {
            next[o.recipeId] = { status: o.status, message: o.message, counted: o.counted, wasted: o.wasted, kept: o.kept, difference: o.difference };
          }
          return next;
        });
        if (res.outcomes.every((o) => o.status !== 'failed')) draft.clear();
      }
    });
  }

  const done = Object.keys(outcomes).length > 0;
  const closedIds = new Set(Object.entries(outcomes).filter(([, o]) => o.status !== 'failed').map(([id]) => id));

  if (products.length === 0) {
    return (
      <p className="rounded-xl border border-border bg-surface-2 p-4 text-sm text-ink-muted" data-testid="counter-close-empty">
        Non risultano rimanenze da chiudere. Se mancano pezzi appena sfornati, registra la{' '}
        <Link href={producedHref()} className="inline-flex min-h-[44px] items-center font-semibold text-primary link">produzione</Link>.
      </p>
    );
  }

  return (
    <fieldset disabled={!canWrite || pending} className="min-w-0 space-y-4" data-testid="counter-close">
      {!canWrite && <p className="font-semibold">Sola lettura. Il conteggio può essere registrato dal titolare o dal responsabile del laboratorio.</p>}
      {canWrite && draft.pending && (
        <DraftResumeBanner
          origin={draft.pendingOrigin ?? 'mine'}
          savedAt={draft.pending.savedAt}
          summary={`Conteggio della chiusura di oggi · ${Object.keys(draft.pending.data.rows).length} prodotti`}
          openRow={draft.pending.openRow}
          onResume={resume}
          onDiscard={draft.discard}
        />
      )}

      {!pickups && <p role="alert">Ritiri di oggi non disponibili. Li ricontrolleremo prima di registrare la chiusura.</p>}
      {!!pickups?.unlinked.length && <p className="text-sm text-warning-strong">
        Alcuni ritiri sono senza ricetta. Controlla i pezzi messi da parte in <Link className="link" href="/banco#ritiri">Ritiri di oggi</Link>.
      </p>}
      <label className="flex min-h-[48px] items-center gap-3 rounded-xl border border-border bg-surface-2 px-4 text-sm font-medium text-ink">
        <input
          type="checkbox"
          className="h-5 w-5 accent-[var(--color-primary)]"
          checked={allIncluded}
          disabled={done}
          onChange={(e) => {
            setWarning(null);
            const include = e.target.checked;
            setRows((r) => Object.fromEntries(Object.entries(r).map(([id, x]) => [id, { ...x, include }])));
          }}
        />
        Seleziona tutti i {products.length} prodotti a banco
      </label>

      <ul className="divide-y divide-divider overflow-hidden rounded-xl border border-border bg-surface-2">
        {products.map((p) => {
          const row = rows[p.recipeId];
          const out = outcomes[p.recipeId];
          const invalid = row.include && parseCount(row.qty) === null;
          const split = counterRowSplit(row);
          const pickup = pickups?.reserved[p.recipeId];
          const keepInvalid = row.include && !invalid && split === null;
          const counted = parseCount(row.qty);
          // La differenza è sul saldo del banco: è quello che la conferma confronta nel database.
          const diff = row.include && counted !== null ? counted - p.balance : 0;
          const negative = p.registered < 0 || p.balance < 0;
          const locked = done && out && out.status !== 'failed';
          return (
            <li key={p.recipeId} className="flex flex-wrap items-center gap-3 px-4 py-3" data-testid="counter-row" data-recipe={p.recipeId}>
              {/* Casella 20 px come «Seleziona tutti»; la label porta il bersaglio a 44 px. */}
              <label className="-m-3 inline-flex shrink-0 cursor-pointer p-3">
                <input
                  type="checkbox"
                  aria-label={`Includi ${p.name}`}
                  className="h-5 w-5 accent-[var(--color-primary)]"
                  checked={row.include}
                  disabled={!!locked}
                  onChange={(e) => setRow(p.recipeId, { include: e.target.checked })}
                />
              </label>
              <div className="min-w-0 grow basis-32">
                <p className="break-words font-semibold text-ink">{p.name}</p>
                <p className="text-xs text-ink-muted">
                  Registrati <span className="font-mono text-3xl tnum [overflow-wrap:anywhere]">{p.registered}</span> pz
                  {p.openingQty !== 0 && <> (con riporto da ieri <span className="font-mono tnum">{p.openingQty}</span>)</>}
                </p>
                {pickup && !out && <p data-testid="counter-row-pickups" className={cn('text-sm font-semibold',
                  row.include && split && split.kept < pickup.needed && 'text-warning-strong')}>
                  Per i ritiri di oggi {formatQuantity(pickup.needed)} pz{pickup.ready > 0 && ` · ${formatQuantity(pickup.ready)} ${pickup.ready === 1 ? 'pronto' : 'pronti'}`}.
                  {row.include && split && split.kept < pickup.needed && ' Verifica quanti ne conservi.'}
                </p>}
                {negative && !out && (
                  <p className="mt-1 text-xs font-semibold text-warning-strong" data-testid="counter-row-negative">
                    Saldo negativo: sono usciti più pezzi di quelli registrati come prodotti. Seleziona la riga e scrivi quanti
                    ne hai contati: il banco torna al contato, senza inventare vendite o scarti.
                  </p>
                )}
                {diff !== 0 && !out && !negative && (
                  <p className="mt-1 text-xs text-ink-muted" data-testid="counter-row-difference">
                    {Math.abs(diff)} in {diff < 0 ? 'meno' : 'più'} dei registrati: lo segno come differenza di conteggio, non come
                    vendita né come scarto.
                  </p>
                )}
                {stale.includes(p.recipeId) && !out && (
                  <div className="mt-1 space-y-1" data-testid="counter-row-stale">
                    <p className="text-xs font-semibold text-warning-strong">
                      Il banco è cambiato dal conteggio salvato: {typeof row.balance === 'number'
                        ? <>al conteggio <span className="font-mono tnum">{row.balance}</span>, ora <span className="font-mono tnum">{p.balance}</span>.</>
                        : <>ora <span className="font-mono tnum">{p.balance}</span>.</>}{' '}
                      Ricontrolla prima di confermare.
                    </p>
                    {firstStale?.recipeId === p.recipeId && (
                      <button
                        type="button"
                        onClick={() => review(p.recipeId)}
                        className="min-h-[44px] rounded-lg border border-border px-3 text-xs font-semibold text-ink hover:bg-surface-offset"
                      >
                        Ho ricontrollato: il conteggio è giusto
                      </button>
                    )}
                  </div>
                )}
                {out && (
                  <p
                    data-testid="counter-row-outcome"
                    data-status={out.status}
                    className={cn('mt-0.5 text-xs font-semibold', COUNTER_OUTCOME_COPY[out.status].tone)}
                  >
                    {COUNTER_OUTCOME_COPY[out.status].label(out.wasted ?? split?.waste ?? 0)}
                    {out.status === 'failed' && out.message ? ` · ${out.message}` : ''}
                    {out.status !== 'failed' && counterOutcomeDetail(out) && (
                      <span className="block font-normal text-ink-muted" data-testid="counter-row-detail">{counterOutcomeDetail(out)}</span>
                    )}
                  </p>
                )}
              </div>
              <label className="flex items-center gap-2 text-xs text-ink-muted">
                <span className="w-20 shrink-0">Contati</span>
                <input
                  value={row.qty}
                  inputMode="numeric"
                  disabled={!row.include || !!locked}
                  aria-invalid={invalid || undefined}
                  onChange={(e) => {
                    // correggere il conteggio è una revisione: vale sul banco letto ora
                    setRow(p.recipeId, { qty: e.target.value, balance: p.balance });
                    setStale((st) => st.filter((x) => x !== p.recipeId));
                  }}
                  className={cn(
                    'h-12 w-28 rounded-xl border bg-surface-2 px-3 text-right font-mono text-3xl text-ink tnum',
                    invalid ? 'border-warning' : 'border-border',
                  )}
                />
              </label>
              <label className="flex items-center gap-2 text-xs text-ink-muted">
                <span className="w-20 shrink-0">Conservo</span>
                <input
                  value={row.keep ?? '0'}
                  inputMode="numeric"
                  disabled={!row.include || !!locked}
                  aria-invalid={keepInvalid || undefined}
                  aria-label={`Pezzi di ${p.name} conservati per domani`}
                  data-testid="counter-row-keep"
                  onChange={(e) => setRow(p.recipeId, { keep: e.target.value })}
                  className={cn(
                    'h-12 w-28 rounded-xl border bg-surface-2 px-3 text-right font-mono text-xl text-ink tnum',
                    keepInvalid ? 'border-warning' : 'border-border',
                  )}
                />
              </label>
              {row.include && split && !out && (
                <p className="basis-full text-right text-xs text-ink-muted" data-testid="counter-row-split">
                  {split.waste} da scartare · {split.kept} restano a banco
                </p>
              )}
              {keepInvalid && (
                <p className="basis-full text-right text-xs text-warning-strong" role="alert">
                  Non puoi conservarne più di quanti ne hai contati.
                </p>
              )}
            </li>
          );
        })}
      </ul>

      <div className={cn('space-y-2 rounded-xl border border-border bg-surface-2 p-3',
        !warning && 'sticky bottom-20 z-10 lg:bottom-4')}>
        <p className="text-sm text-ink" aria-live="polite" data-testid="counter-close-summary">
          {summary.selected} prodott{summary.selected === 1 ? 'o' : 'i'} selezionat{summary.selected === 1 ? 'o' : 'i'} ·{' '}
          <span className="font-mono text-3xl tnum">{summary.pieces}</span> pezz{summary.pieces === 1 ? 'o' : 'i'} da scaricare come invenduto
          {summary.kept > 0 && <> · <span className="font-mono tnum" data-testid="counter-close-kept">{summary.kept}</span> conservat{summary.kept === 1 ? 'o' : 'i'} per domani</>}
          {summary.invalid > 0 && <span className="text-warning-strong"> · {summary.invalid} conteggi da correggere</span>}
        </p>
        {canWrite && !warning && discardAll.length > 0 && <p className="text-sm font-semibold text-warning-strong" role="status">
          Se confermi, scarti tutti i pezzi contati di {discardAll.map(p => p.name).join(', ')}. Per tenerne alcuni, indica quanti nella casella «Conservo».
        </p>}
        {error && (
          <p role="alert" className="text-sm text-warning-strong">
            {error.text}{error.unchanged ? ' Il banco non è cambiato.' : ''}
          </p>
        )}
        {warning ? (
          <div ref={warningPanel} tabIndex={-1} aria-labelledby="counter-pickup-title" role="region"
            className="scroll-mt-24 space-y-3 rounded-lg bg-warning-light p-3" data-testid="counter-pickup-warning">
            <h2 id="counter-pickup-title" className="text-lg font-bold">Controlla i ritiri di oggi</h2>
            {warning.changed && <p role="alert">I dati sono cambiati. Ricontrolla le quantità prima di confermare.</p>}
            <ul className="space-y-2 break-words">
              {warning.conflicts.short.map(p => (
                <li key={p.recipeId}>
                  <strong>{p.name}</strong> · {formatQuantity(p.needed)} pz da consegnare
                  {p.ready > 0 && `, di cui ${formatQuantity(p.ready)} ${p.ready === 1 ? 'pronto' : 'pronti'}`}. Ne conservi {formatQuantity(p.kept)}.{' '}
                  {p.missing === 1 ? 'Mancherà 1 pezzo' : `Mancheranno ${formatQuantity(p.missing)} pezzi`}.
                </li>
              ))}
              {warning.conflicts.unlinked.map(p => (
                <li key={p.name}>{p.name} · {formatQuantity(p.needed)} pz senza ricetta. Verifica a mano che siano da parte.</li>
              ))}
            </ul>
            <Link href="/banco#ritiri" className="link inline-flex min-h-11 items-center">Vedi i ritiri</Link>
            <div className="flex flex-wrap gap-2">
              <button type="button" className="min-h-12 rounded-lg border border-border px-4 font-semibold"
                onClick={() => setWarning(null)}>Rivedi il conteggio</button>
              <button type="button" className="min-h-12 rounded-lg bg-primary px-4 font-semibold text-primary-fg"
                data-testid="counter-pickup-confirm" onClick={() => send(warning.fingerprint)}>
                {pending ? 'Registrazione…' : 'Chiudi comunque'}
              </button>
            </div>
          </div>
        ) : failedIds.length > 0 ? (
          <button
            type="button"
            onClick={() => send()}
            disabled={pending || !canWrite || !selectedIds.length || summary.invalid > 0}
            data-testid="counter-close-retry"
            className="min-h-[48px] w-full rounded-xl bg-primary px-5 text-md font-semibold text-primary-fg hover:bg-primary-hover disabled:opacity-60"
          >
            {pending ? 'Riprovo…' : `Riprova ${selectedIds.length} rig${selectedIds.length === 1 ? 'a' : 'he'} non riuscit${selectedIds.length === 1 ? 'a' : 'e'}`}
          </button>
        ) : done ? (
          <p className="text-sm font-semibold text-success-strong" data-testid="counter-close-done">
            Chiusura registrata: {closedIds.size} prodott{closedIds.size === 1 ? 'o' : 'i'}. Quello che non hai selezionato resta a banco come riporto per domani.{' '}
            <Link href="/dashboard" className="inline-flex min-h-[44px] items-center text-primary underline">Torna a Oggi</Link>
          </p>
        ) : (
          <button
            type="button"
            onClick={() => send()}
            disabled={pending || !canWrite || summary.selected === 0 || summary.invalid > 0}
            data-testid="counter-close-submit"
            className="min-h-[48px] w-full rounded-xl bg-primary px-5 text-md font-semibold text-primary-fg hover:bg-primary-hover disabled:opacity-60"
          >
            {pending ? 'Registrazione…' : `Conferma chiusura (${summary.selected} prodott${summary.selected === 1 ? 'o' : 'i'})`}
          </button>
        )}
        {!canWrite && (
          <p className="text-xs text-ink-muted">Il tuo ruolo è in sola lettura: puoi vedere il conteggio, non registrarlo.</p>
        )}
        {canWrite && <p className="text-xs text-ink-muted">
          {draft.available
            ? 'Conteggio salvato su questo dispositivo mentre scrivi: se ti interrompi, lo ritrovi qui.'
            : 'Questo browser non permette di salvare la bozza: non chiudere la pagina prima di confermare.'}
        </p>}
      </div>
    </fieldset>
  );
}
