import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { planFormBatch } from '../../src/lib/ai/planner.ts';
import { ProviderClient } from '../../src/lib/ai/provider-client.ts';
import { buildVerifiedFacts } from '../../src/lib/ai/verified-facts.ts';

function loadRouteModule(relPath, dependencies) {
  const fileUrl = new URL(`../../${relPath}.ts`, import.meta.url);
  const source = readFileSync(fileUrl, 'utf8');
  const transpiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  runInNewContext(transpiled, {
    exports,
    Response,
    Request,
    URL,
    console,
    Buffer,
    require: (name) => dependencies[name],
  });
  return exports;
}

function buildEchoClient(onBatch) {
  let calls = 0;
  const client = {
    async generateChatCompletion(messages) {
      calls += 1;
      const userPrompt = messages.find((m) => m.role === 'user')?.content ?? '{}';
      const payload = JSON.parse(userPrompt);
      const fills = onBatch(payload.fields ?? [], calls);
      const content = JSON.stringify({ fills });
      return {
        text: content,
        rawJson: { fills },
        usage: { promptTokens: 100, completionTokens: 40, totalTokens: 140 },
      };
    },
  };
  return { client, getCalls: () => calls };
}

for (const count of [1, 5, 20, 50, 100, 200, 500]) {
  test(`universal AI scale: wholeForm planning & pagination handles ${count} custom fields with 100% accounting`, async () => {
    // Use ambiguous range options ('0-2 years' vs '2+ years') so fields route to AI planning and verify wholeForm chunking.
    const fields = Array.from({ length: count }, (_, idx) => ({
      id: `f0:q${idx}`,
      label: `Total years of experience range (item ${idx + 1})`,
      type: 'select',
      widgetType: 'native_select',
      options: ['0-2 years', '2+ years', '5+ years'],
      required: idx % 3 === 0,
    }));
    const facts = buildVerifiedFacts({
      full_name: 'Ada Lovelace',
      total_experience_years: 2,
    });
    const { client } = buildEchoClient((batchFields) =>
      batchFields.map((f) => ({
        fieldId: f.fieldId,
        label: f.label,
        value: '2+ years',
      })),
    );

    const plannedIds = new Set();
    let totalLlmRequests = 0;
    // Page at 200 to mirror /api/extension/autofill/plan ceiling while allowing arbitrary N
    for (let offset = 0; offset < fields.length; offset += 200) {
      const page = fields.slice(offset, offset + 200);
      const res = await planFormBatch(page, facts, client, { wholeForm: true });
      totalLlmRequests += res.llmRequests ?? 0;
      for (const fill of res.executableFills) {
        if (fill.fieldId) plannedIds.add(fill.fieldId);
      }
    }

    assert.equal(plannedIds.size, count);
    assert.ok(totalLlmRequests >= 1);
  });
}

test('universal AI scale: recovers omitted non-deferred fields via targeted follow-up AI pass', async () => {
  const fields = [
    { id: 'q1', label: 'Total years of experience range', type: 'select', options: ['0-2 years', '2+ years', '5+ years'] },
    { id: 'q2', label: 'Years of overall professional experience', type: 'select', options: ['0-2 years', '2+ years', '5+ years'] },
    { id: 'q3', label: 'Overall years of experience bracket', type: 'select', options: ['0-2 years', '2+ years', '5+ years'] },
  ];
  const facts = buildVerifiedFacts({
    full_name: 'Ada Lovelace',
    total_experience_years: 2,
  });
  const { client, getCalls } = buildEchoClient((batchFields, callNum) => {
    if (callNum === 1) {
      // Simulate primary LLM call omitting q3
      return [
        { fieldId: 'q1', label: fields[0].label, value: '2+ years' },
        { fieldId: 'q2', label: fields[1].label, value: '2+ years' },
      ];
    }
    return batchFields.map((f) => ({
      fieldId: f.fieldId,
      label: f.label,
      value: '2+ years',
    }));
  });

  const res = await planFormBatch(fields, facts, client, { wholeForm: true });
  assert.equal(getCalls(), 2);
  assert.equal(res.llmRequests, 2);
  assert.deepEqual(
    res.executableFills.map((f) => f.fieldId).sort(),
    ['q1', 'q2', 'q3'],
  );
});

test('universal AI scale: route accepts 200 fields and 249-option selects (no HTTP 400 truncation)', async () => {
  const seenRequests = [];
  const routeMod = loadRouteModule('src/app/api/extension/autofill/plan/route', {
    '@/lib/capture/server': { cors: (_req, res) => res },
    '@/lib/extension-answers/candidate-context': {
      extensionResumeActor: async () => ({ id: 'user-1', candidateId: 'cand-1' }),
    },
    '@/lib/rate-limit': {
      checkRateLimit: () => ({ allowed: true }),
    },
    '@/lib/ai/provider-client': {
      redactSensitiveText: (s) => s,
    },
    '@/lib/ai/autofill-orchestrator': {
      OrchestratorError: class extends Error {},
      executePlan: async (body) => {
        seenRequests.push(body);
        return { ok: true, fills: [], executableFills: [], decisions: [], llmRequests: 0 };
      },
    },
  });

  const countryOptions = Array.from({ length: 249 }, (_, i) => `Country (+${i + 1})`);
  const fields200 = Array.from({ length: 200 }, (_, i) => ({
    id: `f0:f${i}`,
    label: i === 0 ? 'Phone country code*' : `Field ${i}`,
    type: i === 0 ? 'select' : 'text',
    ...(i === 0 ? { options: countryOptions } : {}),
  }));

  const req = new Request('http://localhost/api/extension/autofill/plan', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      candidateId: 'aaaaaaaa-aaaa-4000-8000-aaaaaaaaaaaa',
      fields: fields200,
    }),
  });
  const res = await routeMod.POST(req);
  assert.equal(res.status, 200);
  assert.equal(seenRequests[0]?.fields.length, 200);
  assert.equal(seenRequests[0]?.fields[0]?.options.length, 249);
});
