'use client';

import Link from 'next/link';
import { memo, useActionState, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Check, Copy, ExternalLink, FileText, Paperclip, Plus, Trash2, TriangleAlert, X } from 'lucide-react';
import { Button, ButtonLink } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { StickyActionBar } from '@/components/ui/StickyActionBar';
import { SubmitButton } from '@/components/ui/SubmitButton';
import { businessToday } from '@/lib/business-calendar';
import type { DocumentType } from '@/lib/database.types';
import { cn, formatDateShort, IDLE_STATE, UNIT_SHORT } from '@/lib/utils';
import { createDocumentAction } from '@/modules/documents/actions';
import { checkDocumentVat, vatIssueText } from '@/modules/fiscal/document-vat';
import { fromCents, normalizeVatRate, toCents, VAT_RATES } from '@/modules/fiscal/vat';
import { readDocumentOrder } from './order';

export interface DocLinePrefill {
  orderLineItemId: string | null;
  ingredientProductId: string | null;
  description: string;
  quantity: string;
  unit: string;
  unitPrice: string;
  vatRate?: string;
}

interface LineRow extends DocLinePrefill { key: number; copied: boolean }
type OrderOption = Omit<NonNullable<Awaited<ReturnType<typeof readDocumentOrder>>>, 'lines'>;

const field = 'block min-w-0 h-11 w-full rounded-lg border border-border bg-surface-2 px-2 text-base font-normal text-ink focus:border-focus';
const label = 'block min-w-0 space-y-1 text-sm font-bold';
const warning = 'rounded-lg bg-warning-light p-3 text-sm text-warning-strong';
const required = <span className="text-danger" aria-hidden>*</span>;
const money = new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR' });
const euros = (cents: number) => money.format(fromCents(cents));
const units = Object.keys(UNIT_SHORT);

function blank(key: number): LineRow {
  return { key, orderLineItemId: null, ingredientProductId: null,
    description: '', quantity: '', unit: 'kg', unitPrice: '', copied: false };
}

function copyRows(lines: DocLinePrefill[]): LineRow[] {
  return lines.map((row, key) => ({ ...row, key, copied: true }));
}

function lineCents(row: LineRow) {
  if (!row.unitPrice || !(Number(row.quantity) > 0) || Number(row.unitPrice) < 0) return null;
  const amount = Number(row.quantity) * Number(row.unitPrice);
  return Number.isFinite(amount) ? toCents(amount) : null;
}

const DocumentLine = memo(function DocumentLine({ row, position, checked, removable, onChange, onRemove }: {
  row: LineRow; position: number; checked: boolean; removable: boolean;
  onChange: (key: number, field: keyof DocLinePrefill, value: string) => void;
  onRemove: (key: number) => void;
}) {
  const amount = lineCents(row);
  return <li className="grid grid-cols-12 items-end gap-2 py-3 last:pb-0">
    <div className="col-span-12 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
      <div className="flex flex-wrap items-center gap-x-2">
        <strong className="tnum">Riga {position}</strong>
        {row.copied && <span className={cn('inline-flex items-center gap-1 text-xs', checked ? 'text-ink-muted' : 'text-warning-strong')}>
          {checked ? <Check size={15} aria-hidden /> : <Copy size={15} aria-hidden />}
          {checked ? 'Controllata' : 'Copiata dall’ordine'}
        </span>}
      </div>
      <div className="flex items-center gap-2">
        {amount !== null && <span className="text-sm font-bold tnum">{euros(amount)}</span>}
        {removable && <Button variant="ghost" size="sm" className="min-h-11 min-w-11 hover:text-danger"
          aria-label={`Rimuovi riga ${position}`} onClick={() => onRemove(row.key)}>
          <Trash2 size={17} aria-hidden />
        </Button>}
      </div>
    </div>
    <label className={cn(label, 'col-span-12 md:col-span-4')}>Descrizione {required}
      <input id={'document-row-' + row.key} aria-label={`Descrizione riga ${position}`} type="text"
        required maxLength={300} placeholder="Descrizione" value={row.description}
        onChange={event => onChange(row.key, 'description', event.target.value)}
        className={cn(field, 'scroll-mb-44 scroll-mt-20 lg:scroll-mb-4')} />
    </label>
    <label className={cn(label, 'col-span-6 md:col-span-2')}>Quantità {required}
      <input aria-label={`Quantità riga ${position}`} type="number" step="0.0001" min="0.0001" required
        inputMode="decimal" placeholder="Qtà" value={row.quantity}
        onChange={event => onChange(row.key, 'quantity', event.target.value)} className={cn(field, 'tnum')} />
    </label>
    <label className={cn(label, 'col-span-6 md:col-span-2')}>Unità
      <select aria-label={`Unità riga ${position}`} value={row.unit}
        onChange={event => onChange(row.key, 'unit', event.target.value)} className={field}>
        {units.map(unit => <option key={unit} value={unit}>{unit}</option>)}
      </select>
    </label>
    <label className={cn(label, 'col-span-6 md:col-span-2')}>Prezzo in €/{row.unit}
      <input aria-label={`Prezzo unitario riga ${position}`} type="number" step="any" min="0" inputMode="decimal"
        placeholder="€/u" value={row.unitPrice} onChange={event => onChange(row.key, 'unitPrice', event.target.value)}
        className={cn(field, 'tnum')} />
    </label>
    <label className={cn(label, 'col-span-6 md:col-span-2')}>IVA
      <select aria-label={`Aliquota IVA della riga ${position}`} value={row.vatRate ?? ''} data-testid="document-line-vat"
        onChange={event => onChange(row.key, 'vatRate', event.target.value)} className={field}>
        <option value="">—</option>
        {VAT_RATES.map(rate => <option key={rate} value={rate}>{rate}%</option>)}
      </select>
    </label>
  </li>;
});

