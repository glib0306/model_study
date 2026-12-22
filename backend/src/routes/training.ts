import { Router } from 'express';
import { z } from 'zod';
import { nowUtc } from '../db/pool';
import { Services } from '../services/context';
import { ah, badRequest, conflict, notFound } from '../lib/errors';
import { all, exec, idOf, json, one, parseJson } from '../lib/sql';
import { audit } from '../lib/audit';
import { clientIp, requirePermission } from '../middleware/auth';
import { ensureModel, versionRef, workerModel } from '../services/models';
import { fileFor, getVersion, hasSplits } from '../services/datasets';

const Algorithms = ['logreg', 'linear_svm', 'sgd', 'naive_bayes', 'random_forest', 'gradient_boosting', 'ridge'] as const;
const Config = z.object({
  task: z.enum(['text_classification', 'tabular_classification', 'regression']),
  algorithm: z.enum(Algorithms).default('logreg'),
  text_column: z.string().max(191).optional(),
  label_column: z.string().max(191).optional(),
  target_column: z.string().max(191).optional(),
  language_column: z.string().max(191).optional(),
  feature_columns: z.array(z.string().max(191)).max(500).optional(),
  features: z.object({
    analyzer: z.enum(['char', 'char_wb', 'word']).default('char'),
    ngram_min: z.number().int().min(1).max(5).default(1),
    ngram_max: z.number().int().min(1).max(6).default(3),
    max_features: z.number().int().min(0).max(1000000).default(50000),
    sublinear_tf: z.boolean().default(false),
  }).partial().optional(),
  hyperparams: z.record(z.union([z.number(), z.string(), z.boolean(), z.null()])).optional(),
  max_train_rows: z.number().int().positive().optional(),
  checkpoint_every: z.number().int().min(0).max(1000).default(1),
  export_onnx: z.boolean().default(true),
});
const CreateRun = z.object({
  experiment_id: z.number().int().positive().optional(),
  experiment_name: z.string().trim().min(1).max(191).optional(),
  mode: z.enum(['train', 'fine_tune', 'retrain_full']).default('train'),
  dataset_version_id: z.number().int().positive(),
  base_model_version_id: z.number().int().positive().optional(),
  model_name: z.string().trim().min(1).max(191).optional(),
  config: Config,
  seed: z.number().int().min(0).max(2 ** 31 - 1).default(42),
  provider: z.enum(['cpu', 'gpu']).default('cpu'),
});
const CreateExperiment = z.object({ name: z.string().trim().min(1).max(191), description: z.string().max(20000).optional(), parent_experiment_id: z.number().int().positive().optional() });

function runView(r: any) {
  return {
    id: r.id, experimentId: r.experiment_id, experimentName: r.experiment_name, jobId: r.job_id, mode: r.mode, baseModelVersionId: r.base_model_version_id,
    datasetVersionId: r.dataset_version_id, config: parseJson(r.config_json, null), environment: parseJson(r.environment_json, null), seed: r.seed, status: r.status,
    resultModelVersionId: r.result_model_version_id, metrics: parseJson(r.metrics_json, null), createdBy: r.username ?? r.created_by,
    createdAt: r.created_at, startedAt: r.started_at, finishedAt: r.finished_at, progress: r.progress ?? null, message: r.message ?? null,
  };
}

