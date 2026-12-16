'use client';

import Link from 'next/link';
import { memo, useEffect, useRef, useState, useTransition } from 'react';
import { ArrowRight, CheckCircle2, ChevronRight, FileCheck2, FileUp, Search, TriangleAlert } from 'lucide-react';
import { Badge } from '@/components/ui/Badge';
import { Button, ButtonLink } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { LinkPending } from '@/components/ui/LinkPending';
import { documentDetailHref } from '@/lib/documents-links';
import { normalizeSearch } from '@/lib/supabase/paging';
import { cn } from '@/lib/utils';
import type { EInvoiceImportOutcome, EInvoicePreviewBody } from '@/modules/documents/einvoice';
import { DOCUMENT_TYPE_LABELS } from '@/modules/documents/types';
import { vatKeyLabel } from '@/modules/fiscal/document-vat';
import {
  importEInvoiceAction, previewEInvoiceAction,
  type EInvoiceImportState, type EInvoicePreviewState,
} from './actions';

const fieldClass = 'block min-h-11 w-full min-w-0 rounded-lg border border-border bg-surface-2 px-3 py-2 text-base text-ink focus:border-focus focus:ring-2 focus:ring-focus-ring disabled:opacity-50';
const actionClass = 'relative !h-auto min-h-11 max-w-full !whitespace-normal py-2 text-center';
const numbers = new Intl.NumberFormat('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function fileData(file: File) {
  const fd = new FormData();
  fd.set('file', file);
  return fd;
}

function Failure({ message, id }: { message: string; id: string }) {
  return (
    <p role="alert" data-testid={id} className="flex items-start gap-2 rounded-lg bg-danger-light p-3 text-sm text-danger [overflow-wrap:anywhere]">
      <TriangleAlert size={18} aria-hidden="true" className="mt-1 shrink-0" />
      {message}
    </p>
  );
}

