'use client';

// Ricorda l'ultimo filtro usato in una vista di Magazzino (cookie di prima
// parte, 30 giorni). Il valore è la query già ripulita dal server
// (lib/warehouse-views.filtersQuery): qui non si legge nulla dall'indirizzo.
import { useEffect } from 'react';

export function RememberFilters({ cookie, query }: { cookie: string; query: string }) {
  useEffect(() => {
    document.cookie = query
      ? `${cookie}=${encodeURIComponent(query)}; path=/; max-age=2592000; samesite=lax`
      : `${cookie}=; path=/; max-age=0; samesite=lax`;
  }, [cookie, query]);
  return null;
}
