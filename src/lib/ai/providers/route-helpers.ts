import type { AiProviderCredential } from './store';

export type ProviderRouteContext = {
  params?: Promise<{ id?: string }> | { id?: string };
  db?: unknown;
  fetchFn?: typeof fetch;
  dnsLookup?: any;
};

export async function resolveRouteId(
  context: ProviderRouteContext | undefined,
): Promise<string> {
  const raw = context?.params;
  const params =
    raw && typeof (raw as Promise<unknown>).then === 'function'
      ? await (raw as Promise<{ id?: string }>)
      : (raw as { id?: string } | undefined);
  return typeof params?.id === 'string' ? params.id.trim() : '';
}

export async function resolveRouteDbClient(db?: unknown): Promise<any | null> {
  if (db) return db;
  try {
    const mod = await import('@/lib/db/admin');
    return mod.database();
  } catch {
    return null;
  }
}

export function parseRecordMetadata(
  record: AiProviderCredential | null,
): Record<string, unknown> {
  if (!record) return {};
  const raw = record.non_secret_metadata as unknown;
  if (!raw) return {};
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }
  return typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
}

export function parseStoredModels(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

export async function loadCustomProviderRow(
  db: any,
  userId: string,
  providerId: string,
): Promise<Record<string, any> | null> {
  if (!db) return null;
  try {
    if (typeof db.query === 'function') {
      const result = await db.query(
        `SELECT * FROM public.ai_custom_providers WHERE user_id = $1 AND provider_id = $2 LIMIT 1`,
        [userId, providerId],
      );
      return result?.rows?.[0] ?? null;
    }
    if (typeof db.from === 'function') {
      const { data, error } = await db
        .from('ai_custom_providers')
        .select('*')
        .eq('user_id', userId)
        .eq('provider_id', providerId)
        .maybeSingle();
      if (error || !data) return null;
      return data as Record<string, any>;
    }
  } catch {
    return null;
  }
  return null;
}
