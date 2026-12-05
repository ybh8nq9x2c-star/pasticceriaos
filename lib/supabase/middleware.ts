// =============================================================================
// lib/supabase/middleware.ts
// Client Supabase per middleware Next.js. Gestisce il refresh sessione.
// =============================================================================
import { createServerClient } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';
import type { Database } from '@/lib/database.types';
import { verifyUserWithSpeculation, type VerifiedIdentity } from './speculative-identity';

type CookieToSet = { name: string; value: string; options?: Record<string, unknown> };

export type MiddlewareSupabase = ReturnType<typeof createServerClient<Database>>;

/**
 * Supabase session refresh for middleware.
 * Must be called on every request to keep the session token fresh.
 * `speculate` (facoltativo): letture pure che dipendono solo dall'id utente, eseguite insieme alla
 * verifica Auth (lib/supabase/speculative-identity.ts); il risultato torna solo se la verifica riesce.
 */
export async function updateSession<T = never>(
  request: NextRequest,
  speculate?: (supabase: MiddlewareSupabase, userId: string) => Promise<T>,
) {
  let supabaseResponse = NextResponse.next({ request });

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  if (!supabaseUrl || !supabaseAnonKey) {
    throw new Error(
      'Missing Supabase env vars: NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY ' +
        'must be set at build time (Railway → Variables) and the app rebuilt.',
    );
  }

  const supabase = createServerClient<Database>(
    supabaseUrl,
    supabaseAnonKey,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet: CookieToSet[]) {
          cookiesToSet.forEach(({ name, value }: CookieToSet) =>
            request.cookies.set(name, value)
          );
          supabaseResponse = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }: CookieToSet) =>
            supabaseResponse.cookies.set(name, value, options)
          );
        },
      },
    }
  );

  // Refresh session — do NOT remove this. (Refresh in getSession, poi verifica col server Auth.)
  let user: VerifiedIdentity<T>['user'];
  let speculative: VerifiedIdentity<T>['speculative'] = null;
  if (speculate) {
    ({ user, speculative } = await verifyUserWithSpeculation(supabase, (id) => speculate(supabase, id)));
  } else {
    ({ data: { user } } = await supabase.auth.getUser());
  }

  // `supabaseResponse` va letto DOPO le chiamate: il refresh lo ricrea in setAll.
  return { supabaseResponse, user, supabase, speculative };
}
