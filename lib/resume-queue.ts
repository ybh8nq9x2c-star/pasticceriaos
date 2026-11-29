// =============================================================================
// lib/resume-queue.ts
// «Da riprendere» in Oggi. PURO, unit-testato.
//   V2: ricevimenti aperti (server) con oggetto, ultimo salvataggio, «Riprendi».
//   V7: proprietario («aperto da te» / «da un altro utente dell'organizzazione»:
//       nessun nome, ADR 011 D1 = A).
//   ADR 011 (073, approvato): riga aperta dal SERVER (purchase_receipts.last_line_id,
//       D4 = B); bozze sul server di piano e import, visibili a tutta l'org e
//       riprendibili solo dal proprietario (D2 = C, D3 = B); vendita, carrello e
//       chiusura banco restano bozze di QUESTO dispositivo, dette come tali.
// =============================================================================

import {
  parseDraftStorageKey, parseDraft, isCartDraft, isCounterCloseDraft, isImportDraft,
  isPlanDraft, isSaleDraft, isMeaningfulCart, isMeaningfulPlan, isMeaningfulSale,
} from '@/lib/device-draft';

export interface ResumableReceipt {
  id: string;
  supplierName: string | null;
  ddtNumber: string | null;
  linesCount: number;
  receivedCount: number;
  sourceDocumentId: string | null;
  updatedAt: string;
  /** V7: chi ha aperto il ricevimento (auth.uid). Facoltativo per compatibilità. */
  createdBy?: string | null;
  createdAt?: string;
  /** ADR 011 D4: ultima riga modificata (dal server). */
  lastLine?: { id: string; label: string; at: string | null } | null;
}

export type ResumeOwner = 'me' | 'other' | 'unknown';

export interface ResumeItem {
  id: string;
  href: string;
  title: string;
  detail: string;
  savedLabel: string;
  savedAt: string;
  /** V7: proprietario della bozza server. */
  owner: ResumeOwner;
  ownerLabel: string;
  /** «Aperto da te alle 07:12» (oggi) / «… il 24/11 alle 09:00». */
  openedLabel: string | null;
  /** ADR 011 D4: riga da cui riprendere, da qualsiasi dispositivo. */
  lastLine: { id: string; label: string; atLabel: string | null } | null;
  /** Solo il proprietario riprende una bozza di piano/import (D2); i ricevimenti sono dell'org. */
  canResume: boolean;
}

export const OWNER_LABEL: Record<ResumeOwner, string> = {
  me: 'da te',
  other: 'da un altro utente dell\u2019organizzazione',
  unknown: 'autore non registrato',
};

export function receiptOwner(createdBy: string | null | undefined, currentUserId: string | null | undefined): ResumeOwner {
  if (!createdBy || !currentUserId) return 'unknown';
  return createdBy === currentUserId ? 'me' : 'other';
}

const TZ = 'Europe/Rome';