const InvoiceBody = memo(function InvoiceBody({ body: b, originalSupplier }: {
  body: EInvoicePreviewBody; originalSupplier: string | null;
}) {
  // Un documento escluso può essere in valuta estera. L'anteprima non ne espone il codice valuta.
  const amount = (v: number) => numbers.format(v) + (b.blocked ? '' : ' €');
  const ok = b.vatStatus === 'ok';
  return (
    <article className="min-w-0 space-y-3 p-3 sm:p-4" data-testid="einvoice-body" data-vat={b.vatStatus}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <div className="min-w-0">
          <h3 className="font-bold [overflow-wrap:anywhere]">{b.docTypeLabel} n. {b.number}</h3>
          <p className="tnum text-xs text-ink-muted">
            <time dateTime={b.date}>{b.date.split('-').reverse().join('/')}</time>
            {' · '}{b.linesCount} {b.linesCount === 1 ? 'riga' : 'righe'}
          </p>
        </div>
        <p className="min-w-0 text-xs text-ink-muted">
          Totale {b.total === null ? 'non indicato' : <strong className="tnum text-xl text-ink [overflow-wrap:anywhere]">{amount(b.total)}</strong>}
        </p>
      </div>
      {b.blocked && (
        <p className="rounded-lg bg-warning-light p-3 text-sm text-warning-strong" data-testid="einvoice-blocked">
          <strong>Escluso dall’importazione.</strong> {b.blocked} Gli importi sono nella valuta del file.
        </p>
      )}
      {b.twin === 'same_file' && <p className="rounded-lg bg-surface-offset p-3 text-sm" data-testid="einvoice-twin">
        <strong>Già in archivio.</strong> Questo documento è già stato importato dallo stesso file.
      </p>}
      {b.twin === 'same_identity' && <p className="rounded-lg bg-warning-light p-3 text-sm text-warning-strong" data-testid="einvoice-twin">
        Esiste già un documento con lo stesso numero e la stessa data{originalSupplier && ' per ' + originalSupplier}.
        {!b.blocked && ' Se confermi lo stesso fornitore, l’XML lo sostituisce nel riepilogo IVA.'}
      </p>}
      <div className="overflow-x-auto">
        <table className="w-full text-right text-sm" data-testid="einvoice-summary">
          <caption className="sr-only">Riepilogo IVA del documento n. {b.number}</caption>
          <thead className="text-xs text-ink-muted">
            <tr>
              <th scope="col" className="py-1 text-left">IVA</th>
              <th scope="col" className="py-1 pl-2">Imponibile</th>
              <th scope="col" className="py-1 pl-2">Imposta</th>
            </tr>
          </thead>
          <tbody className="tnum">
            {b.summary.map((s, index) => (
              <tr key={index} className="border-t border-divider">
                <th scope="row" className="py-1 text-left font-normal">{vatKeyLabel(s.vatRate, s.vatNature)}</th>
                <td className="whitespace-nowrap py-1 pl-2">{amount(s.taxable)}</td>
                <td className="whitespace-nowrap py-1 pl-2">{amount(s.tax)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className={cn('flex items-start gap-2 text-sm', ok ? 'text-success-strong' : 'font-bold text-warning-strong')} data-testid="einvoice-vat-check">
        {ok ? <CheckCircle2 size={17} aria-hidden="true" className="mt-1 shrink-0" /> : <TriangleAlert size={17} aria-hidden="true" className="mt-1 shrink-0" />}
        {b.vatHeadline}
      </p>
      {b.vatIssues.length > 0 && (
        <ul className="list-disc space-y-1 pl-5 text-xs">{b.vatIssues.map((issue, i) => <li key={i}>{issue}</li>)}</ul>
      )}
    </article>
  );
});

function ImportResult({ outcome: o, backHref, reset }: { outcome: EInvoiceImportOutcome; backHref: string; reset: () => void }) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => { heading.current?.focus(); }, []);
  return (
    <Card as="section" data-testid="einvoice-done" aria-live="polite" className="space-y-3 p-4 [overflow-wrap:anywhere] sm:p-5">
      <h2 ref={heading} tabIndex={-1} className="flex scroll-mt-24 items-center gap-2 text-lg font-bold">
        <CheckCircle2 size={21} aria-hidden="true" className="shrink-0 text-success-strong" />
        Importazione completata
      </h2>
      <ul className="divide-y divide-divider border-y border-divider text-sm">
        {o.documents.map(d => (
          <li key={d.documentId} data-testid="einvoice-done-document" data-result={d.result} data-vat={d.vatStatus}
            className="flex flex-wrap items-center justify-between gap-x-3 py-2">
            <div className="min-w-0 grow basis-60">
              <strong>{DOCUMENT_TYPE_LABELS[d.documentType]} n. {d.number}</strong>
              <p>{d.result === 'imported' ? 'Importata.' : d.result === 'correction'
                ? 'Importata come correzione. Nel riepilogo IVA conta solo questa versione.'
                : 'Già in archivio. Il documento è rimasto invariato.'}</p>
              {d.vatStatus !== 'ok' && <p className="font-semibold text-warning-strong">Controlla l’IVA nel documento.</p>}
            </div>
            <Link href={documentDetailHref(d.documentId, backHref)} prefetch={false}
              className="link relative inline-flex min-h-11 items-center gap-1" aria-label={'Apri documento n. ' + d.number}>
              Apri <ChevronRight size={17} aria-hidden="true" /><LinkPending />
            </Link>
          </li>
        ))}
        {o.skipped.map((s, i) => <li key={i} className="py-2 text-warning-strong">Documento n. {s.number} escluso. {s.reason}</li>)}
      </ul>
      <div className="space-y-1 text-xs text-ink-muted">
        {o.supplierVatSaved && <p>Partita IVA salvata nella scheda del fornitore.</p>}
        {o.ingredientRatesSet > 0 && <p>Aliquota IVA d’acquisto copiata dalla fattura per {o.ingredientRatesSet} {o.ingredientRatesSet === 1 ? 'ingrediente senza aliquota' : 'ingredienti senza aliquota'}.</p>}
        {o.signed && <p>Contenuto estratto dal file P7M. Firma non verificata.</p>}
        <p>BakeryOS ha salvato solo i dati. Il file originale resta nel cassetto fiscale.</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <ButtonLink href={backHref} prefetch={false} variant="primary" className={actionClass}>
          Torna ai documenti<LinkPending />
        </ButtonLink>
        <Button variant="secondary" className={actionClass} onClick={reset}>
          <FileUp size={17} aria-hidden="true" />Importa un altro file
        </Button>
      </div>
    </Card>
  );
}

export function EInvoiceImport({ backHref, maxBytes }: { backHref: string; maxBytes: number }) {
  const fileInput = useRef<HTMLInputElement>(null);
  const previewHeading = useRef<HTMLHeadingElement>(null);
  const selection = useRef(0);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<EInvoicePreviewState>({ status: 'idle' });
  const [result, setResult] = useState<EInvoiceImportState>({ status: 'idle' });
  const [supplierId, setSupplierId] = useState('');
  const [search, setSearch] = useState('');
  const [dragging, setDragging] = useState(false);
  const [pending, start] = useTransition();
  const busy = pending;
  const maxMB = maxBytes / 1024 / 1024;

  function choose(files: FileList | null) {
    if (busy) return;
    selection.current++;
    const picked = files?.[0] ?? null;
    const error = files && files.length > 1 ? 'Scegli un solo file alla volta.'
      : picked && !picked.size ? 'Il file è vuoto. Scegli un altro file.'
      : picked && picked.size > maxBytes ? 'Il file supera il limite di ' + maxMB + ' MB. Scegli un file più piccolo.' : null;
    setFile(error ? null : picked);
    setPreview(error ? { status: 'error', error } : { status: 'idle' });
    setSupplierId('');
    setSearch('');
    setResult({ status: 'idle' });
  }

  function read() {
    if (!file || busy) return;
    const reading = selection.current;
    start(async () => {
      try {
        const next = await previewEInvoiceAction(fileData(file));
        if (reading !== selection.current) return;
        setPreview(next);
        if (next.status === 'preview') {
          const match = next.preview.supplierMatch;
          setSupplierId(match?.id ?? '');
        }
      } catch {
        if (reading === selection.current) setPreview({ status: 'error', error: 'Lettura interrotta. Controlla la connessione e riprova.' });
      }
    });
  }

  const p = preview.status === 'preview' ? preview.preview : null;
  useEffect(() => { if (p) previewHeading.current?.focus(); }, [p]);
  const suppliers = preview.status === 'preview' ? preview.suppliers : [];
  const needle = normalizeSearch(search);
  const options = needle ? suppliers.filter(s => normalizeSearch(s.name).includes(needle)) : suppliers;
  const importable = p?.bodies.filter(b => !b.blocked && b.twin !== 'same_file') ?? [];
  const canImport = importable.length > 0 && options.some(s => s.id === supplierId);

  function confirm() {
    if (!file || !p || !canImport || busy) return;
    start(async () => {
      try {
        // È lo stesso oggetto File dell’anteprima. Una nuova scelta azzera l’intera verifica.
        const fd = fileData(file);
        fd.set('supplierId', supplierId);
        setResult(await importEInvoiceAction(fd));
      } catch {
        setResult({ status: 'error', error: 'Esito non disponibile. Controlla i documenti prima di riprovare.' });
      }
    });
  }

  if (result.status === 'done') {
    return <ImportResult outcome={result.outcome} backHref={backHref} reset={() => choose(null)} />;
  }
  const cancel = <ButtonLink href={backHref} prefetch={false} className={actionClass}>Annulla<LinkPending /></ButtonLink>;

  return (
    <div className="space-y-3 sm:space-y-4">
      <Card className={cn('space-y-3', p ? 'p-3' : 'p-4 sm:p-5')}>
        {!p && (
          <div>
            <h2 className="text-lg font-bold">File della fattura</h2>
            <p className="text-sm text-ink-muted">Usa il file del cassetto fiscale o del tuo intermediario. Prima di importare vedrai l’anteprima.</p>
          </div>
        )}
        <label className={cn('relative flex min-h-11 min-w-0 flex-wrap items-center gap-x-3 gap-y-2 rounded-lg focus-within:ring-2 focus-within:ring-focus',
          !p && 'border border-dashed border-border px-3 py-5 sm:px-5 sm:py-7',
          dragging ? 'bg-primary-light ring-2 ring-focus' : !busy && 'hover:bg-surface-offset')}>
          <input ref={fileInput} id="einvoice-file" type="file" accept=".xml,.p7m,text/xml,application/xml,application/pkcs7-mime"
            className="absolute inset-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-wait"
            disabled={busy} aria-label="File della fattura" data-testid="einvoice-file"
            onDragEnter={() => setDragging(true)} onDragLeave={() => setDragging(false)}
            onDragOver={event => event.preventDefault()} onDrop={event => {
              event.preventDefault();
              setDragging(false);
              // Il rilascio sostituisce anche l'eventuale scelta precedente nel selettore nativo.
              event.currentTarget.value = '';
              choose(event.dataTransfer.files);
            }}
            onChange={event => choose(event.currentTarget.files)} />
          {file ? <FileCheck2 size={23} aria-hidden="true" className="shrink-0 text-ink-muted" />
            : <FileUp size={26} aria-hidden="true" className="shrink-0 text-ink-muted" />}
          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
            <strong className="block">{file ? file.name : 'Scegli il file'}</strong>
            <span className="text-xs text-ink-muted">
              {file ? Math.ceil(file.size / 1024) + ' KB' : <>XML o P7M · massimo {maxMB} MB<span className="hidden fine:inline"> · Puoi trascinare il file qui</span></>}
            </span>
          </span>
          {file && <span className="text-sm font-bold text-primary">Cambia file</span>}
        </label>
        {preview.status === 'error' && <Failure id="einvoice-error" message={preview.error} />}
        {!p && (
          <div className="flex flex-wrap items-center justify-end gap-2">
            {cancel}
            <Button className={actionClass} onClick={read} loading={pending} disabled={!file} data-testid="einvoice-read">
              {pending ? 'Lettura in corso…' : <>Leggi il file <ArrowRight size={17} aria-hidden="true" /></>}
            </Button>
          </div>
        )}
      </Card>
      {p && (
        <section className="grid min-w-0 grid-cols-1 items-start gap-3 sm:gap-4 md:grid-cols-[minmax(0,1fr)_18rem] lg:grid-cols-[minmax(0,1fr)_20rem]"
          aria-labelledby="invoice-preview-title" data-testid="einvoice-preview">
          <Card className="min-w-0 divide-y divide-divider">
            <div className="space-y-1 p-3 [overflow-wrap:anywhere] sm:p-4">
              <p className="text-xs font-bold text-ink-muted">Anteprima</p>
              <h2 ref={previewHeading} tabIndex={-1} id="invoice-preview-title" className="scroll-mt-24 text-lg font-bold">{p.supplier.name ?? 'Fornitore senza nome'}</h2>
              <p className="tnum text-sm text-ink-muted">Partita IVA {p.supplier.vatNumber ?? 'non indicata'}</p>
              {p.signed && <p className="text-xs text-warning-strong">File P7M · Firma non verificata</p>}
            </div>
            {p.bodies.map(body => <InvoiceBody key={body.index} body={body} originalSupplier={p.supplierMatch?.name ?? null} />)}
          </Card>
          <Card className="min-w-0 space-y-3 p-4 [overflow-wrap:anywhere] lg:sticky lg:top-20">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-lg font-bold">Da importare</h2>
              <Badge className="tnum">{importable.length} di {p.bodies.length}</Badge>
            </div>
            {importable.length > 0 ? <>
              {suppliers.length === 0 ? (
                <div>
                  <p className="text-sm">Nessun fornitore attivo in anagrafica.</p>
                  <Link prefetch={false} href="/suppliers/new" className="link relative inline-flex min-h-11 items-center gap-1">
                    Aggiungi il fornitore <ChevronRight size={16} aria-hidden="true" /><LinkPending />
                  </Link>
                </div>
              ) : (
                <div className="space-y-2">
                  <label htmlFor="einvoice-supplier" className="block font-bold">Fornitore in anagrafica</label>
                  {suppliers.length > 20 && (
                    <label className="relative block">
                      <Search size={16} aria-hidden="true" className="absolute left-3 top-3.5 text-ink-muted" />
                      <input type="search" aria-label="Cerca fornitore" placeholder="Cerca per nome" disabled={busy}
                        value={search} className={fieldClass + ' !pl-9'} onChange={event => {
                          setSearch(event.currentTarget.value);
                          setSupplierId('');
                          setResult({ status: 'idle' });
                        }} />
                    </label>
                  )}
                  <select id="einvoice-supplier" value={supplierId} disabled={busy || !options.length}
                    aria-describedby="einvoice-supplier-hint" data-testid="einvoice-supplier" className={fieldClass}
                    onChange={event => { setSupplierId(event.currentTarget.value); setResult({ status: 'idle' }); }}>
                    <option value="">Scegli il fornitore…</option>
                    {options.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </select>
                  <p id="einvoice-supplier-hint" className="text-xs text-ink-muted">
                    {needle && !options.length ? 'Nessun fornitore con questo nome.'
                      : p.supplierMatch && p.supplierMatch.id === supplierId ? 'Fornitore riconosciuto ' + (p.supplierMatch.by === 'vat' ? 'dalla partita IVA.' : 'dal nome.')
                      : 'Controlla che il fornitore corrisponda a quello della fattura.'}
                  </p>
                </div>
              )}
              <p className="text-xs text-ink-muted">Se mancano, BakeryOS copia dal documento la partita IVA del fornitore e le aliquote degli ingredienti. Il file originale non viene archiviato.</p>
              {result.status === 'error' && <Failure id="einvoice-import-error" message={result.error} />}
              <Button fullWidth onClick={confirm} loading={pending} disabled={!canImport}
                className={actionClass} data-testid="einvoice-import">
                {pending ? 'Importazione in corso…' : importable.length === 1
                  ? importable[0].documentType === 'credit_note' ? 'Importa la nota di credito' : 'Importa la fattura'
                  : 'Importa ' + importable.length + (importable.every(b => b.documentType === 'invoice') ? ' fatture' : ' documenti')}
              </Button>
            </> : <>
              <p className="text-sm">Nessun documento di questo file può essere importato.</p>
              <Button fullWidth className={actionClass} onClick={() => fileInput.current?.click()}>
                <FileUp size={17} aria-hidden="true" />Scegli un altro file
              </Button>
            </>}
            {!busy && cancel}
          </Card>
        </section>
      )}
    </div>
  );
}
