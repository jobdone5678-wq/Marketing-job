import { createHash, timingSafeEqual } from 'node:crypto';

/**
 * Read webhook secrets from environment and return the non-empty, >=16-char ones.
 * TODO (Phase 1): drop EMAIL_SYNC_SECRET fallback once prod webhook secrets are isolated.
 */
export function getConfiguredWebhookSecrets(): string[] {
  return [
    process.env.WEBHOOK_SECRET,
    process.env.SUPABASE_WEBHOOK_SECRET,
    process.env.EMAIL_SYNC_SECRET,
  ]
    .map((value) => value?.trim())
    .filter((value): value is string => Boolean(value && value.length >= 16));
}

/**
 * Verify a webhook request's authorization header against known secrets.
 * Uses timing-safe comparison (sha256 digest) to prevent length-ext attacks.
 * Returns true when the supplied digest matches any configured secret.
 */
export function isAuthorizedWebhookRequest(request: Request, validSecrets: string[]): boolean {
  const header = request.headers.get('authorization') || request.headers.get('x-webhook-secret');
  const supplied = header?.replace(/^Bearer\s+/i, '') || '';
  if (!supplied) return false;
  const digest = (value: string) => createHash('sha256').update(value).digest();
  const suppliedDigest = digest(supplied);
  return validSecrets.some((secret) => timingSafeEqual(suppliedDigest, digest(secret)));
}