function dayKey(d: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

/** «oggi alle 07:43» · «ieri alle 18:10» · «24/11 alle 09:00» (ora di Roma). */
export function savedLabel(iso: string, now: Date): string {
  const d = new Date(iso);
  const time = new Intl.DateTimeFormat('it-IT', { timeZone: TZ, hour: '2-digit', minute: '2-digit' }).format(d);
  const today = dayKey(now);
  const yesterday = dayKey(new Date(now.getTime() - 24 * 3600_000));
  const k = dayKey(d);
  if (k === today) return `oggi alle ${time}`;
  if (k === yesterday) return `ieri alle ${time}`;
  const date = new Intl.DateTimeFormat('it-IT', { timeZone: TZ, day: '2-digit', month: '2-digit' }).format(d);
  return `${date} alle ${time}`;
}

/**
 * Bozze di ricevimento da riprendere: aperte con almeno una riga o con il DDT
 * acquisito (una bozza nata da foto può non avere ancora righe). Più recenti prima.
 */
export function buildResumeItems(
  receipts: ReadonlyArray<ResumableReceipt>,
  now: Date,
  basePath = '/receipts',
  currentUserId: string | null = null,
): ResumeItem[] {
  const rank = (o: ResumeOwner) => (o === 'me' ? 0 : 1);
  return receipts
    .filter((r) => r.linesCount > 0 || !!r.sourceDocumentId)
    .slice()
    // V7: prima le mie, poi le altre; dentro, le più recenti.
    .sort(
      (a, b) =>
        rank(receiptOwner(a.createdBy, currentUserId)) - rank(receiptOwner(b.createdBy, currentUserId)) ||
        b.updatedAt.localeCompare(a.updatedAt),
    )
    .map((r) => {
      const owner = receiptOwner(r.createdBy, currentUserId);
      const subject = [r.supplierName ?? 'fornitore non indicato', r.ddtNumber ? `DDT ${r.ddtNumber}` : null]
        .filter(Boolean)
        .join(' · ');
      const detail =
        r.linesCount === 0
          ? 'DDT acquisito · righe da compilare'
          : `${r.receivedCount}/${r.linesCount} righe ricevute · magazzino non ancora aggiornato`;
      return {
        id: r.id,
        href: `${basePath}/${r.id}`,
        title: `Ricevimento · ${subject}`,
        detail,
        savedLabel: savedLabel(r.updatedAt, now),
        savedAt: r.updatedAt,
        owner,
        ownerLabel: OWNER_LABEL[owner],
        lastLine: r.lastLine ? { id: r.lastLine.id, label: r.lastLine.label, atLabel: r.lastLine.at ? savedLabel(r.lastLine.at, now) : null } : null,
        canResume: true,
        openedLabel: r.createdAt ? `Aperto ${OWNER_LABEL[owner]} ${savedLabel(r.createdAt, now).replace(/^(\d{2}\/\d{2})/, 'il $1')}` : null,
      };
    });
}

// ── V7: voci che vivono solo su QUESTO dispositivo ───────────────────────────

// ── ADR 011 (D2 = C, D3 = B): bozze sul server di piano e import ──────────────

export interface ServerWorkDraft {
  id: string;
  kind: 'plan' | 'recipe-import';
  ownerId: string;
  openRow: string | null;
  createdAt: string;
  updatedAt: string;
}

const WORK_DRAFT_COPY: Record<ServerWorkDraft['kind'], { title: string; href: string }> = {
  plan: { title: 'Piano di produzione · bozza', href: '/production/new' },
  'recipe-import': { title: 'Import ricette · revisione', href: '/recipes/import' },
};

/**
 * Bozze sul server dell'organizzazione: le mie prima. Una bozza di un collega
 * si vede («da un altro utente») ma non si riprende: solo il proprietario la
 * scrive (RPC save_work_draft).
 */
export function buildWorkDraftItems(
  drafts: ReadonlyArray<ServerWorkDraft>,
  now: Date,
  currentUserId: string | null,
): ResumeItem[] {
  return drafts
    .map((d) => {
      const owner = receiptOwner(d.ownerId, currentUserId);
      const copy = WORK_DRAFT_COPY[d.kind];
      return {
        id: d.id,
        href: copy.href,
        title: copy.title,
        detail: owner === 'me' ? 'Salvata sul server: la riprendi da qualsiasi dispositivo' : 'Solo chi l\u2019ha aperta può riprenderla',
        savedLabel: savedLabel(d.updatedAt, now),
        savedAt: d.updatedAt,
        owner,
        ownerLabel: OWNER_LABEL[owner],
        openedLabel: `Aperta ${OWNER_LABEL[owner]} ${savedLabel(d.createdAt, now).replace(/^(\d{2}\/\d{2})/, 'il $1')}`,
        lastLine: d.openRow ? { id: '', label: d.openRow, atLabel: null } : null,
        canResume: owner === 'me',
      } satisfies ResumeItem;
    })
    .sort((a, b) => (a.owner === 'me' ? 0 : 1) - (b.owner === 'me' ? 0 : 1) || b.savedAt.localeCompare(a.savedAt));
}

export type DeviceDraftKindV7 = 'sale' | 'cart' | 'plan' | 'recipe-import' | 'counter-close';

const DEVICE_DRAFT_COPY: Record<DeviceDraftKindV7, { title: string; href: (scope: string | null) => string }> = {
  sale: { title: 'Vendita · bozza', href: (s) => (s ? `/sales/new?ordine=${encodeURIComponent(s)}` : '/sales/new') },
  plan: { title: 'Piano di produzione · bozza', href: () => '/production/new' },
  cart: {
    title: 'Ordine al fornitore collegato · carrello',
    href: (s) => (s ? `/marketplace/orders/new?connection=${encodeURIComponent(s)}` : '/marketplace/orders/new'),
  },
  'recipe-import': { title: 'Import ricette · revisione', href: () => '/recipes/import' },
  'counter-close': { title: 'Chiusura banco · conteggio', href: () => '/banco/chiusura' },
};

export interface DeviceResumeItem {
  key: string;
  href: string;
  title: string;
  detail: string;
  savedLabel: string;
  savedAt: string;
  /** P3: `legacy` = chiave V5 senza utente, origine non verificabile. */
  origin: 'mine' | 'legacy';
}

/**
 * Dalle chiavi del localStorage di QUESTO browser, per l'organizzazione e
 * l'**utente** correnti, le bozze ancora valide. P3 (Chiusura P0): una bozza v2
 * di un altro utente dello stesso dispositivo non compare; una bozza V5 (v1,
 * senza utente) compare con l'origine dichiarata non verificabile.
 * `read` restituisce {savedAt, openRow} di una bozza valida o null.
 */
export function buildDeviceResumeItems(
  keys: ReadonlyArray<string>,
  orgId: string,
  userId: string | null,
  read: (key: string, kind: DeviceDraftKindV7) => { savedAt: string; openRow: string | null } | null,
  now: Date,
): DeviceResumeItem[] {
  const out: DeviceResumeItem[] = [];
  for (const key of keys) {
    const k = parseDraftStorageKey(key);
    if (!k) continue;
    const kind = k.kind as DeviceDraftKindV7;
    if (!(kind in DEVICE_DRAFT_COPY) || k.orgId !== orgId) continue;
    if (k.version === 2 && (!userId || k.userId !== userId)) continue;
    // Il carrello «inviato:<id>» è la pulizia post-invio, non una bozza.
    const scope = k.scope;
    const d = read(key, kind);
    if (!d) continue;
    const copy = DEVICE_DRAFT_COPY[kind];
    const origin: DeviceResumeItem['origin'] = k.version === 2 ? 'mine' : 'legacy';
    const where = origin === 'mine' ? 'su questo dispositivo' : 'su questo dispositivo · di origine non verificabile';
    out.push({
      key,
      href: copy.href(scope),
      title: copy.title,
      detail: d.openRow ? `Riga aperta: ${d.openRow} · ${where}` : `Salvata ${where}`,
      savedLabel: savedLabel(d.savedAt, now),
      savedAt: d.savedAt,
      origin,
    });
  }
  return out.sort((a, b) => b.savedAt.localeCompare(a.savedAt));
}

const DRAFT_VALIDATORS: Record<DeviceDraftKindV7, {
  is: (value: unknown) => boolean;
  meaningful?: (value: never) => boolean;
}> = {
  sale: { is: isSaleDraft, meaningful: isMeaningfulSale },
  plan: { is: isPlanDraft, meaningful: isMeaningfulPlan },
  cart: { is: isCartDraft, meaningful: isMeaningfulCart },
  'recipe-import': { is: isImportDraft },
  'counter-close': { is: isCounterCloseDraft },
};

/** Adattatore del browser. Le regole di validità sono le stesse nella coda e in Come va. */
export function readDeviceResumeItems(storage: Storage, orgId: string, userId: string | null, now: Date) {
  const keys: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key) keys.push(key);
  }
  return buildDeviceResumeItems(keys, orgId, userId, (key, kind) => {
    const validator = DRAFT_VALIDATORS[kind];
    const draft = parseDraft(storage.getItem(key), kind, validator.is as (value: unknown) => value is never, now);
    if (!draft || (validator.meaningful && !validator.meaningful(draft.data))) return null;
    const data: unknown = draft.data as unknown;
    if (kind === 'counter-close' && isCounterCloseDraft(data) && data.day !== dayKey(now)) return null;
    return { savedAt: draft.savedAt, openRow: draft.openRow };
  }, now);
}