export function trainingRouter(s: Services): Router {
  const r = Router();
  const { db } = s;
  const run = requirePermission('training.run');

  async function loadRun(id: number) {
    const x = await one<any>(db,
      `SELECT r.*, e.name AS experiment_name, u.username, j.progress, j.message FROM training_runs r JOIN experiments e ON e.id = r.experiment_id
         LEFT JOIN users u ON u.id = r.created_by LEFT JOIN jobs j ON j.id = r.job_id WHERE r.id = ?`, [id]);
    if (!x) throw notFound('Training run');
    return x;
  }

  /** Build the worker request for a run. Splits are required so evaluation never sees training rows (TRAIN-009). */
  async function startJob(runRow: any, modelId: number, userId: number, extra: Record<string, unknown> = {}, usesGpu = false): Promise<number> {
    const conf = parseJson<any>(runRow.config_json, {});
    const base = runRow.base_model_version_id ? await versionRef(db, runRow.base_model_version_id) : null;
    const jobId = await s.jobs.enqueue('train.run', {
      run_id: runRow.id, model_id: modelId, mode: runRow.mode, config: conf, seed: runRow.seed,
      base_model: base ? workerModel(base) : undefined,
      train: await fileFor(db, runRow.dataset_version_id, 'train'),
      validation: await fileFor(db, runRow.dataset_version_id, 'validation'),
      test: await fileFor(db, runRow.dataset_version_id, 'test'),
      ...extra,
    }, { userId, usesGpu });
    await exec(db, "UPDATE training_runs SET job_id = ?, status = 'queued', started_at = COALESCE(started_at, ?), finished_at = NULL WHERE id = ?", [jobId, nowUtc(), runRow.id]);
    return jobId;
  }

  // ------------------------------------------------------------------ experiments (TRAIN-013, TRAIN-018)
  r.get('/experiments', run, ah(async (req, res) => {
    const rows = await all<any>(db,
      `SELECT e.*, u.username,
              (SELECT COUNT(*) FROM training_runs r WHERE r.experiment_id = e.id) AS runs,
              (SELECT MAX(r.created_at) FROM training_runs r WHERE r.experiment_id = e.id) AS last_run_at
         FROM experiments e LEFT JOIN users u ON u.id = e.created_by WHERE e.archived = ? ORDER BY e.id DESC LIMIT 500`, [req.query.archived === 'true' ? 1 : 0]);
    res.json({ experiments: rows.map((e) => ({ ...e, runs: Number(e.runs) })) });
  }));

  r.post('/experiments', run, ah(async (req, res) => {
    const b = CreateExperiment.parse(req.body);
    const ins = await exec(db, "INSERT INTO experiments (name, description, kind, parent_experiment_id, created_by, created_at) VALUES (?, ?, 'manual', ?, ?, ?)",
      [b.name, b.description || null, b.parent_experiment_id || null, req.user!.userId, nowUtc()]);
    res.status(201).json({ id: ins.insertId });
  }));

  r.get('/experiments/:id', run, ah(async (req, res) => {
    const e = await one<any>(db, 'SELECT * FROM experiments WHERE id = ?', [idOf(req.params.id)]);
    if (!e) throw notFound('Experiment');
    const runs = await all<any>(db, `SELECT r.*, e.name AS experiment_name, u.username, j.progress, j.message FROM training_runs r JOIN experiments e ON e.id = r.experiment_id
      LEFT JOIN users u ON u.id = r.created_by LEFT JOIN jobs j ON j.id = r.job_id WHERE r.experiment_id = ? ORDER BY r.id DESC`, [e.id]);
    res.json({ experiment: e, runs: runs.map(runView) });
  }));

  r.post('/experiments/:id/archive', run, ah(async (req, res) => {
    await exec(db, 'UPDATE experiments SET archived = 1 WHERE id = ?', [idOf(req.params.id)]);
    res.json({ ok: true });
  }));

  // ------------------------------------------------------------------ runs
  r.get('/runs', run, ah(async (req, res) => {
    const where: string[] = [];
    const args: unknown[] = [];
    if (req.query.experiment_id) { where.push('r.experiment_id = ?'); args.push(idOf(req.query.experiment_id)); }
    if (typeof req.query.status === 'string') { where.push('r.status = ?'); args.push(req.query.status); }
    const rows = await all<any>(db, `SELECT r.*, e.name AS experiment_name, u.username, j.progress, j.message FROM training_runs r JOIN experiments e ON e.id = r.experiment_id
      LEFT JOIN users u ON u.id = r.created_by LEFT JOIN jobs j ON j.id = r.job_id ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY r.id DESC LIMIT 500`, args);
    res.json({ runs: rows.map(runView) });
  }));

  r.post('/runs', run, ah(async (req, res) => {
    const b = CreateRun.parse(req.body);
    const c = b.config;
    if (c.task === 'text_classification' && (!c.text_column || !c.label_column)) throw badRequest('Text classification needs text_column and label_column');
    if (c.task !== 'text_classification' && (!c.feature_columns || !c.feature_columns.length)) throw badRequest('Tabular tasks need feature_columns');
    if (c.task === 'regression' && !['ridge', 'random_forest', 'gradient_boosting'].includes(c.algorithm)) throw badRequest('Regression supports ridge, random_forest and gradient_boosting');
    if (c.task !== 'regression' && c.algorithm === 'ridge') throw badRequest('ridge is a regression algorithm');
    const dv = await getVersion(db, b.dataset_version_id);
    if (dv.status !== 'ready') throw conflict('The dataset version is not ready');
    if (!(await hasSplits(db, dv.id))) throw badRequest('Training needs a dataset version with train/validation/test splits. Split the dataset first.');

    let modelId: number;
    if (b.mode === 'train') {
      if (b.base_model_version_id) throw badRequest('mode "train" starts from scratch; use fine_tune or retrain_full with a base model');
      if (!b.model_name) throw badRequest('Give model_name for the new model');
      modelId = await ensureModel(db, b.model_name, { task: c.task }, req.user!.userId);
    } else {
      if (!b.base_model_version_id) throw badRequest(`${b.mode} needs base_model_version_id`);
      const base = await versionRef(db, b.base_model_version_id);
      // TRAIN-003: only models MARS can actually train are offered; imported weights stay read-only.
      if (base.format !== 'mars-sklearn') throw badRequest('Only MARS-trained scikit-learn versions can be fine-tuned or retrained here. Imported ONNX/PyTorch/TensorFlow weights are inference-only on this system.');
      const meta = parseJson<any>(base.metadata_json, {});
      if (meta.task && meta.task !== c.task) throw badRequest(`Base model task is ${meta.task}`);
      if (b.mode === 'fine_tune' && meta.algorithm && !['sgd', 'naive_bayes'].includes(meta.algorithm)) {
        throw badRequest(`Fine-tuning continues training in place and needs an incremental algorithm (sgd, naive_bayes). The base uses ${meta.algorithm}; use retrain_full instead.`);
      }
      modelId = b.model_name ? await ensureModel(db, b.model_name, { task: c.task }, req.user!.userId) : base.model_id;
    }

    let experimentId = b.experiment_id;
    if (experimentId) {
      if (!(await one(db, 'SELECT id FROM experiments WHERE id = ?', [experimentId]))) throw notFound('Experiment');
    } else {
      const e = await exec(db, "INSERT INTO experiments (name, description, kind, created_by, created_at) VALUES (?, NULL, 'manual', ?, ?)",
        [b.experiment_name || `${b.model_name || 'run'} ${new Date().toISOString().slice(0, 16)}`, req.user!.userId, nowUtc()]);
      experimentId = e.insertId;
    }
    const conf = { ...c, language_column: c.language_column || dv.language_column || undefined, model_id: modelId };
    const ins = await exec(db,
      `INSERT INTO training_runs (experiment_id, mode, base_model_version_id, dataset_version_id, config_json, seed, status, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'queued', ?, ?)`,
      [experimentId, b.mode, b.base_model_version_id || null, dv.id, json(conf), b.seed, req.user!.userId, nowUtc()]);
    const row = await loadRun(ins.insertId);
    const jobId = await startJob(row, modelId, req.user!.userId, {}, b.provider === 'gpu');
    await audit(db, { userId: req.user!.userId, action: 'training.start', entityType: 'training_run', entityId: ins.insertId, details: { mode: b.mode, dataset_version_id: dv.id, algorithm: c.algorithm }, ip: clientIp(req) });
    res.status(202).json({ runId: ins.insertId, experimentId, jobId, modelId });
  }));

  r.get('/runs/:id', run, ah(async (req, res) => {
    const x = await loadRun(idOf(req.params.id));
    const [metrics, checkpoints, lineage] = await Promise.all([
      all(db, 'SELECT step, name, split, value FROM training_metrics WHERE run_id = ? ORDER BY step, name', [x.id]),
      all(db, 'SELECT id, step, rel_path, size_bytes, sha256, created_at FROM checkpoints WHERE run_id = ? ORDER BY step', [x.id]),
      all(db, 'SELECT child_version_id, parent_version_id, relation FROM model_lineage WHERE training_run_id = ?', [x.id]),
    ]);
    res.json({ run: runView(x), metrics, checkpoints, lineage });
  }));

  // TRAIN-011: pause = stop the worker after its latest checkpoint; resume continues from it.
  r.post('/runs/:id/pause', run, ah(async (req, res) => {
    const x = await loadRun(idOf(req.params.id));
    if (!['queued', 'running'].includes(x.status)) throw conflict(`Run is ${x.status}`);
    await exec(db, "UPDATE training_runs SET status = 'pausing' WHERE id = ?", [x.id]);
    if (x.job_id) await s.jobs.cancel(x.job_id);
    res.json({ ok: true });
  }));

  r.post('/runs/:id/resume', run, ah(async (req, res) => {
    const x = await loadRun(idOf(req.params.id));
    if (!['paused', 'failed'].includes(x.status)) throw conflict(`Only paused or failed runs can resume (run is ${x.status})`);
    const ck = await one<any>(db, 'SELECT * FROM checkpoints WHERE run_id = ? ORDER BY step DESC LIMIT 1', [x.id]);
    if (!ck) throw conflict('This run has no checkpoint to resume from');
    const conf = parseJson<any>(x.config_json, {});
    const jobId = await startJob(x, conf.model_id, req.user!.userId, { resume_checkpoint: { rel_path: ck.rel_path, sha256: ck.sha256, step: ck.step } });
    await exec(db, "UPDATE training_runs SET status = 'queued' WHERE id = ?", [x.id]);
    res.status(202).json({ jobId, fromStep: ck.step });
  }));

  r.post('/runs/:id/cancel', run, ah(async (req, res) => {
    const x = await loadRun(idOf(req.params.id));
    if (!['queued', 'running', 'paused', 'pausing'].includes(x.status)) throw conflict(`Run is ${x.status}`);
    if (x.status === 'paused') await exec(db, "UPDATE training_runs SET status = 'cancelled', finished_at = ? WHERE id = ?", [nowUtc(), x.id]);
    else {
      await exec(db, "UPDATE training_runs SET status = 'running' WHERE id = ? AND status = 'pausing'", [x.id]);
      if (x.job_id) await s.jobs.cancel(x.job_id);
    }
    await audit(db, { userId: req.user!.userId, action: 'training.cancel', entityType: 'training_run', entityId: x.id, ip: clientIp(req) });
    res.json({ ok: true });
  }));

  // TRAIN-017: reproduce a run with the same dataset version, config and seed.
  r.post('/runs/:id/duplicate', run, ah(async (req, res) => {
    const x = await loadRun(idOf(req.params.id));
    const b = z.object({ seed: z.number().int().min(0).optional(), config: z.record(z.unknown()).optional() }).parse(req.body || {});
    const conf = { ...parseJson<any>(x.config_json, {}), ...(b.config || {}) };
    const parsed = Config.parse(conf);
    const ins = await exec(db,
      `INSERT INTO training_runs (experiment_id, mode, base_model_version_id, dataset_version_id, config_json, seed, status, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'queued', ?, ?)`,
      [x.experiment_id, x.mode, x.base_model_version_id, x.dataset_version_id, json({ ...parsed, model_id: conf.model_id, language_column: conf.language_column }), b.seed ?? x.seed, req.user!.userId, nowUtc()]);
    const row = await loadRun(ins.insertId);
    const jobId = await startJob(row, conf.model_id, req.user!.userId);
    res.status(202).json({ runId: ins.insertId, jobId });
  }));

  r.get('/compare', run, ah(async (req, res) => {
    const ids = String(req.query.ids || '').split(',').map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 10);
    if (!ids.length) throw badRequest('Give run ids: ?ids=1,2');
    const out = [];
    for (const id of ids) {
      const x = await loadRun(id);
      const final = await all<any>(db, 'SELECT name, split, value FROM training_metrics WHERE run_id = ? AND step = (SELECT MAX(step) FROM training_metrics WHERE run_id = ?)', [id, id]);
      out.push({ ...runView(x), finalMetrics: final });
    }
    res.json({ runs: out });
  }));

  void getVersion;
  return r;
}
