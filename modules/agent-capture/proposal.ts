import { FACT_LABELS } from '@/lib/fact-state';
import type { Reservation } from './contract';

export function renderProposal(reservation: Partial<Reservation>): string {
  const date = reservation.date ? new Intl.DateTimeFormat('it-IT', {
    timeZone: 'Europe/Rome', weekday: 'long', year: 'numeric', month: 'long', day: 'numeric',
  }).format(new Date(`${reservation.date}T12:00:00Z`)) : FACT_LABELS.to_verify;
  const quantity = reservation.quantity;
  const amount = quantity ? new Intl.NumberFormat('it-IT', { maximumFractionDigits: 8 }).format(quantity.amount) : null;
  return [
    'Proposta di prenotazione · pilota',
    `Prodotto: ${reservation.product?.name ?? FACT_LABELS.to_verify}`,
    `Quantità: ${quantity ? `${amount} ${quantity.amount === 1 && quantity.unit === 'pezzi' ? 'pezzo' : quantity.unit}` : FACT_LABELS.to_verify}`,
    `Data di ritiro: ${date}`,
    reservation.slot?.time ? `Ora di ritiro: ${reservation.slot.time}` : null,
    reservation.slot?.preference ? `Preferenza: ${reservation.slot.preference} (orario da concordare)` : null,
    reservation.servings !== null && reservation.servings !== undefined ? `Porzioni richieste: ${reservation.servings}` : null,
  ].filter(Boolean).join('\n');
}

export function dryRunPayload(organizationId: string, reservation: Reservation) {
  return {
    organizationId,
    recipeId: reservation.product.id,
    quantity: reservation.quantity.amount,
    unit: reservation.quantity.unit,
    pickupDate: reservation.date,
    pickupTime: reservation.slot?.time ?? null,
    pickupPreference: reservation.slot?.preference ?? null,
    servings: reservation.servings,
  };
}
