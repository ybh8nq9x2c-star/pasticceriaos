'use client';

// =============================================================================
// <QuickSale> — V7 Banco: vendita a tap dai prodotti a banco (T1, PB-02 «al
// banco dare precedenza a prodotti frequenti e quantità a tap»).
// Un tap = +1 pezzo; «−» toglie; «Registra vendita» = UNA conferma.
// Stesso write-path della vendita manuale (recordSaleAction → ingest_sale,
// idempotente per external_sale_id): la chiave resta stabile finché la vendita
// non è registrata, così un ritentativo dopo una risposta persa non duplica.
// Il magazzino materie prime non cambia: la vendita scala solo il banco (050).
// Pezzi liberi (O-01): la tessera dice a banco / per i ritiri / liberi ora; al tocco su «Registra vendita» il
// server rilegge banco e ritiri e, se il carrello supera i liberi, risponde con l'avviso: «Annulla» o
// «Vendi comunque» (la decisione resta a chi è al banco). Regole in modules/sales/counter-availability.ts.
// =============================================================================

import { createContext, useCallback, useEffect, useMemo, useState, useTransition, type ReactNode } from 'react';
import Link from 'next/link';
import { producedHref } from '@/lib/production-links';
import { parsePieces, saleAmount } from '@/modules/sales/amounts';
import { Minus } from 'lucide-react';
import { recordCounterSaleAction, type CounterSaleState } from '@/modules/sales/actions';
import { ConfirmDialog } from '@/components/shared/ConfirmDialog';
import { newRequestKey } from '@/lib/device-draft';
import { IDLE_STATE } from '@/lib/utils';
import { cn } from '@/lib/utils';

export interface QuickSaleProduct {
  recipeId: string;
  name: string;
  /** Rimanenza registrata a banco (riporto + prodotto − venduto − scartato). */
  remaining: number;
  unitPrice: number | null;
  /** Ritiri di oggi sul prodotto; assente = la pagina non li mostra (il controllo sul server c'è comunque). */
  pickups?: {
    /** Pezzi dei ritiri aperti; null = ritiri non letti. */
    reserved: number | null;
    /** Quanti dei pezzi richiesti sono già coperti dal saldo prudente del banco. */
    reservedNow?: number;
    /** Liberi di cui si è certi (il valore basso, se ci sono ritiri consegnati senza vendita). */
    free: number | null;
    /** Il testo accanto a «Liberi ora»: «8», «da 8 a 14», «?». */
    freeLabel: string;
    /** true = i liberi sono un intervallo: registro e ritiri non bastano a saperlo. */
    doubtful: boolean;
    /** Che cosa manca ai ritiri, o perché il numero non c'è. */
    note: string | null;
    /** Ciò che il registro non può sapere (consegnati senza vendita, saldo sotto zero). */
    uncertain: string[];
  };
}

type Warning = Extract<CounterSaleState, { status: 'confirm' }>;
const fmt = (n: number) => n.toLocaleString('it-IT');

/** Esito ignoto: la richiesta è partita ma la risposta non è arrivata. Non si può dire «niente è stato registrato». */
const LOST_RESPONSE = 'Non ho ricevuto la risposta: non so se la vendita è stata registrata. Tocca di nuovo «Registra vendita»: se era già registrata non viene duplicata.';

// La scheda degli allergeni segue le righe del carrello senza far parte della vendita.
export const CartRecipeIds = createContext<readonly string[]>([]);

