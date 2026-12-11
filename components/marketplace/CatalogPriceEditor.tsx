'use client';

// =============================================================================
// <CatalogPriceEditor> — cambio del prezzo di un articolo del catalogo, anche da telefono.
// Campo controllato: dopo un errore (rete, valore non valido, prezzo cambiato da un
// collega) il valore scritto resta. L'azione si chiama in una transizione con
// try/catch: una connessione caduta non porta alla pagina d'errore.
// La scrittura è condizionata al prezzo visto (`seenPrice`): il doppio tocco o il
// nuovo tentativo danno lo stesso esito, la modifica di un collega non si perde.
// =============================================================================

import { useEffect, useId, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { updateCatalogPriceAction } from '@/modules/marketplace/actions';
import { parseUnitPriceInput, unitPriceToInput } from '@/lib/price-input';
import { formatUnitPrice } from '@/lib/price-format';
import type { CatalogItem } from '@/modules/marketplace/types';

const NETWORK_ERROR =
  'Connessione interrotta: non so se il prezzo è stato salvato. Riprova: se era già salvato, resta quello.';

export function catalogPriceLabel(price: number | null, unit: CatalogItem['unit']): string {
  return price === null ? 'Prezzo non indicato' : formatUnitPrice(Number(price), unit);
}

export function CatalogPriceEditor({ item }: { item: CatalogItem }) {
  const router = useRouter();
  const id = useId();
  const openButton = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState('');
  const [seen, setSeen] = useState<number | null>(item.unitPrice);
  const [inForce, setInForce] = useState<number | null>(item.unitPrice);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  // Chiuso il campo (salvato o annullato), il fuoco torna su «Cambia prezzo» DOPO che è di nuovo in pagina.
  const [focusBack, setFocusBack] = useState(false);
  useEffect(() => {
    if (!open && focusBack) {
      openButton.current?.focus();
      setFocusBack(false);
    }
  }, [open, focusBack]);

  // Il prezzo mostrato segue il server (refresh dopo il salvataggio o di un collega) quando il campo è chiuso.
  useEffect(() => {
    if (!open) setInForce(item.unitPrice);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item.unitPrice]);
  const shown = inForce;

  function openEditor() {
    setSeen(item.unitPrice);
    setInForce(item.unitPrice);
    setValue(unitPriceToInput(item.unitPrice));
    setError(null);
    setDone(null);
    setOpen(true);
  }

  function closeEditor() {
    setOpen(false);
    setError(null);
    setFocusBack(true);
  }

  function save(e: React.FormEvent) {
    e.preventDefault();
    if (pending) return; // doppio tocco: un solo invio
    const parsed = parseUnitPriceInput(value);
    if (!parsed.ok) {
      setError(parsed.message);
      return;
    }
    const fd = new FormData();
    fd.set('id', item.id);
    fd.set('unitPrice', value);
    fd.set('seenPrice', unitPriceToInput(seen));
    setError(null);
    startTransition(async () => {
      try {
        const r = await updateCatalogPriceAction({ status: 'idle' }, fd);
        if (r.status === 'success') {
          setInForce(r.unitPrice);
          setDone(r.message);
          setOpen(false);
          setFocusBack(true);
          router.refresh();
        } else if (r.status === 'error') {
          setError(r.error);
          if (r.currentPrice !== undefined) {
            // Un collega l'ha cambiato: il prossimo salvataggio parte dal prezzo nuovo.
            setSeen(r.currentPrice);
            setInForce(r.currentPrice);
            router.refresh();
          }
        }
      } catch {
        setError(NETWORK_ERROR);
      }
    });
  }

  return (
    <div className="min-w-0">
      <p className="text-sm" data-testid={`catalog-price-${item.id}`}>
        <span className="sr-only">Prezzo in vigore: </span>
        {catalogPriceLabel(shown, item.unit)}
      </p>
      {done && !open && (
        <p role="status" className="mt-1 text-xs text-success-strong">{done}</p>
      )}
      {!open && (
        <button
          ref={openButton}
          type="button"
          onClick={openEditor}
          aria-label={`Cambia il prezzo di ${item.name}`}
          className="mt-1 inline-flex items-center min-h-[44px] px-3 -ml-3 rounded-lg text-xs font-semibold text-primary hover:bg-primary-light"
        >
          Cambia prezzo
        </button>
      )}
      {open && (
        <form
          onSubmit={save}
          onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); closeEditor(); } }}
          className="mt-2 space-y-2"
          noValidate
        >
          <label htmlFor={`${id}-price`} className="block text-xs text-ink-muted">
            {item.name}: prezzo per {item.unit} (€)
          </label>
          <input
            id={`${id}-price`}
            name="unitPrice"
            inputMode="decimal"
            autoComplete="off"
            autoFocus
            value={value}
            onChange={(e) => setValue(e.target.value)}
            aria-describedby={`${id}-hint${error ? ` ${id}-error` : ''}`}
            aria-invalid={error ? true : undefined}
            className="w-full sm:w-40 rounded-xl border border-border px-3 py-2.5 text-base sm:text-sm min-h-[44px]"
          />
          <p id={`${id}-hint`} className="text-xs text-ink-muted">
            Ora: {catalogPriceLabel(inForce, item.unit)}. Lascia vuoto se il prezzo non è indicato; 0 vale come prezzo zero.
          </p>
          {error && <p id={`${id}-error`} role="alert" className="text-xs text-danger">{error}</p>}
          <div className="flex gap-2">
            <button
              type="submit"
              disabled={pending}
              aria-disabled={pending}
              className="inline-flex items-center justify-center min-h-[44px] px-4 rounded-lg bg-primary text-primary-fg text-sm font-semibold hover:bg-primary-hover disabled:opacity-60"
            >
              {pending ? 'Salvataggio…' : 'Salva prezzo'}
            </button>
            <button
              type="button"
              onClick={closeEditor}
              disabled={pending}
              className="inline-flex items-center justify-center min-h-[44px] px-4 rounded-lg border border-border text-sm"
            >
              Annulla
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
