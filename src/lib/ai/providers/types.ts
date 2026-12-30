/**
 * Shared types for the pure AI provider registry, bundled model catalog, and
 * AI SDK adapter factory. These modules are client-safe and contain no secrets.
 */

export type ProviderId = string;

export type CapabilityType = 'language' | 'vision' | 'embedding';

export type AuthType =
  | 'api_key'
  | 'oauth_pkce'
  | 'service_account'
  | 'entra_id'
  | 'aws_sigv4'
  | 'none';

export type ProviderApiStyle =
  | 'openai'
  | 'anthropic'
  | 'google'
  | 'groq'
  | 'mistral'
  | 'deepseek'
  | 'openai-compatible';

export interface ProviderDefinition {
  id: ProviderId;
  name: string;
  npmPackage: string;
  apiStyle: ProviderApiStyle;
  /** Official API base URL, or empty string when the provider requires a user-supplied URL. */
  defaultBaseUrl: string;
  envVars: string[];
  authTypes: AuthType[];
  requiresBaseUrl: boolean;
  allowsCustomBaseUrl: boolean;
  isLocal: boolean;
  defaultHeaders: Record<string, string>;
  description: string;
  docsUrl: string;
  capabilities: CapabilityType[];
  supportsModelDiscovery: boolean;
}

export interface ModelCost {
  input: number | null;
  output: number | null;
  cacheRead: number | null;
  cacheWrite: number | null;
}

export interface ModelEntry {
  providerId: ProviderId;
  modelId: string;
  name: string;
  description?: string;
  free: boolean;
  freeEligible: boolean;
  catalogAvailable: boolean;
  toolCall: boolean;
  reasoning: boolean;
  attachment: boolean;
  vision: boolean;
  structuredOutput: boolean;
  contextLimit: number | null;
  outputLimit: number | null;
  inputModalities: string[];
  cost: ModelCost;
  source: 'catalog' | 'discovered' | 'custom';
}

export interface CredentialInput {
  authType: AuthType;
  apiKey?: string;
  accessToken?: string;
  refreshToken?: string;
  headers?: Record<string, string>;
  organization?: string;
  project?: string;
  region?: string;
  accountId?: string;
  expiresAt?: string;
  metadata?: Record<string, unknown>;
}

export interface AdapterSettings {
  providerId: ProviderId;
  modelId: string;
  baseUrl?: string;
  apiKey?: string;
  accessToken?: string;
  headers?: Record<string, string>;
  organization?: string;
  project?: string;
  fetchFn?: typeof fetch;
}
