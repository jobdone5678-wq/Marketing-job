import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const component = readFileSync(
  new URL('../../src/components/candidate/ai-provider-settings.tsx', import.meta.url),
  'utf8'
);
const controls = readFileSync(
  new URL('../../src/components/candidate/ai-settings/controls.tsx', import.meta.url),
  'utf8'
);
const types = readFileSync(
  new URL('../../src/components/candidate/ai-settings/types.ts', import.meta.url),
  'utf8'
);
const allSource = `${component}\n${controls}\n${types}`;

test('AI settings UI contract: modes, registry providers, and fallback legacy flow', () => {
  for (const mode of ['server', 'portal_byok', 'extension_byok', 'local']) {
    assert.ok(component.includes(mode), `component must support mode ${mode}`);
  }
  for (const label of ['Server Managed (Default)', 'Your key, saved here', 'Your key, in the extension', 'Local model']) {
    assert.ok(component.includes(label), `mode card label must exist: ${label}`);
  }
  assert.ok(component.includes('/api/extension/ai/settings'));
  assert.ok(component.includes('/api/ai/providers'));
  assert.ok(component.includes('/api/ai/providers/'));
  assert.ok(component.includes('/models'));
  assert.ok(component.includes('/refresh'));
  assert.ok(component.includes('/api/extension/ai/test-connection'));
  assert.ok(component.includes('Provider registry unavailable'));
  assert.ok(controls.includes('role="combobox"'));
  assert.ok(controls.includes('role="listbox"'));
  assert.ok(controls.includes('role="option"'));
  assert.ok(controls.includes('aria-selected'));
  assert.ok(allSource.includes('Configured'));
  assert.ok(allSource.includes('Env'));
  assert.ok(allSource.includes('Free'));
  assert.ok(allSource.includes('Local'));
  assert.ok(component.includes('providers.find'));
  assert.ok(component.includes('defaultBaseUrl'));
});

test('AI settings UI contract: model search, filters, accessibility, and manual model ID', () => {
  assert.ok(controls.includes('Free only'));
  for (const cap of ['vision', 'tools', 'reasoning', 'attachment']) {
    assert.ok(allSource.includes(cap), `capability filter must exist: ${cap}`);
  }
  assert.ok(controls.includes('Verified'));
  assert.ok(controls.includes('Denied'));
  assert.ok(controls.includes('Not checked'));
  assert.ok(allSource.includes('Refresh models'));
  assert.ok(component.includes('Model ID'));
  assert.ok(component.includes("params.set('q'"));
  assert.ok(component.includes("params.set('free'"));
  assert.ok(component.includes("params.set('capability'"));
  assert.ok(
    !component.includes('.defaultModel'),
    'new UI must not use PROVIDER_PRESETS defaultModel as a source of truth'
  );
});

test('AI settings UI contract: credentials, OAuth, and masked hint behavior', () => {
  assert.ok(component.includes('API Key'));
  assert.ok(component.includes('Leave blank to keep current key'));
  assert.ok(component.includes('showKey'));
  assert.ok(component.includes('Organization (optional)'));
  assert.ok(component.includes('Project (optional)'));
  assert.ok(component.includes('Account ID (optional)'));
  assert.ok(component.includes('Region (optional)'));
  assert.ok(component.includes('Custom headers JSON (optional)'));
  assert.ok(component.includes('Connect with OpenRouter'));
  assert.ok(component.includes('/api/ai/oauth/openrouter/start?returnTo='));
  assert.ok(component.includes('encodeURIComponent'));
  assert.ok(component.includes('ai_oauth'));
  assert.ok(component.includes('/api/ai/credentials/'));
  assert.ok(component.includes("method: 'DELETE'"));
  assert.ok(component.includes('maskedHint'));
  assert.ok(component.includes('ApiKey') || component.includes('apiKey'));
});

test('AI settings UI contract: defaults, task overrides, fallback consent, save payload', () => {
  assert.ok(component.includes('defaultLanguage'));
  assert.ok(component.includes('defaultVision'));
  assert.ok(component.includes('taskOverrides'));
  for (const task of [
    'autofill_plan',
    'autofill_choose',
    'generate_answer',
    'cover_letter',
    'resume_extract',
    'ocr_extract',
    'relevance_rank',
  ]) {
    assert.ok(component.includes(task), `task override option must exist: ${task}`);
  }
  assert.ok(component.includes('fallbackPolicy'));
  assert.ok(component.includes('fallbackEnabled'));
  assert.ok(component.includes('consentVersion'));
  assert.ok(component.includes('consentedProviderIds'));
  assert.ok(component.includes('maxAttempts'));
  assert.ok(component.includes('cooldownSeconds'));
  assert.ok(component.includes('chain'));
  assert.ok(component.includes('Enable fallback'));
  assert.ok(
    component.includes(
      'Allow sending my application data to these fallback providers in the listed order'
    )
  );
  assert.ok(component.includes('No silent provider switch happens'));
  assert.ok(component.includes('credential'));
  assert.ok(component.includes('providerId'));
  assert.ok(component.includes('authType'));
  assert.ok(component.includes('configVersion'));
  assert.ok(component.includes('res.status === 409'));
  assert.ok(component.includes('await fetchSettings()'));
  assert.ok(component.includes("setApiKey('')"));
  assert.ok(component.includes('capabilities'));
  assert.ok(component.includes('latencyMs'));
});
