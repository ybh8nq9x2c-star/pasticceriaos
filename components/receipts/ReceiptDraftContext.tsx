'use client';

// =============================================================================
// <ReceiptDraftProvider> — V2 (UX-04/UX-15): la conferma lavora sulla versione
// SALVATA. Ogni riga registra qui se ha modifiche non salvate e come salvarle;
// «Conferma e aggiorna magazzino» prima salva le righe in sospeso e solo se
// tutte riescono chiama la RPC di completamento. Nessun dato di dominio qui:
// solo lo stato di salvataggio della bozza lato client.
// =============================================================================

import { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react';

type Flush = () => Promise<boolean>;

interface DraftApi {
  /** La riga dichiara di avere modifiche non salvate (o di non averne più). */
  setDirty: (lineId: string, dirty: boolean) => void;
  /** La riga registra la funzione che salva le sue modifiche. */
  registerFlush: (lineId: string, flush: Flush | null) => void;
  dirtyCount: number;
  /** Salva tutte le righe in sospeso. true = tutte salvate. */
  flushAll: () => Promise<boolean>;
}

const DraftContext = createContext<DraftApi | null>(null);

export function ReceiptDraftProvider({ children }: { children: React.ReactNode }) {
  const [dirty, setDirtyState] = useState<ReadonlySet<string>>(new Set());
  const flushes = useRef(new Map<string, Flush>());

  const setDirty = useCallback((lineId: string, isDirty: boolean) => {
    setDirtyState((prev) => {
      if (prev.has(lineId) === isDirty) return prev;
      const next = new Set(prev);
      if (isDirty) next.add(lineId);
      else next.delete(lineId);
      return next;
    });
  }, []);

  const registerFlush = useCallback((lineId: string, flush: Flush | null) => {
    if (flush) flushes.current.set(lineId, flush);
    else flushes.current.delete(lineId);
  }, []);

  const flushAll = useCallback(async () => {
    const pending = [...dirty].map((id) => flushes.current.get(id)).filter((f): f is Flush => !!f);
    if (pending.length === 0) return true;
    const results = await Promise.all(pending.map((f) => f()));
    return results.every(Boolean);
  }, [dirty]);

  const api = useMemo<DraftApi>(
    () => ({ setDirty, registerFlush, dirtyCount: dirty.size, flushAll }),
    [setDirty, registerFlush, dirty, flushAll],
  );

  return <DraftContext.Provider value={api}>{children}</DraftContext.Provider>;
}

/** Fuori dal provider (es. viste di sola lettura) restituisce un'API inerte. */
export function useReceiptDraft(): DraftApi {
  return (
    useContext(DraftContext) ?? {
      setDirty: () => {},
      registerFlush: () => {},
      dirtyCount: 0,
      flushAll: async () => true,
    }
  );
}
