'use client';

// =============================================================================
// <ClearDeviceDraft> — V5: chiude la bozza del dispositivo quando l'esito
// positivo arriva con un redirect della Server Action (il form non può farlo
// prima: se l'invio fallisce la bozza deve restare). Rende solo una nota.
// =============================================================================

import { useEffect, useState } from 'react';

export function ClearDeviceDraft({ storageKey, note }: { storageKey: string; note?: string }) {
  const [cleared, setCleared] = useState(false);
  useEffect(() => {
    try {
      if (window.localStorage.getItem(storageKey) !== null) {
        window.localStorage.removeItem(storageKey);
        setCleared(true);
      }
    } catch {
      /* storage non disponibile: niente da chiudere */
    }
  }, [storageKey]);
  if (!cleared || !note) return null;
  return (
    <p role="status" className="text-xs text-ink-muted">
      {note}
    </p>
  );
}
