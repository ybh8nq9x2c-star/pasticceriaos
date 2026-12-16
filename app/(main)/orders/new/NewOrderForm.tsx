'use client';

import { useActionState, memo, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { AlertTriangle, ArrowLeft, ArrowRight, Check, ChevronDown, ClipboardList, Link2, Plus, Search, Trash2, X } from 'lucide-react';
import { SupplierChannelBadge } from '@/components/suppliers/SupplierChannelBadge';
import { Button, ButtonLink } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { StickyActionBar } from '@/components/ui/StickyActionBar';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { businessToday } from '@/lib/business-calendar';
import type { UnitOfMeasure } from '@/lib/database.types';
import { formatUnitPrice } from '@/lib/price-format';
import { CHANNEL_COPY, type SupplierChannel } from '@/lib/supplier-channel';
import { formatQuantityFull } from '@/lib/units';
import { cn, formatDate, IDLE_STATE, UNIT_SHORT } from '@/lib/utils';
import { createOrderAction } from '@/modules/ordering/actions';

export interface SupplierOption {
  id: string;
  name: string;
  email?: string | null;
  channel: SupplierChannel;
  connectionId?: string | null;
}
export interface IngredientOption {
  id: string; name: string; sku: string | null; unit: UnitOfMeasure; unitPrice: number | null; supplierId: string | null;
}
export interface PrefillRow {
  ingredientProductId: string;
  quantity: string;
  unitSnapshot: UnitOfMeasure;
  unitPriceSnapshot: string;
}

interface LineRow extends PrefillRow { key: number }
const field = 'block h-11 min-w-0 w-full rounded-lg border border-border bg-surface-2 px-2 text-base text-ink focus:border-focus';
const label = 'block min-w-0 space-y-1 text-sm font-bold';
const euro = new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR' });
const units = Object.keys(UNIT_SHORT) as UnitOfMeasure[];
const numberOf = (text: string) => {
  const value = Number(text.replace(',', '.'));
  return Number.isFinite(value) ? value : 0;
};
const blank = (key: number): LineRow => ({ key, ingredientProductId: '', quantity: '', unitSnapshot: 'g', unitPriceSnapshot: '' });
const normalized = (text: string) => text.toLowerCase().normalize('NFD').replace(/\p{Diacritic}/gu, '');
const quantityId = (key: number) => 'order-quantity-' + key;
const focusQuantity = (key: number) => requestAnimationFrame(() => {
  const input = document.getElementById(quantityId(key)) as HTMLInputElement | null;
  input?.focus({ preventScroll: true });
  input?.scrollIntoView({ block: 'nearest' });
  input?.select();
});

interface SearchItem { id: string; name: string; detail: string; text: string }

// L'indice è condiviso, la ricerca resta locale al campo. I menu nativi permettono
// comunque di sfogliare l'intero elenco anche senza conoscere il nome del prodotto.
function QuickFind({ id, label, options, onPick, autoFocus = false }: {
  id: string; label: string; options: SearchItem[]; onPick: (id: string) => void; autoFocus?: boolean;
}) {
  const listId = useId();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const [focused, setFocused] = useState(false);
  const terms = normalized(query.trim()).split(/\s+/);
  const open = focused && !!query.trim();
  const matches: SearchItem[] = [];
  if (open) for (const item of options) {
    if (terms.every(term => item.text.includes(term))) matches.push(item);
    if (matches.length === 6) break;
  }
  const highlighted = Math.min(active, Math.max(0, matches.length - 1));
  function pick(item: SearchItem) {
    setQuery('');
    setActive(0);
    onPick(item.id);
  }
  return <div onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false); }}>
    <div className="relative">
      <Search size={18} className="pointer-events-none absolute left-3 top-3 text-ink-muted" aria-hidden />
      <input type="search" autoFocus={autoFocus} autoComplete="off" id={id} role="combobox"
        aria-label={label} placeholder={label} aria-autocomplete="list" aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={matches.length ? listId + '-' + highlighted : undefined}
        className={cn(field, '!pl-10')} value={query} onFocus={() => setFocused(true)}
        onChange={event => { setQuery(event.target.value); setActive(0); }}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === 'Escape') setQuery('');
          if (!matches.length) return;
          if (event.key === 'Enter') { event.preventDefault(); pick(matches[highlighted]); }
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            const next = (highlighted + (event.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length;
            setActive(next);
            document.getElementById(listId + '-' + next)?.scrollIntoView({ block: 'nearest' });
          }
        }} />
    </div>
    {open && <ul id={listId} role="listbox" aria-label="Risultati" className="mt-1 divide-y divide-divider rounded-lg border border-border">
      {matches.map((item, index) => <li key={item.id} role="option" aria-selected={highlighted === index}
        id={listId + '-' + index} onMouseDown={event => event.preventDefault()} onClick={() => pick(item)}
        className="flex min-h-11 scroll-mb-44 scroll-mt-20 cursor-pointer items-center justify-between gap-2 rounded-lg px-3 py-2 hover:bg-surface-offset aria-selected:bg-primary-light lg:scroll-mb-4">
        <span className="min-w-0 [overflow-wrap:anywhere]">
          <strong>{item.name}</strong>
          <span className="block text-xs text-ink-muted">{item.detail}</span>
        </span>
        <ArrowRight size={17} aria-hidden className="shrink-0 text-ink-muted" />
      </li>)}
      {!matches.length && <li role="presentation" className="p-3 text-sm text-ink-muted">Nessun risultato. Prova con un altro nome.</li>}
    </ul>}
  </div>;
}

