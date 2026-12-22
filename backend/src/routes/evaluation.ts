import { Router } from 'express';
import { z } from 'zod';
import { nowUtc } from '../db/pool';
import { Services } from '../services/context';
import { ah, badRequest, conflict, notFound } from '../lib/errors';
import { all, exec, idOf, json, one, parseJson } from '../lib/sql';
import { audit } from '../lib/audit';
import { clientIp, requirePermission } from '../middleware/auth';
import { versionRef, workerModel } from '../services/models';
import { fileFor, getVersion } from '../services/datasets';
import { getSetting } from '../services/settings';

const CreateEval = z.object({
  model_version_id: z.number().int().positive(),
  dataset_version_id: z.number().int().positive(),
  split: z.enum(['test', 'validation', 'train', 'main']).default('test'),
  baseline_version_id: z.number().int().positive().optional(),
  max_rows: z.number().int().positive().max(5000000).optional(),
  text_column: z.string().max(191).optional(),
  label_column: z.string().max(191).optional(),
  language_column: z.string().max(191).optional(),
  regression_threshold: z.number().min(0).max(1).optional(),
});

function evalView(e: any) {
  return {
    id: e.id, jobId: e.job_id, modelVersionId: e.model_version_id, modelName: e.model_name, datasetVersionId: e.dataset_version_id, split: e.split,
    baselineVersionId: e.baseline_version_id, config: parseJson(e.config_json, null), status: e.status, results: parseJson(e.results_json, null),
    regression: parseJson(e.regression_json, null), createdBy: e.username ?? e.created_by, createdAt: e.created_at, finishedAt: e.finished_at,
  };
}

