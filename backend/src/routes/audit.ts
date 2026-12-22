import { Router } from 'express';
import { z } from 'zod';
import { Db } from '../db/pool';
import { ah } from '../lib/errors';
import { requirePermission } from '../middleware/auth';

const Query = z.object({
  userId: z.coerce.number().int().positive().optional(),
  action: z.string().max(96).optional(),
  entityType: z.string().max(64).optional(),
  entityId: z.string().max(64).optional(),
  before: z.coerce.number().int().positive().optional(), // keyset pagination on id
  limit: z.coerce.number().int().min(1).max(500).default(100),
});

export function auditRouter(db: Db): Router {
  const r = Router();
  r.get('/', requirePermission('audit.read'), ah(async (req, res) => {
    const q = Query.parse(req.query);
    const where: string[] = [];
    const args: unknown[] = [];
    if (q.userId) { where.push('a.user_id = ?'); args.push(q.userId); }
    if (q.action) { where.push('a.action LIKE ?'); args.push(`${q.action.replace(/[%_\\]/g, '\\$&')}%`); }
    if (q.entityType) { where.push('a.entity_type = ?'); args.push(q.entityType); }
    if (q.entityId) { where.push('a.entity_id = ?'); args.push(q.entityId); }
    if (q.before) { where.push('a.id < ?'); args.push(q.before); }
    const [rows] = await db.query(
      `SELECT a.id, a.user_id, u.username, a.action, a.entity_type, a.entity_id, a.details, a.ip_address, a.created_at
         FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id
        ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY a.id DESC LIMIT ?`,
      [...args, q.limit],
    );
    const entries = (rows as Array<Record<string, any>>).map((e) => {
      let details: unknown = null;
      try { details = e.details ? JSON.parse(e.details) : null; } catch { details = e.details; }
      return {
        id: e.id, userId: e.user_id, username: e.username, action: e.action, entityType: e.entity_type,
        entityId: e.entity_id, details, ipAddress: e.ip_address, createdAt: e.created_at,
      };
    });
    res.json({ entries, nextBefore: entries.length === q.limit ? entries[entries.length - 1].id : null });
  }));
  return r;
}
