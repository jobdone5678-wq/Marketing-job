import { resolveAuthUserId } from '@/lib/ai/ai-provider-data';
import { deleteProviderCredential } from '@/lib/ai/providers/store';
import { writeAuditLog } from '@/lib/audit/log';
import { cors } from '@/lib/http/cors';

export const runtime = 'nodejs';

const corsOptions = { methods: 'DELETE, OPTIONS', credentials: false };
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type RouteContext = {
  params?: Promise<{ id?: string }> | { id?: string };
  db?: unknown;
};

function respond(request: Request, response: Response) {
  response.headers.set('Cache-Control', 'no-store');
  return cors(request, response, corsOptions);
}

export function OPTIONS(request: Request) {
  return cors(request, new Response(null, { status: 204 }), corsOptions);
}

async function resolveId(context: RouteContext | undefined): Promise<string> {
  const raw = context?.params;
  const params = raw && typeof (raw as Promise<unknown>).then === 'function'
    ? await (raw as Promise<{ id?: string }>)
    : (raw as { id?: string } | undefined);
  return typeof params?.id === 'string' ? params.id.trim() : '';
}

export async function DELETE(request: Request, context?: any) {
  try {
    const options = context && typeof context === 'object' ? context : {};
    const userId = await resolveAuthUserId(request, options.db);
    if (!userId) {
      return respond(request, Response.json({ ok: false, error: 'Unauthorized' }, { status: 401 }));
    }

    const id = await resolveId(options);
    if (!id || !UUID_REGEX.test(id)) {
      return respond(
        request,
        Response.json({ ok: false, error: 'Invalid credential id.' }, { status: 400 }),
      );
    }

    const deleted = await deleteProviderCredential(userId, id, options.db);
    if (!deleted) {
      return respond(
        request,
        Response.json({ ok: false, error: 'Credential not found.' }, { status: 404 }),
      );
    }
    // Audit log the credential deletion
    await writeAuditLog(options.db, {
      actor: userId,
      action: 'credential.deleted',
      entity: 'ai_provider_credentials',
      entityId: id,
    });
    return respond(request, Response.json({ ok: true }));
  } catch {
    return respond(
      request,
      Response.json({ ok: false, error: 'Failed to delete credential.' }, { status: 500 }),
    );
  }
}
