'use client';

// =============================================================================
// <ResumeQueue> — V7 coda «Da riprendere» (tavole Oggi telefono/desktop).
//   * ricevimenti aperti (server): proprietario «da te / da un altro utente»,
//     orario di apertura e di salvataggio, avanzamento righe;
//   * la riga aperta e le bozze che vivono SOLO su questo dispositivo (vendita,
//     piano, carrello, import, chiusura banco) lette dal localStorage e dette
//     come tali. Le bozze di altri dispositivi non esistono sul server e quindi
//     non compaiono (ADR 011 proposto).
// =============================================================================

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Package, Smartphone } from 'lucide-react';
import {
  buildDeviceResumeItems,
  parseReceiptOpenRow,
  receiptOpenRowKey,
  type DeviceDraftKindV7,
  type DeviceResumeItem,
  type ReceiptOpenRow,
  type ResumeItem,
} from '@/lib/resume-queue';
import {
  parseDraft,
  isCartDraft,
  isCounterCloseDraft,
  isImportDraft,
  isPlanDraft,
  isSaleDraft,
  isMeaningfulCart,
  isMeaningfulPlan,
  isMeaningfulSale,
} from '@/lib/device-draft';
import { cn } from '@/lib/utils';

const VALIDATORS: Record<DeviceDraftKindV7, { is: (x: unknown) => boolean; meaningful?: (d: never) => boolean }> = {
  sale: { is: isSaleDraft, meaningful: isMeaningfulSale as (d: never) => boolean },
  plan: { is: isPlanDraft, meaningful: isMeaningfulPlan as (d: never) => boolean },
  cart: { is: isCartDraft, meaningful: isMeaningfulCart as (d: never) => boolean },
  'recipe-import': { is: isImportDraft },
  'counter-close': { is: isCounterCloseDraft },
};

export function ResumeQueue({
  orgId,
  items,
  layout = 'stack',
  limit = 3,
  moreHref = '/receipts?tab=open',
}: {
  orgId: string;
  items: ResumeItem[];
  layout?: 'stack' | 'column';
  limit?: number;
  moreHref?: string;
}) {
  const [device, setDevice] = useState<DeviceResumeItem[]>([]);
  const [rows, setRows] = useState<Record<string, ReceiptOpenRow>>({});

  useEffect(() => {
    try {
      const ls = window.localStorage;
      const keys: string[] = [];
      for (let i = 0; i < ls.length; i++) {
        const k = ls.key(i);
        if (k) keys.push(k);
      }
      const now = new Date();
      setDevice(
        buildDeviceResumeItems(keys, orgId, (key, kind) => {
          const v = VALIDATORS[kind];
          const d = parseDraft(ls.getItem(key), kind, v.is as (x: unknown) => x is never, now);
          if (!d || (v.meaningful && !v.meaningful(d.data))) return null;
          return { savedAt: d.savedAt, openRow: d.openRow };
        }, now),
      );
      const found: Record<string, ReceiptOpenRow> = {};
      for (const it of items) {
        const row = parseReceiptOpenRow(ls.getItem(receiptOpenRowKey(orgId, it.id)));
        if (row) found[it.id] = row;
      }
      setRows(found);
    } catch {
      /* localStorage non disponibile: restano le voci del server */
    }
  }, [orgId, items]);

  const total = items.length + device.length;
  if (total === 0) return null;
  const shownServer = items.slice(0, limit);

  return (
    <section aria-label="Da riprendere" data-testid="resume-queue" className="space-y-2">
      <h2 className="text-xs font-semibold uppercase tracking-wide text-ink-muted">Da riprendere · {total}</h2>
      <ul className={cn('space-y-2', layout === 'column' && 'lg:space-y-3')}>
        {shownServer.map((it) => {
          const row = rows[it.id];
          return (
            <li
              key={it.id}
              data-testid="resume-item"
              data-owner={it.owner}
              data-receipt-id={it.id}
              className="rounded-2xl border border-border bg-surface-2 p-4 space-y-2.5"
            >
              <div className="flex items-start gap-3">
                <Package size={18} aria-hidden="true" className="mt-0.5 shrink-0 text-ink-muted" />
                <div className="min-w-0 flex-1">
                  <p className="font-semibold text-ink truncate">{it.title}</p>
                  <p className="text-sm text-ink-muted">
                    {it.openedLabel ?? `Aperto ${it.ownerLabel}`} · salvato {it.savedLabel}
                  </p>
                  <p className="text-sm text-ink mt-0.5">
                    {row ? (
                      <>
                        Riga aperta: <strong>{row.label}</strong> <span className="text-ink-muted">(su questo dispositivo)</span> ·{' '}
                      </>
                    ) : null}
                    {it.detail}
                  </p>
                </div>
              </div>
              <div className="flex gap-2">
                <Link
                  href={row ? `${it.href}#receipt-line-${row.lineId}` : it.href}
                  className="flex min-h-[48px] flex-1 items-center justify-center rounded-xl bg-primary px-4 text-md font-semibold text-primary-fg hover:bg-primary-hover"
                >
                  {row ? 'Riprendi dalla riga' : 'Riprendi'}
                </Link>
                <Link
                  href={it.href}
                  className="flex min-h-[48px] items-center rounded-xl border border-border px-4 text-sm font-semibold text-ink hover:bg-surface-offset"
                >
                  Dettaglio
                </Link>
              </div>
            </li>
          );
        })}
        {device.map((d) => (
          <li
            key={d.key}
            data-testid="resume-device-item"
            className="flex items-center gap-3 rounded-2xl border border-border bg-surface-2 p-4"
          >
            <Smartphone size={18} aria-hidden="true" className="shrink-0 text-ink-muted" />
            <div className="min-w-0 flex-1">
              <p className="font-semibold text-ink truncate">{d.title}</p>
              <p className="text-sm text-ink-muted">
                Salvata {d.savedLabel} · {d.detail}
              </p>
            </div>
            <Link
              href={d.href}
              className="inline-flex min-h-[44px] items-center rounded-xl border border-border px-4 text-sm font-semibold text-ink hover:bg-surface-offset"
            >
              Riprendi
            </Link>
          </li>
        ))}
      </ul>
      {items.length > limit && (
        <Link href={moreHref} className="inline-block text-xs font-semibold text-primary hover:underline">
          Altri {items.length - limit} ricevimenti da riprendere →
        </Link>
      )}
      <p className="text-xs text-ink-muted">
        I ricevimenti sono sul server e li vede tutta l&apos;organizzazione. Vendite, piani, carrelli e conteggi in
        bozza restano su questo dispositivo: un collega non li vede.
      </p>
    </section>
  );
}