const Totals = memo(function Totals({ rows, type, total }: { rows: LineRow[]; type: DocumentType; total: string }) {
  const fiscal = type === 'invoice' || type === 'credit_note';
  const lines = rows.map(row => ({ totalCents: lineCents(row), vatRate: normalizeVatRate(row.vatRate), vatNature: null }));
  const entered = total ? toCents(Number(total)) : null;
  const complete = lines.every(line => line.totalCents !== null);
  const sum = complete ? lines.reduce((acc, line) => acc + (line.totalCents ?? 0), 0) : null;
  const vat = fiscal && complete ? checkDocumentVat({ lines, summary: [], totalCents: entered }) : null;
  const tax = vat && vat.status !== 'incomplete' ? vat.summary.reduce((acc, line) => acc + line.taxCents, 0) : null;
  return <div className="space-y-2 text-sm tnum [overflow-wrap:anywhere]">
    <p className="flex flex-wrap justify-between gap-x-2"><span>Somma delle righe</span><strong>{sum === null ? '—' : euros(sum)}</strong></p>
    {fiscal && <p className="flex flex-wrap justify-between gap-x-2"><span>IVA sulle righe</span><strong>{tax === null ? '—' : euros(tax)}</strong></p>}
    {sum !== null && tax !== null && <p className="flex flex-wrap justify-between gap-x-2"><span>Totale calcolato</span><strong>{euros(sum + tax)}</strong></p>}
    <p className="flex flex-wrap justify-between gap-x-2 border-t border-divider pt-2 font-bold">
      <span>Totale documento</span><span>{entered === null ? 'Non indicato' : euros(entered)}</span>
    </p>
    {!complete && <p className="text-xs text-ink-muted">Per sommare le righe servono tutte le quantità e i prezzi.</p>}
    {vat?.status === 'incomplete' && <p className="text-xs text-ink-muted">Per calcolare l’IVA servono le aliquote di tutte le righe.</p>}
    {vat?.status === 'mismatch' && <p className={warning}>{vatIssueText(vat.issues[0])} Puoi comunque registrare il documento.</p>}
  </div>;
});

