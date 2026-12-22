import { Router } from 'express';
import { z } from 'zod';
import { nowUtc } from '../db/pool';
import { Services } from '../services/context';
import { ah, badRequest, conflict, forbidden, HttpError, notFound } from '../lib/errors';
import { all, exec, idOf, json, one, parseJson } from '../lib/sql';
import { audit } from '../lib/audit';
import { clientIp, requirePermission } from '../middleware/auth';
import { setLifecycle, versionRef } from '../services/models';
import { getSetting } from '../services/settings';

const Create = z.object({
  name: z.string().trim().min(1).max(191),
  model_version_id: z.number().int().positive(),
  provider: z.enum(['cpu', 'gpu']).default('cpu'),
  config: z.object({ threads: z.number().int().min(1).max(64).optional(), max_batch: z.number().int().min(1).max(1024).optional() }).default({}),
  replaces_deployment_id: z.number().int().positive().optional(),
});
const Predict = z.object({ inputs: z.union([z.array(z.unknown()).min(1).max(1024), z.record(z.unknown())]) });
const DEPLOYABLE = ['mars-sklearn', 'onnx'];

function depView(d: any, live: boolean) {
  return {
    id: d.id, name: d.name, modelVersionId: d.model_version_id, modelName: d.model_name, versionNo: d.version_no, format: d.format, provider: d.provider,
    config: parseJson(d.config_json, {}), status: d.status, live, port: d.port, previousDeploymentId: d.previous_deployment_id,
    approvedBy: d.approved_by_name ?? d.approved_by, approvedAt: d.approved_at, createdBy: d.created_by_name ?? d.created_by, createdAt: d.created_at,
    startedAt: d.started_at, stoppedAt: d.stopped_at, lastError: d.last_error,
  };
}

const BASE_SQL = `SELECT d.*, m.name AS model_name, v.version_no, v.format, a.username AS approved_by_name, c.username AS created_by_name
  FROM deployments d JOIN model_versions v ON v.id = d.model_version_id JOIN ai_models m ON m.id = v.model_id
  LEFT JOIN users a ON a.id = d.approved_by LEFT JOIN users c ON c.id = d.created_by`;

