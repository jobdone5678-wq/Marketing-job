import 'server-only';
import { cookies } from 'next/headers';
import { createClient } from '@/lib/supabase/server';
import { database } from '@/lib/db/admin';
import { CaptureError } from '@/lib/email-confirmations/server';
import { cached, CACHE_KEYS } from '@/lib/db/cache';
import { profileAccess } from './profile-access';
import type { UserProfile } from '@/types/database';

/**
 * Auth hot path.
 *
 * Before: every protected request did auth.getUser() (a network round-trip to
 * Supabase Auth) plus a `profiles` select, and the 2.5s cache was a per-process
 * Map keyed by the entire cookie string — useless across serverless instances
 * and invalidated by every token refresh.
 *
 * Now:
 *   1. getClaims() verifies the access token locally against the project JWKS
 *      (no Auth round-trip on asymmetric signing keys; it falls back to
 *      getUser() automatically on legacy symmetric keys).
 *   2. The profile row is read through the shared two-tier cache, keyed by the
 *      stable user id rather than the cookie blob.
 *   3. Suspension still takes effect within PROFILE_TTL_SECONDS, and the
 *      profileAccess() gate runs on every call against the cached row.
 */
const PROFILE_TTL_SECONDS = 15;

async function resolveUserId(): Promise<string> {
  const client = await createClient();
  const { data, error } = await client.auth.getClaims();
  const sub = data?.claims?.sub;
  if (error || typeof sub !== 'string' || !sub) {
    throw new CaptureError('Sign in to continue.', 401);
  }
  return sub;
}

async function loadProfile(userId: string): Promise<UserProfile> {
  const { data: profile, error } = await database()
    .from('profiles')
    .select('*')
    .eq('id', userId)
    .single();
  if (error || !profile) {
    throw new CaptureError('An approved active account is required.', 403);
  }
  return profile as UserProfile;
}

export async function requireProfile(): Promise<UserProfile> {
  const userId = await resolveUserId();
  const profile = await cached(CACHE_KEYS.profile(userId), () => loadProfile(userId), {
    ttlSeconds: PROFILE_TTL_SECONDS,
  });
  if (!profileAccess(profile)) {
    throw new CaptureError('An approved active account is required.', 403);
  }
  return profile;
}

/**
 * Kept for callers that need the raw cookie-derived session key (e.g. tests).
 * Not used for caching anymore — the user id is the stable cache key.
 */
export async function readSessionKey(): Promise<string> {
  try {
    const store = await cookies();
    const all = store.getAll();
    if (all.length === 0) return '';
    return all
      .map((c) => `${c.name}=${c.value}`)
      .sort()
      .join(';');
  } catch {
    return '';
  }
}