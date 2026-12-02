// Catalogo sintetico condiviso dai test del canale (nessun dato reale).
import type { Catalog } from '../frames';

export const TODAY = '2026-12-02'; // mercoledì

export const CATALOG: Catalog = {
  recipes: [
    { id: 'r-brioche', name: 'Brioche', basePortions: 20, piecesPerBatch: 20 },
    { id: 'r-cornetti-vuoti', name: 'Cornetti vuoti', basePortions: 12, piecesPerBatch: 12 },
    { id: 'r-cornetti-crema', name: 'Cornetti alla crema', basePortions: 12, piecesPerBatch: 12 },
    { id: 'r-crostata', name: 'Crostata', basePortions: 8, piecesPerBatch: null },
    { id: 'r-biscotti', name: 'Biscotti senza zucchero', basePortions: 30, piecesPerBatch: 30 },
    { id: 'r-biscotti-burro', name: 'Biscotti al burro', basePortions: 30, piecesPerBatch: 30 },
  ],
  ingredients: [
    { id: 'i-burro', name: 'Burro', unit: 'kg', supplierId: 's-bianchi', unitPrice: 8.5 },
    { id: 'i-farina', name: 'Farina 00', unit: 'kg', supplierId: 's-molino', unitPrice: 0.9 },
    { id: 'i-mandorle', name: 'Mandorle', unit: 'kg', supplierId: null, unitPrice: 12 },
    { id: 'i-latte', name: 'Latte intero', unit: 'l', supplierId: 's-bianchi', unitPrice: 1.1 },
    { id: 'i-zucchero', name: 'Zucchero', unit: 'kg', supplierId: 's-molino', unitPrice: 1.2 },
    { id: 'i-uova', name: 'Uova', unit: 'pz', supplierId: null, unitPrice: 0.2 },
  ],
  suppliers: [
    { id: 's-bianchi', name: 'Bianchi Latticini', connected: false, connectionId: null, supplierOrgId: null },
    { id: 's-molino', name: 'Molino Verdi', connected: false, connectionId: null, supplierOrgId: null },
    { id: 's-rossi-a', name: 'Rossi Angelo', connected: false, connectionId: null, supplierOrgId: null },
    { id: 's-rossi-b', name: 'Rossi Bruno', connected: false, connectionId: null, supplierOrgId: null },
  ],
};

export const CTX = { today: TODAY, catalog: CATALOG };
