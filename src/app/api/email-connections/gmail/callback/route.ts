import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { emailConfig } from '@/lib/email-confirmations/config';
import { decryptToken, equalSecret } from '@/lib/email-confirmations/crypto';
import { encryptToken } from '@/lib/email-confirmations/crypto';
import { gmailJson } from '@/lib/email-confirmations/gmail';
import { invalidateCachePrefix } from '@/lib/db/cache';
import { adminClient, checkDb, requireCaptureStaff } from '@/lib/email-confirmations/server';

const DEFAULT_RETURN_TO = '/dashboard/email-confirmations';
const GMAIL_READONLY_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
const GMAIL_COMPOSE_SCOPE = 'https://www.googleapis.com/auth/gmail.compose';

function isAllowedRedirectOrigin(origin: string): boolean {
  try {
    const u = new URL(origin);
    if (
      u.protocol === 'https:' &&
      (u.hostname === 'nextkinhr.com' || u.hostname.endsWith('.nextkinhr.com'))
    )
      return true;
    if (
      (u.protocol === 'http:' || u.protocol === 'https:') &&
      (u.hostname === 'localhost' || u.hostname === '127.0.0.1')
    )
      return true;
  } catch {}
  return false;
}

function sanitizeReturnTo(raw: unknown): string {
  if (typeof raw !== 'string') return DEFAULT_RETURN_TO;
  const trimmed = raw.trim();
  if (
    !trimmed.startsWith('/dashboard/') ||
    trimmed.includes('//') ||
    trimmed.includes('\\') ||
    trimmed.includes(':') ||
    /[\r\n\u0000?#]/.test(trimmed)
  ) {
    return DEFAULT_RETURN_TO;
  }
  return trimmed;
}

export async function GET(request: Request) {
  // Redirect only to the configured application origin, never to a caller-provided URL.
  let appOrigin: string;
  try {
    appOrigin = emailConfig().appOrigin;
  } catch {
    return Response.json({ error: 'Gmail is not configured.' }, { status: 503 });
  }
  let returnTo = DEFAULT_RETURN_TO;
  const safeRedirectOrigin =
    appOrigin && isAllowedRedirectOrigin(appOrigin) ? appOrigin : '';

  try {
    if (new URL(request.url).origin !== appOrigin) throw new Error('Callback host mismatch.');
    const config = emailConfig();
    const jar = await cookies();
    const cookie = jar.get('mail_oauth')?.value;
    jar.set('mail_oauth', '', {
      path: '/api/email-connections/gmail',
      maxAge: 0,
      httpOnly: true,
      sameSite: 'lax',
      secure: appOrigin.startsWith('https:'),
    });
    const { profile } = await requireCaptureStaff();
    const params = new URL(request.url).searchParams;
    if (!cookie || params.has('error')) throw new Error('Consent incomplete.');
    const saved = JSON.parse(decryptToken(cookie, config.encryptionKey)) as {
      state: string;
      verifier: string;
      userId: string;
      expires: number;
      returnTo?: string;
    };
    returnTo = sanitizeReturnTo(saved.returnTo);
    if (
      saved.userId !== profile.id ||
      saved.expires < Date.now() ||
      !equalSecret(params.get('state') || '', saved.state)
    )
      throw new Error('Invalid OAuth state.');
    const code = params.get('code');
    if (!code) throw new Error('Missing code.');
    const response = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: config.clientId,
        client_secret: config.clientSecret,
        redirect_uri: config.redirectUri,
        code,
        code_verifier: saved.verifier,
        grant_type: 'authorization_code',
      }),
      signal: AbortSignal.timeout(20000),
      cache: 'no-store',
    });
    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      throw new Error(`Token exchange failed (${response.status}): ${errText}`);
    }
    const tokens = (await response.json()) as {
      access_token?: string;
      refresh_token?: string;
      scope?: string;
    };
    const grantedScopes = (tokens.scope || '')
      .split(/\s+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (
      !tokens.access_token ||
      !tokens.refresh_token ||
      !grantedScopes.includes(GMAIL_READONLY_SCOPE)
    )
      throw new Error('Required access not granted.');

    const mailbox = await gmailJson<{ emailAddress: string }>('profile', tokens.access_token);
    const { error } = await adminClient()
      .from('email_connections')
      .upsert(
        {
          owner_id: profile.id,
          provider: 'gmail',
          mailbox_email: mailbox.emailAddress.toLowerCase(),
          refresh_token_encrypted: encryptToken(tokens.refresh_token, config.encryptionKey),
          granted_scopes: grantedScopes,
          status: 'connected',
          last_error: null,
          sync_lease_until: null,
          sync_lease_token: null,
        },
        { onConflict: 'owner_id,provider,mailbox_email' },
      );
    checkDb(error);

    await invalidateCachePrefix(`coverletter:readiness:${profile.id}:`);

    const mailStatus = grantedScopes.includes(GMAIL_COMPOSE_SCOPE)
      ? 'connected'
      : 'connected_readonly';
    return NextResponse.redirect(
      new URL(`${safeRedirectOrigin}${returnTo}?mail=${mailStatus}`, request.url),
    );
  } catch (error) {
    console.error('Gmail OAuth callback error:', error);
    return NextResponse.redirect(
      new URL(`${safeRedirectOrigin}${returnTo}?mail=connection_failed`, request.url),
    );
  }
}
