import test from 'node:test';
import assert from 'node:assert/strict';
import { generateText } from 'ai';
import {
  PROVIDERS,
  getProvider,
  listProviders,
  detectProviderFromLegacy,
  registryAuthHeaders,
  createLanguageModel,
  adapterNameFor,
  getCatalogModels,
  searchCatalogModels,
  filterByCapability,
} from '../../src/lib/ai/providers/index.ts';

const EXPECTED_PROVIDER_IDS = [
  'openai',
  'anthropic',
  'google',
  'openrouter',
  'deepseek',
  'groq',
  'mistral',
  'xai',
  'together',
  'fireworks',
  'deepinfra',
  'cerebras',
  'vercel_gateway',
  'ollama',
  'lmstudio',
  'custom',
];

test('provider registry exposes complete metadata for every server-supported provider', () => {
  assert.equal(PROVIDERS.length, EXPECTED_PROVIDER_IDS.length);
  assert.deepEqual(
    PROVIDERS.map((provider) => provider.id).sort(),
    [...EXPECTED_PROVIDER_IDS].sort(),
  );
  assert.deepEqual(
    listProviders().map((provider) => provider.id).sort(),
    [...EXPECTED_PROVIDER_IDS].sort(),
  );

  for (const id of EXPECTED_PROVIDER_IDS) {
    const definition = getProvider(id);
    assert.ok(definition, `${id} should exist`);
    assert.equal(definition.id, id);
    assert.equal(typeof definition.name, 'string');
    assert.ok(definition.name.length > 0);
    assert.ok(definition.npmPackage.startsWith('@ai-sdk/'));
    assert.ok(definition.apiStyle.length > 0);
    assert.ok(Array.isArray(definition.envVars));
    assert.ok(Array.isArray(definition.authTypes));
    assert.ok(definition.authTypes.length > 0);
    assert.ok(definition.capabilities.includes('language'));
    assert.equal(typeof definition.requiresBaseUrl, 'boolean');
    assert.equal(typeof definition.allowsCustomBaseUrl, 'boolean');
    assert.equal(typeof definition.isLocal, 'boolean');
    assert.equal(typeof definition.defaultHeaders, 'object');
    assert.equal(typeof definition.description, 'string');
    assert.ok(definition.description.length > 0);
    assert.equal(typeof definition.supportsModelDiscovery, 'boolean');
  }

  assert.equal(getProvider('not-a-provider'), undefined);
  assert.equal(listProviders().length, PROVIDERS.length);

  assert.match(getProvider('openai').defaultBaseUrl, /^https:\/\/api\.openai\.com\/v1$/);
  assert.match(getProvider('anthropic').defaultBaseUrl, /^https:\/\/api\.anthropic\.com\/v1$/);
  assert.match(
    getProvider('google').defaultBaseUrl,
    /^https:\/\/generativelanguage\.googleapis\.com\/v1beta$/,
  );
  assert.equal(getProvider('openrouter').defaultBaseUrl, 'https://openrouter.ai/api/v1');
  assert.match(getProvider('deepseek').defaultBaseUrl, /^https:\/\/api\.deepseek\.com/);
  assert.equal(getProvider('groq').defaultBaseUrl, 'https://api.groq.com/openai/v1');
  assert.equal(getProvider('mistral').defaultBaseUrl, 'https://api.mistral.ai/v1');
  assert.equal(getProvider('xai').defaultBaseUrl, 'https://api.x.ai/v1');
  assert.equal(getProvider('together').defaultBaseUrl, 'https://api.together.xyz/v1');
  assert.match(
    getProvider('fireworks').defaultBaseUrl,
    /^https:\/\/api\.fireworks\.ai\/inference\/v1\/?$/,
  );
  assert.equal(getProvider('deepinfra').defaultBaseUrl, 'https://api.deepinfra.com/v1/openai');
  assert.equal(getProvider('cerebras').defaultBaseUrl, 'https://api.cerebras.ai/v1');
  assert.equal(getProvider('vercel_gateway').defaultBaseUrl, 'https://ai-gateway.vercel.sh/v1');
  assert.match(getProvider('ollama').defaultBaseUrl, /^http:\/\/(?:localhost|127\.0\.0\.1):11434\/v1$/);
  assert.match(getProvider('lmstudio').defaultBaseUrl, /^http:\/\/(?:localhost|127\.0\.0\.1):1234\/v1$/);

  assert.deepEqual(getProvider('openai').envVars, ['OPENAI_API_KEY']);
  assert.deepEqual(getProvider('anthropic').envVars, ['ANTHROPIC_API_KEY']);
  assert.ok(getProvider('google').envVars.includes('GOOGLE_GENERATIVE_AI_API_KEY'));
  assert.ok(getProvider('openrouter').envVars.includes('OPENROUTER_API_KEY'));
  assert.deepEqual(getProvider('vercel_gateway').envVars, ['AI_GATEWAY_API_KEY']);

  const openrouter = getProvider('openrouter');
  assert.ok(openrouter.authTypes.includes('api_key'));
  assert.ok(openrouter.authTypes.includes('oauth_pkce'));

  for (const localId of ['ollama', 'lmstudio']) {
    const local = getProvider(localId);
    assert.deepEqual(local.authTypes, ['none']);
    assert.equal(local.isLocal, true);
    assert.equal(local.requiresBaseUrl, false);
  }

  const custom = getProvider('custom');
  assert.equal(custom.requiresBaseUrl, true);
  assert.equal(custom.allowsCustomBaseUrl, true);
  assert.ok(custom.authTypes.includes('api_key'));
  assert.equal(custom.defaultBaseUrl, '');
});