function withProduct(row: LineRow, item?: IngredientOption): LineRow {
  return {
    ...row, ingredientProductId: item?.id ?? '', unitSnapshot: item?.unit ?? 'g',
    unitPriceSnapshot: item?.unitPrice == null ? '' : String(item.unitPrice),
  };
}

const OrderLine = memo(function OrderLine({ row, position, details, products, onChange, onRemove }: {
  row: LineRow; position: number; details: boolean;
  products: { choices: IngredientOption[]; catalog: Map<string, IngredientOption>; supplierChosen: boolean };
  onChange: (key: number, field: keyof PrefillRow, value: string) => void;
  onRemove: (key: number) => void;
}) {
  const price = numberOf(row.unitPriceSnapshot);
  const formattedPrice = useMemo(() => price > 0 ? formatUnitPrice(price, row.unitSnapshot) : '', [price, row.unitSnapshot]);
  const qty = numberOf(row.quantity);
  const unit = UNIT_SHORT[row.unitSnapshot];
  // Su una proposta lunga, evita un catalogo intero per ogni riga finché
  // l'operatore non apre il menu. La selezione corrente è sempre nel DOM.
  const [browsing, setBrowsing] = useState(false);
  const current = products.catalog.get(row.ingredientProductId);
  const all = browsing || products.choices.length <= 100 || (!current && products.supplierChosen && position === 1);
  const options = useMemo(() => (all ? products.choices : current ? [current] : [])
    .map(item => <option key={item.id} value={item.id}>{item.name}</option>), [all, current, products]);
  return <li className="space-y-2 py-3 last:pb-0">
    <div className="grid grid-cols-[minmax(0,1fr)_auto_2.75rem] items-center gap-2 sm:grid-cols-[minmax(0,1fr)_8rem_6rem_2.75rem]">
      <select aria-label={`Ingrediente riga ${position}`} id={'order-item-' + row.key}
        className={cn(field, 'col-span-2 sm:col-span-1')} value={row.ingredientProductId}
        onFocus={() => setBrowsing(true)} onPointerDown={() => setBrowsing(true)} onBlur={() => setBrowsing(false)}
        onChange={event => onChange(row.key, 'ingredientProductId', event.target.value)}>
        <option value="">Ingrediente…</option>
        {options}
      </select>
      <div className="relative col-start-1 row-start-2 sm:col-start-auto sm:row-start-auto">
        <input id={quantityId(row.key)} type="number" step="0.0001" min="0" inputMode="decimal" placeholder="Qtà"
          aria-label={`Quantità riga ${position}`} value={row.quantity} className={cn(field, 'scroll-mb-44 scroll-mt-20 !pr-12 font-bold tnum lg:scroll-mb-4')}
          onChange={event => onChange(row.key, 'quantity', event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Enter') { event.preventDefault(); document.getElementById('order-product-search')?.focus(); }
          }} />
        {row.ingredientProductId && <span className="pointer-events-none absolute inset-y-0 right-2 flex items-center text-xs text-ink-muted">{unit}</span>}
      </div>
      <span className="col-span-2 text-right text-sm font-bold tnum [overflow-wrap:anywhere] sm:col-span-1">
        {row.ingredientProductId && price > 0 && qty > 0 ? euro.format(price * qty)
          : <span className="font-normal text-ink-muted">{row.ingredientProductId && !price ? 'Senza prezzo' : '—'}</span>}
      </span>
      <Button variant="ghost" size="sm" className="col-start-3 row-start-1 min-h-11 !px-0 hover:text-danger sm:col-start-auto sm:row-start-auto"
        aria-label={`Rimuovi riga ${position}`} onClick={() => onRemove(row.key)}>
        <Trash2 size={17} aria-hidden />
      </Button>
    </div>
    {details ? <div className="grid grid-cols-2 gap-3 rounded-lg bg-bg p-3 bigtext:grid-cols-1">
      <label className={label}>Unità
        <select aria-label={`Unità riga ${position}`} className={cn(field, 'font-normal')} value={row.unitSnapshot}
          onChange={event => onChange(row.key, 'unitSnapshot', event.target.value)}>
          {units.map(u => <option key={u} value={u}>{u}</option>)}
        </select>
      </label>
      <label className={label}>Prezzo in €/{unit}
        <input type="number" step="0.00000001" min="0" inputMode="decimal" aria-label={`Prezzo riga ${position}`}
          className={cn(field, 'font-normal tnum')} value={row.unitPriceSnapshot} placeholder="Facoltativo"
          onChange={event => onChange(row.key, 'unitPriceSnapshot', event.target.value)} />
      </label>
    </div> : row.ingredientProductId && price > 0 && (
      <p className="text-xs text-ink-muted tnum">{formattedPrice}</p>
    )}
  </li>;
});

