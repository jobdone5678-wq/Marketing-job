import { describe, expect, it } from 'vitest';
import { formatSanitizedDebugReport, mergeDomStats, sanitizeDebugReport, type AutofillDebugReport } from './autofillDebug';

describe('autofillDebug sanitization & stats', () => {
  it('strips query tokens, secret strings, and raw values from debug reports', () => {
    const raw: AutofillDebugReport = {
      runId: 'run-123',
      timestamp: '2026-12-01T12:00:00.000Z',
      urlOriginPath: 'https://boards.greenhouse.io/acme/jobs/12345?gh_src=secret_token&token=abc',
      resumeStatus: {
        status: 'storage_download_failed',
        reason: 'token=supersecret bearer: xyz Storage failed',
        code: 'STORAGE_DOWNLOAD_FAILED',
      },
      domSummary: {
        rawControls: 35,
        excludedByReason: { hidden: 4, submit_or_reset: 2 },
        logicalQuestions: 29,
        scopedQuestions: 29,
      },
      metrics: {
        discoveredQuestions: 29,
        domDiscoveryCoverage: 100,
        planningCoverage: 72.4,
        eligibleFieldCompletionRate: 70,
        overallFieldCompletionRate: 69,
        recoverySuccessRate: 50,
        remainingUnsupported: 1,
        httpRequests: { plan: 1, choose: 3, generateAnswer: 0, resume: 1, total: 5 },
        llmRequests: 4,
        inputTokens: 100,
        outputTokens: 50,
        totalTokens: 150,
        executionLatencyMs: 900,
      },
      fields: [
        {
          fieldId: '0:0:3',
          frame: 0,
          form: 0,
          label: 'Country* token=secret123',
          widgetType: 'combobox',
          required: true,
          checkpoints: {
            domDiscovery: 'frame:0:form:0',
            classification: 'combobox:combo:required',
            candidateContext: 'matched_ai',
            aiPlanning: 'deferred',
            grounding: 'validated',
            execution: 'combo_committed',
            verification: 'verified_filled',
          },
          retries: 1,
          finalState: 'verified_filled',
          reason: 'Cookie=rawcookie verified',
          reasonCode: 'VERIFIED',
        },
      ],
    };

    const sanitized = sanitizeDebugReport(raw);
    expect(sanitized.urlOriginPath).toBe('https://boards.greenhouse.io/acme/jobs/12345');
    expect(sanitized.urlOriginPath).not.toContain('gh_src');
    expect(sanitized.resumeStatus.reason).toContain('[redacted]');
    expect(sanitized.resumeStatus.reason).not.toContain('supersecret');
    const serialized = formatSanitizedDebugReport(raw);
    expect(serialized).not.toContain('secret123');
    expect(serialized).not.toContain('rawcookie');
    expect(serialized).toContain('run-123');
    expect(serialized).toContain('combo_committed');
  });

  it('merges DOM exclusion statistics cleanly across frames', () => {
    const merged = mergeDomStats([
      { rawControls: 10, excluded: { hidden: 2, submit_or_reset: 1 } },
      { rawControls: 25, excluded: { hidden: 3, disabled_or_readonly: 4 } },
    ]);
    expect(merged).toEqual({
      rawControls: 35,
      excluded: { hidden: 5, submit_or_reset: 1, disabled_or_readonly: 4 },
    });
  });
});
