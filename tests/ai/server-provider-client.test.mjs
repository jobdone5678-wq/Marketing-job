import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ServerVercelProviderClient,
  normalizeUrl,
  isUnsupportedParamError,
} from '../../src/lib/ai/server-provider-client.ts';
import { ProviderClient, ProviderError } from '../../src/lib/ai/provider-client.ts';

test('both provider clients send requested low reasoning only to SUBQ', async () => {
  for (const Client of [ProviderClient, ServerVercelProviderClient]) {
    for (const baseUrl of ['https://api.subq.ai/v1', 'https://api.openai.com/v1']) {
      const client = new Client({
        baseUrl,
        model: 'fixture-model',
        fetchFn: async (_url, init) => {
          const body = JSON.parse(init.body);
          assert.equal(body.reasoning_effort, baseUrl.includes('subq.ai') ? 'low' : undefined);
          return Response.json({ choices: [{ message: { content: '{"subject":"Test"}' } }] });
        },
      });
      const completion = await client.generateChatCompletion(
        [{ role: 'user', content: 'Return JSON.' }],
        { responseFormat: 'json_prompt', reasoningEffort: 'low' },
      );
      assert.equal(completion.rawJson.subject, 'Test');
    }
  }
});

test('ServerVercelProviderClient: 3-Tier Fallback, Telemetry, and Capability Cache', async (t) => {
  await t.test('1. Structured Plan generation returning parsed rawJson, usage tokens, and durationMs', async () => {
    ServerVercelProviderClient.clearCache();
    const mockPlan = {
      fills: [
        { label: 'Full Name', value: 'Jane Doe', action: 'fill', fieldId: 'f1', evidenceIds: ['ev1'] },
        { label: 'Remote', action: 'skip', fieldId: 'f2' },
        { label: 'City', action: 'defer_combobox', fieldId: 'f3', searchQuery: 'Austin' },
      ],
    };

    let capturedBody;
    const mockFetch = async (url, init) => {
      capturedBody = JSON.parse(init.body);
      return new Response(
        JSON.stringify({
          id: 'chatcmpl-plan',
          choices: [
            {
              message: {
                role: 'assistant',
                content: JSON.stringify(mockPlan),
              },
            },
          ],
          usage: {
            prompt_tokens: 24,
            completion_tokens: 16,
            total_tokens: 40,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const client = new ServerVercelProviderClient({
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'test-key',
      model: 'gpt-4o',
      fetchFn: mockFetch,
    });

    assert.ok(client instanceof ProviderClient, 'Must be instance of ProviderClient');
    assert.ok(client instanceof ServerVercelProviderClient, 'Must be instance of ServerVercelProviderClient');

    const result = await client.generateChatCompletion(
      [{ role: 'user', content: 'Create plan for form' }],
      { schemaName: 'plan' },
    );

    assert.deepEqual(result.rawJson, mockPlan);
    assert.equal(typeof result.text, 'string');
    assert.deepEqual(JSON.parse(result.text), mockPlan);
    assert.ok(result.usage, 'Usage should be populated');
    assert.equal(result.usage.promptTokens, 24);
    assert.equal(result.usage.completionTokens, 16);
    assert.equal(result.usage.totalTokens, 40);
    assert.equal(typeof result.durationMs, 'number');
    assert.ok(result.durationMs >= 0);
    assert.equal(capturedBody.response_format?.type, 'json_schema');
  });

  await t.test('2. Structured Choose generation returning { choice: ... } with tokens and latency', async () => {
    ServerVercelProviderClient.clearCache();
    const mockChoose = {
      choice: 'United States',
      evidenceIds: ['location.country'],
      reason: 'Candidate resides in US',
    };

    let capturedBody;
    const mockFetch = async (url, init) => {
      capturedBody = JSON.parse(init.body);
      return new Response(
        JSON.stringify({
          id: 'chatcmpl-choose',
          choices: [
            {
              message: {
                role: 'assistant',
                content: JSON.stringify(mockChoose),
              },
            },
          ],
          usage: {
            prompt_tokens: 18,
            completion_tokens: 12,
            total_tokens: 30,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const client = new ServerVercelProviderClient({
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'test-key',
      model: 'gpt-4o-mini',
      fetchFn: mockFetch,
    });

    const result = await client.generateChatCompletion(
      [{ role: 'user', content: 'Select country' }],
      { schemaName: 'choose' },
    );

    assert.deepEqual(result.rawJson, mockChoose);
    assert.equal(result.rawJson.choice, 'United States');
    assert.equal(result.rawJson.reason, 'Candidate resides in US');
    assert.equal(result.usage.promptTokens, 18);
    assert.equal(result.usage.completionTokens, 12);
    assert.equal(result.usage.totalTokens, 30);
    assert.ok(result.durationMs >= 0);
    assert.equal(capturedBody.response_format?.type, 'json_schema');
  });

  await t.test('3. Fallback from structured output (Tier 1) to JSON mode (Tier 2) on 400 unsupported parameter error, verifying capability cache update', async () => {
    ServerVercelProviderClient.clearCache();
    const mockPlan = {
      fills: [{ label: 'Email', value: 'user@example.com', action: 'fill' }],
    };

    const calls = [];
    const mockFetch = async (url, init) => {
      const body = JSON.parse(init.body);
      calls.push(body);

      if (body.response_format?.type === 'json_schema') {
        return new Response(
          JSON.stringify({
            error: {
              message: "Unsupported parameter: 'response_format.json_schema' is not supported by this model",
              type: 'invalid_request_error',
              param: 'response_format',
              code: 'unsupported_parameter',
            },
          }),
          { status: 400, headers: { 'Content-Type': 'application/json' } },
        );
      }

      if (body.response_format?.type === 'json_object') {
        return new Response(
          JSON.stringify({
            id: 'chatcmpl-json-mode',
            choices: [{ message: { role: 'assistant', content: JSON.stringify(mockPlan) } }],
            usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }

      throw new Error(`Unexpected request format: ${JSON.stringify(body.response_format)}`);
    };

    const client = new ServerVercelProviderClient({
      baseUrl: 'https://api.together.xyz/v1',
      apiKey: 'test-key',
      model: 'mistralai/Mixtral-8x7B-Instruct-v0.1',
      fetchFn: mockFetch,
    });

    assert.equal(client.supportsStructuredOutputs, true, 'Initially supports structured output');
    assert.equal(client.supportsJsonMode, true, 'Initially supports json mode');

    const result = await client.generateChatCompletion(
      [{ role: 'user', content: 'Fill form' }],
      { schemaName: 'plan' },
    );

    assert.equal(calls.length, 2, 'Should make 2 attempts: Tier 1 then Tier 2');
    assert.equal(calls[0].response_format.type, 'json_schema');
    assert.equal(calls[1].response_format.type, 'json_object');

    assert.deepEqual(result.rawJson, mockPlan);
    assert.equal(client.supportsStructuredOutputs, false, 'Capability cache updated to false for structured output');
    assert.equal(client.supportsJsonMode, true, 'Capability cache retains true for json mode');

    // Verify subsequent call uses cached capability directly (Tier 2) without trying Tier 1
    calls.length = 0;
    await client.generateChatCompletion([{ role: 'user', content: 'Fill form again' }], { schemaName: 'plan' });
    assert.equal(calls.length, 1, 'Subsequent call uses cached capability directly');
    assert.equal(calls[0].response_format.type, 'json_object');
  });

  await t.test('4. Fallback to prompt-constrained text (Tier 3) when response_format is completely rejected on 400, stripping markdown fences', async () => {
    ServerVercelProviderClient.clearCache();
    const mockPlan = {
      fills: [{ label: 'Phone', value: '+1234567890', action: 'fill' }],
    };

    const calls = [];
    const mockFetch = async (url, init) => {
      const body = JSON.parse(init.body);
      calls.push(body);

      if (body.response_format) {
        return new Response(
          JSON.stringify({
            error: {
              message: 'Unsupported parameter: response_format is not recognized by this endpoint',
              code: 'unsupported_parameter',
            },
          }),
          { status: 400, headers: { 'Content-Type': 'application/json' } },
        );
      }

      // Tier 3: plain text prompt with markdown fences
      const fencedContent = '```json\n' + JSON.stringify(mockPlan, null, 2) + '\n```';
      return new Response(
        JSON.stringify({
          id: 'chatcmpl-tier3',
          choices: [{ message: { role: 'assistant', content: fencedContent } }],
          usage: { prompt_tokens: 30, completion_tokens: 15, total_tokens: 45 },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const client = new ServerVercelProviderClient({
      baseUrl: 'https://llm.internal.corp/v1',
      model: 'legacy-llama',
      fetchFn: mockFetch,
    });

    const result = await client.generateChatCompletion(
      [{ role: 'user', content: 'Generate form plan' }],
      { schemaName: 'plan' },
    );

    assert.equal(calls.length, 3, 'Should attempt Tier 1 -> Tier 2 -> Tier 3');
    assert.equal(calls[0].response_format?.type, 'json_schema');
    assert.equal(calls[1].response_format?.type, 'json_object');
    assert.equal(calls[2].response_format, undefined, 'Tier 3 must not send response_format');
    assert.ok(
      calls[2].messages[calls[2].messages.length - 1].content.includes('IMPORTANT: Respond with valid JSON only'),
      'Tier 3 adds prompt constraint',
    );

    assert.deepEqual(result.rawJson, mockPlan);
    assert.equal(client.supportsStructuredOutputs, false);
    assert.equal(client.supportsJsonMode, false);

    // Subsequent call jumps straight to Tier 3
    calls.length = 0;
    await client.generateChatCompletion([{ role: 'user', content: 'Generate another plan' }], { schemaName: 'plan' });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].response_format, undefined);
  });

  await t.test('5. 401 Unauthorized does NOT trigger fallback and throws ProviderError(..., 401)', async () => {
    ServerVercelProviderClient.clearCache();
    let callCount = 0;
    const mockFetch = async () => {
      callCount++;
      return new Response(
        JSON.stringify({
          error: { message: 'Incorrect API key provided', type: 'invalid_request_error', code: 'invalid_api_key' },
        }),
        { status: 401, headers: { 'Content-Type': 'application/json' } },
      );
    };

    const client = new ServerVercelProviderClient({
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'bad-key',
      model: 'gpt-4o',
      fetchFn: mockFetch,
    });

    await assert.rejects(
      async () => {
        await client.generateChatCompletion(
          [{ role: 'user', content: 'Hi' }],
          { schemaName: 'plan' },
        );
      },
      (err) => {
        assert.ok(err instanceof ProviderError, 'Must be instance of ProviderError');
        assert.equal(err.status, 401, 'Status must be 401');
        assert.equal(err.code, 'AUTH_ERROR');
        return true;
      },
    );

    assert.equal(callCount, 1, 'Must not retry on 401 unauthorized');
    assert.equal(client.supportsStructuredOutputs, true, 'Capabilities must not be invalidated on 401');
  });

  await t.test('6. Shared deadline expiration mid-fallback throws 504 TIMEOUT', async () => {
    ServerVercelProviderClient.clearCache();
    const mockFetch = async (url, init) => {
      const body = JSON.parse(init.body);
      if (body.response_format?.type === 'json_schema') {
        // Delay long enough to consume deadline
        await new Promise((resolve) => setTimeout(resolve, 80));
        return new Response(
          JSON.stringify({
            error: { message: 'unsupported parameter: json_schema', code: 'unsupported_parameter' },
          }),
          { status: 400, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ choices: [] }));
    };

    const client = new ServerVercelProviderClient({
      baseUrl: 'https://api.slow.com/v1',
      model: 'slow-model',
      fetchFn: mockFetch,
    });

    await assert.rejects(
      async () => {
        await client.generateChatCompletion(
          [{ role: 'user', content: 'Generate plan' }],
          { schemaName: 'plan', timeoutMs: 50 },
        );
      },
      (err) => {
        assert.ok(err instanceof ProviderError);
        assert.equal(err.status, 504);
        assert.equal(err.code, 'TIMEOUT');
        return true;
      },
    );
  });

  await t.test('7. Immediate pre-aborted signal throws 499 ABORTED', async () => {
    ServerVercelProviderClient.clearCache();
    let fetchCalled = false;
    const mockFetch = async () => {
      fetchCalled = true;
      return new Response('{}');
    };

    const client = new ServerVercelProviderClient({
      baseUrl: 'https://api.openai.com/v1',
      fetchFn: mockFetch,
    });

    const controller = new AbortController();
    controller.abort();

    await assert.rejects(
      async () => {
        await client.generateChatCompletion(
          [{ role: 'user', content: 'Generate' }],
          { schemaName: 'choose', signal: controller.signal },
        );
      },
      (err) => {
        assert.ok(err instanceof ProviderError);
        assert.equal(err.status, 499);
        assert.equal(err.code, 'ABORTED');
        return true;
      },
    );

    assert.equal(fetchCalled, false, 'Fetch should never be called when signal is pre-aborted');
  });

  await t.test('8. Bounded expiring capability cache (hit, miss, expiration)', async () => {
    ServerVercelProviderClient.clearCache();

    // 1. Miss
    const miss = ServerVercelProviderClient.getCachedCapability('https://api.example.com', 'gpt-unknown');
    assert.equal(miss, undefined, 'Uncached model should return undefined');

    // 2. Hit
    ServerVercelProviderClient.setCachedCapability('https://api.example.com/v1/', 'gpt-4o', {
      supportsStructured: false,
      supportsJsonMode: true,
    });

    const hit = ServerVercelProviderClient.getCachedCapability('https://api.example.com/v1', 'gpt-4o');
    assert.ok(hit, 'Hit should return capability');
    assert.equal(hit.supportsStructured, false);
    assert.equal(hit.supportsJsonMode, true);

    // Client instance checks normalized hit
    const client = new ServerVercelProviderClient({
      baseUrl: 'https://api.example.com/v1///',
      model: 'gpt-4o',
    });
    assert.equal(client.supportsStructuredOutputs, false);
    assert.equal(client.supportsJsonMode, true);

    // 3. Expiration
    ServerVercelProviderClient.setCachedCapability('https://api.example.com/v1', 'gpt-expired', {
      supportsStructured: false,
      supportsJsonMode: false,
      ttlMs: -5000, // already expired
    });

    const expired = ServerVercelProviderClient.getCachedCapability('https://api.example.com/v1', 'gpt-expired');
    assert.equal(expired, undefined, 'Expired entry should return undefined');

    // 4. Bounded: 100 entries max
    ServerVercelProviderClient.clearCache();
    for (let i = 0; i < 110; i++) {
      ServerVercelProviderClient.setCachedCapability('https://api.bounded.com/v1', `model-${i}`, {
        supportsStructured: false,
        supportsJsonMode: false,
      });
    }

    const cache = ServerVercelProviderClient.getCache();
    assert.equal(cache.size, 100, 'Cache size must not exceed 100 entries');

    // Earliest entries (model-0 through model-9) should have been evicted
    assert.equal(ServerVercelProviderClient.getCachedCapability('https://api.bounded.com/v1', 'model-0'), undefined);
    assert.ok(ServerVercelProviderClient.getCachedCapability('https://api.bounded.com/v1', 'model-109'));
  });

  await t.test('9. HTML 502 response throws ProviderError with HTML_RESPONSE code', async () => {
    const htmlPage = '<!DOCTYPE html><html><head><title>502 Bad Gateway</title></head><body>Server error</body></html>';
    const mockFetch = async () => {
      return new Response(htmlPage, {
        status: 502,
        headers: { 'Content-Type': 'text/html; charset=UTF-8' },
      });
    };

    const client = new ServerVercelProviderClient({
      baseUrl: 'https://api.gateway.com/v1',
      model: 'gpt-4o',
      fetchFn: mockFetch,
    });

    await assert.rejects(
      async () => {
        await client.generateChatCompletion([{ role: 'user', content: 'test' }], { schemaName: 'plan' });
      },
      (err) => {
        assert.ok(err instanceof ProviderError);
        assert.equal(err.status, 502);
        assert.equal(err.code, 'HTML_RESPONSE');
        return true;
      },
    );
  });

  await t.test('10. 500 Internal Server Error does not fall back and throws ProviderError(500)', async () => {
    let callCount = 0;
    const mockFetch = async () => {
      callCount++;
      return new Response(JSON.stringify({ error: { message: 'Internal server error' } }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      });
    };

    const client = new ServerVercelProviderClient({
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o',
      fetchFn: mockFetch,
    });

    await assert.rejects(
      async () => {
        await client.generateChatCompletion([{ role: 'user', content: 'test' }], { schemaName: 'plan' });
      },
      (err) => {
        assert.ok(err instanceof ProviderError);
        assert.equal(err.status, 500);
        return true;
      },
    );

    assert.equal(callCount, 1, '500 error must not trigger fallback');
  });

  await t.test('11. Maps inputTokens/outputTokens and does not invent missing token counts', async () => {
    ServerVercelProviderClient.clearCache();
    const mockPlan = { fills: [{ label: 'Name', value: 'Ada', action: 'fill' }] };

    // Case A: usage reported
    const clientWithUsage = new ServerVercelProviderClient({
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o',
      fetchFn: async () =>
        new Response(
          JSON.stringify({
            choices: [{ message: { role: 'assistant', content: JSON.stringify(mockPlan) } }],
            usage: { prompt_tokens: 15, completion_tokens: 7 }, // total_tokens intentionally omitted
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    });

    const resA = await clientWithUsage.generateChatCompletion([{ role: 'user', content: 'Plan' }], { schemaName: 'plan' });
    assert.equal(resA.usage?.inputTokens, 15);
    assert.equal(resA.usage?.outputTokens, 7);
    assert.equal(resA.usage?.promptTokens, 15);
    assert.equal(resA.usage?.completionTokens, 7);
    assert.equal(resA.usage?.totalTokens, undefined, 'Omitted total_tokens must not be invented');

    // Case A2: partial usage with only prompt_tokens -> outputTokens & totalTokens remain undefined
    ServerVercelProviderClient.clearCache();
    const clientPartialUsage = new ServerVercelProviderClient({
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-partial',
      fetchFn: async () =>
        new Response(
          JSON.stringify({
            choices: [{ message: { role: 'assistant', content: JSON.stringify(mockPlan) } }],
            usage: { prompt_tokens: 19 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    });
    const resPartial = await clientPartialUsage.generateChatCompletion(
      [{ role: 'user', content: 'Plan' }],
      { schemaName: 'plan' },
    );
    assert.equal(resPartial.usage?.inputTokens, 19);
    assert.equal(resPartial.usage?.outputTokens, undefined, 'Omitted completion_tokens must not be invented');
    assert.equal(resPartial.usage?.totalTokens, undefined, 'Omitted total_tokens must not be invented');

    // Case B: usage completely omitted -> usage must be undefined, not invented
    ServerVercelProviderClient.clearCache();
    const clientWithoutUsage = new ServerVercelProviderClient({
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-no-usage',
      fetchFn: async () =>
        new Response(
          JSON.stringify({
            choices: [{ message: { role: 'assistant', content: JSON.stringify(mockPlan) } }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    });

    const resB = await clientWithoutUsage.generateChatCompletion([{ role: 'user', content: 'Plan' }], { schemaName: 'plan' });
    assert.equal(resB.usage, undefined, 'Missing usage must remain undefined');
  });

  await t.test('12. Tier 2 & Tier 3 enforce schema validation and reject 200 HTML portal pages', async () => {
    ServerVercelProviderClient.clearCache();
    ServerVercelProviderClient.setCachedCapability('https://api.tier2fail.com/v1', 'model-x', {
      supportsStructured: false,
      supportsJsonMode: true,
    });

    // Tier 2 returns invalid schema (missing fills array)
    const clientInvalidTier2 = new ServerVercelProviderClient({
      baseUrl: 'https://api.tier2fail.com/v1',
      model: 'model-x',
      fetchFn: async () =>
        new Response(
          JSON.stringify({
            choices: [{ message: { role: 'assistant', content: JSON.stringify({ wrongKey: 123 }) } }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    });

    await assert.rejects(
      async () => clientInvalidTier2.generateChatCompletion([{ role: 'user', content: 'Plan' }], { schemaName: 'plan' }),
      (err) => {
        assert.ok(err instanceof ProviderError);
        assert.equal(err.status, 502);
        assert.equal(err.code, 'SCHEMA_VALIDATION_ERROR');
        return true;
      },
    );

    // 200 OK with HTML captive portal
    ServerVercelProviderClient.clearCache();
    const clientHtml200 = new ServerVercelProviderClient({
      baseUrl: 'https://api.captive.com/v1',
      model: 'gpt-4o',
      fetchFn: async () =>
        new Response('<html><body>Captive Portal Login</body></html>', {
          status: 200,
          headers: { 'Content-Type': 'text/html' },
        }),
    });

    await assert.rejects(
      async () => clientHtml200.generateChatCompletion([{ role: 'user', content: 'Plan' }], { schemaName: 'plan' }),
      (err) => {
        assert.ok(err instanceof ProviderError);
        assert.equal(err.status, 502);
        assert.equal(err.code, 'HTML_RESPONSE');
        return true;
      },
    );

    // 200 OK with HTML disguised as text/plain
    ServerVercelProviderClient.clearCache();
    const clientHtmlTextPlain = new ServerVercelProviderClient({
      baseUrl: 'https://api.captive-plain.com/v1',
      model: 'gpt-4o',
      fetchFn: async () =>
        new Response('<!DOCTYPE html><html><body>Login</body></html>', {
          status: 200,
          headers: { 'Content-Type': 'text/plain' },
        }),
    });

    await assert.rejects(
      async () => clientHtmlTextPlain.generateChatCompletion([{ role: 'user', content: 'Plan' }], { schemaName: 'plan' }),
      (err) => {
        assert.ok(err instanceof ProviderError);
        assert.equal(err.status, 502);
        assert.equal(err.code, 'HTML_RESPONSE');
        return true;
      },
    );
  });

  await t.test('13. 403, 404, 429, and non-unsupported 400 do NOT trigger fallback, and HTTP status beats timeout message heuristic', async () => {
    for (const [status, code, msg] of [
      [403, 'FORBIDDEN', 'Forbidden access'],
      [404, 'NOT_FOUND', 'Model not found'],
      [429, 'RATE_LIMIT', 'Rate limit exceeded'],
      [400, 'HTTP_ERROR', 'context_length_exceeded: Upstream request timeout'],
    ]) {
      ServerVercelProviderClient.clearCache();
      let calls = 0;
      const client = new ServerVercelProviderClient({
        baseUrl: 'https://api.strict.com/v1',
        model: 'gpt-4o',
        fetchFn: async () => {
          calls++;
          return new Response(JSON.stringify({ error: { message: msg } }), {
            status,
            headers: { 'Content-Type': 'application/json' },
          });
        },
      });

      await assert.rejects(
        async () => client.generateChatCompletion([{ role: 'user', content: 'Plan' }], { schemaName: 'plan' }),
        (err) => {
          assert.ok(err instanceof ProviderError);
          assert.equal(err.status, status);
          assert.equal(err.code, code);
          return true;
        },
      );
      assert.equal(calls, 1, `HTTP ${status} must not trigger fallback`);
    }
  });

  await t.test('14. Tier 1 NoObjectGeneratedError and 200 malformed JSON map to 502 SCHEMA_VALIDATION_ERROR / MALFORMED_JSON', async () => {
    ServerVercelProviderClient.clearCache();
    const clientBadSchema = new ServerVercelProviderClient({
      baseUrl: 'https://api.badschema.com/v1',
      model: 'gpt-4o',
      fetchFn: async () =>
        new Response(
          JSON.stringify({
            choices: [{ message: { role: 'assistant', content: JSON.stringify({ wrong: true }) } }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    });

    await assert.rejects(
      async () => clientBadSchema.generateChatCompletion([{ role: 'user', content: 'Plan' }], { schemaName: 'plan' }),
      (err) => {
        assert.ok(err instanceof ProviderError);
        assert.equal(err.status, 502);
        assert.equal(err.code, 'SCHEMA_VALIDATION_ERROR');
        return true;
      },
    );

    ServerVercelProviderClient.clearCache();
    const clientMalformed200 = new ServerVercelProviderClient({
      baseUrl: 'https://api.malformed200.com/v1',
      model: 'gpt-4o',
      fetchFn: async () =>
        new Response('not-json-at-all{{{', { status: 200, headers: { 'Content-Type': 'application/json' } }),
    });

    await assert.rejects(
      async () => clientMalformed200.generateChatCompletion([{ role: 'user', content: 'Plan' }], { schemaName: 'plan' }),
      (err) => {
        assert.ok(err instanceof ProviderError);
        assert.equal(err.status, 502);
        assert.equal(err.code, 'MALFORMED_JSON');
        return true;
      },
    );
  });

  await t.test('15. Mid-flight caller AbortSignal throws 499 ABORTED and agent wiring enforces redirect blocking & baseUrl normalization', async () => {
    ServerVercelProviderClient.clearCache();
    const controller = new AbortController();
    const clientAbort = new ServerVercelProviderClient({
      baseUrl: 'http://localhost:11434',
      model: 'llama3',
      fetchFn: async (url, init) => {
        assert.equal(String(url), 'http://localhost:11434/v1/chat/completions');
        return new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => {
            const err = new Error('Aborted');
            err.name = 'AbortError';
            reject(err);
          });
          setTimeout(() => controller.abort(), 15);
        });
      },
    });

    await assert.rejects(
      async () =>
        clientAbort.generateChatCompletion(
          [{ role: 'user', content: 'Plan' }],
          { schemaName: 'plan', signal: controller.signal, timeoutMs: 5000 },
        ),
      (err) => {
        assert.ok(err instanceof ProviderError);
        assert.equal(err.status, 499);
        assert.equal(err.code, 'ABORTED');
        return true;
      },
    );

    // Agent wiring through createSsrfSafeFetch blocks 302 redirect
    ServerVercelProviderClient.clearCache();
    const fakeSafeAgent = { fakeAgent: true };
    let seenAgent = null;
    const clientWithAgent = new ServerVercelProviderClient({
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o',
      agent: fakeSafeAgent,
      fetchFn: async (_url, init) => {
        seenAgent = init.agent;
        return new Response('', { status: 302, headers: { Location: 'http://169.254.169.254/' } });
      },
    });

    await assert.rejects(
      async () => clientWithAgent.generateChatCompletion([{ role: 'user', content: 'Plan' }], { schemaName: 'plan' }),
      (err) => {
        assert.ok(err instanceof ProviderError);
        assert.equal(err.status, 308);
        assert.equal(err.code, 'REDIRECT_BLOCKED');
        return true;
      },
    );
    assert.deepEqual(seenAgent, fakeSafeAgent);
  });

  await t.test('16. schemaName plan/choose makes a single direct attempt on slow/malformed/json_prompt calls and in ProviderClient', async () => {
    ServerVercelProviderClient.clearCache();

    // A) Slow timeout on ServerVercelProviderClient with schemaName: 'plan' makes 1 call and throws 504 TIMEOUT
    let slowCalls = 0;
    const slowClient = new ServerVercelProviderClient({
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'test-key',
      model: 'gpt-4o',
      fetchFn: async (_url, init) => {
        slowCalls++;
        return new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => {
            const err = new Error('Timed out');
            err.name = 'TimeoutError';
            reject(err);
          });
        });
      },
    });

    await assert.rejects(
      () => slowClient.generateChatCompletion([{ role: 'user', content: 'Plan' }], { schemaName: 'plan', timeoutMs: 30 }),
      (err) => err instanceof ProviderError && err.status === 504 && err.code === 'TIMEOUT',
    );
    assert.equal(slowCalls, 1, 'Slow plan call must not cascade through 3 tiers');

    // B) Malformed response on ServerVercelProviderClient with schemaName: 'choose' makes 1 call and throws 502
    let malformedCalls = 0;
    const malformedClient = new ServerVercelProviderClient({
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'test-key',
      model: 'gpt-4o',
      fetchFn: async () => {
        malformedCalls++;
        return new Response('not-valid-json', { status: 200, headers: { 'Content-Type': 'application/json' } });
      },
    });

    await assert.rejects(
      () => malformedClient.generateChatCompletion([{ role: 'user', content: 'Choose' }], { schemaName: 'choose' }),
      (err) => err instanceof ProviderError && err.status === 502,
    );
    assert.equal(malformedCalls, 1, 'Malformed choose call must not cascade through 3 tiers');

    // C) ProviderClient with schemaName: 'plan' or 'choose' makes a single direct attempt without 400 retry cascade
    let providerCalls = 0;
    const directProvider = new ProviderClient({
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'test-key',
      model: 'gpt-4o',
      fetchFn: async () => {
        providerCalls++;
        return new Response(
          JSON.stringify({
            error: {
              message: "Unsupported parameter: 'response_format' is not supported",
              code: 'unsupported_parameter',
            },
          }),
          { status: 400, headers: { 'Content-Type': 'application/json' } },
        );
      },
    });

    await assert.rejects(
      () => directProvider.generateChatCompletion([{ role: 'user', content: 'Plan' }], { schemaName: 'plan' }),
      (err) => err instanceof ProviderError && err.status === 400,
    );
    assert.equal(providerCalls, 1, 'ProviderClient with schemaName plan/choose must make a single direct attempt');

    // D) ServerVercelProviderClient with responseFormat: 'json_prompt' & schemaName: 'plan' omits response_format,
    //    makes 1 attempt even on HTTP 400 unsupported_parameter, and validates response against PlanContractSchema
    ServerVercelProviderClient.clearCache();
    let jsonPrompt400Calls = 0;
    let seenJsonPromptBody = null;
    const jsonPrompt400Client = new ServerVercelProviderClient({
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'test-key',
      model: 'gpt-4o',
      fetchFn: async (_url, init) => {
        jsonPrompt400Calls++;
        seenJsonPromptBody = JSON.parse(init.body);
        return new Response(
          JSON.stringify({
            error: {
              message: "Unsupported parameter: 'response_format' is not supported",
              code: 'unsupported_parameter',
            },
          }),
          { status: 400, headers: { 'Content-Type': 'application/json' } },
        );
      },
    });
    await assert.rejects(
      () =>
        jsonPrompt400Client.generateChatCompletion(
          [{ role: 'user', content: 'Plan' }],
          { responseFormat: 'json_prompt', schemaName: 'plan' },
        ),
      (err) => err instanceof ProviderError && err.status === 400,
    );
    assert.equal(jsonPrompt400Calls, 1, 'json_prompt must make only 1 direct attempt on HTTP 400');
    assert.equal(seenJsonPromptBody.response_format, undefined, 'json_prompt must omit response_format');

    // Zod schema validation still runs on json_prompt response
    ServerVercelProviderClient.clearCache();
    const jsonPromptInvalidSchemaClient = new ServerVercelProviderClient({
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'test-key',
      model: 'gpt-4o',
      fetchFn: async () =>
        new Response(
          JSON.stringify({
            choices: [{ message: { role: 'assistant', content: JSON.stringify({ wrongKey: [] }) } }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    });
    await assert.rejects(
      () =>
        jsonPromptInvalidSchemaClient.generateChatCompletion(
          [{ role: 'user', content: 'Plan' }],
          { responseFormat: 'json_prompt', schemaName: 'plan' },
        ),
      (err) => err instanceof ProviderError && err.status === 502 && err.code === 'SCHEMA_VALIDATION_ERROR',
    );

    ServerVercelProviderClient.clearCache();
    let validJsonPromptCalls = 0;
    let validJsonPromptBody = null;
    const validPlan = { fills: [{ label: 'Full Name', value: 'Jane Doe', action: 'fill' }] };
    const jsonPromptValidClient = new ServerVercelProviderClient({
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'test-key',
      model: 'gpt-4o',
      fetchFn: async (_url, init) => {
        validJsonPromptCalls++;
        validJsonPromptBody = JSON.parse(init.body);
        return new Response(
          JSON.stringify({
            choices: [{ message: { role: 'assistant', content: JSON.stringify(validPlan) } }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      },
    });
    const jsonPromptRes = await jsonPromptValidClient.generateChatCompletion(
      [{ role: 'user', content: 'Plan' }],
      { responseFormat: 'json_prompt', schemaName: 'plan' },
    );
    assert.equal(validJsonPromptCalls, 1);
    assert.equal(validJsonPromptBody.response_format, undefined);
    assert.deepEqual(jsonPromptRes.rawJson, validPlan);
  });

  await t.test('17. PC-04/PC-05: rejects missing choice, non-string content, truncated finish_reason, and refusal with INVALID_RESPONSE', async () => {
    const cases = [
      { name: 'missing choice', body: { choices: [] }, code: 'INVALID_RESPONSE' },
      { name: 'non-string content', body: { choices: [{ message: { role: 'assistant', content: null } }] }, code: 'INVALID_RESPONSE' },
      { name: 'truncated length', body: { choices: [{ finish_reason: 'length', message: { role: 'assistant', content: '{"fills":[]}' } }] }, code: 'TRUNCATED_RESPONSE' },
      { name: 'model refusal', body: { choices: [{ message: { role: 'assistant', content: '', refusal: 'Policy refusal' } }] }, code: 'MODEL_REFUSAL' },
      { name: 'content_filter', body: { choices: [{ finish_reason: 'content_filter', message: { role: 'assistant', content: '{"fills":[]}' } }] }, code: 'MODEL_REFUSAL' },
    ];

    for (const c of cases) {
      ServerVercelProviderClient.clearCache();
      const client = new ServerVercelProviderClient({
        baseUrl: 'https://api.openai.com/v1',
        apiKey: 'test-key',
        model: 'gpt-4o',
        fetchFn: async () =>
          new Response(JSON.stringify(c.body), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
      });

      await assert.rejects(
        () => client.generateChatCompletion([{ role: 'user', content: 'Plan' }], { schemaName: 'plan' }),
        (err) =>
          err instanceof ProviderError &&
          err.status === 502 &&
          err.code === c.code &&
          err.statusCode === 'INVALID_RESPONSE',
        `Expected INVALID_RESPONSE for ${c.name}`,
      );
    }
  });
});