export function QuickSale({ initialPiece, products, canWrite, compact = false, pickupsNote = null, day, children }: {
  children?: ReactNode;
  initialPiece?: string;
  products: QuickSaleProduct[];
  canWrite: boolean;
  compact?: boolean;
  /** Voci dei ritiri che non si possono attribuire a un prodotto: vale per tutta la sezione. */
  pickupsNote?: string | null;
  /** La giornata (Roma) che la pagina mostra: il server la confronta con la sua prima di scrivere. */
  day?: string;
}) {
  const [selectedId, setSelectedId] = useState<string | undefined>(initialPiece);
  const [counts, setCounts] = useState<Record<string, string>>(initialPiece ? { [initialPiece]: '1' } : {});
  useEffect(() => {
    if (initialPiece) {
      const url = new URL(window.location.href);
      url.searchParams.delete('pezzo');
      window.history.replaceState(null, '', url);
    }
  }, [initialPiece]);
  const [prices, setPrices] = useState<Record<string, string>>({});
  const [keypad, setKeypad] = useState<string>();
  const qty = useMemo(() => Object.fromEntries(Object.entries(counts).map(([id, raw]) => [id, parsePieces(raw)])), [counts]);
  const [requestKey, setRequestKey] = useState(() => newRequestKey());
  const [state, setState] = useState<CounterSaleState>(IDLE_STATE);
  const [warning, setWarning] = useState<Warning | null>(null);
  const [pending, startTransition] = useTransition();

  const lines = useMemo(() => products.filter((p) => (qty[p.recipeId] ?? 0) > 0), [products, qty]);
  const selected = products.find((product) => product.recipeId === selectedId) ?? products[0];
  const visibleProducts = compact && selected ? [selected] : products;
  const pieces = lines.reduce((s, p) => s + (qty[p.recipeId] ?? 0), 0);

  const locked = !canWrite || pending || (state.status === 'error' && state.error === LOST_RESPONSE);
  const items = lines.map(({ recipeId, name, unitPrice }) => {
    const raw = prices[recipeId]?.trim();
    const enteredPrice = raw ? Number(raw.replace(',', '.')) : undefined;
    return { recipeId, name, quantity: qty[recipeId] ?? 0, shownPrice: unitPrice, enteredPrice };
  });
  const invalidCount = Object.values(qty).includes(null);
  const invalid = invalidCount || items.some(({recipeId, enteredPrice}) =>
    enteredPrice !== undefined && (!/^\d+(?:[.,]\d{1,2})?$/.test(prices[recipeId].trim()) || enteredPrice > 9999999));
  const priced = items.map(i => ({...i, unitPrice: i.enteredPrice ?? i.shownPrice}));
  const total = invalid ? null : saleAmount(priced);
  function changeCount(id: string, value: string) {
    setState(IDLE_STATE);
    setCounts(q => ({...q, [id]: value}));
  }

  function add(id: string, d: number) {
    setState(IDLE_STATE);
    setCounts(q => ({ ...q, [id]: String(Math.max(0, (parsePieces(q[id] ?? '') ?? 0) + d)) }));
  }

  /** Una richiesta al server; `confirmed` = impronta dell'avviso visto («Vendi comunque»). */
  function send(confirmed?: string): Promise<CounterSaleState> {
    const fd = new FormData();
    fd.set('externalSaleId', `banco-${requestKey}`);
    if (confirmed) fd.set('confirmed', confirmed);
    if (day) fd.set('day', day);
    fd.set('lines', JSON.stringify(items));
    return new Promise((resolve) => {
      startTransition(async () => {
        // Risposta mai arrivata (rete caduta dopo l'invio): il carrello e la chiave restano. Il secondo tocco
        // rimanda la STESSA vendita: se il server l'aveva già scritta risponde «già registrata», senza doppioni.
        const res = await recordCounterSaleAction(IDLE_STATE, fd).catch((): CounterSaleState => ({
          status: 'error',
          error: LOST_RESPONSE,
        }));
        if (res.status === 'confirm') {
          setWarning(res);
        } else {
          setWarning(null);
          setState(res);
          if (res.status === 'success') {
            setCounts({});
            setPrices({});
            setKeypad(undefined);
            setRequestKey(newRequestKey());
          }
        }
        resolve(res);
      });
    });
  }

  const closeWarning = useCallback(() => setWarning(null), []);

  return (
    <div className="space-y-3" data-testid="quick-sale" data-day={day} data-cart-active={pieces > 0}>
      {/* Anche quando l'ultima vendita ha esaurito il banco, l'esito resta visibile. */}
      {state.status === 'success' && 'saleId' in state && (
        <p role="status" data-testid="quick-sale-outcome" className="rounded-xl bg-success-light px-3 py-2 text-sm text-success-strong">
          {state.message}{' '}
          <Link href={`/sales/${state.saleId}`} className="inline-flex min-h-[44px] items-center font-semibold underline">Apri la vendita →</Link>
        </p>
      )}
      {products.length === 0 && compact ? (
        <p className="text-ink-muted">Nessun prodotto a banco registrato oggi.</p>
      ) : products.length === 0 ? (
        <p className="rounded-xl border border-border bg-surface-2 p-4 text-sm text-ink-muted">
          Nessun prodotto a banco registrato oggi. Registra la produzione (piano o{' '}
          <Link href={producedHref()} className="font-semibold text-primary link">produzione fatta</Link>) o usa la{' '}
          <Link href="/sales/new" className="font-semibold text-primary link">vendita manuale</Link>.
        </p>
      ) : (
      <>
      {compact && products.length > 1 && (
        <label className="block max-w-md font-semibold">
          Prodotto
          <select
            className="mt-1 block min-h-[44px] w-full rounded-lg border border-border bg-surface-2 px-3"
            value={selected.recipeId}
            disabled={pending}
            onChange={(event) => setSelectedId(event.target.value)}
          >
            {products.map((product) => (
              <option key={product.recipeId} value={product.recipeId}>
                {product.name}{qty[product.recipeId] ? ` · ${qty[product.recipeId]} da vendere` : ''}
              </option>
            ))}
          </select>
        </label>
      )}
      <ul className={cn('grid gap-2', compact ? 'max-w-md' : 'min-[370px]:grid-cols-2 sm:grid-cols-3')}>
        {visibleProducts.map((p) => {
          const n = qty[p.recipeId] ?? 0;
          const free = p.pickups?.free ?? null;
          const over = free !== null ? Math.max(0, n - free) : 0;
          return (
            <li key={p.recipeId} className="relative">
              <button
                type="button"
                disabled={locked || n >= 100000}
                onClick={() => add(p.recipeId, 1)}
                data-testid="quick-sale-tile"
                aria-label={canWrite ? `${p.name}: aggiungi un pezzo (ora ${n})${free !== null ? `, liberi ora ${fmt(free)}` : ''}` : undefined}
                className={cn(
                  'flex min-h-[72px] w-full flex-col items-start justify-between rounded-xl border px-3 py-2.5 text-left transition-colors',
                  compact ? 'disabled:cursor-default' : 'disabled:opacity-60',
                  n > 0 ? 'border-primary-soft bg-primary-light' : 'border-border bg-surface-2 hover:bg-surface-offset',
                )}
              >
                <span className="max-w-full break-words pr-7 text-sm font-semibold text-ink">{p.name}</span>
                {compact && p.pickups ? (
                  <>
                    <span className="mt-1 flex max-w-full flex-wrap items-end gap-x-4 gap-y-1" data-testid="quick-sale-facts">
                      <span className="flex items-baseline gap-x-1.5" data-testid="quick-sale-on-hand">
                        <span className="f0b-label text-ink-muted">A banco</span>
                        <span className="font-mono text-xl tnum [overflow-wrap:anywhere]" data-testid="quick-sale-on-hand-value">{fmt(p.remaining)}</span>
                      </span>
                      <span className="flex items-baseline gap-x-1.5" data-testid="quick-sale-reserved">
                        <span className="f0b-label text-ink-muted">{p.pickups.reservedNow === undefined ? 'Per i ritiri' : `Riservati ${fmt(p.pickups.reservedNow)} su`}</span>
                        <span className="font-mono text-xl tnum" data-testid="quick-sale-reserved-value">{p.pickups.reserved === null ? '?' : fmt(p.pickups.reserved)}</span>
                      </span>
                      <span className="flex items-baseline gap-x-1.5" data-testid="quick-sale-free">
                        <span className="f0b-label font-semibold text-ink">Liberi ora</span>
                        <span className="font-mono text-3xl font-semibold tnum" data-testid="quick-sale-free-value">{p.pickups.freeLabel}</span>
                        {p.pickups.doubtful && <span className="f0b-label text-warning-strong" data-testid="quick-sale-free-doubt">incerto</span>}
                      </span>
                      {n > 0 && <span className="font-mono text-3xl text-primary tnum">+{n}</span>}
                    </span>
                    {over > 0 && (
                      <span className="mt-1 block text-warning-strong" data-testid="quick-sale-over">
                        {fmt(over)} {over === 1 ? 'pezzo' : 'pezzi'} oltre i liberi{p.pickups.doubtful ? ' certi: potrebbero servire ai ritiri.' : !p.pickups.reserved ? '. Controlla il banco.' : `: ${over === 1 ? 'è' : 'sono'} per i ritiri.`}
                      </span>
                    )}
                    {p.pickups.note && <span className="mt-1 block text-warning-strong" data-testid="quick-sale-note">{p.pickups.note}</span>}
                    {p.pickups.uncertain.map((u) => (
                      <span key={u} className="mt-1 block text-warning-strong" data-testid="quick-sale-uncertain">{u}</span>
                    ))}
                  </>
                ) : compact ? (
                  <span className="mt-1 flex max-w-full flex-wrap items-end gap-x-3 gap-y-1">
                    <span className="f0b-label text-ink-muted">A banco</span>
                    <span className="font-mono text-3xl tnum [overflow-wrap:anywhere]">{p.remaining.toLocaleString('it-IT')}</span>
                    {n > 0 && <span className="font-mono text-3xl text-primary tnum">+{n}</span>}
                  </span>
                ) : (
                  <span className="mt-1 flex w-full items-baseline justify-between gap-2 text-xs text-ink-muted">
                    <span>a banco <span className="font-mono tnum">{p.remaining}</span> pz</span>
                    {n > 0 && <span className="font-mono text-md font-bold text-primary tnum">+{n}</span>}
                  </span>
                )}
              </button>
              {n > 0 && (
                <button
                  type="button"
                  onClick={() => add(p.recipeId, -1)}
                  aria-label={`${p.name}: togli un pezzo`}
                  disabled={locked}
                  className="absolute right-0 top-0 flex h-11 w-11 items-center justify-center rounded-full border border-border bg-surface-2 text-ink"
                >
                  <Minus size={14} aria-hidden="true" />
                </button>
              )}
              {canWrite && (
                <fieldset disabled={locked} className="mt-2 space-y-2">
                  <div className="flex flex-wrap gap-2">
                    <label className="min-w-0 flex-1 text-sm">Pezzi
                      <input aria-label={`Pezzi di ${p.name}`} inputMode="numeric"
                        className="block min-h-11 w-full rounded-lg border border-border bg-surface px-2 text-base"
                        placeholder="0" value={counts[p.recipeId] ?? ''}
                        onFocus={e => e.currentTarget.select()}
                        onChange={e => changeCount(p.recipeId, e.target.value)} />
                    </label>
                    <label className="min-w-0 flex-1 text-sm">€ al pezzo
                      <input aria-label={`Prezzo di ${p.name}`} inputMode="decimal"
                        className="block min-h-11 w-full rounded-lg border border-border bg-surface px-2 text-base"
                        placeholder={p.unitPrice == null ? 'Manca' : p.unitPrice.toFixed(2).replace('.', ',')}
                        value={prices[p.recipeId] ?? ''}
                        onChange={e => setPrices({...prices, [p.recipeId]: e.target.value})} />
                    </label>
                  </div>
                  <button type="button" className="min-h-11 text-sm font-semibold text-primary"
                    aria-expanded={keypad === p.recipeId}
                    onClick={() => setKeypad(keypad === p.recipeId ? undefined : p.recipeId)}>
                    {keypad === p.recipeId ? 'Chiudi tastierino' : 'Tastierino'}
                  </button>
                  {keypad === p.recipeId && (
                    <div className="grid grid-cols-3 gap-1">
                      {['1','2','3','4','5','6','7','8','9','C','0','⌫'].map(key => (
                        <button type="button" key={key} className="min-h-11 rounded-lg bg-surface-2 font-semibold"
                          aria-label={key === 'C' ? 'Azzera pezzi' : key === '⌫' ? 'Cancella cifra' : key}
                          onClick={() => {
                            const prev = counts[p.recipeId] ?? '';
                            changeCount(p.recipeId, key === 'C' ? '' : key === '⌫' ? prev.slice(0,-1) : (prev === '0' ? '' : prev) + key);
                          }}>{key}</button>
                      ))}
                    </div>
                  )}
                </fieldset>
              )}
            </li>
          );
        })}
      </ul>
      {invalid ? <p role="alert">{invalidCount
        ? 'Inserisci un numero intero di pezzi da 0 a 100.000.'
        : 'Inserisci un prezzo da 0 a 9.999.999 € con al massimo due decimali.'}</p>
        : pieces > 0 && (total == null
          ? <p className="text-warning-strong">Manca il prezzo per {priced.filter(i => i.unitPrice == null).map(i => i.name).join(', ')}. Se prosegui, la vendita resterà senza totale.</p>
          : <p className="font-semibold" data-testid="sale-amount">Totale {total.toLocaleString('it-IT', { style: 'currency', currency: 'EUR' })}</p>)}
      {pickupsNote && <p className="max-w-md text-warning-strong" data-testid="quick-sale-unlinked">{pickupsNote}</p>}

      {canWrite && <div className="flex flex-col gap-2 rounded-xl border border-border bg-surface-2 p-3 sm:flex-row sm:items-center">
        <p className="flex-1 text-sm text-ink" aria-live="polite">
          {pieces > 0
            ? <>{lines.length} prodott{lines.length === 1 ? 'o' : 'i'} · <span className={compact ? 'font-mono text-3xl tnum' : undefined}>{pieces}</span> pz da registrare come venduti</>
            : 'Tocca un prodotto per aggiungerlo alla vendita.'}
        </p>
        {(!compact || state.status !== 'success') && (
        <button
          type="button"
          onClick={() => { void send(); }}
          disabled={!canWrite || pending || invalid || pieces === 0}
          data-testid="quick-sale-submit"
          className="min-h-[48px] rounded-xl bg-primary px-5 text-md font-semibold text-primary-fg hover:bg-primary-hover disabled:opacity-60"
        >
          {pending ? 'Registrazione…' : `Registra vendita${pieces > 0 ? ` (${pieces} pz)` : ''}`}
        </button>
        )}
      </div>}

      </>
      )}
      {compact && canWrite && !pieces && !invalid && (
        <Link href="/sales/new" className="inline-flex min-h-[44px] items-center font-semibold text-primary link">
          Vendita manuale
        </Link>
      )}
      {children && <CartRecipeIds.Provider value={lines.map(p => p.recipeId)}>{children}</CartRecipeIds.Provider>}
      <ConfirmDialog
        open={warning !== null}
        onClose={closeWarning}
        title={warning?.warning.title ?? ''}
        confirmLabel="Vendi comunque"
        confirmVariant="secondary"
        cancelLabel="Annulla"
        size="md"
        // Resta aperto se il server risponde con un avviso nuovo (la situazione è cambiata nel frattempo).
        onConfirm={async () => (await send(warning?.fingerprint)).status !== 'confirm'}
      >
        <div className="space-y-2 text-base text-ink" data-testid="quick-sale-warning">
          {warning?.changed && <p className="font-semibold">La situazione è cambiata mentre decidevi: questi sono i numeri di adesso.</p>}
          {warning?.warning.lines.map((line) => <p key={line}>{line}</p>)}
          <p className="text-ink-muted">
            Con «Annulla» non si registra nulla e il carrello resta com’è. Se stai consegnando un ritiro, annulla e segnalo
            «Consegnato» nelle prenotazioni: la vendita si registra da lì e i pezzi non restano prenotati.
          </p>
        </div>
      </ConfirmDialog>
      {!canWrite && (
        <p className="text-xs text-ink-muted">Il tuo ruolo è in sola lettura: puoi consultare il banco, non registrare vendite.</p>
      )}
      {state.status === 'stale' && (
        <p role="alert" data-testid="quick-sale-stale" className="text-warning-strong">{state.message}</p>
      )}
      {state.status === 'error' && state.error === LOST_RESPONSE && (
        <p role="alert" data-testid="quick-sale-lost" className="text-warning-strong">{LOST_RESPONSE}</p>
      )}
      {state.status === 'error' && state.error !== LOST_RESPONSE && (
        <p role="alert" className={cn("text-sm", compact ? "text-warning-strong" : "text-danger")}>
          {state.error} Niente è stato registrato: puoi riprovare, la vendita non verrà duplicata.
        </p>
      )}
    </div>
  );
}
