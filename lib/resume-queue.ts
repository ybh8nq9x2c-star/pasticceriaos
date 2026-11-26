// =============================================================================
// lib/resume-queue.ts
// V2 — voce «Da riprendere» in Oggi (minimo; la coda completa con proprietario
// è V7). PURO, unit-testato. Per ora alimentata dai ricevimenti aperti: oggetto,
// ultimo salvataggio, azione «Riprendi».
// =============================================================================

export interface ResumableReceipt {
  id: string;
  supplierName: string | null;
  ddtNumber: string | null;
  linesCount: number;
  receivedCount: number;
  sourceDocumentId: string | null;
  updatedAt: string;
}

export interface ResumeItem {
  id: string;
  href: string;
  title: string;
  detail: string;
  savedLabel: string;
  savedAt: string;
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
): ResumeItem[] {
  return receipts
    .filter((r) => r.linesCount > 0 || !!r.sourceDocumentId)
    .slice()
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .map((r) => {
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
      };
    });
}
