// =============================================================================
// modules/inventory/provenance.ts — «Da dove viene questo movimento?» (V4).
// Modulo PURO e testato (`__tests__/provenance.test.ts`): nessun DB, nessun I/O.
//
// Ogni movimento dei due registri (materie prime 005, prodotti finiti 050) porta
// `reference_type` + `reference_id`. I valori scritti dalle migration sono:
//
//   purchase_receipt → purchase_receipts.id   (complete_purchase_receipt 035/049/054/059)
//   purchase_order   → purchase_orders.id     (019 deprecata, 023/053 marketplace, 037)
//   production_plan  → production_plans.id    (028/043/050/060/063, anche +finiti)
//   sale_line        → sale_lines.id          (042 storico materie prime, 050 finiti)
//   manual           → nessun id: gesti manuali (059 record_inventory_movement,
//                      record_finished_goods_waste) — o null del tutto
//
// Regola di onestà: un LINK compare solo se il riferimento è stato RILETTO con
// il client di sessione (RLS + filtro organization_id) ed esiste. Un riferimento
// che non si rilegge resta solo un'etichetta, mai un link verso un 404 o verso
// un'entità di un'altra organizzazione. Rettifica e scarto non hanno una pagina:
// si mostra il motivo registrato (nota).
// =============================================================================

export type ReferenceType = 'purchase_receipt' | 'purchase_order' | 'production_plan' | 'sale_line' | 'manual';

export const REFERENCE_TYPES: ReadonlyArray<ReferenceType> = [
  'purchase_receipt', 'purchase_order', 'production_plan', 'sale_line', 'manual',
];

/** Un'entità di riferimento riletta dal DB (stessa org, RLS). */
export type ResolvedReference =
  | {
      type: 'purchase_receipt'; id: string;
      ddtNumber: string | null; ddtDate: string | null; supplierName: string | null;
      completedAt: string | null; createdAt: string;
      /** Documento d'origine (DDT/fattura) se collegato e leggibile. */
      documentId: string | null;
      /** Nei ricevimenti misti una riga manuale non eredita il DDT delle altre. */
      documentsByLine?: ReadonlyMap<string, ReceiptDocument | null>;
      documentCreatedAt?: string | null;
    }
  | { type: 'purchase_order'; id: string; orderDate: string; supplierName: string | null }
  | { type: 'production_plan'; id: string; planDate: string }
  | { type: 'sale_line'; id: string; saleId: string; soldAt: string; productName: string };

export type ReferenceIndex = ReadonlyMap<string, ResolvedReference>;
export type ReceiptDocument = {
  documentId: string; ddtNumber: string | null; ddtDate: string | null; documentCreatedAt: string;
};

