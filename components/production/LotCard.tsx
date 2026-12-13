'use client';

import { useContext, useRef, useState, type ReactNode, type Ref } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { Printer } from 'lucide-react';
import { CartRecipeIds } from '@/components/banco/QuickSale';
import { Button } from '@/components/ui/Button';
import { businessToday } from '@/lib/business-calendar';
import { checkLotLabelAction } from '@/modules/production/allergen-actions';
import { printAllowed, type LotLabel } from '@/modules/production/allergens';

const date = (day: string) => day.split('-').reverse().join('/');

function Allergens({ contains, traces }: Pick<LotLabel, 'contains' | 'traces'>) {
  return <>
    {contains.length > 0 && <p>Contiene <strong>{contains.join(', ')}</strong></p>}
    {traces.length > 0 && <p>Può contenere tracce di <strong>{traces.join(', ')}</strong></p>}
  </>;
}

function LabelContent({ label, expanded = false }: { label: LotLabel; expanded?: boolean }) {
  const composition = (
    <ul className="space-y-2">
      {label.ingredients.map((item, index) => (
        <li key={index} className="break-inside-avoid">
          <p>{item.name} · {item.composition}</p>
          <Allergens {...item} />
        </li>
      ))}
    </ul>
  );
  return <>
    <div>
      <h3 className="text-lg font-bold">{label.name}</h3>
      <p>{label.kind === 'base' ? 'Semilavorato' : 'Prodotto finito'} · Lotto <strong>{label.lot}</strong></p>
      <p className="tnum">Produzione {date(label.producedOn)} · {label.expiresOn
        ? <>Scadenza <strong>{date(label.expiresOn)}</strong></>
        : <span className="text-warning-strong">Scadenza da verificare</span>}</p>
    </div>
    <Allergens {...label} />
    {!label.issues.length && !label.contains.length && !label.traces.length &&
      <p>Le schede non riportano allergeni o tracce. Il dato non certifica l’assenza di allergeni.</p>}
    {label.ingredients.length > 0 && (expanded ? <>
      <h4 className="font-bold">Ingredienti e composizione</h4>
      {composition}
    </> : (
      <details>
        <summary className="min-h-11 cursor-pointer py-3 font-semibold">Ingredienti e composizione</summary>
        {composition}
      </details>
    ))}
  </>;
}

// Solo il lotto riletto dal server va nel documento di stampa. Il testo resta in nodi React.
function PrintableLabel({ label, ref }: { label: LotLabel; ref: Ref<HTMLElement> }) {
  return createPortal(
    <article ref={ref} data-testid="lot-print" className="lot-print hidden space-y-2 [overflow-wrap:anywhere]">
      <style media="print">{`
        @page { margin: 4mm; }
        html, body { color-scheme: light; background: white; color: black; }
        body > :not(.lot-print) { display: none !important; }
        body > .lot-print { display: block; font-size: 11pt; line-height: 1.25; }
      `}</style>
      <p>Uso interno di laboratorio</p>
      <LabelContent label={label} expanded />
    </article>,
    document.body,
  );
}

export function LotCard({ label, today, readOnly = false }: { label: LotLabel; today: string; readOnly?: boolean }) {
  const printArea = useRef<HTMLElement>(null);
  const [printing, setPrinting] = useState<LotLabel | null>(null);
  const [checking, setChecking] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [error, setError] = useState('');

  async function print() {
    setChecking(true);
    setError('');
    try {
      const current = await checkLotLabelAction(label.id);
      if (!current || current.id !== label.id || !printAllowed(current, businessToday())) {
        setBlocked(true);
        return;
      }
      flushSync(() => setPrinting(current));
      // Se nel frattempo si è cambiata pagina non deve partire la stampa della nuova schermata.
      if (printArea.current?.isConnected) window.print();
    } catch {
      setError('Non riesco a verificare o stampare il lotto. Riprova.');
    } finally {
      setPrinting(null);
      setChecking(false);
    }
  }

  return (
    <article data-testid="lot-card" className="space-y-2 rounded-lg border border-divider p-3 [overflow-wrap:anywhere]">
      {blocked ? (
        <p role="alert" className="text-warning-strong">
          Lotto {label.lot} · Stampa sospesa. Aggiorna la pagina per ricontrollare i dati.
        </p>
      ) : <>
        {label.issues.length > 0 && (
          <div className="rounded-lg bg-warning-light p-3 text-warning-strong">
            <p className="font-semibold">Dati incompleti. Verifica gli allergeni con il laboratorio.</p>
            <ul className="list-disc pl-5">{label.issues.map(issue => <li key={issue}>{issue}</li>)}</ul>
          </div>
        )}
        {label.expiresOn && label.expiresOn < today && <p className="font-semibold text-warning-strong">Lotto scaduto</p>}
        <LabelContent label={label} expanded={readOnly} />
        {!readOnly && printAllowed(label, today) && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <Button variant="secondary" className="min-h-11 max-w-full !whitespace-normal" loading={checking} onClick={print}>
              {!checking && <Printer size={18} aria-hidden="true" />}
              {checking ? 'Verifica del lotto…' : 'Stampa etichetta'}
            </Button>
            <span className="text-sm text-ink-muted">Solo per uso interno</span>
          </div>
        )}
        {error && <p role="alert" className="text-warning-strong">{error}</p>}
      </>}
      {printing && <PrintableLabel ref={printArea} label={printing} />}
    </article>
  );
}

export function CounterLots({ products, today, children }: {
  products: { recipeId: string; name: string; lots: LotLabel[] }[];
  today: string;
  children: ReactNode;
}) {
  const cart = useContext(CartRecipeIds);
  const selling = cart.length > 0;
  const shown = selling ? products.filter(p => cart.includes(p.recipeId)) : products;
  const content = (
    <div className="space-y-3">
      <p>Controlla il codice sul vassoio. I pezzi a banco possono provenire da lotti diversi.</p>
      {shown.map(({ recipeId, name, lots }) => lots.length ? lots.map(lot => (
        <LotCard key={lot.id} label={lot} today={today} readOnly={selling} />
      )) : (
        <p key={recipeId} className="text-warning-strong [overflow-wrap:anywhere]">
          <strong>{name}</strong> · Nessun lotto registrato oggi. Verifica gli allergeni con il laboratorio.
        </p>
      ))}
      {children}
    </div>
  );
  // Durante la vendita si leggono direttamente i dati delle righe, senza ulteriori comandi.
  return selling ? (
    <div className="space-y-2 border-t border-divider pt-3 print:hidden">
      <h3 className="font-bold">Allergeni dei prodotti nel carrello</h3>
      {content}
      <p className="text-sm text-ink-muted">Per stampare le etichette apri Produzione.</p>
    </div>
  ) : (
    <details data-testid="counter-allergens" className="border-t border-divider print:hidden">
      <summary className="min-h-11 cursor-pointer py-3 font-semibold">Allergeni e lotti di oggi</summary>
      {content}
    </details>
  );
}