export function evaluationRouter(s: Services): Router {
  const r = Router();
  const { db } = s;
  const perm = requirePermission('evaluation.run');
  const read = requirePermission('models.read');

  r.get('/', read, ah(async (req, res) => {
    const where: string[] = [];
    const args: unknown[] = [];
    if (req.query.model_version_id) { where.push('e.model_version_id = ?'); args.push(idOf(req.query.model_version_id)); }
    if (req.query.dataset_version_id) { where.push('e.dataset_version_id = ?'); args.push(idOf(req.query.dataset_version_id)); }
    const rows = await all<any>(db,
      `SELECT e.id, e.job_id, e.model_version_id, e.dataset_version_id, e.split, e.baseline_version_id, e.config_json, e.status, e.regression_json, e.created_by, e.created_at, e.finished_at,
              NULL AS results_json, u.username, CONCAT(m.name, ' v', v.version_no) AS model_name
         FROM evaluations e LEFT JOIN users u ON u.id = e.created_by JOIN model_versions v ON v.id = e.model_version_id JOIN ai_models m ON m.id = v.model_id
        ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY e.id DESC LIMIT 500`, args);
    const ids = rows.map((x) => x.id);
    const metrics = ids.length ? await all<any>(db, "SELECT evaluation_id, name, value FROM evaluation_metrics WHERE language_code = '*' AND evaluation_id IN (?)", [ids]) : [];
    res.json({ evaluations: rows.map((e) => ({ ...evalView(e), overall: Object.fromEntries(metrics.filter((m) => m.evaluation_id === e.id).map((m) => [m.name, m.value])) })) });
  }));

  r.post('/', perm, ah(async (req, res) => {
    const b = CreateEval.parse(req.body);
    const cand = await versionRef(db, b.model_version_id);
    if (!['mars-sklearn', 'onnx'].includes(cand.format)) throw badRequest(`Evaluation runs mars-sklearn and ONNX models; this version is ${cand.format}`);
    const dv = await getVersion(db, b.dataset_version_id);
    const data = await fileFor(db, dv.id, b.split);
    const meta = parseJson<any>(cand.metadata_json, {});
    const config = {
      task: meta.task, text_column: b.text_column || meta.text_column || dv.text_column, label_column: b.label_column || meta.label_column || dv.label_column,
      feature_columns: meta.feature_columns, language_column: b.language_column || dv.language_column,
      regression_threshold: b.regression_threshold ?? (await getSetting<number>(db, 'approval.regressionThreshold', 0.01)),
    };
    if (!config.label_column) throw badRequest('Cannot tell which column holds the true labels; give label_column');
    let baseline: any;
    if (b.baseline_version_id) {
      const bv = await versionRef(db, b.baseline_version_id);
      if (!['mars-sklearn', 'onnx'].includes(bv.format)) throw badRequest('The baseline must be a mars-sklearn or ONNX version');
      baseline = workerModel(bv);
    }
    const ins = await exec(db,
      `INSERT INTO evaluations (model_version_id, dataset_version_id, split, baseline_version_id, config_json, status, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, 'queued', ?, ?)`,
      [cand.id, dv.id, b.split, b.baseline_version_id || null, json({ ...config, max_rows: b.max_rows }), req.user!.userId, nowUtc()]);
    const jobId = await s.jobs.enqueue('eval.run', {
      evaluation_id: ins.insertId, model_version_id: cand.id, model: workerModel(cand), baseline, data, config, max_rows: b.max_rows,
    }, { userId: req.user!.userId });
    await exec(db, "UPDATE evaluations SET job_id = ?, status = 'running' WHERE id = ?", [jobId, ins.insertId]);
    await audit(db, { userId: req.user!.userId, action: 'evaluation.start', entityType: 'evaluation', entityId: ins.insertId, details: { model_version_id: cand.id, dataset_version_id: dv.id }, ip: clientIp(req) });
    res.status(202).json({ evaluationId: ins.insertId, jobId });
  }));

  r.get('/compare', read, ah(async (req, res) => {
    const ids = String(req.query.ids || '').split(',').map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 8);
    if (ids.length < 2) throw badRequest('Give at least two evaluation ids: ?ids=1,2');
    const rows = await all<any>(db, 'SELECT evaluation_id, language_code, name, value FROM evaluation_metrics WHERE evaluation_id IN (?)', [ids]);
    const table: Record<string, Record<string, Record<number, number>>> = {};
    for (const m of rows) {
      table[m.language_code] = table[m.language_code] || {};
      table[m.language_code][m.name] = table[m.language_code][m.name] || {};
      table[m.language_code][m.name][m.evaluation_id] = m.value;
    }
    const heads = await all<any>(db, `SELECT e.id, e.dataset_version_id, e.split, CONCAT(m.name, ' v', v.version_no) AS model_name FROM evaluations e
      JOIN model_versions v ON v.id = e.model_version_id JOIN ai_models m ON m.id = v.model_id WHERE e.id IN (?)`, [ids]);
    const sameData = new Set(heads.map((h) => `${h.dataset_version_id}/${h.split}`)).size === 1;
    res.json({ evaluations: heads, metrics: table, comparable: sameData, note: sameData ? null : 'These evaluations used different data; compare with care.' });
  }));

  r.get('/:id', read, ah(async (req, res) => {
    const e = await one<any>(db, `SELECT e.*, u.username, CONCAT(m.name, ' v', v.version_no) AS model_name FROM evaluations e LEFT JOIN users u ON u.id = e.created_by
      JOIN model_versions v ON v.id = e.model_version_id JOIN ai_models m ON m.id = v.model_id WHERE e.id = ?`, [idOf(req.params.id)]);
    if (!e) throw notFound('Evaluation');
    const metrics = await all(db, 'SELECT language_code, name, value FROM evaluation_metrics WHERE evaluation_id = ? ORDER BY language_code, name', [e.id]);
    res.json({ evaluation: evalView(e), metrics });
  }));

  r.delete('/:id', perm, ah(async (req, res) => {
    const e = await one<any>(db, 'SELECT * FROM evaluations WHERE id = ?', [idOf(req.params.id)]);
    if (!e) throw notFound('Evaluation');
    if (['queued', 'running'].includes(e.status)) {
      if (e.job_id) await s.jobs.cancel(e.job_id);
      res.json({ cancelled: true });
      return;
    }
    throw conflict('Finished evaluations are kept as evidence for approvals and cannot be deleted');
  }));

  return r;
}
