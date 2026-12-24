/**
 * ETag helpers for cheap conditional GETs on hot read endpoints.
 *
 * Kept out of route files because Next.js route modules may only export route
 * handlers and segment config.
 */
function stripWeakPrefix(etag: string): string {
  const trimmed = etag.trim();
  return /^W\//i.test(trimmed) ? trimmed.slice(2).trim() : trimmed;
}

/** True when an If-None-Match header matches the given strong ETag. */
export function etagMatches(ifNoneMatch: string | null, etag: string): boolean {
  if (!ifNoneMatch) return false;
  const target = stripWeakPrefix(etag);
  return ifNoneMatch.split(',').some((part) => {
    const candidate = part.trim();
    if (!candidate) return false;
    if (candidate === '*') return true;
    return stripWeakPrefix(candidate) === target;
  });
}

/** Strong ETag derived from the candidate profile revision. */
export function profileRevisionEtag(profileRevision: number | null | undefined): string {
  return `"v${profileRevision ?? 0}"`;
}
