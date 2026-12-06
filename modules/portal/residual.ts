// V7 UX-25 — residuo leggibile nel portale: ordinato, registrato dalla
// pasticceria (quantity_received, 061), quanto resta. Puro.
export function portalLineResidual(l: { quantity: number; received: number }): { ordered: number; received: number; remaining: number } {
  // Ordinato e registrato hanno 4 decimali (NUMERIC(10,4)) nella stessa unità: a 4 decimali il residuo è esatto e
  // senza rumore dei float. Al millesimo 0,0004 kg mancanti davano una riga chiusa. Come per il database (c_eps
  // della chiusura dell'ordine, 074), la riga è chiusa quando ne manca al massimo 0,0001.
  const round = (n: number) => Math.round(n * 10000) / 10000;
  const received = Math.max(0, l.received);
  const remaining = round(Math.max(0, l.quantity - received));
  return { ordered: round(l.quantity), received: round(received), remaining: remaining <= 0.0001 ? 0 : remaining };
}
