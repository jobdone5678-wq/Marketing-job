'use client';

import * as React from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Search, RefreshCw, Check, AlertTriangle, ChevronDown } from 'lucide-react';
import {
  CAPABILITY_CHIPS,
  formatContext,
  formatCost,
  formatVerifiedAt,
  hasProviderEnvConfigured,
  modelHasCapability,
  type ModelInfo,
  type ProviderInfo,
} from './types';

export function BadgePill({
  children,
  tone = 'neutral',
  title,
}: {
  children: React.ReactNode;
  tone?: 'neutral' | 'green' | 'red' | 'amber' | 'blue' | 'purple';
  title?: string;
}) {
  const toneClass =
    tone === 'green'
      ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
      : tone === 'red'
        ? 'border-destructive/30 bg-destructive/10 text-destructive'
        : tone === 'amber'
          ? 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300'
          : tone === 'blue'
            ? 'border-blue-500/30 bg-blue-500/10 text-blue-700 dark:text-blue-300'
            : tone === 'purple'
              ? 'border-violet-500/30 bg-violet-500/10 text-violet-700 dark:text-violet-300'
              : 'border-border/60 bg-muted/40 text-muted-foreground';
  return (
    <span
      title={title}
      className={`inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-medium leading-none ${toneClass}`}
    >
      {children}
    </span>
  );
}

export function ProviderBadges({ provider }: { provider: ProviderInfo }) {
  const env = hasProviderEnvConfigured(provider);
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      {(provider.configured || provider.credentialCount > 0) && (
        <BadgePill
          tone="green"
          title={
            provider.configuredVia ? `Configured via ${provider.configuredVia}` : 'Configured'
          }
        >
          Configured
        </BadgePill>
      )}
      {env && (
        <BadgePill tone="blue" title={provider.envVars.join(', ') || 'Configured via environment'}>
          Env
        </BadgePill>
      )}
      {provider.free && <BadgePill tone="purple">Free</BadgePill>}
      {provider.isLocal && <BadgePill tone="amber">Local</BadgePill>}
    </span>
  );
}

export function AccessibilityBadge({ model }: { model: ModelInfo }) {
  if (model.accessibility === 'verified') {
    const dateLabel = formatVerifiedAt(model.verifiedAt);
    return (
      <BadgePill tone="green" title={dateLabel ? `Verified ${dateLabel}` : 'Verified'}>
        Verified
      </BadgePill>
    );
  }
  if (model.accessibility === 'verified_denied') {
    const dateLabel = formatVerifiedAt(model.verifiedAt);
    return (
      <BadgePill tone="red" title={dateLabel ? `Denied ${dateLabel}` : 'Denied'}>
        Denied
      </BadgePill>
    );
  }
  return <BadgePill tone="neutral">Not checked</BadgePill>;
}

