import { protectedRoute } from '@/lib/http/protected-route';
import { database, checkDb, CaptureError } from '@/lib/db/admin';
import { candidateInput, candidatePayload } from '@/lib/candidate/candidate-input';
import { checkRateLimit } from '@/lib/shared/rate-limit';

export async function GET(request: Request) {
  return protectedRoute(request, async (profile) => {
    const limitCheck = checkRateLimit(`candidates-lookup:${profile.id}`, {
      windowMs: 60000,
      max: 120,
    });
    if (!limitCheck.allowed) {
      throw new CaptureError('Too many candidate requests. Please wait a moment.', 429);
    }

    const url = new URL(request.url);
    const rawPage = url.searchParams.get('page');
    const page = rawPage === null ? 0 : Number(rawPage);
    if (!Number.isSafeInteger(page) || page < 0) throw new CaptureError('Invalid page.');
    const rawLimit = url.searchParams.get('limit');
    const parsedLimit = rawLimit === null ? 100 : Number(rawLimit);
    if (!Number.isSafeInteger(parsedLimit) || parsedLimit < 1) {
      throw new CaptureError('Invalid limit.');
    }
    const limit = Math.min(1000, parsedLimit);
    const offset = page * limit;
    const countParam = url.searchParams.get('count');
    const countOption = countParam === 'none' ? {} : { count: 'exact' as const };
    let query = database()
      .from('candidates')
      .select('*', countOption)
      .order('created_at', { ascending: false })
      .order('id')
      .range(offset, offset + limit - 1);
    query = query.or(`user_id.eq.${profile.id},email.eq.${profile.email}`);
    const { data, error, count } = await query;
    checkDb(error);
    return {
      candidates: data,
      total: count || 0,
      hasMore: (page + 1) * limit < (count || 0),
      role: profile.role,
    };
  });
}
export async function POST(request: Request) {
  return protectedRoute(request, async (profile) => {
    const fields = candidateInput.parse(candidatePayload(await request.json()));
    if (!fields.full_name?.trim()) throw new CaptureError('Full name is required.');
    const { data: id, error } = await database().rpc('save_candidate_profile', {
      p_actor: profile.id,
      p_id: null,
      p_expected: null,
      p_fields: fields,
    });
    if (error?.message.includes('already exists')) {
      throw new CaptureError(
        'Your profile already exists. Open it under My Profile & Resume and edit it there.',
        409
      );
    }
    checkDb(error);
    const { data, error: readError } = await database()
      .from('candidates')
      .select('*')
      .eq('id', id)
      .single();
    checkDb(readError);
    return { candidate: data };
  });
}
