import fs from 'fs';
import { Router } from 'express';
import { Services } from '../services/context';
import { ah, forbidden, notFound } from '../lib/errors';
import { all, idOf, one, parseJson } from '../lib/sql';
import { requirePermission } from '../middleware/auth';
import { audit } from '../lib/audit';
import { clientIp } from '../middleware/auth';

export function jobView(j: any) {
  return {
    id: j.id, type: j.type, status: j.status, progress: j.progress, message: j.message, error: j.error, usesGpu: !!j.uses_gpu,
    params: parseJson(j.params_json, null), result: parseJson(j.result_json, null), createdBy: j.created_by, createdByName: j.username,
    createdAt: j.created_at, startedAt: j.started_at, finishedAt: j.finished_at,
  };
}

/** Wait for a job to finish (for short interactive jobs). Resolves with the row, or null on timeout. */
export async function waitForJob(s: Services, id: number, timeoutMs: number): Promise<any | null> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const j = await one<any>(s.db, 'SELECT * FROM jobs WHERE id = ?', [id]);
    if (j && ['succeeded', 'failed', 'cancelled'].includes(j.status)) return j;
    await new Promise((r) => setTimeout(r, 250));
  }
  return null;
}

export function jobsRouter(s: Services): Router {
  const r = Router();
  const canSee = (req: any, j: any) => j.created_by === req.user.userId || req.user.permissions.has('monitoring.read');

  r.get('/', ah(async (req, res) => {
    const where: string[] = [];
    const args: unknown[] = [];
    if (!req.user!.permissions.has('monitoring.read') || req.query.mine === 'true') { where.push('j.created_by = ?'); args.push(req.user!.userId); }
    if (typeof req.query.status === 'string') { where.push('j.status = ?'); args.push(req.query.status); }
    if (typeof req.query.type === 'string') { where.push('j.type LIKE ?'); args.push(`${req.query.type}%`); }
    const limit = Math.min(Number(req.query.limit) || 50, 500);
    const rows = await all(s.db, `SELECT j.*, u.username FROM jobs j LEFT JOIN users u ON u.id = j.created_by ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY j.id DESC LIMIT ?`, [...args, limit]);
    res.json({ jobs: rows.map(jobView), running: s.jobs.runningCount(), gpu: s.jobs.gpu });
  }));

  r.get('/:id', ah(async (req, res) => {
    const j = await one<any>(s.db, 'SELECT j.*, u.username FROM jobs j LEFT JOIN users u ON u.id = j.created_by WHERE j.id = ?', [idOf(req.params.id)]);
    if (!j) throw notFound('Job');
    if (!canSee(req, j)) throw forbidden();
    res.json(jobView(j));
  }));

  r.get('/:id/log', ah(async (req, res) => {
    const j = await one<any>(s.db, 'SELECT * FROM jobs WHERE id = ?', [idOf(req.params.id)]);
    if (!j) throw notFound('Job');
    if (!canSee(req, j)) throw forbidden();
    const p = j.log_path ? s.storage.abs(j.log_path) : null;
    const text = p && fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '';
    res.json({ log: text.split(/\r?\n/).slice(-Math.min(Number(req.query.lines) || 300, 5000)).join('\n') });
  }));

  r.post('/:id/cancel', ah(async (req, res) => {
    const id = idOf(req.params.id);
    const j = await one<any>(s.db, 'SELECT * FROM jobs WHERE id = ?', [id]);
    if (!j) throw notFound('Job');
    if (j.created_by !== req.user!.userId && !req.user!.permissions.has('settings.manage')) throw forbidden('Only the owner or an administrator can cancel this job');
    const ok = await s.jobs.cancel(id);
    await audit(s.db, { userId: req.user!.userId, action: 'job.cancel', entityType: 'job', entityId: id, ip: clientIp(req) });
    res.json({ ok });
  }));

  void requirePermission;
  return r;
}
