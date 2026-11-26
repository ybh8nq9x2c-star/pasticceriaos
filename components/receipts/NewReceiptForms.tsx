'use client';

// =============================================================================
// Wizard "Nuovo ricevimento" (V2 capture-first), mai bloccante:
//   <CaptureEntries>       — Scatta DDT / Carica PDF / Scansiona lotto (+ Scegli file)
//   <AttachDocumentForm>   — allega o riallega il DDT a un ricevimento esistente
//   <NewReceiptForm>       — ricevimento libero o da ordine con N° DDT e note
// Stesse server actions per bakery e supplier (prop `mode`).
// =============================================================================

import { useMemo, useRef, useState, useActionState } from 'react';
import { useFormStatus } from 'react-dom';
import { Camera, FileUp, ImageUp, PackagePlus, ScanLine } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Input, Select, Textarea } from '@/components/ui/Input';
import {
  acquireDocumentAction,
  attachReceiptDocumentAction,
  createReceiptAction,
} from '@/modules/goods-receipts/actions';
import type { ReceivableOrder, SupplierOption } from '@/modules/goods-receipts/service';
import type { ReceiptMode } from '@/modules/goods-receipts/types';
import { IDLE_STATE, cn } from '@/lib/utils';

function SubmitButton({ children, icon }: { children: React.ReactNode; icon: React.ReactNode }) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" loading={pending} fullWidth>
      {icon}
      {children}
    </Button>
  );
}

function SupplierSelect({
  suppliers,
  value,
  onChange,
  hint,
}: {
  suppliers: SupplierOption[];
  value: string;
  onChange: (v: string) => void;
  hint?: string;
}) {
  return (
    <Select
      label="Fornitore"
      name="supplierId"
      value={value}
      onChange={(e) => onChange(e.target.value)}
      hint={hint}
    >
      <option value="">— Non specificato —</option>
      {suppliers.map((s) => (
        <option key={s.id} value={s.id}>
          {s.name}
          {s.type === 'bakeryos_connected' ? ' · connesso BakeryOs' : ''}
        </option>
      ))}
    </Select>
  );
}

// ─────────────────────────────────────────────────────────────────────────────

/**
 * V2 — CAPTURE-FIRST: tre ingressi alla STESSA bozza durevole.
 *   «Scatta DDT»     foto dalla fotocamera (capture=environment), archiviata
 *                    come documento del ricevimento; niente lettura automatica;
 *   «Carica PDF»     PDF con testo → righe lette (sulle righe dell'ordine, se c'è);
 *   «Scansiona lotto» apre la bozza con lo scanner GS1.
 * Più «Scegli file» per una foto o un PDF già sul telefono. Il file parte appena
 * scelto (niente bottone in più). Nessun movimento di magazzino qui.
 */
