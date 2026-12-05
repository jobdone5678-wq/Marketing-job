'use client';

import React, { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { CheckCircle2, Loader2, RotateCcw, ShieldCheck, AlertCircle } from 'lucide-react';
import {
  demographicFields,
  demographicKeys,
  parseDemographicPreferences,
  type DemographicKey,
  type DemographicPreferences,
} from '@/lib/profile/demographic-preferences';
import { DEMOGRAPHIC_FIELD_OPTIONS } from '@/lib/profile/demographic-options';
import { Button } from '@/components/ui/button';
import { selectClass } from '@/components/profile/profile-ui';

interface DemographicPreferencesSectionProps {
  onStatusChange?: (prefs: DemographicPreferences) => void;
}

const EMPTY_PREFS: DemographicPreferences = { enabled: false, answers: {} };

export function DemographicPreferencesSection({ onStatusChange }: DemographicPreferencesSectionProps) {
  const [prefs, setPrefs] = useState<DemographicPreferences>(EMPTY_PREFS);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const saveSeqRef = useRef(0);
  const onStatusChangeRef = useRef(onStatusChange);

  useEffect(() => {
    onStatusChangeRef.current = onStatusChange;
  }, [onStatusChange]);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        setLoading(true);
        setErrorMessage(null);
        const res = await fetch('/api/v1/me/demographic-preferences', {
          credentials: 'include',
          cache: 'no-store',
        });
        const body = await res.json().catch(() => null);
        if (!res.ok || !body?.ok) {
          throw new Error(body?.error || 'Could not load demographic preferences.');
        }
        if (!cancelled) {
          const loaded = parseDemographicPreferences(body.demographic_preferences);
          setPrefs(loaded);
          onStatusChangeRef.current?.(loaded);
        }
      } catch (err) {
        if (!cancelled) {
          setErrorMessage(err instanceof Error ? err.message : 'Could not load demographic preferences.');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, []);

  async function persistPreferences(next: DemographicPreferences) {
    const seq = ++saveSeqRef.current;
    setPrefs(next);
    onStatusChange?.(next);
    setSaving(true);
    setErrorMessage(null);
    setStatusMessage('Saving to Supabase...');
    const id = toast.loading('Saving demographic preferences…', { id: 'demographic-preferences' });

    try {
      const res = await fetch('/api/v1/me/demographic-preferences', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(next),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok || !body?.ok) {
        throw new Error(body?.error || 'Could not save demographic preferences.');
      }
      if (seq === saveSeqRef.current) {
        const saved = parseDemographicPreferences(body.demographic_preferences);
        setPrefs(saved);
        onStatusChange?.(saved);
        setStatusMessage('Saved to Supabase');
        toast.success('Demographic preferences saved', { id });
      }
    } catch (err) {
      if (seq === saveSeqRef.current) {
        setStatusMessage(null);
        const message = err instanceof Error ? err.message : 'Could not save demographic preferences.';
        setErrorMessage(message);
        toast.error('Could not save demographic preferences', { id, description: message });
      }
    } finally {
      if (seq === saveSeqRef.current) setSaving(false);
    }
  }

  function handleToggle(enabled: boolean) {
    const next = parseDemographicPreferences({ ...prefs, enabled });
    void persistPreferences(next);
  }

  function handleSelectChange(key: DemographicKey, value: string) {
    const hadAnyAnswers = Object.keys(prefs.answers).length > 0;
    const nextAnswers: DemographicPreferences['answers'] = { ...prefs.answers };
    if (value) {
      nextAnswers[key] = [value];
    } else {
      delete nextAnswers[key];
    }
    const nextEnabled = value && !prefs.enabled && !hadAnyAnswers ? true : prefs.enabled;
    const next = parseDemographicPreferences({ enabled: nextEnabled, answers: nextAnswers });
    void persistPreferences(next);
  }

  async function handleClear() {
    const seq = ++saveSeqRef.current;
    setSaving(true);
    setErrorMessage(null);
    setStatusMessage('Clearing preferences...');
    const id = toast.loading('Clearing demographic preferences…', { id: 'demographic-preferences' });
    try {
      const res = await fetch('/api/v1/me/demographic-preferences', {
        method: 'DELETE',
        credentials: 'include',
      });
      const body = await res.json().catch(() => null);
      if (!res.ok || !body?.ok) {
        throw new Error(body?.error || 'Could not clear demographic preferences.');
      }
      if (seq === saveSeqRef.current) {
        setPrefs(EMPTY_PREFS);
        onStatusChange?.(EMPTY_PREFS);
        setStatusMessage('Saved preferences cleared');
        toast.success('Demographic preferences cleared', { id });
      }
    } catch (err) {
      if (seq === saveSeqRef.current) {
        setStatusMessage(null);
        const message = err instanceof Error ? err.message : 'Could not clear demographic preferences.';
        setErrorMessage(message);
        toast.error('Could not clear demographic preferences', { id, description: message });
      }
    } finally {
      if (seq === saveSeqRef.current) setSaving(false);
    }
  }

  const configuredCount = Object.keys(prefs.answers).length;

  return (
    <div className="space-y-4">
      <div className="panel flex flex-wrap items-center justify-between gap-3 p-4 sm:p-5">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <ShieldCheck className="text-primary size-4" />
            <h2 className="text-foreground text-[15px] font-semibold tracking-tight">
              Demographic autofill preferences
            </h2>
          </div>
          <p className="text-muted-foreground text-[12px]">
            Optional. Changes save automatically and the extension uses them on matching application questions.
          </p>
        </div>

        <div className="flex items-center gap-2">
          {saving && (
            <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
              <Loader2 className="size-3.5 animate-spin" />
              Saving...
            </span>
          )}
          {!saving && statusMessage && !errorMessage && (
            <span className="inline-flex items-center gap-1 text-xs text-primary">
              <CheckCircle2 className="size-3.5" />
              {statusMessage}
            </span>
          )}
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={handleClear}
            disabled={loading || saving || (!prefs.enabled && configuredCount === 0)}
            className="gap-1.5 text-xs"
          >
            <RotateCcw className="size-3.5" />
            Clear saved preferences
          </Button>
        </div>
      </div>

      {errorMessage && (
        <div className="flex items-center gap-2 rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-800 dark:border-red-900 dark:bg-red-950/30 dark:text-red-300" role="alert">
          <AlertCircle className="size-4 shrink-0" />
          <span>{errorMessage}</span>
        </div>
      )}

      <section className="panel space-y-4 p-4 sm:p-5">
        <label className="flex cursor-pointer items-start gap-3 well p-3">
          <input
            type="checkbox"
            checked={prefs.enabled}
            disabled={loading}
            onChange={(e) => handleToggle(e.target.checked)}
            className="accent-primary mt-0.5 size-4"
          />
          <div className="space-y-0.5">
            <span className="text-foreground block text-[13px] font-medium">
              Use my saved demographic answers when I click Autofill
            </span>
            <span className="text-muted-foreground block text-[12px] font-normal">
              Leave any dropdown as &ldquo;Not specified&rdquo; to answer it manually on a portal, or choose &ldquo;Prefer not to say&rdquo; to auto-select decline options when offered unambiguously.
            </span>
          </div>
        </label>

        {loading ? (
          <div className="flex items-center justify-center gap-2 py-10 text-xs text-muted-foreground">
            <Loader2 className="size-4 animate-spin" />
            Loading saved demographic preferences...
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {demographicKeys.map((key) => {
              const [label] = demographicFields[key];
              const options = DEMOGRAPHIC_FIELD_OPTIONS[key];
              const currentValue = prefs.answers[key]?.[0] ?? '';
              const hasCustomValue =
                Boolean(currentValue) && !options.some((opt) => opt.value === currentValue);

              return (
                <label key={key} className="block min-w-0">
                  <span className="text-muted-foreground block">{label}</span>
                  <select
                    aria-label={label}
                    value={currentValue}
                    onChange={(e) => handleSelectChange(key, e.target.value)}
                    className={selectClass}
                  >
                    <option value="">Not specified (skip)</option>
                    {hasCustomValue && (
                      <option value={currentValue}>{currentValue}</option>
                    )}
                    {options.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </label>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
