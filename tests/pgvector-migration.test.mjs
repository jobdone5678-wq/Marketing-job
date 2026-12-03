import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '..');
const migration = readFileSync(
  resolve(repoRoot, 'tests/fixtures/supabase-legacy/20261127000100_pgvector_semantic_answer_retrieval.sql'),
  'utf8',
);

test('pgvector migration stores embeddings on candidate-owned truth tables', () => {
  assert.match(migration, /CREATE EXTENSION IF NOT EXISTS vector SCHEMA extensions/i);
  assert.match(migration, /screening_answer_bank[\s\S]*question_embedding vector\(1536\)/i);
  assert.match(migration, /experience_atoms[\s\S]*atom_embedding vector\(1536\)/i);
  assert.match(migration, /USING hnsw \(question_embedding vector_cosine_ops\)/i);
  assert.match(migration, /USING hnsw \(atom_embedding vector_cosine_ops\)/i);
  assert.match(migration, /WHERE question_embedding IS NOT NULL/i);
  assert.match(migration, /WHERE atom_embedding IS NOT NULL/i);
});

test('pgvector migration keeps retrieval owner-scoped and definer-safe', () => {
  assert.match(migration, /p_user_id = auth\.uid\(\)/i);
  assert.match(migration, /request\.jwt\.claim\.role['"], true\) = ['"]service_role['"]/i);
  for (const fn of [
    'match_candidate_answers',
    'match_candidate_experience',
    'set_answer_bank_embedding',
    'set_experience_atom_embedding',
  ]) {
    assert.match(migration, new RegExp(`FUNCTION public\\.${fn}\\(`, 'i'), fn);
    assert.match(migration, new RegExp(`REVOKE ALL ON FUNCTION public\\.${fn}\\(`, 'i'), fn);
    assert.match(migration, new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${fn}\\(`, 'i'), fn);
  }
  assert.match(migration, /SECURITY DEFINER\s+SET search_path = public, extensions, pg_temp/i);
});

test('pgvector migration generates embeddings asynchronously and invalidates stale vectors', () => {
  assert.match(migration, /'embed_answer_bank', 'embed_experience_atom'/i);
  assert.match(migration, /AFTER INSERT OR UPDATE OF question, answer, provenance/i);
  assert.match(migration, /AFTER INSERT OR UPDATE OF claim, context, skills, provenance/i);
  assert.match(migration, /EXCEPTION WHEN OTHERS THEN[\s\S]*RAISE WARNING/i);
  assert.match(migration, /NEW\.question_embedding := NULL/i);
  assert.match(migration, /NEW\.atom_embedding := NULL/i);
  assert.match(migration, /question_embedding IS NULL/i);
  assert.match(migration, /atom_embedding IS NULL/i);
  assert.match(migration, /Backfill rows that were saved before this migration/i);
});