export function CaptureEntries({
  mode,
  suppliers = [],
  orders = [],
  initialOrderId,
  compact = false,
}: {
  mode: ReceiptMode;
  suppliers?: SupplierOption[];
  orders?: ReceivableOrder[];
  initialOrderId?: string;
  /** Lista ricevimenti: solo i tre ingressi, senza scelta di ordine/fornitore. */
  compact?: boolean;
}) {
  const [state, acquireAction, acquiring] = useActionState(acquireDocumentAction, IDLE_STATE);
  const [scanState, createAction, creating] = useActionState(createReceiptAction, IDLE_STATE);
  const [supplierId, setSupplierId] = useState(
    () => orders.find((o) => o.id === initialOrderId)?.supplierId ?? '',
  );
  const [orderId, setOrderId] = useState(initialOrderId ?? '');
  const anyKindRef = useRef<HTMLInputElement>(null);
  const filteredOrders = useMemo(
    () => (supplierId ? orders.filter((o) => o.supplierId === supplierId) : orders),
    [orders, supplierId],
  );
  const busy = acquiring || creating;
  const error = state.status === 'error' ? state.error : scanState.status === 'error' ? scanState.error : null;

  const hidden = (
    <>
      <input type="hidden" name="mode" value={mode} />
      <input type="hidden" name="supplierId" value={supplierId} />
      <input type="hidden" name="purchaseOrderId" value={orderId} />
    </>
  );
  const submitOnPick = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.currentTarget.files?.length) e.currentTarget.form?.requestSubmit();
  };
  const tile =
    'flex min-h-[72px] w-full cursor-pointer items-center gap-3 rounded-lg border border-border bg-surface-2 px-4 py-3 text-left shadow-sm transition-colors hover:border-primary-soft hover:bg-primary-light/40 focus-within:ring-2 focus-within:ring-primary';

  return (
    <section
      aria-label="Acquisisci il DDT"
      className={cn(!compact && 'bg-surface-2 rounded-lg border border-border shadow-sm p-4 sm:p-5')}
    >
      {!compact && (
        <>
          <h2 className="flex items-center gap-2 text-md font-semibold text-ink mb-1">
            <Camera size={16} aria-hidden="true" className="text-ink-muted" />
            Parti dal documento o dal collo
          </h2>
          <p className="text-sm text-ink-muted mb-4">
            Tre modi, una sola bozza: il ricevimento si salva subito e lo riprendi da Oggi.
            Il magazzino cambia solo quando confermi.
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-4">
            <SupplierSelect
              suppliers={suppliers}
              value={supplierId}
              onChange={(v) => {
                setSupplierId(v);
                setOrderId('');
              }}
            />
            <Select
              label="Ordine (opz.)"
              value={orderId}
              onChange={(e) => {
                setOrderId(e.target.value);
                const order = orders.find((o) => o.id === e.target.value);
                if (order?.supplierId) setSupplierId(order.supplierId);
              }}
              hint={orderId ? "Le righe attese arrivano dall'ordine." : 'Senza ordine la bozza parte vuota o dal PDF.'}
            >
              <option value="">— Nessun ordine —</option>
              {filteredOrders.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.supplierName} · {o.orderDate} · {o.linesCount} righe
                </option>
              ))}
            </Select>
          </div>
        </>
      )}

      {error && (
        <p role="alert" className="mb-3 rounded-md bg-danger-light px-3 py-2 text-sm text-danger">
          {error}
        </p>
      )}
      {busy && (
        <p role="status" className="mb-3 rounded-md bg-info-light px-3 py-2 text-sm text-info-strong">
          {creating ? 'Apro la bozza…' : 'Acquisisco il documento…'}
        </p>
      )}

      <div className={cn('grid gap-3', compact ? 'grid-cols-1 sm:grid-cols-3' : 'grid-cols-1 sm:grid-cols-3')}>
        <form action={acquireAction}>
          {hidden}
          <input type="hidden" name="kind" value="photo" />
          <label className={cn(tile, busy && 'pointer-events-none opacity-60')}>
            <Camera size={22} aria-hidden="true" className="shrink-0 text-primary" />
            <span className="min-w-0">
              <span className="block text-sm font-semibold text-ink">Scatta DDT</span>
              <span className="block text-xs text-ink-muted">Foto del documento, archiviata sul ricevimento</span>
            </span>
            <input
              type="file"
              name="file"
              accept="image/*"
              capture="environment"
              className="sr-only"
              disabled={busy}
              onChange={submitOnPick}
              aria-label="Scatta DDT"
            />
          </label>
        </form>

        <form action={acquireAction}>
          {hidden}
          <input type="hidden" name="kind" value="pdf" />
          <label className={cn(tile, busy && 'pointer-events-none opacity-60')}>
            <FileUp size={22} aria-hidden="true" className="shrink-0 text-primary" />
            <span className="min-w-0">
              <span className="block text-sm font-semibold text-ink">Carica PDF</span>
              <span className="block text-xs text-ink-muted">Le righe si leggono se il PDF ha testo</span>
            </span>
            <input
              type="file"
              name="file"
              accept="application/pdf"
              className="sr-only"
              disabled={busy}
              onChange={submitOnPick}
              aria-label="Carica PDF"
            />
          </label>
        </form>

        <form action={createAction}>
          {hidden}
          <button type="submit" disabled={busy} className={cn(tile, busy && 'opacity-60')}>
            <ScanLine size={22} aria-hidden="true" className="shrink-0 text-primary" />
            <span className="min-w-0">
              <span className="block text-sm font-semibold text-ink">Scansiona lotto</span>
              <span className="block text-xs text-ink-muted">Apre la bozza con lo scanner GS1</span>
            </span>
          </button>
        </form>
      </div>

      <form action={acquireAction} className="mt-2">
        {hidden}
        <input ref={anyKindRef} type="hidden" name="kind" value="photo" />
        <label className="inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 text-sm font-semibold text-primary hover:underline">
          <ImageUp size={15} aria-hidden="true" />
          Scegli file (foto o PDF già sul telefono)
          <input
            type="file"
            name="file"
            accept="image/jpeg,image/png,image/webp,application/pdf"
            className="sr-only"
            disabled={busy}
            onChange={(e) => {
              const f = e.currentTarget.files?.[0];
              if (anyKindRef.current) anyKindRef.current.value = f?.type === 'application/pdf' ? 'pdf' : 'photo';
              submitOnPick(e);
            }}
            aria-label="Scegli file"
          />
        </label>
      </form>
    </section>
  );
}

/**
 * V2 — allega (o riallega) il file del DDT a un ricevimento esistente:
 * «Scatta DDT» o «Scegli file». Usato quando l'archiviazione è fallita o
 * quando la bozza è nata da ordine/scanner senza documento.
 */
