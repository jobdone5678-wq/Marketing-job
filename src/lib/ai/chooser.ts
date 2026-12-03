/**
 * NextKinHR AI Autofill Engine: Combobox Option Selector
 *
 * Ports NextKinHR Choose algorithm to TypeScript:
 * - Reads live options captured from DOM combobox widgets
 * - Constrains LLM to selecting an exact option from offered list
 * - Rejects unoffered or hallucinated choices
 * - Rejects choices contradicting candidate verified facts (e.g. visa sponsorship negation)
 * - Returns choice: null when profile does not answer the question
 *
 * Attribution: Based on strelov1/nextkinhr@2843637c09fb818fb64d4e7979638ff350b500c7 (MIT License)
 */

import type { VerifiedFact } from './verified-facts';
import { uniqueConfirmedChoice, validateGroundedAnswer } from './grounded';
import { resolveCandidateScreening, withoutBirthAnswers } from './candidate-screening';
import type { ProviderClient, TokenUsageTelemetry } from './provider-client';
import {
  type Field,
  type FormContext,
  extractCountryCodeFromLocation,
  factsToProfileObject,
  hasExplicitCountryInLabel,
  inferQuestionDescriptor,
} from './planner';

export interface ChooseResult {
  choice: string | null;
  evidenceIds?: string[];
  reason?: string;
  telemetry?: {
    usage?: TokenUsageTelemetry;
    durationMs?: number;
  };
}

type FastChoice = (question: string, options: string[], profile: Record<string, unknown>) =>
  Promise<string | null | undefined>;

const CHOOSE_PROMPT = `You are answering ONE question on a job-application form by
picking from the options it offers.

You are given the question, optional helperText/widgetType, any previouslyResolved
form answers, the exact options available, and the candidate's profile. Pick the
single option the profile supports, regardless of how the portal phrases the question.

Rules:
- Return an option copied exactly from the list. Never paraphrase, re-case, or
  return anything outside the offered options.
- If the profile does not answer the question, return an empty choice —
  declining is the correct answer whenever nothing in the profile supports any
  of the options.
- Understand semantic intent across Location (respecting helperText formatting
  such as city+country vs country-only), Work Authorization, Visa Sponsorship,
  Employment Eligibility, Demographics, and Self-ID.
- When previouslyResolved shows a selected work location or country, evaluate
  sponsorship and work-authorization options against that resolved country (using
  country_specific_answers.* or screening.authorized_countries when present).
- Strict DB-only EEO / Demographics / Self-ID: ONLY pick a demographic or Self-ID
  option when explicit demographics.* facts in the profile support it. If
  demographics.* facts are absent, unset, or disabled, return an empty choice —
  never guess and never auto-pick "None of the above" or "Decline to self-identify".
- Never infer a claim the profile does not state.

Respond with JSON: {"choice":"..."}`;

function inferUpstreamLocationContext(
  question: Field,
  descriptor: ReturnType<typeof inferQuestionDescriptor>,
  previouslyResolved?: Record<string, string>,
): { resolvedCountryCode?: string; hasUnresolvedUpstreamLocation?: boolean } {
  if (!previouslyResolved || descriptor.category !== 'work_auth') {
    return {};
  }
  if (hasExplicitCountryInLabel(question.label)) {
    return {};
  }
  let resolvedCountryCode: string | undefined;
  let hasUnresolvedUpstreamLocation = false;
  for (const [rawKey, rawVal] of Object.entries(previouslyResolved)) {
    if (!/\b(country|location|intend\s+to\s+work|where.*work|where.*based|residence)\b/i.test(rawKey)) {
      continue;
    }
    const val = String(rawVal ?? '').trim();
    if (!val) continue;
    const extracted = extractCountryCodeFromLocation(val);
    if (extracted) {
      resolvedCountryCode = extracted;
    } else if (/\[deferred combobox\]/i.test(val)) {
      hasUnresolvedUpstreamLocation = true;
    }
  }
  return {
    ...(resolvedCountryCode ? { resolvedCountryCode } : {}),
    ...(!resolvedCountryCode && hasUnresolvedUpstreamLocation ? { hasUnresolvedUpstreamLocation: true } : {}),
  };
}

/**
 * Chooses an exact option from live DOM captured combobox options.
 */