export function ProviderCombobox({
  providers,
  selectedId,
  onSelect,
}: {
  providers: ProviderInfo[];
  selectedId: string;
  onSelect: (provider: ProviderInfo) => void;
}) {
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState('');
  const containerRef = React.useRef<HTMLDivElement>(null);
  const searchInputRef = React.useRef<HTMLInputElement>(null);
  const listboxId = React.useId();

  const selectedProvider = React.useMemo(
    () => providers.find((provider) => provider.id === selectedId) || null,
    [providers, selectedId]
  );

  const filtered = React.useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return providers;
    return providers.filter((provider) =>
      `${provider.name} ${provider.id} ${provider.description || ''}`.toLowerCase().includes(q)
    );
  }, [providers, query]);

  React.useEffect(() => {
    if (!open) return;
    searchInputRef.current?.focus();
    const handlePointerDown = (event: MouseEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  return (
    <div ref={containerRef} className="space-y-2">
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        onClick={() => setOpen((prev) => !prev)}
        className="flex min-h-10 w-full items-center justify-between gap-2 rounded-lg border border-input bg-background px-3 py-2 text-left text-sm transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className="flex min-w-0 flex-wrap items-center gap-1.5">
          {selectedProvider ? (
            <>
              <span className="truncate font-medium text-foreground">{selectedProvider.name}</span>
              <ProviderBadges provider={selectedProvider} />
            </>
          ) : (
            <span className="text-muted-foreground">Choose a provider...</span>
          )}
        </span>
        <ChevronDown
          className={`h-4 w-4 shrink-0 text-muted-foreground transition-transform ${
            open ? 'rotate-180' : ''
          }`}
        />
      </button>

      {open && (
        <div className="space-y-2 rounded-lg border border-border/70 bg-background p-2 shadow-sm">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input
              ref={searchInputRef}
              role="combobox"
              aria-expanded={open}
              aria-controls={listboxId}
              aria-autocomplete="list"
              aria-label="Search providers"
              type="text"
              placeholder="Search providers..."
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              className="h-9 pl-9"
            />
          </div>
          <div
            id={listboxId}
            role="listbox"
            aria-label="Providers"
            className="max-h-56 divide-y divide-border/40 overflow-y-auto rounded-md border border-border/50"
          >
            {filtered.length === 0 ? (
              <div className="p-3 text-xs text-muted-foreground">
                No providers match &ldquo;{query.trim()}&rdquo;.
              </div>
            ) : (
              filtered.map((provider) => {
                const selected = provider.id === selectedId;
                return (
                  <button
                    key={provider.id}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    onClick={() => {
                      onSelect(provider);
                      setOpen(false);
                      setQuery('');
                    }}
                    className={`flex w-full items-center justify-between gap-2 px-3 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                      selected ? 'bg-primary/10 text-foreground' : 'hover:bg-muted/50'
                    }`}
                  >
                    <span className="min-w-0 space-y-0.5">
                      <span className="flex flex-wrap items-center gap-1.5">
                        <span className="text-sm font-medium">{provider.name}</span>
                        <ProviderBadges provider={provider} />
                      </span>
                      {provider.description && (
                        <span className="block truncate text-[11px] text-muted-foreground">
                          {provider.description}
                        </span>
                      )}
                    </span>
                    {selected && <Check className="h-4 w-4 shrink-0 text-primary" />}
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export function ModelCombobox({
  models,
  loading,
  error,
  query,
  onQueryChange,
  freeOnly,
  onFreeOnlyChange,
  selectedCapabilities,
  onToggleCapability,
  selectedModelId,
  onSelect,
  onRefresh,
  refreshing,
  refreshDisabled,
  disabled,
}: {
  models: ModelInfo[];
  loading: boolean;
  error: string | null;
  query: string;
  onQueryChange: (value: string) => void;
  freeOnly: boolean;
  onFreeOnlyChange: (value: boolean) => void;
  selectedCapabilities: string[];
  onToggleCapability: (capability: string) => void;
  selectedModelId: string;
  onSelect: (model: ModelInfo) => void;
  onRefresh: () => void;
  refreshing: boolean;
  refreshDisabled: boolean;
  disabled?: boolean;
}) {
  const [open, setOpen] = React.useState(false);
  const containerRef = React.useRef<HTMLDivElement>(null);
  const searchInputRef = React.useRef<HTMLInputElement>(null);
  const listboxId = React.useId();

  const selectedModel = React.useMemo(
    () => models.find((model) => model.modelId === selectedModelId) || null,
    [models, selectedModelId]
  );

  const filteredModels = React.useMemo(() => {
    const q = query.trim().toLowerCase();
    return models.filter((model) => {
      if (freeOnly && !model.free && !model.freeEligible) return false;
      for (const capability of selectedCapabilities) {
        if (!modelHasCapability(model, capability)) return false;
      }
      if (q) {
        const haystack = `${model.name} ${model.modelId} ${model.description || ''}`.toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
  }, [models, query, freeOnly, selectedCapabilities]);

  React.useEffect(() => {
    if (!open) return;
    searchInputRef.current?.focus();
    const handlePointerDown = (event: MouseEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  return (
    <div ref={containerRef} className="space-y-2">
      <div className="flex items-center gap-2">
        <button
          type="button"
          disabled={disabled}
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-controls={open ? listboxId : undefined}
          onClick={() => setOpen((prev) => !prev)}
          className="flex min-h-10 min-w-0 flex-1 items-center justify-between gap-2 rounded-lg border border-input bg-background px-3 py-2 text-left text-sm transition-colors hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
        >
          <span className="flex min-w-0 flex-wrap items-center gap-1.5">
            {selectedModel ? (
              <>
                <span className="truncate font-medium text-foreground">{selectedModel.name}</span>
                {(selectedModel.free || selectedModel.freeEligible) && (
                  <BadgePill tone="purple">Free</BadgePill>
                )}
                <AccessibilityBadge model={selectedModel} />
                {selectedModel.contextLimit && (
                  <span className="text-[11px] text-muted-foreground">
                    {formatContext(selectedModel.contextLimit)}
                  </span>
                )}
              </>
            ) : selectedModelId ? (
              <span className="truncate font-mono text-xs text-foreground">{selectedModelId}</span>
            ) : loading ? (
              <span className="text-muted-foreground">Loading models...</span>
            ) : (
              <span className="text-muted-foreground">Choose a model...</span>
            )}
          </span>
          <ChevronDown
            className={`h-4 w-4 shrink-0 text-muted-foreground transition-transform ${
              open ? 'rotate-180' : ''
            }`}
          />
        </button>

        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={onRefresh}
          disabled={refreshDisabled || refreshing}
          className="shrink-0"
          title="Refresh models"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          <span className="ml-1.5 hidden sm:inline">
            {refreshing ? 'Refreshing...' : 'Refresh models'}
          </span>
        </Button>
      </div>

      {error && (
        <div className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {open && (
        <div className="space-y-2 rounded-lg border border-border/70 bg-background p-2 shadow-sm">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input
              ref={searchInputRef}
              role="combobox"
              aria-expanded={open}
              aria-controls={listboxId}
              aria-autocomplete="list"
              aria-label="Search models"
              type="text"
              placeholder="Search models by name or ID..."
              value={query}
              onChange={(event) => onQueryChange(event.target.value)}
              className="h-9 pl-9"
              disabled={disabled}
            />
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              aria-pressed={freeOnly}
              onClick={() => onFreeOnlyChange(!freeOnly)}
              className={`rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                freeOnly
                  ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                  : 'border-border/60 text-muted-foreground hover:bg-muted/50'
              }`}
            >
              Free only
            </button>
            {CAPABILITY_CHIPS.map((chip) => {
              const active = selectedCapabilities.includes(chip.key);
              return (
                <button
                  key={chip.key}
                  type="button"
                  aria-pressed={active}
                  onClick={() => onToggleCapability(chip.key)}
                  className={`rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                    active
                      ? 'border-primary/50 bg-primary/10 text-primary'
                      : 'border-border/60 text-muted-foreground hover:bg-muted/50'
                  }`}
                >
                  {chip.label}
                </button>
              );
            })}
          </div>

          <div
            id={listboxId}
            role="listbox"
            aria-label="Models"
            className="max-h-64 divide-y divide-border/40 overflow-y-auto rounded-md border border-border/50"
          >
            {loading ? (
              <div className="flex items-center gap-2 p-3 text-xs text-muted-foreground">
                <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                Loading models...
              </div>
            ) : filteredModels.length === 0 ? (
              <div className="p-3 text-xs text-muted-foreground">
                {models.length === 0
                  ? 'No models available from the catalog. Enter a model ID manually or refresh models.'
                  : 'No models match the current search and filters.'}
              </div>
            ) : (
              filteredModels.map((model) => {
                const selected = model.modelId === selectedModelId;
                const contextLabel = model.contextLimit ? formatContext(model.contextLimit) : null;
                const hasCost = model.cost.input !== null || model.cost.output !== null;
                return (
                  <button
                    key={`${model.providerId}:${model.modelId}`}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    onClick={() => {
                      onSelect(model);
                      setOpen(false);
                    }}
                    className={`flex w-full items-start justify-between gap-2 px-3 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                      selected ? 'bg-primary/10 text-foreground' : 'hover:bg-muted/50'
                    }`}
                  >
                    <span className="min-w-0 flex-1 space-y-0.5">
                      <span className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-sm font-medium">{model.name}</span>
                        {(model.free || model.freeEligible) && (
                          <BadgePill tone="purple">Free</BadgePill>
                        )}
                        <AccessibilityBadge model={model} />
                      </span>
                      <span className="block truncate font-mono text-[11px] text-muted-foreground">
                        {model.modelId}
                      </span>
                      <span className="flex flex-wrap items-center gap-2 text-[10px] text-muted-foreground">
                        {contextLabel && <span>{contextLabel}</span>}
                        {hasCost && (
                          <span>
                            ${model.cost.input !== null ? formatCost(model.cost.input) : '?'} in / $
                            {model.cost.output !== null ? formatCost(model.cost.output) : '?'} out
                            per 1M
                          </span>
                        )}
                        {model.vision && <span>vision</span>}
                        {model.toolCall && <span>tools</span>}
                        {model.reasoning && <span>reasoning</span>}
                        {model.attachment && <span>attachment</span>}
                      </span>
                    </span>
                    {selected && <Check className="mt-0.5 h-4 w-4 shrink-0 text-primary" />}
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export function ModelRefFields({
  label,
  value,
  onChange,
  providerOptions,
  optional,
  action,
  description,
  idPrefix,
}: {
  label: string;
  value: { providerId: string; modelId: string } | null;
  onChange: (next: { providerId: string; modelId: string } | null) => void;
  providerOptions: Array<{ id: string; name: string }>;
  optional?: boolean;
  action?: React.ReactNode;
  description?: string;
  idPrefix: string;
}) {
  const providerId = value?.providerId || '';
  const modelId = value?.modelId || '';
  const providerInList = providerOptions.some((option) => option.id === providerId);
  const modelInputId = `${idPrefix}-model`;
  const providerSelectId = `${idPrefix}-provider`;

  const update = (nextProviderId: string, nextModelId: string) => {
    if (!nextProviderId && !nextModelId) {
      onChange(null);
      return;
    }
    onChange({ providerId: nextProviderId, modelId: nextModelId });
  };

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label htmlFor={providerSelectId} className="text-xs font-medium">
          {label}{' '}
          {optional && <span className="font-normal text-muted-foreground">(optional)</span>}
        </label>
        <div className="flex items-center gap-1.5">
          {action}
          {value && (
            <button
              type="button"
              onClick={() => onChange(null)}
              className="text-[11px] text-muted-foreground hover:text-foreground"
            >
              Clear
            </button>
          )}
        </div>
      </div>
      {description && <p className="text-[11px] text-muted-foreground">{description}</p>}
      <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
        <select
          id={providerSelectId}
          aria-label={`${label} provider`}
          value={providerId}
          onChange={(event) => update(event.target.value, '')}
          className="flex h-9 w-full rounded-md border border-input bg-background px-3 py-1.5 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <option value="">Select provider...</option>
          {providerOptions.map((option) => (
            <option key={option.id} value={option.id}>
              {option.name}
            </option>
          ))}
          {providerId && !providerInList && <option value={providerId}>{providerId}</option>}
        </select>
        <Input
          id={modelInputId}
          aria-label={`${label} model ID`}
          type="text"
          placeholder="Model ID"
          value={modelId}
          onChange={(event) => update(providerId, event.target.value)}
        />
      </div>
    </div>
  );
}

export function CapabilitySummary({ capabilities }: { capabilities: unknown }) {
  if (!capabilities) return null;
  if (Array.isArray(capabilities)) {
    return (
      <div className="mt-1.5 flex flex-wrap gap-1">
        {capabilities.map((item, index) => (
          <BadgePill key={`${String(item)}-${index}`} tone="blue">
            {typeof item === 'string' ? item : JSON.stringify(item)}
          </BadgePill>
        ))}
      </div>
    );
  }
  if (typeof capabilities === 'object') {
    return (
      <div className="mt-1.5 flex flex-wrap gap-1">
        {Object.entries(capabilities as Record<string, unknown>).map(([key, value]) => (
          <BadgePill key={key} tone="blue">
            {key}:{' '}
            {typeof value === 'object' && value !== null ? JSON.stringify(value) : String(value)}
          </BadgePill>
        ))}
      </div>
    );
  }
  return <div className="mt-1.5 text-xs">{String(capabilities)}</div>;
}
