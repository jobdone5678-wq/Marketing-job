import { resolveAuthUserId } from '@/lib/ai/ai-provider-data';
import { resolveRouteId } from '@/lib/ai/providers/route-helpers';
import { deleteProviderCredential } from '@/lib/ai/providers/store';
import { writeAuditLog } from '@/lib/audit/log';
import { cors } from '@/lib/http/cors';

export const runtime = 'nodejs';

const corsOptions = { methods: 'DELETE, OPTIONS', credentials: false };
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function respond(request: Request, response: Response) {
  response.headers.set('Cache-Control', 'no-store');
  return cors(request, response, corsOptions);
}

export function OPTIONS(request: Request) {
  return cors(request, new Response(null, { status: 204 }), corsOptions);
}

export async function DELETE(request: Request, context?: any) {
  try {
    const options = context && typeof context === 'object' ? context : {};
    const userId = await resolveAuthUserId(request, options.db);
    if (!userId) {
      return respond(request, Response.json({ ok: false, error: 'Unauthorized' }, { status: 401 }));
    }

    const id = await resolveRouteId(options);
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
