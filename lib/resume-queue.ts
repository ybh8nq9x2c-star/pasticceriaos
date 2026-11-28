// =============================================================================
// lib/resume-queue.ts
// «Da riprendere» in Oggi. PURO, unit-testato.
//   V2: ricevimenti aperti (server) con oggetto, ultimo salvataggio, «Riprendi».
//   V7: proprietario («aperto da te» / «da un altro utente dell'organizzazione»:
//       il sistema non ha i nomi dei colleghi), riga aperta su QUESTO
//       dispositivo, e le bozze che vivono solo su questo dispositivo (vendita,
//       piano, carrello, revisione import, chiusura banco) dette come tali.
//   Le bozze di altri dispositivi non esistono sul server: non si mostrano
//   (ADR 011 proposto).
// =============================================================================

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
        openedLabel: r.createdAt ? `Aperto ${OWNER_LABEL[owner]} ${savedLabel(r.createdAt, now).replace(/^(\d{2}\/\d{2})/, 'il $1')}` : null,
      };
    });
}

// ── V7: voci che vivono solo su QUESTO dispositivo ───────────────────────────

/** Riga aperta di un ricevimento, ricordata su questo dispositivo. */
export interface ReceiptOpenRow {
  v: 1;
  lineId: string;
  label: string;
  at: string;
}

export function receiptOpenRowKey(orgId: string, receiptId: string): string {
  return `bakeryos:receipt-row:v1:${orgId}:${receiptId}`;
}

export function parseReceiptOpenRow(raw: string | null): ReceiptOpenRow | null {
  if (!raw || raw.length > 2000) return null;
  try {
    const o = JSON.parse(raw) as Partial<ReceiptOpenRow>;
    if (o.v !== 1 || typeof o.lineId !== 'string' || typeof o.label !== 'string' || typeof o.at !== 'string') return null;
    if (!/^[0-9a-f-]{36}$/i.test(o.lineId) || !Number.isFinite(Date.parse(o.at))) return null;
    return { v: 1, lineId: o.lineId, label: o.label.slice(0, 120), at: o.at };
  } catch {
    return null;
  }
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
}

/**
 * Dalle chiavi del localStorage di QUESTO browser, solo per l'organizzazione
 * corrente (`bakeryos:draft:v1:<kind>:<orgId>[:<scope>]`), le bozze ancora
 * valide. `read` restituisce {savedAt, openRow} di una bozza valida o null.
 */
export function buildDeviceResumeItems(
  keys: ReadonlyArray<string>,
  orgId: string,
  read: (key: string, kind: DeviceDraftKindV7) => { savedAt: string; openRow: string | null } | null,
  now: Date,
): DeviceResumeItem[] {
  const out: DeviceResumeItem[] = [];
  for (const key of keys) {
    const m = /^bakeryos:draft:v1:([a-z-]+):([^:]+)(?::(.+))?$/.exec(key);
    if (!m) continue;
    const kind = m[1] as DeviceDraftKindV7;
    if (!(kind in DEVICE_DRAFT_COPY) || m[2] !== orgId) continue;
    // Il carrello «inviato:<id>» è la pulizia post-invio, non una bozza.
    const scope = m[3] ?? null;
    const d = read(key, kind);
    if (!d) continue;
    const copy = DEVICE_DRAFT_COPY[kind];
    out.push({
      key,
      href: copy.href(scope),
      title: copy.title,
      detail: d.openRow ? `Riga aperta: ${d.openRow} · su questo dispositivo` : 'Salvata su questo dispositivo',
      savedLabel: savedLabel(d.savedAt, now),
      savedAt: d.savedAt,
    });
  }
  return out.sort((a, b) => b.savedAt.localeCompare(a.savedAt));
}
