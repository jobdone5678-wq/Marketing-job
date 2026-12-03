import { CaptureError } from '@/lib/db/admin';

/** Validates and normalizes an RTR / submission identifier at the route boundary. */
export function sanitizeRtrId(id: string): string {
  const clean = id.trim();
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(clean)) {
    throw new CaptureError('Invalid RTR identifier.', 400);
  }
  return clean;
}