export function AttachDocumentForm({
  receiptId,
  mode,
  retry = false,
}: {
  receiptId: string;
  mode: ReceiptMode;
  retry?: boolean;
}) {
  const [state, action, pending] = useActionState(attachReceiptDocumentAction, IDLE_STATE);
  const submitOnPick = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.currentTarget.files?.length) e.currentTarget.form?.requestSubmit();
  };
  const btn =
    'inline-flex min-h-[44px] cursor-pointer items-center gap-1.5 rounded-md border border-border bg-surface-2 px-3 text-sm font-semibold text-ink hover:bg-surface-offset focus-within:ring-2 focus-within:ring-primary';
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        <form action={action}>
          <input type="hidden" name="mode" value={mode} />
          <input type="hidden" name="receiptId" value={receiptId} />
          <label className={cn(btn, pending && 'pointer-events-none opacity-60')}>
            <Camera size={15} aria-hidden="true" /> {retry ? 'Riallega: scatta DDT' : 'Scatta DDT'}
            <input type="file" name="file" accept="image/*" capture="environment" className="sr-only" disabled={pending} onChange={submitOnPick} />
          </label>
        </form>
        <form action={action}>
          <input type="hidden" name="mode" value={mode} />
          <input type="hidden" name="receiptId" value={receiptId} />
          <label className={cn(btn, pending && 'pointer-events-none opacity-60')}>
            <ImageUp size={15} aria-hidden="true" /> {retry ? 'Riallega il file' : 'Scegli file'}
            <input
              type="file"
              name="file"
              accept="image/jpeg,image/png,image/webp,application/pdf"
              className="sr-only"
              disabled={pending}
              onChange={submitOnPick}
            />
          </label>
        </form>
      </div>
      {pending && <p role="status" className="text-xs text-ink-muted">Archiviazione in corso…</p>}
      {state.status === 'error' && (
        <p role="alert" className="text-xs text-danger">
          Archiviazione non riuscita: {state.error} Il ricevimento resta salvato; riprova.
        </p>
      )}
      {state.status === 'success' && <p role="status" className="text-xs text-success-strong">{state.message}</p>}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────

export function NewReceiptForm({
  mode,
  suppliers,
  orders,
  initialOrderId,
}: {
  mode: ReceiptMode;
  suppliers: SupplierOption[];
  orders: ReceivableOrder[];
  initialOrderId?: string;
}) {
  const [state, formAction] = useActionState(createReceiptAction, IDLE_STATE);
  // Precompilazione da deep-link ordine: ordine + fornitore già selezionati.
  const [supplierId, setSupplierId] = useState(
    () => orders.find((o) => o.id === initialOrderId)?.supplierId ?? '',
  );
  const [orderId, setOrderId] = useState(initialOrderId ?? '');

  const filteredOrders = useMemo(
    () => (supplierId ? orders.filter((o) => o.supplierId === supplierId) : orders),
    [orders, supplierId],
  );

  return (
    <section className="bg-surface-2 rounded-lg border border-border shadow-sm p-4 sm:p-5">
      <h2 className="flex items-center gap-2 text-md font-semibold text-ink mb-1">
        <PackagePlus size={16} aria-hidden="true" className="text-ink-muted" />
        Nuovo ricevimento
      </h2>
      <p className="text-sm text-ink-muted mb-4">
        Collega un ordine aperto per un ricevimento atteso, oppure parti da zero
        e registra la merce con lo scanner.
      </p>

      <form action={formAction} className="space-y-4">
        <input type="hidden" name="mode" value={mode} />
        {state.status === 'error' && (
          <p role="alert" className="rounded-md bg-danger-light px-3 py-2 text-sm text-danger">
            {state.error}
          </p>
        )}

        <SupplierSelect
          suppliers={suppliers}
          value={supplierId}
          onChange={(v) => {
            setSupplierId(v);
            setOrderId('');
          }}
        />

        <Select
          label="Ordine da ricevere"
          name="purchaseOrderId"
          value={orderId}
          onChange={(e) => {
            setOrderId(e.target.value);
            const order = orders.find((o) => o.id === e.target.value);
            if (order?.supplierId) setSupplierId(order.supplierId);
          }}
          hint={
            filteredOrders.length === 0
              ? 'Nessun ordine aperto da collegare: il ricevimento sarà libero.'
              : 'Le righe attese vengono precompilate dall\'ordine.'
          }
        >
          <option value="">— Ricevimento libero (senza ordine) —</option>
          {filteredOrders.map((o) => (
            <option key={o.id} value={o.id}>
              {o.supplierName} · {o.orderDate} · {o.linesCount} righe ({o.status === 'sent' ? 'inviato' : 'confermato'})
            </option>
          ))}
        </Select>

        <div className="grid grid-cols-2 gap-3">
          <Input label="N° DDT (opz.)" name="ddtNumber" placeholder="es. 142/2026" />
          <Input label="Data DDT (opz.)" name="ddtDate" type="date" />
        </div>

        <Textarea label="Note (opz.)" name="notes" rows={2} maxLength={2000} />

        <SubmitButton icon={<PackagePlus size={16} aria-hidden="true" />}>
          Crea ricevimento
        </SubmitButton>
      </form>
    </section>
  );
}
