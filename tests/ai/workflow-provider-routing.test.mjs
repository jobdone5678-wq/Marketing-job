import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

function source(relativePath) {
  return readFileSync(new URL(`../../${relativePath}`, import.meta.url), 'utf8');
}

test('AI workflow callers route through resolveProviderClient with explicit tasks', () => {
  const generateAnswer = source('src/app/api/extension/generate-answer/route.ts');
  assert.match(
    generateAnswer,
    /resolveProviderClient\s*\(\s*actor\.id\s*,\s*\{[\s\S]*?task:\s*'generate_answer'[\s\S]*?\}\s*\)/,
    'generate-answer must resolve the provider with task generate_answer',
  );

  const coverLetter = source('src/lib/cover-letters/generator.ts');
  assert.match(
    coverLetter,
    /resolveProviderClient\s*\(\s*actorId\s*,\s*\{[\s\S]*?task:\s*'cover_letter'[\s\S]*?\}\s*\)/,
    'cover-letter generator must resolve the provider with task cover_letter',
  );

  const relevance = source('src/lib/recruiter-outreach/relevance-service.ts');
  assert.equal(relevance.includes('new ProviderClient'), false, 'relevance-service must not construct ProviderClient directly');
  assert.equal(
    /from\s+['"]@\/lib\/ai\/provider-client['"]/.test(relevance),
    false,
    'relevance-service must not import the raw provider client for ranking',
  );
  assert.match(
    relevance,
    /resolveProviderClient\s*\([\s\S]*?task:\s*'relevance_rank'/,
    'relevance ranking must resolve the provider with task relevance_rank',
  );
  assert.match(relevance, /actorId\?: string/, 'relevance ranking accepts an optional authenticated actorId');

  const rtrOcr = source('src/app/api/rtr/ocr/route.ts');
  assert.equal(/from\s+['"]openai['"]/.test(rtrOcr), false, 'rtr/ocr must not import the OpenAI SDK directly');
  assert.equal(rtrOcr.includes('new OpenAI'), false, 'rtr/ocr must not construct an OpenAI SDK client');
  assert.match(
    rtrOcr,
    /resolveProviderClient\s*\([\s\S]*?task:\s*'ocr_extract'/,
    'rtr/ocr must resolve the provider with task ocr_extract',
  );
  assert.match(rtrOcr, /AbortSignal\.timeout\(15_000\)/, 'rtr/ocr preserves the 15s timeout');
  assert.match(rtrOcr, /regexExtractFallback\(rawText\)/, 'rtr/ocr preserves deterministic fallback');
});

test('structuredAI resolves real actor tasks through the unified client and keeps legacy path only without actor_id', () => {
  const client = source('src/lib/ai/client.ts');
  assert.match(
    client,
    /resolveProviderClient\s*\(\s*task\.actor_id\s*,\s*\{[\s\S]*?task:\s*resolveStructuredAITask\(name\)/,
    'structuredAI must pass task.actor_id and mapped task into resolveProviderClient',
  );
  assert.match(
    client,
    /if\s*\(\s*normalized\.includes\('resume'\)\s*\)\s*return\s*'resume_extract'/,
    'structuredAI maps resume prompts to resume_extract',
  );
  assert.match(
    client,
    /return\s*'ocr_extract'/,
    'structuredAI maps remaining structured extraction prompts to ocr_extract',
  );
  assert.match(
    client,
    /Legacy fallback only for legacy\/test tasks without an actor_id/,
    'legacy raw-SDK path must be explicitly limited to missing actor_id',
  );
  assert.match(client, /reserve_ai_call/, 'structuredAI keeps AI budget reservation');
  assert.match(client, /parseAIJSON/, 'structuredAI keeps JSON parsing and retry behavior');
});

test('transport diagnostics uses the registry adapter factory instead of raw OpenAI SDK', () => {
  const diagnostics = source('src/lib/ai/transport-diagnostics.ts');
  assert.equal(/from\s+['"]openai['"]/.test(diagnostics), false, 'transport diagnostics must not import OpenAI SDK');
  assert.equal(diagnostics.includes('new OpenAI'), false, 'transport diagnostics must not construct OpenAI SDK client');
  assert.match(diagnostics, /createLanguageModel/, 'transport diagnostics uses the registry adapter factory');
  assert.match(diagnostics, /export async function checkAITransport/, 'checkAITransport export is preserved');
});

test('hybrid resume extraction accepts resolved clients and embeddings remain a separate server profile', () => {
  const hybrid = source('src/lib/ai/hybrid-resume-extract.ts');
  assert.match(hybrid, /client\?:\s*AiCompletionLike\s*\|\s*null/, 'hybrid extraction accepts a resolved completion client');
  assert.match(hybrid, /export async function extractResumeHybrid/, 'hybrid extraction export is preserved');

  const embeddings = source('src/lib/ai/embeddings.ts');
  assert.equal(
    embeddings.includes('resolveProviderClient') || embeddings.includes('autofill-orchestrator'),
    false,
    'embeddings must not route through chat provider selection',
  );
  assert.match(embeddings, /resolveDefaultServerAiConfig/, 'embeddings keep the dedicated server embedding profile');
});
