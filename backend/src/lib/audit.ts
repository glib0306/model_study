import { nowUtc, Queryable } from '../db/pool';

export interface AuditEntry {
  userId: number | null;
  action: string;
  entityType?: string;
  entityId?: string | number;
  details?: Record<string, unknown>;
  ip?: string | null;
}

/** Append one audit record (USER-009, SEC-034). Audit rows are never updated or deleted by the app. */
export async function audit(db: Queryable, e: AuditEntry): Promise<void> {
  await db.query(
    'INSERT INTO audit_logs (user_id, action, entity_type, entity_id, details, ip_address, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [
      e.userId,
      e.action,
      e.entityType ?? null,
      e.entityId === undefined ? null : String(e.entityId),
      e.details ? JSON.stringify(e.details) : null,
      e.ip ?? null,
      nowUtc(),
    ],
  );
}