test('detectProviderFromLegacy maps legacy names, base URL hosts, and safe key prefixes', () => {
  const cases = [
    [{ provider: 'openai' }, 'openai'],
    [{ provider: 'openrouter' }, 'openrouter'],
    [{ provider: 'deepseek' }, 'deepseek'],
    [{ provider: 'groq' }, 'groq'],
    [{ provider: 'mistral' }, 'mistral'],
    [{ provider: 'ollama' }, 'ollama'],
    [{ provider: 'lm_studio' }, 'lmstudio'],
    [{ provider: 'custom' }, 'custom'],
    [{ baseUrl: 'https://api.openai.com/v1' }, 'openai'],
    [{ baseUrl: 'https://api.anthropic.com/v1' }, 'anthropic'],
    [{ baseUrl: 'https://generativelanguage.googleapis.com/v1beta' }, 'google'],
    [{ baseUrl: 'https://openrouter.ai/api/v1' }, 'openrouter'],
    [{ baseUrl: 'https://api.deepseek.com/v1' }, 'deepseek'],
    [{ baseUrl: 'https://api.groq.com/openai/v1' }, 'groq'],
    [{ baseUrl: 'https://api.mistral.ai/v1' }, 'mistral'],
    [{ baseUrl: 'https://api.x.ai/v1' }, 'xai'],
    [{ baseUrl: 'https://api.together.xyz/v1' }, 'together'],
    [{ baseUrl: 'https://api.fireworks.ai/inference/v1/' }, 'fireworks'],
    [{ baseUrl: 'https://api.deepinfra.com/v1/openai' }, 'deepinfra'],
    [{ baseUrl: 'https://api.cerebras.ai/v1' }, 'cerebras'],
    [{ baseUrl: 'https://ai-gateway.vercel.sh/v1' }, 'vercel_gateway'],
    [{ baseUrl: 'http://localhost:11434/v1' }, 'ollama'],
    [{ baseUrl: 'http://127.0.0.1:1234/v1' }, 'lmstudio'],
    [{ baseUrl: 'http://localhost:4567/v1' }, 'custom'],
    [{ apiKey: 'AIzaSyFakeUnitTestKey' }, 'google'],
    [{ apiKey: 'sk-or-fake-unit-test-key' }, 'openrouter'],
    [{ apiKey: 'vck_fake_unit_test_key' }, 'vercel_gateway'],
    [{ apiKey: 'gsk_fake_unit_test_key' }, 'groq'],
    // Explicit provider wins over a secret prefix; no model rewriting occurs.
    [{ provider: 'openai', apiKey: 'AIzaSyFakeUnitTestKey' }, 'openai'],
    [{}, null],
  ];

  for (const [input, expected] of cases) {
    assert.equal(detectProviderFromLegacy(input), expected, JSON.stringify(input));
  }
});

test('adapter factory creates a language model for every provider family without network calls', async () => {
  let fetchCalls = 0;
  const fetchFn = async () => {
    fetchCalls += 1;
    throw new Error('network should not be called while creating adapters');
  };
  const modelId = 'registry-test-model';
  const expectedAdapterNames = {
    openai: 'openai',
    anthropic: 'anthropic',
    google: 'google',
    groq: 'groq',
    mistral: 'mistral',
    deepseek: 'deepseek',
    openrouter: 'openai-compatible',
    xai: 'openai-compatible',
    together: 'openai-compatible',
    fireworks: 'openai-compatible',
    deepinfra: 'openai-compatible',
    cerebras: 'openai-compatible',
    vercel_gateway: 'openai-compatible',
    ollama: 'openai-compatible',
    lmstudio: 'openai-compatible',
    custom: 'openai-compatible',
  };

  for (const definition of listProviders()) {
    assert.equal(adapterNameFor(definition.id), expectedAdapterNames[definition.id]);
    assert.equal(adapterNameFor(definition.id), definition.apiStyle);

    const model = await createLanguageModel({
      providerId: definition.id,
      modelId,
      baseUrl: definition.id === 'custom' ? 'https://compat.example.test/v1' : undefined,
      apiKey: definition.id === 'custom' ? 'unit-test-secret-value' : `key-for-${definition.id}`,
      headers: { 'X-Registry-Test': '1' },
      fetchFn,
    });
    assert.ok(model, `${definition.id} should return a model`);
    assert.equal(model.modelId, modelId);
    assert.equal(typeof model.provider, 'string');
    assert.ok(model.provider.length > 0);
    assert.equal(typeof model.doGenerate, 'function');
  }

  assert.equal(fetchCalls, 0);
});

