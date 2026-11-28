// V7 UX-25 — residuo leggibile nel portale: ordinato, registrato dalla
// pasticceria (quantity_received, 061), quanto resta. Puro.
export function portalLineResidual(l: { quantity: number; received: number }): { ordered: number; received: number; remaining: number } {
  const round = (n: number) => Math.round(n * 1000) / 1000;
  const received = Math.max(0, l.received);
  return { ordered: round(l.quantity), received: round(received), remaining: round(Math.max(0, l.quantity - received)) };
}
