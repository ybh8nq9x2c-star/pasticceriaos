'use client';

// =============================================================================
// useWorkDraft — ADR 011 (D2 = C): bozza SUL SERVER per piano di produzione e
// revisione import. Stessa interfaccia di useDeviceDraft (il form non cambia):
//   * all'apertura la bozza arriva dal server (`initial`, letta dalla pagina) e
//     si riprende anche da un altro browser o telefono dello stesso utente;
//   * una vecchia bozza V5 rimasta su questo dispositivo viene proposta una
//     volta e, se ripresa, passa al server (poi la copia locale si cancella);
//   * salvataggio con debounce tramite server action (RPC save_work_draft):
//     solo il proprietario la scrive; l'esito «non salvata» è dichiarato;
//   * `requestKey` stabile per tutta la bozza (ADR 008), rinnovata da clear().
// =============================================================================

import { useCallback, useEffect, useRef, useState } from 'react';
import { newRequestKey, parseDraft, type DeviceDraft } from '@/lib/device-draft';
import { saveWorkDraftAction, discardWorkDraftAction } from '@/modules/work-drafts/actions';
import type { DeviceDraftApi } from './useDeviceDraft';

export interface ServerDraftSnapshot {
  payload: unknown;
  openRow: string | null;
  requestKey: string | null;
  updatedAt: string;
}

export interface WorkDraftApi<T> extends DeviceDraftApi<T> {
  /** Dove vive la bozza in attesa di ripresa: server o (vecchia) copia del dispositivo. */
  pendingFrom: 'server' | 'device' | null;
  error: string | null;
}

export function useWorkDraft<T>(opts: {
  kind: 'plan' | 'recipe-import';
  initial: ServerDraftSnapshot | null;
  isData: (x: unknown) => x is T;
  isMeaningful?: (d: T) => boolean;
  saveInitial?: boolean;
  /** Chiave della bozza V5 sul dispositivo, da migrare al server. */
  legacyStorageKey?: string;
}): WorkDraftApi<T> {
  const { kind, initial, isData, isMeaningful, saveInitial = false, legacyStorageKey } = opts;
  const [pending, setPending] = useState<DeviceDraft<T> | null>(null);
  const [pendingFrom, setPendingFrom] = useState<'server' | 'device' | null>(null);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [decided, setDecided] = useState(false);
  const [requestKey, setRequestKey] = useState<string>(() => initial?.requestKey ?? newRequestKey());
  const baseline = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const seq = useRef(0);

  useEffect(() => {
    if (initial && isData(initial.payload) && (!isMeaningful || isMeaningful(initial.payload))) {
      setPending({ v: 1, kind, savedAt: initial.updatedAt, openRow: initial.openRow, requestKey: initial.requestKey, data: initial.payload });
      setPendingFrom('server');
      return;
    }
    if (legacyStorageKey) {
      try {
        const d = parseDraft<T>(window.localStorage.getItem(legacyStorageKey), kind, isData);
        if (d && (!isMeaningful || isMeaningful(d.data))) {
          setPending(d);
          setPendingFrom('device');
          return;
        }
      } catch {
        /* localStorage non disponibile: niente da migrare */
      }
    }
    setDecided(true);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const removeLegacy = useCallback(() => {
    if (!legacyStorageKey) return;
    try {
      window.localStorage.removeItem(legacyStorageKey);
    } catch {
      /* niente da fare */
    }
  }, [legacyStorageKey]);

  const push = useCallback(
    async (data: T, openRow: string | null, key: string) => {
      const mine = ++seq.current;
      const res = await saveWorkDraftAction({ kind, payload: data, openRow, requestKey: key });
      if (mine !== seq.current) return; // un salvataggio più recente è già partito
      if (res.status === 'saved') {
        setSavedAt(res.savedAt);
        setError(null);
      } else {
        setError(res.error);
      }
    },
    [kind],
  );

  const resume = useCallback(() => {
    const d = pending;
    if (d?.requestKey) setRequestKey(d.requestKey);
    setPending(null);
    setDecided(true);
    if (d) {
      setSavedAt(d.savedAt);
      baseline.current = JSON.stringify(d.data);
      if (pendingFrom === 'device') {
        void push(d.data, d.openRow, d.requestKey ?? requestKey);
        removeLegacy();
      }
    }
    setPendingFrom(null);
    return d;
  }, [pending, pendingFrom, push, removeLegacy, requestKey]);

  const discard = useCallback(() => {
    if (pendingFrom === 'server') void discardWorkDraftAction(kind);
    removeLegacy();
    setPending(null);
    setPendingFrom(null);
    setDecided(true);
    setSavedAt(null);
  }, [kind, pendingFrom, removeLegacy]);

  const save = useCallback(
    (data: T, openRow: string | null = null) => {
      const json = JSON.stringify(data);
      // Il riferimento è il form com'era all'apertura, preso al primo render anche
      // prima di decidere sulla bozza: altrimenti la prima modifica diventerebbe il
      // riferimento e non verrebbe salvata.
      if (baseline.current === null) {
        baseline.current = json;
        if (!decided || !saveInitial) return;
      } else {
        if (!decided) return;
        if (json === baseline.current && savedAt === null) return;
      }
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        if (isMeaningful && !isMeaningful(data)) {
          seq.current++;
          void discardWorkDraftAction(kind);
          setSavedAt(null);
          return;
        }
        void push(data, openRow, requestKey);
      }, 800);
    },
    [decided, isMeaningful, kind, push, requestKey, saveInitial, savedAt],
  );

  const clear = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    seq.current++;
    void discardWorkDraftAction(kind);
    removeLegacy();
    setSavedAt(null);
    setPending(null);
    setPendingFrom(null);
    baseline.current = null;
    setRequestKey(newRequestKey());
  }, [kind, removeLegacy]);

  return { pending, pendingFrom, savedAt, available: error === null, error, requestKey, resume, discard, save, clear };
}
