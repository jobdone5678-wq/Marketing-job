/* eslint-disable react-hooks/set-state-in-effect -- This settings panel deliberately syncs fetched remote settings, provider metadata and model lists into local form state. */
'use client';

import * as React from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import {
  Sparkles,
  CheckCircle2,
  XCircle,
  ShieldCheck,
  Key,
  RefreshCw,
  Eye,
  EyeOff,
  Server,
  Laptop,
  Plus,
  Trash2,
  ArrowUp,
  ArrowDown,
  AlertTriangle,
  ChevronDown,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  CapabilitySummary,
  ModelCombobox,
  ModelRefFields,
  ProviderCombobox,
} from '@/components/candidate/ai-settings/controls';
import {
  asFiniteNumber,
  asRecord,
  asStringArray,
  authTypeLabel,
  firstNonEmptyString,
  normalizeChain,
  normalizeMode,
  normalizeModelRef,
  normalizeModels,
  normalizeProviderList,
  normalizeTaskOverrides,
  parseHeadersJson,
  providerMatches,
  type FallbackChainRow,
  type ModelInfo,
  type ModelRef,
  type ProviderInfo,
  type SavedCredential,
  type ServerManagedInfo,
  type TaskOption,
  type TaskOverrideRow,
  type TestResult,
} from '@/components/candidate/ai-settings/types';

export type AiMode = 'server' | 'portal_byok' | 'extension_byok' | 'local';

/**
 * Legacy presets kept for API/backward compatibility.
 * The rebuilt UI reads provider metadata from /api/ai/providers and models
 * from /api/ai/providers/:id/models instead of relying on hardcoded model defaults.
 */
export const PROVIDER_PRESETS: Record<
  string,
  { label: string; defaultBaseUrl: string; defaultModel: string }
> = {
  server: {
    label: 'NextKinHR Managed (Default)',
    defaultBaseUrl: '',
    defaultModel: '',
  },
  openrouter: {
    label: 'OpenRouter (BYOK)',
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'deepseek/deepseek-chat',
  },
  deepseek: {
    label: 'DeepSeek (BYOK)',
    defaultBaseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
  },
  openai: {
    label: 'OpenAI (BYOK)',
    defaultBaseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
  },
  groq: {
    label: 'Groq (BYOK)',
    defaultBaseUrl: 'https://api.groq.com/openai/v1',
    defaultModel: 'llama-3.3-70b-versatile',
  },
  mistral: {
    label: 'Mistral AI (BYOK)',
    defaultBaseUrl: 'https://api.mistral.ai/v1',
    defaultModel: 'mistral-small-latest',
  },
  ollama: {
    label: 'Ollama (Local Offline)',
    defaultBaseUrl: 'http://localhost:11434/v1',
    defaultModel: 'llama3.2:latest',
  },
  lm_studio: {
    label: 'LM Studio (Local Offline)',
    defaultBaseUrl: 'http://localhost:1234/v1',
    defaultModel: 'local-model',
  },
  custom: {
    label: 'Custom OpenAI-Compatible',
    defaultBaseUrl: '',
    defaultModel: '',
  },
};

export interface AiProviderSettingsProps {
  candidateId?: string;
}

const LEGACY_PROVIDER_IDS: string[] = [
  'server',
  'openrouter',
  'deepseek',
  'openai',
  'groq',
  'mistral',
  'ollama',
  'lm_studio',
  'custom',
];

const MODE_OPTIONS: Array<{
  mode: AiMode;
  title: string;
  description: string;
  icon: React.ComponentType<{ className?: string }>;
  iconClass: string;
}> = [
  {
    mode: 'server',
    title: 'Server Managed (Default)',
    description: 'Ready to use out of the box. No API key needed.',
    icon: Server,
    iconClass: 'text-primary',
  },
  {
    mode: 'portal_byok',
    title: 'Your key, saved here',
    description: 'Use your own API key, stored encrypted on the server.',
    icon: ShieldCheck,
    iconClass: 'text-emerald-500',
  },
  {
    mode: 'extension_byok',
    title: 'Your key, in the extension',
    description: 'Use your own provider and key for extension autofill.',
    icon: Key,
    iconClass: 'text-amber-500',
  },
  {
    mode: 'local',
    title: 'Local model',
    description: 'Run Ollama or LM Studio on your computer.',
    icon: Laptop,
    iconClass: 'text-blue-500',
  },
];

const TASK_OPTIONS: TaskOption[] = [
  { task: 'autofill_plan', label: 'Autofill planning', capability: 'language' },
  { task: 'autofill_choose', label: 'Combobox choice', capability: 'language' },
  { task: 'generate_answer', label: 'Generate answer', capability: 'language' },
  { task: 'cover_letter', label: 'Cover letter', capability: 'language' },
  { task: 'resume_extract', label: 'Resume extraction', capability: 'language' },
  { task: 'ocr_extract', label: 'OCR extraction', capability: 'vision' },
  { task: 'relevance_rank', label: 'Relevance ranking', capability: 'language' },
];

const TASK_CAPABILITY_MAP: Record<string, string> = TASK_OPTIONS.reduce(
  (acc, item) => {
    acc[item.task] = item.capability;
    return acc;
  },
  {} as Record<string, string>
);

const TASK_LABEL_MAP: Record<string, string> = TASK_OPTIONS.reduce(
  (acc, item) => {
    acc[item.task] = item.label;
    return acc;
  },
  {} as Record<string, string>
);

function registryProviderId(id: string): string {
  return id === 'lm_studio' ? 'lmstudio' : id;
}

function apiErrorMessage(payload: unknown, fallback: string): string {
  const record = asRecord(payload);
  const base = firstNonEmptyString(record.error, record.message) || fallback;
  const issues = Array.isArray(record.issues) ? record.issues : [];
  if (issues.length > 0) {
    const issue = asRecord(issues[0]);
    const issueMessage = firstNonEmptyString(issue.message);
    if (issueMessage) {
      const path = Array.isArray(issue.path) ? issue.path.join('.') : '';
      return path ? `${base}: ${path} ${issueMessage}` : `${base}: ${issueMessage}`;
    }
  }
  return base;
}

function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = React.useState(value);
  React.useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delayMs);
    return () => window.clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

