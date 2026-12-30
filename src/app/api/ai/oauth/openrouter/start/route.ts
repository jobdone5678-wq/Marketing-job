import { resolveAuthUserId } from '@/lib/ai/ai-provider-data';
import {
  OPENROUTER_OAUTH_COOKIE_PATH,
  OPENROUTER_OAUTH_MAX_AGE_SECONDS,
  OPENROUTER_OAUTH_SESSION_MS,
  buildOAuthCookieHeader,
  buildOpenRouterAuthorizeUrl,
  createOAuthStateCookie,
  generatePkce,
  sanitizeReturnTo,
} from '@/lib/ai/providers/oauth';
import { checkRateLimit } from '@/lib/shared/rate-limit';

export const runtime = 'nodejs';

type RouteContext = { db?: unknown };

export async function GET(request: Request, context?: any) {
  const options = context && typeof context === 'object' ? context : {};
  try {
    const userId = await resolveAuthUserId(request, options.db);
    if (!userId) {
      return Response.json(
        { ok: false, error: 'Unauthorized' },
        { status: 401, headers: { 'Cache-Control': 'no-store' } },
      );
    }

    const limit = checkRateLimit(`ai-oauth-openrouter-start:${userId}`, {
      windowMs: 60_000,
      max: 30,
    });
    if (!limit.allowed) {
      return Response.json(
        { ok: false, error: 'Too many OAuth attempts. Retry shortly.' },
        { status: 429, headers: { 'Cache-Control': 'no-store' } },
      );
    }

    const url = new URL(request.url);
    const returnTo = sanitizeReturnTo(
      url.searchParams.get('returnTo') ?? url.searchParams.get('return_to') ?? '/',
    );
    const { state, verifier, challenge } = generatePkce();
    const now = Date.now();
    const sessionInput = {
      state,
      verifier,
      userId,
      returnTo,
      expires: now + OPENROUTER_OAUTH_SESSION_MS,
    };
    const cookieToken = createOAuthStateCookie(sessionInput, { now });
    const callbackUrl = `${url.origin}/api/ai/oauth/openrouter/callback`;
    const authorizeUrl = buildOpenRouterAuthorizeUrl({ callbackUrl, challenge, state });
    const forwardedProto = (request.headers.get('x-forwarded-proto') || '')
      .split(',')[0]
      .trim()
      .toLowerCase();
    const secure = url.protocol === 'https:' || forwardedProto === 'https';
    const cookie = buildOAuthCookieHeader(cookieToken, {
      maxAge: OPENROUTER_OAUTH_MAX_AGE_SECONDS,
      secure,
      path: OPENROUTER_OAUTH_COOKIE_PATH,
    });

    return new Response(null, {
      status: 302,
      headers: {
        Location: authorizeUrl,
        'Set-Cookie': cookie,
        'Cache-Control': 'no-store',
      },
    });
  } catch {
    return Response.json(
      { ok: false, error: 'OAuth start failed.' },
      { status: 503, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}
