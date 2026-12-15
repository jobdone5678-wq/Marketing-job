import { createClient } from '@supabase/supabase-js';
import fs from 'node:fs';

const env = Object.fromEntries(
  fs
    .readFileSync('.env.local', 'utf8')
    .split(/\r?\n/)
    .filter((l) => l && !l.startsWith('#') && l.includes('='))
    .map((l) => {
      const i = l.indexOf('=');
      return [l.slice(0, i), l.slice(i + 1)];
    }),
);

const db = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const time = async <T>(label: string, fn: () => Promise<T>): Promise<T> => {
  const start = performance.now();
  try {
    const result = await fn();
    console.log(`${label.padEnd(46)} ${(performance.now() - start).toFixed(0).padStart(6)} ms`);
    return result;
  } catch (error) {
    console.log(
      `${label.padEnd(46)} ${(performance.now() - start).toFixed(0).padStart(6)} ms  ERR ${(
        error as Error
      ).message}`,
    );
    throw error;
  }
};

async function main() {
  const { data: candidates } = await db
  .from('candidates')
  .select('id, user_id, full_name, confirmed_facts')
  .limit(50);
  const withUser = (candidates || []).filter((c) => c.user_id);
  console.log('candidates with user:', withUser.length);

  const { data: docs } = await db
  .from('candidate_documents')
  .select('id, owner_id, filename, object_path, status')
  .neq('status', 'deleted')
  .limit(50);
  console.log('documents:', docs?.length ?? 0);

  const ownerId = docs?.[0]?.owner_id || withUser[0]?.user_id;
  if (!ownerId) {
  console.log('no owner to test');
  process.exit(0);
}
  console.log('testing owner:', ownerId);

  const { assembleCandidateTruthContext, resolveCandidateOriginalResume } = await import(
  './src/lib/cover-letters/candidate-context.ts'
);
  const { getCoverLetterDraftReadiness } = await import(
  './src/lib/cover-letters/draft-service.ts'
);

  await time('assembleCandidateTruthContext', () => assembleCandidateTruthContext(ownerId, db as any));
  await time('resolveCandidateOriginalResume (no bytes)', () =>
  resolveCandidateOriginalResume(ownerId, 'Test User', { db: db as any, includeBytes: false }),
);
  await time('resolveCandidateOriginalResume (bytes)', () =>
  resolveCandidateOriginalResume(ownerId, 'Test User', { db: db as any, includeBytes: true }),
);
  await time('getCoverLetterDraftReadiness', () =>
  getCoverLetterDraftReadiness(ownerId, 'test-slug', { db: db as any, gmailConfigured: () => true }),
);

  process.exit(0);
}

main().catch((e) => { console.error(e); process.exit(1); });
