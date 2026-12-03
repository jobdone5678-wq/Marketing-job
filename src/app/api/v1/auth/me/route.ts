import { profileAccess } from '@/lib/auth/profile-access';
import { cors } from '@/lib/capture/server';
import { checkDb, database } from '@/lib/db/admin';
import * as v1Auth from '@/lib/v1/auth';

export function OPTIONS(request: Request) {
  return cors(request, new Response(null, { status: 204 }));
}

export async function GET(request: Request) {
  let response: Response;
  try {
    const resolved =
      typeof v1Auth.resolveV1BearerCredential === 'function'
        ? await v1Auth.resolveV1BearerCredential(request, 'id,email,role,status')
        : await v1Auth.resolveV1UserId(request, undefined, { bearerOnly: true }).then((userId) =>
            userId ? { userId, profile: null } : null
          );
    if (!resolved) {
      response = Response.json({ error: 'Invalid or expired bearer token.' }, { status: 401 });
    } else {
      let profile = resolved.profile;
      if (!profile) {
        const { data, error } = await database()
          .from('profiles')
          .select('id,email,role,status')
          .eq('id', resolved.userId)
          .maybeSingle();
        checkDb(error);
        profile = data;
      }
      response =
        profile && profileAccess(profile as { role: string; status: string })
          ? Response.json({ data: { id: profile.id, email: profile.email } })
          : Response.json({ error: 'An active candidate account is required.' }, { status: 403 });
    }
  } catch (error) {
    response = v1Auth.v1ErrorResponse(error);
  }
  response.headers.set('Cache-Control', 'no-store');
  return cors(request, response);
}
