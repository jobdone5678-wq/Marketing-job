export type {
  ProviderId,
  CapabilityType,
  AuthType,
  ProviderApiStyle,
  ProviderDefinition,
  ModelCost,
  ModelEntry,
  CredentialInput,
  AdapterSettings,
} from './types';

export {
  PROVIDERS,
  getProvider,
  listProviders,
  detectProviderFromLegacy,
  registryAuthHeaders,
} from './registry';
export type { LegacyProviderDetectionInput } from './registry';

export { getCatalogModels, filterByCapability, searchCatalogModels } from './catalog';
export type { ModelCapabilityFilter, CatalogSearchOptions } from './catalog';

export { createLanguageModel, adapterNameFor } from './adapters';