export function NewOrderForm({ suppliers, catalogRows, initialReview = false, initialSupplierId, initialRows, initialNotes = '', prefillNote }: {
  suppliers: SupplierOption[];
  catalogRows: [id: string, name: string, sku: string | null, unit: UnitOfMeasure, price: number | null, supplierId: string | null][];
  initialReview?: boolean;
  initialSupplierId?: string;
  initialRows?: PrefillRow[];
  initialNotes?: string;
  prefillNote?: string;
}) {
  const [rows, setRows] = useState<LineRow[]>(() => initialRows?.length ? initialRows.map((r, key) => ({ ...r, key })) : [blank(0)]);
  const nextKey = useRef(rows.length);
  const editor = useRef<HTMLDivElement>(null);
  const [supplierId, setSupplierId] = useState(initialSupplierId ?? '');
  const [searchSupplier, setSearchSupplier] = useState(false);
  const [orderDate, setOrderDate] = useState(businessToday);
  const [expectedDate, setExpectedDate] = useState('');
  const [notes, setNotes] = useState(initialNotes);
  const [details, setDetails] = useState(false);
  const [reviewing, setReviewing] = useState(initialReview);
  const [error, setError] = useState('');
  const [state, formAction, pending] = useActionState(createOrderAction, IDLE_STATE);

  useEffect(() => {
    if (state.status === 'error') {
      setError(state.error);
      setReviewing(false);
    }
  }, [state]);
  useEffect(() => {
    if (error || reviewing) document.getElementById(error ? 'order-error' : 'order-review')?.focus();
  }, [error, reviewing]);

  // La risposta contiene una tupla per prodotto. Si costruisce l'indice una volta sola.
  const ingredients = useMemo(() => catalogRows.map(([id, name, sku, unit, unitPrice, supplierId]) =>
    ({ id, name, sku, unit, unitPrice, supplierId })), [catalogRows]);
  const supplierMap = useMemo(() => new Map(suppliers.map(s => [s.id, s])), [suppliers]);
  const catalog = useMemo(() => new Map(ingredients.map(i => [i.id, i])), [ingredients]);
  const supplier = supplierMap.get(supplierId);
  const connected = supplier?.channel === 'bakeryos';
  const supplierOptions = useMemo(() => suppliers.map(s => (
    <option key={s.id} value={s.id}>{s.email ? `${s.name} — ${s.email}` : s.name}</option>
  )), [suppliers]);
  const supplierSearch = useMemo(() => suppliers.map(s => ({
    id: s.id, name: s.name, detail: s.email || CHANNEL_COPY[s.channel].label,
    text: normalized(s.name + ' ' + (s.email ?? '')),
  })), [suppliers]);

  // Il fornitore orienta la ricerca, senza escludere gli altri prodotti del catalogo.
  const products = useMemo(() => {
    const own: IngredientOption[] = [];
    const others: IngredientOption[] = [];
    for (const i of ingredients) (supplierId && i.supplierId === supplierId ? own : others).push(i);
    const ordered = [...own, ...others];
    return {
      choices: ordered, catalog, supplierChosen: !!supplierId,
      search: ordered.map(i => {
        const name = i.supplierId ? supplierMap.get(i.supplierId)?.name : '';
        const detail = [UNIT_SHORT[i.unit], i.sku, name].filter(Boolean).join(' · ');
        return { id: i.id, name: i.name, text: normalized(i.name + ' ' + detail), detail };
      }),
    };
  }, [ingredients, supplierId, supplierMap, catalog]);

  const summary = useMemo(() => {
    const valid: LineRow[] = [];
    let total = 0, missing = 0, incomplete = 0, otherSupplier = 0;
    for (const row of rows) {
      const quantity = numberOf(row.quantity);
      if (!row.ingredientProductId || quantity <= 0) {
        if (row.ingredientProductId || row.quantity) incomplete++;
        continue;
      }
      valid.push(row);
      const price = numberOf(row.unitPriceSnapshot);
      if (price > 0) total += quantity * price;
      else missing++;
      const assigned = catalog.get(row.ingredientProductId)?.supplierId;
      if (supplierId && assigned && assigned !== supplierId) otherSupplier++;
    }
    return { valid, total, missing, incomplete, otherSupplier };
  }, [rows, catalog, supplierId]);

  const update = useCallback((key: number, field: keyof PrefillRow, value: string) => {
    setError('');
    setRows(previous => previous.map(row => {
      if (row.key !== key) return row;
      return field === 'ingredientProductId' ? withProduct(row, catalog.get(value)) : { ...row, [field]: value };
    }));
  }, [catalog]);
  const remove = useCallback((key: number) => {
    setError('');
    setRows(previous => previous.length === 1 ? [blank(key)] : previous.filter(row => row.key !== key));
  }, []);

  function addRow() {
    const key = nextKey.current++;
    setRows(previous => [...previous, blank(key)]);
    requestAnimationFrame(() => document.getElementById('order-item-' + key)?.focus());
  }

  function addProduct(id: string) {
    const item = catalog.get(id);
    if (!item) return;
    const existing = rows.find(row => row.ingredientProductId === id);
    if (existing) { focusQuantity(existing.key); return; }
    const empty = rows.find(row => !row.ingredientProductId && !row.quantity);
    const key = empty?.key ?? nextKey.current++;
    setError('');
    setRows(previous => empty ? previous.map(row => row.key === key ? withProduct(row, item) : row)
      : [...previous, withProduct(blank(key), item)]);
    focusQuantity(key);
  }

  function chooseSupplier(id: string) {
    setSupplierId(id);
    setError('');
    setSearchSupplier(false);
    if (searchSupplier) requestAnimationFrame(() => {
      (document.getElementById('order-product-search') ?? document.getElementById('order-new-supplierId'))?.focus();
    });
  }

  function review() {
    if (!supplier) return setError('Scegli un fornitore prima di continuare.');
    if (connected) return;
    if (!summary.valid.length) return setError('Aggiungi almeno una riga con ingrediente e quantità.');
    if (summary.valid.some(row => !catalog.has(row.ingredientProductId))) return setError('Verifica gli ingredienti che non sono più in catalogo.');
    if (!orderDate || rows.some(row => numberOf(row.unitPriceSnapshot) < 0)) {
      setDetails(true);
      return setError(!orderDate ? 'Indica la data dell’ordine.' : 'Il prezzo non può essere negativo.');
    }
    // I campi di composizione non appartengono al form finale. Controlla qui
    // anche la validità nativa di date, quantità e prezzi prima di smontarli.
    const invalid = editor.current?.querySelector<HTMLInputElement>('input:invalid');
    if (invalid) {
      setDetails(true);
      requestAnimationFrame(() => invalid.reportValidity());
      return;
    }
    setError('');
    setReviewing(true);
  }

  const { valid, missing, total, incomplete, otherSupplier } = summary;
  const amount = valid.length > missing ? euro.format(total) : '—';
  const amountLabel = missing ? (missing === valid.length ? 'Prezzi mancanti' : 'Totale parziale') : 'Totale stimato';
  const count = `${valid.length} ${valid.length === 1 ? 'riga' : 'righe'}`;
  const warnings = !!(missing || incomplete || otherSupplier) && (
    <div className="space-y-1 rounded-lg bg-warning-light p-3 text-sm text-warning-strong">
      {incomplete > 0 && <p>{incomplete === 1 ? 'Una riga incompleta sarà esclusa' : `${incomplete} righe incomplete saranno escluse`}. Per ogni riga servono ingrediente e quantità.</p>}
      {missing > 0 && <p>{missing === 1 ? 'Una riga senza prezzo' : `${missing} righe senza prezzo`}. Puoi creare la bozza e aggiungere i prezzi in seguito.</p>}
      {otherSupplier > 0 && <p>{otherSupplier === 1 ? 'Un prodotto è associato a un altro fornitore.' : `${otherSupplier} prodotti sono associati ad altri fornitori.`} Controlla prima di ordinare.</p>}
    </div>
  );

  const amountBlock = <div role="status" aria-atomic="true" className="min-w-0 [overflow-wrap:anywhere]">
    <p className="text-xs text-ink-muted">{amountLabel}</p>
    <p className="text-xl font-bold tnum lg:text-3xl">{amount}</p>
  </div>;

  return (
    <div className={cn('f0b-page mx-auto max-w-6xl space-y-4 px-3 py-3 sm:px-6 lg:px-8 lg:py-5',
      !connected && 'pb-28 lg:pb-6')}>
      <header>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <ButtonLink href="/orders" variant="ghost" className="min-h-11 !px-0">
            <ArrowLeft size={17} aria-hidden /> Ordini
          </ButtonLink>
          {!connected && <span className="text-sm text-ink-muted">{reviewing ? '2 di 2 · Verifica' : '1 di 2 · Composizione'}</span>}
        </div>
        <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">Nuovo ordine d’acquisto</h1>
      </header>

      {prefillNote && <div className="flex items-start gap-2 rounded-xl bg-primary-light p-3 text-sm">
        <ClipboardList size={18} aria-hidden className="mt-1 shrink-0" />
        <p className="min-w-0 [overflow-wrap:anywhere]"><strong>{initialReview ? 'Ripeti ultimo ordine' : 'Riordino'}</strong> · {prefillNote}</p>
      </div>}
      {error && <div role="alert" tabIndex={-1} id="order-error" className="flex scroll-mt-20 items-start gap-2 rounded-xl bg-danger-light p-3 text-danger">
        <AlertTriangle size={18} aria-hidden className="mt-1 shrink-0" /> {error}
      </div>}

      <div className={cn('grid grid-cols-1 items-start gap-4 lg:gap-6',
        !connected && 'lg:grid-cols-[minmax(0,1fr)_20rem]')}>
        {!reviewing ? <div ref={editor} className="min-w-0 space-y-4">
          <Card className="space-y-3 p-3 sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-x-3">
              <label htmlFor="order-new-supplierId" className="text-lg font-bold">Fornitore <span className="text-danger" aria-hidden>*</span></label>
              {!connected && <Button variant="ghost" size="sm" className="min-h-11 !px-1" aria-expanded={details}
                aria-controls="order-details" onClick={() => setDetails(open => !open)}>
                {details ? 'Nascondi dettagli' : 'Mostra dettagli'} <ChevronDown size={16} aria-hidden className={details ? 'rotate-180' : ''} />
              </Button>}
            </div>
            <div className="flex items-center gap-2">
              <select id="order-new-supplierId" name="supplierId" required value={supplierId} className={field}
                onChange={event => chooseSupplier(event.target.value)}>
                <option value="">Seleziona fornitore…</option>
                {supplierOptions}
              </select>
              {!!suppliers.length && <Button variant="secondary" className="size-11 shrink-0 !px-0" aria-expanded={searchSupplier}
                aria-label={searchSupplier ? 'Chiudi ricerca fornitori' : 'Cerca fornitore'}
                onClick={() => setSearchSupplier(open => !open)}>
                {searchSupplier ? <X size={18} aria-hidden /> : <Search size={18} aria-hidden />}
              </Button>}
            </div>
            {searchSupplier && <QuickFind id="order-supplier-search" label="Cerca per nome o email" options={supplierSearch} onPick={chooseSupplier} autoFocus />}
            {!suppliers.length && <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-ink-muted">
              Nessun fornitore in anagrafica.
              <ButtonLink href="/suppliers/new" className="min-h-11">Aggiungi fornitore</ButtonLink>
            </div>}
            {supplier && <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-muted">
              <SupplierChannelBadge channel={supplier.channel} /> {CHANNEL_COPY[supplier.channel].sub}
            </p>}
            {!connected && <div id="order-details" hidden={!details} className="space-y-3 border-t border-divider pt-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label htmlFor="order-new-orderDate" className={label}>Data ordine
                  <input id="order-new-orderDate" name="orderDate" type="date" required value={orderDate}
                    onChange={event => { setOrderDate(event.target.value); setError(''); }} className={cn(field, 'font-normal')} />
                </label>
                <label htmlFor="order-new-expectedDate" className={label}>Consegna prevista
                  <input id="order-new-expectedDate" name="expectedDate" type="date" value={expectedDate}
                    onChange={event => setExpectedDate(event.target.value)} className={cn(field, 'font-normal')} />
                </label>
              </div>
              <label htmlFor="order-new-notes" className={label}>Note <span className="font-normal text-ink-muted">(facoltative)</span>
                <textarea id="order-new-notes" name="notes" rows={2} maxLength={2000}
                  value={notes} onChange={event => setNotes(event.target.value)}
                  className={cn(field, '!h-auto resize-y py-2 font-normal')} />
              </label>
              <p className="text-xs text-ink-muted">Puoi modificare anche unità e prezzi nelle righe dei prodotti.</p>
            </div>}
          </Card>

          {connected ? <Card className="space-y-3 p-4 sm:p-5">
            <h2 className="flex items-center gap-2 text-lg font-bold"><Link2 size={19} aria-hidden /> Ordine condiviso</h2>
            <p className="[overflow-wrap:anywhere]"><strong>{supplier.name}</strong> è collegato a BakeryOS. Scegli i prodotti dal suo catalogo. Quando confermi l’ordine, il fornitore lo vede nella sua coda.</p>
            {supplier.connectionId ? <ButtonLink href={`/marketplace/orders/new?connection=${supplier.connectionId}`}
              variant="primary" size="lg" className="!h-auto min-h-11 !whitespace-normal py-2">
              Crea ordine condiviso <ArrowRight size={17} aria-hidden />
            </ButtonLink> : <p role="alert" className="text-warning-strong">Il collegamento al catalogo non è disponibile. Riprova tra poco.</p>}
          </Card> : <Card className="min-w-0 space-y-3 p-3 sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-x-2">
              <h2 className="text-lg font-bold">Prodotti</h2>
              <Button variant="secondary" size="sm" className="min-h-11" disabled={!ingredients.length} onClick={addRow}>
                <Plus size={17} aria-hidden /> Aggiungi riga
              </Button>
            </div>
            {ingredients.length ? <>
              <QuickFind id="order-product-search" label="Cerca e aggiungi un ingrediente" options={products.search} onPick={addProduct} />
              <div className="hidden grid-cols-[minmax(0,1fr)_8rem_6rem_2.75rem] gap-2 text-xs font-bold text-ink-muted sm:grid">
                <span>Ingrediente</span><span>Quantità</span><span className="text-right">Importo</span>
              </div>
              <ol className="divide-y divide-divider border-t border-divider">
                {rows.map((row, index) => <OrderLine key={row.key} row={row} position={index + 1} details={details}
                  products={products} onChange={update} onRemove={remove} />)}
              </ol>
              <p className="hidden text-xs text-ink-muted fine:block">Premi Invio sulla quantità per cercare il prossimo prodotto.</p>
            </> : <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-ink-muted">
              Nessun ingrediente disponibile per l’acquisto.
              <ButtonLink href="/ingredients/new" className="min-h-11">Aggiungi ingrediente</ButtonLink>
            </div>}
            {warnings}
          </Card>}
        </div> : <Card className="min-w-0 space-y-4 p-4 sm:p-5">
          <div>
            <h2 id="order-review" tabIndex={-1} className="scroll-mt-20 text-xl font-bold">Rivedi prima di creare la bozza</h2>
            <p className="mt-1 text-sm text-ink-muted">Dopo il salvataggio potrai inviare la bozza al fornitore.</p>
          </div>
          <div className="space-y-1 rounded-lg bg-surface-offset p-3 [overflow-wrap:anywhere]">
            <p className="font-bold">{supplier?.name}</p>
            {supplier?.email && <p className="text-sm text-ink-muted">{supplier.email}</p>}
            <p className="text-sm">Ordine del {formatDate(orderDate)}{expectedDate && ' · Consegna prevista il ' + formatDate(expectedDate)}</p>
            {notes.trim() && <p className="whitespace-pre-wrap text-sm text-ink-muted">{notes}</p>}
          </div>
          <ul className="divide-y divide-divider">
            {valid.map(row => {
              const price = numberOf(row.unitPriceSnapshot);
              const quantity = numberOf(row.quantity);
              return <li key={row.key} className="flex flex-wrap items-center justify-between gap-2 py-3">
                <div className="min-w-0 [overflow-wrap:anywhere]">
                  <p className="font-bold">{catalog.get(row.ingredientProductId)?.name}</p>
                  <p className="text-sm text-ink-muted tnum">{formatQuantityFull(quantity)}&nbsp;{UNIT_SHORT[row.unitSnapshot]}
                    {price > 0 && ' · ' + formatUnitPrice(price, row.unitSnapshot, { derived: false })}
                  </p>
                </div>
                <span className="font-bold tnum">{price > 0 ? euro.format(price * quantity) : 'Senza prezzo'}</span>
              </li>;
            })}
          </ul>
          {warnings}
        </Card>}

        {!connected && <aside className="min-w-0 lg:sticky lg:top-20">
          <Card className="space-y-4 p-4 max-lg:contents sm:p-5">
            <div className="hidden space-y-3 lg:block">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-lg font-bold">Riepilogo</h2>
                <span className="text-sm text-ink-muted tnum">{count}</span>
              </div>
              <div className="border-y border-divider py-3">{amountBlock}</div>
            </div>
            {/* Solo la verifica contiene un form. Invio nella composizione non crea né invia un ordine. */}
            {reviewing ? <form action={formAction} className="space-y-2">
              <input type="hidden" name="supplierId" value={supplierId} />
              <input type="hidden" name="orderDate" value={orderDate} />
              <input type="hidden" name="expectedDate" value={expectedDate} />
              <input type="hidden" name="notes" value={notes} />
              <input type="hidden" name="lineItems" value={JSON.stringify(valid.map(({ ingredientProductId, quantity, unitSnapshot, unitPriceSnapshot }) =>
                ({ ingredientProductId, quantity, unitSnapshot, unitPriceSnapshot })))} />
              <StickyActionBar fixedOnMobile className="!mt-0">
                <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0 flex-1 lg:hidden">{amountBlock}</div>
                  <SubmitButton pendingLabel="Creazione…" disabled={!supplier || !valid.length || pending}
                    className="min-h-12 rounded-lg bg-primary px-4 py-2 font-bold text-primary-fg hover:bg-primary-hover lg:w-full">
                    <Check size={18} aria-hidden /> Crea bozza
                  </SubmitButton>
                </div>
              </StickyActionBar>
              <Button fullWidth variant="secondary" className="min-h-11" disabled={pending}
                onClick={() => setReviewing(false)}>Torna a modificare</Button>
            </form> : <StickyActionBar fixedOnMobile className="!mt-0">
              <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                <div className="min-w-0 flex-1 lg:hidden">{amountBlock}</div>
                <Button size="lg" className="!h-auto min-h-12 !whitespace-normal py-2 lg:w-full" onClick={review}>
                  Rivedi ordine <ArrowRight size={17} aria-hidden />
                </Button>
              </div>
              <p className="mt-2 hidden text-xs text-ink-muted lg:block">Prima di creare la bozza puoi controllare le righe. Nessun invio automatico.</p>
            </StickyActionBar>}
          </Card>
        </aside>}
      </div>
      {!reviewing && <ButtonLink href="/orders" variant="ghost" className="min-h-11">Annulla</ButtonLink>}
    </div>
  );
}
