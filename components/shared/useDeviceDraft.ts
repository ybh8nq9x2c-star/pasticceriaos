'use client';

// =============================================================================
// useDeviceDraft — V5: bozza su QUESTO dispositivo (localStorage) con punto di
// ripresa. Contratto puro in lib/device-draft.ts.
//   * all'apertura, se c'è una bozza valida e non vuota → `pending` (il form
//     chiede «Riparti» / «Scarta»); finché non si decide NON si sovrascrive;
//   * poi salva (debounce) solo quando i dati cambiano rispetto all'apertura:
//     un form appena precompilato non diventa una «bozza» da riprendere;
//   * `requestKey` resta stabile per tutta la bozza (retry senza duplicare) e
//     si rinnova con `clear()` dopo l'esito positivo.
// localStorage non disponibile (privacy mode, quota) ⇒ `available = false`:
// il form lo dice invece di promettere un salvataggio che non c'è.
// =============================================================================

import { useCallback, useEffect, useRef, useState } from 'react';
import { newRequestKey, parseDraft, serializeDraft, type DeviceDraft, type DraftKind } from '@/lib/device-draft';
import { draftSaveDecision } from '@/lib/draft-baseline';

export interface DeviceDraftApi<T> {
  /** Bozza trovata all'apertura, in attesa di «Riparti» / «Scarta». */
  pending: DeviceDraft<T> | null;
  /** Ultimo salvataggio di questa sessione (ISO) o null. */
  savedAt: string | null;
  available: boolean;
  requestKey: string;
  resume: () => DeviceDraft<T> | null;
  discard: () => void;
  save: (data: T, openRow?: string | null) => void;
  /** Dopo l'esito positivo: cancella la bozza e rinnova la chiave. */
  clear: () => void;
}

export function useDeviceDraft<T>(opts: {
  kind: DraftKind;
  storageKey: string;
  isData: (x: unknown) => x is T;
  isMeaningful?: (d: T) => boolean;
  /** Chiave di richiesta già nota (es. idempotency key del composer). */
  initialRequestKey?: string;
  /**
   * Salva anche la prima istantanea (es. revisione import appena letta: il
   * lavoro dell'analisi vale già una bozza). Default false.
   */
  saveInitial?: boolean;
}): DeviceDraftApi<T> {
  const { kind, storageKey, isData, isMeaningful, saveInitial = false } = opts;
  const [pending, setPending] = useState<DeviceDraft<T> | null>(null);
  const [savedAt, setSavedAt] = useState<string | null>(null);
  const [available, setAvailable] = useState(true);
  const [decided, setDecided] = useState(false);
  const [requestKey, setRequestKey] = useState<string>(() => opts.initialRequestKey ?? newRequestKey());
  const baseline = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    try {
      const d = parseDraft<T>(window.localStorage.getItem(storageKey), kind, isData);
      if (d && (!isMeaningful || isMeaningful(d.data))) {
        setPending(d);
      } else {
        if (!d) window.localStorage.removeItem(storageKey);
        setDecided(true);
      }
    } catch {
      setAvailable(false);
      setDecided(true);
    }
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storageKey]);

  const resume = useCallback(() => {
    const d = pending;
    if (d?.requestKey) setRequestKey(d.requestKey);
    setPending(null);
    setDecided(true);
    if (d) {
      setSavedAt(d.savedAt);
      baseline.current = JSON.stringify(d.data);
    }
    return d;
  }, [pending]);

  const discard = useCallback(() => {
    try {
      window.localStorage.removeItem(storageKey);
    } catch {
      /* niente da fare */
    }
    setPending(null);
    setDecided(true);
    setSavedAt(null);
  }, [storageKey]);

  const save = useCallback(
    (data: T, openRow: string | null = null) => {
      if (!available) return;
      // Riferimento = form all'apertura, preso anche prima della decisione sulla
      // bozza (lib/draft-baseline: prima la prima modifica andava persa).
      const step = draftSaveDecision(baseline.current, JSON.stringify(data), { decided, saveInitial, savedAt });
      baseline.current = step.baseline;
      if (!step.save) return;
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        try {
          if (isMeaningful && !isMeaningful(data)) {
            window.localStorage.removeItem(storageKey);
            setSavedAt(null);
            return;
          }
          const raw = serializeDraft(kind, data, { openRow, requestKey });
          window.localStorage.setItem(storageKey, raw);
          setSavedAt(JSON.parse(raw).savedAt);
        } catch {
          setAvailable(false);
        }
      }, 400);
    },
    [decided, available, kind, storageKey, requestKey, isMeaningful, savedAt, saveInitial],
  );

  const clear = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    try {
      window.localStorage.removeItem(storageKey);
    } catch {
      /* niente da fare */
    }
    setSavedAt(null);
    setPending(null);
    baseline.current = null;
    setRequestKey(newRequestKey());
  }, [storageKey]);

  return { pending, savedAt, available, requestKey, resume, discard, save, clear };
}
