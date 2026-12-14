'use client';

import { usePathname, useSearchParams } from 'next/navigation';
import { navigationPath } from './navConfig';

/** Stessa chiave per selezione nel menu, titolo mobile e percorso desktop. */
export function useNavigationPath() {
  const pathname = usePathname();
  const search = useSearchParams();
  return navigationPath(pathname, search);
}
