import { Router } from 'express';
import { z } from 'zod';
import { Db, withTransaction } from '../db/pool';
import { PERMISSIONS } from '../auth/catalog';
import { audit } from '../lib/audit';
import { ah, badRequest, forbidden, notFound } from '../lib/errors';
import { clientIp, requirePermission } from '../middleware/auth';

const PermsBody = z.object({ permissions: z.array(z.string()).max(200) });

export function rolesRouter(db: Db): Router {
  const r = Router();

  r.get('/roles', requirePermission('roles.read'), ah(async (_req, res) => {
    const [roles] = await db.query('SELECT id, code, name, description, is_system FROM roles ORDER BY id');
    const [grants] = await db.query(
      'SELECT rp.role_id, p.code FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id ORDER BY p.code',
    );
    const [counts] = await db.query(
      'SELECT ur.role_id, COUNT(*) AS n FROM user_roles ur JOIN users u ON u.id = ur.user_id WHERE u.is_active = 1 GROUP BY ur.role_id',
    );
    const g = grants as Array<{ role_id: number; code: string }>;
    const c = new Map((counts as Array<{ role_id: number; n: number }>).map((x) => [x.role_id, Number(x.n)]));
    res.json({
      roles: (roles as Array<Record<string, any>>).map((role) => ({
        code: role.code,
        name: role.name,
        description: role.description,
        isSystem: !!role.is_system,
        activeUsers: c.get(role.id) ?? 0,
        permissions: role.code === 'SUPER_ADMIN' ? Object.keys(PERMISSIONS).sort() : g.filter((x) => x.role_id === role.id).map((x) => x.code),
      })),
    });
  }));

  r.get('/permissions', requirePermission('roles.read'), ah(async (_req, res) => {
    const [rows] = await db.query('SELECT code, module, description FROM permissions ORDER BY module, code');
    res.json({ permissions: rows });
  }));

  // ADMIN-003: edit what a role may do. SUPER_ADMIN is fixed to all permissions.
  r.put('/roles/:code/permissions', requirePermission('roles.manage'), ah(async (req, res) => {
    const code = req.params.code;
    if (code === 'SUPER_ADMIN') throw badRequest('SUPER_ADMIN always holds every permission');
    const body = PermsBody.parse(req.body);
    const wanted = Array.from(new Set(body.permissions));
    // An administrator cannot hand out a permission they do not hold themselves.
    const beyond = wanted.filter((p) => !req.user!.permissions.has(p));
    if (beyond.length) throw forbidden(`You cannot grant permissions you do not hold: ${beyond.join(', ')}`);

    await withTransaction(db, async (conn) => {
      const [roleRows] = await conn.query('SELECT id FROM roles WHERE code = ?', [code]);
      const role = (roleRows as Array<{ id: number }>)[0];
      if (!role) throw notFound('Role');
      const [permRows] = wanted.length ? await conn.query('SELECT id, code FROM permissions WHERE code IN (?)', [wanted]) : [[]];
      const perms = permRows as Array<{ id: number; code: string }>;
      const unknown = wanted.filter((p) => !perms.some((x) => x.code === p));
      if (unknown.length) throw badRequest(`Unknown permission(s): ${unknown.join(', ')}`);
      const [beforeRows] = await conn.query(
        'SELECT p.code FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id WHERE rp.role_id = ?', [role.id],
      );
      await conn.query('DELETE FROM role_permissions WHERE role_id = ?', [role.id]);
      for (const p of perms) await conn.query('INSERT INTO role_permissions (role_id, permission_id) VALUES (?, ?)', [role.id, p.id]);
      await audit(conn, {
        userId: req.user!.userId, action: 'role.permissions_set', entityType: 'role', entityId: code,
        details: { before: (beforeRows as Array<{ code: string }>).map((x) => x.code), after: wanted }, ip: clientIp(req),
      });
    });
    res.json({ ok: true });
  }));

  return r;
}
