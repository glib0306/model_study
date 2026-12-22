import { nowUtc, Queryable } from '../db/pool';
import { Config } from '../config';

/**
 * SEC-005: refuse logins for a username after too many recent failures.
 * Counting comes from login_attempts, so the limit survives a backend restart.
 * A successful login does not reset the window: failures age out on their own.
 */
export async function isLockedOut(db: Queryable, cfg: Config['login'], username: string): Promise<{ locked: boolean; retryAfterSeconds: number }> {
  if (cfg.maxFailures === 0) return { locked: false, retryAfterSeconds: 0 };
  const since = new Date(nowUtc().getTime() - cfg.windowMinutes * 60000);
  const [rows] = await db.query(
    `SELECT created_at FROM login_attempts
      WHERE username = ? AND succeeded = 0 AND created_at >= ?
      ORDER BY created_at DESC LIMIT ?`,
    [username, since, cfg.maxFailures],
  );
  const failures = rows as Array<{ created_at: Date }>;
  if (failures.length < cfg.maxFailures) return { locked: false, retryAfterSeconds: 0 };
  // Locked until the oldest of the counted failures leaves the window.
  const oldest = new Date(failures[failures.length - 1].created_at).getTime();
  const unlockAt = oldest + cfg.windowMinutes * 60000;
  return { locked: true, retryAfterSeconds: Math.max(1, Math.ceil((unlockAt - Date.now()) / 1000)) };
}

export async function recordLoginAttempt(
  db: Queryable,
  a: { username: string; userId: number | null; succeeded: boolean; reason?: string; ip: string | null; userAgent: string | null },
): Promise<void> {
  await db.query(
    `INSERT INTO login_attempts (username, user_id, succeeded, failure_reason, ip_address, user_agent, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [a.username.slice(0, 64), a.userId, a.succeeded ? 1 : 0, a.reason ?? null, a.ip, a.userAgent ? a.userAgent.slice(0, 255) : null, nowUtc()],
  );
}