test('adapter factory validates provider, model, and required base URL', async () => {
  const secret = 'unit-test-secret-must-not-leak';
  await assert.rejects(
    () => createLanguageModel({ providerId: 'unknown-provider', modelId: 'm', apiKey: secret }),
    (error) => {
      assert.match(error.message, /Unknown AI provider/);
      assert.equal(error.message.includes(secret), false);
      return true;
    },
  );

  await assert.rejects(
    () => createLanguageModel({ providerId: 'custom', modelId: 'm', apiKey: secret }),
    (error) => {
      assert.match(error.message, /requires a base URL/);
      assert.equal(error.message.includes(secret), false);
      return true;
    },
  );

  await assert.rejects(
    () =>
      createLanguageModel({
        providerId: 'openai',
        modelId: '   ',
        apiKey: secret,
        fetchFn: async () => new Response('{}'),
      }),
    (error) => {
      assert.match(error.message, /model ID is required/);
      assert.equal(error.message.includes(secret), false);
      return true;
    },
  );
});

test('OpenAI-compatible adapter invokes the configured base URL with auth and custom headers', async () => {
  const secret = 'unit-test-openrouter-secret';
  let capturedUrl = '';
  let capturedInit;

  const fetchFn = async (url, init) => {
    capturedUrl = String(url);
    capturedInit = init;
    return new Response(
      JSON.stringify({
        id: 'chatcmpl-registry-test',
        object: 'chat.completion',
        created: 1,
        model: 'registry-test-model',
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: 'pong' },
            finish_reason: 'stop',
          },
        ],
        usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  };

  const model = await createLanguageModel({
    providerId: 'openrouter',
    modelId: 'registry-test-model',
    baseUrl: 'https://compat.example.test/v1',
    apiKey: secret,
    headers: { 'X-Custom-Trace': 'trace-1' },
    fetchFn,
  });

  const result = await generateText({ model, prompt: 'ping' });
  assert.equal(result.text, 'pong');
  assert.equal(capturedUrl, 'https://compat.example.test/v1/chat/completions');

  const headers = new Headers(capturedInit.headers);
  assert.equal(headers.get('authorization'), `Bearer ${secret}`);
  assert.equal(headers.get('x-custom-trace'), 'trace-1');

  const body = JSON.parse(capturedInit.body);
  assert.equal(body.model, 'registry-test-model');
});

