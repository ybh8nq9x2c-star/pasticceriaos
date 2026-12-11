import { VAT_RATES, vatRateLabel } from '@/modules/fiscal/vat';

/**
 * Scelta dell'aliquota IVA (4, 5, 10, 22%). Vuoto = non indicata: l'app non la presume mai.
 * Server-safe: nessuno stato, il valore viaggia con il form (`name`, default `vatRate`).
 */
export function VatRateSelect({ id, name = 'vatRate', defaultValue, className, emptyLabel = 'Non indicata', testId }: {
  id: string; name?: string; defaultValue: number | null; className?: string; emptyLabel?: string; testId?: string;
}) {
  return (
    <select id={id} name={name} defaultValue={defaultValue === null ? '' : String(defaultValue)} className={className} data-testid={testId}>
      <option value="">{emptyLabel}</option>
      {VAT_RATES.map((rate) => <option key={rate} value={rate}>{vatRateLabel(rate)}</option>)}
    </select>
  );
}
