export type StockCardQuery = Record<string, string | string[] | undefined>;
export type MovementPanel = 'movimenti' | 'nuovo-movimento';

export function movementPanel(value: StockCardQuery[string]): MovementPanel | undefined {
  return value === 'movimenti' || value === 'nuovo-movimento' ? value : undefined;
}

// Gli indirizzi provengono dalle schede. L'ID prodotto è nel percorso e non può
// essere sostituito da un filtro o da un collegamento salvato.
export function movementParams(panel: MovementPanel, filters: StockCardQuery = {}) {
  const params = new URLSearchParams({ pannello: panel });
  const allowed = panel === 'movimenti' ? ['tipo', 'dal', 'al', 'righe'] : ['tipo'];
  for (const key of allowed) {
    const raw = filters[key];
    const value = Array.isArray(raw) ? raw[0] : raw;
    if (value && value.length <= 60) params.set(key, value);
  }
  return params;
}

export function cardPanelHref(cardHref: string, panel: MovementPanel, filters?: StockCardQuery) {
  return cardHref + (cardHref.includes('?') ? '&' : '?') + movementParams(panel, filters) + '#movimenti';
}

export function productHistoryHref(id: string, filters?: StockCardQuery) {
  return cardPanelHref('/inventory/scheda/materia/' + encodeURIComponent(id), 'movimenti', filters);
}

export function productMovementHref(id?: string, tipo?: string) {
  return id
    ? cardPanelHref('/inventory/scheda/materia/' + encodeURIComponent(id), 'nuovo-movimento', { tipo })
    : '/inventory/cerca?' + movementParams('nuovo-movimento', { tipo });
}
