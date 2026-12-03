// =============================================================================
// lib/device-draft.ts — V5 «bozza su questo dispositivo» (principio 3, UX-15)
//
// Primo passo dichiarato onestamente: la bozza vive nel localStorage del
// browser, NON sul server. Non la vede un collega né un altro telefono, e si
// perde se si cancellano i dati del browser. Serve a non perdere il lavoro
// dopo una telefonata, un cambio di schermata o un «Ordina →» che esce dal form.
//
// Contratto puro (testato): chiave per tipo + organizzazione + utente (v2), versione, data di
// salvataggio, riga aperta, chiave di richiesta per il ritentativo (ADR 008).
// Una bozza scaduta (> maxAge) o di un altro tipo si scarta.
// =============================================================================

export type DraftKind = 'sale' | 'cart' | 'plan' | 'recipe-import' | 'counter-close';

export interface DeviceDraft<T> {
  v: 1;
  kind: DraftKind;
  savedAt: string; // ISO
  /** Etichetta della riga/campo aperto quando si è salvato («riga 3 · Cornetto»). */
  openRow: string | null;
  /** Chiave stabile della richiesta (retry senza duplicare). */
  requestKey: string | null;
  data: T;
}

export const DRAFT_MAX_AGE_MS = 7 * 24 * 3600_000;

/**
 * P3 (Chiusura P0): una bozza per tipo, organizzazione, **utente** e (facoltativo)
 * contesto (es. connessione). Su un dispositivo condiviso la bozza di Anna non
 * si propone a Marco. Chiave `v2`.
 */
export function draftStorageKey(kind: DraftKind, orgId: string, userId: string, scope?: string): string {
  return `bakeryos:draft:v2:${kind}:${orgId}:${userId}${scope ? `:${scope}` : ''}`;
}

/**
 * Chiave V5 (`v1`), senza utente: le bozze salvate prima della Chiusura P0. Si
 * leggono ancora, ma con origine **non verificabile** (`origin: 'legacy'`): il
 * form lo dice prima di farle riprendere, e alla ripresa passano alla chiave v2.
 */
export function legacyDraftStorageKey(kind: DraftKind, orgId: string, scope?: string): string {
  return `bakeryos:draft:v1:${kind}:${orgId}${scope ? `:${scope}` : ''}`;
}

/** Di chi è una bozza trovata sul dispositivo: mia (v2) o di origine non verificabile (v1). */
export type DraftOrigin = 'mine' | 'legacy';

export interface ParsedDraftKey {
  version: 1 | 2;
  kind: string;
  orgId: string;
  /** null = chiave v1, senza utente. */
  userId: string | null;
  scope: string | null;
}

/** Riconosce le chiavi di bozza del localStorage (v2 con utente, v1 senza). */
export function parseDraftStorageKey(key: string): ParsedDraftKey | null {
  const v2 = /^bakeryos:draft:v2:([a-z-]+):([^:]+):([^:]+)(?::(.+))?$/.exec(key);
  if (v2) return { version: 2, kind: v2[1], orgId: v2[2], userId: v2[3], scope: v2[4] ?? null };
  const v1 = /^bakeryos:draft:v1:([a-z-]+):([^:]+)(?::(.+))?$/.exec(key);
  if (v1) return { version: 1, kind: v1[1], orgId: v1[2], userId: null, scope: v1[3] ?? null };
  return null;
}

export function serializeDraft<T>(
  kind: DraftKind,
  data: T,
  opts: { openRow?: string | null; requestKey?: string | null; now?: Date } = {},
): string {
  const draft: DeviceDraft<T> = {
    v: 1,
    kind,
    savedAt: (opts.now ?? new Date()).toISOString(),
    openRow: opts.openRow ?? null,
    requestKey: opts.requestKey ?? null,
    data,
  };
  return JSON.stringify(draft);
}

/**
 * Legge una bozza in modo difensivo: JSON rotto, tipo diverso, versione
 * sconosciuta, troppo vecchia o dati non validi ⇒ null (mai un'eccezione).
 */
export function parseDraft<T>(
  raw: string | null,
  kind: DraftKind,
  isData: (x: unknown) => x is T,
  now: Date = new Date(),
  maxAgeMs: number = DRAFT_MAX_AGE_MS,
): DeviceDraft<T> | null {
  if (!raw) return null;
  let obj: unknown;
  try {
    obj = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!obj || typeof obj !== 'object') return null;
  const d = obj as Partial<DeviceDraft<unknown>>;
  if (d.v !== 1 || d.kind !== kind || typeof d.savedAt !== 'string') return null;
  const saved = Date.parse(d.savedAt);
  if (!Number.isFinite(saved) || now.getTime() - saved > maxAgeMs) return null;
  if (!isData(d.data)) return null;
  return {
    v: 1,
    kind,
    savedAt: d.savedAt,
    openRow: typeof d.openRow === 'string' ? d.openRow : null,
    requestKey: typeof d.requestKey === 'string' ? d.requestKey : null,
    data: d.data,
  };
}

