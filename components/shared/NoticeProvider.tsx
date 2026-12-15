'use client';

import { createContext, useContext, useEffect, useState, useTransition, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { markAllActivityReadAction } from '@/modules/activity/actions';
import { noticeCounts, readStockKeys } from '@/lib/notice-state';
import { IDLE_STATE } from '@/lib/utils';

type Notices = ReturnType<typeof noticeCounts> & {
  pending: boolean;
  error: string | null;
  readAll: (feedCount?: number) => void;
};

const NoticeContext = createContext<Notices | null>(null);

export function useNotices() {
  const value = useContext(NoticeContext);
  if (!value) throw new Error('NoticeProvider mancante');
  return value;
}

export function NoticeProvider({ scope, stockKeys, unread, children }: {
  scope: string; stockKeys: string[] | null; unread: number | null; children: ReactNode;
}) {
  const storageKey = 'bakeryos:stock-notices:v1:' + scope;
  const [seen, setSeen] = useState<Set<string> | null>(null);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();

  useEffect(() => {
    try { setSeen(readStockKeys(localStorage.getItem(storageKey))); }
    catch { setSeen(new Set()); }
  }, [storageKey]);

  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key !== storageKey) return;
      setSeen(readStockKeys(event.newValue));
      if (unread) router.refresh();
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, [storageKey, router, unread]);

  const counts = noticeCounts(stockKeys, seen ?? new Set(stockKeys ?? []), unread);

  function readAll(feedCount = unread ?? 0) {
    if (pending) return;
    setError(null);
    start(async () => {
      if (feedCount > 0) {
        try {
          const result = await markAllActivityReadAction(IDLE_STATE, new FormData());
          if (result.status !== 'success') {
            setError(result.status === 'error' ? result.error : 'Riprova tra poco.');
            return;
          }
        } catch {
          setError('Lettura non confermata. Riprova.');
          return;
        }
      }
      // Solo le versioni presenti al tocco. Un aggiornamento arrivato nel frattempo rimane nuovo.
      if (stockKeys) {
        setSeen(new Set(stockKeys));
        try { localStorage.setItem(storageKey, JSON.stringify(stockKeys)); }
        catch { setError('La lettura delle scorte vale solo per questa sessione.'); }
      }
    });
  }

  return <NoticeContext.Provider value={{ ...counts, readAll, pending, error }}>{children}</NoticeContext.Provider>;
}
