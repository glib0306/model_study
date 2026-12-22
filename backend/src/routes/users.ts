import { Request, Router } from 'express';
import { z } from 'zod';
import { Db, nowUtc, Queryable, withTransaction } from '../db/pool';
import { Config } from '../config';
import { audit } from '../lib/audit';
import { ah, badRequest, conflict, forbidden, notFound } from '../lib/errors';
import { hashPassword, passwordProblems } from '../auth/passwords';
import { revokeUserSessions } from '../auth/sessions';
import { clientIp, requirePermission } from '../middleware/auth';

const LANGS = ['en', 'zh-CN', 'zh-TW', 'ko', 'ru'] as const;
const Username = z.string().trim().toLowerCase().regex(/^[a-z0-9._-]{3,64}$/, '3-64 characters: a-z, 0-9, dot, underscore, hyphen');
const RoleList = z.array(z.string()).max(20);

const CreateBody = z.object({
  username: Username,
  displayName: z.string().trim().min(1).max(191),
  email: z.string().trim().email().max(191).optional().nullable(),
  password: z.string().min(1).max(200),
  preferredLanguage: z.enum(LANGS).default('en'),
  roles: RoleList.default([]),
  mustChangePassword: z.boolean().default(true),
});
const UpdateBody = z.object({
  displayName: z.string().trim().min(1).max(191).optional(),
  email: z.string().trim().email().max(191).nullable().optional(),
  preferredLanguage: z.enum(LANGS).optional(),
}).strict();
const RolesBody = z.object({ roles: RoleList });
const ResetBody = z.object({ newPassword: z.string().min(1).max(200) });
const ListQuery = z.object({
  q: z.string().max(64).optional(),
  active: z.enum(['true', 'false']).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

const isSuper = (req: Request) => req.user!.roles.includes('SUPER_ADMIN');

function idParam(req: Request): number {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) throw badRequest('Invalid user id');
  return id;
}

async function userRoles(db: Queryable, userId: number): Promise<string[]> {
  const [rows] = await db.query('SELECT r.code FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = ? ORDER BY r.code', [userId]);
  return (rows as Array<{ code: string }>).map((r) => r.code);
}

async function activeSuperAdminCount(db: Queryable): Promise<number> {
  const [rows] = await db.query(
    `SELECT COUNT(DISTINCT u.id) AS n FROM users u
       JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id
      WHERE r.code = 'SUPER_ADMIN' AND u.is_active = 1`,
  );
  return Number((rows as Array<{ n: number }>)[0].n);
}

async function getUser(db: Queryable, id: number) {
  const [rows] = await db.query(
    `SELECT id, username, display_name, email, preferred_language, is_active, must_change_password,
            created_at, updated_at, last_login_at, deactivated_at FROM users WHERE id = ?`,
    [id],
  );
  const u = (rows as Array<Record<string, any>>)[0];
  if (!u) return null;
  return {
    id: u.id, username: u.username, displayName: u.display_name, email: u.email,
    preferredLanguage: u.preferred_language, isActive: !!u.is_active, mustChangePassword: !!u.must_change_password,
    createdAt: u.created_at, updatedAt: u.updated_at, lastLoginAt: u.last_login_at, deactivatedAt: u.deactivated_at,
    roles: await userRoles(db, u.id),
  };
}

/** Only a SUPER_ADMIN may grant, change or remove SUPER_ADMIN, or act on a SUPER_ADMIN account. */
function guardSuperTarget(req: Request, targetRoles: string[]): void {
  if (targetRoles.includes('SUPER_ADMIN') && !isSuper(req)) throw forbidden('Only a super administrator can change a super administrator');
}

async function setRoles(conn: Queryable, userId: number, roles: string[], actorId: number): Promise<void> {
  // Check the roles table, which may hold custom roles beyond the catalog.
  const [found] = roles.length
    ? await conn.query('SELECT id, code FROM roles WHERE code IN (?)', [roles])
    : [[]];
  const rows = found as Array<{ id: number; code: string }>;
  const missing = roles.filter((r) => !rows.some((x) => x.code === r));
  if (missing.length) throw badRequest(`Unknown role(s): ${missing.join(', ')}`, { missing });
  await conn.query('DELETE FROM user_roles WHERE user_id = ?', [userId]);
  const now = nowUtc();
  for (const r of rows) {
    await conn.query('INSERT INTO user_roles (user_id, role_id, assigned_at, assigned_by) VALUES (?, ?, ?, ?)', [userId, r.id, now, actorId]);
  }
}

export function usersRouter(db: Db, cfg: Config): Router {
  const r = Router();

  r.get('/', requirePermission('users.read'), ah(async (req, res) => {
    const q = ListQuery.parse(req.query);
    const where: string[] = [];
    const args: unknown[] = [];
    if (q.q) { where.push('(username LIKE ? OR display_name LIKE ? OR email LIKE ?)'); const like = `%${q.q.replace(/[%_\\]/g, '\\$&')}%`; args.push(like, like, like); }
    if (q.active) { where.push('is_active = ?'); args.push(q.active === 'true' ? 1 : 0); }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const [countRows] = await db.query(`SELECT COUNT(*) AS n FROM users ${clause}`, args);
    const [rows] = await db.query(`SELECT id FROM users ${clause} ORDER BY username LIMIT ? OFFSET ?`, [...args, q.limit, q.offset]);
    const users = [];
    for (const row of rows as Array<{ id: number }>) users.push(await getUser(db, row.id));
    res.json({ total: Number((countRows as Array<{ n: number }>)[0].n), users });
  }));

  r.post('/', requirePermission('users.manage'), ah(async (req, res) => {
    const body = CreateBody.parse(req.body);
    if (body.roles.length && !req.user!.permissions.has('roles.manage')) throw forbidden('Assigning roles needs roles.manage');
    guardSuperTarget(req, body.roles);
    const problems = passwordProblems(body.password, body.username);
    if (problems.length) throw badRequest(`Password ${problems.join('; ')}`, { problems });
    const hash = await hashPassword(body.password, cfg.bcryptRounds);

    const id = await withTransaction(db, async (conn) => {
      const [existing] = await conn.query('SELECT id FROM users WHERE username = ?', [body.username]);
      if ((existing as unknown[]).length) throw conflict(`Username "${body.username}" is taken`);
      const now = nowUtc();
      const [ins] = await conn.query(
        `INSERT INTO users (username, display_name, email, password_hash, preferred_language, is_active, must_change_password, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)`,
        [body.username, body.displayName, body.email ?? null, hash, body.preferredLanguage, body.mustChangePassword ? 1 : 0, now, now],
      );
      const newId = (ins as { insertId: number }).insertId;
      await setRoles(conn, newId, body.roles, req.user!.userId);
      await audit(conn, { userId: req.user!.userId, action: 'user.create', entityType: 'user', entityId: newId, details: { username: body.username, roles: body.roles }, ip: clientIp(req) });
      return newId;
    });
    res.status(201).json(await getUser(db, id));
  }));

  r.get('/:id', ah(async (req, res) => {
    const id = idParam(req);
    if (id !== req.user!.userId && !req.user!.permissions.has('users.read')) throw forbidden();
    const user = await getUser(db, id);
    if (!user) throw notFound('User');
    res.json(user);
  }));

  // USER-003: users edit their own profile; users.manage edits anyone's.
  r.put('/:id', ah(async (req, res) => {
    const id = idParam(req);
    if (id !== req.user!.userId && !req.user!.permissions.has('users.manage')) throw forbidden();
    const body = UpdateBody.parse(req.body);
    const target = await getUser(db, id);
    if (!target) throw notFound('User');
    if (id !== req.user!.userId) guardSuperTarget(req, target.roles);
    const sets: string[] = [];
    const args: unknown[] = [];
    if (body.displayName !== undefined) { sets.push('display_name = ?'); args.push(body.displayName); }
    if (body.email !== undefined) { sets.push('email = ?'); args.push(body.email); }
    if (body.preferredLanguage !== undefined) { sets.push('preferred_language = ?'); args.push(body.preferredLanguage); }
    if (sets.length) {
      sets.push('updated_at = ?'); args.push(nowUtc());
      await db.query(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`, [...args, id]);
      await audit(db, { userId: req.user!.userId, action: 'user.update', entityType: 'user', entityId: id, details: { fields: Object.keys(body) }, ip: clientIp(req) });
    }
    res.json(await getUser(db, id));
  }));

  r.post('/:id/deactivate', requirePermission('users.manage'), ah(async (req, res) => {
    const id = idParam(req);
    if (id === req.user!.userId) throw badRequest('You cannot deactivate your own account');
    await withTransaction(db, async (conn) => {
      const target = await getUser(conn, id);
      if (!target) throw notFound('User');
      guardSuperTarget(req, target.roles);
      if (!target.isActive) return;
      if (target.roles.includes('SUPER_ADMIN') && (await activeSuperAdminCount(conn)) <= 1) {
        throw conflict('This is the last active super administrator');
      }
      const now = nowUtc();
      await conn.query('UPDATE users SET is_active = 0, deactivated_at = ?, updated_at = ? WHERE id = ?', [now, now, id]);
      const n = await revokeUserSessions(conn, id, 'user_deactivated');
      await audit(conn, { userId: req.user!.userId, action: 'user.deactivate', entityType: 'user', entityId: id, details: { sessionsRevoked: n }, ip: clientIp(req) });
    });
    res.json(await getUser(db, id));
  }));

  r.post('/:id/activate', requirePermission('users.manage'), ah(async (req, res) => {
    const id = idParam(req);
    const target = await getUser(db, id);
    if (!target) throw notFound('User');
    guardSuperTarget(req, target.roles);
    if (!target.isActive) {
      await db.query('UPDATE users SET is_active = 1, deactivated_at = NULL, updated_at = ? WHERE id = ?', [nowUtc(), id]);
      await audit(db, { userId: req.user!.userId, action: 'user.activate', entityType: 'user', entityId: id, ip: clientIp(req) });
    }
    res.json(await getUser(db, id));
  }));

  r.put('/:id/roles', requirePermission('roles.manage'), ah(async (req, res) => {
    const id = idParam(req);
    const body = RolesBody.parse(req.body);
    const roles = Array.from(new Set(body.roles));
    await withTransaction(db, async (conn) => {
      const target = await getUser(conn, id);
      if (!target) throw notFound('User');
      guardSuperTarget(req, [...target.roles, ...roles]);
      const losingSuper = target.roles.includes('SUPER_ADMIN') && !roles.includes('SUPER_ADMIN');
      if (losingSuper && target.isActive && (await activeSuperAdminCount(conn)) <= 1) {
        throw conflict('This is the last active super administrator');
      }
      await setRoles(conn, id, roles, req.user!.userId);
      await audit(conn, { userId: req.user!.userId, action: 'user.roles_set', entityType: 'user', entityId: id, details: { before: target.roles, after: roles }, ip: clientIp(req) });
    });
    res.json(await getUser(db, id));
  }));

  r.post('/:id/password/reset', requirePermission('users.manage'), ah(async (req, res) => {
    const id = idParam(req);
    const body = ResetBody.parse(req.body);
    const target = await getUser(db, id);
    if (!target) throw notFound('User');
    guardSuperTarget(req, target.roles);
    const problems = passwordProblems(body.newPassword, target.username);
    if (problems.length) throw badRequest(`Password ${problems.join('; ')}`, { problems });
    const hash = await hashPassword(body.newPassword, cfg.bcryptRounds);
    await withTransaction(db, async (conn) => {
      await conn.query('UPDATE users SET password_hash = ?, must_change_password = 1, updated_at = ? WHERE id = ?', [hash, nowUtc(), id]);
      const n = await revokeUserSessions(conn, id, 'password_reset');
      await audit(conn, { userId: req.user!.userId, action: 'user.password_reset', entityType: 'user', entityId: id, details: { sessionsRevoked: n }, ip: clientIp(req) });
    });
    res.json({ ok: true });
  }));

  r.post('/:id/sessions/revoke', requirePermission('sessions.manage'), ah(async (req, res) => {
    const id = idParam(req);
    const target = await getUser(db, id);
    if (!target) throw notFound('User');
    guardSuperTarget(req, target.roles);
    const except = id === req.user!.userId ? req.user!.sessionId : undefined;
    const n = await revokeUserSessions(db, id, 'revoked_by_admin', except);
    await audit(db, { userId: req.user!.userId, action: 'user.sessions_revoke', entityType: 'user', entityId: id, details: { sessionsRevoked: n }, ip: clientIp(req) });
    res.json({ ok: true, sessionsRevoked: n });
  }));

  // USER-008: login history, for the user themself or an auditor.
  r.get('/:id/login-history', ah(async (req, res) => {
    const id = idParam(req);
    if (id !== req.user!.userId && !req.user!.permissions.has('audit.read')) throw forbidden();
    const limit = Math.min(Number(req.query.limit) || 50, 500);
    const [rows] = await db.query(
      `SELECT id, succeeded, failure_reason, ip_address, user_agent, created_at FROM login_attempts
        WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT ?`,
      [id, limit],
    );
    res.json({
      attempts: (rows as Array<Record<string, unknown>>).map((a) => ({
        id: a.id, succeeded: !!a.succeeded, failureReason: a.failure_reason, ipAddress: a.ip_address, userAgent: a.user_agent, createdAt: a.created_at,
      })),
    });
  }));

  return r;
}
