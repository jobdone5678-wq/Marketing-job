import { cors } from '@/lib/http/cors';
import { resolveV1UserId, v1ErrorResponse, type RouteDbOptions } from '@/lib/v1/auth';
import {
  getScreeningAnswers,
  upsertMergedScreeningAnswers,
  deleteScreeningAnswers,
} from '@/lib/ingest/screeninganswers';

const corsOptions = { methods: 'GET, PUT, DELETE, OPTIONS', credentials: false };

export function OPTIONS(request: Request) {
  return cors(request, new Response(null, { status: 204 }), corsOptions);
}

function resolveScreeningUser(request: Request, options?: RouteDbOptions) {
  const origin = request.headers.get('origin');
  const crossOrigin = origin !== null && origin !== new URL(request.url).origin;
  const bearerOnly = crossOrigin || request.headers.has('authorization');
  return resolveV1UserId(request, options?.db, { bearerOnly });
}

async function respond(request: Request, work: () => Promise<Response>) {
  const response = await work().catch(v1ErrorResponse);
  response.headers.set('Cache-Control', 'no-store');
  return cors(request, response, corsOptions);
}

export async function GET(request: Request, options?: RouteDbOptions) {
  return respond(request, async () => {
    const userId = await resolveScreeningUser(request, options);
    if (!userId) {
      return Response.json({ ok: false, error: 'Unauthorized' }, { status: 401 });
    }

    const screening_answers = await getScreeningAnswers(userId, options?.db);
    return Response.json({ ok: true, screening_answers });
  });
}

export async function PUT(request: Request, options?: RouteDbOptions) {
  return respond(request, async () => {
    const userId = await resolveScreeningUser(request, options);
    if (!userId) {
      return Response.json({ ok: false, error: 'Unauthorized' }, { status: 401 });
    }

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return Response.json({ ok: false, error: 'Invalid JSON request body.' }, { status: 400 });
    }

    const screening_answers = await upsertMergedScreeningAnswers(userId, body, options?.db);
    return Response.json({ ok: true, screening_answers });
  });
}

export async function DELETE(request: Request, options?: RouteDbOptions) {
  return respond(request, async () => {
    const userId = await resolveScreeningUser(request, options);
    if (!userId) {
      return Response.json({ ok: false, error: 'Unauthorized' }, { status: 401 });
    }

    const deleted = await deleteScreeningAnswers(userId, options?.db);
    return Response.json({ ok: true, deleted });
  });
}
