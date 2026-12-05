import { OPTIONS as resumeOptions, POST as persistResumePost } from '@/app/api/jobseeker/resume/route';
import { cors } from '@/lib/capture/server';
import { CaptureError, errorResponse, requireSameOrigin } from '@/lib/db/admin';
import { z } from 'zod';

export const runtime = 'nodejs';
export const maxDuration = 60;

const saveProfileBodySchema = z
  .object({
    expectedVersion: z.number().int().nonnegative().optional(),
    version: z.number().int().nonnegative().optional(),
    fullName: z.string().max(300).optional(),
    full_name: z.string().max(300).optional(),
    email: z.string().max(320).optional(),
    phone: z.string().max(100).optional(),
    date_of_birth: z.union([z.literal(''), z.string().length(10)]).nullable().optional(),
    headline: z.string().max(500).optional(),
    summary: z.string().max(5000).optional(),
    skills: z.union([z.array(z.string()), z.string()]).optional(),
    roles: z.array(z.string()).max(50).optional(),
    seniorities: z.array(z.string()).max(20).optional(),
    jobLanguages: z.array(z.string()).max(50).optional(),
    explicitlyClearedFields: z.array(z.string()).max(50).optional(),
    applyScreeningReview: z.boolean().optional(),
  })
  .passthrough();

const SYNC_TARGETS = [
  'candidates',
  'profiles',
  'user_profiles',
  'screening_answers',
  'candidate_experience_atoms',
] as const;

export async function OPTIONS(request: Request) {
  return resumeOptions(request);
}

async function handleExplicitProfileSave(request: Request): Promise<Response> {
  try {
    const hasBearerToken = (request.headers.get('authorization') || '').startsWith('Bearer ');
    if (!hasBearerToken) {
      requireSameOrigin(request);
    }

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      throw new CaptureError('Invalid JSON request body.', 400);
    }

    if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
      throw new CaptureError('Profile payload must be a JSON object.', 400);
    }

    const parsed = saveProfileBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new CaptureError('Invalid profile save payload.', 400);
    }

    const body = rawBody as Record<string, unknown>;
    if (Object.keys(body).length === 0) {
      throw new CaptureError('Provide profile fields before saving to Supabase.', 400);
    }

    // If caller explicitly sets applyScreeningReview: true without an explicit eligibilityReview object,
    // promote screeningAnswers into eligibilityReview so manually filled screening answers sync cleanly.
    const forwardBody: Record<string, unknown> = { ...body };
    if (
      body.applyScreeningReview === true &&
      body.eligibilityReview === undefined &&
      body.screeningAnswers &&
      typeof body.screeningAnswers === 'object'
    ) {
      forwardBody.eligibilityReview = body.screeningAnswers;
    }

    const headers = new Headers();
    headers.set('content-type', 'application/json');
    for (const key of ['authorization', 'cookie', 'origin', 'host'] as const) {
      const val = request.headers.get(key);
      if (val) headers.set(key, val);
    }

    const upstreamRequest = new Request(request.url, {
      method: 'POST',
      headers,
      body: JSON.stringify(forwardBody),
    });

    const upstreamResponse = await persistResumePost(upstreamRequest);
    const payload = (await upstreamResponse.json().catch(() => ({}))) as Record<string, unknown>;

    if (!upstreamResponse.ok) {
      return cors(request, Response.json(payload, { status: upstreamResponse.status }));
    }

    const syncStatus =
      payload.syncStatus && typeof payload.syncStatus === 'object'
        ? (payload.syncStatus as { ok?: boolean; warnings?: unknown[] })
        : { ok: true, warnings: [] };

    return cors(
      request,
      Response.json(
        {
          success: true,
          saved: true,
          synced: syncStatus.ok !== false,
          savedAt: new Date().toISOString(),
          candidate: payload.candidate ?? null,
          syncStatus: {
            ok: syncStatus.ok !== false,
            warnings: Array.isArray(syncStatus.warnings) ? syncStatus.warnings : [],
            targets: [...SYNC_TARGETS],
          },
        },
        { status: upstreamResponse.status }
      )
    );
  } catch (error) {
    if (error instanceof CaptureError) {
      return cors(request, Response.json({ error: error.message }, { status: error.status }));
    }
    return cors(request, errorResponse(error));
  }
}

export async function POST(request: Request) {
  return handleExplicitProfileSave(request);
}

export async function PUT(request: Request) {
  return handleExplicitProfileSave(request);
}
