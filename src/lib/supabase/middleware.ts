import { createServerClient } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';
import { profileAccess } from '@/lib/auth/profile-access';
import { extensionConnectNext } from '@/lib/auth/extension-connect';

const middlewareProfileCache = new Map<
  string,
  { role: string; status: string; expiresAt: number }
>();

export async function updateSession(request: NextRequest) {
  const pathname = request.nextUrl.pathname;

  // API routes handle authentication internally via protectedRoute.
  // Bypassing middleware auth check on /api saves 300ms-600ms of network overhead per API call.
  if (pathname.startsWith('/api')) {
    return NextResponse.next({ request });
  }

  let supabaseResponse = NextResponse.next({
    request,
  });

  // With Fluid compute, don't put this client in a global environment
  // variable. Always create a new one on each request.
  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
          supabaseResponse = NextResponse.next({
            request,
          });
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options)
          );
        },
      },
    }
  );

  // getClaims() verifies the access token locally via the project JWKS instead
  // of round-tripping to the Auth server on every navigation. It falls back to
  // getUser() automatically for legacy symmetric signing keys.
  const {
    data: claimsData,
    error: claimsError,
  } = await supabase.auth.getClaims();

  const userId =
    !claimsError && typeof claimsData?.claims?.sub === 'string'
      ? claimsData.claims.sub
      : null;

  // Unauthenticated user trying to access protected /dashboard routes
  if (!userId && pathname.startsWith('/dashboard')) {
    const url = request.nextUrl.clone();
    url.pathname = '/';
    return NextResponse.redirect(url);
  }

  let profile: { role: string; status: string } | null = null;
  if (userId && (pathname === '/' || pathname.startsWith('/dashboard'))) {
    const isLive = process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'production';
    const cached = isLive ? middlewareProfileCache.get(userId) : null;
    if (cached && cached.expiresAt > Date.now()) {
      profile = { role: cached.role, status: cached.status };
    } else {
      const result = await supabase
        .from('profiles')
        .select('role,status')
        .eq('id', userId)
        .single();
      profile = result.error ? null : result.data;
      if (isLive && profile) {
        middlewareProfileCache.set(userId, { ...profile, expiresAt: Date.now() + 5000 });
      }
    }
    if (pathname.startsWith('/dashboard') && !profileAccess(profile)) {
      const url = request.nextUrl.clone();
      url.pathname = '/';
      url.search = '';
      return NextResponse.redirect(url);
    }
  }
  // Active candidates can go straight to the portal.
  if (
    userId &&
    pathname === '/' &&
    profileAccess(profile) &&
    !request.nextUrl.searchParams.has('error')
  ) {
    const next = extensionConnectNext(request.nextUrl.searchParams.get('next'));
    if (next) {
      const response = NextResponse.redirect(new URL(next, request.url), {
        headers: { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' },
      });
      supabaseResponse.cookies.getAll().forEach((cookie) => response.cookies.set(cookie));
      return response;
    }
    const url = request.nextUrl.clone();
    url.pathname = '/dashboard/candidates';
    url.search = '';
    const response = NextResponse.redirect(url);
    supabaseResponse.cookies.getAll().forEach((cookie) => response.cookies.set(cookie));
    return response;
  }

  return supabaseResponse;
}
