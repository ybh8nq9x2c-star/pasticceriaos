'use client';

// =============================================================================
// useDialogFocus — fuoco da tastiera per i pannelli sovrapposti (Modal, menu «Altro»).
// Mentre `open`: Tab e Maiusc+Tab girano dentro `ref` (ultimo → primo e viceversa), il resto
// della pagina sotto il velo non si raggiunge. Alla chiusura il fuoco torna all'elemento che
// lo aveva all'apertura (di norma il comando che ha aperto il pannello), se è ancora nella pagina.
// Esc, blocco dello scorrimento e fuoco iniziale restano ai componenti.
// =============================================================================

import { useEffect, type RefObject } from 'react';

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), ' +
  'textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';

function focusables(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden',
  );
}

export function useDialogFocus(ref: RefObject<HTMLElement | null>, open: boolean) {
  useEffect(() => {
    if (!open) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    function onKey(e: KeyboardEvent) {
      const root = ref.current;
      if (e.key !== 'Tab' || !root) return;
      const items = focusables(root);
      if (items.length === 0) { e.preventDefault(); return; }
      const first = items[0];
      const last = items[items.length - 1];
      const active = document.activeElement;
      const inside = active instanceof Node && root.contains(active);
      // Il pannello stesso (tabIndex -1, fuoco iniziale del Modal) conta come «prima del primo».
      if (e.shiftKey && (!inside || active === first || !items.includes(active as HTMLElement))) {
        e.preventDefault(); last.focus();
      } else if (!e.shiftKey && (!inside || active === last)) {
        e.preventDefault(); first.focus();
      }
    }
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      if (opener && opener.isConnected && opener !== document.body) opener.focus({ preventScroll: true });
    };
  }, [ref, open]);
}
