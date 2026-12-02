/* eslint-disable @typescript-eslint/no-explicit-any -- Supabase generated database types are not checked into this repository yet. */
import 'server-only';
import { timedDatabaseFetch } from '@/lib/db/timing';
import { createClient as createSupabaseClient, type SupabaseClient } from '@supabase/supabase-js';
import { createClient } from '@/lib/supabase/server';
import type { UserProfile } from '@/types/database';

export class CaptureError extends Error {
  constructor(
    message: string,
    public status = 400
  ) {
    super(message);
  }
}

// The repository does not currently check in Supabase-generated database types.
// Use an explicit untyped service client instead of the library's empty-schema `never` inference.
let _adminClient: SupabaseClient<any> | null = null;
export function adminClient(): SupabaseClient<any> {
  if (_adminClient) return _adminClient;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key)
    throw new CaptureError(
      'Server-side Supabase configuration is missing. See the recruiting setup guide.',
      503
    );
  _adminClient = createSupabaseClient<any>(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: timedDatabaseFetch },
  });
  return _adminClient;
}

const captureStaffCache = new Map<string, { profile: UserProfile; expires: number }>();

export async function requireCaptureStaff() {
  const client = await createClient();
  const {
    data: { user },
    error,
  } = await client.auth.getUser();
  if (error || !user) throw new CaptureError('Sign in to manage email confirmations.', 401);

  const isLive = process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'production';
  const now = Date.now();
  if (isLive) {
    const cached = captureStaffCache.get(user.id);
    if (cached && cached.expires > now) {
      return { client, profile: cached.profile };
    }
  }

  const { data: profile, error: profileError } = await client
    .from('profiles')
    .select('*')
    .eq('id', user.id)
    .single();
  if (profileError || !profile || profile.status !== 'active' || profile.role !== 'candidate') {
    throw new CaptureError('An active candidate account is required.', 403);
  }

  if (isLive) {
    captureStaffCache.set(user.id, { profile: profile as UserProfile, expires: now + 2500 });
  }

  return { client, profile: profile as UserProfile };
}

export function requireSameOrigin(request: Request) {
  const origin = request.headers.get('origin');
  const requestOrigin = new URL(request.url).origin;
  const configured = process.env.APP_URL;
  let expected: string | null = null;
  if (configured) {
    try {
      const fullUrl = configured.startsWith('http') ? configured : `https://${configured}`;
      expected = new URL(fullUrl).origin;
    } catch {
      expected = null;
    }
  }
  if (!origin || (origin !== expected && origin !== requestOrigin)) {
    throw new CaptureError('Request origin is not permitted.', 403);
  }
}

export function captureErrorResponse(error: unknown) {
  if (error instanceof CaptureError)
    return Response.json({ error: error.message }, { status: error.status });
  // Provider messages and database details may include personal data. Do not log them.
  return Response.json(
    { error: 'The request could not be completed. Check setup and try again.' },
    { status: 500 }
  );
}

export function checkDb(error: { message: string; code?: string } | null) {
  if (!error) return;
  if (['42P01', 'PGRST205', 'PGRST202', '42703'].includes(error.code || '')) {
    throw new CaptureError(
      'Apply the required database migrations before using this feature.',
      503
    );
  }
  throw new CaptureError('The database operation failed. Nothing was reported as saved.', 500);
}
