'use client';

import { useEffect } from 'react';

// Il frammento #cause può essere elaborato prima che la coda sia visibile.
// Al rientro dalla scheda riprendi dal documento selezionato o dal successivo.
export function DocumentQueueFocus() {
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const current = document.querySelector<HTMLElement>('[data-kind="document"] a#cause');
      if (!current) return;
      current.focus({ preventScroll: true });
      current.scrollIntoView({ block: 'center' });
    });
    return () => cancelAnimationFrame(frame);
  }, []);
  return null;
}
