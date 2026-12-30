/**
 * AI provider circuit-breaker primitives on the existing public.ai_provider_health table.
 *
 *   provider_circuit_check  -> may this provider be tried right now? (fail-open: missing row/DB error → allowed)
 *   provider_circuit_record -> record one attempt outcome and advance the state.
 *
 * Both enforce fail-open when `db.rpc` is absent (PGlite / unit-tests), so existing
 * provider-resolver / provider-store tests continue to pass without modification.
 */

export type CircuitState = 'closed' | 'open' | 'half_open';

export interface CheckResult {
  allowed: boolean;
  state: CircuitState;
  failures: number;
  cooldown_until?: string; // ISO only present when state === 'open'
}

/**
 * Call provider_circuit_check via db.rpc; fall through to "allowed" when
 * the RPC is missing / errors or data is malformed.
 */
export async function checkProviderCircuit(
  db: unknown,
  { userId, providerId, credentialId, probeSeconds = 10 }: {
    userId: string | null | undefined;
    providerId: string | null | undefined;
    credentialId: string | null | undefined;
    probeSeconds?: number | null;
  }
): Promise<{ allowed: boolean; state: CircuitState; failures: number; cooldown_until?: string }> {
  // Fail-open: no user/provider → allowed
  if (!userId || !providerId) {
    return { allowed: true, state: 'closed', failures: 0 };
  }
  try {
    const client = db as { rpc?: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }> } | null | undefined;
    if (typeof client?.rpc !== 'function') {
      return { allowed: true, state: 'closed', failures: 0 };
    }
    const effectiveProbeSeconds =
      typeof probeSeconds === 'number' && Number.isFinite(probeSeconds)
        ? Math.max(1, Math.floor(probeSeconds))
        : 10;
    const { data, error } = await client.rpc('provider_circuit_check', {
      p_user_id: userId,
      p_provider_id: providerId,
      p_credential_id: credentialId ?? null,
      p_probe_seconds: effectiveProbeSeconds,
    });
    if (error) {
      return { allowed: true, state: 'closed', failures: 0 };
    }
    // data may be an object or the first element of an array
    const row = typeof data === 'object' && data !== null
      ? (Array.isArray(data) ? data[0] : data)
      : null;
    if (!row || typeof row !== 'object') {
      return { allowed: true, state: 'closed', failures: 0 };
    }
    const allowed = row.allowed ?? true;
    const state = (row.state as CircuitState) ?? 'closed';
    const parsedFailures = Number(row.failures);
    const failures = Number.isFinite(parsedFailures) ? parsedFailures : 0;
    const cooldown_until = row.cooldown_until as string | undefined;
    return { allowed, state, failures, cooldown_until };
  } catch {
    // Any runtime error → fail-open
    return { allowed: true, state: 'closed', failures: 0 };
  }
}

/**
 * Call provider_circuit_record via db.rpc; swallow errors so a failed RPC
 * never interrupts the AI request path.
 */
export async function recordProviderCircuit(
  db: unknown,
  { userId, providerId, credentialId, ok, errorCode, cooldownSeconds = 60, threshold = 3 }: {
    userId: string | null | undefined;
    providerId: string | null | undefined;
    credentialId: string | null | undefined;
    ok: boolean;
    errorCode: string | null | undefined;
    cooldownSeconds?: number | null;
    threshold?: number | null;
  }
): Promise<void> {
  // Fail-safe: no user/provider → no-op
  if (!userId || !providerId) {
    return;
  }
  try {
    const client = db as { rpc?: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }> } | null | undefined;
    if (typeof client?.rpc !== 'function') {
      return; // PGlite / unit-test: no-op
    }
    const effectiveCooldown =
      typeof cooldownSeconds === 'number' && Number.isFinite(cooldownSeconds)
        ? Math.max(0, Math.floor(cooldownSeconds))
        : 60;
    const effectiveThreshold =
      typeof threshold === 'number' && Number.isFinite(threshold)
        ? Math.max(1, Math.floor(threshold))
        : 3;
    await client.rpc('provider_circuit_record', {
      p_user_id: userId,
      p_provider_id: providerId,
      p_credential_id: credentialId ?? null,
      p_ok: ok,
      p_error_code: errorCode ?? null,
      p_cooldown_seconds: effectiveCooldown,
      p_threshold: effectiveThreshold,
    });
  } catch {
    // Best-effort: never break generation.
  }
}