export async function chooseComboboxOption(
  question: Field,
  options: string[],
  facts: Map<string, VerifiedFact>,
  client: ProviderClient | (() => Promise<ProviderClient>),
  fastChoice?: FastChoice,
  context?: FormContext,
  dateOfBirth?: unknown,
): Promise<ChooseResult> {
  if (!options || options.length === 0) {
    return { choice: null, reason: 'No options provided' };
  }

  const screening = resolveCandidateScreening({ ...question, options }, facts, dateOfBirth, context?.company);
  if (screening) {
    return screening.value === undefined || !validateGroundedAnswer(screening.value, facts, question.label, screening).valid
      ? { choice: null, reason: 'No confirmed answer matches the available choices.' }
      : { choice: screening.value, evidenceIds: screening.evidenceIds };
  }

  const helperText = question.helperText ?? context?.helperText;
  const baseDescriptor = inferQuestionDescriptor({
    ...question,
    ...(helperText !== undefined ? { helperText } : {}),
    options,
  });
  const upstreamLocation = inferUpstreamLocationContext(
    question,
    baseDescriptor,
    context?.previouslyResolved,
  );
  const descriptor = {
    ...baseDescriptor,
    ...(helperText !== undefined ? { helperText } : {}),
    ...upstreamLocation,
  };
  const confirmed = uniqueConfirmedChoice(options, facts, descriptor);
  if (confirmed?.requiresReview) return { choice: null, reason: 'This choice requires candidate review' };
  if (confirmed) return confirmed;

  if (fastChoice) {
    const evidence = new Map<string, VerifiedFact['value']>();
    for (const option of options) {
      const grounding = validateGroundedAnswer(option, facts, descriptor);
      if (!grounding.valid || grounding.action !== 'fill') continue;
      for (const id of grounding.evidenceIds) {
        const fact = facts.get(id);
        if (fact) evidence.set(id, fact.value);
      }
    }
    if (evidence.size) {
      const chosen = await fastChoice(question.label, options, Object.fromEntries(evidence));
      if (chosen === null) return { choice: null, reason: 'Choice provider declined' };
      if (chosen !== undefined) {
        const matches = options.filter((option) => option === chosen);
        const grounding = validateGroundedAnswer(chosen, facts, descriptor);
        return matches.length === 1 && grounding.valid && grounding.action === 'fill' && !grounding.requiresReview
          ? { choice: chosen, evidenceIds: grounding.evidenceIds }
          : { choice: null, reason: 'Choice provider did not return a uniquely grounded option' };
      }
    }
  }

  // Same per-question data minimization the planner uses: a choice on a
  // non-demographic field must never serialise demographics.* (or any other
  // unrelated category) into the provider payload.
  const profile = factsToProfileObject(facts, [{ ...question, options }]);
  if (options.length > 50 && Object.keys(profile).length === 0 && !upstreamLocation.resolvedCountryCode) {
    return {
      choice: null,
      reason: 'Profile lacks verified facts for this question',
    };
  }

  const userPayload = {
    question: question.label,
    ...(helperText !== undefined ? { helperText } : {}),
    ...(question.widgetType ? { widgetType: question.widgetType } : {}),
    required: !!question.required,
    options,
    ...(context?.previouslyResolved !== undefined
      ? { previouslyResolved: withoutBirthAnswers(context.previouslyResolved, dateOfBirth) }
      : {}),
    profile,
  };

  const messages = [
    { role: 'system' as const, content: CHOOSE_PROMPT },
    { role: 'user' as const, content: JSON.stringify(userPayload) },
  ];

  const provider = typeof client === 'function' ? await client() : client;
  const completion = await provider.generateChatCompletion(messages, {
    responseFormat: 'json_prompt',
    schemaName: 'choose',
  });

  const telemetry =
    completion.usage !== undefined || completion.durationMs !== undefined
      ? {
          ...(completion.usage !== undefined ? { usage: completion.usage } : {}),
          ...(completion.durationMs !== undefined ? { durationMs: completion.durationMs } : {}),
        }
      : undefined;
  const telemetryField = telemetry !== undefined ? { telemetry } : {};

  const parsed = completion.rawJson || {};
  const rawChoice = typeof parsed.choice === 'string' ? parsed.choice : '';

  if (!rawChoice.trim()) {
    return {
      choice: null,
      reason: 'Model declined to answer or profile lacks support',
      ...telemetryField,
    };
  }

  // Require exact verbatim option match from the offered options list
  const matchingOptions = options.filter(
    (opt) => opt === rawChoice || opt === rawChoice.trim(),
  );
  const matchedOption = matchingOptions.length === 1 ? matchingOptions[0] : undefined;

  if (!matchedOption) {
    return {
      choice: null,
      reason: `Model choice "${rawChoice}" did not identify a unique offered option`,
      ...telemetryField,
    };
  }

  // Validate that the choice is grounded in candidate facts
  const grounding = validateGroundedAnswer(matchedOption, facts, descriptor);

  if (!grounding.valid || grounding.action !== 'fill' || grounding.requiresReview) {
    return {
      choice: null,
      reason: grounding.reason || `Choice "${matchedOption}" is not grounded in verified facts`,
      ...telemetryField,
    };
  }

  return {
    choice: matchedOption,
    evidenceIds: grounding.evidenceIds,
    ...telemetryField,
  };
}
