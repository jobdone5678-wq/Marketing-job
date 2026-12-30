/**
 * Audit log primitives: write a single audit entry.
 *
 * Best-effort: when `db.rpc` is absent (PGlite / unit tests) the function
 * no-ops so existing tests continue to pass without modification.
 */

export type AuditLogRecord = {
  id: number;
  actor_profile_id: string;
  action: string;
  entity: string;
  entity_id?: string | null;
  metadata?: Record<string, unknown> | null;
  created_at: string;
};

async function resolveAuditDb(db: unknown): Promise<unknown> {
  if (db !== undefined) return db;
  try {
    const { database } = await import('@/lib/db/admin');
    return database();
  } catch {
    return null;
  }
}

/**
 * Write an audit log entry via the `audit_log_write` RPC.
 * Fails silently (returns { success: false }) when RPC/db is unavailable.
 */
export async function writeAuditLog(
  db: unknown,
  {
    actor,
    action,
    entity,
    entityId,
    metadata,
  }: {
    actor: string;
    action: string;
    entity: string;
    entityId?: string | null;
    metadata?: Record<string, unknown> | null;
  }
): Promise<{ success: boolean; id?: number }> {
  try {
    // The RPC expects non-empty action and entity.
    if (!action || !entity) {
      return { success: false };
    }
    const targetDb = await resolveAuditDb(db);
    const client = targetDb as { rpc?: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }> } | null | undefined;
    if (typeof client?.rpc !== 'function') {
      // No RPC → no-op; return success:false so callers can decide.
      return { success: false };
    }
    const { data, error } = await client.rpc('audit_log_write', {
      p_actor: actor,
      p_action: action,
      p_entity: entity,
      p_entity_id: entityId ?? null,
      p_metadata: metadata ?? {},
    });
    if (error) return { success: false };
    const id = typeof data === 'number' ? data : (data ? Number(data) : undefined);
    return { success: true, id };
  } catch {
    return { success: false };
  }
}