test('catalog access maps bundled models, searches, and filters without accessibility data', () => {
  const catalogProviderIds = [
    'openai',
    'anthropic',
    'google',
    'openrouter',
    'deepseek',
    'groq',
    'mistral',
    'xai',
    'together',
    'fireworks',
    'deepinfra',
    'cerebras',
    'vercel_gateway',
    'lmstudio',
  ];

  for (const providerId of catalogProviderIds) {
    const models = getCatalogModels(providerId);
    assert.ok(models.length > 0, `${providerId} should have bundled catalog models`);
    for (const model of models.slice(0, 10)) {
      assert.equal(model.providerId, providerId);
      assert.equal(model.source, 'catalog');
      assert.equal(model.catalogAvailable, true);
      assert.equal(model.freeEligible, model.free);
      assert.ok(Array.isArray(model.inputModalities));
      assert.equal(typeof model.toolCall, 'boolean');
      assert.equal(typeof model.reasoning, 'boolean');
      assert.equal(typeof model.vision, 'boolean');
      assert.equal(typeof model.attachment, 'boolean');
      assert.equal(typeof model.structuredOutput, 'boolean');
      assert.equal(typeof model.cost, 'object');
      assert.equal('accessibility' in model, false);
    }
  }

  assert.deepEqual(getCatalogModels('ollama'), []);
  assert.deepEqual(getCatalogModels('custom'), []);
  assert.deepEqual(getCatalogModels('missing-provider'), []);

  const allOpenAi = getCatalogModels('openai');
  const gptSearch = searchCatalogModels('openai', { query: 'GPT', limit: 5 });
  assert.ok(gptSearch.length > 0);
  assert.ok(gptSearch.length <= 5);
  for (const model of gptSearch) {
    assert.ok(
      model.modelId.toLowerCase().includes('gpt') || model.name.toLowerCase().includes('gpt'),
    );
  }

  const freeModels = searchCatalogModels('openrouter', { freeOnly: true, limit: 5 });
  assert.ok(freeModels.length > 0);
  assert.ok(freeModels.length <= 5);
  for (const model of freeModels) {
    assert.equal(model.freeEligible, true);
    assert.equal(model.free, true);
  }

  assert.deepEqual(searchCatalogModels('openrouter', { limit: 0 }), []);

  const freeSearch = searchCatalogModels('openrouter', {
    freeOnly: true,
    query: 'deepseek',
    limit: 10,
  });
  for (const model of freeSearch) {
    assert.equal(model.freeEligible, true);
    assert.ok(
      model.modelId.toLowerCase().includes('deepseek') ||
        model.name.toLowerCase().includes('deepseek'),
    );
  }

  for (const capability of ['toolCall', 'reasoning', 'vision', 'attachment', 'structuredOutput']) {
    const filtered = filterByCapability(allOpenAi, capability);
    assert.ok(filtered.length > 0, `${capability} should match some OpenAI models`);
    assert.ok(filtered.every((model) => model[capability] === true));
    assert.equal(
      filtered.length,
      allOpenAi.filter((model) => model[capability] === true).length,
    );
  }

  const visionSearch = searchCatalogModels('openai', { capability: 'vision', limit: 3 });
  assert.ok(visionSearch.length > 0);
  assert.ok(visionSearch.every((model) => model.vision === true));

  const modelIds = new Set(allOpenAi.map((model) => model.modelId));
  assert.equal(modelIds.size, allOpenAi.length);
});

test('registryAuthHeaders builds provider auth headers and never logs secrets', () => {
  const secret = 'unit-test-auth-secret-value';
  const openai = getProvider('openai');
  const openaiHeaders = registryAuthHeaders(openai, {
    authType: 'api_key',
    apiKey: secret,
    organization: 'org-unit',
    project: 'proj-unit',
    headers: { 'X-Trace-Id': 'trace-9' },
  });
  assert.equal(openaiHeaders.Authorization, `Bearer ${secret}`);
  assert.equal(openaiHeaders['OpenAI-Organization'], 'org-unit');
  assert.equal(openaiHeaders['OpenAI-Project'], 'proj-unit');
  assert.equal(openaiHeaders['X-Trace-Id'], 'trace-9');
  assert.deepEqual(openai.defaultHeaders, {});

  const anthropicHeaders = registryAuthHeaders(getProvider('anthropic'), {
    authType: 'api_key',
    apiKey: secret,
  });
  assert.equal(anthropicHeaders['x-api-key'], secret);
  assert.equal(anthropicHeaders.Authorization, undefined);

  const googleHeaders = registryAuthHeaders(getProvider('google'), {
    authType: 'api_key',
    apiKey: secret,
  });
  assert.equal(googleHeaders['x-goog-api-key'], secret);
  assert.equal(googleHeaders.Authorization, undefined);

  const oauthHeaders = registryAuthHeaders(getProvider('openrouter'), {
    authType: 'oauth_pkce',
    accessToken: secret,
  });
  assert.equal(oauthHeaders.Authorization, `Bearer ${secret}`);

  const ollama = getProvider('ollama');
  assert.deepEqual(registryAuthHeaders(ollama, { authType: 'none' }), {});
  assert.equal(
    registryAuthHeaders(ollama, { authType: 'none', apiKey: secret }).Authorization,
    `Bearer ${secret}`,
  );

  const logged = [];
  const originalConsole = {};
  for (const method of ['log', 'info', 'warn', 'error', 'debug']) {
    originalConsole[method] = console[method];
    console[method] = (...args) => logged.push(args);
  }
  try {
    const detected = detectProviderFromLegacy({ apiKey: `sk-or-${secret}` });
    assert.equal(detected, 'openrouter');
    const headers = registryAuthHeaders(getProvider('openrouter'), {
      authType: 'api_key',
      apiKey: secret,
    });
    assert.equal(headers.Authorization, `Bearer ${secret}`);
  } finally {
    for (const method of Object.keys(originalConsole)) {
      console[method] = originalConsole[method];
    }
  }
  assert.deepEqual(logged, []);

  const serializedProviders = JSON.stringify(PROVIDERS);
  assert.equal(serializedProviders.includes(secret), false);
  assert.equal(serializedProviders.includes('Authorization'), false);
});
