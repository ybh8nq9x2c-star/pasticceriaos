'use client';

// =============================================================================
// <ResumeQueue> — V7 coda «Da riprendere» (tavole Oggi telefono/desktop),
// ADR 011 approvato (073):
//   * dal SERVER, per tutta l'organizzazione (D3 = B), le mie prima:
//     ricevimenti aperti con la riga da cui riprendere (D4 = B) e bozze di
//     piano e revisione import (D2 = C). Proprietario «da te / da un altro
//     utente» (D1 = A); una bozza di un collega si vede ma non si riprende;
//   * da QUESTO dispositivo: bozze di vendita, carrello e chiusura banco (e le
//     vecchie bozze V5 di piano/import non ancora passate al server).
// =============================================================================

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Package, Smartphone } from 'lucide-react';
import {
  buildDeviceResumeItems,
  type DeviceDraftKindV7,
  type DeviceResumeItem,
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
  userId,
  items,
  layout = 'stack',
  limit = 3,
  moreHref = '/receipts?tab=open',
}: {
  orgId: string;
  /** P3: solo le bozze del dispositivo di questo utente (più le V5 senza utente, dichiarate). */
  userId: string | null;
  items: ResumeItem[];
  layout?: 'stack' | 'column';
  limit?: number;
  moreHref?: string;
}) {
  const [device, setDevice] = useState<DeviceResumeItem[]>([]);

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
        buildDeviceResumeItems(keys, orgId, userId, (key, kind) => {
          const v = VALIDATORS[kind];
          const d = parseDraft(ls.getItem(key), kind, v.is as (x: unknown) => x is never, now);
          if (!d || (v.meaningful && !v.meaningful(d.data))) return null;
          return { savedAt: d.savedAt, openRow: d.openRow };
        }, now),
      );
    } catch {
      /* localStorage non disponibile: restano le voci del server */
    }
  }, [orgId, userId]);

  const total = items.length + device.length;
  if (total === 0) return null;
  const shownServer = items.slice(0, limit);

  return (
    <section aria-label="Da riprendere" data-testid="resume-queue" className="space-y-2">
      <h2 className="text-xs font-semibold uppercase tracking-wide text-ink-muted">Da riprendere · {total}</h2>
      <ul className={cn('space-y-2', layout === 'column' && 'lg:space-y-3')}>
        {shownServer.map((it) => {
          const row = it.lastLine;
          const isReceipt = it.href.startsWith('/receipts/');
          const resumeHref = row && row.id && isReceipt ? `${it.href}#receipt-line-${row.id}` : it.href;
          return (
            <li
              key={it.id}
              data-testid="resume-item"
              data-owner={it.owner}
              data-kind={isReceipt ? 'receipt' : it.href === '/production/new' ? 'plan' : 'recipe-import'}
              {...(isReceipt ? { 'data-receipt-id': it.id } : { 'data-draft-id': it.id })}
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
                        Riga aperta: <strong>{row.label}</strong>
                        {row.atLabel ? <span className="text-ink-muted"> ({row.atLabel})</span> : null} ·{' '}
                      </>
                    ) : null}
                    {it.detail}
                  </p>
                </div>
              </div>
              {it.canResume && (
                <div className="flex gap-2">
                  <Link
                    href={resumeHref}
                    className="flex min-h-[48px] flex-1 items-center justify-center rounded-xl bg-primary px-4 text-md font-semibold text-primary-fg hover:bg-primary-hover"
                  >
                    {row && row.id && isReceipt ? 'Riprendi dalla riga' : 'Riprendi'}
                  </Link>
                  {isReceipt && (
                    <Link
                      href={it.href}
                      className="flex min-h-[48px] items-center rounded-xl border border-border px-4 text-sm font-semibold text-ink hover:bg-surface-offset"
                    >
                      Dettaglio
                    </Link>
                  )}
                </div>
              )}
            </li>
          );
        })}
        {device.map((d) => (
          <li
            key={d.key}
            data-testid="resume-device-item"
            data-origin={d.origin}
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
          Altri {items.length - limit} da riprendere →
        </Link>
      )}
      <p className="text-xs text-ink-muted">
        Ricevimenti, piani e import in bozza sono sul server: li vede tutta l&apos;organizzazione, li riprende chi li ha
        aperti (i ricevimenti chiunque). Vendite, carrelli e conteggi del banco in bozza restano su questo dispositivo.
      </p>
    </section>
  );
}
