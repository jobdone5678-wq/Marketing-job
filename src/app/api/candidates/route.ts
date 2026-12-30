import { protectedRoute } from '@/lib/http/protected-route';
import { database, checkDb, CaptureError } from '@/lib/db/admin';
import { candidateInput, candidatePayload } from '@/lib/candidate/candidate-input';
import * as rateLimit from '@/lib/shared/rate-limit';

const candidateColumns = [
  'id',
  'user_id',
  'full_name',
  'phone',
  'email',
  'linkedin_url',
  'current_city',
  'current_state',
  'full_address',
  'visa_status',
  'authorized_in_usa',
  'need_sponsorship_now',
  'need_sponsorship_future',
  'current_employer',
  'current_job_title',
  'employment_status',
  'total_experience_years',
  'relevant_experience_years',
  'notice_period',
  'available_to_join',
  'interview_availability',
  'open_to_relocation',
  'preferred_work_type',
  'preferred_locations',
  'current_salary',
  'expected_salary',
  'employment_types',
  'highest_qualification',
  'university_name',
  'graduation_year',
  'target_job_titles',
  'primary_skills',
  'secondary_skills',
  'certifications',
  'resume_url',
  'is_active_bench',
  'notes',
  'created_at',
  'updated_at',
  'version',
  'provenance_status',
  'confirmed_facts',
  'employment_history',
  'education_history',
  'evidence',
  'created_by',
  'work_authorization',
].join(',');

export async function GET(request: Request) {
  return protectedRoute(request, async (profile) => {
    const limitCheck = await (rateLimit.checkRateLimitDistributed ?? rateLimit.checkRateLimit)(
      `candidates-lookup:${profile.id}`,
      {
        windowMs: 60000,
        max: 120,
      }
    );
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
    const optionsOnly = url.searchParams.get('view') === 'options';
    let query = database()
      .from('candidates')
      .select(optionsOnly ? 'id,full_name,visa_status' : candidateColumns, countOption)
      .order('created_at', { ascending: false })
      .order('id')
      .range(offset, offset + limit - (countParam === 'none' ? 0 : 1));
    query = optionsOnly ? query.eq('user_id', profile.id) : query.or(`user_id.eq.${profile.id},email.eq.${profile.email}`);
    const { data, error, count } = await query;
    checkDb(error);
    return {
      candidates: data?.slice(0, limit),
      total: count || 0,
      hasMore: countParam === 'none' ? (data?.length ?? 0) > limit : offset + limit < (count || 0),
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
      .select(candidateColumns)
      .eq('id', id)
      .single();
    checkDb(readError);
    return { candidate: data };
  });
}
