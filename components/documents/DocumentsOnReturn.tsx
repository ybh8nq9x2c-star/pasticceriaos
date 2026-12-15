'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';

/** Un DDT può essere stato salvato su Telegram mentre l'elenco era già aperto. */
export function DocumentsOnReturn() {
  const router = useRouter();
  useEffect(() => {
    let away = document.hidden || !document.hasFocus();
    const leave = () => { away = true; };
    const resume = () => {
      if (document.hidden) return leave();
      if (!away || !navigator.onLine) return;
      away = false;
      router.refresh();
    };
    window.addEventListener('blur', leave);
    window.addEventListener('focus', resume);
    window.addEventListener('online', resume);
    document.addEventListener('visibilitychange', resume);
    return () => {
      window.removeEventListener('blur', leave);
      window.removeEventListener('focus', resume);
      window.removeEventListener('online', resume);
      document.removeEventListener('visibilitychange', resume);
    };
  }, [router]);
  return null;
}
