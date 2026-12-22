import { Router } from 'express';
import { z } from 'zod';
import { Db, withTransaction, nowUtc } from '../db/pool';
import { Config } from '../config';
import { audit } from '../lib/audit';
import { ah, badRequest, HttpError, notFound, unauthorized } from '../lib/errors';
import { burnPasswordCheck, hashPassword, passwordProblems, verifyPassword } from '../auth/passwords';
import { createSession, revokeSession, revokeUserSessions } from '../auth/sessions';
import { isLockedOut, recordLoginAttempt } from '../auth/loginLimiter';
import { clientIp, requireAuth } from '../middleware/auth';

const LoginBody = z.object({ username: z.string().trim().min(1).max(64), password: z.string().min(1).max(200) });
const ChangePasswordBody = z.object({ currentPassword: z.string().min(1).max(200), newPassword: z.string().min(1).max(200) });

export function authRouter(db: Db, cfg: Config): Router {
  const r = Router();

  r.post('/login', ah(async (req, res) => {
    const body = LoginBody.parse(req.body);
    const username = body.username.toLowerCase();
    const ip = clientIp(req);
    const ua = req.get('user-agent') ?? null;

    const lock = await isLockedOut(db, cfg.login, username);
    if (lock.locked) {
      await recordLoginAttempt(db, { username, userId: null, succeeded: false, reason: 'locked_out', ip, userAgent: ua });
      res.set('Retry-After', String(lock.retryAfterSeconds));
      throw new HttpError(429, 'locked_out', `Too many failed attempts. Try again in ${Math.ceil(lock.retryAfterSeconds / 60)} minute(s).`);
    }

    const [rows] = await db.query('SELECT id, password_hash, is_active FROM users WHERE username = ?', [username]);
    const user = (rows as Array<{ id: number; password_hash: string; is_active: number }>)[0];
    if (!user) {
      await burnPasswordCheck(body.password, cfg.bcryptRounds);
      await recordLoginAttempt(db, { username, userId: null, succeeded: false, reason: 'unknown_user', ip, userAgent: ua });
      throw unauthorized('Invalid username or password');
    }
    const ok = await verifyPassword(body.password, user.password_hash);
    if (!ok || !user.is_active) {
      const reason = ok ? 'inactive' : 'bad_password';
      await recordLoginAttempt(db, { username, userId: user.id, succeeded: false, reason, ip, userAgent: ua });
      throw unauthorized('Invalid username or password');
    }

    const session = await createSession(db, cfg.session, user.id, ip, ua);
    await db.query('UPDATE users SET last_login_at = ? WHERE id = ?', [nowUtc(), user.id]);
    await recordLoginAttempt(db, { username, userId: user.id, succeeded: true, ip, userAgent: ua });
    await audit(db, { userId: user.id, action: 'auth.login', entityType: 'session', entityId: session.sessionId, ip });

    res.cookie(cfg.session.cookieName, session.token, {
      httpOnly: true,
      sameSite: 'strict',
      secure: cfg.session.cookieSecure,
      path: '/',
      maxAge: cfg.session.maxMinutes * 60000,
    });
    // The token is also returned for non-browser clients that send it as a Bearer header.
    res.json({ token: session.token, expiresAt: session.expiresAt });
  }));

  r.post('/logout', requireAuth, ah(async (req, res) => {
    await revokeSession(db, req.user!.sessionId, 'logout');
    await audit(db, { userId: req.user!.userId, action: 'auth.logout', entityType: 'session', entityId: req.user!.sessionId, ip: clientIp(req) });
    res.clearCookie(cfg.session.cookieName, { path: '/' });
    res.json({ ok: true });
  }));

  r.get('/me', requireAuth, (req, res) => {
    const u = req.user!;
    res.json({
      id: u.userId,
      username: u.username,
      displayName: u.displayName,
      preferredLanguage: u.preferredLanguage,
      mustChangePassword: u.mustChangePassword,
      roles: u.roles,
    });
  });

  r.get('/permissions', requireAuth, (req, res) => {
    res.json({ permissions: Array.from(req.user!.permissions).sort() });
  });

  r.post('/password/change', requireAuth, ah(async (req, res) => {
    const body = ChangePasswordBody.parse(req.body);
    const u = req.user!;
    const [rows] = await db.query('SELECT password_hash FROM users WHERE id = ?', [u.userId]);
    const row = (rows as Array<{ password_hash: string }>)[0];
    if (!row) throw notFound('User');
    if (!(await verifyPassword(body.currentPassword, row.password_hash))) {
      throw new HttpError(400, 'wrong_password', 'Current password is incorrect');
    }
    if (body.currentPassword === body.newPassword) throw badRequest('New password must differ from the current one');
    const problems = passwordProblems(body.newPassword, u.username);
    if (problems.length) throw badRequest(`Password ${problems.join('; ')}`, { problems });

    const hash = await hashPassword(body.newPassword, cfg.bcryptRounds);
    const revoked = await withTransaction(db, async (conn) => {
      await conn.query('UPDATE users SET password_hash = ?, must_change_password = 0, updated_at = ? WHERE id = ?', [hash, nowUtc(), u.userId]);
      // Other sessions end; the one that changed the password stays signed in.
      const n = await revokeUserSessions(conn, u.userId, 'password_changed', u.sessionId);
      await audit(conn, { userId: u.userId, action: 'auth.password_change', entityType: 'user', entityId: u.userId, details: { otherSessionsRevoked: n }, ip: clientIp(req) });
      return n;
    });
    res.json({ ok: true, otherSessionsRevoked: revoked });
  }));

  // USER-007: a user can list and end their own sessions.
  r.get('/sessions', requireAuth, ah(async (req, res) => {
    const [rows] = await db.query(
      `SELECT id, created_at, last_seen_at, expires_at, ip_address, user_agent FROM user_sessions
        WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ? ORDER BY last_seen_at DESC`,
      [req.user!.userId, nowUtc()],
    );
    res.json({
      sessions: (rows as Array<Record<string, unknown>>).map((s) => ({
        id: s.id, createdAt: s.created_at, lastSeenAt: s.last_seen_at, expiresAt: s.expires_at,
        ipAddress: s.ip_address, userAgent: s.user_agent, current: s.id === req.user!.sessionId,
      })),
    });
  }));

  r.delete('/sessions/:id', requireAuth, ah(async (req, res) => {
    const id = Number(req.params.id);
    const [rows] = await db.query('SELECT id FROM user_sessions WHERE id = ? AND user_id = ?', [id, req.user!.userId]);
    if (!(rows as unknown[]).length) throw notFound('Session');
    await revokeSession(db, id, 'revoked_by_user');
    await audit(db, { userId: req.user!.userId, action: 'auth.session_revoke', entityType: 'session', entityId: id, ip: clientIp(req) });
    res.json({ ok: true });
  }));

  return r;
}

