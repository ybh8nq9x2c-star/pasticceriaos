// =============================================================================
// middleware.ts
// Route protection + dual-workspace gating.
//
//   /login /signup /auth/callback       -> public
//   /invite/<token>                     -> open to everyone (signed in or not, with or without org):
//                                          the page itself decides what to show; the DB decides who may accept
//   /onboarding                         -> authed, org optional (account-type chosen here)
//   /supplier/*                         -> authed + org + account_type = 'supplier'
//   everything else (the (main) app)    -> authed + org + account_type = 'customer'
//
// This is the FAST first-line gate. Server-component guards
// (requireCustomerSession / requireSupplierSession) are authoritative, and RLS
// is the DB boundary. A wrong-workspace user is redirected here before the page
// renders, so no data is leaked.
// =============================================================================

import { NextResponse, type NextRequest } from 'next/server';
import { updateSession, type MiddlewareSupabase } from '@/lib/supabase/middleware';
import { gateWorkspace } from '@/lib/workspace-gate';
import { isServerToServerRoute } from '@/lib/server-routes';
import { INVITE_COOKIE, INVITE_COOKIE_MAX_AGE_S, INVITE_PREFIX, inviteTokenFromPath } from '@/lib/invite-link';

const PUBLIC_ROUTES = ['/login', '/signup', '/auth/callback', '/auth/confirm', '/auth/error'];
const SEMI_AUTH_ROUTES = ['/onboarding'];
const SUPPLIER_PREFIX = '/supplier';

function isAssetPath(pathname: string): boolean {
  return (
    pathname.startsWith('/_next') ||
    pathname.startsWith('/favicon') ||
    /\.(?:svg|png|jpg|jpeg|gif|webp|ico)$/.test(pathname)
  );
}

