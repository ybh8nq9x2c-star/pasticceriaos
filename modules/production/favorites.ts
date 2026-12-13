import { z } from 'zod';

export const favoriteIds = z.array(z.string().uuid()).max(4)
  .refine(ids => new Set(ids).size === ids.length);

export function favoritesCookie(session: { organizationId: string; userId: string }) {
  return `produzione-${session.organizationId}-${session.userId}`;
}

export function readFavorites(raw?: string): string[] {
  const result = favoriteIds.safeParse(raw?.split(','));
  return result.success ? result.data : [];
}
