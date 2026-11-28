'use client';

// =============================================================================
// useWorkDraft — ADR 011 (D2 = C): bozza SUL SERVER per piano di produzione e
// revisione import. Stessa interfaccia di useDeviceDraft (il form non cambia):
//   * all'apertura la bozza arriva dal server (`initial`, letta dalla pagina) e
//     si riprende anche da un altro browser o telefono dello stesso utente;
//   * una vecchia bozza V5 rimasta su questo dispositivo viene proposta una
//     volta e, se ripresa, passa al server (poi la copia locale si cancella);
//   * salvataggio con debounce via /api/work-drafts (RPC save_work_draft):
//     solo il proprietario la scrive; l'esito «non salvata» è dichiarato;
//   * `requestKey` stabile per tutta la bozza (ADR 008), rinnovata da clear().
// P3 (Chiusura P0):
//   * lettura della bozza server FALLITA ≠ nessuna bozza: con `serverState:
//     'unavailable'` non si salva nulla sul server (l'upsert sostituirebbe la
//     bozza esistente) e il form lo dice;
//   * la copia V5 sul dispositivo si cancella solo DOPO che il server ha
//     confermato il salvataggio (prima veniva tolta subito: con un errore del
//     backend si perdeva l'unica copia);
//   * la copia V5 è di origine non verificabile (`pendingOrigin: 'legacy'`).
// =============================================================================

import { useCallback, useEffect, useRef, useState } from 'react';
import { newRequestKey, parseDraft, type DeviceDraft, type DraftOrigin } from '@/lib/device-draft';
import { discardWorkDraftRemote, saveWorkDraftRemote, type SaveWorkDraftResult } from '@/lib/work-draft-client';
import type { DeviceDraftApi } from './useDeviceDraft';
import { draftSaveDecision } from '@/lib/draft-baseline';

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
  /** Salvataggio sul server in corso (es. migrazione della copia del dispositivo). */
  saving: boolean;
}

export const WORK_DRAFT_UNAVAILABLE =
  'La bozza salvata sul server non si è potuta leggere: per non sovrascriverla, le modifiche di questa pagina non vengono salvate come bozza. Ricarica la pagina tra poco.';

export function useWorkDraft<T>(opts: {
  kind: 'plan' | 'recipe-import';
  initial: ServerDraftSnapshot | null;
  /** Esito della lettura della bozza sul server fatta dalla pagina. */
  serverState?: 'loaded' | 'unavailable';
  isData: (x: unknown) => x is T;
  isMeaningful?: (d: T) => boolean;
  saveInitial?: boolean;
  /** Chiave della bozza V5 sul dispositivo, da migrare al server. */
  legacyStorageKey?: string;
}): WorkDraftApi<T> {
  const { kind, initial, isData, isMeaningful, saveInitial = false, legacyStorageKey, serverState = 'loaded' } = opts;
  const serverBlocked = serverState === 'unavailable';
  const [pending, setPending] = useState<DeviceDraft<T> | null>(null);
  const [pendingFrom, setPendingFrom] = useState<'server' | 'device' | null>(null);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(serverBlocked ? WORK_DRAFT_UNAVAILABLE : null);
  const [saving, setSaving] = useState(false);
  const [decided, setDecided] = useState(false);
  const [requestKey, setRequestKey] = useState<string>(() => initial?.requestKey ?? newRequestKey());
  const baseline = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const seq = useRef(0);

  useEffect(() => {
    if (serverBlocked) {
      // Nessuna proposta di ripresa né migrazione: non sappiamo cosa c'è sul server.
      setDecided(true);
      return;
    }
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Pulizia del timer allo smontaggio, registrata sempre (prima l'effetto
  // usciva prima di registrarla quando c'era una bozza da riprendere).
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  const removeLegacy = useCallback(() => {
    if (!legacyStorageKey) return;
    try {
      window.localStorage.removeItem(legacyStorageKey);
    } catch {
      /* niente da fare */
    }
  }, [legacyStorageKey]);

  /** true = il server ha confermato QUESTO salvataggio. */
  const push = useCallback(
    async (data: T, openRow: string | null, key: string): Promise<boolean> => {
      if (serverBlocked) return false;
      const mine = ++seq.current;
      // P3: fetch con timeout verso /api/work-drafts (lib/work-draft-client): un errore di
      // rete è un esito «non salvata», non un'eccezione che arriva all'error boundary.
      const res: SaveWorkDraftResult = await saveWorkDraftRemote({ kind, payload: data, openRow, requestKey: key });
      if (mine !== seq.current) return false; // un salvataggio più recente è già partito
      if (res.status === 'saved') {
        setSavedAt(res.savedAt);
        setError(null);
        return true;
      }
      setError(res.error);
      return false;
    },
    [kind, serverBlocked],
  );

  const resume = useCallback(() => {
    const d = pending;
    if (d?.requestKey) setRequestKey(d.requestKey);
    setPending(null);
    setDecided(true);
    if (d) {
      baseline.current = JSON.stringify(d.data);
      if (pendingFrom === 'device') {
        // La copia del dispositivo resta finché il server non conferma.
        setSavedAt(null);
        setSaving(true);
        void push(d.data, d.openRow, d.requestKey ?? requestKey).then((ok) => {
          setSaving(false);
          if (ok) removeLegacy();
        });
      } else {
        setSavedAt(d.savedAt);
      }
    }
    setPendingFrom(null);
    return d;
  }, [pending, pendingFrom, push, removeLegacy, requestKey]);

  const discard = useCallback(() => {
    if (pendingFrom === 'server' && !serverBlocked) void discardWorkDraftRemote(kind);
    removeLegacy();
    setPending(null);
    setPendingFrom(null);
    setDecided(true);
    setSavedAt(null);
  }, [kind, pendingFrom, removeLegacy, serverBlocked]);

  const save = useCallback(
    (data: T, openRow: string | null = null) => {
      if (serverBlocked) return;
      const step = draftSaveDecision(baseline.current, JSON.stringify(data), { decided, saveInitial, savedAt });
      baseline.current = step.baseline;
      if (!step.save) return;
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        if (isMeaningful && !isMeaningful(data)) {
          seq.current++;
          void discardWorkDraftRemote(kind);
          setSavedAt(null);
          return;
        }
        void push(data, openRow, requestKey);
      }, 800);
    },
    [decided, isMeaningful, kind, push, requestKey, saveInitial, savedAt, serverBlocked],
  );

  const clear = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    seq.current++;
    if (!serverBlocked) void discardWorkDraftRemote(kind);
    removeLegacy();
    setSavedAt(null);
    setPending(null);
    setPendingFrom(null);
    baseline.current = null;
    setRequestKey(newRequestKey());
  }, [kind, removeLegacy, serverBlocked]);

  const pendingOrigin: DraftOrigin | null = pendingFrom === 'server' ? 'mine' : pendingFrom === 'device' ? 'legacy' : null;
  return { pending, pendingFrom, pendingOrigin, savedAt, available: error === null, error, saving, requestKey, resume, discard, save, clear };
}
