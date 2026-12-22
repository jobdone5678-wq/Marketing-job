import catalogSnapshot from './catalog.generated.json';
import type { ModelEntry } from './types';

interface RawCatalogCost {
  input?: number | null;
  output?: number | null;
  cacheRead?: number | null;
  cacheWrite?: number | null;
}

interface RawCatalogModel {
  id: string;
  name?: string;
  description?: string;
  free?: boolean;
  toolCall?: boolean;
  reasoning?: boolean;
  attachment?: boolean;
  vision?: boolean;
  structuredOutput?: boolean;
  contextLimit?: number | null;
  outputLimit?: number | null;
  inputModalities?: string[];
  cost?: RawCatalogCost;
}

interface RawCatalogProvider {
  id: string;
  name?: string;
  env?: string[];
  npm?: string | null;
  api?: string;
  doc?: string;
  models?: Record<string, RawCatalogModel>;
}

interface RawCatalogSnapshot {
  source?: string;
  fetchedAt?: string;
  providers: Record<string, RawCatalogProvider>;
}

const snapshot = catalogSnapshot as unknown as RawCatalogSnapshot;
const catalogCache = new Map<string, ModelEntry[]>();

function toNumberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function toModelEntry(providerId: string, raw: RawCatalogModel): ModelEntry {
  const free = raw.free === true;
  const entry: ModelEntry = {
    providerId,
    modelId: raw.id,
    name: raw.name || raw.id,
    free,
    freeEligible: free,
    catalogAvailable: true,
    toolCall: raw.toolCall === true,
    reasoning: raw.reasoning === true,
    attachment: raw.attachment === true,
    vision: raw.vision === true,
    structuredOutput: raw.structuredOutput === true,
    contextLimit: toNumberOrNull(raw.contextLimit),
    outputLimit: toNumberOrNull(raw.outputLimit),
    inputModalities: Array.isArray(raw.inputModalities) ? [...raw.inputModalities] : [],
    cost: {
      input: toNumberOrNull(raw.cost?.input),
      output: toNumberOrNull(raw.cost?.output),
      cacheRead: toNumberOrNull(raw.cost?.cacheRead),
      cacheWrite: toNumberOrNull(raw.cost?.cacheWrite),
    },
    source: 'catalog',
  };
  if (raw.description) entry.description = String(raw.description);
  return entry;
}

/**
 * Returns the bundled catalog models for a provider. Accessibility is not part
 * of catalog data and is intentionally never set here.
 */
export function getCatalogModels(providerId: string): ModelEntry[] {
  const cached = catalogCache.get(providerId);
  if (cached) return cached.slice();

  const provider = snapshot.providers[providerId];
  if (!provider?.models) {
    catalogCache.set(providerId, []);
    return [];
  }

  const entries = Object.values(provider.models)
    .filter((model): model is RawCatalogModel => Boolean(model && model.id))
    .map((model) => toModelEntry(providerId, model))
    .sort((left, right) => left.modelId.localeCompare(right.modelId));

  catalogCache.set(providerId, entries);
  return entries.slice();
}

export type ModelCapabilityFilter =
  | 'toolCall'
  | 'reasoning'
  | 'vision'
  | 'attachment'
  | 'structuredOutput'
  | 'tool_call'
  | 'structured_output'
  | 'language'
  | 'embedding';

export interface CatalogSearchOptions {
  query?: string;
  freeOnly?: boolean;
  capability?: ModelCapabilityFilter | string;
  limit?: number;
}

function matchesCapability(model: ModelEntry, capability: string): boolean {
  const normalized = capability.replace(/[_\s-]/g, '').toLowerCase();
  switch (normalized) {
    case 'language':
      return true;
    case 'vision':
      return model.vision;
    case 'embedding':
      return /embed/i.test(model.modelId) || /embed/i.test(model.name);
    case 'toolcall':
    case 'tools':
    case 'tool':
      return model.toolCall;
    case 'reasoning':
      return model.reasoning;
    case 'attachment':
    case 'attachments':
      return model.attachment;
    case 'structuredoutput':
    case 'structured':
    case 'json':
      return model.structuredOutput;
    case 'free':
      return model.freeEligible;
    default:
      return true;
  }
}

/**
 * Filters catalog models by a boolean model capability (toolCall, reasoning,
 * vision, attachment, structuredOutput) or a capability alias.
 */
export function filterByCapability(
  models: ModelEntry[],
  capability: ModelCapabilityFilter | string,
): ModelEntry[] {
  if (!capability) return models.slice();
  return models.filter((model) => matchesCapability(model, capability));
}

export function searchCatalogModels(
  providerId: string,
  options: CatalogSearchOptions = {},
): ModelEntry[] {
  let results = getCatalogModels(providerId);

  if (options.freeOnly) {
    results = results.filter((model) => model.freeEligible);
  }

  if (options.capability) {
    results = filterByCapability(results, options.capability);
  }

  const query = options.query?.trim().toLowerCase();
  if (query) {
    results = results.filter(
      (model) =>
        model.modelId.toLowerCase().includes(query) || model.name.toLowerCase().includes(query),
    );
  }

  if (typeof options.limit === 'number' && Number.isFinite(options.limit)) {
    const limit = Math.max(0, Math.floor(options.limit));
    results = results.slice(0, limit);
  }

  return results;
}
