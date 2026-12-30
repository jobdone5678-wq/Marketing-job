import {
  getUserAiProviderConfig,
  saveUserAiProviderConfig,
} from '@/lib/ai/ai-provider-data';
import {
  OPENROUTER_OAUTH_COOKIE,
  OPENROUTER_ORIGIN,
  OpenRouterOAuthError,
  buildClearOAuthCookieHeader,
  exchangeOpenRouterCode,
  readCookieValue,
  readOAuthStateCookie,
  sanitizeReturnTo,
  secureCompareStrings,
} from '@/lib/ai/providers/oauth';
import {
  getProviderSettings,
  saveProviderCredential,
  upsertProviderSettings,
} from '@/lib/ai/providers/store';

export const runtime = 'nodejs';

type RouteContext = { db?: unknown; fetchFn?: typeof fetch };

function sanitizeMessage(raw: string | null | undefined): string {
  const value = (raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 120);
  return value || 'oauth_error';
}

function isSecureRequest(request: Request): boolean {
  const url = new URL(request.url);
  const forwardedProto = (request.headers.get('x-forwarded-proto') || '')
    .split(',')[0]
    .trim()
    .toLowerCase();
  return url.protocol === 'https:' || forwardedProto === 'https';
}

function redirectTo(
  request: Request,
  returnTo: string,
  status: 'connected' | 'error',
  message: string | null,
): Response {
  const secure = isSecureRequest(request);
  const target = new URL(sanitizeReturnTo(returnTo), request.url);
  target.searchParams.set('ai_oauth', status);
  if (status === 'error') {
    target.searchParams.set('message', sanitizeMessage(message));
  }
  return new Response(null, {
    status: 302,
    headers: {
      Location: target.toString(),
      'Set-Cookie': buildClearOAuthCookieHeader(secure),
      'Cache-Control': 'no-store',
    },
  });
}

export async function GET(request: Request, context?: any) {
  const options = context && typeof context === 'object' ? context : {};
  const url = new URL(request.url);
  const cookieHeader = request.headers.get('cookie');
  const cookieToken = readCookieValue(cookieHeader, OPENROUTER_OAUTH_COOKIE);

  if (!cookieToken) {
    return redirectTo(request, '/', 'error', 'missing_state_cookie');
  }

  const session = readOAuthStateCookie(cookieToken);
  if (!session) {
    return redirectTo(request, '/', 'error', 'invalid_state_cookie');
  }

  const returnTo = sanitizeReturnTo(session.returnTo);
  const params = url.searchParams;
  const stateParam = params.get('state');
  if (stateParam !== null && !secureCompareStrings(stateParam, session.state)) {
    return redirectTo(request, returnTo, 'error', 'state_mismatch');
  }

  const providerError = params.get('error') || params.get('error_description');
  if (providerError) {
    return redirectTo(request, returnTo, 'error', providerError);
  }

  const code = (params.get('code') || '').trim();
  if (!code) {
    return redirectTo(request, returnTo, 'error', 'missing_code');
  }

  try {
    const exchanged = await exchangeOpenRouterCode({
      code,
      verifier: session.verifier,
      fetchFn: options.fetchFn,
    });

    const metadata: Record<string, unknown> = {
      oauth_provider: 'openrouter',
    };
    if (exchanged.userId) metadata.provider_user_id = exchanged.userId;

    await saveProviderCredential(
      session.userId,
      {
        providerId: 'openrouter',
        authType: 'oauth_pkce',
        secret: exchanged.key,
        keyOrigin: OPENROUTER_ORIGIN,
        label: 'default',
        nonSecretMetadata: metadata,
        status: 'active',
      },
      {
        providerId: 'openrouter',
        authType: 'oauth_pkce',
        origin: OPENROUTER_ORIGIN,
      },
      options.db,
    );

    const existingSettings = await getProviderSettings(session.userId, options.db).catch(
      () => null,
    );
    const existingModelId = existingSettings?.default_language_model_id ?? null;

    await upsertProviderSettings(
      session.userId,
      {
        mode: 'portal_byok',
        defaultLanguageProviderId: 'openrouter',
        defaultLanguageModelId: existingModelId,
      },
      options.db,
    );

    // Best-effort legacy settings sync; failure must not invalidate the new credential.
    try {
      const legacyConfig = await getUserAiProviderConfig(session.userId, options.db);
      await saveUserAiProviderConfig(
        {
          user_id: session.userId,
          mode: 'portal_byok',
          provider: 'openrouter',
          base_url: 'https://openrouter.ai/api/v1',
          model_id: existingModelId ?? legacyConfig?.model_id ?? null,
          routing: 'proxy',
          credential_source: 'portal',
          config_version: (legacyConfig?.config_version ?? 0) + 1,
        },
        options.db,
      );
    } catch {
      // Ignore legacy table/schema errors during OAuth completion.
    }

    return redirectTo(request, returnTo, 'connected', null);
  } catch (error) {
    const message =
      error instanceof OpenRouterOAuthError ? error.code : 'oauth_exchange_failed';
    return redirectTo(request, returnTo, 'error', message);
  }
}
