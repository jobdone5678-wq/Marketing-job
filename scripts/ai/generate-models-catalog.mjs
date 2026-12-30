// Regenerates src/lib/ai/providers/catalog.generated.json from the MIT-licensed
// models.dev catalog (https://models.dev/api.json). Run intentionally when
// refreshing the bundled snapshot: node scripts/ai/generate-models-catalog.mjs
import { writeFile } from 'node:fs/promises';

const SOURCE = process.env.MODELS_DEV_URL || 'https://models.dev/api.json';
const CATALOG_PROVIDERS = {
  openai: 'openai',
  anthropic: 'anthropic',
  google: 'google',
  openrouter: 'openrouter',
  deepseek: 'deepseek',
  groq: 'groq',
  mistral: 'mistral',
  xai: 'xai',
  together: 'togetherai',
  fireworks: 'fireworks-ai',
  deepinfra: 'deepinfra',
  cerebras: 'cerebras',
  vercel_gateway: 'vercel',
  lmstudio: 'lmstudio',
};

const response = await fetch(SOURCE, { signal: AbortSignal.timeout(60_000) });
if (!response.ok) throw new Error(`models.dev returned HTTP ${response.status}`);
const raw = await response.json();
const snapshot = { source: SOURCE, fetchedAt: new Date().toISOString(), providers: {} };
let total = 0;
for (const [providerId, sourceId] of Object.entries(CATALOG_PROVIDERS)) {
  const p = raw[sourceId];
  if (!p) continue;
  const models = {};
  for (const [id, m] of Object.entries(p.models || {})) {
    if (!m || typeof m !== 'object') continue;
    const inputModalities = m.modalities?.input || [];
    const cost = m.cost || {};
    const limit = m.limit || {};
    const zeroCost = Number(cost.input || 0) === 0 && Number(cost.output || 0) === 0;
    models[id] = {
      id,
      name: m.name || id,
      ...(m.description ? { description: String(m.description).slice(0, 400) } : {}),
      free: zeroCost,
      toolCall: m.tool_call === true,
      reasoning: m.reasoning === true,
      attachment: m.attachment === true,
      vision: inputModalities.includes('image') || m.attachment === true,
      structuredOutput: m.structured_output === true || m.tool_call === true,
      contextLimit: limit.context ?? null,
      outputLimit: limit.output ?? null,
      inputModalities,
      cost: {
        input: cost.input ?? null,
        output: cost.output ?? null,
        cacheRead: cost.cache_read ?? null,
        cacheWrite: cost.cache_write ?? null,
      },
    };
    total++;
  }
  snapshot.providers[providerId] = {
    id: providerId,
    name: p.name || providerId,
    env: p.env || [],
    npm: p.npm || null,
    ...(p.api ? { api: p.api } : {}),
    ...(p.doc ? { doc: p.doc } : {}),
    models,
  };
}
await writeFile(new URL('../../src/lib/ai/providers/catalog.generated.json', import.meta.url), JSON.stringify(snapshot));
console.log(`wrote ${total} models across ${Object.keys(snapshot.providers).length} providers`);