/** Chiave di richiesta nuova (UUID v4) — una per bozza. */
export function newRequestKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  // fallback (ambienti senza randomUUID): v4 da getRandomValues
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

// ── validatori dei dati per tipo (forma minima, niente fiducia nel browser) ──

const isStr = (x: unknown): x is string => typeof x === 'string';
const isArr = Array.isArray;

export interface SaleDraftData {
  externalSaleId: string;
  soldAt: string;
  notes: string;
  lines: { externalProductRef: string; recipeId: string; quantity: string; unitPrice: string }[];
}
export function isSaleDraft(x: unknown): x is SaleDraftData {
  const d = x as SaleDraftData;
  return (
    !!d && isStr(d.externalSaleId) && isStr(d.soldAt) && isStr(d.notes) && isArr(d.lines) &&
    d.lines.every((l) => l && isStr(l.externalProductRef) && isStr(l.recipeId) && isStr(l.quantity) && isStr(l.unitPrice))
  );
}

export interface PlanDraftData {
  planDate: string;
  notes: string;
  rows: { recipeId: string; batchCount: string; notes: string }[];
}
export function isPlanDraft(x: unknown): x is PlanDraftData {
  const d = x as PlanDraftData;
  return (
    !!d && isStr(d.planDate) && isStr(d.notes) && isArr(d.rows) &&
    d.rows.every((r) => r && isStr(r.recipeId) && isStr(r.batchCount) && isStr(r.notes))
  );
}

export interface CartDraftData {
  qty: Record<string, string>;
  notes: string;
}
export function isCartDraft(x: unknown): x is CartDraftData {
  const d = x as CartDraftData;
  return !!d && isStr(d.notes) && !!d.qty && typeof d.qty === 'object' && !isArr(d.qty) && Object.values(d.qty).every(isStr);
}

/** La revisione import è un albero ricco: si valida la forma esterna. */
export interface ImportDraftData {
  recipes: { name: string; ingredients: unknown[] }[];
}
export function isImportDraft(x: unknown): x is ImportDraftData {
  const d = x as ImportDraftData;
  return !!d && isArr(d.recipes) && d.recipes.every((r) => r && isStr(r.name) && isArr(r.ingredients));
}

/**
 * V7 — chiusura banco multi-prodotto: per ricetta, inclusa sì/no, conteggio
 * scritto e chiave di riga (stabile tra i ritentativi: la stessa riga non si
 * scarica due volte, migration 072).
 */
export interface CounterCloseDraftData {
  day: string; // YYYY-MM-DD (Roma): una bozza di ieri non si ripropone come di oggi
  /**
   * P5 round 2: `balance` = saldo atteso letto INSIEME alla quantità proposta (083) e
   * conservato con il conteggio fino a revisione o conferma. Assente nelle bozze precedenti.
   */
  rows: Record<string, { include: boolean; qty: string; key: string; balance?: number; keep?: string }>;
}
export function isCounterCloseDraft(x: unknown): x is CounterCloseDraftData {
  const d = x as CounterCloseDraftData;
  return (
    !!d && isStr(d.day) && !!d.rows && typeof d.rows === 'object' && !isArr(d.rows) &&
    Object.values(d.rows).every(
      (r) => r && typeof r.include === 'boolean' && isStr(r.qty) && isStr(r.key) &&
        (r.balance === undefined || (typeof r.balance === 'number' && Number.isFinite(r.balance))) &&
        (r.keep === undefined || isStr(r.keep)),
    )
  );
}

/** Bozza «vuota» = niente da riprendere (non si propone la ripresa). */
export function isMeaningfulSale(d: SaleDraftData): boolean {
  return d.lines.some((l) => l.externalProductRef.trim() !== '') || d.notes.trim() !== '';
}
export function isMeaningfulCart(d: CartDraftData): boolean {
  return Object.values(d.qty).some((v) => (parseFloat(v.replace(',', '.')) || 0) > 0) || d.notes.trim() !== '';
}
export function isMeaningfulPlan(d: PlanDraftData): boolean {
  return d.rows.some((r) => r.recipeId !== '') || d.notes.trim() !== '';
}
