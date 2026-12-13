'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/Button';
import type { VatRegime } from '@/modules/identity/fiscal-regime';
import { button, euro, field } from './presentation';

// Importi in centesimi e percentuali in centesimi di punto. Un costo mancante richiede un valore esplicito.
function hundredths(value: string) {
  const match = /^(\d{1,8})(?:[,.](\d{1,2}))?$/.exec(value.trim());
  return match ? Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0')) : null;
}

export function PriceEstimate({ cost, regime, rate, apply }: {
  cost: number | null;
  regime: VatRegime | null;
  rate: number | null;
  apply: (price: string) => void;
}) {
  const [manualCost, setIngredients] = useState<string | null>(null);
  const ingredients = manualCost ?? (cost === null ? '' : cost.toFixed(2).replace('.', ','));
  const [labor, setLabor] = useState('');
  const [extras, setExtras] = useState('');
  const [target, setTarget] = useState('');
  const [vat, setVat] = useState(rate === null ? '' : String(rate).replace('.', ','));
  const [applied, setApplied] = useState('');
  const materials = hundredths(ingredients);
  const work = hundredths(labor || '0');
  const extra = hundredths(extras || '0');
  const margin = hundredths(target);
  const total = materials !== null && work !== null && extra !== null ? materials + work + extra : null;
  const tax = regime === 'ordinario' ? hundredths(vat) : 0;
  // Margine sul ricavo, non ricarico sul costo. Un arrotondamento per eccesso al centesimo finale.
  const proposal = total !== null && total > 0 && margin !== null && margin < 10000 && tax !== null && tax <= 10000
    ? Math.ceil(total * (10000 + tax) / (10000 - margin)) : null;
  const usable = proposal !== null && proposal <= 9999999999;
  const input = (title: string, value: string, update: (value: string) => void, placeholder = '') =>
    <label className="block text-sm font-semibold">
      {title}
      <input type="text" inputMode="decimal" autoComplete="off" className={field + ' mt-1'} placeholder={placeholder}
        value={value} onKeyDown={event => { if (event.key === 'Enter') event.preventDefault(); }}
        onChange={event => { update(event.target.value); setApplied(''); }} />
    </label>;

  // I campi senza name restano sul dispositivo. Al preventivo si trasferisce solo il prezzo scelto.
  return (
    <details className="rounded-lg bg-surface-offset px-3" data-testid="price-estimate">
      <summary className="min-h-11 cursor-pointer py-3 font-semibold">Stima il prezzo al pezzo</summary>
      <div className="space-y-3 pb-3">
        <p className="text-sm">Questi costi restano sul dispositivo e non compaiono nel preventivo. Inserisci il costo di un pezzo intero.</p>
        <p className="text-sm text-ink-muted">{regime === 'ordinario'
          ? 'Inserisci i costi senza IVA. Al prezzo finale si aggiunge l’IVA di vendita.'
          : regime === 'forfettario' ? 'Includi nei costi l’IVA pagata ai fornitori.'
            : 'Regime IVA non indicato. La stima usa gli importi inseriti. Verifica l’IVA prima di inviare il preventivo.'}</p>
        <div className="grid grid-cols-2 gap-3 bigtext:grid-cols-1">
          {input('Ingredienti (€)', ingredients, setIngredients, 'Da indicare')}
          {input('Manodopera (€)', labor, setLabor, '0,00')}
          {input('Extra (€)', extras, setExtras, '0,00')}
          {input('Margine sul ricavo (%)', target, setTarget, 'Es. 50')}
          {regime === 'ordinario' && input('IVA di vendita (%)', vat, setVat, 'Da indicare')}
        </div>
        <div aria-live="polite" className="text-sm tnum">
          {total !== null && <p>Costo al pezzo · {euro(total / 100)}</p>}
          {usable ? <p className="text-base font-bold">Prezzo indicativo · {euro(proposal / 100)}</p>
            : <p>Indica i costi e un margine tra 0 e 99,99%. Usa al massimo due decimali.</p>}
        </div>
        <Button className={button} variant="secondary" disabled={!usable} onClick={() => {
          if (!usable) return;
          apply((proposal / 100).toFixed(2));
          setApplied(euro(proposal / 100));
        }}>Usa questo prezzo</Button>
        {applied && <p role="status" className="text-sm">Prezzo riportato · {applied}</p>}
      </div>
    </details>
  );
}