export function deploymentsRouter(s: Services): Router {
  const r = Router();
  const { db } = s;
  const manage = requirePermission('deployments.manage');

  async function load(id: number) {
    const d = await one<any>(db, `${BASE_SQL} WHERE d.id = ?`, [id]);
    if (!d) throw notFound('Deployment');
    return d;
  }

  /** Start a deployment and mark its model version DEPLOYED (DEPLOY-003). */
  async function bringUp(d: any, userId: number) {
    try {
      await s.deployments.launch(d.id, userId);
    } catch (e) {
      throw new HttpError(502, 'deployment_failed', `The inference service did not start: ${(e as Error).message}`);
    }
    const v = await one<{ lifecycle: string }>(db, 'SELECT lifecycle FROM model_versions WHERE id = ?', [d.model_version_id]);
    if (v && v.lifecycle === 'APPROVED') await setLifecycle(db, d.model_version_id, 'DEPLOYED', userId, `deployment #${d.id} started`);
  }

  r.get('/', ah(async (req, res) => {
    if (!req.user!.permissions.has('deployments.manage') && !req.user!.permissions.has('monitoring.read') && !req.user!.permissions.has('onnx.run')) throw forbidden();
    const rows = await all<any>(db, `${BASE_SQL} ORDER BY d.id DESC LIMIT 500`);
    res.json({ deployments: rows.map((d) => depView(d, s.deployments.isLive(d.id))) });
  }));

  // DEPLOY-001, DEPLOY-002: only approved versions; approval of the deployment itself may be required.
  r.post('/', manage, ah(async (req, res) => {
    const b = Create.parse(req.body);
    const ref = await versionRef(db, b.model_version_id);
    if (!DEPLOYABLE.includes(ref.format)) throw badRequest(`The local inference service runs ${DEPLOYABLE.join(' and ')} models; this version is ${ref.format}. Convert it to ONNX first.`);
    if (!['APPROVED', 'DEPLOYED', 'MONITORED'].includes(ref.lifecycle)) throw conflict(`Only approved model versions can be deployed (this one is ${ref.lifecycle})`);
    if (b.provider === 'gpu' && !s.jobs.gpu.available) throw conflict('No usable NVIDIA GPU was detected; deploy on CPU');
    if (b.replaces_deployment_id) await load(b.replaces_deployment_id);
    const needsApproval = await getSetting<boolean>(db, 'deployment.requireApproval', true);
    const ins = await exec(db,
      `INSERT INTO deployments (name, model_version_id, provider, config_json, status, previous_deployment_id, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [b.name, ref.id, b.provider, json(b.config), needsApproval ? 'pending_approval' : 'approved', b.replaces_deployment_id || null, req.user!.userId, nowUtc()]);
    await s.deployments.event(ins.insertId, 'created', { model_version_id: ref.id, replaces: b.replaces_deployment_id || null }, req.user!.userId);
    await audit(db, { userId: req.user!.userId, action: 'deployment.create', entityType: 'deployment', entityId: ins.insertId, details: b, ip: clientIp(req) });
    res.status(201).json({ id: ins.insertId, status: needsApproval ? 'pending_approval' : 'approved' });
  }));

  r.get('/:id', ah(async (req, res) => {
    const d = await load(idOf(req.params.id));
    const [events, metrics, drift] = await Promise.all([
      all(db, 'SELECT e.event, e.details_json, e.created_at, u.username FROM deployment_events e LEFT JOIN users u ON u.id = e.user_id WHERE e.deployment_id = ? ORDER BY e.id DESC LIMIT 200', [d.id]),
      all(db, 'SELECT window_start, requests, errors, latency_p50_ms, latency_p95_ms FROM inference_metrics WHERE deployment_id = ? ORDER BY id DESC LIMIT 1440', [d.id]),
      all(db, 'SELECT kind, score, threshold, details_json, created_at FROM drift_events WHERE deployment_id = ? ORDER BY id DESC LIMIT 100', [d.id]),
    ]);
    res.json({ deployment: depView(d, s.deployments.isLive(d.id)), events: events.map((e: any) => ({ ...e, details: parseJson(e.details_json, null), details_json: undefined })),
      metrics: metrics.reverse(), drift: drift.map((x: any) => ({ ...x, details: parseJson(x.details_json, null), details_json: undefined })) });
  }));

  r.post('/:id/approve', requirePermission('deployments.approve'), ah(async (req, res) => {
    const d = await load(idOf(req.params.id));
    if (d.status !== 'pending_approval') throw conflict(`Deployment is ${d.status}`);
    const b = z.object({ comment: z.string().max(2000).optional() }).parse(req.body || {});
    await exec(db, "UPDATE deployments SET status = 'approved', approved_by = ?, approved_at = ? WHERE id = ?", [req.user!.userId, nowUtc(), d.id]);
    await s.deployments.event(d.id, 'approved', { comment: b.comment }, req.user!.userId);
    await audit(db, { userId: req.user!.userId, action: 'deployment.approve', entityType: 'deployment', entityId: d.id, details: b, ip: clientIp(req) });
    res.json({ ok: true });
  }));

  // DEPLOY-005: start the new service first, then stop the one it replaces (no gap in service).
  r.post('/:id/start', manage, ah(async (req, res) => {
    const d = await load(idOf(req.params.id));
    if (!['approved', 'stopped', 'failed'].includes(d.status)) throw conflict(d.status === 'pending_approval' ? 'This deployment is waiting for approval' : `Deployment is ${d.status}`);
    await bringUp(d, req.user!.userId);
    if (d.previous_deployment_id && s.deployments.isLive(d.previous_deployment_id)) await s.deployments.halt(d.previous_deployment_id, req.user!.userId, 'replaced');
    await audit(db, { userId: req.user!.userId, action: 'deployment.start', entityType: 'deployment', entityId: d.id, ip: clientIp(req) });
    res.json(depView(await load(d.id), true));
  }));

  r.post('/:id/stop', manage, ah(async (req, res) => {
    const d = await load(idOf(req.params.id));
    await s.deployments.halt(d.id, req.user!.userId, 'stopped');
    await audit(db, { userId: req.user!.userId, action: 'deployment.stop', entityType: 'deployment', entityId: d.id, ip: clientIp(req) });
    res.json({ ok: true });
  }));

  // DEPLOY-006: roll back to the deployment this one replaced.
  r.post('/:id/rollback', manage, ah(async (req, res) => {
    const d = await load(idOf(req.params.id));
    if (!d.previous_deployment_id) throw conflict('This deployment did not replace another one; nothing to roll back to');
    const prev = await load(d.previous_deployment_id);
    await exec(db, "UPDATE deployments SET status = 'approved' WHERE id = ? AND status IN ('stopped', 'failed')", [prev.id]);
    await bringUp(prev, req.user!.userId);
    await s.deployments.halt(d.id, req.user!.userId, 'rolled_back');
    await s.deployments.event(prev.id, 'rollback_target', { from: d.id }, req.user!.userId);
    await audit(db, { userId: req.user!.userId, action: 'deployment.rollback', entityType: 'deployment', entityId: d.id, details: { to: prev.id }, ip: clientIp(req) });
    res.json({ ok: true, activeDeploymentId: prev.id });
  }));

  r.post('/:id/predict', requirePermission('onnx.run'), ah(async (req, res) => {
    const id = idOf(req.params.id);
    const b = Predict.parse(req.body);
    if (!s.deployments.isLive(id)) throw conflict('Deployment is not running');
    try {
      const out = await s.deployments.predict(id, b.inputs);
      res.json(out);
    } catch (e) {
      throw new HttpError(422, 'inference_failed', (e as Error).message);
    }
  }));

  r.get('/:id/health', ah(async (req, res) => {
    res.json(await s.deployments.health(idOf(req.params.id)));
  }));

  return r;
}
