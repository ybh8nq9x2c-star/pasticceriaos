'use client';

// =============================================================================
// <ClearDeviceDraft> — V5: chiude la bozza del dispositivo quando l'esito
// positivo arriva con un redirect della Server Action (il form non può farlo
// prima: se l'invio fallisce la bozza deve restare). Rende solo una nota.
// =============================================================================

import { useEffect, useState } from 'react';

export function ClearDeviceDraft({ storageKey, legacyStorageKey, note }: { storageKey: string; legacyStorageKey?: string; note?: string }) {
  const [cleared, setCleared] = useState(false);
  useEffect(() => {
    try {
      for (const k of legacyStorageKey ? [storageKey, legacyStorageKey] : [storageKey]) {
        if (window.localStorage.getItem(k) !== null) {
          window.localStorage.removeItem(k);
          setCleared(true);
        }
      }
    } catch {
      /* storage non disponibile: niente da chiudere */
    }
  }, [storageKey, legacyStorageKey]);
  if (!cleared || !note) return null;
  return (
    <p role="status" className="text-xs text-ink-muted">
      {note}
    </p>
  );
}
