'use client';

// =============================================================================
// <ClearDeviceDraft> — V5: chiude la bozza del dispositivo quando l'esito
// positivo arriva con un redirect della Server Action (il form non può farlo
// prima: se l'invio fallisce la bozza deve restare). Rende solo una nota.
// P3 round 2: chiude SOLO la copia v2 (con utente), cioè quella su cui il form ha
// lavorato: una v1 ripresa è già passata alla v2 (useDeviceDraft.resume), una v1
// mai proposta né ripresa è un'altra bozza e resta.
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
