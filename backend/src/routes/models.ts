import path from 'path';
import fs from 'fs';
import { Router } from 'express';
import { z } from 'zod';
import { nowUtc, withTransaction } from '../db/pool';
import { Services } from '../services/context';
import { ah, badRequest, conflict, HttpError, notFound } from '../lib/errors';
import { all, exec, idOf, json, likeEscape, one, parseJson } from '../lib/sql';
import { audit } from '../lib/audit';
import { clientIp, requirePermission } from '../middleware/auth';
import { discard, receiveUpload, Uploaded } from '../lib/upload';
import { createVersion, detectFormat, ensureModel, LIFECYCLE, manualTransition, setLifecycle, versionRef, versionSummary } from '../services/models';
import { getSetting } from '../services/settings';
import { jobView, waitForJob } from './jobs';

const ModelName = z.string().trim().min(1).max(191).regex(/^[^\\/:*?"<>|]+$/, 'Name cannot contain \\ / : * ? " < > |');
const UpdateModel = z.object({
  description: z.string().max(20000).nullable().optional(),
  family: z.string().max(96).nullable().optional(),
  task: z.string().max(64).nullable().optional(),
  license: z.string().max(191).nullable().optional(),
  documentation: z.string().max(200000).nullable().optional(),
  status: z.enum(['active', 'archived']).optional(),
}).strict();
const Transition = z.object({ to: z.enum(LIFECYCLE), reason: z.string().trim().min(3).max(500) });
const Approval = z.object({ decision: z.enum(['approved', 'rejected']), comment: z.string().trim().max(5000).optional() });
const Languages = z.object({ languages: z.array(z.string().min(2).max(16)).max(50) });
const Infer = z.object({ inputs: z.record(z.unknown()).optional(), batch: z.number().int().min(1).max(64).optional(), limit: z.number().int().min(1).max(1000).optional() });
const Bench = z.object({ batch: z.number().int().min(1).max(256).default(1), iterations: z.number().int().min(5).max(2000).default(50), warmup: z.number().int().min(0).max(100).default(5),
  threads: z.number().int().min(1).max(64).optional(), provider: z.enum(['cpu', 'gpu']).default('cpu') });
const Optimize = z.object({ level: z.enum(['basic', 'extended', 'all']).default('extended'), iterations: z.number().int().min(5).max(500).default(30) });
const Quantize = z.object({ mode: z.literal('dynamic').default('dynamic'), weight_type: z.enum(['uint8', 'int8']).default('uint8'), iterations: z.number().int().min(5).max(500).default(30) });

function versionView(v: any) {
  return {
    id: v.id, modelId: v.model_id, versionNo: v.version_no, lifecycle: v.lifecycle, source: v.source, format: v.format, framework: v.framework,
    frameworkVersion: v.framework_version, architecture: v.architecture, sizeBytes: Number(v.size_bytes), sha256: v.sha256, trainable: !!v.trainable,
    inferenceReady: !!v.inference_ready, trainingCapability: v.training_capability, inputs: parseJson(v.inputs_json, null), outputs: parseJson(v.outputs_json, null),
    metadata: parseJson(v.metadata_json, null), validation: parseJson(v.validation_json, null), runtime: parseJson(v.runtime_json, null),
    parentVersionId: v.parent_version_id, notes: v.notes, createdBy: v.created_by_name ?? v.created_by, createdAt: v.created_at, updatedAt: v.updated_at,
  };
}

export function modelsRouter(s: Services): Router {
  const r = Router();
  const { db } = s;
  const read = requirePermission('models.read');

  async function loadVersion(id: number) {
    const v = await one<any>(db, 'SELECT v.*, u.username AS created_by_name FROM model_versions v LEFT JOIN users u ON u.id = v.created_by WHERE v.id = ?', [id]);
    if (!v) throw notFound('Model version');
    return v;
  }

  // ------------------------------------------------------------------ list / search (MODEL-010, REG-002)
  r.get('/', read, ah(async (req, res) => {
    const where: string[] = [];
    const args: unknown[] = [];
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (q) { where.push('(m.name LIKE ? OR m.description LIKE ? OR m.family LIKE ?)'); const l = `%${likeEscape(q)}%`; args.push(l, l, l); }
    if (typeof req.query.task === 'string' && req.query.task) { where.push('m.task = ?'); args.push(req.query.task); }
    if (typeof req.query.status === 'string' && req.query.status) { where.push('m.status = ?'); args.push(req.query.status); }
    else where.push("m.status = 'active'");
    if (typeof req.query.format === 'string' && req.query.format) { where.push('EXISTS (SELECT 1 FROM model_versions v WHERE v.model_id = m.id AND v.format = ?)'); args.push(req.query.format); }
    if (typeof req.query.lifecycle === 'string' && req.query.lifecycle) { where.push('EXISTS (SELECT 1 FROM model_versions v WHERE v.model_id = m.id AND v.lifecycle = ?)'); args.push(req.query.lifecycle); }
    if (typeof req.query.language === 'string' && req.query.language) {
      where.push('EXISTS (SELECT 1 FROM model_versions v JOIN model_languages ml ON ml.model_version_id = v.id WHERE v.model_id = m.id AND ml.language_code = ?)'); args.push(req.query.language);
    }
    const rows = await all<any>(db,
      `SELECT m.*, u.username AS owner,
              (SELECT COUNT(*) FROM model_versions v WHERE v.model_id = m.id) AS version_count,
              (SELECT MAX(v.version_no) FROM model_versions v WHERE v.model_id = m.id) AS latest_version,
              (SELECT GROUP_CONCAT(DISTINCT v.format) FROM model_versions v WHERE v.model_id = m.id) AS formats,
              (SELECT GROUP_CONCAT(DISTINCT v.lifecycle) FROM model_versions v WHERE v.model_id = m.id) AS lifecycles,
              (SELECT GROUP_CONCAT(DISTINCT ml.language_code) FROM model_versions v JOIN model_languages ml ON ml.model_version_id = v.id WHERE v.model_id = m.id) AS languages
         FROM ai_models m LEFT JOIN users u ON u.id = m.owner_id
        ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY m.updated_at DESC LIMIT 500`, args);
    res.json({
      models: rows.map((m) => ({
        id: m.id, name: m.name, family: m.family, task: m.task, description: m.description, license: m.license, status: m.status, owner: m.owner,
        versionCount: Number(m.version_count), latestVersion: m.latest_version, formats: m.formats ? m.formats.split(',') : [],
        lifecycles: m.lifecycles ? m.lifecycles.split(',') : [], languages: m.languages ? m.languages.split(',') : [], createdAt: m.created_at, updatedAt: m.updated_at,
      })),
    });
  }));

  // ------------------------------------------------------------------ import (MODEL-001..009)
  r.post('/import', requirePermission('models.import'), ah(async (req, res) => {
    const name = ModelName.parse(req.query.name);
    const task = typeof req.query.task === 'string' && req.query.task ? req.query.task.slice(0, 64) : null;
    const languages = typeof req.query.languages === 'string' && req.query.languages ? req.query.languages.split(',').map((x) => x.trim()).filter(Boolean).slice(0, 20) : [];
    let up: Uploaded | null = null;
    try {
      up = await receiveUpload(req, s.storage, s.cfg.uploadMaxMb * 1048576);
      const format = detectFormat(up.fileName, up.head);
      if (!format) throw badRequest(`Unsupported model file type: ${up.fileName}. Supported: .onnx, .safetensors, .pt/.pth/.bin/.ckpt, .tflite, SavedModel .zip, .pkl/.joblib`);
      const dup = await one<any>(db, 'SELECT v.id, m.name FROM model_versions v JOIN ai_models m ON m.id = v.model_id WHERE v.sha256 = ? LIMIT 1', [up.sha256]);
      if (dup && req.query.allowDuplicate !== 'true') throw conflict(`This exact file is already registered as ${dup.name} (version id ${dup.id}). Pass allowDuplicate=true to register it again.`);
      const uploaded = up;
      const result = await withTransaction(db, async (tx) => {
        const modelId = await ensureModel(tx, name, { task }, req.user!.userId);
        const next = await one<{ n: number | null }>(tx, 'SELECT MAX(version_no) AS n FROM model_versions WHERE model_id = ? FOR UPDATE', [modelId]);
        const stored = await s.storage.adopt(uploaded.tmpPath, `models/imported/m${modelId}`, `v${Number(next && next.n ? next.n : 0) + 1}-${uploaded.fileName}`);
        const vid = await createVersion(tx, {
          modelId, format, source: 'import', lifecycle: 'IMPORTED', relPath: stored.relPath, size: stored.size, sha256: stored.sha256,
          createdBy: req.user!.userId, languages, notes: `Imported from ${uploaded.fileName}`,
        });
        return { modelId, vid, relPath: stored.relPath };
      });
      up = null;
      const jobId = await s.jobs.enqueue('model.inspect', { version_id: result.vid, rel_path: result.relPath, format }, { userId: req.user!.userId, priority: 5 });
      await audit(db, { userId: req.user!.userId, action: 'model.import', entityType: 'model_version', entityId: result.vid, details: { name, format, sha256: uploaded.sha256, size: uploaded.size }, ip: clientIp(req) });
      res.status(201).json({ modelId: result.modelId, versionId: result.vid, format, sha256: uploaded.sha256, inspectJobId: jobId });
    } finally {
      discard(up);
    }
  }));

  // ------------------------------------------------------------------ compare (REG-008)
  r.get('/compare', read, ah(async (req, res) => {
    const ids = String(req.query.ids || '').split(',').map((x) => Number(x)).filter((x) => Number.isInteger(x) && x > 0).slice(0, 6);
    if (ids.length < 2) throw badRequest('Give at least two version ids: ?ids=1,2');
    const out = [];
    for (const id of ids) {
      const v = versionView(await loadVersion(id));
      const model = await one<any>(db, 'SELECT name FROM ai_models WHERE id = ?', [v.modelId]);
      const ev = await one<any>(db, "SELECT id, dataset_version_id, split, finished_at FROM evaluations WHERE model_version_id = ? AND status = 'succeeded' ORDER BY id DESC LIMIT 1", [id]);
      const metrics = ev ? await all<any>(db, 'SELECT language_code, name, value FROM evaluation_metrics WHERE evaluation_id = ?', [ev.id]) : [];
      const bench = await one<any>(db, 'SELECT provider, batch_size, latency_p50_ms, latency_p95_ms, throughput_per_s, peak_rss_mb, created_at FROM model_benchmarks WHERE model_version_id = ? ORDER BY id DESC LIMIT 1', [id]);
      const langs = await all<any>(db, 'SELECT language_code FROM model_languages WHERE model_version_id = ?', [id]);
      out.push({ ...v, modelName: model && model.name, languages: langs.map((l) => l.language_code), evaluation: ev ? { ...ev, metrics } : null, benchmark: bench });
    }
    res.json({ versions: out });
  }));

  // ------------------------------------------------------------------ versions
  // Registry view across all models (REG-001..REG-004) and the source for version pickers.
  r.get('/versions', read, ah(async (req, res) => {
    const where: string[] = ["m.status = 'active'"];
    const args: unknown[] = [];
    for (const k of ['lifecycle', 'format', 'source'] as const) {
      const v = req.query[k];
      if (typeof v === 'string' && v) { const list = v.split(','); where.push(`v.${k} IN (?)`); args.push(list); }
    }
    if (req.query.model_id) { where.push('v.model_id = ?'); args.push(idOf(req.query.model_id)); }
    const rows = await all<any>(db,
      `SELECT v.id, v.model_id, m.name AS model_name, m.task, v.version_no, v.lifecycle, v.source, v.format, v.framework, v.size_bytes, v.inference_ready,
              v.trainable, v.created_at, u.username AS created_by,
              (SELECT GROUP_CONCAT(ml.language_code) FROM model_languages ml WHERE ml.model_version_id = v.id) AS languages,
              (SELECT e.id FROM evaluations e WHERE e.model_version_id = v.id AND e.status = 'succeeded' ORDER BY e.id DESC LIMIT 1) AS last_evaluation_id
         FROM model_versions v JOIN ai_models m ON m.id = v.model_id LEFT JOIN users u ON u.id = v.created_by
        WHERE ${where.join(' AND ')} ORDER BY v.id DESC LIMIT 1000`, args);
    res.json({ versions: rows.map((v) => ({ ...v, size_bytes: Number(v.size_bytes), inference_ready: !!v.inference_ready, trainable: !!v.trainable,
      languages: v.languages ? v.languages.split(',') : [], label: `${v.model_name} v${v.version_no} (${v.format})` })) });
  }));

  r.get('/versions/:vid', read, ah(async (req, res) => {
    const id = idOf(req.params.vid);
    const v = await loadVersion(id);
    const [artifacts, deps, langs, events, approvals, benchmarks, evaluations, parents, children, deployments] = await Promise.all([
      all(db, 'SELECT id, kind, rel_path, size_bytes, sha256, created_at FROM model_artifacts WHERE model_version_id = ?', [id]),
      all(db, 'SELECT name, version FROM model_dependencies WHERE model_version_id = ? ORDER BY name', [id]),
      all<any>(db, 'SELECT language_code FROM model_languages WHERE model_version_id = ?', [id]),
      all(db, 'SELECT e.from_state, e.to_state, e.reason, e.created_at, u.username FROM model_lifecycle_events e LEFT JOIN users u ON u.id = e.user_id WHERE e.model_version_id = ? ORDER BY e.id', [id]),
      all(db, 'SELECT a.decision, a.comment, a.decided_at, u.username FROM model_approvals a LEFT JOIN users u ON u.id = a.decided_by WHERE a.model_version_id = ? ORDER BY a.id', [id]),
      all(db, 'SELECT * FROM model_benchmarks WHERE model_version_id = ? ORDER BY id DESC LIMIT 20', [id]),
      all(db, 'SELECT id, dataset_version_id, split, baseline_version_id, status, created_at, finished_at FROM evaluations WHERE model_version_id = ? ORDER BY id DESC', [id]),
      all(db, 'SELECT l.parent_version_id, l.relation, l.dataset_version_id, l.training_run_id, l.details_json, l.created_at FROM model_lineage l WHERE l.child_version_id = ?', [id]),
      all(db, 'SELECT l.child_version_id, l.relation, l.created_at FROM model_lineage l WHERE l.parent_version_id = ?', [id]),
      all(db, 'SELECT id, name, status, provider FROM deployments WHERE model_version_id = ? ORDER BY id DESC', [id]),
    ]);
    const model = await one<any>(db, 'SELECT id, name, task FROM ai_models WHERE id = ?', [v.model_id]);
    res.json({
      version: versionView(v), model, artifacts, dependencies: deps, languages: langs.map((l) => l.language_code), lifecycleEvents: events, approvals,
      benchmarks: benchmarks.map((b: any) => ({ ...b, details_json: undefined, details: parseJson(b.details_json, null) })), evaluations,
      lineage: { parents: parents.map((p: any) => ({ ...p, details: parseJson(p.details_json, null), details_json: undefined })), children }, deployments,
    });
  }));

  r.put('/versions/:vid/languages', requirePermission('models.import'), ah(async (req, res) => {
    const id = idOf(req.params.vid);
    await loadVersion(id);
    const body = Languages.parse(req.body);
    await withTransaction(db, async (tx) => {
      await exec(tx, 'DELETE FROM model_languages WHERE model_version_id = ?', [id]);
      for (const code of body.languages) await exec(tx, 'INSERT IGNORE INTO model_languages (model_version_id, language_code) VALUES (?, ?)', [id, code]);
    });
    res.json({ ok: true });
  }));

  r.patch('/versions/:vid', requirePermission('models.import'), ah(async (req, res) => {
    const id = idOf(req.params.vid);
    await loadVersion(id);
    const body = z.object({ notes: z.string().max(20000).nullable() }).strict().parse(req.body);
    await exec(db, 'UPDATE model_versions SET notes = ?, updated_at = ? WHERE id = ?', [body.notes, nowUtc(), id]);
    res.json({ ok: true });
  }));

  r.post('/versions/:vid/transition', requirePermission('models.import'), ah(async (req, res) => {
    const id = idOf(req.params.vid);
    const body = Transition.parse(req.body);
    await manualTransition(db, id, body.to, req.user!.userId, body.reason);
    await audit(db, { userId: req.user!.userId, action: 'model.transition', entityType: 'model_version', entityId: id, details: body, ip: clientIp(req) });
    res.json(versionView(await loadVersion(id)));
  }));

  // REG-006, REG-007: approval with comments; evaluation required unless disabled in settings.
  r.post('/versions/:vid/approve', requirePermission('models.approve'), ah(async (req, res) => {
    const id = idOf(req.params.vid);
    const body = Approval.parse(req.body);
    const v = await loadVersion(id);
    if (['DEPLOYED', 'MONITORED', 'RETIRED', 'IMPORTED'].includes(v.lifecycle) && body.decision === 'approved') {
      throw conflict(`A ${v.lifecycle} version cannot be approved${v.lifecycle === 'IMPORTED' ? ' before it passes validation' : ''}`);
    }
    if (body.decision === 'approved' && (await getSetting<boolean>(db, 'approval.requireEvaluation', true))) {
      const ev = await one(db, "SELECT id FROM evaluations WHERE model_version_id = ? AND status = 'succeeded' LIMIT 1", [id]);
      if (!ev) throw conflict('This version has no successful evaluation. Run an evaluation first (required by system settings).');
    }
    if (body.decision === 'rejected' && !body.comment) throw badRequest('Give a reason when rejecting');
    await exec(db, 'INSERT INTO model_approvals (model_version_id, decision, comment, decided_by, decided_at) VALUES (?, ?, ?, ?, ?)',
      [id, body.decision, body.comment || null, req.user!.userId, nowUtc()]);
    if (body.decision === 'approved') await setLifecycle(db, id, 'APPROVED', req.user!.userId, body.comment || 'approved');
    await audit(db, { userId: req.user!.userId, action: `model.${body.decision === 'approved' ? 'approve' : 'reject'}`, entityType: 'model_version', entityId: id, details: { comment: body.comment }, ip: clientIp(req) });
    res.json(versionView(await loadVersion(id)));
  }));

  // MODEL-018: export / download. Streams the stored artifact after re-checking its hash.
  r.get('/versions/:vid/download', read, ah(async (req, res) => {
    const id = idOf(req.params.vid);
    const kind = typeof req.query.kind === 'string' ? req.query.kind : 'model';
    const a = await one<any>(db, 'SELECT * FROM model_artifacts WHERE model_version_id = ? AND kind = ? LIMIT 1', [id, kind]);
    if (!a) throw notFound('Artifact');
    const p = s.storage.abs(a.rel_path);
    if (!fs.existsSync(p)) throw new HttpError(410, 'artifact_missing', 'The artifact file is missing from storage');
    await audit(db, { userId: req.user!.userId, action: 'model.download', entityType: 'model_version', entityId: id, ip: clientIp(req) });
    res.download(p, path.basename(p));
  }));

  r.get('/versions/:vid/lineage', read, ah(async (req, res) => {
    // Walk ancestors and descendants (REG-011, TRAIN-020).
    const start = idOf(req.params.vid);
    const nodes = new Map<number, any>();
    const edges: any[] = [];
    const queue = [start];
    const seen = new Set<number>();
    while (queue.length && seen.size < 200) {
      const id = queue.shift()!;
      if (seen.has(id)) continue;
      seen.add(id);
      const v = await one<any>(db, 'SELECT v.id, v.version_no, v.format, v.lifecycle, v.source, m.name FROM model_versions v JOIN ai_models m ON m.id = v.model_id WHERE v.id = ?', [id]);
      if (v) nodes.set(id, v);
      const up = await all<any>(db, 'SELECT * FROM model_lineage WHERE child_version_id = ?', [id]);
      const down = await all<any>(db, 'SELECT * FROM model_lineage WHERE parent_version_id = ?', [id]);
      for (const e of [...up, ...down]) {
        if (!edges.find((x) => x.id === e.id)) edges.push({ id: e.id, child: e.child_version_id, parent: e.parent_version_id, relation: e.relation, datasetVersionId: e.dataset_version_id, trainingRunId: e.training_run_id });
        if (e.parent_version_id) queue.push(e.parent_version_id);
        queue.push(e.child_version_id);
      }
    }
    res.json({ nodes: Array.from(nodes.values()), edges });
  }));

  // ------------------------------------------------------------------ ONNX workbench (section 20)
  async function onnxVersion(id: number) {
    const ref = await versionRef(db, id);
    if (ref.format !== 'onnx') throw badRequest('This operation needs an ONNX model version');
    return ref;
  }

  r.post('/versions/:vid/inspect', requirePermission('models.import'), ah(async (req, res) => {
    const ref = await versionRef(db, idOf(req.params.vid));
    const jobId = await s.jobs.enqueue('model.inspect', { version_id: ref.id, rel_path: ref.rel_path, format: ref.format }, { userId: req.user!.userId, priority: 5 });
    res.status(202).json({ jobId });
  }));

  r.post('/versions/:vid/infer', requirePermission('onnx.run'), ah(async (req, res) => {
    const ref = await onnxVersion(idOf(req.params.vid));
    const body = Infer.parse(req.body || {});
    const jobId = await s.jobs.enqueue('onnx.infer', { rel_path: ref.rel_path, inputs: body.inputs, batch: body.batch, limit: body.limit }, { userId: req.user!.userId, priority: 10 });
    const j = await waitForJob(s, jobId, 60000);
    if (!j) return res.status(202).json({ jobId, status: 'running' });
    res.status(j.status === 'succeeded' ? 200 : 422).json(jobView(j));
  }));

  r.post('/versions/:vid/benchmark', requirePermission('onnx.run'), ah(async (req, res) => {
    const ref = await onnxVersion(idOf(req.params.vid));
    const body = Bench.parse(req.body || {});
    const jobId = await s.jobs.enqueue('onnx.benchmark', { version_id: ref.id, rel_path: ref.rel_path, ...body }, { userId: req.user!.userId, usesGpu: body.provider === 'gpu' });
    res.status(202).json({ jobId });
  }));

  r.post('/versions/:vid/optimize', requirePermission('optimization.run'), ah(async (req, res) => {
    const ref = await onnxVersion(idOf(req.params.vid));
    const body = Optimize.parse(req.body || {});
    const jobId = await s.jobs.enqueue('onnx.optimize', { version_id: ref.id, rel_path: ref.rel_path, ...body }, { userId: req.user!.userId });
    await audit(db, { userId: req.user!.userId, action: 'model.optimize', entityType: 'model_version', entityId: ref.id, details: body, ip: clientIp(req) });
    res.status(202).json({ jobId });
  }));

  r.post('/versions/:vid/quantize', requirePermission('optimization.run'), ah(async (req, res) => {
    const ref = await onnxVersion(idOf(req.params.vid));
    const body = Quantize.parse(req.body || {});
    const jobId = await s.jobs.enqueue('onnx.quantize', { version_id: ref.id, rel_path: ref.rel_path, ...body }, { userId: req.user!.userId });
    await audit(db, { userId: req.user!.userId, action: 'model.quantize', entityType: 'model_version', entityId: ref.id, details: body, ip: clientIp(req) });
    res.status(202).json({ jobId });
  }));

  // ------------------------------------------------------------------ model-level
  r.get('/:id', read, ah(async (req, res) => {
    const id = idOf(req.params.id);
    const m = await one<any>(db, 'SELECT m.*, u.username AS owner FROM ai_models m LEFT JOIN users u ON u.id = m.owner_id WHERE m.id = ?', [id]);
    if (!m) throw notFound('Model');
    const versions = await versionSummary(db, id);
    res.json({ model: m, versions });
  }));

  r.patch('/:id', requirePermission('models.import'), ah(async (req, res) => {
    const id = idOf(req.params.id);
    const body = UpdateModel.parse(req.body);
    const m = await one(db, 'SELECT id FROM ai_models WHERE id = ?', [id]);
    if (!m) throw notFound('Model');
    const sets: string[] = [];
    const args: unknown[] = [];
    for (const [k, v] of Object.entries(body)) { sets.push(`${k} = ?`); args.push(v); }
    if (sets.length) await exec(db, `UPDATE ai_models SET ${sets.join(', ')}, updated_at = ? WHERE id = ?`, [...args, nowUtc(), id]);
    await audit(db, { userId: req.user!.userId, action: 'model.update', entityType: 'model', entityId: id, details: { fields: Object.keys(body) }, ip: clientIp(req) });
    res.json({ ok: true });
  }));

  // MODEL-019: archive rather than delete when anything still references the model.
  r.delete('/:id', requirePermission('models.delete'), ah(async (req, res) => {
    const id = idOf(req.params.id);
    const m = await one<any>(db, 'SELECT * FROM ai_models WHERE id = ?', [id]);
    if (!m) throw notFound('Model');
    const live = await one(db, "SELECT d.id FROM deployments d JOIN model_versions v ON v.id = d.model_version_id WHERE v.model_id = ? AND d.status IN ('running', 'starting') LIMIT 1", [id]);
    if (live) throw conflict('Stop the running deployments of this model first');
    await exec(db, "UPDATE ai_models SET status = 'archived', updated_at = ? WHERE id = ?", [nowUtc(), id]);
    const vs = await all<any>(db, "SELECT id FROM model_versions WHERE model_id = ? AND lifecycle <> 'RETIRED'", [id]);
    for (const v of vs) await setLifecycle(db, v.id, 'RETIRED', req.user!.userId, 'model archived');
    await audit(db, { userId: req.user!.userId, action: 'model.archive', entityType: 'model', entityId: id, details: { name: m.name }, ip: clientIp(req) });
    res.json({ ok: true, archived: true, note: 'Files are kept so lineage, evaluations and backups stay valid.' });
  }));

  void json;
  return r;
}
