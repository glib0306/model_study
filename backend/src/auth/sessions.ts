import crypto from 'crypto';
import { Db, nowUtc, Queryable } from '../db/pool';
import { Config } from '../config';

export function newToken(): string {
  return crypto.randomBytes(32).toString('hex');
}

/** Only the SHA-256 of a token is stored, so a leaked database cannot be replayed as sessions. */
export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export interface SessionUser {
  sessionId: number;
  userId: number;
  username: string;
  displayName: string;
  preferredLanguage: string;
  mustChangePassword: boolean;
  roles: string[];
  permissions: Set<string>;
}

const addMinutes = (d: Date, m: number) => new Date(d.getTime() + m * 60000);

export async function createSession(
  db: Queryable, cfg: Config['session'], userId: number, ip: string | null, userAgent: string | null,
): Promise<{ token: string; sessionId: number; expiresAt: Date }> {
  const token = newToken();
  const now = nowUtc();
  const expiresAt = addMinutes(now, Math.min(cfg.idleMinutes, cfg.maxMinutes));
  const [res] = await db.query(
    `INSERT INTO user_sessions (user_id, token_hash, created_at, last_seen_at, expires_at, ip_address, user_agent)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [userId, hashToken(token), now, now, expiresAt, ip, userAgent ? userAgent.slice(0, 255) : null],
  );
  return { token, sessionId: (res as { insertId: number }).insertId, expiresAt };
}

export async function loadUserAccess(db: Queryable, userId: number): Promise<{ roles: string[]; permissions: Set<string> }> {
  const [roleRows] = await db.query(
    'SELECT r.code FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = ? ORDER BY r.code',
    [userId],
  );
  const roles = (roleRows as Array<{ code: string }>).map((r) => r.code);
  const [permRows] = await db.query(
    `SELECT DISTINCT p.code FROM user_roles ur
       JOIN role_permissions rp ON rp.role_id = ur.role_id
       JOIN permissions p ON p.id = rp.permission_id
     WHERE ur.user_id = ?`,
    [userId],
  );
  const permissions = new Set((permRows as Array<{ code: string }>).map((p) => p.code));
  if (roles.includes('SUPER_ADMIN')) {
    const [all] = await db.query('SELECT code FROM permissions');
    for (const p of all as Array<{ code: string }>) permissions.add(p.code);
  }
  return { roles, permissions };
}

/**
 * Resolve a token to its user, enforcing revocation, idle expiry and the
 * absolute session limit (SEC-003, SEC-004). Each valid request extends the idle window.
 */
export async function resolveSession(db: Db, cfg: Config['session'], token: string): Promise<SessionUser | null> {
  if (!/^[0-9a-f]{64}$/.test(token)) return null;
  const [rows] = await db.query(
    `SELECT s.id, s.user_id, s.created_at, s.expires_at, s.revoked_at,
            u.username, u.display_name, u.preferred_language, u.is_active, u.must_change_password
       FROM user_sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ?`,
    [hashToken(token)],
  );
  const row = (rows as Array<Record<string, any>>)[0];
  if (!row || row.revoked_at || !row.is_active) return null;
  const now = nowUtc();
  if (new Date(row.expires_at) <= now) return null;

  const hardLimit = addMinutes(new Date(row.created_at), cfg.maxMinutes);
  const nextExpiry = new Date(Math.min(addMinutes(now, cfg.idleMinutes).getTime(), hardLimit.getTime()));
  await db.query('UPDATE user_sessions SET last_seen_at = ?, expires_at = ? WHERE id = ?', [now, nextExpiry, row.id]);

  const access = await loadUserAccess(db, row.user_id);
  return {
    sessionId: row.id,
    userId: row.user_id,
    username: row.username,
    displayName: row.display_name,
    preferredLanguage: row.preferred_language,
    mustChangePassword: !!row.must_change_password,
    ...access,
  };
}

export async function revokeSession(db: Queryable, sessionId: number, reason: string): Promise<void> {
  await db.query('UPDATE user_sessions SET revoked_at = ?, revoked_reason = ? WHERE id = ? AND revoked_at IS NULL', [nowUtc(), reason, sessionId]);
}

export async function revokeUserSessions(db: Queryable, userId: number, reason: string, exceptSessionId?: number): Promise<number> {
  const [res] = await db.query(
    'UPDATE user_sessions SET revoked_at = ?, revoked_reason = ? WHERE user_id = ? AND revoked_at IS NULL AND id <> ?',
    [nowUtc(), reason, userId, exceptSessionId ?? 0],
  );
  return (res as { affectedRows: number }).affectedRows;
}
