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
import { newRequestKey, parseDraft, serializeDraft, type DeviceDraft, type DraftKind, type DraftOrigin } from '@/lib/device-draft';
import { draftSaveDecision } from '@/lib/draft-baseline';

export interface DeviceDraftApi<T> {
  /** Bozza trovata all'apertura, in attesa di «Riparti» / «Scarta». */
  pending: DeviceDraft<T> | null;
  /**
   * P3: di chi è la bozza in attesa. `legacy` = salvata con la chiave V5 senza utente:
   * su un dispositivo condiviso potrebbe essere di un'altra persona (il form lo dice).
   */
  pendingOrigin: DraftOrigin | null;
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
  /** Chiave v2 (con utente): `draftStorageKey(kind, orgId, userId, scope)`. */
  storageKey: string;
  /** Chiave V5 senza utente (`legacyDraftStorageKey`): letta solo se manca la v2. */
  legacyStorageKey?: string;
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
  const { kind, storageKey, legacyStorageKey, isData, isMeaningful, saveInitial = false } = opts;
  const [pending, setPending] = useState<DeviceDraft<T> | null>(null);
  const [pendingOrigin, setPendingOrigin] = useState<DraftOrigin | null>(null);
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
        setPendingOrigin('mine');
        return;
      }
      if (!d) window.localStorage.removeItem(storageKey);
      if (legacyStorageKey) {
        const l = parseDraft<T>(window.localStorage.getItem(legacyStorageKey), kind, isData);
        if (l && (!isMeaningful || isMeaningful(l.data))) {
          setPending(l);
          setPendingOrigin('legacy');
          return;
        }
        if (!l) window.localStorage.removeItem(legacyStorageKey);
      }
      setDecided(true);
    } catch {
      setAvailable(false);
      setDecided(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storageKey]);

  // Pulizia del timer allo smontaggio, registrata sempre (P3: prima l'effetto
  // usciva prima di registrarla quando c'era una bozza da riprendere).
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  const resume = useCallback(() => {
    const d = pending;
    if (d?.requestKey) setRequestKey(d.requestKey);
    setPending(null);
    setDecided(true);
    if (d) {
      setSavedAt(d.savedAt);
      baseline.current = JSON.stringify(d.data);
      if (pendingOrigin === 'legacy' && legacyStorageKey) {
        // Ripresa esplicita di una bozza V5: da ora è di chi l'ha ripresa (chiave v2).
        // La copia v1 si toglie solo dopo che la v2 è scritta.
        try {
          window.localStorage.setItem(storageKey, serializeDraft(kind, d.data, { openRow: d.openRow, requestKey: d.requestKey }));
          window.localStorage.removeItem(legacyStorageKey);
        } catch {
          setAvailable(false);
        }
      }
    }
    setPendingOrigin(null);
    return d;
  }, [pending, pendingOrigin, legacyStorageKey, storageKey, kind]);

  const discard = useCallback(() => {
    try {
      window.localStorage.removeItem(pendingOrigin === 'legacy' && legacyStorageKey ? legacyStorageKey : storageKey);
    } catch {
      /* niente da fare */
    }
    setPending(null);
    setPendingOrigin(null);
    setDecided(true);
    setSavedAt(null);
  }, [storageKey, legacyStorageKey, pendingOrigin]);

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
    setPendingOrigin(null);
    baseline.current = null;
    setRequestKey(newRequestKey());
  }, [storageKey]);

  return { pending, pendingOrigin, savedAt, available, requestKey, resume, discard, save, clear };
}