// Organizzazione e tipo di account: due letture pure, in parallelo fra loro (prima erano in sequenza:
// un giro di rete in più su ogni richiesta, prefetch e /api/home/pulse compresi). current_account_type
// non dipende dal risultato di org_members: senza organizzazione restituisce null e qui viene ignorato.
//
// account_type via SECURITY DEFINER RPC (typed: current_account_type è in
// database.types). MAI staccare .rpc dall'istanza: il metodo usa `this.rest`
// e una chiamata unbound crasha a runtime con
// "Cannot read properties of undefined (reading 'rest')" (500 in prod).
// Nessun log qui: l'errore dell'RPC si registra solo quando il risultato viene usato (sotto).
async function readOrgAndAccountType(supabase: MiddlewareSupabase, userId: string) {
  const memberRead = supabase
    .from('org_members')
    .select('organization_id')
    .eq('user_id', userId)
    .limit(1)
    .maybeSingle();
  const accountTypeRead = (async () => {
    try {
      return await supabase.rpc('current_account_type');
    } catch (error) {
      return { data: null, error };
    }
  })();
  const [{ data: member }, accountTypeResult] = await Promise.all([memberRead, accountTypeRead]);
  return { member, accountTypeResult };
}

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // Portale fornitore via link JWT: NESSUNA auth Supabase. Il token nel path
  // è verificato dal layout/service del portale; il middleware non deve
  // toccare la sessione (early return PRIMA di updateSession: zero overhead).
  if (pathname === '/portal' || pathname.startsWith('/portal/')) {
    return NextResponse.next();
  }

  // Eccezioni DICHIARATE (lib/server-routes.ts): route server-to-server che si
  // autenticano nel proprio handler (webhook POS = firma HMAC per config, ADR 003).
  // Doppia difesa insieme all'esclusione nel matcher qui sotto.
  if (isServerToServerRoute(pathname)) {
    return NextResponse.next();
  }

  // Asset e link d'invito non leggono organizzazione e tipo: per loro nessuna lettura speculativa.
  const skipsOrgReads = isAssetPath(pathname) || pathname.startsWith(INVITE_PREFIX);
  const { supabaseResponse, user, supabase, speculative } = await updateSession(
    request,
    skipsOrgReads ? undefined : readOrgAndAccountType,
  );

  if (isAssetPath(pathname)) {
    return supabaseResponse;
  }

  // Link di invito (095): si apre sempre. Senza sessione la pagina propone di accedere o registrarsi
  // con l'email invitata; con una sessione mostra l'esito per QUELL'account. Il token ben formato viene
  // ricordato un'ora su questo dispositivo, così dopo la conferma dell'email l'onboarding lo ripropone.
  if (pathname.startsWith(INVITE_PREFIX)) {
    const token = inviteTokenFromPath(pathname);
    if (token && !user) {
      supabaseResponse.cookies.set(INVITE_COOKIE, token, {
        path: '/', maxAge: INVITE_COOKIE_MAX_AGE_S, sameSite: 'lax', httpOnly: true, secure: process.env.NODE_ENV === 'production',
      });
    }
    return supabaseResponse;
  }

  const isPublicRoute   = PUBLIC_ROUTES.some((r) => pathname === r || pathname.startsWith(r + '/'));
  const isSemiAuthRoute = SEMI_AUTH_ROUTES.some((r) => pathname === r || pathname.startsWith(r + '/'));
  const isUnauthorized  = pathname === '/unauthorized';

  // ── Unauthenticated ─────────────────────────────────────────────────────────
  if (!user) {
    if (isPublicRoute || isSemiAuthRoute) return supabaseResponse;
    const loginUrl = new URL('/login', request.url);
    // Anche la query: un collegamento come /production/simula?proposta=… (dalla chat) riapre lo stesso
    // lavoro dopo il login. La destinazione resta filtrata da safeNextPath (solo percorsi interni).
    loginUrl.searchParams.set('next', `${pathname}${request.nextUrl.search}`);
    return NextResponse.redirect(loginUrl);
  }

  // ── Authenticated: organization + account type ──────────────────────────────
  // Se l'RPC fallisce: accountTypeKnown resta false e il workspace gating viene
  // saltato (fail-open SOLO sul gating) — i layout guard
  // (requireCustomerSession / requireSupplierSession) + RLS restano i layer
  // autoritativi. Auth e onboarding (sotto) restano fail-closed.
  // Lette INSIEME alla verifica Auth quando il token lo consente (identità speculativa: il risultato
  // vale solo se la verifica conferma lo stesso id, vedi lib/supabase/speculative-identity.ts);
  // altrimenti, o se la lettura speculativa è fallita, di nuovo qui come prima.
  const reads = speculative?.ok ? speculative.value : await readOrgAndAccountType(supabase, user.id);
  const member = reads.member;
  const accountTypeResult = reads.accountTypeResult;
  const hasOrg = !!member?.organization_id;

  let accountType: 'customer' | 'supplier' | null = null;
  let accountTypeKnown = false;
  if (hasOrg) {
    const { data, error } = accountTypeResult;
    if (!error) {
      accountType = (data as 'customer' | 'supplier' | null) ?? null;
      accountTypeKnown = true;
    } else {
      const e = error as { code?: string; message?: string };
      console.error('[middleware] current_account_type failed', e.code, e.message ?? error);
    }
  }
  const home = accountType === 'supplier' ? SUPPLIER_PREFIX : '/dashboard';

  // Authed on a public (login/signup) page → push to the right place.
  if (isPublicRoute) {
    return NextResponse.redirect(new URL(hasOrg ? home : '/onboarding', request.url));
  }

  // No org yet → onboarding only.
  if (!hasOrg) {
    if (isSemiAuthRoute || isUnauthorized) return supabaseResponse;
    return NextResponse.redirect(new URL('/onboarding', request.url));
  }

  // Has org, sitting on onboarding → go home.
  if (isSemiAuthRoute) {
    return NextResponse.redirect(new URL(home, request.url));
  }

  if (isUnauthorized) return supabaseResponse;

  // ── Workspace gating (P0-F: decisione pura + degradazione asimmetrica) ─────
  // Logica in lib/workspace-gate.ts (unit-testata sui failure mode). Con tipo
  // NON risolto: le rotte bakery passano (guard di layout fail-closed a valle),
  // ma il perimetro /supplier NON si attraversa mai senza tipo confermato.
  const gate = gateWorkspace({ pathname, accountType, accountTypeKnown });
  if (gate.action === 'redirect') {
    if (!accountTypeKnown) {
      console.error('[middleware] gating degradato (account_type non risolto)', { pathname, to: gate.to });
    }
    return NextResponse.redirect(new URL(gate.to, request.url));
  }

  if (pathname === '/') {
    return NextResponse.redirect(new URL(home, request.url));
  }

  return supabaseResponse;
}

export const config = {
  matcher: [
    // Esclusi: asset statici, manifest e il portale fornitore token-based.
    // Il manifest PWA che Next genera da app/manifest.ts è /manifest.webmanifest: senza esclusione chi non ha
    // sessione riceveva un 307 verso /login invece del manifest (icona e installazione). Ancorato: solo quel percorso.
    // `api/webhooks/` = SERVER_TO_SERVER_PREFIXES (lib/server-routes.ts), allineamento testato.
    '/((?!_next/static|_next/image|favicon.ico|manifest.json|manifest\\.webmanifest$|portal/|api/webhooks/|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
  ],
};