export function AiProviderSettings({ candidateId }: AiProviderSettingsProps) {
  const [mode, setMode] = React.useState<AiMode>('server');
  const [provider, setProvider] = React.useState<string>('server');
  const [providerId, setProviderId] = React.useState<string>('');
  const [authType, setAuthType] = React.useState<string>('api_key');
  const [baseUrl, setBaseUrl] = React.useState('');
  const [apiKey, setApiKey] = React.useState('');
  const [modelId, setModelId] = React.useState('');
  const [organization, setOrganization] = React.useState('');
  const [project, setProject] = React.useState('');
  const [accountId, setAccountId] = React.useState('');
  const [region, setRegion] = React.useState('');
  const [headersJson, setHeadersJson] = React.useState('');
  const [credentialLabel, setCredentialLabel] = React.useState('');
  const [configVersion, setConfigVersion] = React.useState(1);
  const [hasApiKey, setHasApiKey] = React.useState(false);
  const [maskedApiKey, setMaskedApiKey] = React.useState<string | null>(null);

  const [credentials, setCredentials] = React.useState<SavedCredential[]>([]);
  const [serverManaged, setServerManaged] = React.useState<ServerManagedInfo | null>(null);

  const [defaultLanguage, setDefaultLanguage] = React.useState<ModelRef | null>(null);
  const [defaultVision, setDefaultVision] = React.useState<ModelRef | null>(null);
  const [taskOverrides, setTaskOverrides] = React.useState<TaskOverrideRow[]>([]);
  const [pendingTask, setPendingTask] = React.useState('');

  const [fallbackEnabled, setFallbackEnabled] = React.useState(false);
  const [fallbackConsent, setFallbackConsent] = React.useState(false);
  const [fallbackMaxAttempts, setFallbackMaxAttempts] = React.useState(2);
  const [fallbackCooldown, setFallbackCooldown] = React.useState(30);
  const [fallbackChain, setFallbackChain] = React.useState<FallbackChainRow[]>([]);
  const [fallbackRetryOn, setFallbackRetryOn] = React.useState<string[] | undefined>(undefined);

  const [providers, setProviders] = React.useState<ProviderInfo[]>([]);
  const [providersLoaded, setProvidersLoaded] = React.useState(false);
  const [providerLoadFailed, setProviderLoadFailed] = React.useState(false);

  const [modelQuery, setModelQuery] = React.useState('');
  const debouncedModelQuery = useDebouncedValue(modelQuery, 250);
  const [models, setModels] = React.useState<ModelInfo[]>([]);
  const [modelsLoading, setModelsLoading] = React.useState(false);
  const [modelsError, setModelsError] = React.useState<string | null>(null);
  const [freeOnly, setFreeOnly] = React.useState(false);
  const [selectedCapabilities, setSelectedCapabilities] = React.useState<string[]>([]);
  const [refreshingModels, setRefreshingModels] = React.useState(false);
  const [modelRefreshNonce, setModelRefreshNonce] = React.useState(0);

  const [loading, setLoading] = React.useState(true);
  const [saving, setSaving] = React.useState(false);
  const [testing, setTesting] = React.useState(false);
  const [showKey, setShowKey] = React.useState(false);
  const [testResult, setTestResult] = React.useState<TestResult | null>(null);
  const [deletingCredentialId, setDeletingCredentialId] = React.useState<string | null>(null);
  const [showCustomBaseUrl, setShowCustomBaseUrl] = React.useState(false);
  const [showManualModelId, setShowManualModelId] = React.useState(false);

  const oauthHandledRef = React.useRef(false);

  const applySettings = React.useCallback((data: Record<string, unknown>) => {
    const nextMode = normalizeMode(data.mode);
    const legacyProvider = firstNonEmptyString(data.provider, data.providerId, 'server');
    const nextProviderId = firstNonEmptyString(
      data.providerId,
      data.provider_id,
      data.provider === 'server' ? '' : data.provider
    );

    const resolvedProviderId = nextProviderId || (nextMode === 'server' ? '' : legacyProvider);
    const resolvedLegacyProvider =
      nextMode !== 'server' && resolvedProviderId && legacyProvider === 'server'
        ? resolvedProviderId
        : legacyProvider;
    setMode(nextMode);
    setProvider(resolvedLegacyProvider);
    setProviderId(resolvedProviderId);
    setAuthType(firstNonEmptyString(data.authType, data.auth_type) || 'api_key');
    setBaseUrl(firstNonEmptyString(data.baseUrl, data.base_url));
    setModelId(firstNonEmptyString(data.modelId, data.model_id));
    setConfigVersion(
      typeof data.configVersion === 'number' && Number.isFinite(data.configVersion)
        ? data.configVersion
        : typeof data.config_version === 'number' && Number.isFinite(data.config_version)
          ? data.config_version
          : 1
    );
    setHasApiKey(Boolean(data.hasApiKey));
    setMaskedApiKey(firstNonEmptyString(data.maskedApiKey, data.masked_api_key) || null);

    const rawCredentials = Array.isArray(data.credentials) ? data.credentials : [];
    const parsedCredentials: SavedCredential[] = [];
    for (const item of rawCredentials) {
      const r = asRecord(item);
      const id = firstNonEmptyString(r.id);
      if (!id) continue;
      parsedCredentials.push({
        id,
        providerId: firstNonEmptyString(r.providerId, r.provider_id),
        authType: firstNonEmptyString(r.authType, r.auth_type),
        label: firstNonEmptyString(r.label),
        maskedHint: firstNonEmptyString(r.maskedHint, r.masked_hint),
        status: firstNonEmptyString(r.status) || 'active',
        metadata:
          r.metadata && typeof r.metadata === 'object' && !Array.isArray(r.metadata)
            ? (r.metadata as Record<string, unknown>)
            : r.non_secret_metadata && typeof r.non_secret_metadata === 'object'
              ? (r.non_secret_metadata as Record<string, unknown>)
              : null,
      });
    }
    setCredentials(parsedCredentials);

    const smRecord = asRecord(data.serverManaged);
    if (Object.keys(smRecord).length > 0) {
      const rawProviders = smRecord.providers;
      const providerIds = Array.isArray(rawProviders)
        ? rawProviders
            .map((item) =>
              typeof item === 'string'
                ? item
                : firstNonEmptyString(asRecord(item).id, asRecord(item).name)
            )
            .filter(Boolean)
        : [];
      setServerManaged({
        configured: smRecord.configured === true,
        providers: providerIds,
      });
    } else {
      setServerManaged(null);
    }

    const languageRef =
      normalizeModelRef(data.defaultLanguage) ||
      normalizeModelRef({
        providerId: data.defaultLanguageProviderId,
        modelId: data.defaultLanguageModelId,
      });
    setDefaultLanguage(languageRef);
    const visionRef =
      normalizeModelRef(data.defaultVision) ||
      normalizeModelRef({
        providerId: data.defaultVisionProviderId,
        modelId: data.defaultVisionModelId,
      });
    setDefaultVision(visionRef);

    setTaskOverrides(normalizeTaskOverrides(data.taskOverrides));

    const fallbackRecord = asRecord(data.fallbackPolicy);
    if (Object.keys(fallbackRecord).length > 0) {
      const consentVersion =
        asFiniteNumber(fallbackRecord.consentVersion) ??
        asFiniteNumber(fallbackRecord.consent_version);
      const consentedProviderIds = asStringArray(
        fallbackRecord.consentedProviderIds ?? fallbackRecord.consented_provider_ids
      );
      setFallbackEnabled(fallbackRecord.enabled === true);
      setFallbackConsent(
        (consentVersion !== null && consentVersion >= 1) || consentedProviderIds.length > 0
      );
      const maxAttempts =
        asFiniteNumber(fallbackRecord.maxAttempts) ??
        asFiniteNumber(fallbackRecord.max_attempts) ??
        2;
      setFallbackMaxAttempts(Math.min(4, Math.max(1, Math.round(maxAttempts))));
      const cooldown =
        asFiniteNumber(fallbackRecord.cooldownSeconds) ??
        asFiniteNumber(fallbackRecord.cooldown_seconds) ??
        30;
      setFallbackCooldown(Math.max(0, Math.round(cooldown)));
      setFallbackChain(normalizeChain(fallbackRecord.chain));
      const retryOn = fallbackRecord.retryOn ?? fallbackRecord.retry_on;
      if (Array.isArray(retryOn)) {
        setFallbackRetryOn(asStringArray(retryOn));
      } else {
        setFallbackRetryOn(undefined);
      }
    } else {
      setFallbackEnabled(false);
      setFallbackConsent(false);
      setFallbackMaxAttempts(2);
      setFallbackCooldown(30);
      setFallbackChain([]);
      setFallbackRetryOn(undefined);
    }
  }, []);

  const fetchSettings = React.useCallback(
    async (options?: { silent?: boolean }) => {
      try {
        if (!options?.silent) setLoading(true);
        const res = await fetch('/api/extension/ai/settings', { cache: 'no-store' });
        if (!res.ok) {
          const body = await res.json().catch(() => null);
          throw new Error(
            firstNonEmptyString(asRecord(body).error) || 'Failed to load AI settings'
          );
        }
        const data = asRecord(await res.json());
        applySettings(data);
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : 'Failed to load AI provider settings';
        toast.error(message);
      } finally {
        if (!options?.silent) setLoading(false);
      }
    },
    [applySettings]
  );

  const loadProviders = React.useCallback(async (preserveFallbackOnError = false) => {
    try {
      const res = await fetch('/api/ai/providers', { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json: unknown = await res.json();
      const list = normalizeProviderList(json);
      if (list.length === 0) throw new Error('Provider registry returned no providers');
      setProviders(list);
      setProviderLoadFailed(false);
    } catch {
      if (!preserveFallbackOnError) setProviderLoadFailed(true);
    } finally {
      setProvidersLoaded(true);
    }
  }, []);

  React.useEffect(() => {
    void fetchSettings();
  }, [fetchSettings]);

  React.useEffect(() => {
    if (oauthHandledRef.current) return;
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const oauthStatus = params.get('ai_oauth');
    if (!oauthStatus) return;
    oauthHandledRef.current = true;

    if (oauthStatus === 'connected') {
      toast.success('OpenRouter connected. AI settings reloaded.');
      void fetchSettings({ silent: true });
    } else if (oauthStatus === 'error' || oauthStatus === 'denied') {
      toast.error(
        params.get('ai_oauth_error') ||
          params.get('message') ||
          'OpenRouter connection was not completed.'
      );
    }

    params.delete('ai_oauth');
    params.delete('ai_oauth_error');
    const query = params.toString();
    const nextUrl = `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`;
    window.history.replaceState({}, '', nextUrl);
  }, [fetchSettings]);

  React.useEffect(() => {
    if (mode === 'server' || providersLoaded) return;
    void loadProviders();
  }, [mode, providersLoaded, loadProviders]);

  const selectedProvider = React.useMemo(
    () => providers.find((item) => providerMatches(item.id, providerId)) || null,
    [providers, providerId]
  );

  const isLocalProvider =
    Boolean(selectedProvider?.isLocal) ||
    providerId === 'ollama' ||
    providerId === 'lm_studio' ||
    providerId === 'lmstudio';

  const selectedAuthTypes = React.useMemo(() => {
    if (selectedProvider?.authTypes.length) return selectedProvider.authTypes;
    if (isLocalProvider) return ['none'];
    return ['api_key'];
  }, [selectedProvider, isLocalProvider]);

  const requiresBaseUrl =
    Boolean(selectedProvider?.requiresBaseUrl) ||
    providerId === 'custom' ||
    (!selectedProvider && provider === 'custom');

  React.useEffect(() => {
    if (mode === 'server' || baseUrl || !selectedProvider?.defaultBaseUrl) return;
    setBaseUrl(selectedProvider.defaultBaseUrl);
  }, [mode, baseUrl, selectedProvider]);

  React.useEffect(() => {
    if (mode === 'server' || !selectedProvider) return;
    if (selectedAuthTypes.includes(authType)) return;
    const nextAuth = selectedAuthTypes.includes('api_key')
      ? 'api_key'
      : selectedAuthTypes.includes('oauth_pkce')
        ? 'oauth_pkce'
        : selectedAuthTypes[0] || 'api_key';
    setAuthType(nextAuth);
  }, [mode, selectedProvider, selectedAuthTypes, authType]);

  const selectProvider = React.useCallback(
    (
      nextId: string,
      metaOverride?: ProviderInfo | null,
      options?: { clearModel?: boolean; switchMode?: boolean }
    ) => {
      const meta =
        metaOverride ??
        providers.find((item) => item.id === nextId || providerMatches(item.id, nextId)) ??
        null;
      setProviderId(nextId);
      setProvider(nextId);
      setTestResult(null);
      if (options?.clearModel !== false) {
        setModelId('');
        setModelQuery('');
        setModels([]);
        setModelsError(null);
        setSelectedCapabilities([]);
      }
      if (meta) {
        if (meta.defaultBaseUrl) setBaseUrl(meta.defaultBaseUrl);
        else if (meta.requiresBaseUrl || nextId === 'custom') setBaseUrl('');
        const types = meta.authTypes.length
          ? meta.authTypes
          : meta.isLocal
            ? ['none']
            : ['api_key'];
        setAuthType((prev) =>
          types.includes(prev)
            ? prev
            : types.includes('api_key')
              ? 'api_key'
              : types.includes('oauth_pkce')
                ? 'oauth_pkce'
                : types[0] || 'api_key'
        );
      } else if (nextId !== 'server') {
        const preset = PROVIDER_PRESETS[nextId];
        if (preset) setBaseUrl(preset.defaultBaseUrl || '');
        else if (nextId === 'custom') setBaseUrl('');
        const legacyLocal =
          nextId === 'ollama' || nextId === 'lm_studio' || nextId === 'lmstudio';
        setAuthType((prev) => {
          if (legacyLocal) return 'none';
          return prev === 'none' ? 'api_key' : prev;
        });
      }

      if (options?.switchMode !== false) {
        const nextIsLocal =
          Boolean(meta?.isLocal) ||
          nextId === 'ollama' ||
          nextId === 'lm_studio' ||
          nextId === 'lmstudio';
        if (nextIsLocal) {
          if (mode !== 'local') setMode('local');
        } else if (mode === 'local' || mode === 'server') {
          setMode('portal_byok');
        }
      }
    },
    [providers, mode]
  );

  React.useEffect(() => {
    if (mode === 'server' || !providersLoaded) return;
    if (providerId && providerId !== 'server') return;

    const preferredLocal =
      providers.find((item) => item.id === 'ollama') ||
      providers.find((item) => item.isLocal) ||
      providers.find((item) => item.id === 'lmstudio');
    const preferredCloud =
      providers.find((item) => item.id === 'openrouter') ||
      providers.find((item) => !item.isLocal && item.id !== 'custom') ||
      providers[0];

    const nextId =
      mode === 'local'
        ? preferredLocal?.id || (providerLoadFailed ? 'ollama' : '')
        : preferredCloud?.id || (providerLoadFailed ? 'openrouter' : '');
    if (!nextId) return;
    const meta = providers.find((item) => item.id === nextId) || null;
    selectProvider(nextId, meta, { clearModel: false, switchMode: false });
  }, [mode, providersLoaded, providerId, providers, providerLoadFailed, selectProvider]);

  const capabilityKey = React.useMemo(
    () => [...selectedCapabilities].sort().join(','),
    [selectedCapabilities]
  );

  React.useEffect(() => {
    if (mode === 'server' || !providerId || providerId === 'server') {
      setModels([]);
      setModelsError(null);
      setModelsLoading(false);
      return;
    }
    const controller = new AbortController();
    setModelsLoading(true);
    setModelsError(null);

    const params = new URLSearchParams();
    const q = debouncedModelQuery.trim();
    if (q) params.set('q', q);
    if (freeOnly) params.set('free', '1');
    if (selectedCapabilities.length === 1) params.set('capability', selectedCapabilities[0]);
    const queryString = params.toString();
    const apiProviderId = registryProviderId(providerId);
    const url = `/api/ai/providers/${encodeURIComponent(apiProviderId)}/models${
      queryString ? `?${queryString}` : ''
    }`;

    const buildModelsUrl = (queryParams: URLSearchParams) => {
      const serialized = queryParams.toString();
      return `/api/ai/providers/${encodeURIComponent(registryProviderId(providerId))}/models${
        serialized ? `?${serialized}` : ''
      }`;
    };

    const load = async () => {
      try {
        let res = await fetch(buildModelsUrl(params), {
          signal: controller.signal,
          cache: 'no-store',
        });
        // Defensively retry without the capability parameter if a provider
        // rejects an alias such as "tools". Local filtering still applies.
        if (!res.ok && res.status === 400 && params.has('capability')) {
          const retryParams = new URLSearchParams(params);
          retryParams.delete('capability');
          res = await fetch(buildModelsUrl(retryParams), {
            signal: controller.signal,
            cache: 'no-store',
          });
        }
        if (!res.ok) {
          const body = await res.json().catch(() => null);
          throw new Error(
            firstNonEmptyString(asRecord(body).error) || `Failed to load models (HTTP ${res.status})`
          );
        }
        const data: unknown = await res.json();
        if (!controller.signal.aborted) setModels(normalizeModels(data, providerId));
      } catch (err: unknown) {
        if (controller.signal.aborted) return;
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setModels([]);
        setModelsError(err instanceof Error ? err.message : 'Failed to load models');
      } finally {
        if (!controller.signal.aborted) setModelsLoading(false);
      }
    };

    void load();
    return () => controller.abort();
  }, [
    mode,
    providerId,
    debouncedModelQuery,
    freeOnly,
    capabilityKey,
    selectedCapabilities,
    modelRefreshNonce,
  ]);

  const activeCredential = React.useMemo(() => {
    const matching = credentials.filter((cred) => providerMatches(cred.providerId, providerId));
    return (
      matching.find((cred) => cred.authType === authType) ||
      matching.find((cred) => !cred.authType) ||
      matching[0] ||
      null
    );
  }, [credentials, providerId, authType]);

  const activeMaskedHint = React.useMemo(() => {
    if (activeCredential?.maskedHint) return activeCredential.maskedHint;
    if (
      hasApiKey &&
      maskedApiKey &&
      (providerMatches(provider, providerId) || provider === providerId)
    ) {
      return maskedApiKey;
    }
    return null;
  }, [activeCredential, hasApiKey, maskedApiKey, provider, providerId]);

  const hasExistingKeyForProvider =
    Boolean(activeCredential?.maskedHint) ||
    (hasApiKey && (providerMatches(provider, providerId) || provider === providerId));

  const providerOptions = React.useMemo(() => {
    if (providers.length > 0) {
      return providers.map((item) => ({ id: item.id, name: item.name }));
    }
    return Object.entries(PROVIDER_PRESETS)
      .filter(([id]) => id !== 'server')
      .map(([id, preset]) => ({ id, name: preset.label }));
  }, [providers]);

  const providerName = React.useCallback(
    (id: string) => {
      if (!id) return 'Unknown provider';
      const found = providers.find((item) => item.id === id || providerMatches(item.id, id));
      if (found) return found.name;
      return PROVIDER_PRESETS[id]?.label || id;
    },
    [providers]
  );

  const selectedModel = React.useMemo(
    () => models.find((model) => model.modelId === modelId) || null,
    [models, modelId]
  );

  const availableTasks = React.useMemo(
    () => TASK_OPTIONS.filter((option) => !taskOverrides.some((row) => row.task === option.task)),
    [taskOverrides]
  );

  const handleModeChange = (nextMode: AiMode) => {
    setMode(nextMode);
    setTestResult(null);
  };

  const handleProviderSelect = (nextProvider: ProviderInfo) => {
    selectProvider(nextProvider.id, nextProvider, { clearModel: true, switchMode: true });
  };

  const handleLegacyProviderChange = (nextId: string) => {
    if (nextId === 'server') {
      setMode('server');
      setProvider('server');
      setProviderId('');
      setBaseUrl('');
      setModelId('');
      setTestResult(null);
      return;
    }
    selectProvider(nextId, null, { clearModel: true, switchMode: true });
  };

  const handleOpenRouterOAuth = () => {
    if (typeof window === 'undefined') return;
    window.location.href = `/api/ai/oauth/openrouter/start?returnTo=${encodeURIComponent(
      window.location.pathname
    )}`;
  };

  const handleRefreshModels = async () => {
    if (!providerId || providerId === 'server') return;
    try {
      setRefreshingModels(true);
      const trimmedBaseUrl = baseUrl.trim();
      const trimmedApiKey = apiKey.trim();
      const trimmedModelId = modelId.trim();
      const refreshBody: Record<string, string> = {};
      if (trimmedBaseUrl) refreshBody.baseUrl = trimmedBaseUrl;
      if (trimmedApiKey) refreshBody.apiKey = trimmedApiKey;
      if (trimmedModelId) refreshBody.modelId = trimmedModelId;
      const res = await fetch(
        `/api/ai/providers/${encodeURIComponent(registryProviderId(providerId))}/refresh`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(refreshBody),
        }
      );
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(apiErrorMessage(body, `HTTP ${res.status}`));
      }
      const refreshedModels = normalizeModels(body, providerId);
      if (refreshedModels.length > 0) {
        setModels(refreshedModels);
        setModelsError(null);
      }
      toast.success(
        refreshedModels.length > 0
          ? `Loaded ${refreshedModels.length} models`
          : 'Models refreshed'
      );
      if (!trimmedApiKey && !trimmedBaseUrl) {
        setModelRefreshNonce((prev) => prev + 1);
      }
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Failed to refresh models');
    } finally {
      setRefreshingModels(false);
    }
  };

  const handleDeleteCredential = async (credentialId: string) => {
    try {
      setDeletingCredentialId(credentialId);
      const res = await fetch(`/api/ai/credentials/${encodeURIComponent(credentialId)}`, {
        method: 'DELETE',
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(apiErrorMessage(body, `HTTP ${res.status}`));
      }
      toast.success('Credential deleted');
      await fetchSettings({ silent: true });
      if (providersLoaded) void loadProviders(true);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Failed to delete credential');
    } finally {
      setDeletingCredentialId(null);
    }
  };

  const handleAddTaskOverride = () => {
    if (!pendingTask) return;
    const option = TASK_OPTIONS.find((item) => item.task === pendingTask);
    if (!option) return;
    if (taskOverrides.some((row) => row.task === option.task)) return;
    setTaskOverrides((prev) => [
      ...prev,
      {
        task: option.task,
        capability: option.capability,
        providerId: '',
        modelId: '',
      },
    ]);
    setPendingTask('');
  };

  const updateTaskOverride = (task: string, patch: Partial<TaskOverrideRow>) => {
    setTaskOverrides((prev) =>
      prev.map((row) => (row.task === task ? { ...row, ...patch } : row))
    );
  };

  const removeTaskOverride = (task: string) => {
    setTaskOverrides((prev) => prev.filter((row) => row.task !== task));
  };

  const handleAddFallbackRow = () => {
    setFallbackChain((prev) => [...prev, { providerId: '', modelId: '' }]);
  };

  const updateFallbackRow = (index: number, patch: Partial<FallbackChainRow>) => {
    setFallbackChain((prev) =>
      prev.map((row, rowIndex) => (rowIndex === index ? { ...row, ...patch } : row))
    );
  };

  const removeFallbackRow = (index: number) => {
    setFallbackChain((prev) => prev.filter((_, rowIndex) => rowIndex !== index));
  };

  const moveFallbackRow = (index: number, direction: -1 | 1) => {
    setFallbackChain((prev) => {
      const target = index + direction;
      if (target < 0 || target >= prev.length) return prev;
      const next = [...prev];
      const [item] = next.splice(index, 1);
      next.splice(target, 0, item);
      return next;
    });
  };

  const buildSavePayload = (): Record<string, unknown> => {
    const trimmedBaseUrl = baseUrl.trim();
    const trimmedModelId = modelId.trim();
    const trimmedApiKey = apiKey.trim();
    if (mode !== 'server' && requiresBaseUrl && !trimmedBaseUrl) {
      throw new Error('Base URL is required for custom endpoints.');
    }

    const parsedHeaders = parseHeadersJson(headersJson);
    if (!parsedHeaders.ok) {
      throw new Error(parsedHeaders.error);
    }

    const ensureCompleteRef = (ref: ModelRef | null, label: string): ModelRef | null => {
      if (!ref) return null;
      const refProvider = ref.providerId.trim();
      const refModel = ref.modelId.trim();
      if (!refProvider && !refModel) return null;
      if (!refProvider || !refModel) {
        throw new Error(`${label} needs both a provider and a model ID.`);
      }
      return { providerId: registryProviderId(refProvider), modelId: refModel };
    };

    const normalizedDefaultLanguage = ensureCompleteRef(defaultLanguage, 'Default language model');
    const normalizedDefaultVision = ensureCompleteRef(defaultVision, 'Default vision model');

    const normalizedTaskOverrides: Array<{
      task: string;
      capability: string;
      providerId: string;
      modelId: string;
    }> = [];
    for (const row of taskOverrides) {
      const rowProvider = row.providerId.trim();
      const rowModel = row.modelId.trim();
      if (!rowProvider && !rowModel) continue;
      if (!rowProvider || !rowModel) {
        throw new Error(
          `Task override "${TASK_LABEL_MAP[row.task] || row.task}" needs both a provider and a model ID.`
        );
      }
      normalizedTaskOverrides.push({
        task: row.task,
        capability: row.capability || TASK_CAPABILITY_MAP[row.task] || 'language',
        providerId: registryProviderId(rowProvider),
        modelId: rowModel,
      });
    }

    const chainPayload: Array<{ providerId: string; modelId: string }> = [];
    fallbackChain.forEach((row, index) => {
      const chainProviderId = row.providerId.trim();
      const chainModelId = row.modelId.trim();
      if (!chainProviderId && !chainModelId) return;
      if (!chainProviderId || !chainModelId) {
        throw new Error(`Fallback chain entry ${index + 1} needs both a provider and a model ID.`);
      }
      chainPayload.push({
        providerId: registryProviderId(chainProviderId),
        modelId: chainModelId,
      });
    });

    const consented = fallbackConsent;
    const consentedProviderIds = consented
      ? Array.from(new Set(chainPayload.map((row) => row.providerId)))
      : [];

    const fallbackPolicyPayload: Record<string, unknown> = {
      enabled: consented ? fallbackEnabled : false,
      consentVersion: consented ? 1 : null,
      consentedProviderIds,
      maxAttempts: Math.min(4, Math.max(1, Math.round(Number(fallbackMaxAttempts) || 1))),
      cooldownSeconds: Math.max(0, Math.round(Number(fallbackCooldown) || 0)),
      chain: chainPayload,
    };
    if (fallbackRetryOn !== undefined) {
      fallbackPolicyPayload.retryOn = fallbackRetryOn;
    }

    const credentialPayload: Record<string, unknown> = {};
    if (trimmedApiKey) credentialPayload.apiKey = trimmedApiKey;
    if (organization.trim()) credentialPayload.organization = organization.trim();
    if (project.trim()) credentialPayload.project = project.trim();
    if (accountId.trim()) credentialPayload.accountId = accountId.trim();
    if (region.trim()) credentialPayload.region = region.trim();
    if (providerId === 'custom' && parsedHeaders.value) {
      credentialPayload.headers = parsedHeaders.value;
    }
    if (credentialLabel.trim()) credentialPayload.label = credentialLabel.trim();
    const credential =
      mode !== 'server' && Object.keys(credentialPayload).length > 0
        ? { authType, ...credentialPayload }
        : undefined;

    const payload: Record<string, unknown> = {
      mode,
      provider:
        provider === 'server' ? 'server' : registryProviderId(providerId || provider),
      baseUrl: mode === 'server' ? null : trimmedBaseUrl || null,
      modelId: mode === 'server' ? null : trimmedModelId || null,
      configVersion,
      defaultLanguage: normalizedDefaultLanguage,
      defaultVision: normalizedDefaultVision,
      taskOverrides: normalizedTaskOverrides,
      fallbackPolicy: fallbackPolicyPayload,
    };

    if (credential) payload.credential = credential;

    if (mode !== 'server') {
      const normalizedProviderId = registryProviderId(providerId);
      if (normalizedProviderId && normalizedProviderId !== 'server') {
        payload.providerId = normalizedProviderId;
      }
      payload.authType = authType;
      if (trimmedApiKey) payload.apiKey = trimmedApiKey;
    }

    return payload;
  };

  const handleSave = async () => {
    try {
      setSaving(true);
      setTestResult(null);
      const payload = buildSavePayload();

      const res = await fetch('/api/extension/ai/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      if (res.status === 409) {
        toast.error('Configuration conflict. Reloading latest settings...');
        await fetchSettings();
        return;
      }

      const updatedRaw = await res.json().catch(() => ({}));
      const updated = asRecord(updatedRaw);
      if (!res.ok) {
        throw new Error(apiErrorMessage(updatedRaw, 'Failed to save settings'));
      }

      if (typeof updated.configVersion === 'number') {
        setConfigVersion(updated.configVersion);
      } else {
        setConfigVersion((prev) => prev + 1);
      }
      setHasApiKey(Boolean(updated.hasApiKey));
      if ('maskedApiKey' in updated) {
        setMaskedApiKey(firstNonEmptyString(updated.maskedApiKey, updated.masked_api_key) || null);
      }
      setApiKey('');
      setShowKey(false);
      toast.success('AI provider settings saved');
      await fetchSettings({ silent: true });
      if (providersLoaded) void loadProviders(true);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : 'Error saving AI settings');
    } finally {
      setSaving(false);
    }
  };

  const handleTestConnection = async () => {
    if (mode !== 'server' && requiresBaseUrl && !baseUrl.trim()) {
      toast.error('Please specify a Base URL first');
      return;
    }

    try {
      setTesting(true);
      setTestResult(null);

      let payload: Record<string, unknown>;
      if (mode === 'server') {
        payload = { mode };
      } else {
        payload = {
          mode,
          provider:
            provider === 'server'
              ? registryProviderId(providerId) || provider
              : registryProviderId(providerId) || provider,
          providerId: registryProviderId(providerId) || undefined,
          authType,
          baseUrl: baseUrl.trim() || undefined,
          modelId: modelId.trim() || undefined,
          apiKey: apiKey.trim() || undefined,
        };
      }

      const res = await fetch('/api/extension/ai/test-connection', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      const data = asRecord(await res.json().catch(() => ({})));
      if (res.ok && data.ok === true) {
        const latencyMs = typeof data.latencyMs === 'number' ? data.latencyMs : undefined;
        setTestResult({
          ok: true,
          message: firstNonEmptyString(data.message) || 'Connected successfully',
          latencyMs,
          capabilities: data.capabilities,
        });
        toast.success(`Connection verified (${latencyMs ?? 0}ms)`);
      } else {
        const errMsg = firstNonEmptyString(data.error) || `HTTP ${res.status}`;
        setTestResult({
          ok: false,
          error: errMsg,
          latencyMs: typeof data.latencyMs === 'number' ? data.latencyMs : undefined,
          capabilities: data.capabilities,
        });
        toast.error(`Connection failed: ${errMsg}`);
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Connection error';
      setTestResult({ ok: false, error: message });
      toast.error(`Connection error: ${message}`);
    } finally {
      setTesting(false);
    }
  };

  if (loading) {
    return (
      <div className="panel animate-pulse space-y-4 p-5">
        <div className="h-6 w-48 rounded bg-muted"></div>
        <div className="h-10 w-full rounded bg-muted"></div>
      </div>
    );
  }

  const showApiKeyField =
    mode !== 'server' &&
    authType !== 'oauth_pkce' &&
    selectedAuthTypes.includes('api_key');

  const legacyProviderRaw = LEGACY_PROVIDER_IDS.includes(provider)
    ? provider
    : LEGACY_PROVIDER_IDS.includes(providerId)
      ? providerId
      : provider;
  const legacyProviderValue = legacyProviderRaw === 'lmstudio' ? 'lm_studio' : legacyProviderRaw;

  const selectionDisabled = mode === 'server' || !providerId || providerId === 'server';

  const hasCustomBaseUrl =
    Boolean(baseUrl.trim()) &&
    Boolean(selectedProvider?.defaultBaseUrl) &&
    baseUrl.trim() !== selectedProvider?.defaultBaseUrl;
  const shouldShowBaseUrl =
    requiresBaseUrl || isLocalProvider || hasCustomBaseUrl || showCustomBaseUrl;
  const shouldShowManualModelId =
    providerId === 'custom' ||
    isLocalProvider ||
    showManualModelId ||
    (!modelsLoading && models.length === 0) ||
    Boolean(modelId && models.length > 0 && !selectedModel);

  const overrideCount =
    (defaultLanguage ? 1 : 0) + (defaultVision ? 1 : 0) + taskOverrides.length;
  const advancedSummaryParts: string[] = [];
  if (overrideCount > 0) {
    advancedSummaryParts.push(
      `${overrideCount} override${overrideCount === 1 ? '' : 's'}`
    );
  }
  if (fallbackEnabled) {
    advancedSummaryParts.push('Fallback on');
  }
  if (credentials.length > 0) {
    advancedSummaryParts.push(
      `${credentials.length} saved key${credentials.length === 1 ? '' : 's'}`
    );
  }
  const hasAdvancedExtras =
    providerId === 'openai' ||
    providerId === 'custom' ||
    !isLocalProvider;

  return (
    <div className="panel space-y-5 p-4 sm:p-5" data-candidate-id={candidateId}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="space-y-0.5">
          <div className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-primary" />
            <h2 className="text-[15px] font-semibold tracking-tight">AI settings</h2>
          </div>
          <p className="text-[12px] text-muted-foreground">
            Choose which AI answers application questions. The default works without any setup.
          </p>
        </div>
        <div className="flex items-center gap-1.5 rounded-full border border-border/50 bg-secondary px-2.5 py-1 text-xs font-medium text-secondary-foreground">
          <ShieldCheck className="h-3.5 w-3.5 text-emerald-500" />
          <span>Keys stored encrypted</span>
        </div>
      </div>

      {/* Mode Selection */}
      <div className="space-y-2.5">
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          {MODE_OPTIONS.map((option) => {
            const Icon = option.icon;
            const active = mode === option.mode;
            return (
              <button
                key={option.mode}
                type="button"
                aria-pressed={active}
                onClick={() => handleModeChange(option.mode)}
                className={`flex items-start gap-3 rounded-lg border p-3 text-left transition-colors ${
                  active
                    ? 'border-primary bg-primary/5 text-foreground'
                    : 'border-border/60 text-muted-foreground hover:bg-muted/50'
                }`}
              >
                <Icon className={`mt-0.5 h-4.5 w-4.5 shrink-0 ${option.iconClass}`} />
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-foreground">{option.title}</div>
                  <div className="mt-0.5 text-xs text-muted-foreground">{option.description}</div>
                </div>
              </button>
            );
          })}
        </div>
        {mode === 'server' && (
          <div className="flex items-center gap-2 rounded-lg border border-border/60 bg-muted/20 px-3 py-2 text-xs text-muted-foreground">
            <CheckCircle2
              className={`h-3.5 w-3.5 shrink-0 ${
                serverManaged?.configured === false ? 'text-amber-500' : 'text-emerald-500'
              }`}
            />
            {serverManaged ? (
              serverManaged.configured ? (
                <span>
                  Default AI is ready
                  {serverManaged.providers.length > 0
                    ? ` (${serverManaged.providers.join(', ')})`
                    : ''}
                  . You don&apos;t need to configure anything else.
                </span>
              ) : (
                <span>Server managed AI is not configured on this deployment.</span>
              )
            ) : (
              <span>Uses the default AI configured on the server.</span>
            )}
          </div>
        )}
      </div>

      {/* Main setup: Provider -> Model -> Key */}
      {mode !== 'server' && (
        <div className="space-y-4 rounded-lg border border-border/60 bg-muted/10 p-4">
          {/* 1. Provider */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label className="text-sm font-medium">1. Provider</label>
              {!requiresBaseUrl && !isLocalProvider && !shouldShowBaseUrl && (
                <button
                  type="button"
                  onClick={() => setShowCustomBaseUrl(true)}
                  className="text-[11px] text-muted-foreground hover:text-foreground hover:underline"
                >
                  Custom base URL
                </button>
              )}
            </div>

            {!providersLoaded ? (
              <div className="h-10 w-full animate-pulse rounded-lg bg-muted" />
            ) : providerLoadFailed || providers.length === 0 ? (
              <div className="space-y-2">
                <p className="flex items-start gap-1.5 text-xs text-amber-600 dark:text-amber-400">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>
                    Provider registry unavailable. Using legacy provider selection; some discovery
                    features may be limited.
                  </span>
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    aria-label="Provider"
                    value={legacyProviderValue}
                    onChange={(event) => handleLegacyProviderChange(event.target.value)}
                    className="flex h-10 flex-1 rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                  >
                    {LEGACY_PROVIDER_IDS.map((id) => (
                      <option key={id} value={id}>
                        {id === 'server' ? 'NextKinHR Gateway' : PROVIDER_PRESETS[id]?.label || id}
                      </option>
                    ))}
                    {legacyProviderValue && !LEGACY_PROVIDER_IDS.includes(legacyProviderValue) && (
                      <option value={legacyProviderValue}>{legacyProviderValue}</option>
                    )}
                  </select>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setProvidersLoaded(false);
                      setProviderLoadFailed(false);
                      void loadProviders();
                    }}
                  >
                    Retry
                  </Button>
                </div>
              </div>
            ) : (
              <ProviderCombobox
                providers={providers}
                selectedId={registryProviderId(providerId)}
                onSelect={handleProviderSelect}
              />
            )}

            {isLocalProvider && (
              <p className="flex items-center gap-1.5 text-xs text-blue-700 dark:text-blue-300">
                <Laptop className="h-3.5 w-3.5 shrink-0" />
                <span>
                  Start {selectedProvider?.name || providerId} on your computer before testing or
                  saving.
                </span>
              </p>
            )}

            {shouldShowBaseUrl && (
              <div className="space-y-1 pt-1">
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="ai-base-url" className="text-xs font-medium text-muted-foreground">
                    Base URL {requiresBaseUrl && <span className="text-destructive">*</span>}
                  </label>
                  <div className="flex items-center gap-2">
                    {selectedProvider?.defaultBaseUrl &&
                      baseUrl !== selectedProvider.defaultBaseUrl && (
                        <button
                          type="button"
                          onClick={() => setBaseUrl(selectedProvider.defaultBaseUrl)}
                          className="text-[11px] text-primary hover:underline"
                        >
                          Use default
                        </button>
                      )}
                    {!requiresBaseUrl && !isLocalProvider && !hasCustomBaseUrl && (
                      <button
                        type="button"
                        onClick={() => setShowCustomBaseUrl(false)}
                        className="text-[11px] text-muted-foreground hover:text-foreground"
                      >
                        Hide
                      </button>
                    )}
                  </div>
                </div>
                <Input
                  id="ai-base-url"
                  type="url"
                  placeholder={selectedProvider?.defaultBaseUrl || 'https://api.openai.com/v1'}
                  value={baseUrl}
                  onChange={(event) => setBaseUrl(event.target.value)}
                />
              </div>
            )}
          </div>

          {/* 2. Model */}
          <div className="space-y-1.5 border-t border-border/40 pt-4">
            <div className="flex items-center justify-between gap-2">
              <label className="text-sm font-medium">2. Model</label>
              {models.length > 0 && !shouldShowManualModelId && (
                <button
                  type="button"
                  onClick={() => setShowManualModelId(true)}
                  className="text-[11px] text-muted-foreground hover:text-foreground hover:underline"
                >
                  Enter model ID manually
                </button>
              )}
            </div>

            <ModelCombobox
              models={models}
              loading={modelsLoading}
              error={modelsError}
              query={modelQuery}
              onQueryChange={setModelQuery}
              freeOnly={freeOnly}
              onFreeOnlyChange={setFreeOnly}
              selectedCapabilities={selectedCapabilities}
              onToggleCapability={(capability) =>
                setSelectedCapabilities((prev) =>
                  prev.includes(capability)
                    ? prev.filter((item) => item !== capability)
                    : [...prev, capability]
                )
              }
              selectedModelId={modelId}
              onSelect={(model) => setModelId(model.modelId)}
              onRefresh={handleRefreshModels}
              refreshing={refreshingModels}
              refreshDisabled={selectionDisabled}
              disabled={selectionDisabled}
            />

            {shouldShowManualModelId && (
              <div className="space-y-1 pt-1">
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor="ai-model-id" className="text-xs font-medium text-muted-foreground">
                    Model ID
                  </label>
                  {models.length > 0 &&
                    providerId !== 'custom' &&
                    !isLocalProvider &&
                    (!modelId || selectedModel) && (
                      <button
                        type="button"
                        onClick={() => setShowManualModelId(false)}
                        className="text-[11px] text-muted-foreground hover:text-foreground"
                      >
                        Hide
                      </button>
                    )}
                </div>
                <Input
                  id="ai-model-id"
                  type="text"
                  placeholder={
                    models.length > 0
                      ? 'Select a model above or type a model ID'
                      : 'Enter a model ID manually'
                  }
                  value={modelId}
                  onChange={(event) => setModelId(event.target.value)}
                />
              </div>
            )}
          </div>

          {/* 3. Credentials */}
          <div className="space-y-2.5 border-t border-border/40 pt-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label htmlFor="ai-api-key" className="text-sm font-medium">
                3. {selectedAuthTypes.every((type) => type === 'none') ? 'Authentication' : 'API Key'}
                {showApiKeyField && hasExistingKeyForProvider && !apiKey && (
                  <span className="ml-1.5 text-xs font-normal text-emerald-600 dark:text-emerald-400">
                    (Configured)
                  </span>
                )}
              </label>
              {showApiKeyField && activeMaskedHint && (
                <span className="font-mono text-xs text-muted-foreground">
                  {activeMaskedHint}
                </span>
              )}
            </div>

            {selectedAuthTypes.length > 1 && (
              <select
                id="ai-auth-type"
                aria-label="Authentication type"
                value={authType}
                onChange={(event) => setAuthType(event.target.value)}
                className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1.5 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:w-56"
              >
                {selectedAuthTypes.map((type) => (
                  <option key={type} value={type}>
                    {authTypeLabel(type)}
                  </option>
                ))}
              </select>
            )}

            {providerId === 'openrouter' && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/60 bg-background px-3 py-2.5">
                <div className="text-xs text-muted-foreground">
                  Sign in with OpenRouter to connect automatically.
                </div>
                <Button type="button" variant="outline" size="sm" onClick={handleOpenRouterOAuth}>
                  Connect with OpenRouter
                </Button>
              </div>
            )}

            {showApiKeyField ? (
              <div className="relative">
                <Input
                  id="ai-api-key"
                  type={showKey ? 'text' : 'password'}
                  autoComplete="off"
                  placeholder={
                    hasExistingKeyForProvider
                      ? '•••••••••••••••• (Leave blank to keep current key)'
                      : 'sk-...'
                  }
                  value={apiKey}
                  onChange={(event) => setApiKey(event.target.value)}
                  className="pr-10 font-mono text-sm"
                />
                <button
                  type="button"
                  onClick={() => setShowKey((prev) => !prev)}
                  aria-label={showKey ? 'Hide API key' : 'Show API key'}
                  aria-pressed={showKey}
                  className="absolute right-3 top-2.5 text-muted-foreground hover:text-foreground"
                >
                  {showKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            ) : (
              !(providerId === 'openrouter' && authType === 'oauth_pkce') && (
                <p className="text-xs text-muted-foreground">
                  {selectedAuthTypes.every((type) => type === 'none')
                    ? 'No API key required for this local provider.'
                    : 'Switch authentication type to API key to paste a key.'}
                </p>
              )
            )}

            {hasAdvancedExtras && (
              <details className="group pt-1">
                <summary className="inline-flex cursor-pointer list-none items-center gap-1 text-xs font-medium text-muted-foreground hover:text-foreground">
                  <ChevronDown className="h-3.5 w-3.5 transition-transform group-open:rotate-180" />
                  More connection options
                </summary>
                <div className="mt-2.5 space-y-3 rounded-lg border border-border/50 bg-background p-3">
                  {providerId === 'openai' && (
                    <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                      <div className="space-y-1">
                        <label
                          htmlFor="ai-openai-organization"
                          className="text-xs font-medium text-muted-foreground"
                        >
                          Organization (optional)
                        </label>
                        <Input
                          id="ai-openai-organization"
                          type="text"
                          placeholder="org-..."
                          value={organization}
                          onChange={(event) => setOrganization(event.target.value)}
                        />
                      </div>
                      <div className="space-y-1">
                        <label
                          htmlFor="ai-openai-project"
                          className="text-xs font-medium text-muted-foreground"
                        >
                          Project (optional)
                        </label>
                        <Input
                          id="ai-openai-project"
                          type="text"
                          placeholder="proj_..."
                          value={project}
                          onChange={(event) => setProject(event.target.value)}
                        />
                      </div>
                      <div className="space-y-1">
                        <label
                          htmlFor="ai-credential-label"
                          className="text-xs font-medium text-muted-foreground"
                        >
                          Credential label (optional)
                        </label>
                        <Input
                          id="ai-credential-label"
                          type="text"
                          placeholder="default"
                          value={credentialLabel}
                          onChange={(event) => setCredentialLabel(event.target.value)}
                        />
                      </div>
                    </div>
                  )}

                  {providerId === 'custom' && (
                    <div className="space-y-1">
                      <label
                        htmlFor="ai-custom-headers"
                        className="text-xs font-medium text-muted-foreground"
                      >
                        Custom headers JSON (optional)
                      </label>
                      <Textarea
                        id="ai-custom-headers"
                        rows={3}
                        placeholder='{"X-Custom-Header": "value"}'
                        value={headersJson}
                        onChange={(event) => setHeadersJson(event.target.value)}
                        className="font-mono text-xs"
                      />
                    </div>
                  )}

                  {providerId !== 'openai' && !isLocalProvider && (
                    <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                      <div className="space-y-1">
                        <label
                          htmlFor="ai-account-id"
                          className="text-xs font-medium text-muted-foreground"
                        >
                          Account ID (optional)
                        </label>
                        <Input
                          id="ai-account-id"
                          type="text"
                          placeholder="account-..."
                          value={accountId}
                          onChange={(event) => setAccountId(event.target.value)}
                        />
                      </div>
                      <div className="space-y-1">
                        <label
                          htmlFor="ai-region"
                          className="text-xs font-medium text-muted-foreground"
                        >
                          Region (optional)
                        </label>
                        <Input
                          id="ai-region"
                          type="text"
                          placeholder="us-east-1"
                          value={region}
                          onChange={(event) => setRegion(event.target.value)}
                        />
                      </div>
                      <div className="space-y-1">
                        <label
                          htmlFor="ai-credential-label-other"
                          className="text-xs font-medium text-muted-foreground"
                        >
                          Credential label (optional)
                        </label>
                        <Input
                          id="ai-credential-label-other"
                          type="text"
                          placeholder="default"
                          value={credentialLabel}
                          onChange={(event) => setCredentialLabel(event.target.value)}
                        />
                      </div>
                    </div>
                  )}
                </div>
              </details>
            )}
          </div>
        </div>
      )}

      {/* Collapsed Advanced Settings: model overrides, backup fallback, saved keys */}
      <details className="group rounded-lg border border-border/60">
        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-3.5 py-2.5 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground">
          <span className="flex flex-wrap items-center gap-2">
            <span>Advanced settings</span>
            {advancedSummaryParts.length > 0 && (
              <span className="rounded-full border border-border/60 bg-muted/50 px-2 py-0.5 text-[11px] font-normal text-muted-foreground">
                {advancedSummaryParts.join(' · ')}
              </span>
            )}
          </span>
          <ChevronDown className="h-4 w-4 shrink-0 transition-transform group-open:rotate-180" />
        </summary>

        <div className="space-y-5 border-t border-border/50 p-4">
          {/* Model overrides */}
          <div className="space-y-3">
            <div>
              <h3 className="text-sm font-medium">Model overrides</h3>
              <p className="text-xs text-muted-foreground">
                Optional. Use a different model for specific tasks.
              </p>
            </div>

            <ModelRefFields
              label="Default language model"
              value={defaultLanguage}
              onChange={setDefaultLanguage}
              providerOptions={providerOptions}
              idPrefix="ai-default-language"
              action={
                mode !== 'server' && providerId && modelId ? (
                  <button
                    type="button"
                    onClick={() => setDefaultLanguage({ providerId, modelId })}
                    className="text-[11px] text-primary hover:underline"
                  >
                    Use current
                  </button>
                ) : null
              }
            />

            <ModelRefFields
              label="Default vision model"
              value={defaultVision}
              onChange={setDefaultVision}
              providerOptions={providerOptions}
              optional
              idPrefix="ai-default-vision"
            />

            <div className="space-y-2 pt-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="text-xs font-medium">Task-specific overrides</label>
                <div className="flex items-center gap-1.5">
                  <select
                    aria-label="Task to override"
                    value={pendingTask}
                    onChange={(event) => setPendingTask(event.target.value)}
                    className="h-8 rounded-md border border-input bg-background px-2.5 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <option value="">Add override...</option>
                    {availableTasks.map((option) => (
                      <option key={option.task} value={option.task}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    onClick={handleAddTaskOverride}
                    disabled={!pendingTask}
                  >
                    <Plus className="h-3.5 w-3.5" /> Add
                  </Button>
                </div>
              </div>

              {taskOverrides.length > 0 && (
                <div className="space-y-2">
                  {taskOverrides.map((row) => (
                    <div
                      key={row.task}
                      className="space-y-2 rounded-lg border border-border/60 p-2.5"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-semibold">
                          {TASK_LABEL_MAP[row.task] || row.task}
                        </span>
                        <div className="flex items-center gap-1.5">
                          <select
                            aria-label={`Capability for ${row.task}`}
                            value={row.capability}
                            onChange={(event) =>
                              updateTaskOverride(row.task, { capability: event.target.value })
                            }
                            className="h-7 rounded-md border border-input bg-background px-2 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          >
                            <option value="language">language</option>
                            <option value="vision">vision</option>
                            <option value="embedding">embedding</option>
                          </select>
                          <button
                            type="button"
                            onClick={() => removeTaskOverride(row.task)}
                            aria-label={`Remove override for ${row.task}`}
                            className="rounded p-1 text-muted-foreground hover:text-destructive"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                      <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                        <select
                          aria-label={`Provider override for ${row.task}`}
                          value={row.providerId}
                          onChange={(event) =>
                            updateTaskOverride(row.task, {
                              providerId: event.target.value,
                              modelId: '',
                            })
                          }
                          className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1.5 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          <option value="">Select provider...</option>
                          {providerOptions.map((option) => (
                            <option key={option.id} value={option.id}>
                              {option.name}
                            </option>
                          ))}
                          {row.providerId &&
                            !providerOptions.some((option) => option.id === row.providerId) && (
                              <option value={row.providerId}>{row.providerId}</option>
                            )}
                        </select>
                        <Input
                          aria-label={`Model override for ${row.task}`}
                          type="text"
                          placeholder="Model ID"
                          value={row.modelId}
                          onChange={(event) =>
                            updateTaskOverride(row.task, { modelId: event.target.value })
                          }
                        />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Backup providers (fallback) */}
          <div className="space-y-3 border-t border-border/40 pt-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h3 className="text-sm font-medium">Backup providers</h3>
                <p className="text-xs text-muted-foreground">
                  No silent provider switch happens. Only enabled when you add backups and consent.
                </p>
              </div>
              <label className="inline-flex cursor-pointer items-center gap-2 text-sm font-medium">
                <input
                  type="checkbox"
                  checked={fallbackEnabled}
                  onChange={(event) => setFallbackEnabled(event.target.checked)}
                  className="h-4 w-4 accent-primary"
                />
                Enable fallback
              </label>
            </div>

            {(fallbackEnabled || fallbackChain.length > 0) && (
              <div className="space-y-3">
                {fallbackEnabled && !fallbackConsent && (
                  <p className="flex items-start gap-1.5 text-xs text-amber-600 dark:text-amber-400">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>
                      Fallback stays disabled until you confirm the consent checkbox below.
                    </span>
                  </p>
                )}

                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-muted-foreground">
                      Backup chain (in order)
                    </span>
                    <Button type="button" variant="outline" size="xs" onClick={handleAddFallbackRow}>
                      <Plus className="h-3.5 w-3.5" /> Add provider
                    </Button>
                  </div>
                  {fallbackChain.length === 0 ? (
                    <p className="text-xs text-muted-foreground">
                      Add providers in the order they should be tried.
                    </p>
                  ) : (
                    <div className="space-y-2">
                      {fallbackChain.map((row, index) => (
                        <div
                          key={`fallback-${index}`}
                          className="flex flex-col gap-2 rounded-lg border border-border/60 p-2 sm:flex-row sm:items-center"
                        >
                          <span className="w-5 shrink-0 text-xs text-muted-foreground">
                            {index + 1}.
                          </span>
                          <select
                            aria-label={`Fallback provider ${index + 1}`}
                            value={row.providerId}
                            onChange={(event) =>
                              updateFallbackRow(index, {
                                providerId: event.target.value,
                                modelId: '',
                              })
                            }
                            className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1.5 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:flex-1"
                          >
                            <option value="">Select provider...</option>
                            {providerOptions.map((option) => (
                              <option key={option.id} value={option.id}>
                                {option.name}
                              </option>
                            ))}
                            {row.providerId &&
                              !providerOptions.some((option) => option.id === row.providerId) && (
                                <option value={row.providerId}>{row.providerId}</option>
                              )}
                          </select>
                          <Input
                            aria-label={`Fallback model ${index + 1}`}
                            type="text"
                            placeholder="Model ID"
                            value={row.modelId}
                            onChange={(event) =>
                              updateFallbackRow(index, { modelId: event.target.value })
                            }
                            className="sm:flex-1"
                          />
                          <div className="flex shrink-0 items-center gap-1">
                            <button
                              type="button"
                              onClick={() => moveFallbackRow(index, -1)}
                              disabled={index === 0}
                              aria-label={`Move fallback ${index + 1} up`}
                              className="rounded p-1 text-muted-foreground hover:text-foreground disabled:opacity-40"
                            >
                              <ArrowUp className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => moveFallbackRow(index, 1)}
                              disabled={index === fallbackChain.length - 1}
                              aria-label={`Move fallback ${index + 1} down`}
                              className="rounded p-1 text-muted-foreground hover:text-foreground disabled:opacity-40"
                            >
                              <ArrowDown className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => removeFallbackRow(index)}
                              aria-label={`Remove fallback ${index + 1}`}
                              className="rounded p-1 text-muted-foreground hover:text-destructive"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="space-y-1">
                    <label
                      htmlFor="ai-fallback-max-attempts"
                      className="text-xs font-medium text-muted-foreground"
                    >
                      Max attempts (1–4)
                    </label>
                    <Input
                      id="ai-fallback-max-attempts"
                      type="number"
                      min={1}
                      max={4}
                      value={fallbackMaxAttempts}
                      onChange={(event) => {
                        const parsed = Number(event.target.value);
                        setFallbackMaxAttempts(
                          Number.isFinite(parsed)
                            ? Math.min(4, Math.max(1, Math.round(parsed)))
                            : 1
                        );
                      }}
                    />
                  </div>
                  <div className="space-y-1">
                    <label
                      htmlFor="ai-fallback-cooldown"
                      className="text-xs font-medium text-muted-foreground"
                    >
                      Cooldown seconds
                    </label>
                    <Input
                      id="ai-fallback-cooldown"
                      type="number"
                      min={0}
                      value={fallbackCooldown}
                      onChange={(event) => {
                        const parsed = Number(event.target.value);
                        setFallbackCooldown(
                          Number.isFinite(parsed) ? Math.max(0, Math.round(parsed)) : 0
                        );
                      }}
                    />
                  </div>
                </div>

                <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-border/60 p-3 text-xs">
                  <input
                    type="checkbox"
                    checked={fallbackConsent}
                    onChange={(event) => setFallbackConsent(event.target.checked)}
                    className="mt-0.5 h-4 w-4 shrink-0 accent-primary"
                  />
                  <span>
                    <span className="font-medium text-foreground">
                      Allow sending my application data to these fallback providers in the listed order
                    </span>
                    <span className="mt-0.5 block text-muted-foreground">
                      Removing a provider revokes it from this list when you save.
                    </span>
                  </span>
                </label>
              </div>
            )}
          </div>

          {/* Saved keys */}
          {credentials.length > 0 && (
            <div className="space-y-2 border-t border-border/40 pt-4">
              <h3 className="text-sm font-medium">Saved keys</h3>
              <div className="space-y-1.5">
                {credentials.map((cred) => (
                  <div
                    key={cred.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/60 px-3 py-2 text-xs"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[13px] font-medium text-foreground">
                          {cred.label || providerName(cred.providerId)}
                        </span>
                        <span className="text-muted-foreground">
                          {providerName(cred.providerId)}
                        </span>
                        {cred.authType && (
                          <span className="rounded-full border border-border/60 px-1.5 py-0.5 text-[10px]">
                            {authTypeLabel(cred.authType)}
                          </span>
                        )}
                      </div>
                      <div className="font-mono text-muted-foreground">
                        {cred.maskedHint || '••••••'}
                      </div>
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      onClick={() => handleDeleteCredential(cred.id)}
                      disabled={deletingCredentialId === cred.id}
                      aria-label={`Delete credential ${cred.label || cred.maskedHint || cred.id}`}
                    >
                      {deletingCredentialId === cred.id ? (
                        'Deleting...'
                      ) : (
                        <>
                          <Trash2 className="h-3.5 w-3.5" /> Delete
                        </>
                      )}
                    </Button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </details>

      {/* Test Result Display */}
      {testResult && (
        <div
          className={`flex items-start gap-2.5 rounded-lg border p-3.5 text-sm ${
            testResult.ok
              ? 'border-emerald-500/20 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400'
              : 'border-destructive/20 bg-destructive/10 text-destructive'
          }`}
        >
          {testResult.ok ? (
            <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0" />
          ) : (
            <XCircle className="mt-0.5 h-5 w-5 shrink-0" />
          )}
          <div>
            <div className="font-semibold">
              {testResult.ok ? 'Connection Verified' : 'Connection Test Failed'}
            </div>
            <div className="mt-0.5 text-xs">
              {testResult.ok
                ? `${testResult.message}${testResult.latencyMs !== undefined ? ` (${testResult.latencyMs}ms)` : ''}`
                : testResult.error}
            </div>
            <CapabilitySummary capabilities={testResult.capabilities} />
          </div>
        </div>
      )}

      {/* Actions */}
      <div className="flex items-center justify-between border-t border-border/40 pt-3">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={handleTestConnection}
          disabled={testing || saving}
        >
          {testing ? (
            <>
              <RefreshCw className="mr-2 h-4 w-4 animate-spin" />
              Testing...
            </>
          ) : (
            'Test Connection'
          )}
        </Button>

        <Button type="button" size="sm" onClick={handleSave} disabled={saving || testing}>
          {saving ? 'Saving...' : 'Save AI Settings'}
        </Button>
      </div>
    </div>
  );
}

export default AiProviderSettings;