export function NewDocumentForm({ suppliers, orders, prefillOrderId, prefillSupplierId, prefillLines,
  backHref, orderUnavailable, listUnavailable, maxUploadBytes }: {
  suppliers: { id: string; name: string }[];
  orders: OrderOption[];
  prefillOrderId?: string;
  prefillSupplierId?: string;
  prefillLines?: DocLinePrefill[];
  backHref: string;
  orderUnavailable: boolean;
  listUnavailable: boolean;
  maxUploadBytes: number;
}) {
  const [state, formAction, saving] = useActionState(createDocumentAction, IDLE_STATE);
  const [type, setType] = useState<DocumentType>('invoice');
  const [number, setNumber] = useState('');
  const [date, setDate] = useState(businessToday);
  const [due, setDue] = useState('');
  const [total, setTotal] = useState('');
  const [notes, setNotes] = useState('');
  const [supplierId, setSupplier] = useState(prefillSupplierId ?? '');
  const [orderId, setOrder] = useState(prefillOrderId ?? '');
  const [loading, setLoading] = useState(false);
  const [orderError, setOrderError] = useState(orderUnavailable ? 'Non riesco ad aprire l’ordine indicato. Seleziona un ordine o compila le righe a mano.' : '');
  const [rows, setRows] = useState<LineRow[]>(() => prefillLines?.length ? copyRows(prefillLines) : [blank(0)]);
  const nextKey = useRef(rows.length);
  const [checked, setChecked] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [attempt, setAttempt] = useState('');
  const identity = JSON.stringify([supplierId, type, number, date]);
  const error = !saving && state.status === 'error' && attempt === identity ? state : null;
  const twinId = error?.fieldErrors?.sameAs?.[0];
  const fileError = file && (file.size === 0 || file.size > maxUploadBytes);
  const copied = useMemo(() => rows.filter(row => row.copied).length, [rows]);
  const linkedRows = useMemo(() => rows.some(row => row.orderLineItemId), [rows]);
  const options = useMemo(() => orders.filter(order => !supplierId || order.supplierId === supplierId), [orders, supplierId]);
  const order = options.find(o => o.id === orderId);
  const supplierOptions = useMemo(() => {
    const active = suppliers.map(s => <option key={s.id} value={s.id}>{s.name}</option>);
    if (supplierId && !suppliers.some(s => s.id === supplierId)) {
      const historical = orders.find(o => o.supplierId === supplierId);
      if (historical) active.unshift(<option key={supplierId} value={supplierId}>{historical.supplierName}</option>);
    }
    return active;
  }, [suppliers, orders, supplierId]);
  const orderOptions = useMemo(() => options.map(o => (
    <option key={o.id} value={o.id}>
      {!supplierId && o.supplierName + ' · '}{formatDateShort(o.orderDate)} · {o.lineItemsCount} {o.lineItemsCount === 1 ? 'riga' : 'righe'} · #{o.id.slice(0, 8)}
    </option>
  )), [options, supplierId]);

  useEffect(() => {
    if (error) document.getElementById('document-error')?.focus();
  }, [error]);

  const updateRow = useCallback((key: number, field: keyof DocLinePrefill, value: string) => {
    // Solo quantità, unità e prezzo sono una dichiarazione sui dati confrontati.
    const edits = field === 'quantity' || field === 'unit' || field === 'unitPrice';
    setRows(previous => previous.map(r => r.key === key ? { ...r, [field]: value, copied: edits ? false : r.copied } : r));
  }, []);
  const removeRow = useCallback((key: number) => setRows(previous => previous.filter(r => r.key !== key)), []);

  function addRow() {
    const key = nextKey.current++;
    setRows(previous => [...previous, blank(key)]);
    requestAnimationFrame(() => document.getElementById('document-row-' + key)?.focus());
  }

  async function loadRows(id: string) {
    setLoading(true);
    setOrderError('');
    try {
      const result = await readDocumentOrder(id);
      if (!result?.lines.length || result.supplierId !== orders.find(o => o.id === id)?.supplierId) {
        setOrderError('Non trovo righe per questo ordine. Controlla l’ordine oppure compila le righe a mano.');
        return;
      }
      setChecked(false);
      setRows(copyRows(result.lines));
      nextKey.current = result.lines.length;
    } catch {
      setOrderError('Non riesco a leggere le righe. Riprova o inseriscile a mano.');
    } finally { setLoading(false); }
  }

  function chooseOrder(id: string) {
    if (id === orderId) return;
    const source = orders.find(o => o.id === id);
    if (source) setSupplier(source.supplierId);
    setOrder(id);
    setOrderError('');
    setChecked(false);
    // Cambiare ordine conserva il lavoro, ma nessun ID del vecchio ordine deve
    // finire su quello nuovo. Le copie restano tali finché non vengono controllate.
    if (linkedRows) setRows(previous => previous.map(row => ({ ...row, orderLineItemId: null, ingredientProductId: null })));
    if (source && rows.length === 1 && rows[0].unit === 'kg' && !rows[0].description && !rows[0].quantity && !rows[0].unitPrice && !rows[0].vatRate) {
      void loadRows(source.id);
    }
  }

  function submit(form: FormData) {
    if (loading || saving || fileError) return;
    setAttempt(identity);
    form.set('ritorno', backHref);
    if (file) form.set('file', file);
    form.set('lines', JSON.stringify(rows.map(r => ({
      orderLineItemId: r.orderLineItemId ?? '', ingredientProductId: r.ingredientProductId ?? '',
      description: r.description, quantity: r.quantity, unit: r.unit, unitPrice: r.unitPrice,
      vatRate: r.vatRate ?? '', source: r.copied && !checked ? 'order_copy' : 'operator',
    }))));
    formAction(form);
  }

  return <div className="f0b-page mx-auto max-w-6xl space-y-4 px-3 pb-28 pt-3 sm:px-6 lg:px-8 lg:py-5">
    <header>
      <Link href={backHref} className="link inline-flex min-h-11 items-center gap-1">
        <ArrowLeft size={17} aria-hidden /> Documenti
      </Link>
      <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">Registra documento</h1>
      <p className="text-sm text-ink-muted">{linkedRows ? 'Confronta le righe copiate con il documento del fornitore.' : 'Seleziona un ordine per compilarne le righe oppure inseriscile a mano.'}</p>
    </header>

    <form action={submit} aria-busy={saving} className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_20rem] lg:gap-6"
      onKeyDown={event => {
        if (event.key !== 'Enter' || event.nativeEvent.isComposing || !(event.target instanceof HTMLInputElement)
          || !['text', 'number'].includes(event.target.type)) return;
        // Invio avanza sui campi, senza registrare per errore un documento incompleto.
        event.preventDefault();
        const fields = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('input:enabled, select:enabled, textarea:enabled'))
          .filter(el => el.getClientRects().length > 0);
        fields[fields.indexOf(event.target) + 1]?.focus();
      }}>
      <fieldset disabled={saving} className="min-w-0 space-y-4">
        <legend className="sr-only">Dati e righe del documento</legend>
        {error && <div role="alert" tabIndex={-1} id="document-error" data-testid="document-form-error"
          className="flex scroll-mt-20 items-start gap-2 rounded-xl bg-danger-light p-3 text-danger">
          <TriangleAlert size={18} aria-hidden className="mt-1 shrink-0" />
          <span className="[overflow-wrap:anywhere]">{error.error}</span>
        </div>}
        {twinId && <fieldset key={twinId} className="min-w-0 rounded-xl border border-border bg-surface-2 p-4" data-testid="document-twin-choice">
          <legend className="px-1 font-bold">Che cos’è questo documento?</legend>
          <Link href={`/documents/${twinId}`} target="_blank" rel="noopener noreferrer"
            className="link inline-flex min-h-11 items-center gap-1 text-sm">
            Apri quello già in archivio <ExternalLink size={16} aria-hidden />
          </Link>
          <p className="text-sm text-ink-muted">Se è lo stesso documento, puoi annullare la registrazione.</p>
          <label className="flex min-h-11 items-center gap-3 py-1 text-sm">
            <input type="radio" name="sameAs" value="correction" required className="size-5 shrink-0 accent-primary" />
            È una correzione di quel documento
          </label>
          <label className="flex min-h-11 items-center gap-3 py-1 text-sm">
            <input type="radio" name="sameAs" value="distinct" required className="size-5 shrink-0 accent-primary" />
            È un documento diverso con lo stesso numero
          </label>
        </fieldset>}

        <Card className="space-y-4 p-3 sm:p-5">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label htmlFor="document-supplierId" className={label}>Fornitore {required}
              <select id="document-supplierId" name="supplierId" required value={supplierId} disabled={loading}
                onChange={event => { setSupplier(event.target.value); chooseOrder(''); }} className={field}>
                <option value="">Seleziona…</option>
                {supplierOptions}
              </select>
            </label>
            <label htmlFor="document-purchaseOrderId" className={label}>Ordine collegato
              <select id="document-purchaseOrderId" name="purchaseOrderId" value={orderId} disabled={loading}
                onChange={event => chooseOrder(event.target.value)} className={field}>
                <option value="">Nessuno (lo associ dopo)</option>
                {orderOptions}
              </select>
            </label>
          </div>
          {!supplierOptions.length && <ButtonLink href="/suppliers/new" className="min-h-11">Aggiungi fornitore</ButtonLink>}
          {!orderId && orders.length >= 50 && <p className="text-xs text-ink-muted">
            Qui trovi i 50 ordini più recenti. Per un ordine precedente apri la sua scheda e scegli «Registra DDT / fattura».
          </p>}
          {listUnavailable && <p role="alert" className={warning}>Gli ordini recenti non sono disponibili. Puoi registrare il documento e collegarlo più tardi.</p>}
          {orderError && <p role="alert" className={warning}>{orderError}</p>}
          {loading && <p role="status" className="text-sm text-ink-muted">Carico le righe dell’ordine…</p>}
          {order && !linkedRows && !loading && <details key={order.id} className="rounded-lg bg-surface-offset px-3">
            <summary className="flex min-h-11 cursor-pointer items-center gap-2 font-bold">
              <Copy size={17} aria-hidden /> Usa le righe dell’ordine del {formatDateShort(order.orderDate)}
            </summary>
            <p className="text-sm">Le righe inserite verranno sostituite. I dati del documento e l’allegato restano invariati.</p>
            <Button className="my-2 min-h-11" variant="secondary" onClick={() => void loadRows(order.id)}>Sostituisci le righe</Button>
          </details>}

          <div className="grid grid-cols-2 items-end gap-3 border-t border-divider pt-4 sm:grid-cols-3 bigtext:grid-cols-1">
            <label htmlFor="document-documentType" className={cn(label, 'col-span-full sm:col-span-1')}>Tipo documento {required}
              <select id="document-documentType" name="documentType" required value={type} className={field}
                onChange={event => setType(event.target.value as DocumentType)}>
                <option value="delivery_note">DDT (documento di trasporto)</option>
                <option value="invoice">Fattura</option>
                <option value="order_confirmation">Conferma ordine</option>
                <option value="credit_note">Nota di credito</option>
              </select>
            </label>
            <label htmlFor="document-documentNumber" className={label}>Numero documento
              <input id="document-documentNumber" name="documentNumber" type="text" maxLength={100} placeholder="FT-2026/041"
                value={number} onChange={event => setNumber(event.target.value)} className={field} />
            </label>
            <label htmlFor="document-documentDate" className={label}>Data documento {required}
              <input id="document-documentDate" name="documentDate" type="date" required value={date}
                onChange={event => setDate(event.target.value)} className={field} />
            </label>
          </div>
          <div className="grid grid-cols-2 items-end gap-3 bigtext:grid-cols-1">
            <label htmlFor="document-totalAmount" className={label}>Totale documento (€)
              <input id="document-totalAmount" name="totalAmount" type="number" step="0.01" min="0" inputMode="decimal"
                placeholder="0,00" value={total} onChange={event => setTotal(event.target.value)} className={cn(field, 'tnum')} />
            </label>
            <label htmlFor="document-dueDate" className={label}>Scadenza pagamento
              <input id="document-dueDate" name="dueDate" type="date" value={due}
                onChange={event => setDue(event.target.value)} className={field} />
            </label>
          </div>
        </Card>

        <Card className="min-w-0 p-3 sm:p-5">
          <h2 className="mb-3 text-lg font-bold">Righe documento</h2>
          <fieldset disabled={loading} className="min-w-0">
            <legend className="sr-only">Contenuto del documento</legend>
            {(linkedRows || copied > 0) && <div className="space-y-1 rounded-lg bg-surface-offset p-3" data-testid="document-copied-lines" data-copied={copied}>
              <p className="text-sm">{linkedRows ? 'Righe precompilate dall’ordine.' : 'Le righe provengono dall’ordine precedente.'}
                {' '}Riporta quantità, unità e prezzi del documento.</p>
              {copied > 0 && <>
                <label className="flex min-h-11 items-center gap-3 py-1 text-sm font-bold">
                  <input type="checkbox" checked={checked} onChange={event => setChecked(event.target.checked)}
                    className="size-5 shrink-0 accent-primary" data-testid="document-lines-checked" />
                  Ho controllato le quantità e i prezzi sul documento
                </label>
                {!checked && <p className="text-xs text-ink-muted">Puoi registrare subito il documento. Le righe copiate resteranno da verificare.</p>}
              </>}
            </div>}
            <ol className="divide-y divide-divider">
              {rows.map((row, i) => <DocumentLine key={row.key} row={row} position={i + 1}
                checked={checked && row.copied} removable={rows.length > 1} onChange={updateRow} onRemove={removeRow} />)}
            </ol>
            <Button variant="secondary" className="mt-3 min-h-11 w-full sm:w-auto" onClick={addRow}>
              <Plus size={17} aria-hidden /> Aggiungi riga
            </Button>
          </fieldset>
        </Card>

        <Card className="space-y-3 p-3 sm:p-5">
          <h2 className="flex items-center gap-2 text-lg font-bold"><Paperclip size={18} aria-hidden /> Allegato e note</h2>
          <div>
            <label htmlFor="document-file" className="text-sm font-bold">File documento</label>
            <p id="file-help" className="text-xs text-ink-muted">Facoltativo. PDF, JPEG, PNG o WebP fino a 10 MB.</p>
            <input ref={fileInput} id="document-file" name="file" type="file" accept=".pdf,image/jpeg,image/png,image/webp"
              aria-describedby="file-help" className={cn('mt-2 w-full min-w-0 text-sm text-ink-muted file:mr-3 file:min-h-11 file:rounded-lg file:border file:border-border file:bg-surface-offset file:px-3 file:font-bold file:text-ink', file && 'hidden')}
              onChange={event => setFile(event.target.files?.[0] ?? null)} />
            {file && <div className="mt-2 flex items-center gap-2 rounded-lg bg-surface-offset px-3">
              <FileText size={17} aria-hidden className="shrink-0" />
              <span className="min-w-0 flex-1 text-sm [overflow-wrap:anywhere]">{file.name}</span>
              <Button variant="ghost" aria-label="Rimuovi allegato" className="min-h-11 min-w-11 !px-0"
                onClick={() => { if (fileInput.current) fileInput.current.value = ''; setFile(null); }}>
                <X size={17} aria-hidden />
              </Button>
            </div>}
            {fileError && <p role="alert" className="mt-2 text-sm text-danger">Il file è vuoto o supera 10 MB. Rimuovilo e scegli un altro file.</p>}
          </div>
          <label htmlFor="document-notes" className={label}>Note
            <textarea id="document-notes" name="notes" rows={2} maxLength={2000} value={notes}
              onChange={event => setNotes(event.target.value)} className={cn(field, '!h-auto resize-y py-2')} />
          </label>
        </Card>
      </fieldset>

      <aside className="min-w-0 lg:sticky lg:top-20">
        <Card className="space-y-3 p-4 sm:p-5">
          <h2 className="text-lg font-bold">Riepilogo</h2>
          <Totals rows={rows} type={type} total={total} />
          <p className="text-xs text-ink-muted">{orderId ? 'Dopo la registrazione vedrai il confronto con l’ordine.' : 'Puoi collegare un ordine anche dopo la registrazione.'}</p>
          <StickyActionBar fixedOnMobile>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm font-bold tnum lg:hidden">{rows.length} {rows.length === 1 ? 'riga' : 'righe'}</span>
              <SubmitButton disabled={saving || loading || !!fileError || !supplierOptions.length} pendingLabel="Registrazione…"
                className="min-h-12 rounded-lg bg-primary px-4 py-2 font-bold text-primary-fg hover:bg-primary-hover lg:w-full">
                <Check size={18} aria-hidden /> Registra e verifica
              </SubmitButton>
            </div>
          </StickyActionBar>
          {!saving && <ButtonLink href={backHref} variant="ghost" fullWidth className="min-h-11">Annulla</ButtonLink>}
        </Card>
      </aside>
    </form>
  </div>;
}