export function referenceKey(type: string, id: string): string {
  return `${type}:${id}`;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isLinkableType(t: string | null): t is Exclude<ReferenceType, 'manual'> {
  return t === 'purchase_receipt' || t === 'purchase_order' || t === 'production_plan' || t === 'sale_line';
}

/** Id da rileggere, per tipo, deduplicati; id non UUID scartati. */
export function collectReferences(
  rows: ReadonlyArray<{ referenceType: string | null; referenceId: string | null }>,
): Record<Exclude<ReferenceType, 'manual'>, string[]> {
  const out = { purchase_receipt: new Set<string>(), purchase_order: new Set<string>(),
    production_plan: new Set<string>(), sale_line: new Set<string>() };
  for (const r of rows) {
    if (!isLinkableType(r.referenceType) || !r.referenceId || !UUID_RE.test(r.referenceId)) continue;
    out[r.referenceType].add(r.referenceId.toLowerCase());
  }
  return {
    purchase_receipt: [...out.purchase_receipt], purchase_order: [...out.purchase_order],
    production_plan: [...out.production_plan], sale_line: [...out.sale_line],
  };
}

// ── referenceType → { label, href | null } ──────────────────────────────────

export interface ReferenceTarget {
  label: string;
  href: string | null;
}

const TZ = 'Europe/Rome';

function dateIt(isoOrDate: string): string {
  // `YYYY-MM-DD` (date) va letto come giorno di calendario, non come istante UTC.
  if (/^\d{4}-\d{2}-\d{2}$/.test(isoOrDate)) {
    const [y, m, d] = isoOrDate.split('-');
    return `${d}/${m}/${y}`;
  }
  return new Intl.DateTimeFormat('it-IT', { timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric' })
    .format(new Date(isoOrDate));
}

const TYPE_NOUN: Record<Exclude<ReferenceType, 'manual'>, string> = {
  purchase_receipt: 'Ricevimento',
  purchase_order:   'Ordine',
  production_plan:  'Piano di produzione',
  sale_line:        'Vendita',
};

/**
 * Etichetta e link di un riferimento. `href` è null quando: il tipo non ha una
 * pagina (`manual`, tipo sconosciuto), manca l'id, oppure il riferimento NON è
 * stato riletto (non esiste, è di un'altra org, o la lettura è fallita).
 */
export function referenceTarget(
  referenceType: string | null,
  referenceId: string | null,
  resolved: ResolvedReference | undefined,
): ReferenceTarget {
  if (!isLinkableType(referenceType)) {
    return { label: referenceType === 'manual' ? 'Registrazione manuale' : 'Nessun riferimento registrato', href: null };
  }
  const noun = TYPE_NOUN[referenceType];
  if (!referenceId) return { label: `${noun} · riferimento senza id`, href: null };
  if (!resolved || resolved.type !== referenceType) {
    return { label: `${noun} · riferimento non leggibile`, href: null };
  }
  switch (resolved.type) {
    case 'purchase_receipt': {
      const parts = [
        resolved.ddtNumber ? `DDT ${resolved.ddtNumber}` : null,
        resolved.ddtDate ? `del ${dateIt(resolved.ddtDate)}` : `del ${dateIt(resolved.completedAt ?? resolved.createdAt)}`,
        resolved.supplierName ? `(${resolved.supplierName})` : null,
      ].filter(Boolean);
      return { label: `Ricevimento ${parts.join(' ')}`, href: `/receipts/${resolved.id}` };
    }
    case 'purchase_order':
      return {
        label: `Ordine del ${dateIt(resolved.orderDate)}${resolved.supplierName ? ` (${resolved.supplierName})` : ''}`,
        href: `/orders/${resolved.id}`,
      };
    case 'production_plan':
      return { label: `Piano di produzione del ${dateIt(resolved.planDate)}`, href: `/production/${resolved.id}` };
    case 'sale_line':
      return {
        label: `Vendita del ${dateIt(resolved.soldAt)} · ${resolved.productName}`,
        href: `/sales/${resolved.saleId}`,
      };
  }
}

// ── Fonte di un movimento (tipo + riferimento + nota) ───────────────────────

export type SourceKind =
  | 'receipt' | 'order' | 'production' | 'sale' | 'sale_reversal'
  | 'adjustment' | 'waste' | 'initial' | 'return' | 'unknown';

export interface MovementSource {
  kind: SourceKind;
  /** Riga principale: «Ricevimento DDT 123 del 25/11/2026 (Molino Rossi)». */
  label: string;
  href: string | null;
  /** Documento d'origine del ricevimento (DDT/fattura), se collegato e leggibile. */
  document: ReferenceTarget | null;
  /** Motivo o nota registrata (rettifica, scarto, carico iniziale, riga di ricevimento…). */
  note: string | null;
  /** Il riferimento c'è nel dato ma non si è potuto rileggere. */
  unresolved: boolean;
}

export type WithSource<T> = T & { source: MovementSource };

export interface MovementSourceInput {
  createdAt?: string;
  receiptLineId?: string | null;
  movementType: string;
  referenceType: string | null;
  referenceId: string | null;
  notes: string | null;
}

const KIND_BY_MOVEMENT: Record<string, SourceKind> = {
  purchase_receipt:   'receipt',
  production_usage:   'production',
  production_output:  'production',
  sale_deduction:     'sale',
  sale_reversal:      'sale_reversal',
  manual_adjustment:  'adjustment',
  waste:              'waste',
  initial_stock:      'initial',
  return_to_supplier: 'return',
};

const MANUAL_LABEL: Partial<Record<SourceKind, string>> = {
  adjustment: 'Rettifica manuale',
  waste:      'Scarto',
  initial:    'Carico iniziale',
  return:     'Reso al fornitore',
};

/**
 * Fonte uniforme di un movimento, per tutti gli elenchi (lista movimenti, scheda
 * ingrediente, scheda risposta V3, resoconto di produzione).
 */
export function movementSource(m: MovementSourceInput, index: ReferenceIndex): MovementSource {
  let kind = KIND_BY_MOVEMENT[m.movementType] ?? 'unknown';
  const note = m.notes?.trim() ? m.notes.trim() : null;
  if (m.referenceType === 'preparation') {
    return { kind: 'production', label: 'Semilavorato', href: '/production#semilavorati', document: null, note, unresolved: false };
  }
  const linkable = isLinkableType(m.referenceType) && !!m.referenceId;

  if (linkable) {
    let resolved = index.get(referenceKey(m.referenceType!, m.referenceId!.toLowerCase()));
    if (resolved?.type === 'purchase_receipt') {
      const byLine = resolved.documentsByLine;
      const source = byLine && m.receiptLineId ? byLine.get(m.receiptLineId) : null;
      const created = source?.documentCreatedAt ?? resolved.documentCreatedAt;
      // Prima della 132 la riga non era registrata. Non dedurla dalla quantità o dall'ordine dei movimenti.
      if ((byLine && !source) || (created && m.createdAt && Date.parse(created) > Date.parse(m.createdAt))) {
        resolved = { ...resolved, documentId: null, ddtNumber: null, ddtDate: null, completedAt: m.createdAt ?? null };
      } else if (source) {
        resolved = { ...resolved, ...source };
      }
    }
    const t = referenceTarget(m.referenceType, m.referenceId, resolved);
    // Il ricevimento da ordine marketplace (023/053) è un `purchase_receipt` con
    // riferimento all'ordine: la fonte è l'ordine.
    if (m.referenceType === 'purchase_order' && kind === 'receipt') kind = 'order';
    if (m.referenceType === 'sale_line' && kind === 'unknown') kind = 'sale';
    const label = kind === 'sale_reversal' ? `Storno · ${t.label}` : t.label;
    let document: ReferenceTarget | null = null;
    if (resolved?.type === 'purchase_receipt' && resolved.documentId) {
      document = { label: 'Documento d\'origine', href: `/documents/${resolved.documentId}` };
    }
    return { kind, label, href: t.href, document, note, unresolved: t.href === null };
  }

  // Nessuna pagina: gesto manuale (o tipo senza riferimento). La nota è la fonte.
  const base = MANUAL_LABEL[kind]
    ?? (kind === 'receipt' ? 'Ricevimento senza riferimento'
      : kind === 'production' ? 'Produzione senza riferimento al piano'
      : kind === 'sale' || kind === 'sale_reversal' ? 'Vendita senza riferimento'
      : 'Movimento senza riferimento');
  const noteText = note ?? (kind === 'adjustment' ? 'nessun motivo registrato' : null);
  return { kind, label: base, href: null, document: null, note: noteText, unresolved: false };
}
