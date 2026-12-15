'use client';

import Link from 'next/link';
import { useEffect, useId, useRef, useState } from 'react';
import { Activity, Bell, Boxes, CheckCheck, ChevronRight } from 'lucide-react';
import { useNotices } from './NoticeProvider';
import { CUSTOMER_NOTICES } from '@/components/layout/navConfig';

const button = 'relative inline-flex size-11 shrink-0 items-center justify-center rounded-lg text-ink-muted hover:text-ink hover:bg-surface-offset transition-colors';
const row = 'flex min-h-11 items-center gap-3 px-4 py-3 hover:bg-surface-offset';

export function NotificationBell({ supplier = false }: { supplier?: boolean }) {
  if (supplier) return (
    <Link href="/supplier/orders" className={button} aria-label="Ordini da evadere">
      <Bell size={18} aria-hidden="true" />
    </Link>
  );
  return <CustomerBell />;
}

function CustomerBell() {
  const { total, stock, unread, partial, readAll, pending, error } = useNotices();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useId();
  useEffect(() => {
    if (!open) return;
    function outside(e: Event) {
      if (e.target instanceof Node && !root.current?.contains(e.target)) setOpen(false);
    }
    function escape(e: KeyboardEvent) {
      if (e.key !== 'Escape') return;
      setOpen(false);
      trigger.current?.focus();
    }
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);

  const summary = total ? `${total} da leggere` : partial ? 'Dati incompleti' : 'Tutto letto';
  const actionLabel = pending ? 'Aggiorno…' : total ? 'Leggi tutto' : summary;
  return (
    <div ref={root} className="shrink-0 lg:relative">
      <button ref={trigger} type="button" className={button} title="Notifiche" aria-label={`Notifiche · ${summary}`}
        aria-expanded={open} aria-controls={open ? panel : undefined} onClick={() => setOpen(v => !v)}>
        <Bell size={18} aria-hidden="true" />
        {total > 0 && <span data-testid="notice-count" aria-hidden="true"
          className="absolute right-0 top-0 h-5 min-w-5 rounded-full bg-danger px-1 text-center text-xs font-bold leading-5 text-danger-fg">
          {total > 99 ? '99+' : total}
        </span>}
      </button>
      {open && (
        <section id={panel} aria-label="Notifiche" className="absolute inset-x-2 top-full z-50 mt-1 max-h-[75dvh] overflow-y-auto rounded-xl border border-border bg-surface-2 shadow-lg lg:left-auto lg:right-0 lg:w-96">
          <div className="flex flex-wrap items-center justify-between gap-x-2 border-b border-divider px-4 py-2">
            <h2 className="font-bold text-ink">Notifiche</h2>
            <button type="button" aria-label={actionLabel} onClick={() => readAll()} disabled={pending || !total}
              className="inline-flex min-h-11 items-center gap-1.5 rounded-lg text-sm font-bold text-primary hover:underline disabled:text-ink-muted disabled:no-underline">
              <CheckCheck size={17} aria-hidden="true" />
              <span role="status">{actionLabel}</span>
            </button>
          </div>
          {error && <p role="alert" className="px-4 pt-2 text-sm text-danger">{error}</p>}
          <Link className={row} href={CUSTOMER_NOTICES.href} onClick={() => setOpen(false)}>
            <Activity size={19} aria-hidden="true" />
            <span className="flex-1">Avvisi</span>
            <span className="text-sm text-ink-muted">{unread === null ? 'Non disponibili' : unread ? unread + ' da leggere' : 'Tutti letti'}</span>
            <ChevronRight size={16} aria-hidden="true" />
          </Link>
          <Link className={row} href="/inventory" onClick={() => setOpen(false)}>
            <Boxes size={19} aria-hidden="true" />
            <span className="flex-1">Scorte</span>
            <span className="text-sm text-ink-muted">{stock === null ? 'Non disponibili' : stock ? stock + ' da leggere' : 'Nessuna novità'}</span>
            <ChevronRight size={16} aria-hidden="true" />
          </Link>
          <p className="border-t border-divider px-4 py-3 text-xs text-ink-muted">
            {unread ? 'Gli avvisi vengono segnati come letti per la pasticceria. ' : ''}
            Le scorte da controllare restano in Magazzino.
          </p>
        </section>
      )}
    </div>
  );
}
