import { describe, expect, it } from 'vitest';
import type { FieldLifecycleRecord } from '../../src/lib/ai/autofill-api-types';
import {
  computeRunMetrics,
  detectFrameworkResets,
  reacquireLiveField,
  recoverDomWrite,
} from './recovery';
import type { FramedField } from './protocol';

function makeField(overrides: Partial<FramedField> = {}): FramedField {
  return {
    frame: 0,
    form: 0,
    index: 0,
    fieldId: 'f0:0',
    tag: 'input',
    type: 'text',
    widgetType: 'text',
    name: 'q0',
    label: 'City',
    required: false,
    combo: false,
    value: '',
    ...overrides,
  };
}

describe('recovery engine', () => {
  it('reacquires a re-rendered DOM control across repeated sections by section + sectionIndex', () => {
    const live = [
      makeField({ fieldId: 'rerender-1', section: 'Work History', sectionIndex: 0, label: 'Company', widgetType: 'text' }),
      makeField({ fieldId: 'rerender-2', section: 'Work History', sectionIndex: 1, label: 'Company', widgetType: 'text', index: 4 }),
    ];

    const rebound = reacquireLiveField(
      {
        fieldId: 'stale-id',
        frame: 0,
        form: 0,
        section: 'Work History',
        sectionIndex: 1,
        label: 'Company',
        widgetType: 'text',
      },
      live,
    );

    expect(rebound?.fieldId).toBe('rerender-2');
  });

  it('recovers not_found / framework reset by rebinding live fieldId and retrying the write', async () => {
    const stale = makeField({ fieldId: 'old-city-id', label: 'City' });
    const rebound = makeField({ fieldId: 'new-city-id', label: 'City' });
    const retried: Array<{ fieldId?: string; value: string }> = [];

    const result = await recoverDomWrite({
      fill: { fieldId: 'old-city-id', frame: 0, form: 0, label: 'City', value: 'Austin' },
      field: stale,
      outcome: { fieldId: 'old-city-id', label: 'City', status: 'not_found', verificationError: 'Control disappeared' },
      readLiveFields: async () => [rebound],
      retryWrite: async (nextFill) => {
        retried.push({ fieldId: nextFill.fieldId, value: nextFill.value });
        return { fieldId: nextFill.fieldId, label: nextFill.label, status: 'filled', verifiedValue: nextFill.value };
      },
    });

    expect(result.recovered).toBe(true);
    expect(result.reboundField?.fieldId).toBe('new-city-id');
    expect(retried).toEqual([{ fieldId: 'new-city-id', value: 'Austin' }]);
  });

  it('re-evaluates live options on no_option and skips retry when manual review is required', async () => {
    const countryField = makeField({
      fieldId: 'country-1',
      label: 'Country',
      tag: 'select',
      type: 'select',
      widgetType: 'select',
      options: ['Select...'],
    });
    const loadedCountryField = makeField({
      fieldId: 'country-1',
      label: 'Country',
      tag: 'select',
      type: 'select',
      widgetType: 'select',
      options: ['United States', 'Canada'],
    });

    const recovered = await recoverDomWrite({
      fill: { fieldId: 'country-1', frame: 0, form: 0, label: 'Country', value: 'US' },
      field: countryField,
      outcome: { fieldId: 'country-1', label: 'Country', status: 'no_option', verificationError: 'No option matched' },
      readLiveFields: async () => [loadedCountryField],
      retryWrite: async (nextFill) => ({
        fieldId: nextFill.fieldId,
        label: nextFill.label,
        status: 'filled',
        verifiedValue: nextFill.value,
      }),
    });

    expect(recovered.recovered).toBe(true);
    expect(recovered.outcome?.verifiedValue).toBe('United States');

    const blocked = await recoverDomWrite({
      fill: { fieldId: 'country-1', frame: 0, form: 0, label: 'Country', value: 'United States' },
      field: countryField,
      outcome: { fieldId: 'country-1', label: 'Country', status: 'not_fillable', verificationError: 'Field requires manual review' },
      readLiveFields: async () => [loadedCountryField],
      retryWrite: async () => ({ label: 'Country', status: 'filled' }),
    });
    expect(blocked.recovered).toBe(false);
  });

  it('detects cascading framework resets across verified_filled records', () => {
    const ledger = new Map<string, FieldLifecycleRecord>([
      [
        '0:f0:country',
        { fieldId: '0:f0:country', frame: 0, form: 0, label: 'Country', state: 'verified_filled', value: 'United States', attempts: 1 },
      ],
      [
        '0:f0:state',
        { fieldId: '0:f0:state', frame: 0, form: 0, label: 'State', state: 'verified_filled', value: 'Texas', attempts: 1 },
      ],
      [
        '0:f0:postal',
        { fieldId: '0:f0:postal', frame: 0, form: 0, label: 'Postal Code', state: 'verified_filled', value: '78701', attempts: 1 },
      ],
    ]);

    const liveFields = [
      makeField({ fieldId: 'f0:country', label: 'Country', value: 'United States' }),
      makeField({ fieldId: 'f0:state', label: 'State', value: '' }), // cleared when country changed
      makeField({ fieldId: 'f0:postal', label: 'Postal Code', value: '78701', invalid: 'Postal code must be re-validated' }), // marked invalid
    ];

    const resets = detectFrameworkResets(ledger, liveFields);
    expect(resets.map((r) => r.record.label)).toEqual(['State', 'Postal Code']);
  });

  it('computes all 9 independent run metrics across the 14-state lifecycle ledger', () => {
    const ledger = new Map<string, FieldLifecycleRecord>([
      ['0:f0:1', { fieldId: '0:f0:1', label: 'First Name', state: 'verified_filled', value: 'Ada', attempts: 1 }],
      ['0:f0:2', { fieldId: '0:f0:2', label: 'Last Name', state: 'verified_filled', value: 'Lovelace', attempts: 2 }],
      ['0:f0:3', { fieldId: '0:f0:3', label: 'Email', state: 'preserved_existing', value: 'ada@example.com', attempts: 0 }],
      ['0:f0:4', { fieldId: '0:f0:4', label: 'Security Clearance', state: 'missing_information', attempts: 0 }],
      ['0:f0:5', { fieldId: '0:f0:5', label: 'CAPTCHA', state: 'unsupported', attempts: 0 }],
      ['0:f0:6', { fieldId: '0:f0:6', label: 'Custom Widget', state: 'failed_after_recovery', attempts: 2 }],
    ]);

    const metrics = computeRunMetrics({
      ledger,
      accessibleControlsCount: 6,
      planningDecisionsCount: 6,
      recoveryAttemptedCount: 2,
      recoverySucceededCount: 1,
      httpRequests: { plan: 1, choose: 0, generateAnswer: 0, resume: 0, total: 1 },
      llmRequests: 1,
      inputTokens: 400,
      outputTokens: 120,
      totalTokens: 520,
      executionLatencyMs: 250,
    });

    expect(metrics).toEqual({
      discoveredQuestions: 6,
      domDiscoveryCoverage: 100,
      planningCoverage: 100,
      eligibleFieldCompletionRate: 66.7, // 2 verified / (2 verified + 1 failed_after_recovery)
      overallFieldCompletionRate: 50, // (2 verified + 1 preserved) / 6
      recoverySuccessRate: 50, // 1 / 2
      remainingUnsupported: 1,
      httpRequests: { plan: 1, choose: 0, generateAnswer: 0, resume: 0, total: 1 },
      llmRequests: 1,
      inputTokens: 400,
      outputTokens: 120,
      totalTokens: 520,
      executionLatencyMs: 250,
    });
  });
});
